-- =============================================================================
-- SFX COMPOSER — PHASE 2 SECURITY AUDIT: RLS & PRIVILEGE LOCKDOWN
-- Date: 2026-12-06
--
-- Explicitly enables Row Level Security on public.sfx_admins and revokes
-- all anonymous/public table privileges so admin emails/IDs cannot be enumerated.
-- =============================================================================

ALTER TABLE IF EXISTS public.sfx_admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sfx_admins FROM PUBLIC, anon;
GRANT SELECT, INSERT ON TABLE public.sfx_admins TO authenticated;

-- Ensure sfx_check_admin_auth() is only callable by authenticated users (not anon)
REVOKE ALL ON FUNCTION public.sfx_check_admin_auth() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sfx_check_admin_auth() TO authenticated, service_role;
