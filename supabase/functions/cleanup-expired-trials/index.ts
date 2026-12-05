/**
 * supabase/functions/cleanup-expired-trials/index.ts
 *
 * Protected server-side endpoint to run `sfx_cleanup_expired_trials_v1()`.
 * Can be invoked by pg_cron, Supabase scheduled triggers, or an authorized
 * external scheduler using `TRIAL_CLEANUP_SECRET`.
 * Never touches paid licenses or permanent hardware trial-consumed records.
 */
import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { constantTimeEqual } from '../_shared/crypto.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return json({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'POST required' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  const cleanupSecret = (Deno.env.get('TRIAL_CLEANUP_SECRET') || '').trim();

  if (!supabaseUrl || !serviceKey || !cleanupSecret || cleanupSecret.length < 24) {
    return json({ ok: false, code: 'CONFIG_ERROR', message: 'Cleanup secret or database config missing.' }, 500);
  }

  const provided = (req.headers.get('x-cleanup-secret') || '').trim();
  if (!provided || !constantTimeEqual(provided, cleanupSecret)) {
    return json({ ok: false, code: 'UNAUTHORIZED', message: 'Unauthorized cleanup request.' }, 401);
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const { data, error } = await supabase.rpc('sfx_cleanup_expired_trials_v1');
  if (error) {
    return json({ ok: false, code: 'CLEANUP_ERROR', message: error.message }, 500);
  }

  return json(data || { ok: true }, 200);
});
