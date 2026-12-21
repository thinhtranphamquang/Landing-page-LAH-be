# Tối ưu tải media (video nền + ảnh) — 25/11/2026

> **Ghi chú 29/11/2026:** Bucket public chuyển từ Supabase Storage sang **Cloudflare R2** (`media.leeanhhuy.com`) để không tốn Supabase Cached Egress. Luật đồng bộ, bảng `public_media_objects` và hành vi fallback bên dưới giữ nguyên; chỉ đích ghi và URL trả về đổi. Xem `docs/superpowers/specs/2026-11-29-public-media-r2-design.md`. Các bước Supabase bucket bên dưới là lịch sử.

## Phạm vi và trạng thái

**Đã rollout lên Production ngày 26/11/2026** (xem mục "Trạng thái rollout 26/11" bên dưới). Nhánh `claude/media-performance` ở cả ba repo đã merge vào `main` (BE `7909e07`, Admin `08de78a`, FE `c4a0c91`) và `release` (BE `2273d93`, FE `52e4d79`). Code cuối: BE `730d684` (26/11: reconcile tự upload lại object bị mất khỏi bucket, ngân sách thời gian cho cron; trước đó `41c8da6` fix sau review tổng: `failed`, bỏ qua file quá lớn trước khi tải; và `da29cd0`), Admin `7645c5f`, FE `f194edc` (commit tài liệu nằm sau các SHA này). Baseline: Admin/FE từ `origin/main`, BE sau commit spec/plan `742a331`/`6441e0c`. Spec: `docs/superpowers/specs/2026-11-25-media-load-performance-design.md`.

**Thay đổi có chủ đích so với quy định cũ** (người dùng quyết định 25/11): media đã Published không còn chỉ đi qua route private + signed redirect nữa. Quy định "media chỉ private" trong `PERFORMANCE_2026-11-18.md` được thay bằng mô hình dưới đây cho **media Published và ảnh sản phẩm**; Draft thì không bao giờ vào bucket public.

## Vấn đề đã đo (Production, 25/11, từ Việt Nam)

Teaser Published 25,9 MB (~15 Mbps), `moov` ở cuối file (không faststart); redirect `/api/video-media` 0,5–1,2 giây; signed URL `CF-Cache-Status: DYNAMIC`; ảnh `/api/media` qua function ~1–1,3 giây/ảnh, `MISS`. Chi tiết trong spec §1.

## Thay đổi

1. **Admin tự tối ưu teaser trước khi upload** (`src/services/videoOptimizer.js`, Mediabunny `1.65.2` pin chính xác, lazy chunk riêng): đầu ra MP4 H.264 faststart, không audio, cao tối đa 1080, tối đa 30 fps, ~3 Mbps; lỗi thì thử lại 720p ~2 Mbps; tự kiểm tra đầu ra (faststart, ≤ 15 MiB). Teaser **10–20 giây** (dung sai +0,5 giây), file gốc ≤ 500 MB. Có phase "Đang tối ưu/tải/kiểm tra", nút Huỷ. Cần Chrome/Edge (WebCodecs H.264); trình duyệt khác nhận thông báo tiếng Việt có hướng xử lý.
2. **BE chốt chặn:** ticket upload chỉ nhận `video/mp4`, ≤ 15 MiB, 10–20,5 giây; `complete` đọc 256 KiB đầu và đòi `moov` trước `mdat` (422 nếu không). Upload cũ đã Ready (kể cả file 26 MB) vẫn hợp lệ.
3. **Bucket public `lah-public-media` + đồng bộ:** bảng `public_media_objects` (RLS bật, không policy, không grant cho anon/authenticated; migration + runner `scripts/public-media-migrate.cjs`). Một object nằm trong bucket public **khi và chỉ khi** đang được tham chiếu bởi nội dung Published (ảnh; teaser Ready) hoặc `product.image_url`, là PNG/JPEG/WebP/MP4 và ≤ 15 MiB. Kích thước/MIME được kiểm tra **trước khi tải** (video: `cms_video_uploads.size_bytes`/`mime_type`; ảnh: Storage `object/info`), nên file quá lớn hoặc sai loại không bị tải lại mỗi lần sync. BE (service role) đồng bộ sau khi lưu; upload với `cache-control: public, max-age=604800`; xoá khỏi bucket khi không còn được tham chiếu. Lỗi đồng bộ chỉ log mã lỗi, không làm hỏng việc lưu. Thiếu cấu hình thì tắt êm, mọi URL dùng route cũ.
4. **Reconcile:** `reconcilePublicMedia()` so toàn bộ tập cần có với bảng **và** danh sách object thật trong bucket. Một tên cần có chỉ được coi là đã sync khi có cả dòng trong bảng lẫn object trong bucket: object bị mất (bucket bị làm rỗng tay, xoá trên Dashboard) được upload lại; object mồ côi được xoá. Chạy trong cron hằng ngày `/api/internal/fulfillment-sweep` lúc `0 2 * * *` = **02:00 UTC (09:00 giờ Việt Nam)** với ngân sách 45 giây tính từ đầu request (function tối đa 60 giây); mục chưa kịp xử lý được báo `pending` và làm ở lần sau (kết quả trả thêm `publicMedia` gồm `added/removed/skipped/failed/pending/enabled`; lỗi reconcile không làm hỏng sweep) và qua `npm run media:reconcile` (tự `npm run build` trước để không chạy `dist` cũ; thoát mã khác 0 khi `enabled: false` hoặc `failed > 0`).
5. **API công khai trả URL CDN:** `/api/news|music|videos`, `/api/products`, `/api/checkout/quote` thay URL đã sync bằng `${SUPABASE_URL}/storage/v1/object/public/lah-public-media/<name>`; chưa sync thì giữ `/api/media|video-media/...`. Route `/api/admin/...` không bao giờ thay URL. **DB chỉ lưu đường dẫn `/api/...`** (ghi vào CMS/product được chuẩn hoá lại). Hai route cũ vẫn chạy làm fallback; cart cũ trong localStorage vẫn dùng được.
6. **FE:** thêm `<link rel="preconnect">` tới origin của `VITE_SUPABASE_URL` (biến public, tuỳ chọn; bỏ qua khi trống, trùng origin site/API; chỉ https hoặc http localhost). Không đổi thiết kế, logic preload/reduced-motion/offscreen.

## Hướng dẫn rollout (người dùng tự làm, đúng thứ tự)

Không bước nào dưới đây do trợ lý tự chạy. Hai lệnh `db:public-media` và `media:reconcile` đều kết nối **cloud thật** qua `.env` của BE.

1. **Release Admin trước.** Đầu ra đã nén (MP4 < 15 MB, faststart) vẫn được BE cũ chấp nhận, nên không có khoảng gãy. Nếu release BE trước, Admin cũ sẽ bị chặn khi gửi file gốc.
2. **Tạo bucket** trên Supabase Dashboard (Storage): tên `lah-public-media`, **public = true**, giới hạn file **15 MiB**, MIME cho phép `image/png, image/jpeg, image/webp, video/mp4`. **Không** thêm policy ghi nào (chỉ BE ghi bằng service role). Không tạo bằng SQL trực tiếp.
3. **Migration** (trong thư mục `Landing-page-LAH-be`, không phải thư mục gốc workspace): `npm run db:public-media` (audit chỉ đọc, xem báo cáo) rồi **`node scripts/public-media-migrate.cjs --apply`**. Không dùng `npm run db:public-media -- --apply` trên Windows PowerShell 5.1: PowerShell nuốt dấu `--` nên `--apply` không tới script và lệnh chỉ chạy lại audit (dòng `> node scripts/public-media-migrate.cjs` in ra không có `--apply`, kết quả vẫn `tableExists: false`). Apply thành công in `{"committed":true,"report":"reports/public-media-migration-…json",…}`. Runner kiểm tra bucket tồn tại và public, ghi báo cáo vào `reports/` (không commit). Chỉ chạy một lần.
4. **Release BE.** Cần `SUPABASE_SERVICE_ROLE_KEY` đã có sẵn trong env BE (dùng từ checkout PDF). Không đưa key vào Vite.
5. **Chạy `npm run media:reconcile` một lần** (hoặc chờ cron 02:00 UTC = 09:00 giờ Việt Nam) để đưa nội dung Published hiện có vào bucket public. Lệnh build rồi in `added/removed/skipped/failed/pending/enabled` (chạy tay không có giới hạn thời gian nên `pending` luôn 0); **phải thấy `enabled: true` và `failed: 0`**. `enabled: false` (thiếu `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`, chưa có bảng hoặc không kết nối được DB) hay `failed > 0` đều thoát mã lỗi: sửa nguyên nhân rồi chạy lại. **Chạy từ máy local cần `SUPABASE_SERVICE_ROLE_KEY` trong `Landing-page-LAH-be\.env`** (lấy ở Supabase Dashboard → Project Settings → API Keys, key service_role/secret; chỉ đặt trong `.env` local đã gitignore, không dán vào chat/tài liệu, không đưa vào Vite). Env Vercel BE Production đã có key này nên đồng bộ khi lưu và cron không cần bước này.
6. **FE:** đặt biến Vercel `VITE_SUPABASE_URL` (URL project Supabase, public) cho Production rồi release FE (cần build lại để preconnect có hiệu lực).
7. **Upload lại teaser hiện tại** (26 MB) qua Admin bằng Chrome/Edge: Admin tự nén, sau đó Save + Publish. Teaser cũ không đủ chuẩn (> 15 MiB) tiếp tục đi qua route redirect cũ cho tới khi thay.
8. **Kiểm tra bằng GET, không dùng HEAD:** mở landing, xem request ảnh/teaser tới `…/storage/v1/object/public/lah-public-media/…`, `cf-cache-status: HIT` ở lần lặp lại, video bắt đầu phát nhanh. Kiểm tra thêm nội dung Draft/Unpublish không còn trong bucket sau khi sync (xem giới hạn cache bên dưới).

## Trạng thái rollout 26/11/2026

1. Admin [#19](https://github.com/thinhtranphamquang/Landing-page-LAH-admin/pull/19) merge `main` (`08de78a`), deploy Production thành công.
2. Bucket `lah-public-media` do người dùng tạo; audit xác nhận `public: true`.
3. Migration: lần đầu dùng `npm run db:public-media -- --apply` không ghi gì (lỗi `--` của PowerShell, xem bước 3); chạy lại bằng `node scripts/public-media-migrate.cjs --apply` → `committed: true`, `rowCount: 0`, báo cáo `reports/public-media-migration-2026-11-26T03-56-56-411Z.json` (local, không commit).
4. BE release [#42](https://github.com/thinhtranphamquang/Landing-page-LAH-be/pull/42) (`2273d93`), deploy thành công; `/health` và `/ready` 200.
5. `media:reconcile` từ máy local: lần đầu `enabled: false` vì `.env` local thiếu `SUPABASE_SERVICE_ROLE_KEY`; sau khi người dùng thêm key: `added: 2, removed: 0, skipped: 0, failed: 0, pending: 0, enabled: true`.
6. FE: `VITE_SUPABASE_URL` đặt cho Vercel Production; release [#43](https://github.com/thinhtranphamquang/Landing-page-LAH-fe/pull/43) (`52e4d79`), deploy READY, HTML thật có preconnect tới `lfnaagqmelgibnghkhjr.supabase.co`.
7. **Chưa làm:** upload teaser mới. Người dùng đã gỡ video Published cũ, nên `/api/videos` đang trả `[]` cho tới khi teaser mới được Publish.
8. Đo Production (từ Việt Nam, curl): `/api/news` và `/api/music` trả URL `…/object/public/lah-public-media/….webp`; ảnh 180 KB lần đầu `CF-Cache-Status: MISS`, các lần sau `HIT`, `Cache-Control: public, max-age=604800`; tổng thời gian 0,24–0,32 giây qua CDN so với 0,76–1,19 giây qua `/api/media` cũ. Teaser và CDN của video chưa đo (chưa có teaser Published).

## Rollback

- **Quay BE về bản build trước nhánh này:** bản cũ không biết bucket public, nên Unpublish/xoá **không còn gỡ object public** và **không có cron reconcile**; API cũ trả lại URL `/api/...` (route fallback vẫn chạy). Chọn một trong hai: (a) sau mỗi lần Unpublish/xoá, chạy `npm run media:reconcile` từ checkout của nhánh này (cùng `.env`); hoặc (b) **chạy `TRUNCATE public_media_objects` trước**, rồi mới làm rỗng bucket `lah-public-media` trên Dashboard (người dùng tự làm). Bucket/bảng còn lại không ảnh hưởng BE cũ.
- **Chỉ làm rỗng bucket (hoặc xoá object trên Dashboard) mà quên TRUNCATE, trong khi BE mới vẫn chạy:** API công khai tạm trả URL CDN tới object không còn tồn tại (ảnh vỡ, teaser không phát) cho tới khi reconcile chạy. Chạy ngay `npm run media:reconcile` để upload lại; nếu không, cron hằng ngày cũng tự sửa.
- **Admin/FE:** quay lại bản trước độc lập; Admin cũ gửi file gốc sẽ bị BE mới chặn (> 15 MiB/không faststart), FE cũ chỉ thiếu preconnect.
- Nếu `remove()` lỗi lúc Unpublish (Storage 5xx), object **vẫn public tới lần reconcile hằng ngày tiếp theo** (lỗi chỉ được log, việc lưu vẫn thành công); muốn gỡ ngay thì chạy `npm run media:reconcile`.

## Kiểm chứng đã chạy (local/fixture, 25–26/11/2026)

Số liệu lấy từ báo cáo implementer từng task; Auth/Storage là fixture HTTP, DB là PostgreSQL 16 local. **Không phải nghiệm thu Production.**

**Điều kiện chạy test DB:** bật **Docker Desktop** trước, rồi chạy `npm run db:test:up && npm run db:test:setup && npm run test:db`. Nếu cổng 55432 đã bị chiếm, đặt `$env:LAH_TEST_DB_PORT='5544'` (hoặc cổng trống khác) cho **cả ba** lệnh trong cùng một terminal. Thiếu Docker thì `npm test` vẫn chạy nhưng bỏ qua toàn bộ test DB — không được coi là đã kiểm thử thay đổi có ghi DB.

- BE (`730d684`, 26/11, chạy thật sau khi sửa reconcile): `npm test` 83 pass / 0 fail / 92 skip (DB-gated); `npm run db:test:up && npm run db:test:setup && npm run test:db` **159/159 pass, 0 fail**. Test mới: tên cần có, có dòng nhưng object không có trong bucket → `added: 1` (đúng 1 GET object nguồn + 1 POST upload, dòng vẫn còn); có dòng và có object → chỉ 1 lệnh list, không GET/POST; tên không cần, có dòng, object đã mất → `removed: 1`, dòng bị xoá, không lỗi; list bucket lỗi 503 → reconcile báo lỗi, không thêm/xoá gì; quá hạn ngân sách → `pending`, không chạm Storage; cron truyền hạn 45 giây; fallback của `withPublicMediaUrls` log mã `42P01`. Đã xác nhận RED: test "object bị mất" fail với code cũ (`added: 0`).

- BE (`da29cd0`): `npm test` 83 pass / 0 fail / 87 skip (DB-gated); `npm run test:db` 154/154 pass (gồm test hợp đồng cross-repo FE/Admin `*ApiCore`). Có test: quy tắc "được phép public" (Draft, Published, unpublish, xoá, product, video chưa Ready), `sync`/`reconcile`, race publish/unpublish, thay URL công khai (admin không bị thay), Storage 503 không làm hỏng lưu, bảng bị xoá vẫn trả 200 với URL `/api`.
- BE fix sau review tổng (`41c8da6`, 26/11): `npm test` 83 pass / 0 fail / 87 skip; `npm run db:test:up && npm run db:test:setup && npm run test:db` 154/154 pass. Test mới: teaser có `size_bytes` > 15 MiB và ảnh có `object/info` > 15 MiB hoặc sai MIME bị bỏ qua mà **không có GET tải object**; reconcile trả `failed: 1` khi một tên lỗi 404; cron trả `failed`. Script `public-media-reconcile.cjs` chỉ qua `node --check`.
- Admin (`7645c5f`): `npm test` 54/54, `npm run build` pass (cảnh báo chunk > 500 kB đã có trước; thêm cảnh báo `INVALID_ANNOTATION` từ thư viện Mediabunny, không ảnh hưởng).
- FE (`f194edc`): `npm run build` pass, test `src` 56/56, `scripts/resource-build.test.js` 5/5.
- **Không chạy/không kiểm chứng:** nén video thật trên Chrome và upload TUS tới Supabase thật; `scripts/public-media-migrate.cjs` và `scripts/public-media-reconcile.cjs` chỉ qua `node --check` (không chạy với cloud); luồng UI Admin đầy đủ với BE local; mapping lỗi 400/422 trong Admin; Storage/CDN thật, `cf-cache-status`, thời gian phát thực tế.

## Giới hạn

- **Supabase Free không có Smart CDN và không purge cache.** Sau Unpublish, object bị xoá khỏi bucket khi sync chạy (muộn nhất ở reconcile hằng ngày), nhưng bản ở edge có thể còn tới **7 ngày** (`max-age=604800`) với người đã có URL. Người dùng đã chấp nhận vì nội dung vốn công khai. Không có media Draft nào được đưa vào bucket public.
- **Quota egress Free:** 5 GB cached + 5 GB origin mỗi tháng (~1.000 lượt tải teaser 5 MB). Theo dõi trên dashboard Supabase. Hướng sau này (chưa làm): proxy media qua domain Vercel, cần spike Range/HIT riêng.
- Admin cần Chrome/Edge (WebCodecs H.264); máy không hỗ trợ sẽ không upload được teaser.
- Chưa xử lý cold start, region, redirect `leeanhhuy.com → www`. Chưa nén ở server.
- Bucket `lah-cms-video` vẫn 50 MiB (người dùng có thể hạ sau); giới hạn 15 MiB/10–20 giây chỉ ở lớp ứng dụng, không đổi CHECK trong DB.

### Lỗi nhỏ còn lại (đã review, hoãn có chủ đích)

- Admin: `validateVideoFile` chạy hai lần; chưa có phase khi đang đọc thời lượng; mapping 422 còn thô; Mediabunny giấy phép MPL-2.0 và cảnh báo build.
- BE sync/reconcile: republish nhanh sau unpublish có thể thiếu object public tới lần reconcile (chỉ ảnh hưởng tốc độ, URL fallback vẫn chạy); xoá từng tên một request; đồng bộ chờ trong request lưu nên Storage chậm làm lưu chậm (mỗi request có timeout riêng, lỗi không làm hỏng lưu); ảnh product cũ đọc ngoài transaction (reconcile sửa lại); `mediaRef` tính hai lần mỗi field; một mục đang xử lý lúc hết ngân sách cron vẫn có thể chạy quá 45 giây (tối đa ~1 phút timeout Storage) trước khi function bị dừng; test public-media còn một assertion yếu; log `fulfillment_prepare_failed` từ test cũ.
- Migration: test REVOKE local chỉ mang tính hình thức (role không tồn tại), runner snapshot bảo vệ trên cloud.
- FE: test "không có biến" phụ thuộc `.env` local không đặt `VITE_SUPABASE_URL`; `[::1]` chưa được coi là local.
