# LAH Vercel production repair — 06/11/2026

## Post-merge verification

The user merged all three repositories. Vercel built and assigned Production to:

| Application | Branch / commit | Deployment |
| --- | --- | --- |
| FE | release / d0329dd | dpl_FJMrJz7PUKnoSejjvx2UDtgewPCo |
| BE | release / b6e48ef | dpl_749acJTPcW5TkPvgdBUNthrgd4cy |
| Admin | main / 127c927 | dpl_38vJJhrSkQrSbqC6zY3omRkZfT6t |

All three are READY and custom domains point to these deployments. Read-only HTTP
checks confirmed /ready, CMS collections and FE/Admin deep links return 200.
FE/Admin source trees match the reviewed fixes. BE main/release match each other,
but their lockfile differs from the reviewed version and is invalid JSON at line2016.
Other backend files are unchanged. The repair on `codex/fix-release-lockfile`
restores the exact lockfile from4f55274, matching current package.json with Queue0.11.0.
npm ci dry-run and build pass; no package upgrades, DB writes or new email tests.
Merge this follow-up into main, then release, to restore reproducible installs.
The deployment evidence below describes the earlier manually promoted builds.

## Configuration and releases

Team `2709tbbs-projects`; three independent projects/repositories:

| Project | Domain | Production Branch |
| --- | --- | --- |
| landing-page-lah-be | api.leeanhhuy.com | release |
| landing-page-lah-fe | www.leeanhhuy.com (apex redirects here) | release |
| landing-page-lah-admin | admin.leeanhhuy.com | main |

These branch settings were read from Vercel, not inferred. They were preserved.
Merging FE/BE into main alone creates Preview. Review/merge `codex/vercel-production-fix`
into main, then release for FE/BE before the next normal Git production deploy.
Otherwise an old release tree could overwrite this manually promoted repair.
Admin production comes from main. Do not force-push, disable protection or reset DB.

Production environment values were transferred privately from existing local config
with explicit user authorization; no secret copies are committed. BE uses the observed
Supabase transaction pooler in ap-southeast-2, port 6543, username scoped to project
lfnaagqmelgibnghkhjr. `DB_SSL=true`, `DB_SSL_CA_FILE=certs/supabase-prod-ca-2021.crt`,
`DB_POOL_MAX=3`. TLS `encrypted` and `authorized` were both verified before deployment.
Local `.env` keeps its original direct connection. No TLS bypass is allowed.

BE also requires SUPABASE_URL/PUBLISHABLE_KEY, exact CORS_ORIGIN, RESEND_API_KEY,
RESEND_FROM, NEWSLETTER_TOKEN_SECRET, NEWSLETTER_EMAIL_ENABLED=true and
NEWSLETTER_PUBLIC_URL=https://www.leeanhhuy.com. Keep the signing secret stable.
Old MoMo variables do not enable payments; checkout remains quote-only.

FE/Admin `VITE_API_URL=https://api.leeanhhuy.com/api`. Admin additionally needs
VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY and
VITE_PUBLIC_SITE_URL=https://www.leeanhhuy.com. These are build-time public settings;
never put server credentials into Vite. Both apps now have SPA rewrites.
Immutable old Preview URLs keep old env/bundles. Preview env is separate from
Production and needs its own values and exact approved CORS origins before review.

## Newsletter on Vercel

`api/index.js` exports the compiled Express app; `api/newsletter-worker.js` is a
separate Queue consumer. The `lah-newsletter-confirmation` trigger and SDK use syd1.
The Queue SDK is pinned to 0.11.0. Queue payloads contain only jobId, no email/token.
No intervals run inside Vercel Functions. Node `npm start` retains local polling.

Signup publishes a delayed (5-second) durable trigger before its DB transaction
commits. Publish failure rolls back the record/cooldown; retrying the HTTP request
can try again. A consumer arriving before commit retries a missing row for up to
2 minutes; a rolled-back/orphan ID never sends. Queue retention is 24 hours.
The consumer processes only its job, respects the DB lease/next_attempt_at and
acknowledges terminal/duplicate jobs. Resend uses the original stable idempotency key.
Provider calls remain outside DB transactions. DB/network failures retry after 60s;
delivery retries follow existing backoff, maximum 6 attempts, stop at 23 hours.

This is confirmation/unsubscribe only. Campaigns, bounce/complaint processing,
shared abuse controls, paid PDF fulfillment and MoMo settlement remain unfinished.
Vercel Queues is beta; observe queue failures and DB outbox statuses after releases.
The sending key previously pasted into chat should be rotated privately; update
only RESEND_API_KEY and redeploy, keeping NEWSLETTER_TOKEN_SECRET unchanged.

## Evidence

- BE build and 56/56 tests against disposable local PostgreSQL pass, including
  CORS, auth/RLS, queue rollback, duplicate/targeted delivery and retry timing.
- FE/Admin builds pass; Admin 24/24 tests pass. No UI redesign.
- BE staged then promoted: dpl_AUQceom4WwoiFjNYaLaozbwQALDZ.
- Admin staged then promoted: dpl_DR9QYH8kr4fRwpnNgTG2F9A1ACpx.
- FE Git production build staged then promoted: dpl_E852sz4rAurJhArPK6dNLLxMUSDC,
  source commit 363033d. CLI video upload was stopped; no asset was removed.
- Production /ready and CMS/categories return 200; anonymous /api/auth/me returns401.
  Allowed origins receive exact ACAO; untrusted origin receives403.
- FE deep links /store, /newsletter/confirm, /newsletter/unsubscribe return200.
  Browser CMS requests return200 and show explicit empty states, not load errors.
  CMS has no Published entries; enter real content in Admin to populate it.
- User confirmed production Admin login, receipt and confirmation of the authorized
  production test email. Resend acceptance after1 attempt; Supabase Active,
  confirmed_at2026-11-06T12:22:28.423Z. Original Active subscription preserved.
- The first test had a local worker sharing the DB, so it did not independently
  prove cloud delivery. A second explicitly authorized test stopped local API/worker
  PID28884 and verified port3001 closed before POSTing through the production domain.
  Vercel Queue alone processed the new job: created_at2026-11-06T12:30:40.277Z,
  Sent at2026-11-06T12:30:47.108Z, attempts1, error_code null. No local worker was
  restarted until Sent was observed. This proves delivery does not depend on the PC;
  Sent still means provider acceptance, not recipient opening. Local API restored
  afterward. Use separate development data before further newsletter development.
- Runtime error/warning scan after API smoke test found no records; this is a
  bounded observation, not continuous monitoring. No monitoring drain configured here.

Before promotion: build/test, stage using Production env (`--prod --skip-domain`),
verify API/DB/CORS first, then FE/Admin, then promote the tested deployment.
`.vercelignore` excludes `.env*` and private local artifacts from CLI source uploads.
