-- Records which Published media objects were synced into the public lah-public-media bucket.
-- Written only by the backend (DB owner role); anon/authenticated get no access (RLS on, no policies).
-- Does not check Storage buckets: the audited runner asserts the bucket before applying.
CREATE TABLE IF NOT EXISTS public.public_media_objects (
  name text PRIMARY KEY CHECK (name ~ '^[a-f0-9-]{36}\.(png|jpg|webp|mp4)$'),
  source_bucket text NOT NULL CHECK (source_bucket IN ('lah-cms','lah-cms-video')),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  synced_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.public_media_objects ENABLE ROW LEVEL SECURITY;
-- Guarded so the migration also runs on a plain local Postgres without Supabase roles.
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.public_media_objects FROM %I',r);
    END IF;
  END LOOP;
END $$;
