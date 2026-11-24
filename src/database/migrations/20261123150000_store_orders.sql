-- Additive VietQR digital-order schema. Private to the backend: no Data API access, no backfill.
CREATE TABLE IF NOT EXISTS public.store_order (
  id uuid PRIMARY KEY,
  order_code text NOT NULL UNIQUE CHECK (order_code ~ '^LAH[0-9A-Z]{10}$'),
  status text NOT NULL CHECK (status IN ('PENDING_PAYMENT','PAYMENT_INIT_FAILED','EXPIRED','PAID','FULFILLED','NEEDS_REVIEW','REFUNDED','CANCELLED')),
  customer_email text NOT NULL CHECK (length(customer_email) BETWEEN 3 AND 254),
  customer_name text NOT NULL CHECK (length(customer_name) BETWEEN 1 AND 120),
  total bigint NOT NULL CHECK (total > 0),
  currency text NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
  -- sha256 of the client's Idempotency-Key, which doubles as the order status token.
  status_token_hash text NOT NULL UNIQUE CHECK (status_token_hash ~ '^[a-f0-9]{64}$'),
  transfer_content text NOT NULL,
  qr_code text,
  qr_link text,
  vietqr_transaction_ref_id text,
  bank_code text,
  bank_name text,
  bank_account text,
  account_name text,
  expires_at timestamptz NOT NULL,
  paid_at timestamptz,
  fulfilled_at timestamptz,
  review_reason text,
  last_reconciled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS store_order_status_created ON public.store_order(status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.store_order_item (
  order_id uuid NOT NULL REFERENCES public.store_order(id) ON DELETE CASCADE,
  product_id text NOT NULL,
  title text NOT NULL,
  unit_price bigint NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  line_total bigint NOT NULL CHECK (line_total = unit_price * quantity),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS public.payment_transaction (
  id uuid PRIMARY KEY,
  provider text NOT NULL DEFAULT 'VIETQR' CHECK (provider = 'VIETQR'),
  reference_number text NOT NULL,
  provider_transaction_id text,
  order_id uuid REFERENCES public.store_order(id) ON DELETE SET NULL,
  amount bigint NOT NULL,
  trans_type text NOT NULL CHECK (trans_type IN ('C','D')),
  content text NOT NULL DEFAULT '',
  bank_account_last4 text,
  transaction_time timestamptz,
  match_result text NOT NULL CHECK (match_result IN ('MATCHED','SAME_PAYMENT','AMOUNT_MISMATCH','LATE','ALREADY_PAID','ORDER_CLOSED','UNKNOWN_ORDER','WRONG_ACCOUNT','DEBIT_IGNORED')),
  source text NOT NULL CHECK (source IN ('WEBHOOK','RECONCILE')),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, reference_number)
);
-- One order is paid at most once, whichever path (webhook or reconcile) records it first.
CREATE UNIQUE INDEX IF NOT EXISTS payment_transaction_one_match ON public.payment_transaction(order_id) WHERE match_result = 'MATCHED';

CREATE TABLE IF NOT EXISTS public.store_order_email (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.store_order(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'FULFILLMENT' CHECK (kind IN ('FULFILLMENT')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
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
CREATE INDEX IF NOT EXISTS store_order_email_due ON public.store_order_email(next_attempt_at) WHERE status = 'Pending';
CREATE INDEX IF NOT EXISTS store_order_email_order ON public.store_order_email(order_id);

CREATE TABLE IF NOT EXISTS public.store_download (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.store_order(id) ON DELETE CASCADE,
  product_id text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  download_count integer NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  max_downloads integer NOT NULL DEFAULT 5 CHECK (max_downloads > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS store_download_order ON public.store_download(order_id);

-- Kept off public.product: that table is readable by anon through the Data API.
CREATE TABLE IF NOT EXISTS public.product_digital_asset (
  product_id varchar(100) PRIMARY KEY REFERENCES public.product(product_id) ON DELETE CASCADE,
  file_path text CHECK (file_path IS NULL OR file_path ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.pdf$'),
  file_size bigint CHECK (file_size IS NULL OR file_size > 0),
  -- No '?' in these patterns: knex raw() (test setup) treats it as a bind placeholder.
  youtube_url text CHECK (youtube_url IS NULL OR youtube_url ~ '^https://(www\.){0,1}(youtube\.com|youtu\.be)/[^[:space:]<>"'']+$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$ DECLARE t text; r text; c text; BEGIN
  FOREACH t IN ARRAY ARRAY['store_order','store_order_item','payment_transaction','store_order_email','store_download','product_digital_asset'] LOOP
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t) THEN
      RAISE EXCEPTION 'Unexpected store order policy; review before applying';
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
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
