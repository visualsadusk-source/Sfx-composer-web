/**
 * api/create-order.js
 * Separate backend order creation handlers for:
 *   1. createIndiaOrder()         — Strictly INR (9900 paise 24h promo / 19900 regular)
 *   2. createInternationalOrder() — Strictly USD (399 cents promo / 2495 regular)
 * Never trusts frontend-submitted prices and never silently falls back USD -> INR.
 */

const { handleCors, makeRazorpayRequest, memoryStore, getSupabaseRestHeaders } = require('./_shared');
const { getOfferState } = require('./offer');

function parseBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_e) { body = {}; }
  } else if (!body) {
    body = {};
  }
  return body;
}

async function createRegionalOrder(req, res, forcedCurrency) {
  if (handleCors(req, res)) return;

  res.setHeader('Content-Type', 'application/json');

  if (req.method !== 'POST') {
    res.statusCode = 405;
    return res.end(JSON.stringify({ ok: false, message: 'Method Not Allowed' }));
  }

  const body = parseBody(req);
  const email = (body.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ ok: false, message: 'A valid customer email is required.' }));
  }

  const rzpKeyId = process.env.RAZORPAY_KEY_ID;
  const rzpKeySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!rzpKeyId || !rzpKeySecret) {
    res.statusCode = 500;
    return res.end(JSON.stringify({
      ok: false,
      code: 'MISSING_CREDENTIALS',
      message: 'Razorpay API credentials (RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET) are not configured on the backend.'
    }));
  }

  const currency = forcedCurrency;
  if (currency !== 'INR' && currency !== 'USD') {
    res.statusCode = 400;
    return res.end(JSON.stringify({
      ok: false,
      code: 'INVALID_CURRENCY',
      message: 'Unsupported currency. Only INR (India) and USD (International) are supported.'
    }));
  }

  const offerState = getOfferState();

  // Reject stale promotional checkout rather than silently charging regular price
  if (body.expected_offer_active === true && !offerState.offer_active) {
    res.statusCode = 409;
    return res.end(JSON.stringify({
      ok: false,
      code: 'OFFER_EXPIRED',
      message: 'The limited-time launch offer has expired. Regular pricing now applies — please review the updated total before paying.',
      offer: offerState
    }));
  }

  if (currency === 'USD' && !offerState.usd_enabled) {
    res.statusCode = 503;
    return res.end(JSON.stringify({
      ok: false,
      code: 'INTERNATIONAL_GATEWAY_PENDING',
      message: 'International USD checkout is currently disabled on the server. Please contact support or enable RAZORPAY_INTERNATIONAL_ENABLED.'
    }));
  }

  const currencyPricing = offerState.pricing[currency];
  const baseAmountMinor = currencyPricing.active_minor; // 9900 paise (24h promo) / 19900 (regular) INR, or 399 cents USD
  const baseAmountMajor = Number((baseAmountMinor / 100).toFixed(2));
  const cleanCouponCode = String(body.coupon_code || '').trim().toUpperCase();
  const requestedProduct = String(body.product || 'sfx_composer_bundle').trim().toLowerCase();
  const SUPABASE_URL = process.env.SUPABASE_URL || 'https://wyjazmiihwjlrkggeeez.supabase.co';
  const hasLocalServiceKey = Boolean((process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim());

  // When running locally without a Supabase service key, delegate to the authoritative
  // Supabase Edge Function so payment_orders + coupon metadata are recorded in Supabase.
  if (!hasLocalServiceKey) {
    try {
      const edgeRes = await fetch(`${SUPABASE_URL}/functions/v1/create-razorpay-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': process.env.SUPABASE_ANON_KEY || 'sb_publishable_UaQZtILaSTJgDudLnAdQ_w_xIe0-xYh'
        },
        body: JSON.stringify({
          email: email,
          currency: currency,
          expected_offer_active: body.expected_offer_active,
          coupon_code: cleanCouponCode,
          product: requestedProduct
        })
      });
      const edgeText = await edgeRes.text();
      res.statusCode = edgeRes.status;
      return res.end(edgeText);
    } catch (proxyErr) {
      console.warn('Edge proxy fallback note, continuing locally:', proxyErr.message);
    }
  }

  // Server-side coupon validation (NEVER trust frontend-submitted prices or discounts)
  let amountMinor = baseAmountMinor;
  let amountMajor = baseAmountMajor;
  let appliedCoupon = null;

  if (cleanCouponCode) {
    try {
      const cpnRes = await fetch(`${SUPABASE_URL}/functions/v1/validate-coupon`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': process.env.SUPABASE_ANON_KEY || 'sb_publishable_UaQZtILaSTJgDudLnAdQ_w_xIe0-xYh'
        },
        body: JSON.stringify({
          coupon_code: cleanCouponCode,
          email: email,
          currency: currency,
          product: requestedProduct
        })
      });
      const cpnData = await cpnRes.json().catch(() => ({ ok: false, message: 'Coupon validation failed.' }));
      if (!cpnRes.ok || !cpnData.ok) {
        res.statusCode = 400;
        return res.end(JSON.stringify({
          ok: false,
          code: cpnData.code || 'INVALID_COUPON',
          message: cpnData.message || 'Invalid or expired coupon code.'
        }));
      }
      amountMajor = Number(cpnData.final_amount);
      amountMinor = Number(cpnData.final_amount_minor || Math.round(amountMajor * 100));
      appliedCoupon = {
        coupon_id: cpnData.coupon_id,
        code: cpnData.code,
        discount_type: cpnData.discount_type,
        discount_value: Number(cpnData.discount_value || 0),
        original_amount: Number(cpnData.original_amount || baseAmountMajor),
        discount_amount: Number(cpnData.discount_amount || 0),
        final_amount: amountMajor
      };
    } catch (cpnErr) {
      console.error('Coupon validation error in create-order:', cpnErr);
      res.statusCode = 502;
      return res.end(JSON.stringify({
        ok: false,
        code: 'COUPON_VALIDATION_ERROR',
        message: 'Unable to validate coupon code right now. Please try again.'
      }));
    }
  }

  const receipt = `sfx_${currency.toLowerCase()}_${Date.now().toString(36)}`;
  const audioStoreEnabled = process.env.ENABLE_AUDIO_EFFECTS_STORE === 'true';
  const productId = body.product_id || (audioStoreEnabled ? 'sfx-composer-bundle' : 'sfx-composer-plugin');
  const productName = body.product_name || 'SFX Composer Ultimate Bundle (Plugin + 6GB SFX Library)';

  try {
    const rzpRes = await makeRazorpayRequest('/v1/orders', 'POST', {
      amount: amountMinor,
      currency: currency,
      receipt: receipt,
      notes: {
        customer_email: email,
        product: productName,
        product_id: productId,
        region_flow: currency === 'USD' ? 'international' : 'india',
        currency: currency,
        price_major: String(amountMajor),
        original_amount: String(baseAmountMajor),
        discount_amount: String(appliedCoupon ? appliedCoupon.discount_amount : 0),
        coupon_code: appliedCoupon ? appliedCoupon.code : '',
        coupon_id: appliedCoupon ? appliedCoupon.coupon_id : '',
        offer_active: String(offerState.offer_active)
      }
    }, rzpKeyId, rzpKeySecret);

    if (!rzpRes.ok) {
      console.error(`Razorpay ${currency} Orders API error:`, rzpRes.data || rzpRes.text);
      res.statusCode = rzpRes.status || 502;
      return res.end(JSON.stringify({
        ok: false,
        code: currency === 'USD' ? 'USD_ORDER_REJECTED' : 'INR_ORDER_REJECTED',
        message: currency === 'USD'
          ? 'Razorpay rejected the USD order. Ensure International Payments (USD) is approved on your Razorpay account.'
          : 'Failed to create order on Razorpay API',
        details: rzpRes.data || rzpRes.text
      }));
    }

    const orderData = rzpRes.data;

    // Strict guard: verify gateway returned the exact requested currency
    if (String(orderData.currency || '').toUpperCase() !== currency) {
      res.statusCode = 502;
      return res.end(JSON.stringify({
        ok: false,
        code: 'CURRENCY_MISMATCH',
        message: `Gateway returned currency ${orderData.currency} instead of ${currency}. Order aborted.`
      }));
    }

    // Cache order in memory with exact currency, minor amount & coupon metadata
    memoryStore.orders.set(orderData.id, {
      id: orderData.id,
      email: email,
      amount: amountMinor,
      currency: currency,
      product_id: productId,
      product_name: productName,
      coupon_id: appliedCoupon ? appliedCoupon.coupon_id : null,
      coupon_code: appliedCoupon ? appliedCoupon.code : null,
      original_amount: baseAmountMajor,
      discount_amount: appliedCoupon ? appliedCoupon.discount_amount : 0,
      status: 'created',
      created_at: new Date().toISOString()
    });

    // Synchronize pending order to Supabase payment_orders
    try {
      await fetch(`${SUPABASE_URL}/rest/v1/rpc/sfx_record_payment_order`, {
        method: 'POST',
        headers: getSupabaseRestHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          p_customer_email: email,
          p_payment_provider: 'razorpay',
          p_provider_order_id: orderData.id,
          p_amount: amountMajor,
          p_currency: currency
        })
      });

      if (appliedCoupon) {
        await fetch(`${SUPABASE_URL}/rest/v1/payment_orders?provider_order_id=eq.${encodeURIComponent(orderData.id)}`, {
          method: 'PATCH',
          headers: getSupabaseRestHeaders({ 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }),
          body: JSON.stringify({
            coupon_id: appliedCoupon.coupon_id,
            coupon_code: appliedCoupon.code,
            original_amount: appliedCoupon.original_amount,
            discount_amount: appliedCoupon.discount_amount
          })
        });
      }
    } catch (dbErr) {
      console.warn('Supabase order sync note (proceeding):', dbErr.message);
    }

    res.statusCode = 200;
    return res.end(JSON.stringify({
      ok: true,
      order_id: orderData.id,
      amount: orderData.amount,
      currency: orderData.currency,
      key_id: rzpKeyId,
      offer_active: offerState.offer_active,
      region_flow: currency === 'USD' ? 'international' : 'india',
      original_amount: baseAmountMajor,
      discount_amount: appliedCoupon ? appliedCoupon.discount_amount : 0,
      final_amount: amountMajor,
      coupon_code: appliedCoupon ? appliedCoupon.code : null
    }));
  } catch (err) {
    console.error(`Error in create${currency}Order:`, err);
    res.statusCode = 500;
    return res.end(JSON.stringify({ ok: false, message: 'Internal server error while creating payment order' }));
  }
}

async function createIndiaOrder(req, res) {
  return createRegionalOrder(req, res, 'INR');
}

async function createInternationalOrder(req, res) {
  return createRegionalOrder(req, res, 'USD');
}

async function handler(req, res) {
  const body = parseBody(req);
  const requested = String(body.currency || 'INR').trim().toUpperCase();
  if (requested === 'USD') return createInternationalOrder(req, res);
  if (requested === 'INR') return createIndiaOrder(req, res);
  return createRegionalOrder(req, res, requested);
}

handler.createIndiaOrder = createIndiaOrder;
handler.createInternationalOrder = createInternationalOrder;

module.exports = handler;
