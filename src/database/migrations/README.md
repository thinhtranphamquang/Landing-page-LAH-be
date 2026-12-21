# Database migrations

Plain SQL, applied in the order below. There is **no auto-apply on deploy**: each change goes to the cloud database through its own targeted runner in `scripts/`, which checks the target host, keeps TLS verification on and writes a metadata-only report to the git-ignored `reports/` folder. Every migration listed here is already applied in Production (see section 4 of [the handoff](../../../docs/PROJECT_HANDOFF.md)); do not re-run or rename them.

| Order | File | What it adds | Applied by |
| --- | --- | --- | --- |
| 1 | `create_tables.sql` | Baseline `category` and `product` tables | No runner in `scripts/` (baseline schema) |
| 2 | `002_store_data_api_read_only.sql` | Read-only Data API access for the store tables | `scripts/store-access.cjs` |
| 3 | `003_store_categories.sql` | MUSIC/MERCH reference categories | No runner in `scripts/` |
| 4 | `004_cms_content.sql`, `005_cms_storage_policies.sql` | CMS tables (Draft/Published) and private `lah-cms` storage policies | `scripts/cms-migrate.cjs` |
| 5 | `006_newsletter.sql`, `007_store_vnd_delivery.sql` | Private newsletter contacts; whole-VND prices and delivery fields | `scripts/commerce-prep-migrate.cjs` |
| 6 | `20261106101724_newsletter_email.sql` | Newsletter opt-in and durable email outbox | `scripts/newsletter-email-migrate.cjs` |
| 7 | `20261107101642_cms_video_uploads.sql`, `20261107101708_cms_video_storage_policies.sql` | Video upload registry and private `lah-cms-video` policies | Supabase (remote versions differ from the file names) |
| 8 | `20261123150000_store_orders.sql` | Digital store orders and payment ledger | `scripts/store-orders-migrate.cjs` |
| 9 | `20261125090000_payment_providers.sql` | Second payment provider (SePay) | `scripts/payment-providers-migrate.cjs` |
| 10 | `20261125150000_store_product_images.sql` | Product images uploaded from Admin | `scripts/store-product-images-migrate.cjs` |
| 11 | `20261125170000_store_order_phone.sql` | Optional customer phone on orders | `scripts/store-order-phone-migrate.cjs` |
| 12 | `20261126090000_public_media_objects.sql` | Registry of media synced to the public CDN bucket | `scripts/public-media-migrate.cjs` |

The mixed naming is historical: the first files were numbered, later ones use a `YYYYMMDDHHMMSS_` timestamp. New migrations use the timestamp form and get their own runner.

The local test database (`npm run db:test:setup`, see `scripts/setup-test-db.cjs`) builds its schema from a subset of these files. Sample rows for local development live in [`../seeds/sample_data.sql`](../seeds/sample_data.sql) and are never applied to Production.
