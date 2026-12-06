/**
 * supabase/functions/track-payment-attempt/index.ts
 *
 * Public checkout funnel telemetry endpoint.
 * Logs ONLY non-authoritative client-side funnel events:
 *   - checkout_started
 *   - payment_attempted
 *   - checkout_abandoned
 *   - payment_failed
 *
 * NEVER creates or completes payment_orders or licenses.
 * Automatically tags environment from configured RAZORPAY_KEY_ID (rzp_live_ => LIVE, rzp_test_ => TEST).
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { getCorsHeaders, handleCors } from '../_shared/cors.ts';
import { readBoundedJson, checkEndpointRateLimit } from '../_shared/security.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const ALLOWED_CLIENT_EVENTS = new Set([
  'checkout_started',
  'payment_attempted',
  'checkout_abandoned',
  'payment_failed'
]);

function json(req: Request, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function detectEnvironment(): 'LIVE' | 'TEST' | 'UNKNOWN' {
  const keyId = (Deno.env.get('RAZORPAY_KEY_ID') || '').trim();
  if (keyId.startsWith('rzp_live_')) return 'LIVE';
  if (keyId.startsWith('rzp_test_')) return 'TEST';
  return 'UNKNOWN';
}

Deno.serve(async (req: Request) => {
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== 'POST') {
    return json(req, { ok: false, message: 'Method not allowed' }, 405);
  }

  try {
    const rl = await checkEndpointRateLimit(req, 'tpa', 60, 15);
    if (!rl.allowed) {
      return json(req, { ok: false, code: 'RATE_LIMITED', message: 'Too many requests.' }, 429);
    }

    const parsed = await readBoundedJson(req, 16384);
    if (!parsed.ok) {
      return json(req, { ok: false, message: parsed.message }, parsed.status);
    }
    const body = parsed.data || {};
    const eventType = String(body?.event_type || '').trim().toLowerCase();

    if (!ALLOWED_CLIENT_EVENTS.has(eventType)) {
      return json(req, {
        ok: false,
        code: 'INVALID_EVENT_TYPE',
        message: 'Unsupported client event_type.'
      }, 400);
    }

    const email = typeof body?.customer_email === 'string' && body.customer_email.includes('@')
      ? body.customer_email.trim().toLowerCase().slice(0, 200)
      : null;
    const name = typeof body?.customer_name === 'string'
      ? body.customer_name.trim().slice(0, 120)
      : null;
    const sessionId = typeof body?.session_id === 'string'
      ? body.session_id.trim().slice(0, 100)
      : null;
    const orderId = typeof body?.provider_order_id === 'string'
      ? body.provider_order_id.trim().slice(0, 120)
      : null;
    const paymentId = typeof body?.provider_payment_id === 'string'
      ? body.provider_payment_id.trim().slice(0, 120)
      : null;
    const productName = typeof body?.product_name === 'string' && body.product_name.trim()
      ? body.product_name.trim().slice(0, 160)
      : 'SFX Composer Ultimate Bundle';
    const currency = String(body?.currency || 'INR').trim().toUpperCase().slice(0, 8);
    const amount = Number.isFinite(Number(body?.amount)) ? Number(body.amount) : null;
    const couponCode = typeof body?.coupon_code === 'string' && body.coupon_code.trim()
      ? body.coupon_code.trim().toUpperCase().slice(0, 64)
      : null;
    const paymentMethod = typeof body?.payment_method === 'string' && body.payment_method.trim()
      ? body.payment_method.trim().slice(0, 64)
      : null;
    const failureReason = typeof body?.failure_reason === 'string' && body.failure_reason.trim()
      ? body.failure_reason.trim().slice(0, 500)
      : null;

    const ipAddress = (req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || '')
      .split(',')[0]
      .trim()
      .slice(0, 64) || null;
    const userAgent = (req.headers.get('user-agent') || '').slice(0, 280) || null;

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseServiceKey = getSupabaseSecretKey();
    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const environment = detectEnvironment();

    const { error } = await supabase.from('payment_attempts').insert({
      environment,
      event_type: eventType,
      customer_email: email,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      product_id: 'sfx_composer_bundle',
      coupon_code: couponCode,
      amount,
      currency,
      reason: failureReason,
      metadata: {
        session_id: sessionId,
        customer_name: name,
        product_name: productName,
        payment_method: paymentMethod,
        ip_address: ipAddress,
        user_agent: userAgent,
        ...(typeof body?.metadata === 'object' && body.metadata !== null ? body.metadata : {})
      }
    });

    if (error) {
      console.warn('track-payment-attempt insert note:', error.message);
      return json(req, { ok: false, message: 'Could not record attempt.' }, 500);
    }

    // If Razorpay Checkout explicitly reported payment.failed for an order still pending, record failure_reason safely
    if (eventType === 'payment_failed' && orderId) {
      await supabase
        .from('payment_orders')
        .update({
          payment_status: 'failed',
          failure_reason: failureReason || 'Payment failed in checkout',
          updated_at: new Date().toISOString()
        })
        .eq('provider_order_id', orderId)
        .eq('payment_status', 'pending');
    }

    return json(req, { ok: true, recorded: eventType, environment });
  } catch (err: any) {
    console.error('track-payment-attempt error:', err);
    return json(req, { ok: false, message: 'Unexpected server error.' }, 500);
  }
});
