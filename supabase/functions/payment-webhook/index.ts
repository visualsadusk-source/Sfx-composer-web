import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { corsHeaders, handleCors } from '../_shared/cors.ts';
import { generateLicenseKey, sha256, encryptLicenseKey } from '../_shared/crypto.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

async function verifyWebhookSignature(rawBody: string, signature: string, secret: string): Promise<boolean> {
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signatureBytes = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
    const hexSignature = Array.from(new Uint8Array(signatureBytes))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('')
      .toLowerCase();
    const provided = signature.trim().toLowerCase();
    if (hexSignature.length !== provided.length || hexSignature.length === 0) {
      return false;
    }
    let diff = 0;
    for (let i = 0; i < hexSignature.length; i++) {
      diff |= hexSignature.charCodeAt(i) ^ provided.charCodeAt(i);
    }
    return diff === 0;
  } catch (err) {
    console.error('Webhook signature error:', err);
    return false;
  }
}

function detectEnvironment(): 'LIVE' | 'TEST' | 'UNKNOWN' {
  const keyId = (Deno.env.get('RAZORPAY_KEY_ID') || '').trim();
  if (keyId.startsWith('rzp_live_')) return 'LIVE';
  if (keyId.startsWith('rzp_test_')) return 'TEST';
  return 'UNKNOWN';
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

Deno.serve(async (req: Request) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, message: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  try {
    const rawBody = await req.text();
    const signature = req.headers.get('x-razorpay-signature') || '';
    const webhookSecret = (Deno.env.get('RAZORPAY_WEBHOOK_SECRET') || '').trim();

    if (!webhookSecret) {
      console.error('RAZORPAY_WEBHOOK_SECRET is not configured in Supabase secrets');
      return new Response(JSON.stringify({ ok: false, message: 'Webhook secret not configured' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const isValid = await verifyWebhookSignature(rawBody, signature, webhookSecret);
    if (!isValid) {
      console.error('Invalid Razorpay webhook signature');
      return new Response(JSON.stringify({ ok: false, message: 'Invalid webhook signature' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const payload = JSON.parse(rawBody);
    const event = String(payload.event || '').trim();
    const eventId = (req.headers.get('x-razorpay-event-id') || payload.id || '').toString().trim();
    const detectedEnv = detectEnvironment();
    console.log('Verified Razorpay webhook event:', event, eventId ? `(event_id=${eventId})` : '', `[${detectedEnv}]`);

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseServiceKey = getSupabaseSecretKey();
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const paymentEntity = payload.payload?.payment?.entity || {};
    const orderEntity = payload.payload?.order?.entity || {};
    const refundEntity = payload.payload?.refund?.entity || {};
    const resolvedOrderId = paymentEntity.order_id || orderEntity.id || null;
    const resolvedPaymentId = paymentEntity.id || refundEntity.payment_id || null;

    // 1. Idempotent deduplication in payment_webhook_events (primary) + webhook_events (legacy)
    const effectiveEventId = eventId || `${event}:${resolvedPaymentId || resolvedOrderId || 'none'}:${payload.created_at || Date.now()}`;
    try {
      const { error: pweErr } = await supabase
        .from('payment_webhook_events')
        .insert({
          event_id: effectiveEventId,
          event_type: event,
          environment: detectedEnv,
          razorpay_order_id: resolvedOrderId,
          razorpay_payment_id: resolvedPaymentId,
          status: 'received',
          payload_summary: {
            amount: paymentEntity.amount ?? refundEntity.amount ?? orderEntity.amount ?? null,
            currency: paymentEntity.currency ?? refundEntity.currency ?? orderEntity.currency ?? null,
            status: paymentEntity.status ?? refundEntity.status ?? orderEntity.status ?? null,
            method: paymentEntity.method ?? null,
            refund_id: refundEntity.id ?? null
          }
        });
      if (pweErr && pweErr.code === '23505') {
        return new Response(JSON.stringify({ status: 'ok', duplicate_ignored: true }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    } catch (_e) {
      // Fallback to legacy webhook_events table if needed
    }

    if (eventId) {
      try {
        const { error: dedupErr } = await supabase
          .from('webhook_events')
          .insert({ event_id: eventId, event_type: event });
        if (dedupErr && dedupErr.code === '23505') {
          return new Response(JSON.stringify({ status: 'ok', duplicate_ignored: true }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
      } catch (_e) {
        // Proceed with DB-level idempotency
      }
    }

    // 2. Handle payment.captured & order.paid
    if (event === 'payment.captured' || event === 'order.paid') {
      const orderId = resolvedOrderId;
      const paymentId = paymentEntity.id;
      const email = paymentEntity.email || paymentEntity.notes?.customer_email;
      const paymentMethod = paymentEntity.method ? String(paymentEntity.method).toLowerCase() : 'razorpay';
      const paymentAmount = paymentEntity.amount;
      const paymentCurrency = String(paymentEntity.currency || 'INR').toUpperCase();

      let dbOrder: any = null;
      if (orderId) {
        const { data: ordRow } = await supabase
          .from('payment_orders')
          .select('id, amount, currency, coupon_id, coupon_code, original_amount, discount_amount')
          .eq('provider_order_id', orderId)
          .maybeSingle();
        dbOrder = ordRow;
      }

      if (!dbOrder) {
        console.warn(`Webhook ignored for unknown order: ${orderId}`);
        return new Response(JSON.stringify({ status: 'ignored', reason: 'webhook_unknown_order' }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const expectedMinor = Math.round(Number(dbOrder.amount) * 100);
      const expectedCurr = String(dbOrder.currency || 'INR').toUpperCase();

      if (paymentAmount !== undefined && (Number(paymentAmount) !== expectedMinor || paymentCurrency !== expectedCurr)) {
        console.warn(`Webhook amount/currency mismatch: received ${paymentAmount} ${paymentCurrency}, expected ${expectedMinor} ${expectedCurr}`);
        return new Response(JSON.stringify({ status: 'ignored', reason: 'Amount/currency mismatch' }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      if (orderId && email) {
        const rawKey = generateLicenseKey();
        const keyHash = await sha256(rawKey);
        const encryptedKey = await encryptLicenseKey(rawKey);

        const { error: compError } = await supabase.rpc('sfx_complete_payment_order', {
          p_provider_order_id: orderId,
          p_provider_payment_id: paymentId,
          p_signature: signature,
          p_license_key_hash: keyHash,
          p_expires_at: null,
          p_max_devices: 1,
          p_encrypted_license_key: encryptedKey
        });

        await supabase
          .from('payment_orders')
          .update({
            environment: detectedEnv,
            payment_method: paymentMethod,
            updated_at: new Date().toISOString()
          })
          .eq('provider_order_id', orderId);

        if (compError) {
          console.error('Error in webhook complete order:', compError);
        } else if (dbOrder?.coupon_id || paymentEntity.notes?.coupon_id) {
          await supabase.rpc('sfx_record_coupon_redemption_v1', {
            p_coupon_id: dbOrder?.coupon_id || paymentEntity.notes?.coupon_id,
            p_coupon_code: dbOrder?.coupon_code || paymentEntity.notes?.coupon_code || '',
            p_customer_email: String(email).trim().toLowerCase(),
            p_razorpay_order_id: orderId,
            p_razorpay_payment_id: paymentId || null,
            p_currency: expectedCurr,
            p_original_amount: Number(dbOrder?.original_amount || paymentEntity.notes?.original_amount || (expectedMinor / 100)),
            p_discount_amount: Number(dbOrder?.discount_amount || paymentEntity.notes?.discount_amount || 0),
            p_final_amount: Number(dbOrder?.amount || (expectedMinor / 100))
          });
        }

        await supabase.from('payment_attempts').insert({
          environment: detectedEnv,
          event_type: 'payment_succeeded',
          customer_email: String(email).trim().toLowerCase(),
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId || null,
          product_id: 'sfx_composer_bundle',
          coupon_code: dbOrder?.coupon_code || paymentEntity.notes?.coupon_code || null,
          amount: Number(dbOrder?.amount || (expectedMinor / 100)),
          currency: expectedCurr,
          metadata: { source: 'webhook', event, payment_method: paymentMethod }
        });
      }
    }

    // 3. Handle payment.failed
    else if (event === 'payment.failed') {
      const orderId = resolvedOrderId;
      const paymentId = paymentEntity.id || null;
      const email = paymentEntity.email || paymentEntity.notes?.customer_email || null;
      const paymentMethod = paymentEntity.method ? String(paymentEntity.method).toLowerCase() : null;
      const failureReason = paymentEntity.error_description || paymentEntity.error_reason || 'Payment failed';

      if (orderId) {
        await supabase
          .from('payment_orders')
          .update({
            payment_status: 'failed',
            environment: detectedEnv,
            payment_method: paymentMethod,
            provider_payment_id: paymentId,
            failure_reason: failureReason,
            updated_at: new Date().toISOString()
          })
          .eq('provider_order_id', orderId)
          .in('payment_status', ['pending', 'created']);
      }

      await supabase.from('payment_attempts').insert({
        environment: detectedEnv,
        event_type: 'payment_failed',
        customer_email: email ? String(email).trim().toLowerCase() : null,
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        product_id: 'sfx_composer_bundle',
        amount: paymentEntity.amount ? round2(Number(paymentEntity.amount) / 100) : null,
        currency: String(paymentEntity.currency || 'INR').toUpperCase(),
        reason: failureReason,
        metadata: { source: 'webhook', event, payment_method: paymentMethod }
      });
    }

    // 4. Handle refund.created / refund.processed / refund.failed
    else if (event === 'refund.created' || event === 'refund.processed' || event === 'refund.failed') {
      const refundId = refundEntity.id || null;
      const paymentId = refundEntity.payment_id || paymentEntity.id || null;
      const refundAmountMajor = round2(Number(refundEntity.amount || 0) / 100);
      const currency = String(refundEntity.currency || paymentEntity.currency || 'INR').toUpperCase();

      let targetOrder: any = null;
      if (paymentId) {
        const { data } = await supabase
          .from('payment_orders')
          .select('id, customer_email, provider_order_id, amount, refunded_amount')
          .eq('provider_payment_id', paymentId)
          .maybeSingle();
        targetOrder = data;
      }

      if (targetOrder) {
        const orderAmount = Number(targetOrder.amount || 0);
        if (event === 'refund.created') {
          await supabase
            .from('payment_orders')
            .update({
              refund_status: 'initiated',
              razorpay_refund_id: refundId,
              updated_at: new Date().toISOString()
            })
            .eq('id', targetOrder.id);
        } else if (event === 'refund.processed') {
          const prevRefunded = Number(targetOrder.refunded_amount || 0);
          const totalRefunded = round2(Math.min(orderAmount, prevRefunded + refundAmountMajor));
          const isFull = orderAmount > 0 && totalRefunded >= orderAmount;
          await supabase
            .from('payment_orders')
            .update({
              refunded_amount: totalRefunded,
              refund_status: isFull ? 'full' : 'partial',
              payment_status: isFull ? 'refunded' : 'partially_refunded',
              razorpay_refund_id: refundId,
              updated_at: new Date().toISOString()
            })
            .eq('id', targetOrder.id);

          if (isFull && targetOrder.customer_email) {
            await supabase
              .from('licenses')
              .update({
                status: 'revoked',
                updated_at: new Date().toISOString()
              })
              .eq('customer_email', targetOrder.customer_email)
              .eq('status', 'active');

            await supabase.from('payment_attempts').insert({
              environment: detectedEnv,
              event_type: 'refund_license_revoked',
              customer_email: targetOrder.customer_email,
              razorpay_order_id: targetOrder.provider_order_id || resolvedOrderId,
              razorpay_payment_id: paymentId,
              product_id: 'sfx_composer_bundle',
              amount: refundAmountMajor,
              currency,
              metadata: { source: 'webhook', event, refund_id: refundId }
            });
          }
        } else if (event === 'refund.failed') {
          await supabase
            .from('payment_orders')
            .update({
              refund_status: 'failed',
              razorpay_refund_id: refundId,
              updated_at: new Date().toISOString()
            })
            .eq('id', targetOrder.id);
        }
      }

      const attemptEvent = event === 'refund.created'
        ? 'refund_initiated'
        : (event === 'refund.processed' ? 'refund_completed' : 'refund_failed');

      await supabase.from('payment_attempts').insert({
        environment: detectedEnv,
        event_type: attemptEvent,
        customer_email: targetOrder?.customer_email || paymentEntity.email || null,
        razorpay_order_id: targetOrder?.provider_order_id || resolvedOrderId,
        razorpay_payment_id: paymentId,
        product_id: 'sfx_composer_bundle',
        amount: refundAmountMajor,
        currency,
        metadata: { source: 'webhook', event, refund_id: refundId }
      });
    }

    // Mark webhook event processed
    try {
      await supabase
        .from('payment_webhook_events')
        .update({ status: 'processed' })
        .eq('event_id', effectiveEventId);
    } catch (_e) {
      // ignore
    }

    return new Response(JSON.stringify({ status: 'ok', processed: true, event, environment: detectedEnv }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err: any) {
    console.error('Unhandled webhook error:', err);
    return new Response(JSON.stringify({ ok: false, message: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
