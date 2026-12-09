# LAH Backend — API for an artist website and digital store

REST API behind [leeanhhuy.com](https://www.leeanhhuy.com), the official website and digital store of the artist Lee Anh Huy. It serves the CMS content, runs the store checkout, confirms bank-transfer payments and delivers purchased PDF files by email.

- **Live API:** `https://api.leeanhhuy.com` (`GET /health`, `GET /ready`)
- **Status:** in production since November 2026; real-money payments verified end to end.
- **Related repos:** [public website](https://github.com/thinhtranphamquang/Landing-page-LAH-fe) · [admin console](https://github.com/thinhtranphamquang/Landing-page-LAH-admin)

## Why it exists

Before the website, the artist sold PDF sheet music by hand: chat with each buyer, wait for a bank transfer, then send the file manually. The store replaces that loop: customers pay by bank-transfer QR at any time, the backend confirms the payment and emails a download link automatically.

## Architecture

```mermaid
flowchart LR
  FE["Public website<br/>React + Vite"] -->|REST /api| API
  AD["Admin console<br/>React + Vite"] -->|REST /api + Supabase token| API
  API["Express + TypeScript API<br/>Vercel Functions"] --> DB[("PostgreSQL<br/>Supabase")]
  API --> ST["Supabase Storage<br/>private PDFs, videos"]
  API --> R2["Cloudflare R2 CDN<br/>published media"]
  API --> Q["Vercel Queues<br/>email outbox"]
  Q --> RS["Resend<br/>transactional email"]
  BANK["SePay<br/>bank-transfer webhook"] -->|HMAC-signed| API
```

## Features

- **CMS:** News, Music and Video with Draft/Published states. Public endpoints return Published items only; admin CRUD lives under `/api/admin/...`.
- **Store and checkout:** digital products priced in whole VND; `POST /api/checkout/quote` recalculates every price on the server.
- **Payments:** SePay bank transfer is live in production. A VietQR provider is implemented behind the same provider interface but not enabled.
- **Digital delivery:** after payment, an email outbox sends a private download link (valid 30 days, 5 downloads) for the PDF stored in a private bucket.
- **Newsletter:** double opt-in through Resend; confirm and unsubscribe are explicit `POST`s, so opening a link never changes consent.
- **Media:** published images and video teasers are copied to a public Cloudflare R2 bucket and served by CDN; drafts never leave private storage.

## How the payment flow stays correct

| Problem | What the code does |
| --- | --- |
| A double click or retry creates two orders | `POST /api/checkout` requires an `Idempotency-Key`; its SHA-256 hash is stored with a `UNIQUE` constraint, so the same key returns the existing order. |
| Someone fakes a "payment received" call | The SePay webhook checks an HMAC-SHA256 signature over the raw request body, compared in constant time. The route is mounted before `express.json()` so the body is not re-serialized. |
| A webhook is lost | Orders still pending after 60 seconds are reconciled by asking the provider for matching transactions; admins can also trigger reconciliation, and a daily cron sweeps unfinished deliveries. |
| A customer pays twice or the wrong amount | The order moves to `NEEDS_REVIEW` instead of being silently accepted; unmatched transactions are listed for the admin. |
| The email provider is down | Delivery goes through a database outbox processed by Vercel Queues with retries, so a paid order is never lost between "paid" and "emailed". |

Order states: `PENDING_PAYMENT` → `PAID` → `FULFILLED`, with `EXPIRED`, `NEEDS_REVIEW`, `REFUNDED`, `CANCELLED` and `PAYMENT_INIT_FAILED` enforced by a database `CHECK` constraint.

## Security

- Every admin write is checked by `requireAdmin`: the Supabase access token is verified on the server and must carry `app_metadata.role = "admin"`. Client-side flags or `user_metadata` never grant access.
- Request bodies are validated with JSON Schema (Ajv); public endpoints are rate limited.
- Only public values (API URL, Supabase URL and publishable key) are allowed in the frontends. Database credentials, service-role key, payment secrets and email keys stay in backend environment variables.

## Tech stack

Node.js 22 · Express · TypeScript (strict) · Knex + PostgreSQL (Supabase) · Ajv · Vercel Functions, Queues and Cron · Cloudflare R2 · Resend · Docker (test database)

## Project structure

```text
src/
  index.ts          route mounting, /health and /ready
  routes/           HTTP layer (checkout, sepay, vietqr, downloads, admin...)
  controllers/      request handling for CMS and products
  services/         business logic (orders, payments, fulfillment, newsletter)
  services/payments provider interface + SePay and VietQR implementations
  middlewares/      auth guard, validation, rate limiting
  database/migrations  SQL migrations (applied by scripts, never on deploy)
api/                Vercel entry points: HTTP app and queue workers
tests/              node:test suites (HTTP, schema and PostgreSQL integration)
```

## Getting started

Requires Node.js 22 and, for database tests, Docker.

```bash
npm ci
cp .env.example .env   # fill in local values; never point it at production
npm run dev            # http://localhost:3001
```

Checkout stays closed (`503 CHECKOUT_NOT_READY`) unless `CHECKOUT_ENABLED=true` and a payment provider is fully configured.

## Tests

```bash
npm test                     # build + HTTP and schema tests
npm run db:test:up           # local PostgreSQL 16 in Docker (127.0.0.1:55432)
npm run db:test:setup
npm run test:db              # integration tests against real PostgreSQL
npm run db:test:down
```

24 test files cover checkout, payment providers, webhooks, reconciliation, fulfillment, CMS and media. Integration tests run each suite in a throwaway schema.

## Deployment

Deployed on Vercel. The `release` branch is production; `main` builds preview deployments. Database migrations are applied by targeted scripts in `scripts/`, never automatically on deploy.

## Known limitations

- **Cold starts:** the first request after a deploy or long idle period can take several seconds on serverless functions.
- **Rate limiting is per instance:** the limiter keeps counters in memory, so limits are not shared across function instances. A shared store (for example Redis) or limits at the proxy would be needed at higher traffic.
- **No caching layer:** public CMS and product reads hit PostgreSQL directly.
- **Single region** (`syd1`).

## How it was built

Built by Tran Pham Quang Thinh with AI coding agents (Claude Code, Codex): I defined the order and payment rules, wrote task specs, and reviewed every change and test run before merging.

Detailed internal notes for maintainers (local QA database, auth runbook, history) are in [docs/DEVELOPMENT_NOTES.md](docs/DEVELOPMENT_NOTES.md).
