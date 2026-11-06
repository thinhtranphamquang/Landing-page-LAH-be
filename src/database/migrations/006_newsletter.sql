-- Private contact data. Only the server owner can read/write; no Data API policies.
CREATE TABLE IF NOT EXISTS public.newsletter_subscriber (
  id uuid PRIMARY KEY,
  email varchar(254) NOT NULL UNIQUE CHECK (email = lower(trim(email))),
  first_name varchar(100) NOT NULL,
  last_name varchar(100) NOT NULL,
  country varchar(100) NOT NULL,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Active','Unsubscribed')),
  consent_version text NOT NULL DEFAULT 'signup-v1',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.newsletter_subscriber ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.newsletter_subscriber FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='newsletter_subscriber') THEN
    RAISE EXCEPTION 'Unexpected newsletter policy; review before applying';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.newsletter_subscriber FROM %I',r);
    END IF;
  END LOOP;
END $$;
