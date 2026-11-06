-- Additive newsletter opt-in and private durable email queue. No contact backfill/sends.
ALTER TABLE public.newsletter_subscriber
  ADD COLUMN IF NOT EXISTS confirmation_id uuid,
  ADD COLUMN IF NOT EXISTS confirmation_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmation_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS unsubscribed_at timestamptz;

CREATE TABLE IF NOT EXISTS public.newsletter_email (
  id uuid PRIMARY KEY,
  subscriber_id uuid NOT NULL REFERENCES public.newsletter_subscriber(id) ON DELETE CASCADE,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Sent','Failed','Cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_until timestamptz,
  provider_id text,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS newsletter_email_due ON public.newsletter_email(next_attempt_at) WHERE status='Pending';
CREATE INDEX IF NOT EXISTS newsletter_email_subscriber ON public.newsletter_email(subscriber_id);

DO $$ DECLARE t text; r text; c text; BEGIN
  FOREACH t IN ARRAY ARRAY['newsletter_subscriber','newsletter_email'] LOOP
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t) THEN
      RAISE EXCEPTION 'Unexpected newsletter policy; review before applying';
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
    -- Column grants are independent of table grants; revoke both, including PUBLIC.
    FOR c IN SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=t LOOP
      EXECUTE format('REVOKE ALL (%I) ON public.%I FROM PUBLIC',c,t);
    END LOOP;
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
        EXECUTE format('REVOKE ALL ON public.%I FROM %I',t,r);
        FOR c IN SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=t LOOP
          EXECUTE format('REVOKE ALL (%I) ON public.%I FROM %I',c,t,r);
        END LOOP;
      END IF;
    END LOOP;
  END LOOP;
END $$;
