/**
 * api/payment-webhook.js
 * Vercel Serverless Function / Node.js endpoint: Razorpay Webhook Handler.
 * Verifies webhook signature and ensures license issuance even if user closes browser before callback.
 */

const crypto = require('crypto');
const { handleCors, generateLicenseKey, memoryStore } = require('./_shared');

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: false, message: 'Method Not Allowed' }));
  }

  const signature = req.headers['x-razorpay-signature'];
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();

  // Read raw body (prefer req.rawBody preserved by server.js before JSON parsing)
  let rawBody = '';
  if (typeof req.rawBody === 'string') {
    rawBody = req.rawBody;
  } else if (Buffer.isBuffer(req.rawBody)) {
    rawBody = req.rawBody.toString('utf8');
  } else if (typeof req.body === 'string') {
    rawBody = req.body;
  } else if (Buffer.isBuffer(req.body)) {
    rawBody = req.body.toString('utf8');
  } else if (req.body && typeof req.body === 'object') {
    rawBody = JSON.stringify(req.body);
  }

  // Enforce HMAC signature verification — never accept unsigned webhooks
  if (!webhookSecret) {
    console.error('RAZORPAY_WEBHOOK_SECRET is not configured.');
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: false, message: 'Webhook verification secret is not configured.' }));
  }

  if (!signature) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: false, message: 'Missing x-razorpay-signature header' }));
  }

  try {
    const expected = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody)
      .digest('hex');

    const sigBuf = Buffer.from(signature.trim().toLowerCase(), 'hex');
    const expBuf = Buffer.from(expected.toLowerCase(), 'hex');

    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: false, message: 'Invalid webhook signature' }));
    }
  } catch (err) {
    console.error('Webhook signature verification error:', err);
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: false, message: 'Signature verification error' }));
  }

  let eventPayload = {};
  try {
    eventPayload = JSON.parse(rawBody);
  } catch (e) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: false, message: 'Invalid JSON payload' }));
  }

  const event = eventPayload.event;
  const eventId = (req.headers['x-razorpay-event-id'] || eventPayload.id || '').toString().trim();
  console.log('Received Razorpay Webhook Event:', event, eventId ? `(event_id=${eventId})` : '');

  // Deduplicate webhook events by event ID
  if (eventId && memoryStore.processedWebhookEvents.has(eventId)) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ status: 'ok', duplicate_ignored: true }));
  }
  if (eventId) {
    memoryStore.processedWebhookEvents.add(eventId);
  }

  if (event === 'payment.captured' || event === 'order.paid') {
    const paymentEntity = eventPayload.payload?.payment?.entity || {};
    const orderId = paymentEntity.order_id || eventPayload.payload?.order?.entity?.id;
    const paymentId = paymentEntity.id;
    const email = paymentEntity.email || paymentEntity.notes?.customer_email;

    // Verify amount against server order / active pricing (₹99 launch / ₹899 regular)
    const { getOfferState } = require('./offer');
    const cachedOrd = orderId ? memoryStore.orders.get(orderId) : null;
    const expectedMinor = cachedOrd ? Number(cachedOrd.amount) : getOfferState().active_price_paise;
    const expectedCurrency = cachedOrd ? String(cachedOrd.currency || 'INR').toUpperCase() : 'INR';
    if (paymentEntity.amount && (Number(paymentEntity.amount) !== expectedMinor || String(paymentEntity.currency || 'INR').toUpperCase() !== expectedCurrency)) {
      console.warn(`Webhook amount mismatch: ${paymentEntity.amount} ${paymentEntity.currency} (expected ${expectedMinor} ${expectedCurrency})`);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ status: 'ignored', reason: 'Amount mismatch' }));
    }

    if (orderId && paymentId && !memoryStore.processedPayments.has(paymentId) && !memoryStore.licenses.has(orderId)) {
      const licenseKey = generateLicenseKey();
      memoryStore.processedPayments.add(paymentId);
      memoryStore.licenses.set(orderId, {
        license_key: licenseKey,
        order_id: orderId,
        payment_id: paymentId,
        email: (email || '').toLowerCase(),
        amount: paymentEntity.amount ? Number((paymentEntity.amount / 100).toFixed(2)) : Number((expectedMinor / 100).toFixed(2)),
        currency: expectedCurrency,
        status: 'active',
        created_at: new Date().toISOString()
      });
      console.log(`Webhook successfully fulfilled order ${orderId} -> License generated`);
    }
  } else if (event === 'payment.failed') {
    const paymentEntity = eventPayload.payload?.payment?.entity || {};
    const orderId = paymentEntity.order_id || '';
    const paymentId = paymentEntity.id || '';
    const reason = paymentEntity.error_description || paymentEntity.error_reason || 'payment_failed';
    if (paymentId) {
      memoryStore.failedPayments.set(paymentId, {
        order_id: orderId,
        payment_id: paymentId,
        reason,
        failed_at: new Date().toISOString()
      });
    }
    if (orderId && memoryStore.orders.has(orderId)) {
      const ord = memoryStore.orders.get(orderId);
      if (ord.status !== 'completed') {
        ord.status = 'failed';
      }
    }
    console.warn(`Webhook recorded payment.failed for order ${orderId || 'unknown'}`);
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  return res.end(JSON.stringify({ status: 'ok', received: true }));
};
