# Media Load Performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Teaser upload qua Admin luôn là MP4 H.264 nhẹ, faststart, không audio. Teaser và ảnh đã Published được phục vụ từ bucket public `lah-public-media` qua CDN.

**Architecture:**
- Admin nén clip trong trình duyệt bằng Mediabunny (WebCodecs) rồi mới upload TUS.
- BE chặn file không đạt ở bước ticket và complete. BE đồng bộ các object đang được tham chiếu công khai sang bucket public (bằng service role), sau mỗi lần ghi và một lần đối soát hằng ngày.
- API công khai thay `/api/media|video-media/<name>` bằng URL public khi object đã sync. DB luôn chỉ lưu đường dẫn `/api/...`.

**Tech Stack:** React 19 + Vite (Admin, FE); Express + TypeScript + Knex + PostgreSQL (BE); Supabase Storage REST; `mediabunny@1.65.2`; `node:test`.

**Spec:** `Landing-page-LAH-be/docs/superpowers/specs/2026-11-25-media-load-performance-design.md`

## Global Constraints
- Branch `claude/media-performance` trong mỗi repo. Repo BE: đổi tên nhánh spec hiện tại (`git branch -m claude/media-performance-spec claude/media-performance`). Admin/FE: tạo nhánh từ `main` mới nhất. Không merge, không deploy, không push nếu chưa được yêu cầu.
- Thời lượng teaser **10–20 giây**. Đầu vào chấp nhận dung sai: `10 ≤ d ≤ 20.5`.
- Dung lượng: file gốc đưa vào Admin ≤ **500 MiB**. File sau nén, ticket BE và bucket public ≤ **15 MiB** (`15 * 1024 * 1024`).
- Đầu ra nén: MP4, H.264 (`avc`), faststart, **không audio**. Cấu hình 1: cao tối đa 1080 (không phóng to), ≤ 30 fps, 3 Mbps. Cấu hình fallback: 720 / 2 Mbps.
- Bucket public `lah-public-media`. Object được upload với `cache-control: max-age=604800`. MIME cho phép: `image/png, image/jpeg, image/webp, video/mp4`.
- URL public: `${SUPABASE_URL}/storage/v1/object/public/lah-public-media/<name>`.
- Chỉ BE ghi bucket public, bằng `SUPABASE_SERVICE_ROLE_KEY`. Key này không bao giờ vào Vite. Không log URL ký hoặc token.
- Lưu CMS/product không bao giờ thất bại vì sync lỗi. Thiếu bucket, bảng hoặc key thì service tắt êm, route cũ tiếp tục phục vụ.
- Route admin CMS `/api/admin/...` không thay URL.
- Thông báo cho người dùng Admin bằng tiếng Việt, luôn nói rõ cần làm gì.
- Không nâng version package hiện có. Dependency mới pin version chính xác. Không tạo bucket, không apply migration lên cloud; người dùng tự làm.
- Thứ tự release: Admin trước, sau đó bucket/migration, rồi BE, rồi FE.

## Review Focus
1. Một ảnh được hai item dùng; unpublish một item thì ảnh **phải còn** public. Có test ở Task 5.
2. Admin gửi lại URL CDN khi PUT/PATCH product hoặc CMS thì phải được lưu thành `/api/media/<name>`. Có test ở Task 6.
3. Storage trả 503 trong lúc sync thì response lưu vẫn 200/201 và DB đã cập nhật. Có test ở Task 6.
4. File HEVC/.mov mà máy không giải mã được, hoặc trình duyệt không encode được H.264, phải ra thông báo tiếng Việt cụ thể chứ không phải lỗi chung chung. Có test ở Task 2.
5. Bảng `public_media_objects` chưa tồn tại (BE release trước migration) thì API công khai vẫn trả 200 với URL `/api/...`. Có test ở Task 7.

---

### Task 1: Admin — kiểm tra đầu vào và parser faststart

**Files:**
- Modify: `Landing-page-LAH-admin/src/utils/videoLoop.js`
- Test: `Landing-page-LAH-admin/tests/videoLoop.test.js`

**Interfaces:**
- Produces (exports của `videoLoop.js`):
  - `MAX_SOURCE_BYTES = 500 * 1024 * 1024`
  - `MAX_TEASER_BYTES = 15 * 1024 * 1024`
  - `MIN_TEASER_SECONDS = 10`, `MAX_TEASER_SECONDS = 20.5`
  - `validateVideoFile(file)`: throw `Error` (tiếng Việt)
  - `validateTeaserDuration(seconds)`: throw `Error`
  - `isFastStartMp4(bytes: Uint8Array): boolean`
- Bỏ `MAX_VIDEO_BYTES` và cập nhật mọi chỗ import nó.

- [ ] **Step 1: Viết test đỏ** trong `tests/videoLoop.test.js`:
  - `validateVideoFile` nhận `{type:'video/quicktime',name:'a.mov',size:1}`, `video/mp4`, `video/webm`. Từ chối file trống, file `> MAX_SOURCE_BYTES` và `image/png`.
  - `validateTeaserDuration`: nhận `10`, `15`, `20.5`. Throw với `9.9`, `20.6`, `NaN`; message chứa `"10–20 giây"`.
  - `isFastStartMp4`: các box được dựng bằng helper `box(type, size)` (big-endian size + 4 ký tự type).
    - `ftyp,moov,mdat` → `true`
    - `ftyp,free,mdat,moov` → `false`
    - `ftyp` rồi hết buffer → `false`
    - Box có size `< 8` và khác 1 → `false`
    - Box có size `1` (64-bit largesize) đặt trước moov → vẫn duyệt đúng
- [ ] **Step 2:** `node --test tests/videoLoop.test.js` → FAIL.
- [ ] **Step 3: Implement.**
  - `validateVideoFile`: chấp nhận `type` bắt đầu bằng `video/`, hoặc đuôi file `.mp4|.mov|.webm|.m4v`. Message:
    - sai loại: `"Chọn file video (MP4, MOV hoặc WebM)."`
    - quá lớn: `"Video gốc tối đa 500 MB."`
  - `validateTeaserDuration`: message `"Video teaser cần dài 10–20 giây. Hãy cắt lại rồi thử lại."`
  - `isFastStartMp4`: duyệt box cấp cao nhất bằng `DataView`. Trả `true` khi gặp `moov` trước `mdat`. Trả `false` khi gặp `mdat` trước, khi box không hợp lệ, hoặc khi hết dữ liệu.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(admin): teaser duration/size limits and faststart parser`

### Task 2: Admin — nén teaser bằng Mediabunny và nối vào upload

**Files:**
- Create: `Landing-page-LAH-admin/src/services/videoOptimizer.js`
- Modify: `Landing-page-LAH-admin/src/services/videoMediaApi.js`, `Landing-page-LAH-admin/src/components/VideoBackgroundField.jsx` (chỉ copy phase/error nếu cần), `package.json` + `package-lock.json` (`npm install --save-exact mediabunny@1.65.2`)
- Test: `Landing-page-LAH-admin/tests/videoOptimizer.test.js`

**Interfaces:**
- Consumes: Task 1 exports.
- Produces:
  - `TEASER_PROFILES = [{ height: 1080, bitrate: 3_000_000 }, { height: 720, bitrate: 2_000_000 }]`
  - `class TeaserOptimizeError extends Error { code: 'UNSUPPORTED_BROWSER' | 'UNREADABLE' | 'FAILED' }`, với message tiếng Việt cố định:
    - `UNSUPPORTED_BROWSER`: `"Trình duyệt này không tối ưu được video. Hãy mở Admin bằng Chrome hoặc Edge bản mới."`
    - `UNREADABLE`: `"Trình duyệt không đọc được video này. Hãy xuất lại sang MP4 (H.264) rồi thử lại."`
    - `FAILED`: `"Không tối ưu được video này. Hãy xuất lại sang MP4 (H.264) rồi thử lại."`
  - `optimizeTeaser(file: File, { signal, onProgress }, deps = defaultDeps): Promise<File>`. Trả về `File` tên `teaser.mp4`, type `video/mp4`.
  - `deps = { canEncode: () => Promise<boolean>, convert: (file, profile, { signal, onProgress }) => Promise<Blob> }`. `defaultDeps` dùng `await import('mediabunny')`.

- [ ] **Step 1: Viết test đỏ** (dùng fake `deps`, không cần trình duyệt):
  - `canEncode` → `false` thì reject với code `UNSUPPORTED_BROWSER`, không gọi `convert`.
  - `convert` lần 1 throw, lần 2 trả blob faststart hợp lệ thì resolve. Kiểm tra gọi lần lượt với `TEASER_PROFILES[0]` rồi `[1]`.
  - Cả hai lần throw → code `FAILED`.
  - `convert` throw lỗi có `name === 'UnreadableInput'` (helper giả lập lỗi decode) → code `UNREADABLE`, không thử lại.
  - Blob ra không faststart, hoặc `> MAX_TEASER_BYTES` → thử profile kế tiếp, rồi `FAILED`.
  - `signal` bị abort → reject `AbortError`, không bọc thành `TeaserOptimizeError`.
- [ ] **Step 2:** `node --test tests/videoOptimizer.test.js` → FAIL.
- [ ] **Step 3: Implement `optimizeTeaser`.**
  - Kiểm tra blob ra bằng `isFastStartMp4(new Uint8Array(await blob.slice(0, 262144).arrayBuffer()))` và `blob.size ≤ MAX_TEASER_BYTES`.
  - `defaultDeps.convert`: dùng Mediabunny `Input` (BlobSource, ALL_FORMATS) → `Output` (`Mp4OutputFormat` faststart in-memory, BufferTarget) → `Conversion.init` với `video: { codec: 'avc', height: min(profile.height, track height), fit/không phóng to, frameRate: 30, bitrate: profile.bitrate }`, `audio: { discard: true }`; `onProgress` 0–1 → 0–100; abort thì gọi `conversion.cancel()`.
  - Đọc type definitions của 1.65.2 trong `node_modules/mediabunny` để lấy đúng tên option. Phát hiện input không đọc được (lỗi khi `Input` hoặc không có video track decodable) thì throw lỗi `name='UnreadableInput'`.
  - `defaultDeps.canEncode`: dùng `canEncodeVideo('avc', …)` của Mediabunny, hoặc `VideoEncoder.isConfigSupported` khi không có `VideoEncoder` thì trả `false`.
- [ ] **Step 4: Nối vào `uploadVideo`.** Thứ tự:
  1. `validateVideoFile(file)`
  2. `readVideoDuration(file)` (bỏ giới hạn 1–1800 cũ ở đây) → `validateTeaserDuration`
  3. `onPhase("Đang tối ưu video…")` + `optimizeTeaser` (progress dùng chung `onProgress`)
  4. `readVideoDuration(optimized)` → `validateTeaserDuration`
  5. ticket `{ size: optimized.size, contentType: 'video/mp4', duration }`
  6. TUS upload với `optimized`, giữ `cacheControl: "0"`
  7. complete
  
  Map lỗi 400/422 từ BE sang `"Video chưa đạt chuẩn tối ưu. Hãy thử lại; nếu vẫn lỗi, xuất lại sang MP4 (H.264)."`
- [ ] **Step 5:** `npm test` và `npm run build` → PASS. Kiểm tra `mediabunny` nằm ở chunk lazy riêng (xem `dist/assets`), không nằm trong entry.
- [ ] **Step 6: Kiểm chứng tay** trên Chrome local, chỉ với BE local và fixture, **không upload cloud**:
  - Chạy `optimizeTeaser` trên một clip mẫu local 10–20 giây có audio, qua console/dev harness.
  - Ghi lại kích thước trước/sau, `isFastStartMp4 === true`, và việc file ra không có audio track (kiểm bằng Mediabunny `Input.getAudioTracks()` → `[]`).
- [ ] **Step 7: Commit** `feat(admin): optimize teaser in browser before upload`

### Task 3: BE — chốt chặn ticket và faststart

**Files:**
- Create: `Landing-page-LAH-be/src/utils/mp4.util.ts`
- Modify: `Landing-page-LAH-be/src/routes/videoMedia.route.ts`
- Test: `Landing-page-LAH-be/tests/video-media.test.cjs`

**Interfaces:**
- Produces:
  - `isFastStartMp4(data: Buffer): boolean` (cùng hành vi với Task 1)
  - `MAX_VIDEO_BYTES = 15 * 1024 * 1024`
  - `MIN_TEASER_SECONDS = 10`, `MAX_TEASER_SECONDS = 20.5`
  - `FASTSTART_PROBE_BYTES = 262144`

- [ ] **Step 1: Sửa và thêm test đỏ.**
  - Các bộ body bị 400 gồm `size: 15728641`, `contentType:'video/webm'`, `duration: 9.9`, `duration: 20.6`. Body `{size:128,contentType:'video/mp4',duration:15}` → 201.
  - Fixture upstream trả `bytes=0-262143` (thay cho `0-63`).
  - Object MP4 với `ftyp,free,mdat,moov` → complete trả 422 `{message:"Video is not web-optimized"}` và không thành Ready.
  - `ftyp,moov,mdat` → Ready.
  - Unit test `isFastStartMp4` với các case như Task 1.
  - Upload WebM cũ đã Ready vẫn trả redirect ở `/api/video-media/`.
- [ ] **Step 2:** `npm run build && node --test tests/video-media.test.cjs` → FAIL.
- [ ] **Step 3: Implement.**
  - Ticket: chỉ `video/mp4`, size `≤ MAX_VIDEO_BYTES`, duration trong `[10, 20.5]`. Message 400: `"Choose an MP4 teaser up to 15 MB, between 10 and 20 seconds."`
  - Complete: Range `bytes=0-${FASTSTART_PROBE_BYTES-1}` (`maxContentLength` tương ứng), kiểm signature và `isFastStartMp4`.
  - Giữ nhánh legacy: route đọc công khai và admin vẫn chấp nhận `.webm` đã Ready (`videoNamePattern` giữ nguyên).
- [ ] **Step 4:** `npm test` → PASS. Kèm `npm run db:test:up && npm run db:test:setup && npm run test:db` → PASS.
- [ ] **Step 5: Commit** `feat(be): enforce optimized MP4 teaser uploads`

### Task 4: BE — migration `public_media_objects` + runner

**Files:**
- Create: `Landing-page-LAH-be/src/database/migrations/20261126090000_public_media_objects.sql`, `Landing-page-LAH-be/scripts/public-media-migrate.cjs`
- Modify: `Landing-page-LAH-be/package.json` (script `"db:public-media": "node scripts/public-media-migrate.cjs"`)
- Test: `Landing-page-LAH-be/tests/public-media.test.cjs` (thêm vào danh sách trong `scripts/test-db.cjs`)

**Interfaces:**
- Produces: bảng `public.public_media_objects(name text primary key check (name ~ '^[a-f0-9-]{36}\.(png|jpg|webp|mp4)$'), source_bucket text not null check (source_bucket in ('lah-cms','lah-cms-video')), size_bytes bigint not null check (size_bytes > 0), synced_at timestamptz not null default now())`. Bật RLS, không có policy. `REVOKE ALL` khỏi `anon, authenticated`.

- [ ] **Step 1: Viết test DB đỏ**, theo mẫu schema riêng như `video-media.test.cjs`:
  - Migration chạy được hai lần (idempotent).
  - `anon` không có `SELECT` (`has_table_privilege`).
  - Insert sai name hoặc bucket bị check constraint chặn.
- [ ] **Step 2:** `npm run test:db` → FAIL.
- [ ] **Step 3: Viết SQL** (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE … ENABLE ROW LEVEL SECURITY`, `REVOKE`).
  - SQL **không** kiểm tra bucket, để chạy được trên DB test local.
  - Runner viết theo mẫu `store-product-images-migrate.cjs`:
    - mặc định chỉ audit (`BEGIN READ ONLY`); `--apply` mới ghi
    - assert host/path DB
    - assert `storage.buckets` có `lah-public-media` với `public=true`
    - snapshot trước/sau
    - ghi report vào `reports/`
    - lỗi thì trả message không chứa credential
- [ ] **Step 4:** `npm run test:db` → PASS. `node --check scripts/public-media-migrate.cjs` → OK. **Không** chạy runner với cloud.
- [ ] **Step 5: Commit** `feat(be): public_media_objects migration and audited runner`

### Task 5: BE — service đồng bộ bucket public

**Files:**
- Create: `Landing-page-LAH-be/src/services/publicMedia.service.ts`
- Test: `Landing-page-LAH-be/tests/public-media.test.cjs`

**Interfaces:**
- Consumes: bảng từ Task 4; `storeStorageConfig()` trong `src/utils/storeFiles.util.ts` (service role headers).
- Produces:
  - `PUBLIC_MEDIA_BUCKET = 'lah-public-media'`
  - `mediaRef(path: unknown): { name: string; source: 'lah-cms' | 'lah-cms-video'; path: string } | null`. Nhận `/api/media/<uuid>.(png|jpg|webp)`, `/api/video-media/<uuid>.mp4`, URL public của chính bucket (có thể là URL tuyệt đối), hoặc URL tuyệt đối của `api` kết thúc bằng các đường dẫn trên.
  - `normalizeMediaPath(value: unknown): unknown`. Trả `ref.path` khi nhận ra, còn lại giữ nguyên.
  - `publicMediaUrl(name: string): string`
  - `wantedNames(names: string[], conn = db): Promise<Set<string>>`. Áp quy tắc §5.3 của spec bằng SQL (Published `imageUrl`; video Published `teaserUrl` + upload Ready; `product.image_url`).
  - `syncPublicMedia(paths: unknown[]): Promise<void>`. Không bao giờ throw; lỗi chỉ `console.error` với code, không kèm URL.
  - `reconcilePublicMedia(): Promise<{ added: number; removed: number; skipped: number; enabled: boolean }>`
  - `publicMediaEnabled(): Promise<boolean>`. Đúng khi có `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` và `to_regclass('public_media_objects')` khác null. Kết quả cache 60 giây.

- [ ] **Step 1: Viết test đỏ** (DB schema riêng + upstream fixture HTTP giả lập Storage: GET object private, POST upload public, DELETE public, ghi lại các request):
  - Ảnh của news Published → sync → fixture nhận upload `lah-public-media/<name>` với header `cache-control: max-age=604800`, `x-upsert: true` và đúng content-type; có dòng trong bảng.
  - Chuyển sang Draft → sync → DELETE object và xoá dòng.
  - **Review Focus 1:** cùng ảnh dùng cho news A (Published) và product P; unpublish A → sync → **không** DELETE.
  - Teaser Published nhưng upload chưa Ready → không sync. Teaser 16 MiB hoặc `.webm` → `skipped`, không upload, không log lỗi.
  - Draft chưa từng Published → không bao giờ upload.
  - Storage 503 → `syncPublicMedia` resolve, bảng không đổi.
  - `reconcilePublicMedia` thêm các object còn thiếu và xoá các dòng thừa; trả về số đếm đúng.
  - `mediaRef`/`normalizeMediaPath`: URL public tuyệt đối → `/api/media/<name>`; `'https://evil.example/x.png'` → giữ nguyên; `'/api/media/../x'` → `null`.
  - Thiếu service key → `enabled:false`, không gọi request nào.
- [ ] **Step 2:** `npm run build && LAH_DB_TEST=1 node --test tests/public-media.test.cjs` → FAIL.
- [ ] **Step 3: Implement.**
  - Đọc object private bằng `GET {base}/object/authenticated/<source>/<name>`, `responseType:'arraybuffer'`, `maxContentLength: 15 MiB`. Vượt giới hạn hoặc MIME không cho phép thì `skipped`.
  - Upload bằng `POST {base}/object/lah-public-media/<name>`.
  - Xoá bằng `DELETE {base}/object/lah-public-media` với body `{ prefixes: [name] }`.
  - Ghi bảng bằng upsert `onConflict('name').merge()`.
  - Mỗi name xử lý độc lập; lỗi của một name không chặn các name khác.
- [ ] **Step 4:** test → PASS. Chạy cả `npm test` + `npm run test:db`.
- [ ] **Step 5: Commit** `feat(be): sync published media to public CDN bucket`

### Task 6: BE — gọi sync sau khi ghi, chuẩn hoá URL, cron và script đối soát

**Files:**
- Modify: `Landing-page-LAH-be/src/routes/content.route.ts`, `src/routes/product.route.ts`, `src/controllers/product.controller.ts`, `src/routes/internal.route.ts`, `package.json` (script `"media:reconcile": "node scripts/public-media-reconcile.cjs"`)
- Create: `Landing-page-LAH-be/scripts/public-media-reconcile.cjs` (gọi `require('../dist/services/publicMedia.service').reconcilePublicMedia()`, in JSON kết quả, không in env)
- Test: `tests/public-media.test.cjs`, `tests/cms.test.cjs`, `tests/order-fulfillment.test.cjs` (phần sweep)

**Interfaces:**
- Consumes: `normalizeMediaPath`, `syncPublicMedia`, `reconcilePublicMedia` (Task 5).
- Produces: middleware `normalizeProductImage(req,res,next)`, đặt trong `product.route.ts`, chạy trước `validate(...)` cho POST/PUT/PATCH.

- [ ] **Step 1: Viết test đỏ.**
  - **Review Focus 2:** PUT `/api/products/:id` với `image_url` là URL public tuyệt đối → DB lưu `/api/media/<name>`. Tương tự PATCH `/api/admin/news/:id` với `imageUrl` dạng URL public.
  - **Review Focus 3:** fixture Storage trả 503 → POST/PUT CMS và product vẫn 201/200, DB có dữ liệu mới.
  - Sau PATCH Published → fixture nhận upload. Sau DELETE news → fixture nhận DELETE.
  - Product: đổi ảnh A → B thì sync cả A (bị xoá nếu không còn ai dùng) và B.
  - `/api/internal/fulfillment-sweep` (đúng secret) trả thêm `publicMedia: { added, removed, skipped, enabled }`. Reconcile lỗi không làm hỏng phần sweep.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3: Implement.**
  - Content router: `normalizeMediaPath` cho `body.imageUrl` và `body.teaserUrl` trước khi merge/validate. Sau khi transaction trả `saved`, `await syncPublicMedia([old?.data.imageUrl, old?.data.teaserUrl, saved.data.imageUrl, saved.data.teaserUrl])`. DELETE thì đọc row trước rồi sync sau khi xoá.
  - Product controller: lấy `image_url` cũ (`getProductById`) trước khi update/delete, sau thành công thì `await syncPublicMedia([old, new])`.
  - Internal route: chạy `reconcilePublicMedia()` sau `sweepFulfillment()`, trong `try` riêng.
- [ ] **Step 4:** `npm test` + `npm run test:db` → PASS.
- [ ] **Step 5: Commit** `feat(be): normalize media URLs on write and sync after saves`

### Task 7: BE — trả URL public trong API công khai

**Files:**
- Modify: `src/services/publicMedia.service.ts` (thêm hàm), `src/routes/content.route.ts` (GET công khai), `src/controllers/product.controller.ts` (GET), `src/routes/checkout.route.ts` hoặc `src/services/checkoutPricing.service.ts` (quote)
- Test: `tests/public-media.test.cjs`, các test cross-repo đang import `*ApiCore.js` của FE/Admin (chạy lại)

**Interfaces:**
- Produces: `withPublicMediaUrls<T extends Record<string, any>>(items: T[], fields: string[]): Promise<T[]>`. Một query `whereIn` tới `public_media_objects`, thay field khi name đã sync. Lỗi DB, hoặc service tắt → trả `items` nguyên vẹn.

- [ ] **Step 1: Viết test đỏ.**
  - Sau khi sync, `GET /api/news` trả `imageUrl === publicMediaUrl(name)`. `GET /api/videos` trả `teaserUrl` public. `GET /api/products` và `/:id` trả `image_url` public. Quote trả `imageUrl` public.
  - `GET /api/admin/news` vẫn trả `/api/media/<name>`.
  - Name chưa sync → giữ `/api/...`.
  - **Review Focus 5:** drop bảng `public_media_objects` trong schema test → `GET /api/news` vẫn 200 với URL `/api/...`.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3: Implement** và áp vào các route trên (content list + `/:id` khi không phải admin; product list + by-id; quote items field `imageUrl`).
- [ ] **Step 4:** `npm test` + `npm run test:db` → PASS. Hai test cross-repo (`../Landing-page-LAH-fe`, `../Landing-page-LAH-admin`) PASS. Nếu FE `contentApiCore` cần sửa để giữ nguyên URL `https://` tuyệt đối, thêm test ở Task 8.
- [ ] **Step 5: Commit** `feat(be): serve synced media via public CDN URLs`

### Task 8: FE — preconnect tới Storage và giữ URL tuyệt đối

**Files:**
- Modify: `Landing-page-LAH-fe/scripts/resource-hints.js`, `vite.config.js`, `.env.example` (`VITE_SUPABASE_URL=`)
- Test: `Landing-page-LAH-fe/scripts/resource-build.test.js`, `src/services/contentApiCore.test.js`

**Interfaces:**
- Produces: `resourceHints(apiUrl: string, mediaUrl?: string)`. Khi `mediaUrl` hợp lệ (https, hoặc http với localhost), chèn `preconnect` tới origin của nó **không có** `crossOrigin`, vì `<video>`/`<img>` gửi request no-cors.

- [ ] **Step 1: Viết test đỏ.**
  - Build với `VITE_SUPABASE_URL=https://example.supabase.co` → HTML có preconnect tới `https://example.supabase.co`, không kèm crossorigin. Không có biến thì không chèn.
  - `contentApiCore` giữ nguyên `teaserUrl`/`imageUrl` dạng `https://…/lah-public-media/x.mp4`. Hàm `isDirectVideoUrl` nhận URL đó.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3: Implement.** Giữ nguyên preload font/hero và preconnect API hiện có.
- [ ] **Step 4:** `npm run build`, `node --test $lahTestFiles` (theo CLAUDE.md), `node --test scripts/resource-build.test.js` → PASS.
- [ ] **Step 5: Commit** `feat(fe): preconnect to media CDN origin`

### Task 9: Tài liệu và rollout

**Files:**
- Modify:
  - `docs/PROJECT_HANDOFF.md` (giống hệt nhau ở cả 3 repo)
  - `Landing-page-LAH-be/docs/VIDEO_BACKGROUND_UPLOAD.md`
  - CLAUDE.md và AGENTS.md ở root: bỏ quy định "media chỉ private", ghi rõ: media Published hoặc dùng cho product được sync sang `lah-public-media`; Draft không bao giờ
- Create: `Landing-page-LAH-be/docs/PERFORMANCE_2026-11-25.md`

- [ ] **Step 1:** Viết hướng dẫn rollout cho người dùng, theo thứ tự trong Global Constraints:
  - Tạo bucket (public, 15 MiB, MIME list).
  - `npm run db:public-media` (audit) → `-- --apply`.
  - Release BE.
  - Set `VITE_SUPABASE_URL` cho FE trên Vercel.
  - `npm run media:reconcile` một lần.
  - Upload lại teaser qua Admin.
  - Đo bằng GET và xem `cf-cache-status`.
- [ ] **Step 2:** Ghi ngày, SHA từng repo, các test đã chạy thật, và giới hạn:
  - Gói Free: cache sống tới 7 ngày sau Unpublish.
  - Quota egress.
  - Kết quả local chưa phải nghiệm thu Production.
- [ ] **Step 3:** Kiểm tra diff tài liệu không chứa secret hoặc URL ký. Commit `docs: media performance rollout and handoff` trong mỗi repo.
