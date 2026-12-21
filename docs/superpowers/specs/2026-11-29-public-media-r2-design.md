# Public media trên Cloudflare R2 — thiết kế (29/11/2026)

Trạng thái: người dùng đã duyệt ngày 29/11/2026. Nhánh: `claude/public-media-r2` (BE).

## 1. Mục đích và lý do

Supabase Free (5 GB Cached Egress/tháng) đã vượt 130% trong tháng 11/2026. Grace period hết ngày **19/12/2026**; nếu vượt tiếp, Supabase có thể trả **402 cho mọi request**, kể cả DB. Nguồn tiêu thụ là media công khai: teaser MP4 và ảnh Published, khách tải trực tiếp từ bucket public `lah-public-media` của Supabase.

Mục tiêu: chuyển phần **media công khai đã Published** sang **Cloudflare R2**, phục vụ qua `media.leeanhhuy.com`. Lý do chọn R2: không tính phí egress; free tier 10 GB storage và 10 triệu Class B mỗi tháng; lượt đọc trúng cache trên custom domain không tính Class B. Sau khi chuyển, Supabase Cached Egress gần như đứng yên và dự án ở lại gói Free.

Đã hoàn thành trước tài liệu này (27/11): DNS `leeanhhuy.com` đã chuyển sang Cloudflare. Zone `e03ec39a735f545ac92849f337aa7f24` đang Active, mọi bản ghi Vercel/Resend để DNS only. R2 đã bật trên tài khoản Cloudflare.

## 2. Mục tiêu / Ngoài phạm vi / Phản mục tiêu

**Mục tiêu**
- Ảnh CMS Published, ảnh sản phẩm và teaser MP4 (Ready + Published) được phục vụ từ `https://media.leeanhhuy.com/<uuid>.<ext>`.
- Giữ nguyên quy tắc "có trong bucket công khai **khi và chỉ khi** đang được tham chiếu bởi nội dung Published / sản phẩm".
- Chuyển đổi không làm hỏng ảnh/video đang chạy, có đường lui.

**Ngoài phạm vi**
- File private: video gốc `lah-cms-video`, ảnh gốc `lah-cms`, PDF Store `lah-store-files`. Tất cả vẫn ở Supabase.
- DB, Auth, upload của Admin (TUS lên Supabase). Không đổi.
- Purge cache Cloudflare khi gỡ bài. Giữ mức như hiện tại: `max-age` 7 ngày (xem §8).
- Cache JSON công khai và cold start API. Là vấn đề riêng.

**Phản mục tiêu** (nếu xảy ra thì coi là thất bại dù chạy được)
- Media Draft hoặc chưa Ready xuất hiện trên R2 hay `media.leeanhhuy.com`.
- Secret R2 lọt vào FE/Admin (biến `VITE_*`), log, response hoặc repo.
- Môi trường Preview/local ghi vào bucket production rồi làm lệch bảng `public_media_objects`.
- Có khoảng thời gian khách thấy ảnh hỏng do URL trỏ tới R2 nhưng R2 chưa có file, khi đã làm đúng trình tự §6.
- Thêm Worker, presigned URL hoặc proxy mây cam cho web/api/email.

## 3. Hiện trạng (code đã đọc)

`src/services/publicMedia.service.ts`:
- `syncPublicMedia(paths)`: chạy sau khi lưu content/product.
- `reconcilePublicMedia()`: chạy trong cron hằng ngày `/api/internal/fulfillment-sweep` và qua `npm run media:reconcile`.
- Cả hai so tập `wantedNames` (luật SQL Published/Ready/product) với bảng `public_media_objects` và danh sách bucket.
- `upload()`: tải object từ bucket private Supabase (service role), kiểm size/MIME, ghi vào bucket public, ghi row, rồi kiểm lại `wanted`.
- `remove()`: xoá object và row.
- `withPublicMediaUrls()`: thay `/api/media/<n>` và `/api/video-media/<n>` bằng URL CDN cho các name có row. Trả nguyên nếu tắt hoặc lỗi.
- `mediaRef()`: nhận diện path `/api/...`, URL public Supabase của bucket, và URL host API, rồi quy về path `/api/...` để DB chỉ lưu `/api/...`.
- `publicMediaEnabled()`: bật khi có `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` và bảng tồn tại.

Đặc điểm quan trọng: reconcile chỉ coi một name là đã đồng bộ khi có **cả row lẫn object trong listing**. Row mà thiếu object sẽ được upload lại. Nhờ vậy R2 tự được lấp đầy khi reconcile chạy với đích R2.

FE: không có CSP. FE chỉ hiển thị URL do API trả. `vite.config.js` thêm `preconnect` tới `VITE_SUPABASE_URL` cho media. `Video.jsx` chỉ reload lại URL `/api/video-media/`; URL CDN lỗi thì về poster.

## 4. Các hướng đã cân nhắc

**Cách phục vụ file**
- **Bucket R2 công khai qua custom domain `media.leeanhhuy.com`** — *chọn*. Bucket Supabase hiện tại vốn đã public, nên mức lộ không đổi. Đây là cách đơn giản nhất, được CDN Cloudflare cache, và không có code ở đường đọc.
- Presigned URL do BE ký theo khung giờ: bỏ. Phức tạp hơn mà không thêm bảo mật, vì nội dung đã công khai.
- Worker kiểm token + edge cache: bỏ. Thêm hạ tầng và chi phí vận hành không cần thiết.

**Cách BE ghi lên R2** (người dùng đã chọn A ngày 29/11)
- **A. API S3 của R2 + `aws4fetch`** — *chọn*. Khoảng 10 KB, không kéo theo phụ thuộc. Token R2 giới hạn **đúng 1 bucket**, quyền Object Read & Write. Đặt được `Cache-Control` từng object. Đây là cách Cloudflare khuyên dùng.
- B. Tự ký SigV4 bằng `node:crypto`: bỏ. Mã ký tự viết dễ sai.
- C. REST API Cloudflare (Bearer token): bỏ. Token có quyền trên mọi bucket của tài khoản, và upload không đặt được `Cache-Control`.

**Cách chuyển đổi**
- **Chỉ một đích R2, backfill trước rồi mới deploy** — *chọn*.
- Hai đích Supabase/R2 chọn bằng env: bỏ. Nếu Preview/local không có env R2 sẽ quay về ghi Supabase và ghi row vào **cùng DB production**, làm production tưởng file đã có trên R2.

## 5. Thiết kế

### 5.1 Hạ tầng Cloudflare (Claude làm qua MCP, sau khi được duyệt)
- Bucket R2 `lah-public-media`, location hint `apac`, storage class Standard.
- Gắn custom domain `media.leeanhhuy.com` vào bucket (zone `leeanhhuy.com`, min TLS 1.2). Cloudflare tự tạo bản ghi proxied; **đây là bản ghi duy nhất để mây cam**.
- Domain `r2.dev` của bucket: **tắt**.
- Không cấu hình CORS, vì FE dùng `<img>`/`<video>` không có `crossorigin`. Builder kiểm lại không có `fetch()` tới URL media.
- Không cần Cache Rule. Cloudflare cache theo `Cache-Control` của object, và png/jpg/webp/mp4 là đuôi được cache mặc định. Builder kiểm `cf-cache-status: HIT` ở lần đọc thứ hai và Range request trên MP4 trả 206.

### 5.2 Secret (người dùng tự làm)
Người dùng tạo **R2 API token** trong dashboard: Object Read & Write, chỉ bucket `lah-public-media`. Sau đó tự dán vào biến môi trường **BE Production** trên Vercel và `.env` local (chỉ để chạy backfill). Không đặt cho Preview (xem §5.4).

| Biến (BE) | Giá trị |
|---|---|
| `R2_ACCOUNT_ID` | `c6d9a3647968adccb64ed204fd75ab23` (không bí mật) |
| `R2_ACCESS_KEY_ID` | từ token (bí mật) |
| `R2_SECRET_ACCESS_KEY` | từ token (bí mật) |
| `R2_PUBLIC_BUCKET` | `lah-public-media` (mặc định nếu thiếu) |
| `PUBLIC_MEDIA_BASE_URL` | `https://media.leeanhhuy.com` |

`.env.example` thêm tên biến với giá trị rỗng. Không bao giờ có tiền tố `VITE_`.

### 5.3 Thay đổi BE
- Thêm dependency `aws4fetch` (ghim phiên bản chính xác, cập nhật lockfile bằng `npm install aws4fetch@<ver> --save-exact`).
- `src/utils/r2.util.ts` mới:
  - `r2Config()` trả null nếu thiếu biến.
  - `putObject(name, data, contentType, cacheControl)`.
  - `deleteObject(name)`.
  - `listObjects()`: ListObjectsV2 có phân trang `continuation-token`, lấy `<Key>`.
  - Dùng endpoint `https://<account>.r2.cloudflarestorage.com/<bucket>/<key>`, region `auto`, timeout tương đương hiện tại.
  - Lỗi chỉ log mã (HTTP status / code), không log URL có chữ ký hay header.
- `publicMedia.service.ts`:
  - `upload()` giữ nguyên phần tải từ Supabase private và các kiểm tra; thay bước ghi bằng `putObject(..., "public, max-age=604800")`.
  - `remove()` dùng `deleteObject`. `listPublicBucket()` dùng `listObjects`.
  - `publicMediaUrl(name)` trả `${PUBLIC_MEDIA_BASE_URL}/${name}`.
  - `publicMediaEnabled()` yêu cầu thêm `r2Config()` và `PUBLIC_MEDIA_BASE_URL` hợp lệ (https, không path).
  - `mediaRef()` nhận diện thêm `${PUBLIC_MEDIA_BASE_URL}/<name>`. **Giữ** nhận diện URL public Supabase cũ để dữ liệu cũ hoặc client cũ gửi lên vẫn quy về `/api/...`.
- Bảng `public_media_objects`: **không đổi schema, không migration**. Ý nghĩa mới: "object có trên R2".
- Script `public-media-reconcile.cjs` và các thông báo lỗi: cập nhật cho đúng R2. Thông báo khi disabled liệt kê đúng điều kiện.
- Tests: `tests/public-media.test.cjs` chuyển phần giả lập storage sang giả lập endpoint S3/R2 (put/delete/list), cùng các ca hiện có.

### 5.4 An toàn Preview/local
Khi không có biến R2, `publicMediaEnabled()` trả false:
- Không sync, không ghi row.
- API trả path `/api/...`, các route fallback hiện có vẫn phục vụ.

Preview và local vì thế không bao giờ đụng bucket production hay bảng trên DB thật. Nội dung Published từ Preview (nếu có) sẽ được cron reconcile của Production đưa lên R2 trong vòng 24 giờ. Trong lúc đó vẫn hiển thị qua `/api/...`.

### 5.5 FE (PR nhỏ riêng, có thể làm sau)
- `resourceHints` ưu tiên `VITE_MEDIA_ORIGIN` (vd. `https://media.leeanhhuy.com`), fallback `VITE_SUPABASE_URL` như cũ.
- Sửa test `resource-build` tương ứng. Đặt `VITE_MEDIA_ORIGIN` trên Vercel FE.
- Chỉ ảnh hưởng hiệu năng, không ảnh hưởng chức năng.

## 6. Trình tự chuyển đổi

1. Claude tạo bucket và gắn domain (§5.1). Kiểm `media.leeanhhuy.com` trả 404 cho key không tồn tại: domain sống, bucket trống.
2. Người dùng tạo token và đặt biến vào `.env` local (§5.2).
3. **Backfill**: người dùng chạy `npm run media:reconcile` trên nhánh mới (build từ code R2). Lệnh dùng DB thật qua `.env`; người dùng tự chạy, Claude không chạy.
   - Kết quả mong đợi: `added` bằng số media đang Published (hiện khoảng 3 object, khoảng 7 MB), `failed: 0`.
   - Production lúc này vẫn chạy code cũ và vẫn trả URL Supabase. Việc reconcile chỉ merge row cùng tên nên không ảnh hưởng.
4. Người dùng đặt biến R2 cho **BE Production** trên Vercel. Merge PR vào `main`, rồi lên `release` theo quy trình thường; deploy Production.
5. Ngay sau deploy, người dùng chạy lại `npm run media:reconcile` để bắt các bài đăng trong khoảng giữa bước 3 và 4. **Không đăng/sửa bài từ bước 3 đến hết bước 5.** *(Quyết định của Claude: chỉ cần quy trình, không sửa code. Người dùng là người đăng bài duy nhất và site chưa go-live chính thức. Cách đóng khe hở bằng code, như kiểm R2 trước khi rewrite URL, sẽ thêm việc vào đường đọc nên không đáng.)*
6. Kiểm tra (§7).
7. **Rollback**: nếu cần quay lại bản cũ, rollback deploy Vercel, rồi **chạy `npm run media:reconcile` trên code cũ** (checkout commit cũ). Lý do: bài đăng sau deploy chỉ có trên R2, và code cũ chỉ tin row. Reconcile cũ sẽ upload lại các file đó vào Supabase. Khi deploy lại bản R2 cũng làm tương tự: chạy reconcile trên code mới.
8. **Dọn Supabase**: sau **≥ 30 ngày** ổn định, người dùng xoá file trong bucket Supabase `lah-public-media` qua dashboard. Bucket giữ nguyên public, không đổi policy. *(Quyết định của Claude: 30 ngày chứ không 3 ngày, để giỏ hàng cũ trong localStorage, vốn lưu `imageUrl` Supabase, vẫn hiện thumbnail. Lượt tải lẻ tẻ từ giỏ cũ không đáng kể về egress. Script audit `db:public-media` để nguyên, vì nó chỉ đọc và vẫn đúng khi bucket còn public.)*

## 7. Nghiệm thu
- `GET /api/news|music|videos|products` trên Production trả URL `https://media.leeanhhuy.com/...` cho media đã sync. Không còn URL `supabase.co/.../lah-public-media`.
- `media.leeanhhuy.com`:
  - 200 kèm đúng `Content-Type`; lần đọc thứ hai `cf-cache-status: HIT`.
  - MP4 với `Range: bytes=0-1` trả 206.
  - Teaser phát được trên trang chủ.
- Gỡ Published một bài: object bị xoá khỏi R2 ngay khi lưu. Bản cache CDN có thể còn tới 7 ngày, chấp nhận như hiện tại.
- Supabase Usage: Cached Egress gần như không tăng trong các ngày sau deploy.
- `npm run build`, `npm test`, và `db:test` (vì có thay đổi route ghi/DB-sync). Ghi rõ đây là kết quả local/fixture, không phải nghiệm thu Production.
- Cập nhật `docs/PROJECT_HANDOFF.md` (đồng bộ 3 repo), `CHANGELOG.md`, `README.md` (biến env), `docs/history/PERFORMANCE_2026-11-25.md` nếu nhắc bucket Supabase.

## 8. Rủi ro và quyết định đã chốt
- **Cache 7 ngày sau khi gỡ bài**: giữ như hiện tại. Tên file là UUID ngẫu nhiên. Purge theo URL cần thêm token Cache Purge của zone, ghi lại là việc có thể làm sau.
- **Video qua CDN Cloudflare**: nội dung phục vụ từ R2 qua custom domain được Cloudflare cho phép, khác với video qua CDN thường.
- **Một lần tải từ Supabase cho mỗi file khi sync**: vẫn tính egress Supabase, nhưng chỉ một lần cho mỗi file khi đăng, không theo lượt xem.
- **Giới hạn free tier R2**: hiện khoảng 7 MB / 10 GB. Class A (ghi/list) chỉ vài chục lượt mỗi ngày.

## 9. Để builder tự quyết
- Phiên bản `aws4fetch` cụ thể (bản ổn định mới nhất, đã phát hành ≥ 2 tuần).
- Cách parse XML ListObjectsV2: regex `<Key>` là đủ vì key là UUID.ext. Phải xử lý `IsTruncated`/`NextContinuationToken`.
- Giả lập R2 trong test: HTTP server local, hoặc inject `fetch`.

## 10. Quyết định Claude đã chốt sau builder check
- **Biến `R2_ENDPOINT`** (tuỳ chọn, mặc định `https://<account>.r2.cloudflarestorage.com`): chỉ test dùng để trỏ vào mock. Test luôn tự đặt `R2_*` giả và `R2_ENDPOINT` local, nên không bao giờ dùng khoá thật trong `.env`. `dotenv` không ghi đè biến đã đặt.
- **Khoá R2 trong `.env` local** chỉ dùng cho bước 3, 5 và 7 của §6. Sau khi chuyển xong, người dùng xoá chúng khỏi `.env` để `npm run dev` không ghi vào bucket production. Hiện nay local dev cũng ghi bucket Supabase thật; thiết kế này chặt hơn.
- **Giỏ hàng cũ**: không sửa FE. Xử lý bằng cách giữ file Supabase 30 ngày (§6 bước 8).
- Câu chữ cập nhật trong docs.
