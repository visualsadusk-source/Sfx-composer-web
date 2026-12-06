/**
 * supabase/functions/recover-trial-license/index.ts
 *
 * Direct Trial-Only License Lookup (No Email Verification / No OTP).
 * Security guarantees:
 *   - Queries ONLY public.trial_licenses inner-joined to public.licenses
 *     where licenses.license_type = 'trial'.
 *   - NEVER queries, exposes, modifies, or reveals paid license records.
 *   - NEVER generates a new trial license or resets/extends the 72-hour timer.
 *   - Enforces persistent Postgres IP rate limiting (10 lookups / 15 min).
 *   - Returns identical "No trial license was found for this email address."
 *     for both unknown emails and paid-only customer emails.
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { getCorsHeaders, handleCors } from '../_shared/cors.ts';
import { decryptLicenseKey, sha256 } from '../_shared/crypto.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const PUBLISHED_ZXP_URL =
  'https://raw.githubusercontent.com/visualsadusk-source/Sfx-composer-updt/main/releases/SFX.Composer.v2.2.5.zxp';

let _activeReq: Request | undefined;
function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCorsHeaders(_activeReq), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function normalizeEmailForLookup(rawEmail: string): { clean: string; normalized: string } | null {
  const clean = String(rawEmail || '').trim().toLowerCase();
  if (!clean || clean.length > 254) return null;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(clean)) return null;
  const [localRaw, domainRaw] = clean.split('@');
  if (!localRaw || !domainRaw) return null;
  const domain = domainRaw === 'googlemail.com' ? 'gmail.com' : domainRaw;
  let local = localRaw;
  const plusIdx = local.indexOf('+');
  if (plusIdx !== -1) local = local.slice(0, plusIdx);
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  if (!local) return null;
  return { clean, normalized: `${local}@${domain}` };
}

Deno.serve(async (req: Request) => {
  _activeReq = req;
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== 'POST') {
    return json({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  if (!supabaseUrl || !serviceKey) {
    return json({ ok: false, code: 'CONFIG_ERROR', message: 'Server configuration missing.' }, 500);
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = normalizeEmailForLookup(body?.email || '');
    if (!parsed) {
      return json({
        ok: false,
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid registered email address.'
      }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    // Persistent Postgres IP rate limiting (10 lookups / 15 min)
    const clientIp = (req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown')
      .split(',')[0].trim();
    const ipHash = await sha256(clientIp);
    const { data: rl } = await supabase.rpc('sfx_check_trial_rate_limit_v1', {
      p_ip_hash: `rec_${ipHash}`,
      p_max_requests: 10,
      p_window_minutes: 15
    });
    if (rl && rl.allowed === false) {
      return json({
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many lookup requests. Please wait 15 minutes and try again.'
      }, 429);
    }

    // Strictly query ONLY trial_licenses inner-joined to licenses where license_type = 'trial'.
    // Paid licenses are NEVER queried, exposed, or revealed.
    const { data: trialRow, error: lookupErr } = await supabase
      .from('trial_licenses')
      .select(
        'id, license_id, email, duration_hours, status, pending_expires_at, generated_at, activated_at, expires_at, ' +
        'licenses!inner(id, license_type, status, encrypted_license_key, expires_at)'
      )
      .eq('normalized_email', parsed.normalized)
      .eq('licenses.license_type', 'trial')
      .maybeSingle();

    if (lookupErr) {
      console.error('[TRIAL-LOOKUP] DB error:', lookupErr.message);
      return json({ ok: false, code: 'SERVER_ERROR', message: 'Unable to look up trial license right now.' }, 500);
    }

    const licRow = (trialRow as any)?.licenses;

    // Identical not-found response for unknown emails AND paid-only customer emails
    if (!trialRow || !licRow || licRow.license_type !== 'trial') {
      return json({
        ok: false,
        code: 'TRIAL_NOT_FOUND',
        message: 'No trial license was found for this email address.'
      }, 404);
    }

    const decryptedKey = licRow.encrypted_license_key
      ? await decryptLicenseKey(licRow.encrypted_license_key)
      : null;

    if (!decryptedKey) {
      return json({
        ok: false,
        code: 'RECOVERY_UNAVAILABLE',
        message: 'Unable to retrieve the trial license key. Please contact support.'
      }, 500);
    }

    // Authoritative server-side status calculation (never resets or extends the 72h timer)
    const nowMs = Date.now();
    const effectiveExpiresAt = trialRow.expires_at || licRow.expires_at || null;
    let state: 'pending_activation' | 'active' | 'expired' | 'revoked' = 'pending_activation';
    let remainingMs = 0;

    if (licRow.status !== 'active' || trialRow.status === 'revoked' || trialRow.status === 'blocked') {
      state = 'revoked';
    } else if (trialRow.activated_at) {
      const expMs = effectiveExpiresAt ? new Date(effectiveExpiresAt).getTime() : 0;
      if (expMs > 0 && expMs <= nowMs) {
        state = 'expired';
      } else {
        state = 'active';
        remainingMs = expMs > 0 ? Math.max(0, expMs - nowMs) : 0;
      }
    } else {
      const pendExpMs = trialRow.pending_expires_at ? new Date(trialRow.pending_expires_at).getTime() : 0;
      if (pendExpMs > 0 && pendExpMs <= nowMs) {
        state = 'expired';
      } else {
        state = 'pending_activation';
        remainingMs = (trialRow.duration_hours || 72) * 60 * 60 * 1000;
      }
    }

    return json({
      ok: true,
      license_key: decryptedKey,
      email: trialRow.email,
      license_type: '72-Hour Free Trial',
      status: state,
      activated_at: trialRow.activated_at || null,
      expires_at: effectiveExpiresAt,
      remaining_ms: remainingMs,
      download_url: state === 'revoked' ? null : PUBLISHED_ZXP_URL
    }, 200);
  } catch (err: any) {
    console.error('[TRIAL-LOOKUP] Unhandled error:', err);
    return json({ ok: false, code: 'SERVER_ERROR', message: 'Internal server error during trial lookup.' }, 500);
  }
});
