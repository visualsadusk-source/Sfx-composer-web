/**
 * supabase/functions/generate-trial-license/index.ts
 *
 * Server-Side 72-Hour Trial License Generator (No OTP Required).
 * - Validates and canonically normalizes email (prevents Gmail dot/+alias abuse).
 * - Blocks disposable email domains and enforces IP rate limiting.
 * - Verifies account has not already generated a trial license.
 * - Generates a cryptographically random license key, hashes (SHA-256) and
 *   encrypts (AES-256-GCM), and stores it in Supabase as license_type = 'trial'.
 * - 72-hour countdown starts upon first successful hardware-bound device activation.
 * - Returns the plaintext license key ONCE; never exposes service/secret keys.
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { corsHeaders, handleCors } from '../_shared/cors.ts';
import { encryptLicenseKey, generateLicenseKey, sha256 } from '../_shared/crypto.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const TRIAL_DURATION_HOURS = 72;
const PENDING_EXPIRY_HOURS = Math.max(
  1,
  Math.min(168, Number(Deno.env.get('TRIAL_PENDING_EXPIRY_HOURS') || '24') || 24)
);
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_MAX_PER_IP = 5;
const ipRateMap = new Map<string, { count: number; resetAt: number }>();

// Verified published GitHub Release ZXP installer (zero Supabase Storage bandwidth)
const PUBLISHED_INSTALLER = {
  product: 'SFX Composer',
  version: '2.2.6',
  filename: 'SFX.Composer.v2.2.6.zxp',
  size_bytes: 2831160,
  sha256: '0747a2816853ac7a8c237ebce2afeaf23d0a6712d11164e73d853b9c48a62b7b',
  supported_apps: 'Adobe Premiere Pro & After Effects CC 2019+ (Windows 10/11 & macOS 11+)',
  url: 'https://raw.githubusercontent.com/visualsadusk-source/Sfx-composer-updt/main/releases/SFX.Composer.v2.2.6.zxp'
};

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com',
  'throwaway.email', 'yopmail.com', 'trashmail.com', 'sharklasers.com',
  'getnada.com', 'dispostable.com', 'maildrop.cc', 'fakeinbox.com',
  'temp-mail.org', 'mohmal.com', 'emailondeck.com', 'mintemail.com'
]);

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const rec = ipRateMap.get(ip);
  if (!rec || rec.resetAt < now) {
    ipRateMap.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (rec.count >= RATE_MAX_PER_IP) return false;
  rec.count += 1;
  return true;
}

function normalizeEmailForTrial(rawEmail: string): { clean: string; normalized: string; domain: string } | null {
  const clean = String(rawEmail || '').trim().toLowerCase();
  if (!clean || clean.length > 254) return null;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(clean)) return null;

  const [localRaw, domainRaw] = clean.split('@');
  if (!localRaw || !domainRaw) return null;

  const domain = domainRaw === 'googlemail.com' ? 'gmail.com' : domainRaw;
  let local = localRaw;

  // Canonicalize Gmail / Googlemail (strip +tag and dots so aliases cannot bypass 1-trial limit)
  if (domain === 'gmail.com') {
    const plusIdx = local.indexOf('+');
    if (plusIdx !== -1) local = local.slice(0, plusIdx);
    local = local.replace(/\./g, '');
  } else {
    const plusIdx = local.indexOf('+');
    if (plusIdx !== -1) local = local.slice(0, plusIdx);
  }

  if (!local) return null;
  return { clean, normalized: `${local}@${domain}`, domain };
}

function maskLicenseKey(rawKey: string): string {
  const parts = rawKey.split('-');
  if (parts.length === 5) {
    return `${parts[0]}-****-****-****-${parts[4]}`;
  }
  return 'SFX-****-****';
}

Deno.serve(async (req: Request) => {
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== 'POST') {
    return json({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, 405);
  }

  const clientIp = (req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown')
    .split(',')[0]
    .trim();

  if (!checkRateLimit(clientIp)) {
    return json({
      ok: false,
      code: 'RATE_LIMITED',
      message: 'Too many trial requests from this network. Please wait 15 minutes and try again.'
    }, 429);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  if (!supabaseUrl || !serviceKey) {
    return json({ ok: false, code: 'CONFIG_ERROR', message: 'Server configuration missing.' }, 500);
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = normalizeEmailForTrial(body?.email || '');
    if (!parsed) {
      return json({
        ok: false,
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid Gmail or email address.'
      }, 400);
    }

    if (DISPOSABLE_DOMAINS.has(parsed.domain)) {
      return json({
        ok: false,
        code: 'DISPOSABLE_EMAIL_BLOCKED',
        message: 'Temporary or disposable email addresses are not eligible for a free trial. Please use your regular Gmail address.'
      }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const ipHash = await sha256(clientIp);

    // 0a. Persistent Postgres IP rate limit (survives serverless Edge cold starts)
    const { data: rlData } = await supabase.rpc('sfx_check_trial_rate_limit_v1', {
      p_ip_hash: ipHash,
      p_max_requests: RATE_MAX_PER_IP,
      p_window_minutes: 15
    });
    if (rlData && rlData.allowed === false) {
      return json({
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many trial requests from this network. Please wait 15 minutes and try again.'
      }, 429);
    }

    // 0b. Per-IP active pending trial cap (prevents multi-Gmail pending flooding)
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count: pendingFromIp } = await supabase
      .from('trial_licenses')
      .select('id', { count: 'exact', head: true })
      .eq('requester_ip_hash', ipHash)
      .is('activated_at', null)
      .in('status', ['pending', 'issued'])
      .gte('generated_at', twentyFourHoursAgo);

    if ((pendingFromIp || 0) >= 3) {
      return json({
        ok: false,
        code: 'PENDING_LIMIT_REACHED',
        message: 'Pending trial limit reached for this network. Please activate an existing trial key or wait 24 hours.'
      }, 429);
    }

    // 1. Check if this normalized email already generated a trial license
    const { data: existingTrial, error: trialLookupErr } = await supabase
      .from('trial_licenses')
      .select('id, status, generated_at, activated_at, expires_at')
      .eq('normalized_email', parsed.normalized)
      .maybeSingle();

    if (trialLookupErr) {
      console.error('Trial lookup error:', trialLookupErr.message);
      return json({ ok: false, code: 'DATABASE_ERROR', message: 'Unable to verify trial eligibility right now.' }, 500);
    }

    if (existingTrial) {
      return json({
        ok: false,
        code: 'TRIAL_ALREADY_ISSUED',
        message: 'A free trial license has already been generated for this email address. Each user and physical device is eligible for one 72-hour trial.'
      }, 409);
    }

    // 2. Check if this email already has an active paid license
    const { data: existingPaid } = await supabase
      .from('licenses')
      .select('id, license_type, status, customers!inner(email)')
      .ilike('customers.email', parsed.clean)
      .neq('license_type', 'trial')
      .eq('status', 'active')
      .limit(1);

    if (existingPaid && existingPaid.length > 0) {
      return json({
        ok: false,
        code: 'PAID_LICENSE_EXISTS',
        message: 'This email already has an active full SFX Composer Pro license. Access your key and downloads in My License.'
      }, 409);
    }

    // 3. Generate cryptographically random license key + SHA-256 hash + AES-256-GCM ciphertext
    const rawKey = generateLicenseKey();
    const keyHash = await sha256(rawKey);
    const encryptedKey = await encryptLicenseKey(rawKey);
    const maskedKey = maskLicenseKey(rawKey);

    // 4. Create license record via atomic RPC (expires_at = null until first device activation)
    const { data: rpcData, error: rpcErr } = await supabase.rpc('sfx_create_license_v2', {
      p_email: parsed.clean,
      p_license_key_hash: keyHash,
      p_expires_at: null,
      p_max_devices: 1,
      p_encrypted_license_key: encryptedKey,
      p_license_type: 'trial'
    });

    if (rpcErr || !rpcData?.license_id) {
      console.error('Trial license RPC error:', rpcErr?.message);
      return json({
        ok: false,
        code: 'DATABASE_ERROR',
        message: rpcErr?.message || 'Failed to generate trial license.'
      }, 500);
    }

    // 5. Record pending trial metadata (status = 'pending', short configurable pending expiration,
    //    72h countdown starts ONLY on first successful hardware-verified activation)
    const pendingExpiresIso = new Date(Date.now() + PENDING_EXPIRY_HOURS * 60 * 60 * 1000).toISOString();
    const { error: insertTrialErr } = await supabase
      .from('trial_licenses')
      .insert({
        license_id: rpcData.license_id,
        email: parsed.clean,
        normalized_email: parsed.normalized,
        license_key_masked: maskedKey,
        duration_hours: TRIAL_DURATION_HOURS,
        status: 'pending',
        pending_expires_at: pendingExpiresIso,
        requester_ip_hash: ipHash
      });

    if (insertTrialErr) {
      // Roll back the license row if unique constraint raced
      await supabase.from('licenses').delete().eq('id', rpcData.license_id);
      const isDup = String(insertTrialErr.code || '') === '23505';
      return json({
        ok: false,
        code: isDup ? 'TRIAL_ALREADY_ISSUED' : 'DATABASE_ERROR',
        message: isDup
          ? 'A free trial license has already been generated for this email address.'
          : 'Failed to finalize trial license registration.'
      }, isDup ? 409 : 500);
    }

    // 6. Return the plaintext pending trial license key ONCE + verified GitHub Release installer metadata
    return json({
      ok: true,
      license_key: rawKey,
      license_key_masked: maskedKey,
      email: parsed.clean,
      license_type: 'trial',
      status: 'pending',
      duration_hours: TRIAL_DURATION_HOURS,
      pending_expires_at: pendingExpiresIso,
      activation_note: `Activate inside SFX Composer within ${PENDING_EXPIRY_HOURS} hours. Your 72-hour trial starts upon first successful hardware-verified activation.`,
      entitlements: {
        plugin: true,
        premium_features: false,
        sfx_library: false,
        offline_grace_days: 0
      },
      installer: PUBLISHED_INSTALLER,
      download_url: PUBLISHED_INSTALLER.url
    }, 200);
  } catch (err: any) {
    console.error('Unhandled generate-trial-license error:', err);
    return json({
      ok: false,
      code: 'SERVER_ERROR',
      message: err?.message || 'Internal server error while generating trial license.'
    }, 500);
  }
});
