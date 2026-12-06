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
    const event = payload.event;
    const eventId = (req.headers.get('x-razorpay-event-id') || payload.id || '').toString().trim();
    console.log('Verified Razorpay webhook event:', event, eventId ? `(event_id=${eventId})` : '');

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseServiceKey = getSupabaseSecretKey();
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Deduplicate webhook events using Razorpay event ID
    if (eventId) {
      try {
        const { error: dedupErr } = await supabase
          .from('webhook_events')
          .insert({ event_id: eventId, event_type: String(event || 'unknown') });
        if (dedupErr && dedupErr.code === '23505') {
          return new Response(JSON.stringify({ status: 'ok', duplicate_ignored: true }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
      } catch (_e) {
        // Proceed with DB-level order idempotency if webhook_events table is not yet migrated
      }
    }

    if (event === 'payment.captured' || event === 'order.paid') {
      const paymentEntity = payload.payload?.payment?.entity || {};
      const orderId = paymentEntity.order_id || payload.payload?.order?.entity?.id;
      const paymentId = paymentEntity.id;
      const email = paymentEntity.email || paymentEntity.notes?.customer_email;

      // Verify payment amount & currency against server-created payment_orders (supports discounted coupon orders & USD)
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

      const expectedMinor = dbOrder ? Math.round(Number(dbOrder.amount) * 100) : 19900;
      const expectedCurr = dbOrder ? String(dbOrder.currency || 'INR').toUpperCase() : 'INR';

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

        if (compError) {
          console.error('Error in webhook complete order:', compError);
        } else if (dbOrder?.coupon_id || paymentEntity.notes?.coupon_id) {
          // Idempotent atomic coupon redemption (duplicate webhooks safely ignored)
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
      }
    } else if (event === 'payment.failed') {
      const paymentEntity = payload.payload?.payment?.entity || {};
      const orderId = paymentEntity.order_id || payload.payload?.order?.entity?.id;
      if (orderId) {
        await supabase
          .from('payment_orders')
          .update({ payment_status: 'failed' })
          .eq('provider_order_id', orderId)
          .eq('payment_status', 'pending');
      }
    }

    return new Response(JSON.stringify({ status: 'ok', processed: true }), {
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
