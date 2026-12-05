/**
 * supabase/functions/recover-trial-license/index.ts
 *
 * Initiates secure email-ownership-verified recovery for an existing 72-hour trial license.
 * Security guarantees:
 *   - NEVER reveals whether an email exists (anti-enumeration generic response).
 *   - NEVER reveals a license key without email verification.
 *   - NEVER generates a new trial license or resets the 72-hour timer.
 *   - Enforces persistent Postgres IP rate limiting.
 *   - Stores only SHA-256 hash of a 15-minute single-use CSPRNG recovery token.
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { corsHeaders, handleCors } from '../_shared/cors.ts';
import { sha256 } from '../_shared/crypto.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const RECOVERY_TTL_MINUTES = 15;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function normalizeEmailForRecovery(rawEmail: string): { clean: string; normalized: string } | null {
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

function generateRecoveryToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sendRecoveryEmail(toEmail: string, recoveryUrl: string): Promise<{ ok: boolean; error?: string }> {
  const apiKey = (Deno.env.get('BREVO_API_KEY') || '').trim();
  if (!apiKey) {
    console.warn('[RECOVERY] BREVO_API_KEY is not configured');
    return { ok: false, error: 'Email service unavailable' };
  }

  const rawFrom = (Deno.env.get('EMAIL_FROM') || '').trim();
  let senderName = 'SFX Composer';
  let senderEmail = 'visualsadusk@gmail.com';
  const m = rawFrom.match(/^(.*?)\s*<([^>]+)>$/);
  if (m) {
    senderName = m[1].trim() || senderName;
    senderEmail = m[2].trim().toLowerCase();
  } else if (rawFrom.includes('@')) {
    senderEmail = rawFrom.toLowerCase();
  }

  const htmlContent = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:32px 16px;background:#070a12;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e2e8f0;">
  <div style="max-width:540px;margin:0 auto;background:#0d1526;border:1px solid rgba(10,132,255,0.35);border-radius:14px;padding:30px;">
    <div style="font-size:13px;font-weight:800;letter-spacing:0.12em;color:#38bdf8;text-transform:uppercase;margin-bottom:10px;">SFX COMPOSER</div>
    <h1 style="font-size:21px;color:#ffffff;margin:0 0 12px;">Verify Email to Recover Your Trial License</h1>
    <p style="font-size:14px;line-height:1.6;color:#94a3b8;margin:0 0 22px;">
      We received a request to view the existing 72-hour SFX Composer trial license registered to <strong style="color:#ffffff;">${toEmail}</strong>.
      Click the button below to verify your email and retrieve your original license key and plugin download link.
    </p>
    <div style="text-align:center;margin:26px 0;">
      <a href="${recoveryUrl}" style="display:inline-block;background:#0a84ff;color:#ffffff;font-weight:700;font-size:14px;text-decoration:none;padding:13px 26px;border-radius:9px;">
        View My Trial License
      </a>
    </div>
    <p style="font-size:12px;color:#64748b;line-height:1.6;margin:20px 0 0;">
      This verification link expires in ${RECOVERY_TTL_MINUTES} minutes and can only be used once. Recovering your license does not create a new trial or reset your 72-hour timer. If you did not request this, you can safely ignore this email.
    </p>
  </div>
</body>
</html>`;

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'accept': 'application/json',
        'content-type': 'application/json',
        'api-key': apiKey
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: toEmail }],
        subject: 'Verify Your Email — Recover Your SFX Composer Trial License',
        htmlContent
      })
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.error('[RECOVERY] Brevo error:', res.status, txt.slice(0, 200));
      return { ok: false, error: `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err: any) {
    console.error('[RECOVERY] Brevo network error:', err?.message);
    return { ok: false, error: err?.message || 'Network error' };
  }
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
    const parsed = normalizeEmailForRecovery(body?.email || '');
    if (!parsed) {
      return json({
        ok: false,
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid Gmail or email address.'
      }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    // Persistent IP rate limiting (5 recovery requests / 15 min)
    const clientIp = (req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown')
      .split(',')[0].trim();
    const ipHash = await sha256(clientIp);
    const { data: rl } = await supabase.rpc('sfx_check_trial_rate_limit_v1', {
      p_ip_hash: `rec_${ipHash}`,
      p_max_requests: 5,
      p_window_minutes: 15
    });
    if (rl && rl.allowed === false) {
      return json({
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many recovery attempts. Please wait 15 minutes and try again.'
      }, 429);
    }

    // Generic anti-enumeration message returned regardless of whether email exists
    const genericOk = {
      ok: true,
      message: 'If an existing 72-hour trial license is registered to this email address, we have sent a secure 15-minute verification link to your inbox.'
    };

    const { data: trialRow } = await supabase
      .from('trial_licenses')
      .select('id, email, normalized_email')
      .eq('normalized_email', parsed.normalized)
      .maybeSingle();

    if (!trialRow) {
      return json(genericOk, 200);
    }

    const rawToken = generateRecoveryToken();
    const tokenHash = await sha256(rawToken);
    const expiresAt = new Date(Date.now() + RECOVERY_TTL_MINUTES * 60 * 1000).toISOString();

    const { error: tokErr } = await supabase
      .from('trial_recovery_tokens')
      .insert({
        token_hash: tokenHash,
        trial_license_id: trialRow.id,
        normalized_email: trialRow.normalized_email,
        expires_at: expiresAt
      });

    if (tokErr) {
      console.error('[RECOVERY] Token insert failed:', tokErr.message);
      return json({ ok: false, code: 'SERVER_ERROR', message: 'Unable to initiate license recovery right now.' }, 500);
    }

    const publicSite = (Deno.env.get('PUBLIC_SITE_URL') || 'https://sfxcomposer.in').replace(/\/+$/, '');
    const recoveryUrl = `${publicSite}/free-trial?recovery_token=${encodeURIComponent(rawToken)}`;

    await sendRecoveryEmail(trialRow.email, recoveryUrl);

    return json(genericOk, 200);
  } catch (err: any) {
    console.error('[RECOVERY] Unhandled error:', err);
    return json({ ok: false, code: 'SERVER_ERROR', message: 'Internal server error during license recovery.' }, 500);
  }
});
