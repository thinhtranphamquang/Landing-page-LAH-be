-- Run in a transaction. No demo content; the default is private draft.
CREATE TABLE IF NOT EXISTS public.cms_content (
  kind text NOT NULL CHECK (kind IN ('news','music','video')),
  id varchar(100) NOT NULL,
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Published')),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS cms_content_published ON public.cms_content(kind, updated_at DESC) WHERE status = 'Published';
ALTER TABLE public.cms_content ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_content FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='cms_content' AND policyname <> 'lah_cms_published_read') THEN
    RAISE EXCEPTION 'Unexpected CMS policies; review before applying';
  END IF;
END $$;
DROP POLICY IF EXISTS lah_cms_published_read ON public.cms_content;
CREATE POLICY lah_cms_published_read ON public.cms_content FOR SELECT USING (status = 'Published');
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.cms_content FROM %I',r);
      EXECUTE format('GRANT SELECT ON public.cms_content TO %I',r);
    END IF;
  END LOOP;
END $$;
