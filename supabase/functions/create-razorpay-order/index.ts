import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { getCorsHeaders, handleCors } from '../_shared/cors.ts';
import { readBoundedJson, checkEndpointRateLimit } from '../_shared/security.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

declare namespace Deno {
  function serve(handler: (req: Request) => Response | Promise<Response>): unknown;

  const env: {
    get(name: string): string | undefined;
  };
}

const DEFAULT_STARTS_AT = '2026-12-01T00:00:00Z';
const CYCLE_DURATION_MS = 24 * 60 * 60 * 1000;
const LAUNCH_PRICE_INR = 199;
const REGULAR_PRICE_INR = 999;
const LAUNCH_PRICE_USD_CENTS = 399;
const REGULAR_PRICE_USD_CENTS = 2495;

function getOfferState() {
  const serverNowMs = Date.now();
  const rawStart = (Deno.env.get('LAUNCH_OFFER_STARTS_AT') || DEFAULT_STARTS_AT).trim();
  const parsedStart = Date.parse(rawStart);
  const startsAtMs = Number.isFinite(parsedStart) ? parsedStart : Date.parse(DEFAULT_STARTS_AT);

  const elapsed = Math.max(0, serverNowMs - startsAtMs);
  const cycleIndex = Math.floor(elapsed / CYCLE_DURATION_MS);
  const expiresAtMs = startsAtMs + (cycleIndex + 1) * CYCLE_DURATION_MS;
  const remainingMs = Math.max(0, expiresAtMs - serverNowMs);
  const offerActive = (Deno.env.get('LAUNCH_OFFER_ACTIVE') || 'true').trim().toLowerCase() !== 'false' && remainingMs > 0;
  const usdEnabled = (Deno.env.get('RAZORPAY_INTERNATIONAL_ENABLED') || 'true').trim().toLowerCase() !== 'false';

  const activePriceInr = offerActive ? LAUNCH_PRICE_INR : REGULAR_PRICE_INR;
  const activeUsdCents = offerActive ? LAUNCH_PRICE_USD_CENTS : REGULAR_PRICE_USD_CENTS;
  const inrDiscountPercent = Math.round(((REGULAR_PRICE_INR - LAUNCH_PRICE_INR) / REGULAR_PRICE_INR) * 100);
  const usdDiscountPercent = Math.round(((REGULAR_PRICE_USD_CENTS - LAUNCH_PRICE_USD_CENTS) / REGULAR_PRICE_USD_CENTS) * 100);

  return {
    ok: true,
    server_now_ms: serverNowMs,
    starts_at_iso: new Date(startsAtMs).toISOString(),
    starts_at_ms: startsAtMs,
    expires_at_iso: new Date(expiresAtMs).toISOString(),
    expires_at_ms: expiresAtMs,
    recurring_24h: true,
    remaining_ms: remainingMs,
    offer_active: offerActive,
    usd_enabled: usdEnabled,
    launch_price_inr: LAUNCH_PRICE_INR,
    regular_price_inr: REGULAR_PRICE_INR,
    active_price_inr: activePriceInr,
    active_price_paise: activePriceInr * 100,
    discount_percent: inrDiscountPercent,
    currency: 'INR',
    pricing: {
      INR: {
        currency: 'INR',
        symbol: '₹',
        regular_display: '₹' + REGULAR_PRICE_INR,
        launch_display: '₹' + LAUNCH_PRICE_INR,
        active_display: '₹' + activePriceInr,
        regular_minor: REGULAR_PRICE_INR * 100,
        launch_minor: LAUNCH_PRICE_INR * 100,
        active_minor: activePriceInr * 100,
        discount_percent: inrDiscountPercent,
        gateway_ready: true
      },
      USD: {
        currency: 'USD',
        symbol: '$',
        regular_display: '$24.95',
        launch_display: '$3.99',
        active_display: '$' + (activeUsdCents / 100).toFixed(2),
        regular_minor: REGULAR_PRICE_USD_CENTS,
        launch_minor: LAUNCH_PRICE_USD_CENTS,
        active_minor: activeUsdCents,
        discount_percent: usdDiscountPercent,
        gateway_ready: usdEnabled
      }
    }
  };
}

Deno.serve(async (req: Request) => {
  const corsHeaders = getCorsHeaders(req);
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  // Read-only server-side offer status & timestamp endpoint
  if (req.method === 'GET') {
    return new Response(JSON.stringify(getOfferState()), {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
      }
    });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, message: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  try {
    const rl = await checkEndpointRateLimit(req, 'ord', 30, 15);
    if (!rl.allowed) {
      return new Response(JSON.stringify({ ok: false, code: 'RATE_LIMITED', message: 'Too many order requests. Please wait a few minutes.' }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const parsed = await readBoundedJson(req, 32768);
    if (!parsed.ok) {
      return new Response(JSON.stringify({ ok: false, message: parsed.message }), {
        status: parsed.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    const body = parsed.data || {};
    const {
      email,
      currency: rawCurrency = 'INR',
      expected_offer_active,
      coupon_code: rawCouponCode = '',
      product: rawProduct = 'sfx_composer_bundle'
    } = body;
    const requestedCurrency = String(rawCurrency || 'INR').trim().toUpperCase();
    const requestedProduct = String(rawProduct || 'sfx_composer_bundle').trim().toLowerCase();
    const cleanCouponCode = String(rawCouponCode || '').trim().toUpperCase();

    if (requestedCurrency !== 'INR' && requestedCurrency !== 'USD') {
      return new Response(JSON.stringify({
        ok: false,
        code: 'INVALID_CURRENCY',
        message: 'Unsupported currency. Only INR and USD are supported.'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const offer = getOfferState();

    if (expected_offer_active === true && !offer.offer_active) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'OFFER_EXPIRED',
        message: 'The limited-time launch offer has expired. Regular pricing now applies — please review the updated total before paying.'
      }), {
        status: 409,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (requestedCurrency === 'USD' && !offer.usd_enabled) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'INTERNATIONAL_GATEWAY_PENDING',
        message: 'International USD checkout requires Razorpay International Payments approval on the merchant account.'
      }), {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const currencyPricing = requestedCurrency === 'USD' ? offer.pricing.USD : offer.pricing.INR;
    const baseAmountPaise = currencyPricing.active_minor;
    const basePriceMajor = Number((baseAmountPaise / 100).toFixed(2));

    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return new Response(JSON.stringify({ ok: false, message: 'Valid customer email is required' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const rzpKeyId = (Deno.env.get('RAZORPAY_KEY_ID') || '').trim();
    const rzpKeySecret = (Deno.env.get('RAZORPAY_KEY_SECRET') || '').trim();

    if (!rzpKeyId || !rzpKeySecret) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'MISSING_RAZORPAY_CONFIG',
        message: 'Razorpay credentials (RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET) are not configured in Supabase secrets.'
      }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseServiceKey = getSupabaseSecretKey();
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Server-side coupon validation (NEVER trust client-calculated discount or price)
    let authoritativeAmountPaise = baseAmountPaise;
    let authoritativePriceMajor = basePriceMajor;
    let appliedCoupon: {
      coupon_id: string;
      code: string;
      discount_amount: number;
      original_amount: number;
      final_amount: number;
    } | null = null;

    if (cleanCouponCode) {
      const { data: couponRes, error: couponErr } = await supabase.rpc('sfx_validate_coupon_v1', {
        p_code: cleanCouponCode,
        p_email: cleanEmail,
        p_original_amount: basePriceMajor,
        p_currency: requestedCurrency,
        p_product: requestedProduct
      });

      if (couponErr || !couponRes?.ok) {
        return new Response(JSON.stringify({
          ok: false,
          code: couponRes?.code || 'INVALID_COUPON',
          message: couponRes?.message || couponErr?.message || 'Invalid or ineligible coupon code.'
        }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      authoritativePriceMajor = Number(couponRes.final_amount);
      authoritativeAmountPaise = Number(couponRes.final_amount_minor);
      appliedCoupon = {
        coupon_id: String(couponRes.coupon_id),
        code: String(couponRes.code),
        discount_amount: Number(couponRes.discount_amount),
        original_amount: Number(couponRes.original_amount),
        final_amount: authoritativePriceMajor
      };
    }

    // Create authentic order via official Razorpay Orders API using the discounted final amount
    const authHeader = 'Basic ' + btoa(`${rzpKeyId}:${rzpKeySecret}`);
    const rzpResponse = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Authorization': authHeader,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: authoritativeAmountPaise,
        currency: requestedCurrency,
        receipt: `rcpt_${Date.now().toString(36)}`,
        notes: {
          customer_email: cleanEmail,
          product: 'SFX Composer Ultimate Bundle (Plugin + 6GB SFX Library)',
          price_major: String(authoritativePriceMajor),
          original_amount: String(basePriceMajor),
          discount_amount: String(appliedCoupon ? appliedCoupon.discount_amount : 0),
          coupon_code: appliedCoupon ? appliedCoupon.code : '',
          coupon_id: appliedCoupon ? appliedCoupon.coupon_id : '',
          currency: requestedCurrency,
          offer_active: String(offer.offer_active)
        }
      })
    });

    if (!rzpResponse.ok) {
      const errText = await rzpResponse.text();
      console.error('Razorpay Orders API error:', errText);
      return new Response(JSON.stringify({
        ok: false,
        message: 'Failed to create order on Razorpay API',
        details: errText
      }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const rzpData = await rzpResponse.json();
    const razorpayOrderId = rzpData.id;
    const detectedEnv = rzpKeyId.startsWith('rzp_live_') ? 'LIVE' : (rzpKeyId.startsWith('rzp_test_') ? 'TEST' : 'UNKNOWN');

    // Record pending order in Supabase with authoritative environment & coupon details
    try {
      const { error: recordError } = await supabase.rpc('sfx_record_payment_order', {
        p_customer_email: cleanEmail,
        p_payment_provider: 'razorpay',
        p_provider_order_id: razorpayOrderId,
        p_amount: authoritativePriceMajor,
        p_currency: requestedCurrency
      });

      if (recordError) {
        console.warn('Database note recording order (proceeding with checkout):', recordError.message);
      }

      const orderMetaUpdate: Record<string, unknown> = {
        environment: detectedEnv,
        product_id: requestedProduct,
        product_name: 'SFX Composer Ultimate Bundle (Plugin + 6GB SFX Library)',
        original_amount: basePriceMajor,
        discount_amount: appliedCoupon ? appliedCoupon.discount_amount : 0,
        updated_at: new Date().toISOString()
      };
      if (appliedCoupon) {
        orderMetaUpdate.coupon_id = appliedCoupon.coupon_id;
        orderMetaUpdate.coupon_code = appliedCoupon.code;
      }

      await supabase
        .from('payment_orders')
        .update(orderMetaUpdate)
        .eq('provider_order_id', razorpayOrderId);

      // Log order_created funnel event
      await supabase.from('payment_attempts').insert({
        environment: detectedEnv,
        event_type: 'order_created',
        customer_email: cleanEmail,
        razorpay_order_id: razorpayOrderId,
        product_id: requestedProduct,
        coupon_code: appliedCoupon ? appliedCoupon.code : null,
        amount: authoritativePriceMajor,
        currency: requestedCurrency,
        metadata: {
          original_amount: basePriceMajor,
          discount_amount: appliedCoupon ? appliedCoupon.discount_amount : 0,
          offer_active: offer.offer_active
        }
      });
    } catch (dbErr) {
      console.warn('Database execution note (proceeding):', dbErr);
    }

    return new Response(JSON.stringify({
      ok: true,
      order_id: razorpayOrderId,
      amount: rzpData.amount || authoritativeAmountPaise,
      currency: rzpData.currency || requestedCurrency,
      key_id: rzpKeyId,
      offer_active: offer.offer_active,
      active_price_major: authoritativePriceMajor,
      original_amount: basePriceMajor,
      discount_amount: appliedCoupon ? appliedCoupon.discount_amount : 0,
      final_amount: authoritativePriceMajor,
      coupon_code: appliedCoupon ? appliedCoupon.code : null
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err: any) {
    console.error('Unhandled error in create-razorpay-order:', err);
    return new Response(JSON.stringify({ ok: false, message: 'Internal server error creating order.' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});