/**
 * supabase/functions/validate-coupon/index.ts
 *
 * Server-side coupon validation & authoritative discount preview.
 * NEVER trusts client-submitted prices or discounts — computes base price
 * directly from server offer configuration and validates via sfx_validate_coupon_v1.
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { getCorsHeaders, handleCors } from '../_shared/cors.ts';
import { sha256 } from '../_shared/crypto.ts';
import { readBoundedJson, logSecurityEvent } from '../_shared/security.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const DEFAULT_STARTS_AT = '2026-12-01T00:00:00Z';
const CYCLE_DURATION_MS = 24 * 60 * 60 * 1000;
const LAUNCH_PRICE_INR = 199;
const REGULAR_PRICE_INR = 999;
const LAUNCH_PRICE_USD = 3.99;
const REGULAR_PRICE_USD = 24.95;

function getAuthoritativeBasePrice(currency: string): number {
  const now = Date.now();
  const parsedStart = Date.parse((Deno.env.get('LAUNCH_OFFER_STARTS_AT') || DEFAULT_STARTS_AT).trim());
  const startsAt = Number.isFinite(parsedStart) ? parsedStart : Date.parse(DEFAULT_STARTS_AT);
  const elapsed = Math.max(0, now - startsAt);
  const cycleIndex = Math.floor(elapsed / CYCLE_DURATION_MS);
  const expiresAt = startsAt + (cycleIndex + 1) * CYCLE_DURATION_MS;
  const offerActive = (Deno.env.get('LAUNCH_OFFER_ACTIVE') || 'true').trim().toLowerCase() !== 'false' && expiresAt > now;

  if (currency === 'USD') {
    return offerActive ? LAUNCH_PRICE_USD : REGULAR_PRICE_USD;
  }
  return offerActive ? LAUNCH_PRICE_INR : REGULAR_PRICE_INR;
}

function json(req: Request, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

Deno.serve(async (req: Request) => {
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== 'POST') {
    return json(req, { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  if (!supabaseUrl || !serviceKey) {
    return json(req, { ok: false, code: 'CONFIG_ERROR', message: 'Server configuration missing.' }, 500);
  }

  try {
    const parsed = await readBoundedJson(req, 16384);
    if (!parsed.ok) {
      return json(req, { ok: false, message: parsed.message }, parsed.status);
    }
    const body = parsed.data || {};
    const code = String(body?.coupon_code || body?.code || '').trim().toUpperCase();
    const email = String(body?.email || '').trim().toLowerCase();
    const currency = String(body?.currency || 'INR').trim().toUpperCase() === 'USD' ? 'USD' : 'INR';
    const product = String(body?.product || 'sfx_composer_bundle').trim().toLowerCase();

    if (!code) {
      return json(req, { ok: false, code: 'EMPTY_CODE', message: 'Please enter a coupon code.' }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    // Persistent IP rate limit (30 validations / 15 min)
    const clientIp = (req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown')
      .split(',')[0].trim();
    const ipHash = await sha256(clientIp);
    const { data: rl } = await supabase.rpc('sfx_check_trial_rate_limit_v1', {
      p_ip_hash: `cpn_${ipHash}`,
      p_max_requests: 30,
      p_window_minutes: 15
    });
    if (rl && rl.allowed === false) {
      await logSecurityEvent({
        req,
        event_type: 'coupon_rate_limited',
        severity: 'medium',
        actor_email: email || null,
        endpoint: '/validate-coupon',
        details: { code }
      });
      return json(req, {
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many coupon attempts. Please wait a few minutes and try again.'
      }, 429);
    }

    const originalAmount = getAuthoritativeBasePrice(currency);
    const { data, error } = await supabase.rpc('sfx_validate_coupon_v1', {
      p_code: code,
      p_email: email || null,
      p_original_amount: originalAmount,
      p_currency: currency,
      p_product: product
    });

    if (error) {
      console.error('[VALIDATE-COUPON] RPC error:', error.message);
      return json(req, { ok: false, code: 'SERVER_ERROR', message: 'Unable to validate coupon right now.' }, 500);
    }

    if (!data || !data.ok) {
      return json(req, {
        ok: false,
        code: data?.code || 'INVALID_COUPON',
        message: data?.message || 'Invalid coupon code.'
      }, 400);
    }

    return json(req, data, 200);
  } catch (err: any) {
    console.error('[VALIDATE-COUPON] Unhandled error:', err);
    return json(req, { ok: false, code: 'SERVER_ERROR', message: 'Internal server error validating coupon.' }, 500);
  }
});
