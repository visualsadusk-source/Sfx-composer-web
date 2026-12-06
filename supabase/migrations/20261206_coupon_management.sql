-- ============================================================================
-- SFX COMPOSER — ADVANCED COUPON & DISCOUNT MANAGEMENT SYSTEM
-- Adds public.coupons, public.coupon_redemptions, coupon columns on
-- payment_orders, atomic validation & redemption RPCs, and strict RLS.
-- ============================================================================

-- 1. Coupons Master Table
CREATE TABLE IF NOT EXISTS public.coupons (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                   TEXT NOT NULL UNIQUE
                         CHECK (code = upper(trim(code)) AND length(code) >= 2 AND length(code) <= 40),
  discount_type          TEXT NOT NULL CHECK (discount_type IN ('percentage', 'fixed')),
  discount_value         NUMERIC(10, 2) NOT NULL CHECK (discount_value > 0),
  max_discount           NUMERIC(10, 2) CHECK (max_discount IS NULL OR max_discount >= 0),
  min_purchase           NUMERIC(10, 2) CHECK (min_purchase IS NULL OR min_purchase >= 0),
  starts_at              TIMESTAMPTZ,
  expires_at             TIMESTAMPTZ,
  max_uses               INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
  max_uses_per_customer  INTEGER DEFAULT 1 CHECK (max_uses_per_customer IS NULL OR max_uses_per_customer > 0),
  total_uses             INTEGER NOT NULL DEFAULT 0 CHECK (total_uses >= 0),
  applicable_products    TEXT[] NOT NULL DEFAULT ARRAY['sfx_composer_bundle']::TEXT[],
  description            TEXT,
  is_active              BOOLEAN NOT NULL DEFAULT true,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_coupons_active_code
  ON public.coupons (code, is_active);

CREATE INDEX IF NOT EXISTS idx_coupons_created_at
  ON public.coupons (created_at DESC);

-- 2. Coupon Redemptions Audit & Analytics Table
--    Unique constraints on razorpay_order_id and razorpay_payment_id guarantee
--    duplicate webhook events or retries can NEVER double-count redemptions.
CREATE TABLE IF NOT EXISTS public.coupon_redemptions (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id              UUID NOT NULL REFERENCES public.coupons(id) ON DELETE RESTRICT,
  coupon_code            TEXT NOT NULL,
  user_id                UUID,
  customer_email         TEXT NOT NULL,
  razorpay_order_id      TEXT NOT NULL UNIQUE,
  razorpay_payment_id    TEXT UNIQUE,
  currency               TEXT NOT NULL DEFAULT 'INR',
  original_amount        NUMERIC(10, 2) NOT NULL CHECK (original_amount >= 0),
  discount_amount        NUMERIC(10, 2) NOT NULL CHECK (discount_amount >= 0),
  final_amount           NUMERIC(10, 2) NOT NULL CHECK (final_amount >= 0),
  status                 TEXT NOT NULL DEFAULT 'completed'
                         CHECK (status IN ('completed', 'failed', 'refunded')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon_email
  ON public.coupon_redemptions (coupon_id, customer_email)
  WHERE status = 'completed';

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon_created
  ON public.coupon_redemptions (coupon_id, created_at DESC);

-- 3. Extend payment_orders safely with optional coupon tracking columns
ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS coupon_id UUID REFERENCES public.coupons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS coupon_code TEXT,
  ADD COLUMN IF NOT EXISTS original_amount NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(10, 2) DEFAULT 0;

-- 4. Authoritative Server-Side Coupon Validation & Discount Calculation RPC
CREATE OR REPLACE FUNCTION public.sfx_validate_coupon_v1(
  p_code TEXT,
  p_email TEXT DEFAULT NULL,
  p_original_amount NUMERIC DEFAULT 199,
  p_currency TEXT DEFAULT 'INR',
  p_product TEXT DEFAULT 'sfx_composer_bundle'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_clean_code TEXT := upper(trim(COALESCE(p_code, '')));
  v_clean_email TEXT := lower(trim(COALESCE(p_email, '')));
  v_clean_product TEXT := lower(trim(COALESCE(p_product, 'sfx_composer_bundle')));
  v_coupon RECORD;
  v_customer_uses INTEGER := 0;
  v_discount NUMERIC(10, 2) := 0;
  v_final NUMERIC(10, 2) := p_original_amount;
  v_min_payable NUMERIC(10, 2) := 1.00;
BEGIN
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'EMPTY_CODE', 'message', 'Please enter a coupon code.');
  END IF;

  IF p_original_amount IS NULL OR p_original_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'message', 'Invalid order amount.');
  END IF;

  SELECT *
    INTO v_coupon
    FROM public.coupons
   WHERE code = v_clean_code;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_COUPON', 'message', 'Invalid coupon code. Please check the code and try again.');
  END IF;

  IF NOT v_coupon.is_active THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COUPON_INACTIVE', 'message', 'This coupon code is currently inactive.');
  END IF;

  IF v_coupon.starts_at IS NOT NULL AND v_coupon.starts_at > v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COUPON_NOT_STARTED', 'message', 'This coupon code is not active yet.');
  END IF;

  IF v_coupon.expires_at IS NOT NULL AND v_coupon.expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COUPON_EXPIRED', 'message', 'This coupon code has expired.');
  END IF;

  IF v_coupon.max_uses IS NOT NULL AND v_coupon.total_uses >= v_coupon.max_uses THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COUPON_LIMIT_REACHED', 'message', 'This coupon has reached its maximum usage limit.');
  END IF;

  IF v_coupon.min_purchase IS NOT NULL AND p_original_amount < v_coupon.min_purchase THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'MIN_PURCHASE_NOT_MET',
      'message', format('This coupon requires a minimum purchase of %s%s.', CASE WHEN upper(p_currency) = 'USD' THEN '$' ELSE '₹' END, to_char(v_coupon.min_purchase, 'FM999999990.##'))
    );
  END IF;

  IF v_coupon.applicable_products IS NOT NULL AND array_length(v_coupon.applicable_products, 1) > 0 THEN
    IF NOT ('all' = ANY(v_coupon.applicable_products) OR v_clean_product = ANY(v_coupon.applicable_products)) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_ELIGIBLE', 'message', 'This coupon is not valid for the selected product.');
    END IF;
  END IF;

  IF v_clean_email <> '' AND v_coupon.max_uses_per_customer IS NOT NULL THEN
    SELECT count(*)::INTEGER
      INTO v_customer_uses
      FROM public.coupon_redemptions
     WHERE coupon_id = v_coupon.id
       AND lower(trim(customer_email)) = v_clean_email
       AND status = 'completed';

    IF v_customer_uses >= v_coupon.max_uses_per_customer THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CUSTOMER_LIMIT_REACHED', 'message', 'You have already used this coupon the maximum number of times.');
    END IF;
  END IF;

  -- Compute exact discount server-side
  IF v_coupon.discount_type = 'percentage' THEN
    IF v_coupon.discount_value > 100 THEN
      v_discount := p_original_amount;
    ELSE
      v_discount := round((p_original_amount * v_coupon.discount_value) / 100.0, 2);
    END IF;
    IF v_coupon.max_discount IS NOT NULL AND v_discount > v_coupon.max_discount THEN
      v_discount := round(v_coupon.max_discount, 2);
    END IF;
  ELSE
    v_discount := round(v_coupon.discount_value, 2);
  END IF;

  -- Clamp discount so final payable amount is never negative or below Razorpay minimum (1.00)
  IF v_discount > (p_original_amount - v_min_payable) THEN
    v_discount := GREATEST(0, round(p_original_amount - v_min_payable, 2));
  END IF;
  IF v_discount < 0 THEN
    v_discount := 0;
  END IF;

  v_final := round(GREATEST(v_min_payable, p_original_amount - v_discount), 2);

  RETURN jsonb_build_object(
    'ok', true,
    'coupon_id', v_coupon.id,
    'code', v_coupon.code,
    'discount_type', v_coupon.discount_type,
    'discount_value', v_coupon.discount_value,
    'max_discount', v_coupon.max_discount,
    'description', v_coupon.description,
    'currency', upper(COALESCE(p_currency, 'INR')),
    'original_amount', round(p_original_amount, 2),
    'discount_amount', v_discount,
    'final_amount', v_final,
    'final_amount_minor', round(v_final * 100)::INTEGER
  );
END;
$$;

-- 5. Atomic & Idempotent Coupon Redemption RPC (called ONLY after verified Razorpay payment)
CREATE OR REPLACE FUNCTION public.sfx_record_coupon_redemption_v1(
  p_coupon_id UUID,
  p_coupon_code TEXT,
  p_customer_email TEXT,
  p_razorpay_order_id TEXT,
  p_razorpay_payment_id TEXT,
  p_currency TEXT,
  p_original_amount NUMERIC,
  p_discount_amount NUMERIC,
  p_final_amount NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing UUID;
  v_coupon RECORD;
  v_clean_email TEXT := lower(trim(COALESCE(p_customer_email, '')));
  v_cust_uses INTEGER := 0;
BEGIN
  IF p_coupon_id IS NULL OR p_razorpay_order_id IS NULL OR trim(p_razorpay_order_id) = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Missing coupon_id or razorpay_order_id.');
  END IF;

  -- Idempotency check: duplicate webhook / verify-payment retry must NEVER double-count
  SELECT id INTO v_existing
    FROM public.coupon_redemptions
   WHERE razorpay_order_id = p_razorpay_order_id
      OR (p_razorpay_payment_id IS NOT NULL AND razorpay_payment_id = p_razorpay_payment_id)
   LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'already_recorded', true, 'redemption_id', v_existing);
  END IF;

  -- Row-level lock on coupon serializes concurrent redemptions safely
  SELECT * INTO v_coupon
    FROM public.coupons
   WHERE id = p_coupon_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COUPON_NOT_FOUND', 'message', 'Coupon not found.');
  END IF;

  IF v_coupon.max_uses IS NOT NULL AND v_coupon.total_uses >= v_coupon.max_uses THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COUPON_LIMIT_REACHED', 'message', 'Coupon usage limit exceeded concurrently.');
  END IF;

  IF v_clean_email <> '' AND v_coupon.max_uses_per_customer IS NOT NULL THEN
    SELECT count(*)::INTEGER INTO v_cust_uses
      FROM public.coupon_redemptions
     WHERE coupon_id = v_coupon.id
       AND lower(trim(customer_email)) = v_clean_email
       AND status = 'completed';
    IF v_cust_uses >= v_coupon.max_uses_per_customer THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CUSTOMER_LIMIT_REACHED', 'message', 'Per-customer coupon limit reached.');
    END IF;
  END IF;

  INSERT INTO public.coupon_redemptions (
    coupon_id,
    coupon_code,
    customer_email,
    razorpay_order_id,
    razorpay_payment_id,
    currency,
    original_amount,
    discount_amount,
    final_amount,
    status
  ) VALUES (
    v_coupon.id,
    COALESCE(NULLIF(upper(trim(p_coupon_code)), ''), v_coupon.code),
    v_clean_email,
    trim(p_razorpay_order_id),
    NULLIF(trim(COALESCE(p_razorpay_payment_id, '')), ''),
    upper(COALESCE(p_currency, 'INR')),
    round(COALESCE(p_original_amount, 0), 2),
    round(COALESCE(p_discount_amount, 0), 2),
    round(COALESCE(p_final_amount, 0), 2),
    'completed'
  )
  RETURNING id INTO v_existing;

  UPDATE public.coupons
     SET total_uses = total_uses + 1,
         updated_at = now()
   WHERE id = v_coupon.id;

  RETURN jsonb_build_object('ok', true, 'already_recorded', false, 'redemption_id', v_existing);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('ok', true, 'already_recorded', true);
END;
$$;

-- 6. Strict Row Level Security & Privilege Lockdown (service_role ONLY)
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupon_redemptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.coupons FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.coupon_redemptions FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.sfx_validate_coupon_v1(TEXT, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sfx_validate_coupon_v1(TEXT, TEXT, NUMERIC, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.sfx_record_coupon_redemption_v1(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sfx_record_coupon_redemption_v1(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC) TO service_role;
