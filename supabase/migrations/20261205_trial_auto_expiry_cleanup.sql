-- ============================================================================
-- SFX COMPOSER — 72-HOUR TRIAL AUTO-EXPIRY & AUTOMATIC PII CLEANUP
-- Copyright (c) 2026 SFX Composer. All rights reserved.
-- Official Website: https://sfxcomposer.in/
--
-- IMPORTANT: Do NOT deploy without explicit approval.
--
-- Guarantees:
--   1. Applies STRICTLY to trial licenses (explicit `license_type = 'trial'` guard).
--   2. NEVER deletes or modifies paid licenses or paid customer records.
--   3. Removes expired trial Gmail/email records, trial license key records/hashes,
--      trial activation tokens, and temporary trial data after 72h (259,200s).
--   4. PERMANENTLY RETAINS pseudonymous `trial_hardware_registry` rows
--      (`device_fingerprint_hash`, `first_activated_at`, `expires_at`) while
--      scrubbing personal `trial_email` and `device_name` to NULL.
--   5. Locked exclusively to `service_role` (revoked from PUBLIC/anon/authenticated).
-- ============================================================================

-- Allow scrubbing personal email from permanent hardware trial-consumed registry
ALTER TABLE public.trial_hardware_registry
  ALTER COLUMN trial_email DROP NOT NULL;

-- Atomic Server-Side Expired Trial Cleanup Function
CREATE OR REPLACE FUNCTION public.sfx_cleanup_expired_trials_v1()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_expired_license_ids UUID[];
  v_expired_trial_ids UUID[];
  v_candidate_customer_ids UUID[];
  v_deleted_activations INTEGER := 0;
  v_deleted_trials INTEGER := 0;
  v_deleted_licenses INTEGER := 0;
  v_deleted_customers INTEGER := 0;
  v_scrubbed_hw_rows INTEGER := 0;
  v_deleted_nonces INTEGER := 0;
BEGIN
  -- 1. Identify ONLY expired trial licenses (never paid licenses!)
  --    Covers both:
  --      a) Activated trials past their exact 72h (259,200s) expires_at
  --      b) Unactivated pending trials past their pending_expires_at
  SELECT
    COALESCE(array_agg(DISTINCT l.id), ARRAY[]::UUID[]),
    COALESCE(array_agg(DISTINCT tl.id), ARRAY[]::UUID[]),
    COALESCE(array_agg(DISTINCT l.customer_id), ARRAY[]::UUID[])
  INTO v_expired_license_ids, v_expired_trial_ids, v_candidate_customer_ids
  FROM public.licenses l
  JOIN public.trial_licenses tl ON tl.license_id = l.id
  WHERE l.license_type = 'trial'
    AND (
      (tl.expires_at IS NOT NULL AND tl.expires_at <= v_now)
      OR (l.expires_at IS NOT NULL AND l.expires_at <= v_now)
      OR (tl.activated_at IS NULL AND tl.pending_expires_at <= v_now)
    );

  IF COALESCE(array_length(v_expired_license_ids, 1), 0) > 0 THEN
    -- 2. Scrub personal email & device name from permanent hardware registry
    --    WITHOUT deleting the permanent hardware trial-consumed record!
    UPDATE public.trial_hardware_registry
       SET trial_email = NULL,
           device_name = NULL,
           trial_license_id = NULL
     WHERE trial_license_id = ANY(v_expired_license_ids)
        OR (expires_at <= v_now AND (trial_email IS NOT NULL OR device_name IS NOT NULL));
    GET DIAGNOSTICS v_scrubbed_hw_rows = ROW_COUNT;

    -- 3. Revoke & delete temporary trial activation tokens (explicit trial-only join)
    DELETE FROM public.license_activations la
     USING public.licenses l
     WHERE la.license_id = l.id
       AND l.license_type = 'trial'
       AND l.id = ANY(v_expired_license_ids);
    GET DIAGNOSTICS v_deleted_activations = ROW_COUNT;

    -- 4. Delete temporary trial recovery tokens & activation history
    DELETE FROM public.trial_recovery_tokens
     WHERE trial_license_id = ANY(v_expired_trial_ids);

    DELETE FROM public.trial_activation_history
     WHERE trial_license_id = ANY(v_expired_trial_ids);

    -- 5. Delete expired trial metadata records (removes Gmail & masked key)
    DELETE FROM public.trial_licenses
     WHERE id = ANY(v_expired_trial_ids);
    GET DIAGNOSTICS v_deleted_trials = ROW_COUNT;

    -- 6. Delete expired trial license key hashes/ciphertexts (EXPLICIT license_type = 'trial' guard)
    DELETE FROM public.licenses
     WHERE id = ANY(v_expired_license_ids)
       AND license_type = 'trial';
    GET DIAGNOSTICS v_deleted_licenses = ROW_COUNT;

    -- 7. Delete trial-only customer email rows ONLY if they own ZERO remaining licenses
    --    (Guarantees paid customers are NEVER deleted!)
    DELETE FROM public.customers c
     WHERE c.id = ANY(v_candidate_customer_ids)
       AND NOT EXISTS (
         SELECT 1 FROM public.licenses l2 WHERE l2.customer_id = c.id
       );
    GET DIAGNOSTICS v_deleted_customers = ROW_COUNT;
  ELSE
    -- Still scrub any previously expired hardware registry rows that may retain email
    UPDATE public.trial_hardware_registry
       SET trial_email = NULL,
           device_name = NULL
     WHERE expires_at <= v_now
       AND (trial_email IS NOT NULL OR device_name IS NOT NULL);
    GET DIAGNOSTICS v_scrubbed_hw_rows = ROW_COUNT;
  END IF;

  -- 8. Purge expired single-use nonces and stale rate-limit buckets (Free Plan storage hygiene)
  DELETE FROM public.trial_activation_nonces
   WHERE expires_at <= v_now;
  GET DIAGNOSTICS v_deleted_nonces = ROW_COUNT;

  DELETE FROM public.trial_rate_limits
   WHERE window_reset_at <= v_now;

  RETURN jsonb_build_object(
    'ok', true,
    'cleaned_at', v_now,
    'expired_trial_licenses_deleted', v_deleted_licenses,
    'expired_trial_records_deleted', v_deleted_trials,
    'expired_activations_revoked', v_deleted_activations,
    'orphaned_trial_customers_deleted', v_deleted_customers,
    'hardware_records_scrubbed_and_retained', v_scrubbed_hw_rows,
    'expired_nonces_purged', v_deleted_nonces
  );
END;
$$;

-- Strict least-privilege: ONLY service_role can execute cleanup RPC
REVOKE ALL ON FUNCTION public.sfx_cleanup_expired_trials_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sfx_cleanup_expired_trials_v1() FROM anon;
REVOKE ALL ON FUNCTION public.sfx_cleanup_expired_trials_v1() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.sfx_cleanup_expired_trials_v1() TO service_role;

-- Optional automatic schedule every 15 minutes when pg_cron is enabled
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid)
      FROM cron.job
     WHERE jobname = 'sfx-cleanup-expired-trials';

    PERFORM cron.schedule(
      'sfx-cleanup-expired-trials',
      '*/15 * * * *',
      'SELECT public.sfx_cleanup_expired_trials_v1();'
    );
  END IF;
END;
$$;
