-- Additive: optional customer phone on checkout orders, so the team can reach a buyer
-- when the email bounces or a payment needs review. Requires 20261123150000_store_orders.sql.
-- Stored normalised by the API: optional leading '+', then 9-15 digits. No backfill.
-- No '?' in this file: knex raw() (local test setup) treats it as a binding placeholder.
ALTER TABLE public.store_order ADD COLUMN IF NOT EXISTS customer_phone text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.store_order'::regclass AND conname='store_order_customer_phone_check') THEN
    ALTER TABLE public.store_order ADD CONSTRAINT store_order_customer_phone_check CHECK (customer_phone IS NULL OR customer_phone ~ '^\+{0,1}[0-9]{9,15}$');
  END IF;
END $$;

-- New columns inherit the table-level revokes; re-assert column privileges for the API roles.
DO $$ DECLARE r text; BEGIN
  REVOKE ALL (customer_phone) ON public.store_order FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL (customer_phone) ON public.store_order FROM %I', r);
    END IF;
  END LOOP;
END $$;
