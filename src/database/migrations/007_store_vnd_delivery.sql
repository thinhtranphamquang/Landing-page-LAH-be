-- No currency conversion. Abort if legacy fractional prices need manual review.
ALTER TABLE public.product ADD COLUMN IF NOT EXISTS delivery_type text;
UPDATE public.product SET delivery_type = CASE WHEN upper(type) = 'DIGITAL' THEN 'DIGITAL' ELSE 'PHYSICAL' END WHERE delivery_type IS NULL;
ALTER TABLE public.product ALTER COLUMN delivery_type SET NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.product'::regclass AND conname='product_delivery_type_check') THEN
    ALTER TABLE public.product ADD CONSTRAINT product_delivery_type_check CHECK (delivery_type IN ('DIGITAL','PHYSICAL'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.product'::regclass AND conname='product_vnd_price_check') THEN
    ALTER TABLE public.product ADD CONSTRAINT product_vnd_price_check CHECK (price = trunc(price) AND price >= 0 AND price <= 99999999);
  END IF;
END $$;
