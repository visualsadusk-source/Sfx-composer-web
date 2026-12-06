/**
 * supabase/functions/_shared/security.ts
 * Centralized Security Utilities for SFX Composer Edge Functions:
 *  - Bounded JSON body reader (prevents oversized payload DoS)
 *  - Persistent Postgres IP rate limiting (via sfx_check_trial_rate_limit_v1)
 *  - Centralized security audit logging (public.security_audit_logs) with secret redaction
 */

import { sha256 } from './crypto.ts';
import { getSupabaseSecretKey } from './supabase-admin.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export function getClientIp(req: Request): string {
  return (req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown')
    .split(',')[0]
    .trim()
    .slice(0, 64) || 'unknown';
}

export async function readBoundedJson(req: Request, maxBytes = 65536): Promise<{ ok: true; data: any } | { ok: false; status: number; message: string }> {
  const cl = Number(req.headers.get('content-length') || 0);
  if (Number.isFinite(cl) && cl > maxBytes) {
    return { ok: false, status: 413, message: 'Request payload too large.' };
  }
  try {
    const raw = await req.text();
    if (new TextEncoder().encode(raw).length > maxBytes) {
      return { ok: false, status: 413, message: 'Request payload too large.' };
    }
    if (!raw.trim()) return { ok: true, data: {} };
    return { ok: true, data: JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, message: 'Invalid JSON request body.' };
  }
}

export async function checkEndpointRateLimit(
  req: Request,
  bucketPrefix: string,
  maxRequests: number,
  windowMinutes: number
): Promise<{ allowed: boolean; ipHash: string }> {
  const ip = getClientIp(req);
  const ipHash = await sha256(ip);
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  if (!supabaseUrl || !serviceKey) return { allowed: true, ipHash };

  try {
    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data } = await supabase.rpc('sfx_check_trial_rate_limit_v1', {
      p_ip_hash: `${bucketPrefix}_${ipHash}`,
      p_max_requests: maxRequests,
      p_window_minutes: windowMinutes
    });
    return { allowed: !(data && data.allowed === false), ipHash };
  } catch {
    return { allowed: true, ipHash };
  }
}

const REDACTED_KEYS = new Set(['password', 'token', 'secret', 'authorization', 'apikey', 'signature', 'key', 'license_key']);

function sanitizeDetails(details: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details || {})) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      out[k] = v.slice(0, 300);
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v;
    }
  }
  return out;
}

export async function logSecurityEvent(params: {
  req?: Request;
  event_type: string;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  actor_email?: string | null;
  endpoint?: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  if (!supabaseUrl || !serviceKey) return;

  try {
    const ipHash = params.req ? await sha256(getClientIp(params.req)) : null;
    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    await supabase.from('security_audit_logs').insert({
      event_type: String(params.event_type || 'unknown').slice(0, 80),
      severity: params.severity || 'medium',
      actor_email: params.actor_email ? String(params.actor_email).trim().toLowerCase().slice(0, 200) : null,
      ip_hash: ipHash,
      endpoint: params.endpoint ? String(params.endpoint).slice(0, 120) : null,
      details: sanitizeDetails(params.details || {})
    });
  } catch {
    // Non-blocking audit telemetry
  }
}
