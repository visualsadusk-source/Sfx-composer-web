/**
 * api/offer.js
 * Server-side authoritative Global Pricing (INR & USD), 24-Hour Limited-Time Promotional Offer,
 * Admin Campaign Configuration, and Anonymized Conversion Analytics.
 */

const { handleCors, memoryStore } = require('./_shared');

const DEFAULT_STARTS_AT = '2026-12-12T18:20:00Z';
const DEFAULT_EXPIRES_AT = '2026-12-13T18:20:00Z';
const CYCLE_DURATION_MS = 24 * 60 * 60 * 1000; // 24-hour promotional window

// Server-side mutable campaign config (configurable only by authenticated admins)
const campaignConfig = {
  active: true,
  recurring_24h: String(process.env.LAUNCH_OFFER_RECURRING_24H || 'false').trim().toLowerCase() === 'true',
  starts_at: (process.env.LAUNCH_OFFER_STARTS_AT || DEFAULT_STARTS_AT).trim(),
  expires_at: (process.env.LAUNCH_OFFER_EXPIRES_AT || DEFAULT_EXPIRES_AT).trim(),
  inr_regular_paise: 19900,
  inr_launch_paise: 9900,
  usd_regular_cents: 2495,
  usd_launch_cents: 399,
  usd_enabled: String(process.env.RAZORPAY_INTERNATIONAL_ENABLED || 'true').trim().toLowerCase() !== 'false',
  updated_at: new Date().toISOString(),
  updated_by: 'system'
};

// Anonymized conversion event store (no PII)
const ALLOWED_EVENTS = new Set([
  'pricing_viewed',
  'india_selected',
  'international_selected',
  'region_switched',
  'checkout_initiated',
  'payment_success',
  'payment_failed',
  'campaign_expired'
]);

const campaignEvents = [];

function getOfferState(nowMs) {
  const serverNowMs = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : Date.now();
  const parsedStart = Date.parse(campaignConfig.starts_at);
  const startsAtMs = isFinite(parsedStart) ? parsedStart : Date.parse(DEFAULT_STARTS_AT);
  const parsedExpiry = Date.parse(campaignConfig.expires_at);
  const expiresAtMs = isFinite(parsedExpiry) ? parsedExpiry : Date.parse(DEFAULT_EXPIRES_AT);

  const started = serverNowMs >= startsAtMs;
  let effectiveExpiresAtMs = expiresAtMs;
  let cycleIndex = 0;
  if (campaignConfig.recurring_24h && campaignConfig.active && started) {
    // Server-synchronized recurring 24-hour global cycle (anchored to startsAtMs, identical worldwide)
    const elapsed = serverNowMs - startsAtMs;
    cycleIndex = Math.floor(elapsed / CYCLE_DURATION_MS);
    effectiveExpiresAtMs = startsAtMs + (cycleIndex + 1) * CYCLE_DURATION_MS;
  }
  const remainingMs = campaignConfig.active && started ? Math.max(0, effectiveExpiresAtMs - serverNowMs) : 0;
  const offerActive = Boolean(campaignConfig.active && started && remainingMs > 0);

  const inrRegular = Math.round(campaignConfig.inr_regular_paise / 100);
  const inrLaunch = Math.round(campaignConfig.inr_launch_paise / 100);
  const inrActiveMinor = offerActive ? campaignConfig.inr_launch_paise : campaignConfig.inr_regular_paise;
  const inrDiscount = Math.round(((campaignConfig.inr_regular_paise - campaignConfig.inr_launch_paise) / campaignConfig.inr_regular_paise) * 100);

  const usdRegular = Number((campaignConfig.usd_regular_cents / 100).toFixed(2));
  const usdLaunch = Number((campaignConfig.usd_launch_cents / 100).toFixed(2));
  const usdActiveMinor = offerActive ? campaignConfig.usd_launch_cents : campaignConfig.usd_regular_cents;
  const usdDiscount = Math.round(((campaignConfig.usd_regular_cents - campaignConfig.usd_launch_cents) / campaignConfig.usd_regular_cents) * 100);

  return {
    ok: true,
    server_now_ms: serverNowMs,
    campaign_enabled: campaignConfig.active,
    starts_at_iso: new Date(startsAtMs).toISOString(),
    starts_at_ms: startsAtMs,
    expires_at_iso: new Date(effectiveExpiresAtMs).toISOString(),
    expires_at_ms: effectiveExpiresAtMs,
    recurring_24h: Boolean(campaignConfig.recurring_24h),
    cycle_index: cycleIndex + 1,
    remaining_ms: remainingMs,
    offer_active: offerActive,
    usd_enabled: Boolean(campaignConfig.usd_enabled),
    // Backwards-compatible top-level INR fields
    launch_price_inr: inrLaunch,
    regular_price_inr: inrRegular,
    active_price_inr: offerActive ? inrLaunch : inrRegular,
    active_price_paise: inrActiveMinor,
    discount_percent: inrDiscount,
    currency: 'INR',
    pricing: {
      INR: {
        currency: 'INR',
        symbol: '₹',
        regular_display: '₹' + inrRegular,
        launch_display: '₹' + inrLaunch,
        active_display: '₹' + (offerActive ? inrLaunch : inrRegular),
        regular_minor: campaignConfig.inr_regular_paise,
        launch_minor: campaignConfig.inr_launch_paise,
        active_minor: inrActiveMinor,
        discount_percent: inrDiscount,
        gateway_ready: true
      },
      USD: {
        currency: 'USD',
        symbol: '$',
        regular_display: '$' + usdRegular.toFixed(2),
        launch_display: '$' + usdLaunch.toFixed(2),
        active_display: '$' + (offerActive ? usdLaunch : usdRegular).toFixed(2),
        regular_minor: campaignConfig.usd_regular_cents,
        launch_minor: campaignConfig.usd_launch_cents,
        active_minor: usdActiveMinor,
        discount_percent: usdDiscount,
        gateway_ready: Boolean(campaignConfig.usd_enabled)
      }
    }
  };
}

function buildAnalyticsReport() {
  const counts = {};
  for (const name of ALLOWED_EVENTS) counts[name] = 0;
  let inrPurchases = 0;
  let usdPurchases = 0;
  let inrRevenue = 0;
  let usdRevenue = 0;

  for (const ev of campaignEvents) {
    if (counts[ev.event_name] !== undefined) counts[ev.event_name]++;
    if (ev.event_name === 'payment_success') {
      if (ev.currency === 'USD') {
        usdPurchases++;
        usdRevenue += ev.offer_active ? (campaignConfig.usd_launch_cents / 100) : (campaignConfig.usd_regular_cents / 100);
      } else {
        inrPurchases++;
        inrRevenue += ev.offer_active ? (campaignConfig.inr_launch_paise / 100) : (campaignConfig.inr_regular_paise / 100);
      }
    }
  }

  // Also include completed orders from memoryStore if present
  if (memoryStore && memoryStore.orders) {
    for (const ord of memoryStore.orders.values()) {
      if (ord.status === 'paid' && !ord._countedInAnalytics) {
        if (ord.currency === 'USD') {
          usdPurchases++;
          usdRevenue += (ord.amount || 0) / 100;
        } else {
          inrPurchases++;
          inrRevenue += (ord.amount || 0) / 100;
        }
      }
    }
  }

  const totalPurchases = inrPurchases + usdPurchases;
  const checkouts = counts.checkout_initiated || 0;
  const failures = counts.payment_failed || 0;
  const conversionRate = checkouts > 0 ? Number(((totalPurchases / checkouts) * 100).toFixed(1)) : 0;
  const failureRate = (totalPurchases + failures) > 0 ? Number(((failures / (totalPurchases + failures)) * 100).toFixed(1)) : 0;

  return {
    ok: true,
    events: counts,
    purchases: {
      total: totalPurchases,
      inr: inrPurchases,
      usd: usdPurchases
    },
    revenue: {
      INR: Number(inrRevenue.toFixed(2)),
      USD: Number(usdRevenue.toFixed(2))
    },
    checkout_conversion_rate_percent: conversionRate,
    payment_failure_rate_percent: failureRate,
    campaign: getOfferState()
  };
}

async function verifyAdminAuthHeader(req) {
  const authHeader = (req.headers.authorization || '').trim();
  if (!authHeader.startsWith('Bearer ')) return { authorized: false, status: 401, message: 'Admin authorization required.' };
  const token = authHeader.slice(7).trim();
  if (!token) return { authorized: false, status: 401, message: 'Admin authorization required.' };

  // Verify against Supabase admin-content Edge Function (single source of truth for admin role)
  const supabaseUrl = process.env.SUPABASE_URL || 'https://wyjazmiihwjlrkggeeez.supabase.co';
  const anonKey = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_UaQZtILaSTJgDudLnAdQ_w_xIe0-xYh';
  try {
    const r = await fetch(`${supabaseUrl}/functions/v1/admin-content`, {
      method: 'GET',
      headers: { 'Authorization': 'Bearer ' + token, 'apikey': anonKey }
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d && d.ok) {
      return { authorized: true, email: d.admin_email || 'admin' };
    }
    return { authorized: false, status: r.status === 403 ? 403 : 401, message: d.message || 'Unauthorized administrator.' };
  } catch (err) {
    return { authorized: false, status: 502, message: 'Unable to verify admin authorization.' };
  }
}

async function handler(req, res) {
  if (handleCors(req, res)) return;

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

  if (req.method === 'GET') {
    res.statusCode = 200;
    return res.end(JSON.stringify(getOfferState()));
  }

  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (_e) { body = {}; }
    } else if (!body) {
      body = {};
    }

    const action = String(body.action || 'track').trim();

    // 1. Public anonymized conversion event tracking (no PII)
    if (action === 'track') {
      const eventName = String(body.event_name || '').trim();
      if (!ALLOWED_EVENTS.has(eventName)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, message: 'Invalid analytics event.' }));
      }
      const currency = String(body.currency || 'INR').toUpperCase() === 'USD' ? 'USD' : 'INR';
      const region = currency === 'USD' ? 'INTL' : 'IN';
      const state = getOfferState();
      campaignEvents.push({
        event_name: eventName,
        region,
        currency,
        offer_active: state.offer_active,
        created_at: new Date().toISOString()
      });
      if (campaignEvents.length > 5000) campaignEvents.shift();
      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true }));
    }

    // 2. Admin-only campaign report or update
    if (action === 'admin_report' || action === 'admin_update') {
      const auth = await verifyAdminAuthHeader(req);
      if (!auth.authorized) {
        res.statusCode = auth.status || 401;
        return res.end(JSON.stringify({ ok: false, message: auth.message }));
      }

      if (action === 'admin_report') {
        res.statusCode = 200;
        return res.end(JSON.stringify(buildAnalyticsReport()));
      }

      // Admin update with validation (prevents invalid dates or negative prices)
      if (typeof body.active === 'boolean') campaignConfig.active = body.active;
      if (typeof body.usd_enabled === 'boolean') campaignConfig.usd_enabled = body.usd_enabled;
      if (body.starts_at && isFinite(Date.parse(body.starts_at))) {
        campaignConfig.starts_at = new Date(Date.parse(body.starts_at)).toISOString();
      }
      if (body.expires_at && isFinite(Date.parse(body.expires_at))) {
        campaignConfig.expires_at = new Date(Date.parse(body.expires_at)).toISOString();
      }
      if (Number(body.inr_regular) > 0) campaignConfig.inr_regular_paise = Math.round(Number(body.inr_regular) * 100);
      if (Number(body.inr_launch) > 0) campaignConfig.inr_launch_paise = Math.round(Number(body.inr_launch) * 100);
      if (Number(body.usd_regular) > 0) campaignConfig.usd_regular_cents = Math.round(Number(body.usd_regular) * 100);
      if (Number(body.usd_launch) > 0) campaignConfig.usd_launch_cents = Math.round(Number(body.usd_launch) * 100);
      campaignConfig.updated_at = new Date().toISOString();
      campaignConfig.updated_by = auth.email;

      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true, campaign: getOfferState(), report: buildAnalyticsReport() }));
    }

    res.statusCode = 400;
    return res.end(JSON.stringify({ ok: false, message: 'Unsupported action.' }));
  }

  res.statusCode = 405;
  return res.end(JSON.stringify({ ok: false, message: 'Method Not Allowed' }));
}

handler.getOfferState = getOfferState;
handler.buildAnalyticsReport = buildAnalyticsReport;

module.exports = handler;
