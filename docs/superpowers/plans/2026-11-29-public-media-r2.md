# Public media trên Cloudflare R2 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Đồng bộ media công khai đã Published sang bucket R2 `lah-public-media` và trả URL `https://media.leeanhhuy.com/<name>` thay cho bucket public Supabase.

**Architecture:** Giữ nguyên `publicMedia.service.ts`: luật `wantedNames`, bảng `public_media_objects`, `settle`/`reconcile`. Chỉ thay ba thao tác ghi/xoá/list sang API S3 của R2, qua một module mới `src/utils/r2.util.ts` dùng `aws4fetch`. Service chỉ bật khi đủ cấu hình R2; nếu thiếu, API trả path `/api/...` như cũ.

**Tech Stack:** Express + TypeScript strict (CommonJS, ES2020), Knex/PostgreSQL, `aws4fetch` 1.0.20, test bằng `node:test` (`tests/*.test.cjs`, chạy trên `dist/`).

**Spec:** `docs/superpowers/specs/2026-11-29-public-media-r2-design.md`

## Global Constraints

- Biến env BE: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_PUBLIC_BUCKET` (mặc định `lah-public-media`), `PUBLIC_MEDIA_BASE_URL` (`https://media.leeanhhuy.com`), `R2_ENDPOINT` (tuỳ chọn, mặc định `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`, dùng cho test). Không biến nào có tiền tố `VITE_`.
- Object R2 ghi với `Cache-Control: public, max-age=604800` và `Content-Type` đúng MIME (`image/png|image/jpeg|image/webp|video/mp4`); tối đa 15 MiB.
- Không migration, không đổi schema `public_media_objects`.
- Log lỗi chỉ ghi mã (HTTP status/code), không bao giờ ghi URL, header hay chữ ký.
- Chỉ thêm dependency `aws4fetch@1.0.20` (`--save-exact`), không nâng cấp gói khác.
- Không chạy `media:reconcile`, `db:public-media`, hay bất cứ thứ gì dùng `.env` thật. Đó là việc người dùng tự làm.
- Test không bao giờ dùng khoá thật: luôn tự đặt `R2_*` giả và `R2_ENDPOINT` trỏ mock local.

## Review Focus

1. `PUBLIC_MEDIA_BASE_URL` có dấu `/` cuối (`https://media.leeanhhuy.com/`) → phải chạy như không có dấu `/`. Nếu có path, query, hoặc không phải https (trừ `http://127.0.0.1`/`localhost` cho test) → service tắt. Test ở Task 2.
2. URL nhìn giống media nhưng thuộc host khác (`https://media.leeanhhuy.com.evil.com/<uuid>.png`, có `?x=1`, `#a`, hoặc thư mục con) → `mediaRef` trả null. Test ở Task 2.
3. Listing R2 nhiều trang với `NextContinuationToken` chứa ký tự `+ / =` → token phải được URL-encode, đủ mọi trang, không lặp vô hạn. Test ở Task 1.
4. R2 trả lỗi XML hoặc HTML (403/500) khi PUT/DELETE/LIST → ném `R2Error` có `code` = status. Sync log `{code:<status>}`, bảng không đổi. Test ở Task 1 và Task 2 (`storageFail`).
5. Thiếu một trong các biến R2 → service tắt, không request nào được gửi, kể cả tới Supabase. Test ở Task 2.

---

### Task 0: Hạ tầng Cloudflare (Claude qua MCP, không phải code)

Chạy bằng tool `mcp__plugin_cloudflare_cloudflare__execute`, account `c6d9a3647968adccb64ed204fd75ab23`, zone `e03ec39a735f545ac92849f337aa7f24`.

- [ ] **Step 1:** Tạo bucket: `PUT /accounts/{account}/r2/buckets/lah-public-media` (hoặc `POST /accounts/{account}/r2/buckets` với `{name:"lah-public-media", locationHint:"apac"}`), storage class Standard.
- [ ] **Step 2:** Gắn domain: `POST .../r2/buckets/lah-public-media/domains/custom` với `{domain:"media.leeanhhuy.com", zoneId:"e03ec39a735f545ac92849f337aa7f24", enabled:true, minTLS:"1.2"}`.
- [ ] **Step 3:** Đảm bảo r2.dev tắt: `GET .../domains/managed` phải trả `enabled:false`; nếu không, `PUT` với `{enabled:false}`.
- [ ] **Step 4:** Kiểm tra:
  - `GET .../domains/custom` có `media.leeanhhuy.com` ở trạng thái active (SSL có thể mất vài phút).
  - Danh sách DNS zone có thêm đúng 1 bản ghi proxied cho `media`; 8 bản ghi cũ vẫn DNS only.
  - `Invoke-WebRequest https://media.leeanhhuy.com/does-not-exist.png` trả 404.
- [ ] **Step 5:** Báo người dùng tạo R2 API token: Object Read & Write, chỉ bucket `lah-public-media`.

### Task 1: Module `r2.util.ts`

**Files:**
- Modify: `package.json`, `package-lock.json` (`npm install aws4fetch@1.0.20 --save-exact`)
- Create: `src/utils/r2.util.ts`
- Test: `tests/r2.test.cjs` (không cần DB)

**Interfaces:**
- Produces:
  - `type R2Config = { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string }`
  - `r2Config(): R2Config | null`: null nếu thiếu `R2_ACCOUNT_ID` (khi không có `R2_ENDPOINT`), `R2_ACCESS_KEY_ID` hoặc `R2_SECRET_ACCESS_KEY`. Endpoint bỏ `/` cuối.
  - `class R2Error extends Error { code: number }`: message cố định `"R2 request failed"`, `code` = HTTP status (0 nếu lỗi mạng hoặc timeout).
  - `putObject(config: R2Config, name: string, data: Buffer, contentType: string, cacheControl: string): Promise<void>`
  - `deleteObject(config: R2Config, name: string): Promise<void>`: 404 coi như thành công (204/200/404 đều ok).
  - `listObjects(config: R2Config): Promise<string[]>`: ListObjectsV2.

- [ ] **Step 1: Viết test lỗi** trong `tests/r2.test.cjs`. Dùng một HTTP server local làm mock; mỗi test đặt `process.env.R2_ENDPOINT=http://127.0.0.1:<port>`, `R2_ACCESS_KEY_ID='test-ak'`, `R2_SECRET_ACCESS_KEY='test-sk'`, `R2_PUBLIC_BUCKET='lah-public-media'`.
  - `r2Config returns null unless keys are set and strips the trailing slash`:
    - xoá từng biến bắt buộc → `null`;
    - `R2_ENDPOINT='http://x/'` → `endpoint === 'http://x'`;
    - không `R2_ENDPOINT` + `R2_ACCOUNT_ID='abc'` → `'https://abc.r2.cloudflarestorage.com'`;
    - không đặt bucket → `'lah-public-media'`.
  - `putObject signs a PUT with type and cache headers`:
    - request `PUT /lah-public-media/<uuid>.png`;
    - `authorization` bắt đầu `AWS4-HMAC-SHA256 Credential=test-ak/`, chứa `/auto/s3/aws4_request`;
    - `content-type: image/png`, `cache-control: public, max-age=604800`;
    - body bằng bytes gửi lên.
  - `deleteObject sends DELETE and treats 404 as success`.
  - `listObjects follows continuation tokens across pages`:
    - mock trang 1 trả `<IsTruncated>true</IsTruncated><NextContinuationToken>a+b/c=</NextContinuationToken>` kèm 2 `<Key>`;
    - trang 2 trả 1 key và `IsTruncated` false;
    - assert kết quả 3 key;
    - query request 2 chứa `list-type=2` và `continuation-token=a%2Bb%2Fc%3D`;
    - đúng 2 request.
  - `R2 errors throw R2Error with only the status`:
    - mock trả 403 kèm body XML có chứa URL;
    - `putObject` reject `{name:'R2Error', code:403, message:'R2 request failed'}`;
    - `String(err)` không chứa `127.0.0.1`.
- [ ] **Step 2:** `npm run build; node --test tests/r2.test.cjs` → FAIL (module chưa có).
- [ ] **Step 3: Cài `aws4fetch` và viết `src/utils/r2.util.ts`.**
  - `new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto" })`, gọi `client.fetch(url, { method, headers, body })`.
  - Body truyền `new Uint8Array(data)`. Timeout 30 s cho PUT, 15 s cho DELETE/LIST, dùng `AbortSignal.timeout`.
  - List: `GET ${endpoint}/${bucket}?list-type=2&max-keys=1000[&continuation-token=<encodeURIComponent>]`; lấy key bằng regex `/<Key>([^<]+)<\/Key>/g`; dừng khi `<IsTruncated>true</IsTruncated>` không có hoặc không có token.
  - Response không ok → `throw new R2Error(status)`. Lỗi fetch hoặc abort → `R2Error(0)`.
- [ ] **Step 4:** `npm run build; node --test tests/r2.test.cjs` → PASS. `npm test` → toàn bộ PASS.
- [ ] **Step 5: Commit** `feat: add R2 S3 client util (aws4fetch)` (stage `package.json`, `package-lock.json`, `src/utils/r2.util.ts`, `tests/r2.test.cjs`).

### Task 2: Chuyển `publicMedia.service` sang R2

**Files:**
- Modify: `src/services/publicMedia.service.ts` (`mediaRef`, `publicMediaUrl`, `publicMediaEnabled`, `logFailure`, `upload`, `remove`, `listPublicBucket`)
- Test: `tests/public-media.test.cjs` (mock và các assertion về request bucket)

**Interfaces:**
- Consumes: `r2Config`, `putObject`, `deleteObject`, `listObjects`, `R2Error` từ Task 1.
- Produces (giữ chữ ký cũ): `publicMediaUrl(name: string): string` → `${base}/${name}`; `mediaBaseUrl(): string | null` (export mới, null nếu `PUBLIC_MEDIA_BASE_URL` không hợp lệ). Các export khác giữ nguyên.

- [ ] **Step 1: Sửa harness test.**
  - Trong `before`, đặt `R2_ENDPOINT` = origin của `upstream`, `R2_ACCESS_KEY_ID='test-ak'`, `R2_SECRET_ACCESS_KEY='test-sk'`, `R2_PUBLIC_BUCKET='lah-public-media'`, `PUBLIC_MEDIA_BASE_URL='https://media.test'`.
  - Trong mock, request có path bắt đầu `/lah-public-media` là R2:
    - `PUT /lah-public-media/<n>` → `bucket.add(n)`;
    - `DELETE /lah-public-media/<n>` → `bucket.delete(n)`, trả 204;
    - `GET /lah-public-media?list-type=2...` → XML ListObjectsV2 từ `[...bucket].sort()`, trang 1000 key, token là offset dạng chuỗi.
  - `storageFail` áp dụng cho cả R2.
  - Bỏ nhánh Supabase `object/list` và `POST`/`DELETE` vào `/storage/v1/object/lah-public-media`.
  - Helper mới: `uploads()` = request `PUT /lah-public-media/`, `deletes()` = `DELETE /lah-public-media/`, `lists()` = `GET /lah-public-media?`.
- [ ] **Step 2: Sửa assertion các test hiện có**:
  - upload: `up.url==='/lah-public-media/'+name`, `cache-control==='public, max-age=604800'`, `authorization` bắt đầu `AWS4-HMAC-SHA256`; bỏ `x-upsert` và `Bearer service-test-key`.
  - delete: `deletes()[0].url==='/lah-public-media/'+name`.
  - test phân trang listing: assert 2 request list, request 2 có `continuation-token=1000`.
  - `publicMediaUrl(img)==='https://media.test/'+img`.
  - `publicMediaUrl` trong test GET công khai giữ nguyên cách gọi.
- [ ] **Step 3: Thêm test mới** (theo Review Focus):
  - `mediaRef recognises media base URLs and legacy Supabase public URLs`:
    - `normalizeMediaPath('https://media.test/'+img)==='/api/media/'+img`;
    - `'https://media.test/'+vid` → `/api/video-media/`;
    - URL Supabase cũ `${SUPABASE_URL}/storage/v1/object/public/lah-public-media/${img}` vẫn → `/api/media/`+img;
    - các giá trị `https://media.test.evil.com/`+img, `https://media.test/`+img+`?x=1`, `https://media.test/a/`+img, `https://media.test/`+good+`.webm` → `mediaRef===null`.
  - `PUBLIC_MEDIA_BASE_URL is normalised or disables the service`:
    - `'https://media.test/'` → `publicMediaUrl(x)==='https://media.test/'+x`;
    - `'https://media.test/sub'`, `'ftp://media.test'`, `'http://media.test'`, `''` → `mediaBaseUrl()===null` và `publicMediaEnabled()===false` (gọi `resetPublicMediaCacheForTests()` trước mỗi lần);
    - `'http://127.0.0.1:9'` → hợp lệ.
  - Mở rộng `public media is disabled without the service key or the table, and makes no requests`: lặp lại khối "delete env → assert disabled, `requests.length===0`" cho từng biến `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `PUBLIC_MEDIA_BASE_URL`.
- [ ] **Step 4:** `npm run build; node --test tests/public-media.test.cjs` → các test không cần DB FAIL đúng chỗ (URL, mediaRef). Rồi chạy `npm run db:test:up; npm run db:test:setup; npm run test:db` (cần Docker Desktop) → các test DB FAIL.
- [ ] **Step 5: Sửa service.**
  - `mediaBaseUrl()`: parse `PUBLIC_MEDIA_BASE_URL`; hợp lệ khi protocol `https:` (hoặc `http:` với hostname `127.0.0.1`/`localhost`), không username/password, pathname `/` hoặc rỗng, không query/hash; trả `origin`.
  - `publicMediaUrl(name)` = `${mediaBaseUrl()}/${name}`.
  - `mediaRef`: thêm nhánh `url.origin === mediaBaseUrl()` với pathname `/<name>` (một segment) → `imageRef(name) || (name.endsWith(".mp4") ? videoRef(name) : null)`. Giữ nhánh Supabase cũ.
  - `publicMediaEnabled()`: thêm điều kiện `r2Config() && mediaBaseUrl()`, giữ điều kiện `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (vẫn cần để tải file private).
  - `upload()`: thay `axios.post` vào bucket Supabase bằng `putObject(r2Config()!, ref.name, data, mime, "public, max-age=604800")`.
  - `remove()` → `deleteObject`. `listPublicBucket()` → `listObjects`.
  - `logFailure`: `R2Error` → `{code: error.code}`.
  - Cập nhật comment đầu file: "public CDN bucket" → R2.
- [ ] **Step 6:** `npm run build; npm test` → PASS. `npm run test:db` → PASS (ghi số test pass/skip).
- [ ] **Step 7: Commit** `feat: sync public media to Cloudflare R2 instead of Supabase public bucket`.

### Task 3: Script, env mẫu và tài liệu BE

**Files:**
- Modify: `scripts/public-media-reconcile.cjs` (comment dòng 1–2 và thông báo khi `enabled:false`)
- Modify: `.env.example` (thêm 6 biến, giá trị rỗng, kèm comment "BE only; token R2 chỉ bucket lah-public-media")
- Modify: `README.md` (mục env và mục media), `docs/history/PERFORMANCE_2026-11-25.md` (thêm ghi chú: từ 29/11 public media ở R2), `CHANGELOG.md` (mục 29/11)
- Modify: `docs/PROJECT_HANDOFF.md` ở **cả 3 repo** (giữ đồng nhất): dòng về `lah-public-media` → "code R2 đã merge, chờ cutover theo spec §6", liệt kê bước người dùng. Sau cutover sẽ sửa lại thành trạng thái thật.

- [ ] **Step 1:**
  - Thông báo disabled mới: `Public media reconcile is disabled: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, R2_ACCOUNT_ID (or R2_ENDPOINT), R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY or PUBLIC_MEDIA_BASE_URL is missing/invalid, table public_media_objects is missing, or the database is unreachable.`
  - Comment: dùng `.env`, ghi vào R2.
- [ ] **Step 2:** Sửa docs như trên. Handoff ghi ngày 29/11, SHA, test đã chạy (local/fixture), giới hạn: "chưa nghiệm thu Production".
- [ ] **Step 3:** Kiểm tra:
  - `git diff` không chứa secret, giá trị env thật hay signed URL;
  - `npm run build` PASS;
  - `node -e "require('./scripts/public-media-reconcile.cjs')"` **không chạy** (vì dùng `.env` thật), chỉ kiểm cú pháp bằng `node --check scripts/public-media-reconcile.cjs`.
- [ ] **Step 4: Commit** từng repo (BE: `docs: R2 public media env, reconcile message, handoff`; FE/Admin: `docs: sync handoff for R2 public media`) trên nhánh `claude/public-media-r2` của mỗi repo, tạo từ `origin/main`.

### Task 4 (FE, PR riêng, sau cutover): preconnect tới media origin

**Files:**
- Modify: `Landing-page-LAH-fe/vite.config.js` (và plugin `resourceHints` nếu ở file khác)
- Test: `Landing-page-LAH-fe/scripts/resource-build.test.js`

- [ ] **Step 1: Test:**
  - `VITE_MEDIA_ORIGIN adds a media preconnect and wins over VITE_SUPABASE_URL`: build với cả hai env → đúng 1 link `preconnect` tới `https://media.example.test`, không link nào chứa `supabase`.
  - Test cũ (chỉ `VITE_SUPABASE_URL`) giữ nguyên.
- [ ] **Step 2:** `npm run build; node --test scripts/resource-build.test.js` → FAIL.
- [ ] **Step 3:** `resourceHints(apiUrl, mediaOrigin)` nhận `env.VITE_MEDIA_ORIGIN || env.VITE_SUPABASE_URL`.
- [ ] **Step 4:** Chạy lại → PASS; chạy cả bộ test FE (lệnh trong CLAUDE.md).
- [ ] **Step 5: Commit** `perf: preconnect to the R2 media origin`. Người dùng đặt `VITE_MEDIA_ORIGIN=https://media.leeanhhuy.com` trên Vercel FE.

---

## Cutover (người dùng chạy; Claude hướng dẫn và kiểm tra) — theo spec §6

1. Task 0 xong. Người dùng tạo token và đặt 5 biến vào `.env` local.
2. Trên nhánh này: `npm run media:reconcile` → `added` ≈ 3, `failed: 0`.
3. Đặt biến cho BE **Production** (không Preview) trên Vercel → merge PR → `release` → deploy.
4. Chạy lại `npm run media:reconcile`. Không đăng/sửa bài từ bước 2 tới hết bước 4.
5. Claude kiểm tra:
   - API trả URL `media.leeanhhuy.com`;
   - lần đọc thứ hai có `cf-cache-status: HIT`;
   - MP4 với `Range` trả 206;
   - teaser phát được;
   - Supabase egress đứng yên.
6. Xoá khoá R2 khỏi `.env` local. Sau ≥ 30 ngày, xoá file trong bucket Supabase `lah-public-media`.
