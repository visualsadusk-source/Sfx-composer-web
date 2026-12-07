import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { corsHeaders, handleCors } from '../_shared/cors.ts';
import { signEntitlementJwt } from '../_shared/license-jwt.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

async function sha256Token(token: string): Promise<string> {
  const buffer = new TextEncoder().encode(token.trim().toLowerCase());
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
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

  try {
    const body = await req.json();
    const { activation_token, device_id } = body;

    if (!activation_token || !device_id) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Missing activation_token or device_id.'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const tokenHash = await sha256Token(String(activation_token));

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseServiceKey = getSupabaseSecretKey();
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const { data, error } = await supabase.rpc('sfx_verify_token_v2', {
      p_token_hash: tokenHash,
      p_device_id: String(device_id).trim()
    });

    if (error) {
      return new Response(JSON.stringify({ ok: false, code: 'DATABASE_ERROR', message: error.message }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Enrich verified session with explicit trial vs paid entitlements
    if (data && data.ok) {
      const { data: devRow } = await supabase
        .from('license_activations')
        .select('license_id, licenses!inner(license_type, expires_at, status)')
        .eq('activation_token_hash', tokenHash)
        .eq('device_id', String(device_id).trim())
        .maybeSingle();

      const lic = (devRow as any)?.licenses;
      const isTrial = lic?.license_type === 'trial';
      if (isTrial && lic?.expires_at && new Date(lic.expires_at).getTime() <= Date.now()) {
        // Trigger opportunistic server-side cleanup of expired trial PII/credentials
        // (never touches paid licenses or permanent hardware trial-consumed registry)
        try {
          await supabase.rpc('sfx_cleanup_expired_trials_v1');
        } catch (_) {}
        return new Response(JSON.stringify({
          ok: false,
          code: 'TRIAL_EXPIRED',
          server_now: new Date().toISOString(),
          message: 'Your 72-hour SFX Composer free trial has expired. Upgrade to a full lifetime license to continue.'
        }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const entitlementToken = await signEntitlementJwt({
        email: String(data.email || ''),
        licenseType: isTrial ? 'trial' : 'paid',
        deviceId: String(device_id).trim(),
        offlineGraceDays: isTrial ? 0 : 7,
        trialExpiresAtIso: lic?.expires_at || null,
        entitlements: isTrial
          ? { plan: 'trial_72h', core_features: true, master_sfx_library: false, premium_sfx_download: false }
          : { plan: 'pro', core_features: true, master_sfx_library: true, premium_sfx_download: true }
      });

      return new Response(JSON.stringify({
        ...data,
        entitlement_token: entitlementToken,
        server_now: new Date().toISOString(),
        license_type: isTrial ? 'trial' : (lic?.license_type || 'lifetime'),
        expires_at: lic?.expires_at || null,
        entitlements: isTrial
          ? { plugin: true, premium_features: false, sfx_library: false, offline_grace_days: 0 }
          : { plugin: true, premium_features: true, sfx_library: true, offline_grace_days: 7 }
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (data && !data.ok && (data.code === 'EXPIRED' || data.code === 'TRIAL_EXPIRED')) {
      try {
        await supabase.rpc('sfx_cleanup_expired_trials_v1');
      } catch (_) {}
    }

    return new Response(JSON.stringify(data), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ ok: false, code: 'SERVER_ERROR', message: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
