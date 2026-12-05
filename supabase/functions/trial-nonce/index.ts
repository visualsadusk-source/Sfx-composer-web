/**
 * supabase/functions/trial-nonce/index.ts
 *
 * Issues short-lived (120s), single-use cryptographic nonces bound to a
 * hashed device_id for ECDSA P-256 device-proof trial activation.
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { corsHeaders, handleCors } from '../_shared/cors.ts';
import { sha256 } from '../_shared/crypto.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const NONCE_TTL_MS = 120 * 1000; // 120 seconds

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function generateNonceHex(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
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
    const deviceId = String(body?.device_id || '').trim();
    if (deviceId.length < 16 || /^browser[_-]/i.test(deviceId)) {
      return json({ ok: false, code: 'INVALID_DEVICE_ID', message: 'Valid desktop device_id is required.' }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const clientIp = (req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown')
      .split(',')[0].trim();
    const ipHash = await sha256(clientIp);
    const { data: rl } = await supabase.rpc('sfx_check_trial_rate_limit_v1', {
      p_ip_hash: `nonce_${ipHash}`,
      p_max_requests: 20,
      p_window_minutes: 15
    });
    if (rl && rl.allowed === false) {
      return json({ ok: false, code: 'RATE_LIMITED', message: 'Too many nonce requests. Please wait.' }, 429);
    }

    const nonce = generateNonceHex();
    const deviceIdHash = await sha256(deviceId);
    const expiresAt = new Date(Date.now() + NONCE_TTL_MS).toISOString();

    const { error } = await supabase
      .from('trial_activation_nonces')
      .insert({ nonce, device_id_hash: deviceIdHash, expires_at: expiresAt });

    if (error) {
      return json({ ok: false, code: 'DATABASE_ERROR', message: 'Unable to issue activation nonce.' }, 500);
    }

    return json({ ok: true, nonce, expires_at: expiresAt }, 200);
  } catch (err: any) {
    return json({ ok: false, code: 'SERVER_ERROR', message: err?.message || 'Internal server error.' }, 500);
  }
});
