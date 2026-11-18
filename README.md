# LAH backend

Start with [AGENTS.md](AGENTS.md), [project context](PROJECT_CONTEXT.md),
[current cross-repo handoff](docs/PROJECT_HANDOFF.md) and
[new-device setup](docs/NEW_DEVICE_SETUP.md). Dated baseline/test notes below are
historical evidence; the handoff distinguishes current Git, deployment and acceptance.

Node.js + Express + Knex/PostgreSQL. Install with `npm ci`, compile with
`npm run build`, start with `npm start`. TypeScript refuses to emit on errors.
The unmounted personnel/account/email scaffold is archived under `legacy/`.

08 Nov: video upload feature merged, private bucket and both migrations applied;
backend Production verified READY. Live video upload acceptance is still pending.
See [setup, API flow, limits and verification](docs/VIDEO_BACKGROUND_UPLOAD.md).

## Local test database

1. Start Docker Desktop.
2. `npm run db:test:up`
3. `npm run db:test:setup` (repeatable, fixed localhost test DB; categories only)
4. For manual local server use, copy `.env.example` to `.env` only if absent;
   verify it targets the local DB. An existing `.env` may target Production.
   Keep newsletter sending disabled unless an email test was requested.
5. `npm test` for HTTP authorization tests; `npm run test:db` also tests real PostgreSQL CRUD.
6. For manual UI QA after build/config review, `npm start` (port 3001).
   GET `/health` checks HTTP, GET `/ready` checks DB connectivity. Supabase Auth/Storage
   are not provided by the PostgreSQL container; see the new-device media caveat.
7. `npm run db:test:down` stops/removes only this test Compose project.

The test DB binds only 127.0.0.1 (default port 55432; numeric LAH_TEST_DB_PORT
override supported), uses disposable tmpfs storage, and loses
all data when stopped. Run setup again after starting a new container. Tests use
a fixed local connection, never a Supabase URL; each integration run creates and
removes a randomly named schema. Supabase Auth responses are simulated in tests;
these are not live sign-in or Supabase DB tests. Empty collections return 200 with []; missing individual products still return 404.

## Product write authorization

POST/PUT/PATCH/DELETE `/api/products` require `Authorization: Bearer <access_token>`.
The backend verifies the token through the configured Supabase `/auth/v1/user`
endpoint on every write. Only `app_metadata.role === "admin"` may write.
Set that metadata through a trusted Supabase administrator; `user_metadata`,
client role fields and demo tokens do not grant access. Never put service-role
keys into either frontend. Missing token: 401; non-admin: 403; unavailable or
unconfigured auth: 503. Public product/category reads remain public.

Admin FE now signs in through Supabase Auth and calls GET `/api/auth/me` with its
access token. This protected endpoint returns only the verified admin id/email/role.
There is no `/api/auth/login` proxy or demo fallback. The designated account is
`thinhtpq05@gmail.com`, confirmed by its owner; app_metadata.role was set to admin
by a trusted DB operation preserving other metadata. Do not create a public
endpoint that assigns this role. Passwords and tokens are not recorded in docs.

## Supabase database

Configure DATABASE_URL privately in `.env` with the actual DB password, URL-encoded.
Publishable keys do not replace PostgreSQL passwords. Use the exact connection
string from Dashboard > Connect. Direct connections may require IPv6; use Session
pooler for an IPv4 host. Enable DB_SSL=true and, if needed, DB_SSL_CA_FILE pointing
to the downloaded project CA. Certificate verification stays enabled. Do not add
conflicting sslmode options to DATABASE_URL. Review existing schema and RLS before
applying any future migration. Test setup commands deliberately cannot target this DB.

### Store Data API permissions

`src/database/migrations/002_store_data_api_read_only.sql` enables RLS on the
existing `public.category` and `public.product` tables. It removes all privileges
from PUBLIC/anon/authenticated, then restores SELECT to anon/authenticated with
an explicit read policy. No Data API role can write, including a signed-in admin:
admin writes must pass through Express authorization. Backend DB owner and
service_role privileges are unchanged; keep those credentials server-side.

The SQL is repeatable and rejects unexpected existing policies for review. It
does not create tables, seed content, alter other schemas, or change default
privileges for future tables. New tables need their own explicit grants/RLS.
The current store has no draft flag; all existing store rows remain publicly
readable as before. Future draft content needs a separate publication policy.

From this repo root, `node scripts/store-access.cjs` audits the configured LAH
Supabase DB without writes. `node scripts/store-access.cjs --apply` applies this
specific migration in a transaction, checks effective table/column privileges,
tests rejected DML as both API roles, and verifies row counts before committing.
It checks the expected project host and keeps certificate verification enabled.
Metadata-only before/after reports are saved in `reports/`; no credentials or row
contents are recorded. This is a targeted migration runner, not a general schema
migration system. Errors before commit roll back the operation. To reverse a
committed change, review the report's prior ACL/policies and prepare a targeted
transaction; do not blindly disable RLS or restore public write access.

Run `npm run db:test:setup` then `npm run test:db` for local migration regression
coverage. The access test runs inside a rolled-back transaction: role privileges,
RLS, repeat application, denied writes with real fixture rows, and the backend
write path are tested without modifying Supabase.

References:
- https://supabase.com/docs/guides/database/connecting-to-postgres
- https://supabase.com/docs/reference/javascript/auth-getuser
- https://supabase.com/docs/guides/auth/users
- https://supabase.com/docs/guides/database/postgres/row-level-security

The original baseline did not cover newsletter/email; their current server and
Production behavior is documented below and in the handoff. Payment/order/PDF
fulfillment remain incomplete; legacy MoMo sandbox code is not a completed flow.


## Store API contract

- GET /api/products and /api/categories return JSON arrays, including `[]` (200).
- GET /api/products?category=music&status=AVAILABLE filters a full array. Unknown
  valid category IDs return []; malformed filters/status return 400. Public FE
  paginates the array locally; backend does not paginate yet.
- GET /api/products/:id returns one product or 404.
- Authenticated admin POST returns 201; PUT/PATCH return 200 with the same product
  shape including category_label. PUT requires the full create payload; product_id
  must match the route. PATCH cannot change ID and must include at least one field.
- DELETE returns 200 or 404. Duplicate IDs return 409, missing category 400,
  malformed data 400. Server failures remain 500; they are not empty collections.
- Public reads include SOLD_OUT and PRE_ORDER. There is no draft/inventory model;
  the Admin form only offers the supported availability statuses.

`003_store_categories.sql` inserts required MUSIC/MERCH reference rows without
replacing existing labels or adding demo products. Applied to Supabase on
2026-11-04 after a repeatability check on local DB. Products remain empty.

`npm run test:db` now imports the sibling Admin and Public service cores and drives
actual HTTP -> PostgreSQL CRUD, round-trip detail preservation, filtering, duplicate
IDs, invalid updates and delete -> empty/404. Keep the three repos side by side.
`node scripts/serve-test-db.cjs` is an optional browser QA backend on port 3002;
it always uses local test DB, while retaining real Supabase Auth. It does not
replace the normal backend on 3001. Never seed QA products into remote DB.


## Current application contract — 2026-11-06

This section supersedes the older baseline's pending CMS/newsletter/currency notes.

- CMS: public GET `/api/news`, `/api/music`, `/api/videos` returns only Published
  content. Admin CRUD uses `/api/admin/news`, `/api/admin/music`, `/api/admin/videos`
  and verifies the current Supabase admin for every request. New entries default
  to Draft; changing back to Draft hides content on the next read. No scheduling,
  revision history or optimistic edit versioning yet.
- CMS media contract (07 Nov): Music `streamUrl` is the listening destination;
  optional `youtubeUrl` is a separate YouTube MV for View More and `shopUrl` is
  optional. The new field lives in existing JSONB; no migration is required.
  Music `youtubeUrl` and Video `videoUrl` must identify a YouTube video (watch,
  youtu.be, embed, Shorts or live). Optional Video `teaserUrl` accepts direct
  `.mp4`/`.webm` paths/HTTP(S) URLs with optional query parameters. Empty teaser
  uses a poster with full-video Play in the public FE, never a YouTube background.
  Managed uploads and `teaserStartSeconds`/`teaserEndSeconds` are described in the
  video runbook. Validation does not prove remote video availability/embedding.
  Keep listening/MV links independent; these changes have already merged.
- Images: POST `/api/admin/media` takes raw PNG/JPEG/WebP up to 5 MiB, verifies
  MIME/signature and admin, uploads a UUID object into private `lah-cms` Storage.
  Public `/api/media/:name` requires a Published CMS reference. Admin preview uses
  `/api/admin/media/:name` with auth. No public bucket, service key, overwrite or
  delete endpoint. Old unreferenced media remains private; cleanup is future work.
  External image URLs are outside these Storage policies. Storage role policies
  use JWT app_metadata; direct Storage access follows token lifetime/refresh.
- Newsletter: POST `/api/newsletter` accepts `{firstName,lastName,email,country}`.
  202 acknowledges a request; it does not prove inbox delivery. A private durable
  queue sends confirmation through Resend. New contacts remain Pending until POST
  `/api/newsletter/confirm` validates their signed link. POST
  `/api/newsletter/unsubscribe` cancels pending emails and sets Unsubscribed.
  Duplicate signups cannot overwrite personal data or reactivate an unsubscribed
  contact. GET `/api/admin/newsletter` remains admin-only/read-only. Both newsletter
  tables have RLS and no Data API grants/policies. No campaign sending or fulfillment yet.
- Signup limit: 15 requests/minute/IP; quote limit: 60/minute/IP. Limits are bounded
  in process memory, not shared across replicas. Express trust proxy stays off.
  Configure a reviewed trusted proxy and shared edge limiter before public hosting.
- Products require `delivery_type: DIGITAL | PHYSICAL` on POST/PUT. `type` remains a
  display label (PDF, CD, shirt, etc.). Prices are whole VND, 0..99,999,999; PATCH
  uses the same bounds. Migration 007 does not convert monetary values and fails
  on fractional legacy prices. Do not relabel real USD prices as VND.
- POST `/api/checkout/quote` accepts only `{items:[{productId,quantity}]}` (1..20
  unique IDs, integer quantity 1..99). It reloads price/status/delivery from DB.
  Missing or sold-out items return 409 CART_CHANGED; invalid cart returns 400.
  Physical/mixed carts have `shippingFee: null`, `total: null`, country VN until
  a shipping policy is configured. Digital-only shipping is 0. Quotes are a review,
  not a price reservation, order or authorization to charge.
- `/api/checkout`, `/api/payments/momo`, `/api/payments/momo/ipn` return 503
  CHECKOUT_NOT_READY. Old sandbox controller/service code is unmounted. Adding
  MoMo keys alone MUST NOT turn payment on. Orders, verified/idempotent IPN,
  reconciliation and PDF/email fulfillment remain to be implemented and tested.

Migrations 004–007 are applied to the configured Supabase project. For a fresh
installation apply schema + Store grants/reference categories first. Create the
private `lah-cms` bucket through Storage API/Dashboard (5 MiB, PNG/JPEG/WebP), then
apply 004/005 in a transaction; never edit Storage metadata rows directly.
`node scripts/cms-migrate.cjs` and `node scripts/commerce-prep-migrate.cjs` audit
read-only by default. `--apply` runs only their named migrations after checking the
exact LAH host, TLS and current grants. The commerce preparation runner requires
zero existing products to avoid silently reinterpreting existing prices.
Reports in `reports/` contain metadata/counts only. Do not run remote reset/seed.

Validation: build + `npm run test:db` 45/45 pass (2026-11-06). Integration uses
isolated local PostgreSQL schemas and HTTP auth/storage fixtures, not live
Supabase authentication. Browser QA separately verified live CMS image publication
and subscriber persistence; mixed checkout was verified against local DB only.
Keep sibling FE/Admin repos alongside this repo for cross-repo contract tests.

### Next commerce implementation boundary

User decisions: MoMo selected but no merchant/keys; VND; physical delivery within
Vietnam, shipping fee undecided; primarily digital PDF by email, optionally a
YouTube link. Resend confirmation is integrated with verified `mail.leeanhhuy.com`;
Production uses Vercel and `https://www.leeanhhuy.com`. Local links still use their
configured local origin. Prepare merchant sandbox access, then implement durable orders,
server price snapshots, payment attempts/idempotency, signed IPN matched to stored
partner/order/amount, delivery outbox/retry and private PDF access. Never fulfill
from browser redirects or unsigned callbacks. Receiving mail in Gmail does not
require customers to grant Gmail access to LAH. Do not place paid PDF files or
optional purchase-only YouTube links in public product fields or the CMS bucket.

Official references for the next implementation:
- https://developers.momo.vn/v3/vi/docs/payment/api/collection-link/
- https://developers.momo.vn/v3/vi/docs/payment/api/result-handling/notification/
- https://supabase.com/docs/guides/storage/buckets/fundamentals
- https://supabase.com/docs/guides/storage/security/access-control

## Newsletter email — 2026-11-06

Production update: see [Vercel deployment log](docs/VERCEL_DEPLOYMENT_2026-11-06.md).
Vercel now uses a durable Queue consumer; the interval described below applies to
standalone Node only. Production website/email origin is `https://www.leeanhhuy.com`.

Migration `20261106101724_newsletter_email.sql` was created with Supabase CLI and
kept in this repository's existing migration directory. It adds confirmation
timestamps/nonce and a private `newsletter_email` outbox; it does not send to or
activate old contacts. Run `node scripts/newsletter-email-migrate.cjs` for read-only
audit, then `--apply` for the tested additive migration against the exact LAH host.
The runner verifies TLS, effective table/column grants, RLS and unchanged row counts.
Applied remotely: `reports/newsletter-email-migration-2026-11-06T10-27-06-061Z.json`.

Backend-only configuration (see `.env.example`; preserve an existing `.env`):

- `NEWSLETTER_EMAIL_ENABLED=true` enables signup queuing and the worker.
- `RESEND_API_KEY`: Sending access scoped to the verified domain. Never put in Vite.
- `RESEND_FROM="LAH <notifications@mail.leeanhhuy.com>"`.
- `NEWSLETTER_PUBLIC_URL`: website origin only. HTTPS required in production;
  loopback HTTP is accepted only outside production. Current local origin is
  `http://127.0.0.1:5173`; links work only on this machine while FE/API run.
- `NEWSLETTER_TOKEN_SECRET`: 32 random bytes encoded as base64url (43 characters).
  Keep private and stable independently of the Resend key. Rotating it invalidates
  existing confirmation/unsubscribe links. Back it up privately with configuration.

`npm start` starts the worker alongside HTTP. The worker claims one due email every
2 seconds using a 120-second lease and short `FOR UPDATE SKIP LOCKED` transaction.
Provider calls are outside the transaction, timeout after 10 seconds, reject
redirects, and use `newsletter-confirm/<job UUID>` as the stable Idempotency-Key.
Network/429/5xx/409 failures retry with bounded backoff, at most six attempts;
permanent failures stop. No retries after 23 hours (inside Resend's 24-hour
idempotency window). Failed/expired jobs require a new signup request; there is no
manual replay endpoint. Payload is cleared after Sent/Failed/Cancelled. Sent means
provider acceptance, not delivered/opened. Raw provider responses, tokens, recipients
and keys are never logged by this integration.

Confirmation links expire after 24 hours, are HMAC-signed with purpose/subscriber/
nonce, and must match current DB state. Requests for the same Pending address can
queue a new link at most once per hour; previous confirmation links then stop
working. Unsubscribe links remain usable across confirmation rotation. Active and
Unsubscribed addresses get the same generic signup response but no new email.
Resubscription after Unsubscribed is deliberately not implemented. GET/render never
changes consent: the website reads the token from a URL fragment, requires an
explicit button, sends it only in a POST body and removes it from the URL on success.
An already in-flight provider request may finish after cancellation; it never
reactivates the subscriber. Confirmation/unsubscribe continue working with sending disabled if the token secret
is present. Only explicit new signups trigger email; no subscriber backfill.

Operational check (private DB access, no recipient/token output):

```sql
SELECT status, count(*) FROM newsletter_email GROUP BY status;
SELECT status, error_code, count(*) FROM newsletter_email
WHERE created_at > now() - interval '1 day' GROUP BY status, error_code;
```

Resolve `RESEND_HTTP_401/403` by checking the backend key/domain permission;
`RESEND_HTTP_422` by checking sender/payload in Resend. After fixing configuration,
restart the backend and request another signup after the address cooldown. Never
replay old payloads outside the idempotency window or activate contacts manually.
The key originally supplied in chat should be revoked/replaced before production.

Verification: BE build and local PostgreSQL suite **53/53 pass**, FE build and
**51/51 pass**. This also corrected an old Store ACL test fixture that lacked the
now-required `delivery_type`; no Store runtime behavior changed. Browser QA at
375px/1440px verified Pending on link-open, explicit confirm to Active, unsubscribe
to Unsubscribed, repeat-safe cancellation and invalid-link error, using local DB.
One user-authorized live confirmation email was accepted by Resend on the first
attempt. The user confirmed Gmail receipt and clicked the confirmation; a read-only
Supabase check verified Active with confirmed_at `2026-11-06T10:38:19.278Z`.
Anonymous Data API GET on the email queue returned 401. The real confirmed contact
is retained; isolated browser QA contact data is removed with the disposable DB.

Scope is subscription confirmation/unsubscribe, not composing or broadcasting
newsletters. Production HTTPS/routing and Vercel Queue are configured; an always-running
Node worker applies only to standalone hosting. Shared abuse limits, operational
monitoring, bounce/complaint handling and a campaign workflow remain separate work.
Campaigns must honor Active/suppression/unsubscribe. No campaign or PDF delivery is enabled.

References:
- https://resend.com/docs/api-reference/emails/send-email
- https://resend.com/docs/dashboard/emails/idempotency-keys
- https://resend.com/docs/dashboard/broadcasts/introduction
