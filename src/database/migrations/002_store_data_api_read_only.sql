-- Existing public store tables only. Writes go through the authenticated backend.
-- Run inside a transaction; no data, auth roles, or service_role grants are changed.
-- Intentionally no write policy, including for authenticated app administrators.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('category', 'product')
      AND policyname <> 'lah_store_public_read'
  ) THEN
    RAISE EXCEPTION 'Unexpected store policies: review before applying this migration';
  END IF;
END $$;

REVOKE ALL PRIVILEGES ON TABLE public.category, public.product
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.category, public.product TO anon, authenticated;

ALTER TABLE public.category ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lah_store_public_read ON public.category;
CREATE POLICY lah_store_public_read ON public.category
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS lah_store_public_read ON public.product;
CREATE POLICY lah_store_public_read ON public.product
  FOR SELECT TO anon, authenticated USING (true);

NOTIFY pgrst, 'reload schema';
