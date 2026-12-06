-- =============================================================================
-- SFX COMPOSER — SECURITY HARDENING & CENTRALIZED AUDIT LOGGING MIGRATION
-- Date: 2026-12-06
--
-- 1. Creates public.security_audit_logs (strict RLS, zero public access)
--    for failed admin logins, unauthorized API calls, payment/webhook signature
--    failures, coupon abuse, and license anomalies.
-- 2. Tightens public.license_audit_logs RLS policy from {public} -> {authenticated}.
-- 3. Adds least-privilege is_admin() policies on public.sfx_admins.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL,
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  actor_email text,
  ip_hash text,
  endpoint text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_created_at
  ON public.security_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_audit_logs_event_type
  ON public.security_audit_logs (event_type);
CREATE INDEX IF NOT EXISTS idx_security_audit_logs_severity
  ON public.security_audit_logs (severity);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_audit_logs FROM PUBLIC, anon, authenticated;

-- Tighten license_audit_logs: remove {public} role policy and restrict to {authenticated} admins
DROP POLICY IF EXISTS "Admins and service role can read audit logs" ON public.license_audit_logs;
CREATE POLICY "Admins read license audit logs"
  ON public.license_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Explicit least-privilege policies on sfx_admins (authenticated admins only; no public registration)
DROP POLICY IF EXISTS "Admins read sfx_admins" ON public.sfx_admins;
CREATE POLICY "Admins read sfx_admins"
  ON public.sfx_admins
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Admins insert sfx_admins" ON public.sfx_admins;
CREATE POLICY "Admins insert sfx_admins"
  ON public.sfx_admins
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());
