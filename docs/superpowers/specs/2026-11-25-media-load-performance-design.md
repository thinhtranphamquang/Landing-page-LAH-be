# Tối ưu tốc độ tải media (video nền + ảnh) — Design

Ngày: 25/11/2026 · Phạm vi: Admin + BE + FE (+ thao tác cloud do người dùng thực hiện)

## 1. Bối cảnh và lý do

Section Video trên landing hiện video nền sau khoảng 2–3 giây kể từ lúc lướt tới. Đo trực tiếp Production ngày 25/11, từ Việt Nam:

| Quan sát | Số đo |
|---|---|
| Teaser đang Published (`d20b27eb-….mp4`) | 25.922.698 bytes, bitrate khoảng 15 Mbps; tải hết khoảng 14 giây |
| Cấu trúc MP4 | `ftyp → free → mdat (25,9 MB) → moov` ở cuối file, tức không có faststart; trình duyệt cần thêm một Range request tới cuối file trước khi phát |
| Redirect `/api/video-media/…` (hkg1 → function syd1) | 0,5–1,2 giây; `Server-Timing db≈3 ms` |
| Signed URL Storage | `CF-Cache-Status: DYNAMIC`, `Cache-Control: private, no-cache`; lần xem nào cũng kéo dữ liệu từ origin ở Sydney |
| Ảnh `/api/media/…` (đi qua function) | khoảng 1–1,3 giây mỗi ảnh, `X-Vercel-Cache: MISS` |
| API JSON khi function đã warm / lúc cold start | khoảng 0,38 giây / 2–8,5 giây |
| Asset tĩnh FE | Ổn: brotli, `immutable`, HIT |
| Supabase org | Gói **Free**: không có Smart CDN, không có API purge cache; egress mỗi tháng gồm 5 GB origin và 5 GB cached |

Sau go-live, **đội quản lý của nghệ sĩ** sẽ vận hành Admin. Họ không rành kỹ thuật: tự cắt và xuất clip teaser, upload lên Admin rồi Publish. Không thể dựa vào việc họ tự chỉnh thông số encode.

## 2. Mục tiêu, phi mục tiêu, phản mục tiêu

**Mục tiêu**
- Teaser mới upload luôn là MP4 H.264 nhẹ (khoảng 3–8 MB), faststart, không có âm thanh. Người dùng không phải chỉnh gì.
- Teaser và ảnh đã Published được phục vụ qua CDN với URL cố định, cache được. Bỏ bước redirect qua function khi tải media công khai.
- File không đạt chuẩn không thể trở thành Ready, kể cả khi ai đó gọi API trực tiếp.

**Phi mục tiêu (đợt này)**
- Đổi region hosting hoặc DB, xử lý cold start.
- Cắt hoặc chọn đoạn video trong Admin. Người dùng đã bỏ tính năng này trước đây và không muốn đưa lại.
- Nén ở server, dịch vụ video bên ngoài (Mux, Cloudflare Stream).
- Cache CDN cho API JSON của CMS.
- Redirect `leeanhhuy.com → www`, proxy media qua domain Vercel (xem §8).
- Tự nén lại hoặc sửa nội dung CMS thật. Teaser 26 MB hiện tại sẽ được upload lại qua Admin sau khi tính năng lên, do người dùng hoặc đội quản lý làm.

**Phản mục tiêu (dù chạy được vẫn coi là thất bại)**
- Bản Draft, hoặc file chưa từng Published, xuất hiện trong bucket public.
- Người dùng Admin nhận lỗi mang tính kỹ thuật ("bitrate", "moov") mà không có hướng xử lý rõ ràng.
- Lưu nội dung CMS thất bại chỉ vì đồng bộ bucket public lỗi.
- FE hiện mock hoặc fallback giả khi media lỗi.

## 3. Ràng buộc
- Quy định cũ "media chỉ private + signed redirect" (CLAUDE.md, `docs/history/PERFORMANCE_2026-11-18.md`) được **người dùng thay đổi có chủ đích ngày 25/11** cho media đã Published. Phải cập nhật các tài liệu này.
- Supabase Free: không purge được. Bản đã cache ở edge có thể còn sống tới hết `max-age` sau khi xoá object. Egress có quota.
- Không tự tạo bucket, không apply migration lên cloud. Người dùng tự làm theo hướng dẫn (giống các migration trước).
- Service-role key chỉ nằm trong env của BE (đã có, `storeFiles.util.ts`). Không đưa vào Vite.
- Không nâng version các package hiện có. Thêm dependency mới thì pin version chính xác.
- Thời lượng teaser: **10–20 giây** (người dùng nới từ 10–15 giây ngày 25/11). Với trần 4 Mbps × 20 giây, file lớn nhất khoảng 10 MB.

## 4. Các hướng đã cân nhắc

**Nén video**
- **A. Nén trong trình duyệt ở Admin (WebCodecs qua Mediabunny) + chốt chặn ở BE.** Người dùng đã chọn. Không tốn server, nhanh nhờ encoder phần cứng, upload nhẹ. Cần Chrome hoặc Edge, hoặc Safari bản mới.
- B. Nén ở server bằng ffmpeg trên Vercel. Bị loại: binary nặng, sát giới hạn thời gian và CPU, vẫn phải upload file gốc.
- C. Chỉ kiểm tra rồi từ chối. Bị loại vì đẩy việc kỹ thuật sang người không rành. Phần kiểm tra được giữ lại làm chốt chặn ở BE.

**Phân phối qua CDN**
- **Bucket public `lah-public-media` chỉ chứa object đang được tham chiếu công khai, đồng bộ từ DB.** Người dùng đã chọn, áp dụng cho cả ảnh.
- Giữ private, chỉ hưởng lợi từ file nhẹ đi. Bị loại vì vẫn phụ thuộc redirect và cold start.
- Cache response của function trên edge Vercel. Không khả thi cho video (giới hạn body 4,5 MB), và trước đây đã từ chối vì không thu hồi được khi chuyển Draft.

## 5. Thiết kế

### 5.1 Admin: tự tối ưu teaser trước khi upload
Luồng trong `VideoBackgroundField` / `videoMediaApi.uploadVideo`:
1. **Kiểm tra đầu vào:** nhận video trình duyệt đọc được (MP4/MOV/WebM). Giới hạn file gốc 500 MB, do mình chọn, để tránh làm treo tab. Đọc thời lượng: **10–20 giây**, dung sai +0,5 giây do làm tròn khi export. Ngoài khoảng thì báo "Video teaser cần dài 10–20 giây. Hãy cắt lại rồi thử lại."
2. **Kiểm tra hỗ trợ:** nếu không có WebCodecs hoặc không encode được H.264 thì báo "Trình duyệt này không tối ưu được video. Hãy mở Admin bằng Chrome hoặc Edge bản mới."
3. **Nén** bằng Mediabunny, lazy-load như `tus-js-client`, pin version chính xác. Đầu ra là MP4 với faststart, video H.264 (avc), chiều cao tối đa 1080 (không phóng to), tối đa 30 fps, khoảng 3 Mbps; **bỏ audio**. Nếu lỗi thì tự thử lại một lần ở 720p, khoảng 2 Mbps. Lỗi lần hai thì báo "Không tối ưu được video này. Hãy xuất lại sang MP4 (H.264) rồi thử lại."
4. **Tự kiểm tra đầu ra** (hàm thuần, có unit test): MP4, `moov` đứng trước `mdat`, ≤ 15 MiB, thời lượng 10–20,5 giây.
5. **Upload** bản đã nén qua TUS như hiện nay, với `contentType: video/mp4`. Các phase UI lần lượt là "Đang tối ưu video… x%", "Đang tải video… x%", "Đang kiểm tra video đã tải…". Vẫn không tự lưu hay tự publish. Có nút Huỷ (abort signal).
- Builder cần kiểm tra lại API Mediabunny ở version được pin: tên option `fastStart` của `Mp4OutputFormat`, `audio.discard`, `video.bitrate/height/frameRate`, và hàm kiểm tra khả năng encode.
- Admin vẫn hiện bản xem thử phát lặp toàn clip như hiện nay, nhưng dùng **file đã nén**.

### 5.2 BE: chốt chặn
- `POST /api/admin/video-media/uploads`: `size ≤ 15 MiB`, `contentType` chỉ nhận `video/mp4`, `duration` trong khoảng 10–20,5 giây. Thông báo lỗi tiếng Anh như các route khác; Admin map sang tiếng Việt.
- `POST …/uploads/:name/complete`: ngoài kiểm tra size, type và signature như hiện nay, BE đọc Range 256 KiB đầu file rồi duyệt các box cấp cao nhất. Phải gặp `moov` trước `mdat`. Thiếu thì trả 422 "Video is not web-optimized". Hàm duyệt box đặt trong `utils`, có unit test.
- Upload cũ đã Ready (kể cả file 26 MB) vẫn hợp lệ. Không xoá, không vô hiệu hoá.
- Giới hạn của bucket `lah-cms-video` (50 MiB) giữ nguyên. Người dùng có thể tự hạ sau nếu muốn; spec không bắt buộc.

### 5.3 Bucket public + đồng bộ
**Hạ tầng (người dùng tự làm, theo hướng dẫn trong tài liệu):**
- Tạo bucket `lah-public-media`, `public = true`, giới hạn 15 MiB, MIME `image/png, image/jpeg, image/webp, video/mp4`. Không thêm policy ghi cho anon hay authenticated. Chỉ BE ghi, bằng service role.
- Migration `public_media_objects`: `name text primary key`, `source_bucket text not null`, `size_bytes bigint`, `synced_at timestamptz default now()`. Bật RLS, không có policy và không grant cho anon/authenticated. Kèm runner riêng trong `scripts/` theo mẫu các runner hiện có. Migration tự kiểm tra bucket đã tồn tại và đang public.

**Quy tắc:** một object `name` được nằm trong bucket public **khi và chỉ khi** nó đang được tham chiếu bởi một trong các nguồn sau:
- `cms_content` Published có `data->>'imageUrl' = '/api/media/'||name`;
- `cms_content` loại video, Published, có `data->>'teaserUrl' = '/api/video-media/'||name`, và upload đó đang Ready;
- `product.image_url = '/api/media/'||name`.

Quy tắc này trùng với điều kiện của các policy đọc private hiện có. Ngoài ra, object chỉ được đưa lên bucket public nếu là `image/png|jpeg|webp` hoặc `video/mp4` và có dung lượng ≤ 15 MiB (do mình chọn). Các file cũ không đạt, như teaser 26 MB hiện tại hoặc upload WebM cũ, sẽ không được sync: chúng tiếp tục đi qua route redirect cũ, và sync/reconcile không coi đó là lỗi.

**Service `publicMedia.service.ts`:**
- `syncPublicMedia(names)`: với mỗi name, tính `wanted` theo quy tắc trên.
  - `wanted` nhưng chưa có trong bảng: đọc object từ bucket private bằng service role, upload vào `lah-public-media/<name>` với `cache-control: public, max-age=604800` (7 ngày, do mình chọn; tên là UUID bất biến) và `x-upsert: true`, rồi ghi dòng vào bảng. Builder chọn được Storage copy cross-bucket nếu kiểm chứng được nó **đặt lại được** cache-control. Object private đang mang `no-store` hoặc `0`, nên copy giữ nguyên metadata là sai.
  - Không `wanted` nhưng đang có trong bảng: xoá object public rồi xoá dòng.
- Gọi **sau khi transaction commit** ở: content POST/PUT/PATCH/DELETE (lấy name từ cả dữ liệu cũ lẫn mới) và các route ghi product (ảnh cũ và mới). Đồng bộ lỗi thì chỉ log (không log URL hay token), không làm hỏng response lưu.
- `reconcilePublicMedia()`: so toàn bộ tập `wanted` với bảng và bucket rồi sửa lệch. Chạy trong handler cron hằng ngày hiện có (`/api/internal/fulfillment-sweep`, cùng cơ chế bảo vệ). Người dùng cũng chạy được thủ công qua một script, ví dụ lần đầu sau rollout.
- Nếu thiếu cấu hình (bucket, bảng hoặc service key) thì service tắt êm. Mọi URL công khai vẫn dùng route cũ.

### 5.4 BE: trả URL CDN trong API công khai
- Các route công khai `/api/news|music|videos` và route product công khai: trước khi trả, tra `public_media_objects` bằng một query `whereIn` cho các name có trong response. Name đã sync thì thay `imageUrl`/`teaserUrl`/`image_url` bằng `${SUPABASE_URL}/storage/v1/object/public/lah-public-media/<name>`. Chưa sync thì giữ `/api/media/...` hoặc `/api/video-media/...`. Hai route cũ vẫn chạy, làm fallback và phục vụ Admin.
- `GET /api/products` và `/api/products/:id` được dùng chung cho cả Store lẫn Admin. Do mình chọn: vẫn thay URL ở đây, đồng thời **chuẩn hoá khi ghi**. Mọi route ghi product và CMS sẽ đổi URL `…/object/public/lah-public-media/<name>` về `/api/media/<name>` hoặc `/api/video-media/<name>` trước khi validate và lưu, nên DB luôn chỉ lưu đường dẫn `/api/...`. `/api/checkout/quote` cũng thay `image_url` theo cùng cơ chế. Cart cũ trong localStorage giữ URL `/api/...` vẫn chạy nhờ route fallback.
- Route admin của CMS (`/api/admin/...`) **không bao giờ** thay URL. DB vẫn lưu đường dẫn `/api/...` như hiện nay, không phải migrate dữ liệu.
- Các test hợp đồng cross-repo (`*ApiCore.js`) phải chấp nhận được cả URL tuyệt đối HTTPS của Storage.

### 5.5 FE
- `isDirectVideoUrl` đã nhận URL tuyệt đối `https://….mp4`. Logic reload khi lỗi chỉ áp dụng cho `/api/video-media/`, nên với URL public, lỗi sẽ chuyển sang poster hoặc trạng thái thất bại như hiện nay.
- Thêm `preconnect` (kèm `crossorigin` khi cần) tới origin Supabase, lấy từ `VITE_SUPABASE_URL` nếu FE đã có, nếu chưa thì thêm biến public này. Mục đích là bỏ khoảng 1 giây thiết lập kết nối đã đo được.
- Giữ nguyên logic preload, reduced-motion, offscreen, modal và thiết kế UI.

## 6. Kiểm chứng
- **Admin:** unit test cho validate thời lượng và dung lượng, hàm duyệt box MP4 (moov/mdat), map lỗi. Phần nén thì kiểm tra tay trên Chrome local với một clip mẫu local: so sánh kích thước, faststart, không audio. **Không upload lên cloud** chỉ để test.
- **BE:** unit test giới hạn ticket và parser faststart; test DB cho quy tắc `wanted` (Draft, Published, unpublish, xoá, product, video chưa Ready), cho `sync`/`reconcile` với fixture Storage, và cho việc thay URL ở route công khai (route admin không bị thay). Chạy `npm test` và `npm run test:db`.
- **FE:** build, unit test và `scripts/resource-build.test.js`.
- Kết quả local hoặc fixture **không** được coi là nghiệm thu Production. Sau rollout, người dùng đo bằng GET (không dùng HEAD) và xem `cf-cache-status: HIT`.

## 7. Rollout (người dùng thực hiện các bước cloud)
1. Release Admin trước: nén trước khi upload. Bản đầu ra (MP4 nhỏ hơn 15 MB) vẫn hợp lệ với BE cũ, nên không có khoảng thời gian bị gãy. Ngược lại, nếu release BE trước thì Admin cũ sẽ bị chặn khi gửi file gốc.
2. Tạo bucket `lah-public-media`, chạy migration `public_media_objects`.
3. Release BE: chốt chặn, sync, thay URL, chuẩn hoá khi ghi. Chạy reconcile một lần.
4. Release FE: preconnect.
5. Đội quản lý (hoặc người dùng) upload lại teaser hiện tại qua Admin rồi lưu và Publish.
6. Cập nhật CLAUDE.md, `PROJECT_HANDOFF.md` (đồng bộ ở cả 3 repo), `VIDEO_BACKGROUND_UPLOAD.md` và ghi chú performance mới (ngày, SHA, test đã chạy, giới hạn).

## 8. Rủi ro và việc để sau
- **Thu hồi chậm:** sau Unpublish, object bị xoá khỏi bucket ngay khi sync chạy (hoặc muộn nhất ở lần reconcile hằng ngày). Nhưng bản trên CDN của gói Free có thể còn tới hết `max-age` (7 ngày) với ai đã có URL. Người dùng đã chấp nhận vì nội dung vốn đã công khai.
- **Egress Free:** 5 GB cached mỗi tháng, tương đương khoảng 1.000 lượt tải teaser 5 MB. Theo dõi trong dashboard Supabase. Hướng xử lý sau này: proxy media qua domain Vercel (rewrite ra ngoài, cache bằng `CDN-Cache-Control`) để dùng băng thông Vercel và cùng origin với site. Cần spike riêng để kiểm chứng Range request và HIT trước.
- **Trình duyệt Admin:** máy nào không có WebCodecs H.264 thì không upload được teaser. Có thông báo rõ ràng.
- Cold start, region, redirect `www`: chưa xử lý trong đợt này.
