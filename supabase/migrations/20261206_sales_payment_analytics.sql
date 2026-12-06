-- ============================================================================
-- SFX COMPOSER — REAL-TIME SALES, PAYMENT ATTEMPTS & RECONCILIATION SCHEMA
-- Safely extends public.payment_orders with LIVE/TEST/UNKNOWN environment
-- tracking, refund fields, and payment method, and adds dedicated tables for
-- payment_attempts, payment_webhook_events, and payment_reconciliation_logs.
-- ============================================================================

-- 1. Safely extend public.payment_orders (preserves all existing rows)
ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS environment TEXT NOT NULL DEFAULT 'UNKNOWN'
    CHECK (environment IN ('LIVE', 'TEST', 'UNKNOWN')),
  ADD COLUMN IF NOT EXISTS payment_method TEXT,
  ADD COLUMN IF NOT EXISTS product_id TEXT DEFAULT 'sfx_composer_bundle',
  ADD COLUMN IF NOT EXISTS product_name TEXT DEFAULT 'SFX Composer Ultimate Bundle',
  ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refund_status TEXT DEFAULT 'none'
    CHECK (refund_status IS NULL OR refund_status IN ('none', 'initiated', 'partial', 'full', 'failed')),
  ADD COLUMN IF NOT EXISTS razorpay_refund_id TEXT,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_payment_orders_env_status_date
  ON public.payment_orders (environment, payment_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_orders_payment_id
  ON public.payment_orders (provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_orders_email
  ON public.payment_orders (customer_email, created_at DESC);

-- Classify unmistakable synthetic test records as TEST; leave all others as UNKNOWN
-- until verified against Razorpay Live API via SYNC RAZORPAY PAYMENTS (never guess LIVE!)
UPDATE public.payment_orders
   SET environment = 'TEST',
       updated_at = now()
 WHERE environment = 'UNKNOWN'
   AND (
     customer_email ILIKE '%@example.com'
     OR customer_email ILIKE 'test_%'
     OR customer_email ILIKE 'e2e%'
     OR provider_payment_id ILIKE 'pay_test%'
     OR provider_payment_id ILIKE 'pay_live_test%'
     OR provider_payment_id ILIKE 'pay_rev_test%'
     OR provider_order_id ILIKE 'order_test%'
   );

-- 2. Payment Attempt & Conversion Funnel Tracking Table
CREATE TABLE IF NOT EXISTS public.payment_attempts (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  environment            TEXT NOT NULL DEFAULT 'LIVE' CHECK (environment IN ('LIVE', 'TEST', 'UNKNOWN')),
  event_type             TEXT NOT NULL CHECK (event_type IN (
                           'checkout_started',
                           'order_created',
                           'payment_attempted',
                           'payment_succeeded',
                           'payment_failed',
                           'checkout_abandoned',
                           'payment_verified',
                           'license_generated',
                           'refund_initiated',
                           'refund_completed',
                           'refund_failed'
                         )),
  customer_email         TEXT,
  razorpay_order_id      TEXT,
  razorpay_payment_id    TEXT,
  product_id             TEXT DEFAULT 'sfx_composer_bundle',
  coupon_code            TEXT,
  amount                 NUMERIC(10, 2),
  currency               TEXT DEFAULT 'INR',
  reason                 TEXT,
  metadata               JSONB DEFAULT '{}'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_attempts_type_date
  ON public.payment_attempts (event_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_attempts_email
  ON public.payment_attempts (customer_email, created_at DESC)
  WHERE customer_email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_attempts_order
  ON public.payment_attempts (razorpay_order_id)
  WHERE razorpay_order_id IS NOT NULL;

-- 3. Structured Razorpay Webhook Events Log (Idempotency & Audit)
CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id               TEXT UNIQUE,
  event_type             TEXT NOT NULL,
  environment            TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (environment IN ('LIVE', 'TEST', 'UNKNOWN')),
  razorpay_order_id      TEXT,
  razorpay_payment_id    TEXT,
  status                 TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'failed', 'ignored', 'duplicate')),
  error_message          TEXT,
  payload_summary        JSONB DEFAULT '{}'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_date
  ON public.payment_webhook_events (created_at DESC);

-- 4. Historical Razorpay Reconciliation Logs
CREATE TABLE IF NOT EXISTS public.payment_reconciliation_logs (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_email            TEXT NOT NULL,
  environment            TEXT NOT NULL CHECK (environment IN ('LIVE', 'TEST')),
  orders_fetched         INTEGER NOT NULL DEFAULT 0,
  payments_fetched       INTEGER NOT NULL DEFAULT 0,
  records_imported       INTEGER NOT NULL DEFAULT 0,
  records_updated        INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates     INTEGER NOT NULL DEFAULT 0,
  status                 TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('running', 'completed', 'failed')),
  error_message          TEXT,
  started_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_logs_started
  ON public.payment_reconciliation_logs (started_at DESC);

-- 5. Strict Row Level Security (service_role / admin Edge Functions ONLY)
ALTER TABLE public.payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_reconciliation_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_attempts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_webhook_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_reconciliation_logs FROM PUBLIC, anon, authenticated;
