# Admin video upload and whole-clip loop — updated 26 November 2026

**Update 25–26 November 2026 (branch `claude/media-performance`, not merged or rolled out):** Admin now optimizes the teaser in the browser before upload (Mediabunny, MP4 H.264 faststart, no audio, about 3 Mbps, Chrome/Edge with WebCodecs). The teaser must be **10–20 seconds** (source file up to 500 MB) and the uploaded MP4 at most **15 MiB**; the backend ticket accepts only `video/mp4`, 10–20.5 seconds, 15 MiB, and `complete` requires `moov` before `mdat` (HTTP 422 otherwise). Published, Ready teasers up to 15 MiB are synced by the backend (service role) into the public bucket `lah-public-media` and served by CDN URL; Draft never; the database still stores only `/api/video-media/...` paths, and the old redirect route remains the fallback. The 50 MiB / 1–1,800 second limits, WebM source and the signed-redirect-only description below describe the earlier flow and legacy uploads (already-Ready files stay valid). Rollout order, limits and verification: [performance report 25/11](history/PERFORMANCE_2026-11-25.md). Local/fixture results only; no live Production acceptance.

Current performance-branch implementation: clips are trimmed externally, Admin/FE loop the entire file, no trim controls. Not merged/deployed to Production yet; [performance report](history/PERFORMANCE_2026-11-18.md) overrides the historical loop-selection results below.

Status as of 08 November 2026: the private bucket and both reviewed migrations
have been applied to the LAH Supabase project. Backend and FE releases were verified
READY; Admin PR7 has merged, but its deployment and live video upload acceptance
have not been verified in this documentation task. See the
[current handoff](PROJECT_HANDOFF.md) and [cloud audit](reports/LAH_VIDEO_STORAGE_SETUP_2026-11-08.json).
Do not repeat setup merely because remote migration timestamps differ from filenames.

## Applied production setup — 08 November 2026

- Project: `lfnaagqmelgibnghkhjr`, Sydney. Bucket `lah-cms-video`: private,
  52,428,800 bytes, `video/mp4` and `video/webm`. Image bucket unchanged.
- `20261107101642_cms_video_uploads.sql` was recorded remotely as
  `20261108144604 / cms_video_uploads`.
- `20261107101708_cms_video_storage_policies.sql` was recorded remotely as
  `20261108145441 / cms_video_storage_policies`.
- MCP assigned application-time versions. Compare migration names, SQL and schema
  before future actions. Earlier migrations also used targeted runners; MCP history
  alone is not a complete inventory. No blind `db push`, reset or reapplication.
- Registry RLS enabled, anon/authenticated table and column access revoked;
  Data API read returned 401. Storage permits admin INSERT and admin/Published
  SELECT only. No UPDATE/DELETE policies were added.
- Setup did not upload files or modify CMS. Snapshot video bucket had zero files;
  actual upload/preview/save/publish/playback/unpublish remains an acceptance step.

## Data flow

1. Admin reads file metadata and requests an authenticated upload ticket from
   `POST /api/admin/video-media/uploads` with size, MIME type and duration.
2. Backend verifies the admin, creates a UUID path, requests a signed Storage
   upload capability and inserts a private Pending row.
3. The browser uploads directly to Supabase Storage using TUS, 6 MiB chunks,
   bounded retries, progress and cancellation. File bytes bypass Vercel.
   Signed tickets use `/storage/v1/upload/resumable/sign` and `x-signature`;
   hosted projects use their direct `.storage.supabase.co` hostname.
   The capability expires after two hours and stays only in memory.
4. `POST /api/admin/video-media/uploads/:name/complete` checks uploader ownership,
   stored size/MIME and MP4/WebM header before marking the row Ready. Completion
   is repeat-safe. It returns `/api/video-media/<uuid>.mp4` (or `.webm`).
5. CMS save stores the URL and clears legacy `teaserStartSeconds` /
   `teaserEndSeconds` to null in existing JSONB. Managed files must be Ready.
   Uploading alone does not save or publish a CMS record.
6. The landing resolves the relative media URL against the API origin. The media
   route checks a current Published reference and Ready row, then redirects to a
   short-lived signed Storage URL. Native video loops the whole file muted.
   Full YouTube playback remains separate.

The browser verifies readable duration; the server stores that declared duration
without using it as a playback trim range. The server does not decode the entire video or
independently verify its duration. Header checks are not transcoding or a codec
compatibility guarantee. MP4/H.264 is the recommended upload format.

## Limits and compatibility

- Source: MP4/WebM, at most 52,428,800 bytes (50 MiB), 1–1,800 seconds.
- Whole-file loop: no legacy range/default 15-second behavior on the new FE.
- Admin previews the whole clip. A short pre-cut clip is the user's responsibility.
- Numeric legacy range fields remain accepted for rollout compatibility, then clear
  to null on save; old records are ignored by the new player without DB backfill.
- No cut/transcode/compression occurs. A 50 MiB source remains 50 MiB; prefer a
  small, optimized 720p/1080p background. No YouTube downloading is involved.
- Draft/unreferenced uploads remain private. Removed or abandoned files are not
  deleted automatically; cleanup and resume across reloads are not implemented.
- Public signed reads expire after 60 seconds. Unpublishing denies new requests
  immediately, but an already-issued URL can remain valid until expiry; downloaded
  bytes cannot be revoked. Admin preview URLs expire after 15 minutes; retry refreshes
  them. Signed URLs and upload tokens are not stored in CMS or logged by this code.
- Reduced motion, offscreen sections, hidden tabs and open modals stop the public
  background; missing, unsupported or failed video retains the poster.

## Runbook for a new environment or a verified missing setup

The existing LAH Production project already completed steps 1–5 for Storage/backend.
This checklist is not authorization to repeat writes there. Verify state first;
only apply missing setup in an environment the user has authorized.

Do not apply the Storage policy migration to ordinary PostgreSQL: it requires
Supabase's `storage` and `auth` schemas. Do not use `supabase db push` blindly; this
repository has an existing SQL migration layout and production migration history.

1. Confirm the target project and inspect existing migrations/policies. Preserve
   the `lah-cms` image bucket and its 5 MiB image-only restrictions.
2. Apply `src/database/migrations/20261107101642_cms_video_uploads.sql` using the
   reviewed SQL migration workflow. It is additive, enables RLS and revokes Data
   API access for anon/authenticated; there is no public registry policy.
3. Create a separate **private** bucket `lah-cms-video` through the Supabase Storage
   Dashboard or Storage API: size limit **52,428,800**, allowed MIME types
   **video/mp4** and **video/webm**. Confirm all settings before continuing.
   Never create or edit Storage metadata using direct SQL INSERT/UPDATE.
4. Apply `src/database/migrations/20261107101708_cms_video_storage_policies.sql`.
   It requires the private bucket. Only verified `app_metadata.role=admin` may
   INSERT. SELECT permits admins or files referenced by Published video records.
   There is no UPDATE/DELETE policy, and `user_metadata` cannot grant admin access.
   Audit other policies too: PostgreSQL permissive policies combine with OR.
5. Deploy backend before Admin/FE. Existing backend `SUPABASE_URL`,
   `SUPABASE_PUBLISHABLE_KEY` and verified DB configuration are reused. No new
   secret or service-role key belongs in Vite. Production branch order remains
   backend main→release, Admin main, FE main→release when a release is requested.
6. With an authorized test record, verify a real multi-chunk upload, private draft
   preview, save/reload, publish, cross-origin landing playback/range requests and
   unpublish denial. Confirm Storage CORS and actual codecs on target browsers.
   This live acceptance step has **not** been run in this local task.

## Local evidence

### Signed upload endpoint correction — 09 November 2026

A 27,831,858-byte MP4 failed before uploading, below the 52,428,800-byte limit.
Storage logs returned HTTP 400, `AccessDenied: Invalid Compact JWS`. The backend
issued `/upload/resumable` while Admin supplied a signed capability through
`x-signature`. Signed TUS uploads require `/upload/resumable/sign`, as shown in
the [official signed upload example](https://github.com/supabase/supabase/blob/master/examples/storage/resumable-upload-signed-uppy/index.html).
The backend now issues that endpoint; the regression checks the ticket contract.
This correction is local only until explicitly released. No bucket, policy,
migration or Production deployment change is required for local verification.
The regression failed on the old endpoint, then passed after the correction.
On 09 November, `npm test` passed 45 tests (7 integration skips) and `npm run
test:db` passed all 59 tests against Docker PostgreSQL on loopback. The local
backend was restarted with email disabled; `/health` and `/ready` returned 200.
Live retries after the endpoint correction reached signed TUS 201/204 and stored
the complete MP4, but exposed a second error during completion: the backend read
`metadata.size`/`metadata.mimetype` from the object-info response. That REST API
returns authoritative `size`/`content_type` at the top level; `metadata` contains
user metadata. See the [Storage info renderer](https://github.com/supabase/storage/blob/master/src/storage/renderer/info.ts).
Completion now uses the authoritative fields. The fixture matches the API,
including null user metadata, and rejects wrong size/MIME even if user metadata
claims the expected values. Before the correction, that regression failed;
afterward, `npm test` and all 59 Docker DB tests passed again.
Live local Admin acceptance was then confirmed by the user: the same MP4
uploaded, previewed, saved as Draft, and still previewed with the selected loop
after reload. A read-only DB check confirmed a Ready upload and persisted bounds
10.57–25.32 seconds. Existing CMS fingerprints matched the pre-test baseline.
Cleanup completed on 09 November: the disposable QA draft was deleted; the user
removed the four exact test Storage objects in Dashboard. After read-only checks
confirmed their absence and no remaining CMS references, the five test upload
registry rows were deleted. Postchecks found no test draft, objects or registry
rows; pre-test CMS fingerprints, Storage objects and upload rows were preserved.
No delete policy or privileged Storage key was added for cleanup.
This verifies the local backend against the existing Supabase project, not the
unchanged Production backend deployment. Publishing/public playback was not part
of this Draft-only acceptance.

### Previous implementation verification

Backend build and `npm test`: 45 passed, 7 intentional integration skips.
`npm run test:db`: 59/59 passed, no skips, with disposable PostgreSQL on loopback
55432. Coverage includes auth, upload validation/completion, draft/publish media,
Storage failures, range persistence, registry ACL and Storage policy behavior.
Auth/Storage HTTP services and their local policy fixtures are simulated; SQL CRUD
is real PostgreSQL. The tests never point at the Production database.

Admin: build + 35/35 tests. FE: build + 39/39 tests. Browser main 13/13 and edge
5/5 passed: actual MP4 upload/preview/loop, 5–10-second bounds after reload, private
draft, publish→landing→unpublish, 375px layout, multi-chunk retry, cancellation and
verification failure retaining the old video. Evidence is in the sibling FE's
ignored `output/playwright` directory.

Reference: [Supabase resumable uploads](https://supabase.com/docs/guides/storage/uploads/resumable-uploads).
