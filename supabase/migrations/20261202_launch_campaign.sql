-- SFX COMPOSER — GLOBAL PRICING & 80% OFF LIMITED-TIME LAUNCH CAMPAIGN
-- Stores server-authoritative campaign timing, INR/USD pricing, and anonymized conversion events.

CREATE TABLE IF NOT EXISTS public.sfx_campaign_config (
  id TEXT PRIMARY KEY DEFAULT 'global_launch',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '23 hours'),
  inr_regular_paise INTEGER NOT NULL DEFAULT 99900 CHECK (inr_regular_paise > 0),
  inr_launch_paise INTEGER NOT NULL DEFAULT 19900 CHECK (inr_launch_paise > 0),
  usd_regular_cents INTEGER NOT NULL DEFAULT 2495 CHECK (usd_regular_cents > 0),
  usd_launch_cents INTEGER NOT NULL DEFAULT 399 CHECK (usd_launch_cents > 0),
  usd_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.sfx_campaign_config (
  id, active, starts_at, expires_at,
  inr_regular_paise, inr_launch_paise,
  usd_regular_cents, usd_launch_cents,
  usd_enabled
)
VALUES (
  'global_launch', TRUE,
  '2026-12-01T23:19:43Z', '2026-12-02T22:19:43Z',
  99900, 19900,
  2495, 399,
  TRUE
)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.sfx_campaign_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read campaign config" ON public.sfx_campaign_config;
CREATE POLICY "Public read campaign config"
  ON public.sfx_campaign_config
  FOR SELECT
  USING (TRUE);

CREATE TABLE IF NOT EXISTS public.sfx_campaign_events (
  id BIGSERIAL PRIMARY KEY,
  event_name TEXT NOT NULL CHECK (event_name IN (
    'pricing_viewed',
    'india_selected',
    'international_selected',
    'region_switched',
    'checkout_initiated',
    'payment_success',
    'payment_failed',
    'campaign_expired'
  )),
  region TEXT NOT NULL DEFAULT 'IN',
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR', 'USD')),
  offer_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sfx_campaign_events_created_at
  ON public.sfx_campaign_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sfx_campaign_events_name
  ON public.sfx_campaign_events (event_name);

ALTER TABLE public.sfx_campaign_events ENABLE ROW LEVEL SECURITY;
-- No public read policy on sfx_campaign_events; writes & analytics reads go through authenticated server/Edge endpoints.
