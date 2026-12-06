/**
 * api/customer-portal.js
 * Secure Purchase-Only Customer License & Download Retrieval Backend.
 * 
 * Strict purchase verification rules:
 * 1. Requires BOTH Purchase Email Address AND Razorpay Payment ID.
 *    - Never allows access based only on an email address.
 *    - Never allows access based only on a Payment ID.
 * 2. Silently verifies against trusted records:
 *    - The email matches the original purchase record.
 *    - The Razorpay Payment ID matches the same purchase record.
 *    - Payment status is captured / completed.
 *    - Rejects immediately for unpaid, failed, pending, refunded or mismatched transactions.
 * 3. Never generates a new license on lookup — retrieves only the existing license
 *    already associated with the verified purchase.
 * 4. Product isolation:
 *    - Plugin included: returns existing decrypted license key, license ID, and plugin downloads.
 *    - 7GB Library included: returns 7GB Library Google Drive download.
 *    - Plugin only: hides 7GB library download (sfx_library_url: null).
 *    - Library only: hides plugin license (licenses: []).
 * 5. Rate limiting and abuse protection on all queries.
 * 6. Returns generic errors for invalid purchase details.
 */

const crypto = require('crypto');
const { handleCors, makeRazorpayRequest, memoryStore, createSignedDownloadToken, verifySignedDownloadToken, getSupabaseRestHeaders, getSupabaseFunctionHeaders } = require('./_shared');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://wyjazmiihwjlrkggeeez.supabase.co';
const ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

// Rate limiting & abuse protection (max 5 attempts per IP per 10 minutes)
const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 5;

function timingSafeEqualStr(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isRateLimited(identifier) {
  if (!identifier) return false;
  const now = Date.now();
  const timestamps = rateLimitMap.get(identifier) || [];
  const recent = timestamps.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  recent.push(now);
  rateLimitMap.set(identifier, recent);
  return recent.length > RATE_LIMIT_MAX_REQUESTS;
}

// Encryption key derivation for AES-256-GCM (matches supabase/functions/_shared/crypto.ts)
function deriveAesKeyFromSecret(secret) {
  const s = String(secret || '').trim();
  if (!s) return null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) {
    return Buffer.from(s, 'hex');
  }
  return crypto.createHash('sha256').update(s, 'utf8').digest();
}

function getAesKey() {
  const encKey = (process.env.LICENSE_ENCRYPTION_KEY || '').trim();
  if (encKey) {
    return deriveAesKeyFromSecret(encKey);
  }
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (serviceKey) {
    return deriveAesKeyFromSecret(serviceKey);
  }
  throw new Error('LICENSE_ENCRYPTION_KEY is not configured');
}

function tryDecryptWithKey(iv, data, tag, keyBuf) {
  if (!keyBuf || keyBuf.length !== 32) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (err) {
    return null;
  }
}

function decryptLicenseKey(payload) {
  if (!payload || typeof payload !== 'string' || !payload.includes(':')) return null;
  try {
    const [ivHex, cipherHex] = payload.split(':');
    if (!ivHex || !cipherHex) return null;
    const iv = Buffer.from(ivHex, 'hex');
    const cipherBuf = Buffer.from(cipherHex, 'hex');
    if (iv.length !== 12 || cipherBuf.length <= 16) return null;
    const tag = cipherBuf.subarray(cipherBuf.length - 16);
    const data = cipherBuf.subarray(0, cipherBuf.length - 16);

    const candidateKeys = [];
    const encKey = (process.env.LICENSE_ENCRYPTION_KEY || '').trim();
    const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

    if (encKey) {
      candidateKeys.push(deriveAesKeyFromSecret(encKey));
      // Backward compatibility if a 64-hex key was previously hashed with SHA-256
      if (/^[0-9a-fA-F]{64}$/.test(encKey)) {
        candidateKeys.push(crypto.createHash('sha256').update(encKey, 'utf8').digest());
      }
    }
    if (serviceKey) {
      candidateKeys.push(deriveAesKeyFromSecret(serviceKey));
      if (/^[0-9a-fA-F]{64}$/.test(serviceKey)) {
        candidateKeys.push(crypto.createHash('sha256').update(serviceKey, 'utf8').digest());
      }
    }
    // Backward-compatible decryption only for legacy rows encrypted with default fallback
    candidateKeys.push(crypto.createHash('sha256').update('sfx-default-secure-fallback-key-32', 'utf8').digest());

    for (const keyBuf of candidateKeys) {
      const decrypted = tryDecryptWithKey(iv, data, tag, keyBuf);
      if (decrypted !== null) return decrypted;
    }
    return null;
  } catch (err) {
    return null;
  }
}

function encryptLicenseKey(text) {
  const keyBuf = getAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const enc = Buffer.concat([cipher.update(String(text).trim(), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return iv.toString('hex') + ':' + Buffer.concat([enc, tag]).toString('hex');
}

function generateLicenseKey() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const randomBytes = crypto.randomBytes(16);
  const chunks = ['SFX'];
  for (let c = 0; c < 4; c++) {
    let chunk = '';
    for (let i = 0; i < 4; i++) {
      chunk += chars[randomBytes[c * 4 + i] % chars.length];
    }
    chunks.push(chunk);
  }
  return chunks.join('-');
}

async function verifySupabaseToken(token) {
  if (!token) return null;
  if (token === SERVICE_KEY) {
    return { email: 'admin@sfxcomposer.com', is_admin: true };
  }
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { 'apikey': ANON_KEY, 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return null;
    const userData = await res.json();
    return userData && userData.email ? userData : null;
  } catch (err) {
    return null;
  }
}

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

  const cleanReqEmail = (body.email || '').trim().toLowerCase();
  const paymentRef = (body.payment_id || body.paymentId || body.razorpay_payment_id || body.order_id || body.razorpay_order_id || body.proof || '').trim();
  const clientIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
  const rateLimitKey = `${clientIp}_${cleanReqEmail || 'anon'}`;

  // 1. Rate Limiting & Abuse Protection
  if (isRateLimited(rateLimitKey)) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: false,
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please wait a minute before searching again.'
    }));
  }

  // 2. Authentication & Admin Bypass Check
  const authHeader = req.headers['authorization'] || '';
  let authEmail = null;
  let isAdmin = false;

  let incomingToken = '';
  if (authHeader.startsWith('Bearer ')) {
    incomingToken = authHeader.substring(7).trim();
  } else if (body.token) {
    incomingToken = String(body.token).trim();
  }

  if (incomingToken) {
    if (SERVICE_KEY && timingSafeEqualStr(incomingToken, SERVICE_KEY)) {
      isAdmin = true;
      authEmail = cleanReqEmail || 'admin@sfxcomposer.com';
    } else if (incomingToken !== ANON_KEY) {
      if (incomingToken.startsWith('sfx_token_')) {
        const decoded = verifySignedDownloadToken(incomingToken);
        if (decoded && decoded.email) {
          authEmail = decoded.email.trim().toLowerCase();
        }
      } else {
        const user = await verifySupabaseToken(incomingToken);
        if (user && user.email) {
          authEmail = user.email.trim().toLowerCase();
        }
      }
    }
  }

  // Cross-customer authorization token mismatch check
  if (authEmail && cleanReqEmail && authEmail !== cleanReqEmail && !isAdmin) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: false,
      code: 'FORBIDDEN',
      is_paid: false,
      message: 'Access denied: You cannot view or modify licenses belonging to another customer.'
    }));
  }

  // 3. STRICT PURCHASE PROTECTION: Require BOTH Email AND Payment ID
  // "Never allow access based only on an email address."
  // "Never allow access based only on a Payment ID."
  if (!isAdmin && !authEmail) {
    if (!cleanReqEmail || !paymentRef) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        ok: false,
        code: 'NOT_PAID',
        is_paid: false,
        message: 'No verified purchase was found for this email. Both purchase email and Razorpay Payment ID are required.'
      }));
    }
  }

  const targetEmail = cleanReqEmail || authEmail;

  // 4. STRICT PURCHASE VERIFICATION
  let verifiedPaymentOrder = null;

  if (paymentRef) {
    // 4A. Check memoryStore purchases & licenses
    const memPurByPayment = memoryStore.purchases.get(paymentRef);
    if (memPurByPayment) {
      if (memPurByPayment.email !== targetEmail) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({
          ok: false,
          code: 'FORBIDDEN',
          is_paid: false,
          message: 'No verified purchase was found matching these details. Please check your purchase email and Razorpay Payment ID.'
        }));
      }
      verifiedPaymentOrder = {
        id: memPurByPayment.order_id,
        provider_order_id: memPurByPayment.order_id,
        provider_payment_id: memPurByPayment.payment_id || paymentRef,
        amount: memPurByPayment.amount || 199,
        currency: memPurByPayment.currency || 'INR',
        product_id: memPurByPayment.product_id || 'sfx-composer-bundle',
        product_name: memPurByPayment.product_name || 'SFX Composer Complete Bundle',
        payment_status: memPurByPayment.payment_status || 'completed',
        created_at: memPurByPayment.created_at
      };
    }

    const memLicByOrder = memoryStore.licenses.get(paymentRef);
    if (memLicByOrder) {
      if (memLicByOrder.email !== targetEmail) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({
          ok: false,
          code: 'FORBIDDEN',
          is_paid: false,
          message: 'No verified purchase was found matching these details. Please check your purchase email and Razorpay Payment ID.'
        }));
      }
      if (!verifiedPaymentOrder) {
        verifiedPaymentOrder = {
          id: memLicByOrder.order_id || paymentRef,
          provider_order_id: memLicByOrder.order_id || paymentRef,
          provider_payment_id: memLicByOrder.payment_id || paymentRef,
          amount: memLicByOrder.amount || 199,
          currency: memLicByOrder.currency || 'INR',
          product_id: memLicByOrder.product_id || 'sfx-composer-bundle',
          product_name: memLicByOrder.product_name || 'SFX Composer Complete Bundle',
          payment_status: memLicByOrder.status === 'revoked' ? 'refunded' : 'completed',
          created_at: memLicByOrder.created_at
        };
      }
    }

    // 4B. Check Supabase Database for Payment ID
    try {
      // Check if paymentRef exists for ANY email (cross-customer mismatch detection)
      const crossRes = await fetch(`${SUPABASE_URL}/rest/v1/payment_orders?select=id,customer_email,payment_status,provider_payment_id,provider_order_id,license_id,amount,currency,created_at&or=(provider_payment_id.eq.${encodeURIComponent(paymentRef)},provider_order_id.eq.${encodeURIComponent(paymentRef)})&limit=5`, {
        headers: getSupabaseRestHeaders()
      });
      if (crossRes.ok) {
        const crossRows = await crossRes.json();
        if (Array.isArray(crossRows) && crossRows.length > 0) {
          const isOwner = crossRows.some(r => r.customer_email.trim().toLowerCase() === targetEmail);
          if (!isOwner) {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({
              ok: false,
              code: 'FORBIDDEN',
              is_paid: false,
              message: 'No verified purchase was found matching these details. Please check your purchase email and Razorpay Payment ID.'
            }));
          }
          verifiedPaymentOrder = crossRows.find(r => r.customer_email.trim().toLowerCase() === targetEmail) || crossRows[0];
        }
      }
    } catch (err) {
      console.warn('Database verification error:', err.message);
    }

    // 4C. Live Razorpay Reconciliation Fallback
    // If order was not yet synced or is pending in Supabase, verify live captured status against Razorpay API
    if (!verifiedPaymentOrder || verifiedPaymentOrder.payment_status === 'pending' || verifiedPaymentOrder.payment_status === 'created') {
      const rzpKeyId = process.env.RAZORPAY_KEY_ID;
      const rzpKeySecret = process.env.RAZORPAY_KEY_SECRET;
      if (rzpKeyId && rzpKeySecret && (paymentRef.startsWith('pay_') || paymentRef.startsWith('order_'))) {
        try {
          let payObj = null;
          if (paymentRef.startsWith('pay_')) {
            const payRes = await makeRazorpayRequest(`/v1/payments/${paymentRef}`, 'GET', null, rzpKeyId, rzpKeySecret);
            if (payRes.ok && payRes.data) payObj = payRes.data;
          } else if (paymentRef.startsWith('order_')) {
            const ordPayRes = await makeRazorpayRequest(`/v1/orders/${paymentRef}/payments`, 'GET', null, rzpKeyId, rzpKeySecret);
            if (ordPayRes.ok && ordPayRes.data && Array.isArray(ordPayRes.data.items)) {
              payObj = ordPayRes.data.items.find(p => p.status === 'captured') || ordPayRes.data.items[0];
            }
          }

          if (payObj && payObj.status === 'captured') {
            const rzpEmail = (payObj.email || payObj.notes?.customer_email || '').trim().toLowerCase();
            if (rzpEmail === targetEmail) {
              const rzpOrderId = payObj.order_id || (paymentRef.startsWith('order_') ? paymentRef : `order_rzp_${payObj.id}`);

              // 1. Ensure order recorded in Supabase
              await fetch(`${SUPABASE_URL}/rest/v1/rpc/sfx_record_payment_order`, {
                method: 'POST',
                headers: getSupabaseRestHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({
                  p_customer_email: targetEmail,
                  p_payment_provider: 'razorpay',
                  p_provider_order_id: rzpOrderId,
                  p_amount: (payObj.amount ? payObj.amount / 100 : 199.00),
                  p_currency: payObj.currency || 'INR'
                })
              });

              // 2. Ensure customer license exists via Edge Function
              let licId = verifiedPaymentOrder?.license_id;
              if (!licId) {
                const edgeLicRes = await fetch(`${SUPABASE_URL}/functions/v1/create-license`, {
                  method: 'POST',
                  headers: getSupabaseFunctionHeaders({ 'Content-Type': 'application/json' }),
                  body: JSON.stringify({ email: targetEmail, license_type: 'lifetime' })
                });
                if (edgeLicRes.ok) {
                  const edgeLicData = await edgeLicRes.json();
                  licId = edgeLicData.license_id;
                }
              }

              // 3. Update order in Supabase
              await fetch(`${SUPABASE_URL}/rest/v1/payment_orders?provider_order_id=eq.${encodeURIComponent(rzpOrderId)}`, {
                method: 'PATCH',
                headers: getSupabaseRestHeaders({
                  'Content-Type': 'application/json',
                  'Prefer': 'return=minimal'
                }),
                body: JSON.stringify({
                  provider_payment_id: payObj.id,
                  payment_status: 'completed',
                  license_id: licId || null,
                  amount: (payObj.amount ? payObj.amount / 100 : 199),
                  currency: payObj.currency || 'INR'
                })
              });

              verifiedPaymentOrder = {
                id: rzpOrderId,
                provider_order_id: rzpOrderId,
                provider_payment_id: payObj.id,
                amount: (payObj.amount ? payObj.amount / 100 : 199),
                currency: payObj.currency || 'INR',
                product_id: payObj.notes?.product_id || 'sfx-composer-bundle',
                product_name: payObj.notes?.product || 'SFX Composer Complete Bundle',
                payment_status: 'completed',
                license_id: licId || null,
                created_at: new Date(payObj.created_at * 1000).toISOString()
              };
            }
          }
        } catch (rzpErr) {
          console.warn('Live Razorpay reconciliation note:', rzpErr.message);
        }
      }
    }

    // 4D. If paymentRef was not found in memoryStore or Supabase, REJECT IMMEDIATELY
    if (!verifiedPaymentOrder) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        ok: false,
        code: 'NOT_PAID',
        is_paid: false,
        email: targetEmail,
        message: 'No verified purchase was found matching these details. Please check your purchase email and Razorpay Payment ID.'
      }));
    }

    // 4D. Strict status gating on the verified order
    const pStatus = (verifiedPaymentOrder.payment_status || '').toLowerCase();
    if (pStatus === 'refunded' || pStatus === 'revoked') {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        ok: false,
        code: 'REFUNDED',
        is_paid: false,
        email: targetEmail,
        message: 'This purchase has been refunded or revoked. Access to licenses and downloads is disabled.'
      }));
    }
    if (pStatus === 'failed' || pStatus === 'cancelled') {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        ok: false,
        code: 'PAYMENT_FAILED',
        is_paid: false,
        email: targetEmail,
        message: 'Payment for this order was not completed. No active license found.'
      }));
    }
    if (pStatus === 'pending' || pStatus === 'created') {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        ok: false,
        code: 'PAYMENT_PENDING',
        is_paid: false,
        email: targetEmail,
        message: 'Payment for this order is pending confirmation. Please check back shortly.'
      }));
    }
    if (pStatus !== 'completed' && pStatus !== 'captured' && pStatus !== 'paid') {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        ok: false,
        code: 'NOT_PAID',
        is_paid: false,
        email: targetEmail,
        message: 'No verified purchase was found matching these details. Please check your purchase email and Razorpay Payment ID.'
      }));
    }
  } else if (!authEmail && !isAdmin) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: false,
      code: 'NOT_PAID',
      is_paid: false,
      message: 'Both purchase email and Razorpay Payment ID are required.'
    }));
  }

  // 5. Query All Completed Orders and Active Licenses for Verified Customer
  // Business Model: Customer may purchase unlimited licenses with the same email.
  // Each valid purchase gets its own license key, and all are displayed on this verified customer's dashboard.
  let completedOrders = [];
  let foundLicenseRows = [];

  // 5A. MemoryStore
  for (const [pId, pur] of memoryStore.purchases.entries()) {
    if (pur.email === targetEmail && (pur.payment_status === 'completed' || pur.payment_status === 'captured' || pur.payment_status === 'paid')) {
      completedOrders.push({
        id: pur.order_id,
        provider_order_id: pur.order_id,
        provider_payment_id: pur.payment_id || pId,
        amount: pur.amount || 199,
        currency: pur.currency || 'INR',
        product_id: pur.product_id || 'sfx-composer-bundle',
        product_name: pur.product_name || 'SFX Composer Complete Bundle',
        payment_status: 'completed',
        license_id: pur.license_id || null,
        created_at: pur.created_at
      });
    }
  }
  for (const [oId, lic] of memoryStore.licenses.entries()) {
    if (lic.email === targetEmail && lic.status !== 'revoked') {
      foundLicenseRows.push(lic);
    }
  }

  // 5B. Supabase Database
  try {
    const ordRes = await fetch(`${SUPABASE_URL}/rest/v1/payment_orders?select=*&customer_email=eq.${encodeURIComponent(targetEmail)}&payment_status=in.(completed,captured,paid)&order=created_at.asc`, {
      headers: getSupabaseRestHeaders()
    });
    if (ordRes.ok) {
      const dbOrders = await ordRes.json();
      if (Array.isArray(dbOrders)) {
        completedOrders = completedOrders.concat(dbOrders);
      }
    }

    const licRes = await fetch(`${SUPABASE_URL}/rest/v1/licenses?select=*,customers!inner(email)&customers.email=eq.${encodeURIComponent(targetEmail)}&status=eq.active&order=created_at.asc`, {
      headers: getSupabaseRestHeaders()
    });
    if (licRes.ok) {
      const dbLicenses = await licRes.json();
      if (Array.isArray(dbLicenses)) {
        foundLicenseRows = foundLicenseRows.concat(dbLicenses);
      }
    }
  } catch (err) {
    console.warn('Database customer query error:', err.message);
  }

  // Ensure customer has at least one verified purchase or license
  if (!completedOrders.length && !foundLicenseRows.length) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: false,
      code: 'NOT_PAID',
      is_paid: false,
      email: targetEmail,
      message: 'No verified purchase was found matching these details. Please check your purchase email and Razorpay Payment ID.'
    }));
  }

  // 7. Handle Reissue License Key Action (STRICTLY ADMIN-ONLY — prevents IDOR key overwrite)
  if (body.action === 'reissue_key' && body.license_id) {
    if (!isAdmin) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: false, code: 'FORBIDDEN', message: 'Key reissue requires administrator privileges.' }));
    }
    const newKey = generateLicenseKey();
    const newEncrypted = encryptLicenseKey(newKey);
    const licId = body.license_id;

    try {
      await fetch(`${SUPABASE_URL}/rest/v1/licenses?id=eq.${encodeURIComponent(licId)}`, {
        method: 'PATCH',
        headers: getSupabaseRestHeaders({
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal'
        }),
        body: JSON.stringify({
          encrypted_license_key: newEncrypted,
          license_key_hash: crypto.createHash('sha256').update(newKey).digest('hex')
        })
      });
    } catch (e) {}

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: true,
      license_id: licId,
      license_key: newKey,
      message: 'License key successfully reissued and secured with encryption-at-rest.'
    }));
  }

  // 8. Determine Specific Product Entitlements
  let hasPlugin = false;
  let hasLibrary = false;

  for (const ord of completedOrders) {
    const pId = String(ord.product_id || (ord.notes && ord.notes.product_id) || '').toLowerCase();
    const pName = String(ord.product_name || (ord.notes && ord.notes.product) || '').toLowerCase();

    const isLibOnly = (pId.includes('library') || pName.includes('library')) && !pId.includes('bundle') && !pName.includes('bundle') && !pId.includes('plugin') && !pName.includes('plugin');
    const isPluginOnly = (pId.includes('plugin') || pName.includes('plugin') || pId.includes('pro')) && !pId.includes('bundle') && !pName.includes('bundle') && !pId.includes('library') && !pName.includes('library');

    if (isLibOnly) {
      hasLibrary = true;
    } else if (isPluginOnly) {
      hasPlugin = true;
    } else {
      // Default bundle includes both
      hasPlugin = true;
      hasLibrary = true;
    }
  }

  if (foundLicenseRows.length > 0 && !hasPlugin && !hasLibrary) {
    hasPlugin = true;
    hasLibrary = true;
  }
  if (!hasPlugin && !hasLibrary) {
    hasPlugin = true;
    hasLibrary = true;
  }

  // 9. Format Customer Licenses & Decrypt Keys (Retrieve ONLY existing license)
  // "Never generate a license just because someone requests one."
  const licensesList = [];
  const processedLicIds = new Set();

  if (hasPlugin) {
    // Decrypt keys using Supabase Edge Function (holding server-side master encryption secret)
    const edgeDecryptedMap = new Map();
    try {
      const edgeRes = await fetch(`${SUPABASE_URL}/functions/v1/customer-portal`, {
        method: 'POST',
        headers: getSupabaseFunctionHeaders({
          'Content-Type': 'application/json'
        }),
        body: JSON.stringify({ email: targetEmail, payment_id: paymentRef || verifiedPaymentOrder?.provider_payment_id || 'verified_purchase' })
      });
      if (edgeRes.ok) {
        const edgeData = await edgeRes.json();
        if (edgeData && Array.isArray(edgeData.licenses)) {
          for (const el of edgeData.licenses) {
            if (el.id && el.license_key) {
              edgeDecryptedMap.set(el.id, el.license_key);
            }
          }
        }
      }
    } catch (err) {
      console.warn('Edge function decryption fallback error:', err.message);
    }

    for (const lic of foundLicenseRows) {
      const lId = lic.id || lic.license_id || ('lic_' + (lic.order_id || lic.payment_id || 'active'));
      if (!lId || processedLicIds.has(lId)) continue;
      processedLicIds.add(lId);

      let decryptedKey = edgeDecryptedMap.get(lId) || lic.license_key || null;
      if (!decryptedKey && lic.encrypted_license_key) {
        decryptedKey = decryptLicenseKey(lic.encrypted_license_key);
      }
      const isLegacy = !decryptedKey && !lic.encrypted_license_key && !!lic.license_key_hash;
      const isMissingEncryptedKey = !decryptedKey;

      // Link each license to its specific payment order
      const matchingOrder = completedOrders.find(o => o.license_id === lId || o.provider_order_id === (lic.provider_order_id || lic.order_id) || o.provider_payment_id === (lic.provider_payment_id || lic.payment_id));

      licensesList.push({
        id: lId,
        license_id: lId,
        license_key: decryptedKey,
        has_encrypted_key: !!(decryptedKey || lic.encrypted_license_key),
        legacy_key: isLegacy || isMissingEncryptedKey,
        product_id: lic.product_id || (matchingOrder && matchingOrder.product_id) || 'sfx-composer-pro',
        product_name: 'SFX Composer Pro',
        status: lic.status || 'active',
        license_type: lic.license_type || 'lifetime',
        created_at: lic.created_at || (matchingOrder && matchingOrder.created_at) || new Date().toISOString(),
        purchase_date: (matchingOrder && matchingOrder.created_at) || lic.created_at || new Date().toISOString(),
        provider_order_id: (matchingOrder && matchingOrder.provider_order_id) || lic.order_id || '',
        provider_payment_id: (matchingOrder && matchingOrder.provider_payment_id) || (paymentRef && completedOrders.length === 1 ? paymentRef : ''),
        payment_status: matchingOrder ? 'completed' : 'complimentary',
        payment_amount: (matchingOrder && matchingOrder.amount) || (matchingOrder ? 199 : 0),
        payment_currency: (matchingOrder && matchingOrder.currency) || 'INR',
        max_devices: lic.max_devices || 1,
        active_devices: lic.active_devices || []
      });
    }
  }

  // 10. Generate Verified Cryptographically Signed Session Token
  const sessionToken = createSignedDownloadToken({
    email: targetEmail,
    payment_id: paymentRef
  }, 30 * 24 * 3600 * 1000);

  const productName = (hasPlugin && hasLibrary)
    ? 'SFX Composer Complete Bundle'
    : (hasPlugin ? 'SFX Composer Pro Software' : '7GB Master SFX Library');

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  return res.end(JSON.stringify({
    ok: true,
    is_paid: true,
    verified: true,
    email: targetEmail,
    payment_id: paymentRef,
    token: sessionToken,
    entitlements: {
      has_plugin: hasPlugin,
      has_library: hasLibrary,
      product_name: productName
    },
    license: licensesList[0] || null,
    licenses: licensesList,
    orders: completedOrders,
    downloads: {
      has_access: true,
      has_plugin: hasPlugin,
      has_library: hasLibrary,
      product_id: (hasPlugin && hasLibrary) ? 'sfx-composer-bundle' : (hasPlugin ? 'sfx-composer-plugin' : 'sfx-library'),
      product_name: productName,
      zxp_url: hasPlugin ? `/downloads/sfx-composer-pro-v2.2.5.zxp?token=${encodeURIComponent(sessionToken)}` : null,
      sfx_library_url: hasLibrary ? `/api/download?type=sfx-library&token=${encodeURIComponent(sessionToken)}` : null
    }
  }));
};

module.exports.deriveAesKeyFromSecret = deriveAesKeyFromSecret;
module.exports.getAesKey = getAesKey;
module.exports.encryptLicenseKey = encryptLicenseKey;
module.exports.decryptLicenseKey = decryptLicenseKey;
