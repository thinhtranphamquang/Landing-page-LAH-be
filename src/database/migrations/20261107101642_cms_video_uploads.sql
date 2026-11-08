CREATE TABLE IF NOT EXISTS public.cms_video_uploads (
  name text PRIMARY KEY CHECK (name ~ '^[a-f0-9-]{36}\.(mp4|webm)$'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 52428800),
  mime_type text NOT NULL CHECK (mime_type IN ('video/mp4','video/webm')),
  duration_seconds double precision NOT NULL CHECK (duration_seconds >= 1 AND duration_seconds <= 1800),
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Ready')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.cms_video_uploads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_video_uploads FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.cms_video_uploads FROM %I',r);
    END IF;
  END LOOP;
END $$;
