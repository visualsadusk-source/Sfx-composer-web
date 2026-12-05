/**
 * supabase/functions/confirm-trial-recovery/index.ts
 *
 * Verifies a single-use, time-limited recovery token and returns the user's
 * EXISTING trial license record (decrypted from AES-256-GCM storage) along with
 * authoritative server status, remaining time, device status, and ZXP download.
 *
 * Security guarantees:
 *   - Consumes the recovery token atomically (single-use).
 *   - NEVER generates a new trial license.
 *   - NEVER resets the 72-hour timer or restores expired/revoked licenses.
 *   - NEVER changes hardware binding.
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { corsHeaders, handleCors } from '../_shared/cors.ts';
import { decryptLicenseKey, sha256 } from '../_shared/crypto.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const PUBLISHED_INSTALLER = {
  product: 'SFX Composer',
  version: '2.2.3',
  filename: 'SFX.Composer.v2.2.3.zxp',
  size_bytes: 2767433,
  sha256: 'c742b2745c9eb121199e3024b2a72ec3b8a8ba2ddc27bafc4e619f26835801b1',
  supported_apps: 'Adobe Premiere Pro & After Effects CC 2019+ (Windows 10/11 & macOS 11+)',
  url: 'https://github.com/visualsadusk-source/Sfx-composer-updt/releases/download/v2.2.3/SFX.Composer.v2.2.3.zxp'
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

Deno.serve(async (req: Request) => {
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
    const rawToken = String(body?.recovery_token || '').trim();
    if (!rawToken || rawToken.length < 32) {
      return json({
        ok: false,
        code: 'INVALID_TOKEN',
        message: 'Invalid or missing recovery verification link.'
      }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const tokenHash = await sha256(rawToken);
    const nowIso = new Date().toISOString();

    // Atomically consume single-use token only if unused & unexpired
    const { data: consumed, error: consumeErr } = await supabase
      .from('trial_recovery_tokens')
      .update({ used_at: nowIso })
      .eq('token_hash', tokenHash)
      .is('used_at', null)
      .gt('expires_at', nowIso)
      .select('trial_license_id')
      .maybeSingle();

    if (consumeErr || !consumed?.trial_license_id) {
      return json({
        ok: false,
        code: 'TOKEN_INVALID_OR_EXPIRED',
        message: 'This recovery link has expired or has already been used. Please request a new recovery link.'
      }, 401);
    }

    // Load existing trial license + encrypted key from licenses
    const { data: trialRow, error: trialErr } = await supabase
      .from('trial_licenses')
      .select('id, license_id, email, license_key_masked, duration_hours, status, pending_expires_at, device_fingerprint_masked, generated_at, activated_at, expires_at')
      .eq('id', consumed.trial_license_id)
      .maybeSingle();

    if (trialErr || !trialRow) {
      return json({ ok: false, code: 'TRIAL_NOT_FOUND', message: 'Trial license record not found.' }, 404);
    }

    const { data: licRow } = await supabase
      .from('licenses')
      .select('id, status, encrypted_license_key, expires_at')
      .eq('id', trialRow.license_id)
      .maybeSingle();

    const decryptedKey = licRow?.encrypted_license_key
      ? await decryptLicenseKey(licRow.encrypted_license_key)
      : null;

    if (!decryptedKey) {
      return json({
        ok: false,
        code: 'RECOVERY_UNAVAILABLE',
        message: 'Unable to recover the encrypted license key. Please contact support.'
      }, 500);
    }

    // Authoritative server-side status evaluation (NEVER resets timer or restores expired/revoked)
    const nowMs = Date.now();
    const effectiveExpiresAt = trialRow.expires_at || licRow?.expires_at || null;
    let state: 'pending_activation' | 'active' | 'expired' | 'revoked' = 'pending_activation';
    let remainingMs = 0;

    if (licRow?.status !== 'active' || trialRow.status === 'revoked' || trialRow.status === 'blocked') {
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
      license_key_masked: trialRow.license_key_masked,
      email: trialRow.email,
      license_type: '72-Hour Free Trial',
      status: state,
      device_status: trialRow.device_fingerprint_masked ? 'Registered' : 'Not yet activated on a device',
      device_fingerprint_masked: trialRow.device_fingerprint_masked || null,
      generated_at: trialRow.generated_at,
      activated_at: trialRow.activated_at || null,
      expires_at: effectiveExpiresAt,
      pending_expires_at: trialRow.pending_expires_at || null,
      remaining_ms: remainingMs,
      installer: PUBLISHED_INSTALLER,
      download_url: state === 'revoked' ? null : PUBLISHED_INSTALLER.url
    }, 200);
  } catch (err: any) {
    console.error('[CONFIRM-RECOVERY] Unhandled error:', err);
    return json({ ok: false, code: 'SERVER_ERROR', message: 'Internal server error confirming recovery.' }, 500);
  }
});
