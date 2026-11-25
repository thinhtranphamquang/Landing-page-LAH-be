-- Store product images uploaded from Admin live in the private lah-cms bucket.
-- Products have no draft state (every row is listed publicly), so an image referenced
-- by any product may be read like an image referenced by Published CMS content.
-- Replaces only the lah-cms image read policy; upload policy and buckets are unchanged.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='lah-cms' AND public=false) THEN
    RAISE EXCEPTION 'Private lah-cms bucket missing: review before applying';
  END IF;
END $$;
DROP POLICY IF EXISTS lah_cms_image_read ON storage.objects;
CREATE POLICY lah_cms_image_read ON storage.objects FOR SELECT TO anon, authenticated
USING (bucket_id='lah-cms' AND (
  (auth.jwt()->'app_metadata'->>'role' = 'admin') OR
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.status='Published' AND c.data->>'imageUrl' = '/api/media/' || name) OR
  EXISTS (SELECT 1 FROM public.product p WHERE p.image_url = '/api/media/' || name)
));
