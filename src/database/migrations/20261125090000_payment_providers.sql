-- Additive: a second payment provider (SePay) next to VietQR. Requires 20261123150000_store_orders.sql.
-- No backfill beyond the column default; existing orders are VietQR.
ALTER TABLE public.store_order ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'VIETQR';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.store_order'::regclass AND conname='store_order_payment_method_check') THEN
    ALTER TABLE public.store_order ADD CONSTRAINT store_order_payment_method_check CHECK (payment_method IN ('VIETQR','SEPAY'));
  END IF;
END $$;

-- The same bank transfer can be reported by both providers (one MB account); uniqueness stays per provider.
ALTER TABLE public.payment_transaction DROP CONSTRAINT IF EXISTS payment_transaction_provider_check;
ALTER TABLE public.payment_transaction ADD CONSTRAINT payment_transaction_provider_check CHECK (provider IN ('VIETQR','SEPAY'));

-- New columns inherit the table-level revokes; re-assert column privileges for the API roles.
DO $$ DECLARE r text; BEGIN
  REVOKE ALL (payment_method) ON public.store_order FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL (payment_method) ON public.store_order FROM %I', r);
    END IF;
  END LOOP;
END $$;
