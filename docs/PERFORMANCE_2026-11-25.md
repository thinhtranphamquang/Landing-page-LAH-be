# Tối ưu tải media (video nền + ảnh) — 25/11/2026

## Phạm vi và trạng thái

Nhánh `claude/media-performance` ở cả ba repo, **chưa merge, chưa deploy, chưa áp gì lên cloud**. Code cuối: BE `da29cd0`, Admin `7645c5f`, FE `f194edc` (commit tài liệu nằm sau các SHA này). Baseline: Admin/FE từ `origin/main`, BE sau commit spec/plan `742a331`/`6441e0c`. Spec: `docs/superpowers/specs/2026-11-25-media-load-performance-design.md`.

**Thay đổi có chủ đích so với quy định cũ** (người dùng quyết định 25/11): media đã Published không còn chỉ đi qua route private + signed redirect nữa. Quy định "media chỉ private" trong `PERFORMANCE_2026-11-18.md` được thay bằng mô hình dưới đây cho **media Published và ảnh sản phẩm**; Draft thì không bao giờ vào bucket public.

## Vấn đề đã đo (Production, 25/11, từ Việt Nam)

Teaser Published 25,9 MB (~15 Mbps), `moov` ở cuối file (không faststart); redirect `/api/video-media` 0,5–1,2 giây; signed URL `CF-Cache-Status: DYNAMIC`; ảnh `/api/media` qua function ~1–1,3 giây/ảnh, `MISS`. Chi tiết trong spec §1.

## Thay đổi

1. **Admin tự tối ưu teaser trước khi upload** (`src/services/videoOptimizer.js`, Mediabunny `1.65.2` pin chính xác, lazy chunk riêng): đầu ra MP4 H.264 faststart, không audio, cao tối đa 1080, tối đa 30 fps, ~3 Mbps; lỗi thì thử lại 720p ~2 Mbps; tự kiểm tra đầu ra (faststart, ≤ 15 MiB). Teaser **10–20 giây** (dung sai +0,5 giây), file gốc ≤ 500 MB. Có phase "Đang tối ưu/tải/kiểm tra", nút Huỷ. Cần Chrome/Edge (WebCodecs H.264); trình duyệt khác nhận thông báo tiếng Việt có hướng xử lý.
2. **BE chốt chặn:** ticket upload chỉ nhận `video/mp4`, ≤ 15 MiB, 10–20,5 giây; `complete` đọc 256 KiB đầu và đòi `moov` trước `mdat` (422 nếu không). Upload cũ đã Ready (kể cả file 26 MB) vẫn hợp lệ.
3. **Bucket public `lah-public-media` + đồng bộ:** bảng `public_media_objects` (RLS bật, không policy, không grant cho anon/authenticated; migration + runner `scripts/public-media-migrate.cjs`). Một object nằm trong bucket public **khi và chỉ khi** đang được tham chiếu bởi nội dung Published (ảnh; teaser Ready) hoặc `product.image_url`, là PNG/JPEG/WebP/MP4 và ≤ 15 MiB. BE (service role) đồng bộ sau khi lưu; upload với `cache-control: public, max-age=604800`; xoá khỏi bucket khi không còn được tham chiếu. Lỗi đồng bộ chỉ log mã lỗi, không làm hỏng việc lưu. Thiếu cấu hình thì tắt êm, mọi URL dùng route cũ.
4. **Reconcile:** `reconcilePublicMedia()` so toàn bộ tập cần có với bảng và bucket (cả object mồ côi), chạy trong cron hằng ngày `/api/internal/fulfillment-sweep` (kết quả trả thêm `publicMedia`; lỗi reconcile không làm hỏng sweep) và qua `npm run media:reconcile`.
5. **API công khai trả URL CDN:** `/api/news|music|videos`, `/api/products`, `/api/checkout/quote` thay URL đã sync bằng `${SUPABASE_URL}/storage/v1/object/public/lah-public-media/<name>`; chưa sync thì giữ `/api/media|video-media/...`. Route `/api/admin/...` không bao giờ thay URL. **DB chỉ lưu đường dẫn `/api/...`** (ghi vào CMS/product được chuẩn hoá lại). Hai route cũ vẫn chạy làm fallback; cart cũ trong localStorage vẫn dùng được.
6. **FE:** thêm `<link rel="preconnect">` tới origin của `VITE_SUPABASE_URL` (biến public, tuỳ chọn; bỏ qua khi trống, trùng origin site/API; chỉ https hoặc http localhost). Không đổi thiết kế, logic preload/reduced-motion/offscreen.

## Hướng dẫn rollout (người dùng tự làm, đúng thứ tự)

Không bước nào dưới đây do trợ lý tự chạy. Hai lệnh `db:public-media` và `media:reconcile` đều kết nối **cloud thật** qua `.env` của BE.

1. **Release Admin trước.** Đầu ra đã nén (MP4 < 15 MB, faststart) vẫn được BE cũ chấp nhận, nên không có khoảng gãy. Nếu release BE trước, Admin cũ sẽ bị chặn khi gửi file gốc.
2. **Tạo bucket** trên Supabase Dashboard (Storage): tên `lah-public-media`, **public = true**, giới hạn file **15 MiB**, MIME cho phép `image/png, image/jpeg, image/webp, video/mp4`. **Không** thêm policy ghi nào (chỉ BE ghi bằng service role). Không tạo bằng SQL trực tiếp.
3. **Migration:** `npm run db:public-media` (audit chỉ đọc, xem báo cáo) rồi `npm run db:public-media -- --apply`. Runner kiểm tra bucket tồn tại và public, ghi báo cáo vào `reports/` (không commit). Chỉ chạy một lần.
4. **Release BE.** Cần `SUPABASE_SERVICE_ROLE_KEY` đã có sẵn trong env BE (dùng từ checkout PDF). Không đưa key vào Vite.
5. **Chạy `npm run media:reconcile` một lần** (hoặc chờ cron 02:00) để đưa nội dung Published hiện có vào bucket public. Lệnh in số `added/removed/skipped`.
6. **FE:** đặt biến Vercel `VITE_SUPABASE_URL` (URL project Supabase, public) cho Production rồi release FE (cần build lại để preconnect có hiệu lực).
7. **Upload lại teaser hiện tại** (26 MB) qua Admin bằng Chrome/Edge: Admin tự nén, sau đó Save + Publish. Teaser cũ không đủ chuẩn (> 15 MiB) tiếp tục đi qua route redirect cũ cho tới khi thay.
8. **Kiểm tra bằng GET, không dùng HEAD:** mở landing, xem request ảnh/teaser tới `…/storage/v1/object/public/lah-public-media/…`, `cf-cache-status: HIT` ở lần lặp lại, video bắt đầu phát nhanh. Kiểm tra thêm nội dung Draft/Unpublish không còn trong bucket sau khi sync (xem giới hạn cache bên dưới).

## Kiểm chứng đã chạy (local/fixture, 25/11/2026)

Số liệu lấy từ báo cáo implementer từng task; Auth/Storage là fixture HTTP, DB là PostgreSQL 16 local. **Không phải nghiệm thu Production.**

- BE (`da29cd0`): `npm test` 83 pass / 0 fail / 87 skip (DB-gated); `npm run test:db` 154/154 pass (gồm test hợp đồng cross-repo FE/Admin `*ApiCore`). Có test: quy tắc "được phép public" (Draft, Published, unpublish, xoá, product, video chưa Ready), `sync`/`reconcile`, race publish/unpublish, thay URL công khai (admin không bị thay), Storage 503 không làm hỏng lưu, bảng bị xoá vẫn trả 200 với URL `/api`.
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
- BE sync/reconcile: republish nhanh sau unpublish có thể thiếu object public tới lần reconcile (chỉ ảnh hưởng tốc độ, URL fallback vẫn chạy); kết quả reconcile chưa có số lỗi; xoá từng tên một request; đồng bộ chờ trong request lưu nên Storage chậm làm lưu chậm (mỗi request có timeout riêng, lỗi không làm hỏng lưu); cron reconcile chưa có ngân sách thời gian trong function 60 giây; ảnh product cũ đọc ngoài transaction (reconcile sửa lại); `mediaRef` tính hai lần mỗi field, lỗi `whereIn` bị nuốt không log; test public-media còn một assertion yếu; log `fulfillment_prepare_failed` từ test cũ.
- Migration: test REVOKE local chỉ mang tính hình thức (role không tồn tại), runner snapshot bảo vệ trên cloud.
- FE: test "không có biến" phụ thuộc `.env` local không đặt `VITE_SUPABASE_URL`; `[::1]` chưa được coi là local.
