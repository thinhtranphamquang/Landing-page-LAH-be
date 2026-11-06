-- Required reference data for the existing MUSIC/MERCH product contract.
-- Safe to repeat; preserve existing labels and never seed sample products.
INSERT INTO public.category (category_id, label)
VALUES ('music', 'MUSIC'), ('merch', 'MERCH')
ON CONFLICT (category_id) DO NOTHING;
