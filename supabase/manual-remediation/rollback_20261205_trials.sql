-- ============================================================================
-- ROLLBACK SCRIPT: 20261205_hardware_bound_trials.sql
-- Safely removes ONLY the trial-specific RPCs and tables added by the trial
-- migration. Leaves public.licenses, public.license_devices, public.customers,
-- and public.payment_orders completely untouched.
-- ============================================================================

DROP FUNCTION IF EXISTS public.sfx_cleanup_expired_pending_trials(INTEGER);
DROP FUNCTION IF EXISTS public.sfx_activate_trial_hardware_v1(UUID, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.sfx_consume_trial_nonce_v1(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.sfx_check_trial_rate_limit_v1(TEXT, INTEGER, INTEGER);

DROP TABLE IF EXISTS public.trial_recovery_tokens;
DROP TABLE IF EXISTS public.trial_rate_limits;
DROP TABLE IF EXISTS public.trial_activation_nonces;
DROP TABLE IF EXISTS public.trial_activation_history;
DROP TABLE IF EXISTS public.trial_licenses;
DROP TABLE IF EXISTS public.trial_hardware_registry;
