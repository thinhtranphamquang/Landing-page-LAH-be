-- Create PRIVATE lah-cms-video through Storage API first: 50 MiB, video/mp4 + video/webm.
-- Never insert/update Storage metadata directly. Does not change the image bucket.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='lah-cms-video' AND public=false) THEN
    RAISE EXCEPTION 'Create private lah-cms-video bucket before applying policies';
  END IF;
END $$;
DROP POLICY IF EXISTS lah_cms_video_read ON storage.objects;
CREATE POLICY lah_cms_video_read ON storage.objects FOR SELECT TO anon, authenticated
USING (bucket_id='lah-cms-video' AND (
  auth.jwt()->'app_metadata'->>'role' = 'admin' OR
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.kind='video' AND c.status='Published'
    AND c.data->>'teaserUrl' = '/api/video-media/' || name)
));
DROP POLICY IF EXISTS lah_cms_video_upload ON storage.objects;
CREATE POLICY lah_cms_video_upload ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id='lah-cms-video' AND auth.jwt()->'app_metadata'->>'role' = 'admin'
  AND name ~ '^[a-f0-9-]{36}\.(mp4|webm)$');
-- Immutable objects: no UPDATE/DELETE policy. Unused uploads remain private.
