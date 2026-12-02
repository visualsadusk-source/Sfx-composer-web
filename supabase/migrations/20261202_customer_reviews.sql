-- ============================================================================
-- SFX COMPOSER — CUSTOMER REVIEWS TABLE (ADMIN-MANAGED, RLS-PROTECTED)
-- Stores only genuine, admin-moderated customer feedback.
-- Public visitors can ONLY read rows where published = true.
-- Adding, editing, publishing, removing, and marking verified_purchase
-- are strictly restricted to authorized admins (service_role / admin API).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.customer_reviews (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_text       TEXT NOT NULL CHECK (char_length(trim(review_text)) >= 10 AND char_length(review_text) <= 600),
  customer_name     TEXT,
  customer_role     TEXT,
  rating            SMALLINT CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
  avatar_url        TEXT,
  verified_purchase BOOLEAN NOT NULL DEFAULT false,
  verified_order_id TEXT,
  published         BOOLEAN NOT NULL DEFAULT false,
  display_order     INTEGER NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customer_reviews_published_order
  ON public.customer_reviews (published, display_order ASC, created_at DESC);

ALTER TABLE public.customer_reviews ENABLE ROW LEVEL SECURITY;

-- Public read-only access to explicitly published genuine reviews only
DROP POLICY IF EXISTS "Public can read published customer reviews" ON public.customer_reviews;
CREATE POLICY "Public can read published customer reviews"
  ON public.customer_reviews
  FOR SELECT
  TO anon, authenticated
  USING (published = true);

-- Note: No public INSERT / UPDATE / DELETE policies are granted.
-- All review moderation and purchase verification must go through
-- authenticated admin Edge Functions using the service_role key.
