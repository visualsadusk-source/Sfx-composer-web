import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { corsHeaders, handleCors } from '../_shared/cors.ts';
import { sha256 as sha256Upper, verifyEcdsaDeviceProof } from '../_shared/crypto.ts';
import { signEntitlementJwt } from '../_shared/license-jwt.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const record = rateLimitMap.get(ip);
  if (!record || record.resetAt < now) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + 60000 });
    return true;
  }
  if (record.count >= 15) return false;
  record.count += 1;
  return true;
}

// Token SHA-256 (preserves standard case for hex tokens)
async function sha256Token(token: string): Promise<string> {
  const buffer = new TextEncoder().encode(token.trim().toLowerCase());
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// License Key SHA-256 (uppercase normalized)
async function sha256Key(key: string): Promise<string> {
  const buffer = new TextEncoder().encode(key.trim().toUpperCase());
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

function generateSecureToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req: Request) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, message: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const clientIp = req.headers.get('x-forwarded-for') || 'unknown';
  if (!checkRateLimit(clientIp)) {
    return new Response(JSON.stringify({
      ok: false,
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many activation attempts. Please wait 60 seconds.'
    }), {
      status: 429,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  try {
    const body = await req.json();
    const {
      email,
      license_key,
      device_id,
      device_name,
      hardware_fingerprint,
      device_pub_key,
      device_public_key_spki,
      nonce,
      timestamp,
      signature
    } = body;

    if (!email || !license_key || !device_id) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Missing required credentials: email, license_key, and device_id are required.'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanKey = String(license_key).trim().toUpperCase();
    const cleanDeviceId = String(device_id).trim();
    const cleanDeviceName = String(device_name || 'Workstation').trim();
    const rawHwId = String(hardware_fingerprint || cleanDeviceId).trim();

    if (!cleanEmail.includes('@')) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid registered email address.'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseServiceKey = getSupabaseSecretKey();

    if (!supabaseUrl || !supabaseServiceKey) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'CONFIG_ERROR',
        message: 'Server configuration error: missing database credentials.'
      }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false }
    });

    // ── Direct Server-Side License Verification & Activation ──
    const keyHash = await sha256Key(cleanKey);
    const rawActivationToken = generateSecureToken();
    const tokenHash = await sha256Token(rawActivationToken);

    // ── Hardware-Bound 72-Hour Trial Check (Paid licenses skip this block untouched) ──
    let trialMeta: {
      isTrial: boolean;
      trialId?: string;
      licenseId?: string;
      activatedAt?: string;
      expiresAt?: string;
      isFirstActivation?: boolean;
      hwHash?: string;
      hwMasked?: string;
    } = { isTrial: false };

    const { data: licCheck } = await supabase
      .from('licenses')
      .select('id, license_type, status, expires_at, customers!inner(email)')
      .eq('license_key_hash', keyHash)
      .maybeSingle();

    if (!licCheck) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'INVALID_KEY',
        message: 'The license key provided is invalid. Please check for typos.'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const ownerEmailRaw = Array.isArray((licCheck as any).customers)
      ? (licCheck as any).customers[0]?.email
      : (licCheck as any).customers?.email;
    const ownerEmail = String(ownerEmailRaw || '').trim().toLowerCase();

    if (!ownerEmail || ownerEmail !== cleanEmail) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'EMAIL_MISMATCH',
        message: 'The email address does not match the email associated with this license key.'
      }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (licCheck.license_type === 'trial') {
      // 1. Reject empty, trivially short, or browser-spoofed hardware IDs
      if (rawHwId.length < 16 || /^browser[_-]/i.test(rawHwId)) {
        return new Response(JSON.stringify({
          ok: false,
          code: 'INVALID_HARDWARE_IDENTITY',
          message: 'A verified desktop hardware identity from the SFX Composer plugin is required to activate a free trial.'
        }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      // 2. Require and verify ECDSA P-256 device proof + fresh timestamp + single-use nonce
      const tsNum = Number(timestamp);
      const nowMs = Date.now();
      const pubKeyInput = device_pub_key || device_public_key_spki;
      if (!pubKeyInput || !nonce || !signature || !Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > 120_000) {
        return new Response(JSON.stringify({
          ok: false,
          code: 'INVALID_DEVICE_PROOF',
          message: 'Cryptographically signed device proof (ECDSA key, fresh timestamp, and nonce) is required for trial activation.'
        }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const cleanNonce = String(nonce).trim();
      const proofMessage = `${cleanEmail}|${cleanKey}|${cleanDeviceId}|${cleanNonce}|${tsNum}`;
      const proofValid = await verifyEcdsaDeviceProof(pubKeyInput, proofMessage, String(signature));
      if (!proofValid) {
        return new Response(JSON.stringify({
          ok: false,
          code: 'INVALID_DEVICE_SIGNATURE',
          message: 'Device cryptographic signature verification failed.'
        }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      // 3. Atomically consume single-use nonce (prevents replay attacks)
      const deviceIdHashUpper = await sha256Upper(cleanDeviceId);
      const { data: nonceRes, error: nonceErr } = await supabase.rpc('sfx_consume_trial_nonce_v1', {
        p_nonce: String(nonce).trim(),
        p_device_id_hash: deviceIdHashUpper
      });
      if (nonceErr || !nonceRes?.ok) {
        return new Response(JSON.stringify({
          ok: false,
          code: nonceRes?.code || 'INVALID_NONCE',
          message: nonceRes?.message || 'Activation nonce is invalid, expired, or already used.'
        }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const hwHash = await sha256Token(rawHwId);
      const hwMasked = `hw_${hwHash.slice(0, 6)}...${hwHash.slice(-4)}`;

      // Atomic PostgreSQL transaction (FOR UPDATE row lock + UNIQUE hardware registry)
      // prevents concurrent duplicate activations and multi-Gmail device bypass
      const { data: atomicRes, error: atomicErr } = await supabase.rpc('sfx_activate_trial_hardware_v1', {
        p_license_id: licCheck.id,
        p_email: cleanEmail,
        p_hw_hash: hwHash,
        p_hw_masked: hwMasked,
        p_device_name: cleanDeviceName
      });

      if (atomicErr) {
        return new Response(JSON.stringify({
          ok: false,
          code: 'DATABASE_ERROR',
          message: atomicErr.message || 'Unable to verify hardware trial eligibility.'
        }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      if (!atomicRes || !atomicRes.ok) {
        return new Response(JSON.stringify({
          ok: false,
          code: atomicRes?.code || 'TRIAL_ACTIVATION_REJECTED',
          message: atomicRes?.message || 'Trial activation was rejected.'
        }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      trialMeta = {
        isTrial: true,
        trialId: atomicRes.trial_id,
        licenseId: licCheck.id,
        activatedAt: String(atomicRes.activated_at || new Date().toISOString()),
        expiresAt: String(atomicRes.expires_at || ''),
        isFirstActivation: Boolean(atomicRes.is_first_activation),
        hwHash,
        hwMasked
      };
    }

    // Call PostgreSQL stored procedure sfx_activate_license_v2
    const { data, error } = await supabase.rpc('sfx_activate_license_v2', {
      p_email: cleanEmail,
      p_license_key_hash: keyHash,
      p_device_id: cleanDeviceId,
      p_device_name: cleanDeviceName,
      p_token_hash: tokenHash
    });

    if (error) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'DATABASE_ERROR',
        message: error.message
      }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (!data.ok) {
      return new Response(JSON.stringify({
        ok: false,
        code: data.code || 'ACTIVATION_REJECTED',
        message: data.message || 'License verification failed.'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const resolvedExpiresAt = trialMeta.isTrial ? trialMeta.expiresAt : (licCheck?.expires_at || null);
    const entitlementToken = await signEntitlementJwt({
      email: String(data.email || cleanEmail),
      licenseType: trialMeta.isTrial ? 'trial' : 'paid',
      deviceId: cleanDeviceId,
      offlineGraceDays: trialMeta.isTrial ? 0 : 7,
      trialExpiresAtIso: resolvedExpiresAt,
      entitlements: trialMeta.isTrial
        ? { plan: 'trial_72h', core_features: true, master_sfx_library: false, premium_sfx_download: false }
        : { plan: 'pro', core_features: true, master_sfx_library: true, premium_sfx_download: true }
    });

    return new Response(JSON.stringify({
      ok: true,
      status: 'active',
      activation_token: rawActivationToken,
      entitlement_token: entitlementToken,
      email: data.email,
      max_devices: data.max_devices,
      license_type: trialMeta.isTrial ? 'trial' : (licCheck?.license_type || 'lifetime'),
      activated_at: trialMeta.isTrial ? trialMeta.activatedAt : undefined,
      expires_at: resolvedExpiresAt,
      server_now: new Date().toISOString(),
      entitlements: trialMeta.isTrial
        ? { plugin: true, premium_features: false, sfx_library: false, offline_grace_days: 0 }
        : { plugin: true, premium_features: true, sfx_library: true, offline_grace_days: 7 },
      message: trialMeta.isTrial
        ? '72-Hour Free Trial Activated! Welcome to SFX Composer.'
        : 'Activation Successful! Welcome to SFX Composer.'
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err: any) {
    return new Response(JSON.stringify({
      ok: false,
      code: 'SERVER_ERROR',
      message: err.message || 'Internal server error'
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
