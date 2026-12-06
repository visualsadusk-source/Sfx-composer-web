import { getSupabasePublishableKey, getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
/**
 * supabase/functions/customer-portal/index.ts
 *
 * Hardened Purchase-Only Customer License & Download Retrieval.
 *
 * Security Guarantees:
 *   1. Persistent Postgres IP rate limit: max 5 attempts per IP per 10 minutes.
 *   2. Cloudflare Turnstile CAPTCHA enforcement after 2 failed lookups from the same IP
 *      (when TURNSTILE_SECRET_KEY is configured in Supabase secrets).
 *   3. Server-side anomaly logging & high-severity alerting in public.security_audit_logs
 *      on repeated failed lookups, cross-customer probes, and rate-limit hits.
 *   4. Anti-IDOR: Requires BOTH exact matching purchase email AND Razorpay Payment/Order ID
 *      on the same server-verified row with payment_status in ('completed', 'captured', 'paid').
 *   5. Anti-Enumeration: Identical generic error code & message for unknown email,
 *      unknown Payment ID, or cross-customer mismatch.
 *   6. Timing-safe admin token comparison, strict allowlisted CORS, and 16 KB body limit.
 */

import { getCorsHeaders, handleCors } from '../_shared/cors.ts';
import { decryptLicenseKey, createSignedDownloadToken, constantTimeEqual, sha256 } from '../_shared/crypto.ts';
import { readBoundedJson, checkEndpointRateLimit, logSecurityEvent, getClientIp } from '../_shared/security.ts';
import { resolveLatestRelease } from '../_shared/release-resolver.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const GENERIC_LOOKUP_ERROR =
  "We couldn't verify this purchase. Please check your purchase email and Razorpay Payment ID.";

function json(req: Request, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

async function verifyTurnstileToken(token: string, remoteIp: string, secret: string): Promise<boolean> {
  if (!token || !secret) return false;
  try {
    const form = new URLSearchParams();
    form.set('secret', secret);
    form.set('response', token);
    if (remoteIp && remoteIp !== 'unknown') form.set('remoteip', remoteIp);

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data?.success);
  } catch {
    return false;
  }
}

Deno.serve(async (req: Request) => {
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== 'POST') {
    return json(req, { ok: false, message: 'Method not allowed' }, 405);
  }

  const parsed = await readBoundedJson(req, 16384);
  if (!parsed.ok) {
    return json(req, { ok: false, message: parsed.message }, parsed.status);
  }
  const body: Record<string, any> = parsed.data || {};

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  const anonKey = getSupabasePublishableKey();
  const turnstileSecret = (Deno.env.get('TURNSTILE_SECRET_KEY') || '').trim();

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const cleanEmail = String(body.email || '').trim().toLowerCase();
  const paymentId = String(body.payment_id || body.razorpay_payment_id || '').trim();
  const orderId = String(body.order_id || body.razorpay_order_id || '').trim();
  const paymentRef = paymentId || orderId;
  const action = String(body.action || 'get_portal').trim();
  const turnstileToken = String(body.turnstile_token || body['cf-turnstile-response'] || '').trim();
  const clientIp = getClientIp(req);
  const ipHash = await sha256(clientIp);

  // ── Admin bypass: timing-safe service-role secret check ─────────────────────
  const authHeader = req.headers.get('Authorization') || '';
  let isAdmin = false;
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    if (token && token !== anonKey && serviceKey && constantTimeEqual(token, serviceKey)) {
      isAdmin = true;
    }
  }

  // ── 1. Persistent IP Rate Limiting (max 5 attempts / 10 min for non-admin) ──
  if (!isAdmin) {
    const rl = await checkEndpointRateLimit(req, 'cp_lookup', 5, 10);
    if (!rl.allowed) {
      await logSecurityEvent({
        req,
        event_type: 'customer_portal_rate_limited',
        severity: 'high',
        actor_email: cleanEmail || null,
        endpoint: '/customer-portal',
        details: { limit: '5_per_10m' }
      });
      return json(req, {
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many lookup attempts. Please wait 10 minutes before trying again.'
      }, 429);
    }

    // ── 2. Cloudflare Turnstile CAPTCHA check after 2 failed lookups from this IP ──
    if (turnstileSecret) {
      const { data: failRow } = await supabase
        .from('trial_rate_limits')
        .select('request_count, window_start')
        .eq('ip_hash', `cp_fail_${ipHash}`)
        .maybeSingle();

      const windowStartMs = failRow?.window_start ? Date.parse(failRow.window_start) : 0;
      const recentFailures = (windowStartMs && (Date.now() - windowStartMs) < 10 * 60 * 1000)
        ? Number(failRow?.request_count || 0)
        : 0;

      if (recentFailures >= 2) {
        if (!turnstileToken) {
          return json(req, {
            ok: false,
            code: 'CAPTCHA_REQUIRED',
            captcha_required: true,
            message: 'Additional verification required. Please complete the security check and try again.'
          }, 403);
        }
        const captchaOk = await verifyTurnstileToken(turnstileToken, clientIp, turnstileSecret);
        if (!captchaOk) {
          await logSecurityEvent({
            req,
            event_type: 'captcha_verification_failed',
            severity: 'high',
            actor_email: cleanEmail || null,
            endpoint: '/customer-portal',
            details: { recent_failures: recentFailures }
          });
          return json(req, {
            ok: false,
            code: 'CAPTCHA_FAILED',
            captcha_required: true,
            message: 'Security verification failed. Please retry the security check.'
          }, 403);
        }
      }
    }
  }

  // Helper to record failed lookup & escalate alert on repeated failures
  async function recordFailedLookup(reason: string, crossCustomer = false) {
    const { data: failRl } = await supabase.rpc('sfx_check_trial_rate_limit_v1', {
      p_ip_hash: `cp_fail_${ipHash}`,
      p_max_requests: 2,
      p_window_minutes: 10
    });
    const isRepeated = Boolean(failRl && failRl.allowed === false);
    await logSecurityEvent({
      req,
      event_type: isRepeated ? 'repeated_failed_license_lookup' : 'failed_license_lookup',
      severity: (isRepeated || crossCustomer) ? 'high' : 'medium',
      actor_email: cleanEmail || null,
      endpoint: '/customer-portal',
      details: { reason, cross_customer_probe: crossCustomer, repeated: isRepeated }
    });
    return isRepeated;
  }

  // ── 3. Purchase verification (required for non-admin) ───────────────────────
  let verifiedEmail: string;

  if (isAdmin) {
    if (!cleanEmail) {
      return json(req, { ok: false, message: 'Admin requests must include the customer email.' }, 400);
    }
    verifiedEmail = cleanEmail;
  } else {
    // Require BOTH valid email AND sanitized Payment/Order ID
    if (!cleanEmail || !cleanEmail.includes('@') || !paymentRef || !/^[A-Za-z0-9_-]{4,80}$/.test(paymentRef)) {
      const needCaptcha = await recordFailedLookup('missing_or_invalid_inputs', false);
      return json(req, {
        ok: false,
        code: 'LOOKUP_FAILED',
        is_paid: false,
        captcha_required: Boolean(turnstileSecret && needCaptcha),
        message: GENERIC_LOOKUP_ERROR
      }, 403);
    }

    // Check if paymentRef exists for a DIFFERENT email (IDOR / enumeration probe detection)
    const { data: ownerRows } = await supabase
      .from('payment_orders')
      .select('customer_email, payment_status')
      .or(`provider_payment_id.eq.${paymentRef},provider_order_id.eq.${paymentRef}`)
      .limit(5);

    if (ownerRows && ownerRows.length > 0) {
      const belongsToCustomer = ownerRows.some(
        (r: any) => String(r.customer_email || '').trim().toLowerCase() === cleanEmail
      );
      if (!belongsToCustomer) {
        const needCaptcha = await recordFailedLookup('cross_customer_mismatch', true);
        return json(req, {
          ok: false,
          code: 'LOOKUP_FAILED',
          is_paid: false,
          captcha_required: Boolean(turnstileSecret && needCaptcha),
          message: GENERIC_LOOKUP_ERROR
        }, 403);
      }
    }

    // Query the exact order matching BOTH email AND paymentRef
    const { data: orderRows, error: orderErr } = await supabase
      .from('payment_orders')
      .select('id, customer_email, provider_payment_id, provider_order_id, payment_status, license_id, amount, currency')
      .eq('customer_email', cleanEmail)
      .or(`provider_payment_id.eq.${paymentRef},provider_order_id.eq.${paymentRef}`)
      .limit(5);

    if (orderErr) {
      console.error('DB query error:', orderErr.message);
      return json(req, { ok: false, code: 'SERVER_ERROR', message: 'Error querying purchase records.' }, 500);
    }

    if (!orderRows || orderRows.length === 0) {
      const needCaptcha = await recordFailedLookup('order_not_found', false);
      return json(req, {
        ok: false,
        code: 'LOOKUP_FAILED',
        is_paid: false,
        captcha_required: Boolean(turnstileSecret && needCaptcha),
        message: GENERIC_LOOKUP_ERROR
      }, 403);
    }

    // Strict server-side payment status gating (never trust any client flag)
    const isRefunded = orderRows.some((r: any) => r.payment_status === 'refunded' || r.payment_status === 'revoked');
    if (isRefunded) {
      await recordFailedLookup('refunded_order_lookup', false);
      return json(req, {
        ok: false,
        code: 'REFUNDED',
        is_paid: false,
        message: 'This purchase has been refunded or revoked. Access to licenses and downloads is disabled.'
      }, 403);
    }

    const hasVerifiedPaid = orderRows.some((r: any) =>
      r.payment_status === 'completed' || r.payment_status === 'captured' || r.payment_status === 'paid'
    );
    if (!hasVerifiedPaid) {
      const needCaptcha = await recordFailedLookup('payment_not_captured', false);
      return json(req, {
        ok: false,
        code: 'LOOKUP_FAILED',
        is_paid: false,
        captcha_required: Boolean(turnstileSecret && needCaptcha),
        message: GENERIC_LOOKUP_ERROR
      }, 403);
    }

    verifiedEmail = cleanEmail;
  }

  // ── Reissue license key action (strictly admin-only) ────────────────────────
  if (action === 'reissue_key') {
    return json(req, { ok: false, code: 'FORBIDDEN', message: 'Key reissue must be performed by an administrator.' }, 403);
  }

  // ── Fetch full portal data via trusted RPC ──────────────────────────────────
  const { data: portalData, error: portalError } = await supabase
    .rpc('sfx_get_customer_portal_v2', { p_email: verifiedEmail });

  if (portalError) {
    console.error('RPC error:', portalError.message);
    return json(req, { ok: false, code: 'SERVER_ERROR', message: 'Error loading customer data.' }, 500);
  }

  if (!portalData || !portalData.found) {
    return json(req, {
      ok: false,
      code: 'LOOKUP_FAILED',
      is_paid: false,
      message: GENERIC_LOOKUP_ERROR
    }, 403);
  }

  const hasPlugin = true;
  const hasLibrary = true;

  // Decrypt license keys (existing licenses only — never generated on lookup)
  if (portalData && Array.isArray(portalData.licenses)) {
    for (const lic of portalData.licenses) {
      lic.has_encrypted_key = !!lic.encrypted_license_key;
      if (lic.encrypted_license_key) {
        try {
          lic.license_key = await decryptLicenseKey(lic.encrypted_license_key);
        } catch {
          lic.license_key = null;
        }
      } else {
        lic.license_key = null;
        lic.legacy_key = true;
      }
      delete lic.encrypted_license_key;
    }
  }

  const productName = 'SFX Composer Complete Bundle';
  const sessionToken = await createSignedDownloadToken({
    email: verifiedEmail,
    payment_id: paymentRef
  }, 30 * 24 * 3600 * 1000);
  const functionsBase = `${supabaseUrl.replace(/\/$/, '')}/functions/v1`;
  const latestRelease = await resolveLatestRelease(supabase, { verifyStorageAsset: false });

  return json(req, {
    ok: true,
    is_paid: true,
    verified: true,
    email: verifiedEmail,
    payment_id: paymentRef,
    token: sessionToken,
    customer_id: portalData.customer_id,
    entitlements: {
      has_plugin: hasPlugin,
      has_library: hasLibrary,
      product_name: productName
    },
    release: latestRelease.ok ? {
      latest_version: latestRelease.latest_version,
      release_date: latestRelease.release_date,
      changelog: latestRelease.changelog,
      release_notes_url: latestRelease.release_notes_url,
      platform_compatibility: latestRelease.platform_compatibility,
      sha256: latestRelease.sha256,
      approved: latestRelease.approved
    } : {
      available: false,
      code: latestRelease.code || 'RELEASE_UNAVAILABLE',
      message: latestRelease.message || 'Release information unavailable.'
    },
    license: portalData.licenses?.[0] || null,
    licenses: portalData.licenses || [],
    orders: portalData.orders || [],
    downloads: {
      has_access: true,
      has_plugin: hasPlugin,
      has_library: hasLibrary,
      product_name: productName,
      version: latestRelease.ok ? `v${latestRelease.latest_version}` : null,
      zxp_url: hasPlugin ? `${functionsBase}/download?type=zxp&token=${encodeURIComponent(sessionToken)}` : null,
      zip_url: hasPlugin ? `${functionsBase}/download?type=zip&token=${encodeURIComponent(sessionToken)}` : null,
      sfx_library_url: hasLibrary ? `${functionsBase}/download?type=sfx-library&token=${encodeURIComponent(sessionToken)}` : null
    }
  });
});
