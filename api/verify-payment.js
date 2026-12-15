/**
 * api/verify-payment.js
 * Vercel Serverless Function / Node.js endpoint: Cryptographic signature & amount verification.
 * Automatically generates license and unlocks Google Drive product delivery upon payment.
 */

const { handleCors, verifyHmacSha256, makeRazorpayRequest, generateLicenseKey, memoryStore, createSignedDownloadToken, getSupabaseRestHeaders, getSupabaseFunctionHeaders } = require('./_shared');

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: false, message: 'Method Not Allowed' }));
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  } else if (!body) {
    body = {};
  }

  const {
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
    email,
    name
  } = body;

  if (!razorpay_order_id || !razorpay_payment_id || !email) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: false,
      message: 'Missing required parameters (razorpay_order_id, razorpay_payment_id, email).'
    }));
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const rzpKeyId = process.env.RAZORPAY_KEY_ID;
  const rzpKeySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!rzpKeySecret) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: false,
      code: 'MISSING_SECRET',
      message: 'RAZORPAY_KEY_SECRET is not configured on the backend.'
    }));
  }

  // 1. Cryptographic HMAC-SHA256 Signature Verification
  const payload = `${razorpay_order_id}|${razorpay_payment_id}`;
  const isSignatureValid = verifyHmacSha256(payload, razorpay_signature || '', rzpKeySecret);

  if (!isSignatureValid) {
    console.error('Invalid signature attempt for order:', razorpay_order_id, 'payment:', razorpay_payment_id);
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: false,
      code: 'INVALID_SIGNATURE',
      message: 'Razorpay payment signature verification failed. Untrusted payment.'
    }));
  }

  // 2. Query Razorpay API for live capture & authoritative discounted amount check
  const { getOfferState } = require('./offer');
  const activeOffer = getOfferState();
  const cachedOrderCheck = memoryStore.orders.get(razorpay_order_id);
  const expectedAmountMinor = (cachedOrderCheck && cachedOrderCheck.amount) ? Number(cachedOrderCheck.amount) : activeOffer.active_price_paise;
  const expectedCurrency = (cachedOrderCheck && cachedOrderCheck.currency) ? String(cachedOrderCheck.currency).toUpperCase() : 'INR';

  if (rzpKeyId && rzpKeySecret) {
    try {
      const rzpPayRes = await makeRazorpayRequest(`/v1/payments/${razorpay_payment_id}`, 'GET', null, rzpKeyId, rzpKeySecret);
      if (rzpPayRes.ok && rzpPayRes.data) {
        const payData = rzpPayRes.data;
        if (Number(payData.amount) !== expectedAmountMinor || String(payData.currency || '').toUpperCase() !== expectedCurrency) {
          console.error(`Amount mismatch: expected ${expectedAmountMinor} ${expectedCurrency}, got ${payData.amount} ${payData.currency}`);
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({
            ok: false,
            code: 'AMOUNT_MISMATCH',
            message: `Payment amount mismatch: expected ${expectedCurrency} ${(expectedAmountMinor / 100).toFixed(2)}, got ${payData.currency} ${(payData.amount / 100).toFixed(2)}`
          }));
        }

        if (payData.status !== 'captured' && payData.status !== 'authorized') {
          console.warn(`Payment ${razorpay_payment_id} status is ${payData.status}`);
        }
      }
    } catch (apiErr) {
      console.warn('Note: Razorpay API payment lookup check failed (proceeding with verified signature):', apiErr.message);
    }
  }

  // 3. Idempotency Check: check if already processed
  if (memoryStore.processedPayments.has(razorpay_payment_id)) {
    const existing = memoryStore.licenses.get(razorpay_order_id);
    if (existing) {
      const existingToken = createSignedDownloadToken({
        email: cleanEmail,
        payment_id: razorpay_payment_id
      }, 30 * 24 * 3600 * 1000);

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        ok: true,
        verified: true,
        license_key: existing.license_key,
        email: cleanEmail,
        order_id: razorpay_order_id,
        payment_id: razorpay_payment_id,
        token: existingToken,
        already_processed: true,
        downloads: {
          version: 'v2.2.7',
          zxp_url: `/downloads/sfx-composer-pro-v2.2.7.zxp?token=${encodeURIComponent(existingToken)}`,
          sfx_library_url: `/api/download?type=sfx-library&token=${encodeURIComponent(existingToken)}`
        }
      }));
    }
  }

  // 4. Product & Entitlement Isolation
  const cachedOrder = memoryStore.orders.get(razorpay_order_id);
  const audioStoreEnabled = process.env.ENABLE_AUDIO_EFFECTS_STORE === 'true';
  const productId = body.product_id || (cachedOrder && cachedOrder.product_id) || (audioStoreEnabled ? 'sfx-composer-bundle' : 'sfx-composer-plugin');
  const pIdLower = String(productId).toLowerCase();
  const defaultName = (pIdLower.includes('library') && !pIdLower.includes('bundle') && !pIdLower.includes('plugin'))
    ? '7GB Master SFX Library'
    : ((pIdLower.includes('plugin') || pIdLower.includes('pro')) && !pIdLower.includes('bundle') && !pIdLower.includes('library'))
      ? 'SFX Composer Pro Software'
      : 'SFX Composer Complete Bundle';
  const productName = body.product_name || (cachedOrder && cachedOrder.product_name) || defaultName;
  const pNameLower = String(productName).toLowerCase();

  const isLibOnly = (pIdLower.includes('library') || pNameLower.includes('library')) && !pIdLower.includes('bundle') && !pNameLower.includes('bundle') && !pIdLower.includes('plugin') && !pNameLower.includes('plugin');
  const isPluginOnly = (pIdLower.includes('plugin') || pNameLower.includes('plugin') || pIdLower.includes('pro')) && !pIdLower.includes('bundle') && !pNameLower.includes('bundle') && !pIdLower.includes('library') && !pNameLower.includes('library');

  const hasPlugin = !isLibOnly;
  const hasLibrary = !isPluginOnly;

  // Generate unique license key (only if customer purchased plugin or bundle)
  let licenseKey = hasPlugin ? generateLicenseKey() : null;

  // 4.5. Synchronize with Supabase Database
  let dbLicenseId = null;
  let dbLicenseKey = null;

  try {
    const SUPABASE_URL = process.env.SUPABASE_URL || 'https://wyjazmiihwjlrkggeeez.supabase.co';

    // 1. Record pending order if not already in payment_orders
    const verifiedCurrency = (cachedOrder && cachedOrder.currency) || String(body.currency || 'INR').trim().toUpperCase();
    const verifiedAmountMajor = (cachedOrder && cachedOrder.amount)
      ? Number((cachedOrder.amount / 100).toFixed(2))
      : (body.amount ? Number((body.amount / 100).toFixed(2)) : (verifiedCurrency === 'USD' ? (activeOffer.pricing.USD.active_minor / 100) : activeOffer.active_price_inr));

    await fetch(`${SUPABASE_URL}/rest/v1/rpc/sfx_record_payment_order`, {
      method: 'POST',
      headers: getSupabaseRestHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        p_customer_email: cleanEmail,
        p_payment_provider: 'razorpay',
        p_provider_order_id: razorpay_order_id,
        p_amount: verifiedAmountMajor,
        p_currency: verifiedCurrency
      })
    });

    // 2. Issue encrypted license if plugin included
    if (hasPlugin) {
      const edgeLicRes = await fetch(`${SUPABASE_URL}/functions/v1/create-license`, {
        method: 'POST',
        headers: getSupabaseFunctionHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          email: cleanEmail,
          name: name || '',
          license_type: 'lifetime'
        })
      });
      if (edgeLicRes.ok) {
        const edgeData = await edgeLicRes.json();
        dbLicenseId = edgeData.license_id;
        dbLicenseKey = edgeData.license_key;
      }
    }

    // 3. Mark payment completed in payment_orders
    await fetch(`${SUPABASE_URL}/rest/v1/payment_orders?provider_order_id=eq.${encodeURIComponent(razorpay_order_id)}`, {
      method: 'PATCH',
      headers: getSupabaseRestHeaders({
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      }),
      body: JSON.stringify({
        provider_payment_id: razorpay_payment_id,
        payment_status: 'completed',
        license_id: dbLicenseId || null,
        amount: verifiedAmountMajor,
        currency: verifiedCurrency,
        signature: razorpay_signature || null,
        customer_name: name || null
      })
    });

    // 4. Record coupon redemption atomically & idempotently ONLY after verified payment
    if (cachedOrder && cachedOrder.coupon_id) {
      await fetch(`${SUPABASE_URL}/rest/v1/rpc/sfx_record_coupon_redemption_v1`, {
        method: 'POST',
        headers: getSupabaseRestHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          p_coupon_id: cachedOrder.coupon_id,
          p_coupon_code: cachedOrder.coupon_code || '',
          p_customer_email: cleanEmail,
          p_razorpay_order_id: razorpay_order_id,
          p_razorpay_payment_id: razorpay_payment_id,
          p_currency: verifiedCurrency,
          p_original_amount: Number(cachedOrder.original_amount || verifiedAmountMajor),
          p_discount_amount: Number(cachedOrder.discount_amount || 0),
          p_final_amount: verifiedAmountMajor
        })
      });
    }
  } catch (syncErr) {
    console.warn('Database synchronization note:', syncErr.message);
  }

  const finalLicenseKey = dbLicenseKey || licenseKey;
  const licenseId = dbLicenseId || ('lic_' + razorpay_order_id.replace(/^order_/, ''));

  // 5. Save order & license state
  memoryStore.processedPayments.add(razorpay_payment_id);
  
  // Record verified purchase
  const fallbackMajor = (cachedOrder && cachedOrder.amount)
    ? Number((cachedOrder.amount / 100).toFixed(2))
    : (body.amount ? Number((body.amount / 100).toFixed(2)) : activeOffer.active_price_inr);
  const resolvedCur = (cachedOrder && cachedOrder.currency) ? String(cachedOrder.currency).toUpperCase() : 'INR';

  memoryStore.purchases.set(razorpay_payment_id, {
    order_id: razorpay_order_id,
    payment_id: razorpay_payment_id,
    email: cleanEmail,
    name: name || '',
    amount: fallbackMajor,
    currency: resolvedCur,
    product_id: productId,
    product_name: productName,
    payment_status: 'completed',
    license_id: licenseId,
    created_at: new Date().toISOString()
  });

  // Record active product entitlement
  memoryStore.entitlements.set(cleanEmail, {
    email: cleanEmail,
    product_id: productId,
    product_name: productName,
    status: 'active',
    granted_by: 'payment',
    created_at: new Date().toISOString()
  });

  // Record active license if plugin is owned
  if (hasPlugin) {
    memoryStore.licenses.set(razorpay_order_id, {
      id: licenseId,
      license_id: licenseId,
      license_key: finalLicenseKey,
      order_id: razorpay_order_id,
      payment_id: razorpay_payment_id,
      email: cleanEmail,
      name: name || '',
      product_id: productId,
      product_name: productName,
      amount: fallbackMajor,
      currency: resolvedCur,
      status: 'active',
      created_at: new Date().toISOString()
    });
  }

  const sessionToken = createSignedDownloadToken({
    email: cleanEmail,
    payment_id: razorpay_payment_id
  }, 30 * 24 * 3600 * 1000);

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  return res.end(JSON.stringify({
    ok: true,
    verified: true,
    license_key: finalLicenseKey,
    email: cleanEmail,
    order_id: razorpay_order_id,
    payment_id: razorpay_payment_id,
    token: sessionToken,
    amount: fallbackMajor,
    final_amount: fallbackMajor,
    currency: resolvedCur,
    delivery: {
      mode: 'web_dashboard',
      status: 'ready',
      info: hasPlugin ? 'License generated and ready for instant activation in My License & Downloads.' : 'Master SFX Library unlocked.'
    },
    downloads: {
      version: 'v2.2.7',
      zxp_url: hasPlugin ? `/downloads/sfx-composer-pro-v2.2.7.zxp?token=${encodeURIComponent(sessionToken)}` : null,
      sfx_library_url: hasLibrary ? `/api/download?type=sfx-library&token=${encodeURIComponent(sessionToken)}` : null
    }
  }));
};
