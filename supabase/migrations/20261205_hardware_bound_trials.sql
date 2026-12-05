-- ============================================================================
-- SFX COMPOSER — HARDWARE-BOUND 72-HOUR TRIAL LICENSE SYSTEM
-- Strictly separates trial licenses from paid licenses, enforces atomic
-- one-time hardware eligibility, ECDSA nonce replay protection, persistent
-- Postgres IP rate limiting, and locks all tables & RPCs to service_role only.
-- ============================================================================

-- 1. Authoritative Permanent Hardware Trial Registry (one trial per physical device)
--    NEVER delete rows from this table after trial expiration.
CREATE TABLE IF NOT EXISTS public.trial_hardware_registry (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_fingerprint_hash    TEXT NOT NULL UNIQUE,
  device_fingerprint_masked  TEXT NOT NULL,
  trial_license_id           UUID REFERENCES public.licenses(id) ON DELETE SET NULL,
  trial_email                TEXT NOT NULL,
  device_name                TEXT,
  first_activated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at                 TIMESTAMPTZ NOT NULL,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trial_hw_registry_email
  ON public.trial_hardware_registry (trial_email);

-- 2. Trial Licenses Metadata & Lifecycle Table
CREATE TABLE IF NOT EXISTS public.trial_licenses (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  license_id                 UUID NOT NULL UNIQUE REFERENCES public.licenses(id) ON DELETE CASCADE,
  email                      TEXT NOT NULL,
  normalized_email           TEXT NOT NULL UNIQUE,
  license_key_masked         TEXT NOT NULL,
  duration_hours             INTEGER NOT NULL DEFAULT 72 CHECK (duration_hours > 0 AND duration_hours <= 168),
  status                     TEXT NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending', 'issued', 'active', 'expired', 'revoked', 'blocked')),
  pending_expires_at         TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'),
  device_fingerprint_hash    TEXT,
  device_fingerprint_masked  TEXT,
  generated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at               TIMESTAMPTZ,
  expires_at                 TIMESTAMPTZ,
  requester_ip_hash          TEXT,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trial_licenses_status
  ON public.trial_licenses (status, generated_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_licenses_hw_hash
  ON public.trial_licenses (device_fingerprint_hash)
  WHERE device_fingerprint_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_trial_licenses_pending_exp
  ON public.trial_licenses (pending_expires_at)
  WHERE activated_at IS NULL AND status IN ('pending', 'issued');

CREATE INDEX IF NOT EXISTS idx_trial_licenses_ip_pending
  ON public.trial_licenses (requester_ip_hash, generated_at DESC)
  WHERE activated_at IS NULL AND status IN ('pending', 'issued');

-- 3. Trial Activation Audit History (compact records for Admin Dashboard & abuse monitoring)
CREATE TABLE IF NOT EXISTS public.trial_activation_history (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trial_license_id           UUID REFERENCES public.trial_licenses(id) ON DELETE CASCADE,
  email                      TEXT NOT NULL,
  device_fingerprint_masked  TEXT,
  device_name                TEXT,
  outcome                    TEXT NOT NULL
                             CHECK (outcome IN (
                               'activated',
                               'reverified',
                               'rejected_device_used',
                               'rejected_pending_expired',
                               'rejected_expired',
                               'rejected_revoked',
                               'rejected_email_mismatch'
                             )),
  reason                     TEXT,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trial_activation_history_trial_id
  ON public.trial_activation_history (trial_license_id, created_at DESC);

-- 4. Short-Lived Single-Use Nonces for ECDSA Device Proof Replay Protection
CREATE TABLE IF NOT EXISTS public.trial_activation_nonces (
  nonce                      TEXT PRIMARY KEY,
  device_id_hash             TEXT NOT NULL,
  expires_at                 TIMESTAMPTZ NOT NULL,
  used_at                    TIMESTAMPTZ,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trial_nonces_expires
  ON public.trial_activation_nonces (expires_at);

-- 5. Persistent IP Rate-Limit Buckets (survives serverless Edge isolate cold starts)
CREATE TABLE IF NOT EXISTS public.trial_rate_limits (
  ip_hash                    TEXT PRIMARY KEY,
  request_count              INTEGER NOT NULL DEFAULT 1,
  window_reset_at            TIMESTAMPTZ NOT NULL,
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trial_rate_limits_reset
  ON public.trial_rate_limits (window_reset_at);

-- 5b. Secure Time-Limited Single-Use Recovery Tokens (SHA-256 hash only)
CREATE TABLE IF NOT EXISTS public.trial_recovery_tokens (
  token_hash                 TEXT PRIMARY KEY,
  trial_license_id           UUID NOT NULL REFERENCES public.trial_licenses(id) ON DELETE CASCADE,
  normalized_email           TEXT NOT NULL,
  expires_at                 TIMESTAMPTZ NOT NULL,
  used_at                    TIMESTAMPTZ,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trial_recovery_tokens_exp
  ON public.trial_recovery_tokens (expires_at);

-- 6. Atomic Persistent IP Rate-Limit RPC
CREATE OR REPLACE FUNCTION public.sfx_check_trial_rate_limit_v1(
  p_ip_hash TEXT,
  p_max_requests INTEGER DEFAULT 5,
  p_window_minutes INTEGER DEFAULT 15
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_row RECORD;
BEGIN
  SELECT *
    INTO v_row
    FROM public.trial_rate_limits
   WHERE ip_hash = p_ip_hash
   FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.trial_rate_limits (ip_hash, request_count, window_reset_at, updated_at)
    VALUES (p_ip_hash, 1, v_now + make_interval(mins => p_window_minutes), v_now);
    RETURN jsonb_build_object('allowed', true, 'remaining', GREATEST(p_max_requests - 1, 0));
  END IF;

  IF v_row.window_reset_at <= v_now THEN
    UPDATE public.trial_rate_limits
       SET request_count = 1,
           window_reset_at = v_now + make_interval(mins => p_window_minutes),
           updated_at = v_now
     WHERE ip_hash = p_ip_hash;
    RETURN jsonb_build_object('allowed', true, 'remaining', GREATEST(p_max_requests - 1, 0));
  END IF;

  IF v_row.request_count >= p_max_requests THEN
    RETURN jsonb_build_object('allowed', false, 'remaining', 0, 'retry_after', v_row.window_reset_at);
  END IF;

  UPDATE public.trial_rate_limits
     SET request_count = request_count + 1,
         updated_at = v_now
   WHERE ip_hash = p_ip_hash;

  RETURN jsonb_build_object('allowed', true, 'remaining', GREATEST(p_max_requests - (v_row.request_count + 1), 0));
END;
$$;

-- 7. Atomic Single-Use Nonce Consumption RPC (prevents replay attacks)
CREATE OR REPLACE FUNCTION public.sfx_consume_trial_nonce_v1(
  p_nonce TEXT,
  p_device_id_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_row RECORD;
BEGIN
  SELECT *
    INTO v_row
    FROM public.trial_activation_nonces
   WHERE nonce = p_nonce
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_NONCE', 'message', 'Activation nonce not found.');
  END IF;

  IF v_row.used_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_REPLAYED', 'message', 'Activation nonce has already been used.');
  END IF;

  IF v_row.expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_EXPIRED', 'message', 'Activation nonce has expired. Please retry.');
  END IF;

  IF v_row.device_id_hash <> p_device_id_hash THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_DEVICE_MISMATCH', 'message', 'Activation nonce does not match this device.');
  END IF;

  UPDATE public.trial_activation_nonces
     SET used_at = v_now
   WHERE nonce = p_nonce;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 8. Atomic Hardware-Bound Trial Activation RPC (prevents concurrent duplicate races)
CREATE OR REPLACE FUNCTION public.sfx_activate_trial_hardware_v1(
  p_license_id UUID,
  p_email TEXT,
  p_hw_hash TEXT,
  p_hw_masked TEXT,
  p_device_name TEXT DEFAULT 'Workstation'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_lic RECORD;
  v_trial RECORD;
  v_hw RECORD;
  v_owner_email TEXT;
  v_expires_at TIMESTAMPTZ;
  v_is_first BOOLEAN := FALSE;
BEGIN
  -- Lock the license row to serialize concurrent activation attempts on the same key
  SELECT l.id, l.license_type, l.status, l.expires_at, lower(trim(c.email)) AS owner_email
    INTO v_lic
    FROM public.licenses l
    JOIN public.customers c ON c.id = l.customer_id
   WHERE l.id = p_license_id
   FOR UPDATE OF l;

  IF NOT FOUND OR v_lic.license_type <> 'trial' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_A_TRIAL', 'message', 'License is not a trial license.');
  END IF;

  -- Lock the trial metadata row
  SELECT *
    INTO v_trial
    FROM public.trial_licenses
   WHERE license_id = p_license_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TRIAL_NOT_FOUND', 'message', 'Trial record not found.');
  END IF;

  v_owner_email := COALESCE(v_lic.owner_email, lower(trim(v_trial.email)));

  IF v_owner_email <> lower(trim(p_email)) THEN
    INSERT INTO public.trial_activation_history (trial_license_id, email, device_fingerprint_masked, device_name, outcome, reason)
    VALUES (v_trial.id, lower(trim(p_email)), p_hw_masked, p_device_name, 'rejected_email_mismatch', 'Submitted email does not match trial owner');
    RETURN jsonb_build_object('ok', false, 'code', 'EMAIL_MISMATCH', 'message', 'This trial license key is registered to a different email address.');
  END IF;

  IF v_lic.status <> 'active' OR v_trial.status IN ('revoked', 'blocked') THEN
    INSERT INTO public.trial_activation_history (trial_license_id, email, device_fingerprint_masked, device_name, outcome, reason)
    VALUES (v_trial.id, lower(trim(p_email)), p_hw_masked, p_device_name, 'rejected_revoked', 'Trial license is revoked or blocked');
    RETURN jsonb_build_object('ok', false, 'code', 'TRIAL_REVOKED', 'message', 'This trial license has been revoked or disabled.');
  END IF;

  -- Authoritative permanent hardware trial registry check (one trial per physical device)
  SELECT *
    INTO v_hw
    FROM public.trial_hardware_registry
   WHERE device_fingerprint_hash = p_hw_hash
   FOR UPDATE;

  IF FOUND AND v_hw.trial_license_id IS DISTINCT FROM p_license_id THEN
    INSERT INTO public.trial_activation_history (trial_license_id, email, device_fingerprint_masked, device_name, outcome, reason)
    VALUES (v_trial.id, lower(trim(p_email)), p_hw_masked, p_device_name, 'rejected_device_used', 'Physical device already consumed a prior trial');
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'DEVICE_TRIAL_ALREADY_USED',
      'message', 'This computer has already used its one-time 72-hour SFX Composer free trial. Please upgrade to a full lifetime license.'
    );
  END IF;

  IF v_trial.device_fingerprint_hash IS NOT NULL AND v_trial.device_fingerprint_hash <> p_hw_hash THEN
    INSERT INTO public.trial_activation_history (trial_license_id, email, device_fingerprint_masked, device_name, outcome, reason)
    VALUES (v_trial.id, lower(trim(p_email)), p_hw_masked, p_device_name, 'rejected_device_used', 'Trial key already bound to another workstation');
    RETURN jsonb_build_object('ok', false, 'code', 'TRIAL_DEVICE_BOUND', 'message', 'This trial license is already bound to another device.');
  END IF;

  IF v_trial.activated_at IS NULL AND v_trial.pending_expires_at <= v_now THEN
    UPDATE public.trial_licenses SET status = 'expired', updated_at = v_now WHERE id = v_trial.id;
    INSERT INTO public.trial_activation_history (trial_license_id, email, device_fingerprint_masked, device_name, outcome, reason)
    VALUES (v_trial.id, lower(trim(p_email)), p_hw_masked, p_device_name, 'rejected_pending_expired', 'Pending trial key expired before first activation');
    RETURN jsonb_build_object('ok', false, 'code', 'TRIAL_PENDING_EXPIRED', 'message', 'This pending trial license expired before activation. Please contact support or upgrade to a full license.');
  END IF;

  v_expires_at := COALESCE(v_trial.expires_at, v_lic.expires_at);
  IF v_expires_at IS NOT NULL AND v_expires_at <= v_now THEN
    IF v_trial.status <> 'expired' THEN
      UPDATE public.trial_licenses SET status = 'expired', updated_at = v_now WHERE id = v_trial.id;
    END IF;
    INSERT INTO public.trial_activation_history (trial_license_id, email, device_fingerprint_masked, device_name, outcome, reason)
    VALUES (v_trial.id, lower(trim(p_email)), p_hw_masked, p_device_name, 'rejected_expired', '72-hour trial window expired');
    RETURN jsonb_build_object('ok', false, 'code', 'TRIAL_EXPIRED', 'message', 'Your 72-hour SFX Composer free trial has expired. Upgrade to a full lifetime license to continue.');
  END IF;

  IF v_trial.activated_at IS NULL THEN
    v_is_first := TRUE;
    v_expires_at := v_now + make_interval(hours => COALESCE(v_trial.duration_hours, 72));

    BEGIN
      INSERT INTO public.trial_hardware_registry (
        device_fingerprint_hash,
        device_fingerprint_masked,
        trial_license_id,
        trial_email,
        device_name,
        first_activated_at,
        expires_at
      ) VALUES (
        p_hw_hash,
        p_hw_masked,
        p_license_id,
        v_owner_email,
        p_device_name,
        v_now,
        v_expires_at
      );
    EXCEPTION WHEN unique_violation THEN
      INSERT INTO public.trial_activation_history (trial_license_id, email, device_fingerprint_masked, device_name, outcome, reason)
      VALUES (v_trial.id, lower(trim(p_email)), p_hw_masked, p_device_name, 'rejected_device_used', 'Concurrent hardware trial registration blocked');
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'DEVICE_TRIAL_ALREADY_USED',
        'message', 'This computer has already used its one-time 72-hour free trial.'
      );
    END;

    UPDATE public.licenses
       SET expires_at = v_expires_at
     WHERE id = p_license_id;

    UPDATE public.trial_licenses
       SET status = 'active',
           device_fingerprint_hash = p_hw_hash,
           device_fingerprint_masked = p_hw_masked,
           activated_at = v_now,
           expires_at = v_expires_at,
           updated_at = v_now
     WHERE id = v_trial.id;
  END IF;

  INSERT INTO public.trial_activation_history (trial_license_id, email, device_fingerprint_masked, device_name, outcome, reason)
  VALUES (
    v_trial.id,
    lower(trim(p_email)),
    p_hw_masked,
    p_device_name,
    CASE WHEN v_is_first THEN 'activated' ELSE 'reverified' END,
    CASE WHEN v_is_first THEN '72-hour hardware-bound trial activated' ELSE 'Existing trial device re-authenticated' END
  );

  RETURN jsonb_build_object(
    'ok', true,
    'trial_id', v_trial.id,
    'is_first_activation', v_is_first,
    'activated_at', COALESCE(v_trial.activated_at, v_now),
    'expires_at', v_expires_at,
    'duration_hours', COALESCE(v_trial.duration_hours, 72)
  );
END;
$$;

-- 9. Safe Free-Tier Retention Cleanup (deletes ONLY expired unactivated pending trials,
--    expired nonces, and expired rate-limit windows; NEVER touches trial_hardware_registry)
CREATE OR REPLACE FUNCTION public.sfx_cleanup_expired_pending_trials(
  p_grace_hours INTEGER DEFAULT 24
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted INTEGER := 0;
BEGIN
  WITH expired_pending AS (
    SELECT license_id
      FROM public.trial_licenses
     WHERE activated_at IS NULL
       AND status IN ('pending', 'issued')
       AND pending_expires_at < (now() - make_interval(hours => GREATEST(p_grace_hours, 1)))
  ),
  del_lic AS (
    DELETE FROM public.licenses
     WHERE id IN (SELECT license_id FROM expired_pending)
       AND license_type = 'trial'
    RETURNING id
  )
  SELECT count(*) INTO v_deleted FROM del_lic;

  DELETE FROM public.trial_activation_nonces WHERE expires_at < now() - interval '1 hour';
  DELETE FROM public.trial_rate_limits WHERE window_reset_at < now() - interval '1 hour';
  DELETE FROM public.trial_recovery_tokens WHERE expires_at < now() - interval '1 hour';

  RETURN v_deleted;
END;
$$;

-- 10. Strict Row Level Security & Privilege Lockdown (service_role ONLY)
ALTER TABLE public.trial_hardware_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_activation_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_activation_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_recovery_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.trial_hardware_registry FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trial_licenses FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trial_activation_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trial_activation_nonces FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trial_rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trial_recovery_tokens FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.sfx_check_trial_rate_limit_v1(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sfx_check_trial_rate_limit_v1(TEXT, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.sfx_consume_trial_nonce_v1(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sfx_consume_trial_nonce_v1(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.sfx_activate_trial_hardware_v1(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sfx_activate_trial_hardware_v1(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.sfx_cleanup_expired_pending_trials(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sfx_cleanup_expired_pending_trials(INTEGER) TO service_role;
