-- ==============================================================================
-- Migration: 20261215_remove_trial_system.sql
-- Purpose:
--   Decommission the SFX Composer free trial program cleanly while preserving
--   all paid licenses, customer records, payment orders, coupons, and shared
--   rate-limiting infrastructure (`public.trial_rate_limits` and
--   `public.sfx_check_trial_rate_limit_v1`, which is used by `validate-coupon`).
-- ==============================================================================

-- 1. Drop strictly trial-only RPCs (zero paid callers)
DROP FUNCTION IF EXISTS public.sfx_activate_trial_hardware_v1(uuid, text, text, text, text);
DROP FUNCTION IF EXISTS public.sfx_consume_trial_nonce_v1(text, text);
DROP FUNCTION IF EXISTS public.sfx_cleanup_expired_trials_v1();
DROP FUNCTION IF EXISTS public.sfx_cleanup_expired_pending_trials(integer);

-- 2. Drop strictly trial-only tables in dependency order (zero paid foreign-key callers)
DROP TABLE IF EXISTS public.trial_recovery_tokens;
DROP TABLE IF EXISTS public.trial_activation_history;
DROP TABLE IF EXISTS public.trial_activation_nonces;
DROP TABLE IF EXISTS public.trial_hardware_registry;
DROP TABLE IF EXISTS public.trial_licenses;

-- 3. Disable any remaining legacy trial rows in shared public.licenses (never touches paid rows)
UPDATE public.licenses
SET status = 'revoked'
WHERE license_type = 'trial'
  AND status <> 'revoked';
