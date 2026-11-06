-- Create the PRIVATE lah-cms bucket using the Storage API or Dashboard first.
-- The Storage tables themselves must not be modified directly.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='lah-cms' AND public=false) THEN
    RAISE EXCEPTION 'Create private lah-cms bucket before applying storage policies';
  END IF;
END $$;
DROP POLICY IF EXISTS lah_cms_image_read ON storage.objects;
CREATE POLICY lah_cms_image_read ON storage.objects FOR SELECT TO anon, authenticated
USING (bucket_id='lah-cms' AND (
  (auth.jwt()->'app_metadata'->>'role' = 'admin') OR
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.status='Published' AND c.data->>'imageUrl' = '/api/media/' || name)
));
DROP POLICY IF EXISTS lah_cms_image_upload ON storage.objects;
CREATE POLICY lah_cms_image_upload ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id='lah-cms' AND auth.jwt()->'app_metadata'->>'role' = 'admin'
  AND name ~ '^[a-f0-9-]{36}\.(png|jpg|webp)$');
-- No overwrite or delete policy: existing image URLs are immutable.
