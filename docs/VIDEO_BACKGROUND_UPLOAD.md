# Admin video upload and loop selection — 07 November 2026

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
   The capability expires after two hours and stays only in memory.
4. `POST /api/admin/video-media/uploads/:name/complete` checks uploader ownership,
   stored size/MIME and MP4/WebM header before marking the row Ready. Completion
   is repeat-safe. It returns `/api/video-media/<uuid>.mp4` (or `.webm`).
5. The CMS save stores that URL with numeric `teaserStartSeconds` and
   `teaserEndSeconds` in the existing JSONB document. Managed files must be Ready.
   Uploading alone does not save or publish a CMS record.
6. The landing resolves the relative media URL against the API origin. The media
   route checks a current Published reference and Ready row, then redirects to a
   short-lived signed Storage URL. Native video loops the selected segment muted.
   Full YouTube playback remains separate.

The browser verifies readable duration; the server stores that declared duration
and validates ranges against it. The server does not decode the entire video or
independently verify its duration. Header checks are not transcoding or a codec
compatibility guarantee. MP4/H.264 is the recommended upload format.

## Limits and compatibility

- Source: MP4/WebM, at most 52,428,800 bytes (50 MiB), 1–1,800 seconds.
- Loop: start >= 0, end > start, duration 1–60 seconds, within source duration.
- Both bounds may be omitted for older records: playback defaults to the first
  15 seconds or the entire file if shorter. Newly uploaded/replaced video resets
  to this default. Changing only the YouTube link does not replace the background.
- Admin accepts seconds or `minutes:seconds` and offers current-frame selection.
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
