# LAH — Hiện trạng liên repo

Snapshot ngày **09/12/2026**, giờ Asia/Bangkok (UTC+7). Bản này được đối chiếu với Git (`origin/main`, `origin/release`) và bằng chứng triển khai ghi ở các mục dưới. Đây không phải trạng thái cloud trực tiếp: trước khi làm việc phụ thuộc cloud, hãy fetch và kiểm tra lại.

## Cách dùng file này

- File này **chỉ mô tả hiện trạng**. Khi có thay đổi, **sửa đúng dòng/mục liên quan và ghi đè**; không thêm mục "Cập nhật ngày …" lên đầu. Chi tiết theo đợt (PR, SHA trung gian, lý do) ghi vào `CHANGELOG.md` của repo liên quan hoặc báo cáo trong `docs/`.
- Nhật ký cũ trước 27/11 nằm ở [`history/PROJECT_HANDOFF_LOG_2026-11.md`](history/PROJECT_HANDOFF_LOG_2026-11.md). Đó là bản lưu trữ, đã đóng băng; khi nó mâu thuẫn với file này thì file này đúng.
- File này và `NEW_DEVICE_SETUP.md` giống hệt nhau trong cả ba repo, để clone một repo vẫn có context chung. Khi sửa, cập nhật cả ba bản trong cùng đợt (kiểm tra bằng `md5sum`/`Get-FileHash`).
- Quy tắc thao tác nằm ở `AGENTS.md` của từng repo; bản đồ source nằm ở `PROJECT_CONTEXT.md`. File này không lặp lại các quy tắc đó.

## 1. Phạm vi và quyết định đã chốt

- **Go-live**: đề xuất 30/11/2026, dự phòng 01/12, hạn cuối 02/12. Đây là mục tiêu, chưa phải nghiệm thu.
- **Ba repo độc lập**, owner GitHub `thinhtranphamquang`: `Landing-page-LAH-fe` (public), `Landing-page-LAH-admin` (quản trị), `Landing-page-LAH-be` (API/DB). Cả ba chạy trên Vercel. FE: `www.leeanhhuy.com` (apex chuyển hướng về www); Admin: `admin.leeanhhuy.com`; API: `api.leeanhhuy.com`. **Production Branch** của FE/BE là `release`, của Admin là `main`.
- **Quy trình**: người dùng tự merge bằng **Create a merge commit**. FE/BE cần thêm PR `main → release` để lên Production. Khi một thay đổi chạm nhiều repo, thứ tự là BE/schema/storage → Admin → FE. Nhánh làm việc mới dùng tiền tố `claude/`.
- **Store chỉ bán sản phẩm số** (quyết định 23/11): giá VND nguyên, PDF giao qua email sau khi xác nhận đã nhận tiền. Bỏ hàng vật lý và phí ship.
- **Thanh toán**: khách tự chọn phương thức. **SePay** đang chạy trên Production. **VietQR** đã có code nhưng chưa cấu hình trên Production. MoMo để sau; phần scaffold cũ sẽ bị xoá.
- **Tour/Gallery/Profile** đang ẩn và không làm cho go-live.
- **Hạ tầng**: Supabase PostgreSQL/Auth/Storage (project `lfnaagqmelgibnghkhjr`, Sydney, gói Free). Resend gửi email từ domain `mail.leeanhhuy.com` (Verified).
- **Thiết kế**: Admin UI theo redesign hướng A (phong cách gần anthropic.com, chỉ lấy phong cách) người dùng duyệt 09/12/2026; spec/plan trong repo Admin `docs/superpowers/specs|plans/2026-12-08-admin-redesign*.md`. Giai đoạn 1–5 đã lên Production (PR Admin #28–#33), giai đoạn 6 (QA) ở PR riêng. Public FE **đang được mở cho redesign từ 27/11/2026**; phạm vi xem mục 5.

## 2. Production hiện tại

Runtime Production đã xác nhận ngày 08/12:

| Repo | Production | Ghi chú |
| --- | --- | --- |
| FE | `release` `aeb8067` | Vercel có `VITE_API_URL`, `VITE_SUPABASE_URL` |
| BE | `release` `f506db1` | `CHECKOUT_ENABLED=true` (người dùng bật 25/11), đủ `SEPAY_*`, `PUBLIC_API_URL`, `CRON_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_WEBHOOK_SECRET` (đặt 08/12, chỉ Production); `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_PUBLIC_BUCKET` (sensitive) và `PUBLIC_MEDIA_BASE_URL=https://media.leeanhhuy.com` chỉ ở Production (Preview không có, nên Preview không đồng bộ media); `VIETQR_*` chưa đủ |
| Admin | `main` `b9c00cd` | Redesign giai đoạn 1–5; sửa CORS trang Sản phẩm (PR #34) |

Sau mốc này chỉ có PR tài liệu được merge, không có thay đổi runtime. Muốn biết SHA mới nhất thì `git fetch` rồi xem `origin/release` hoặc `origin/main`; đừng dựa vào bảng này.

## 3. Hành vi hiện hành

### Public landing

- Hero chỉ hiện ảnh, logo LAH và navigation. H1 chỉ dành cho trình đọc màn hình. Nav gồm NEWS/MUSIC/VIDEO/NEWSLETTER/STORE.
- NEWS: hỗn hợp tối đa 10 slide. MUSIC: mỗi release có `streamUrl`, `youtubeUrl`, `shopUrl` độc lập. Public chỉ thấy nội dung Published. Loading/empty/error hiển thị theo dữ liệu thật; không có sample fallback.
- Routing thủ công. Store/Product/Checkout/newsletter action được lazy-load; cart lưu trong localStorage `lah-store-cart`.

### Video nền và media

- Video nền là MP4 native, muted, lặp toàn bộ clip. Clip 10–20 giây, ≤ 15 MiB, được Admin nén ngay trong trình duyệt (Mediabunny, cần Chrome/Edge) rồi upload TUS lên bucket private `lah-cms-video` bằng ticket của BE. Upload không tự lưu hay xuất bản. Bản ghi WebM/≤ 50 MiB cũ vẫn hợp lệ.
- Không dùng YouTube làm nền, không có nút Pause. Play mở YouTube đầy đủ trong modal. Khi clip lỗi hoặc người dùng bật reduced motion thì hiện poster. Video dừng khi ra khỏi màn hình, khi tab ẩn hoặc khi mở modal.
- Media Published (ảnh CMS, teaser Ready) và ảnh sản phẩm được BE đồng bộ sang bucket **Cloudflare R2** `lah-public-media` (từ 29/11, trước đó là bucket public Supabase) và phục vụ tại `https://media.leeanhhuy.com/<uuid>.<ext>` (cache Cloudflare, `max-age` 7 ngày). Draft không bao giờ vào bucket này. URL Supabase public cũ vẫn được chuẩn hoá về `/api/...` khi lưu. DB chỉ lưu đường dẫn `/api/...`. `/api/media` và `/api/video-media` vẫn là fallback và là đường Admin dùng. Cron reconcile chạy hằng ngày lúc 02:00 UTC.

### Auth, CMS, newsletter

- Admin đăng nhập Supabase thật; BE `/api/auth/me` cùng `requireAdmin` kiểm tra `app_metadata.role=admin` cho mọi thao tác ghi.
- News/Music/Video có Draft/Published và lưu trên server. Store CRUD trên server. Newsletter trong Admin chỉ đọc. Home/Gallery/Profile là draft cục bộ trong Admin. `/tour` có mapping trong Admin nhưng BE chưa mount.
- Newsletter: Pending → email xác nhận (Resend, qua outbox) → POST confirm → Active; POST unsubscribe. GET không đổi consent. Không có campaign.

### Store và checkout

- `/api/checkout/quote` tính lại giá ở server. `POST /api/checkout` nhận Idempotency-Key, tạo đơn digital-only và QR theo `paymentMethod` (SEPAY/VIETQR), kèm SĐT tùy chọn.
- Xác nhận thanh toán qua webhook SePay `/api/sepay/webhook` (HMAC) hoặc webhook VietQR `transaction-sync`, kèm đối soát. Outbox email gửi link tải PDF (`/api/downloads/:token`, hạn 30 ngày, tối đa 5 lượt) từ bucket private `lah-store-files`.
- Đơn thật đầu tiên qua SePay đã thanh toán và nhận email PDF ngày 25/11.
- Email giao hàng không ghi tên cổng thanh toán. Trang thanh toán (QR, đã thanh toán, hết hạn) hiện email nhận link tải kèm link liên hệ hỗ trợ; FE giữ email này trong sessionStorage của tab vì API không trả lại.
- Sửa email sai: Admin dùng mục "Đổi email nhận hàng" (`POST /api/admin/orders/:id/customer-email`, bắt buộc ghi chú) cho đơn đã thanh toán. BE vô hiệu mọi link tải còn hạn, gửi email giao hàng mới, từ chối khi đang có email Pending; ghi audit (email đã che) vào `review_reason`.
- Email bị trả về: webhook Resend `POST /api/resend/webhook` (chữ ký Svix, `RESEND_WEBHOOK_SECRET`, chỉ sự kiện `email.bounced`, thiếu secret thì 503). Email đơn hàng bị trả về được gắn `BOUNCED` và đơn chuyển "Cần kiểm tra"; sau khi đổi email, đơn về `PAID` rồi `FULFILLED` khi gửi xong. Cờ kiểm tra thanh toán khác không bị xoá khi đổi email.
- Admin có trang Đơn hàng (reconcile, gửi lại email, đổi email nhận hàng, resolve) và form sản phẩm digital-only (upload ảnh, PDF, nhãn "Thiếu PDF").
- Từ 30/11: sản phẩm DIGITAL luôn tính số lượng 1 mỗi đơn (giỏ FE bỏ nút +/−); sản phẩm AVAILABLE chưa có PDF bị từ chối khi checkout (PRE_ORDER vẫn bán, giao thủ công); sản phẩm có đơn đã trả tiền hoặc đơn chờ/hết hạn trong 1 ngày thì không xoá được và không gỡ được PDF (409 `PRODUCT_HAS_ORDERS`), chỉ chuyển Hết hàng hoặc thay file. Hạn chế còn lại: link tải vẫn trỏ PDF hiện tại của sản phẩm, chưa chốt phiên bản theo đơn.
- `/api/payments` (MoMo cũ) vẫn mount và trả 503.

## 4. Cloud đã áp dụng — không chạy lại

| Migration (BE `src/database/migrations/`) | Trạng thái |
| --- | --- |
| `002`–`007`, `20261106101724_newsletter_email` | Đã áp qua các runner riêng trong `scripts/`; báo cáo JSON chỉ lưu local trong BE `reports/` (không track Git) |
| `20261107101642_cms_video_uploads`, `20261107101708_cms_video_storage_policies` | Đã áp 08/11 với version remote **khác** tên file (`20261108144604`, `20261108145441`) |
| `20261123150000_store_orders` | Đã áp 24/11 |
| `20261125090000_payment_providers` | Đã áp 25/11 |
| `20261125150000_store_product_images` | Đã áp 25/11 |
| `20261125170000_store_order_phone` | Đã áp 25/11 |
| `20261126090000_public_media_objects` | Đã áp 26/11 |

Buckets Supabase: `lah-cms` (private, ảnh, 5 MiB); `lah-cms-video` (private, 50 MiB, mp4/webm); `lah-store-files` (private, 50 MB, PDF); `lah-public-media` (public, 15 MiB, png/jpeg/webp/mp4, không có policy ghi). **Từ 29/11 BE không còn ghi vào `lah-public-media` của Supabase.** File cũ được giữ để giỏ hàng cũ vẫn hiện ảnh; người dùng tự xoá qua dashboard từ 29/12.

Cloudflare (account `c6d9a3647968adccb64ed204fd75ab23`):
- DNS `leeanhhuy.com` chuyển từ GoDaddy sang Cloudflare ngày 27/11. Tên miền vẫn đăng ký ở GoDaddy; nameserver là `clarissa`/`lamar.ns.cloudflare.com`. Zone dùng gói Free; zone cũ ở GoDaddy giữ làm đường lui.
- Các bản ghi Vercel (`@`, `www`, `admin`, `api`) và Resend (`send.mail`, `rsend.mail`, DKIM, DMARC) phải luôn **DNS only (mây xám)**.
- R2 bucket `lah-public-media` (APAC): custom domain `media.leeanhhuy.com` (bản ghi proxied duy nhất, TLS ≥ 1.2), r2.dev tắt. BE ghi bằng token R2 "Object Read & Write" chỉ cho bucket này. Đổi token: tạo token mới, thay env trên Vercel, redeploy, rồi xoá token cũ.

Không `db push`/reset, không áp lại chỉ vì version khác tên file. Các lệnh chạm cloud (`npm run db:public-media`, `npm run media:reconcile`, runner `--apply`) chỉ người dùng chạy. Trên PowerShell 5.1, dùng `node scripts/<runner>.cjs --apply` thay cho `npm run … -- --apply`.

## 5. Việc đang mở

1. **Redesign Public FE** (mở 27/11, chưa có spec). Hướng thiết kế mới chưa chốt. Spec đặt tại FE `docs/superpowers/specs/<ngày>-landing-redesign-design.md` và cần người dùng duyệt trước khi code. Cho tới khi spec được duyệt, FE `docs/LAH_DESIGN_SYSTEM.md` mô tả thiết kế **đang chạy** (baseline).
   - Được đổi theo spec đã duyệt: phần nhìn (font, màu, layout, hero, nav, motion).
   - Luôn giữ: dữ liệu thật, không fallback; contract API/checkout/cart; H1 cho trình đọc màn hình, bàn phím, focus; reduced motion; các guard video; lazy-load nhánh commerce. Không đụng Admin UI.
2. **Teaser video**: đã có teaser Published mới (MP4 ~6,6 MB), phục vụ từ R2 và phát được trên trang chủ (kiểm 29/11). Chưa kiểm trên thiết bị iOS/Android thật.
3. **VietQR**: chờ credentials sandbox, chưa đủ `VIETQR_*` trên Production. Còn thiếu logo VietQR chính thức. Xoá scaffold MoMo (`/api/payments`) đã được duyệt nhưng chưa làm.
4. **Checkout chưa kiểm**: lưu QR trên điện thoại thật; đơn thật có SĐT.
5. **Thông báo quyền riêng tư/cookie**: tạm dừng chờ thông tin từ người dùng. Spec nháp nằm ở FE `docs/superpowers/specs/2026-11-27-privacy-cookie-notice-design.md` (chưa commit, chưa duyệt).
6. **Supabase egress**: tháng 11 Cached Egress vượt quota (~130%). Hết grace period ngày 19/12/2026; nếu còn vượt, Supabase có thể trả 402 cho mọi request. Từ 29/11, media công khai đã chuyển sang R2, nên Cached Egress không còn tăng theo lượt xem. Cần theo dõi Supabase → Usage trong chu kỳ từ 30/11.
7. **Sau chuyển R2**:
   - Người dùng xoá khoá R2 khỏi `.env` local.
   - Từ 29/12, xoá file trong bucket Supabase `lah-public-media`.
   - PR FE nhỏ: preconnect tới `VITE_MEDIA_ORIGIN` (plan BE `docs/superpowers/plans/2026-11-29-public-media-r2.md`, Task 4).
   - Ảnh hoặc video đã Unpublish có thể còn trên cache Cloudflare tới 7 ngày (chưa có purge).

## 6. Kiểm thử gần nhất và giới hạn

- Kết quả local/fixture ngày 26/11: BE `730d684` `npm test` 83 pass/0 fail (92 skip vì cần DB), `npm run test:db` 159/159; Admin 54/54 + build; FE build + 56/56, resource-build 5/5.
- Kết quả local ngày 29/11 (BE PR #49, R2): `npm test` 90 pass/0 fail, `npm run test:db` 161/161.
- Kết quả local ngày 09/12 (redesign Admin): Admin `npm test` 59/59 + build; BE `baseline`/`cms`/`newsletter` (import `adminApiCore`) 38/38. QA harness dữ liệu giả 9 trang × 5 viewport; QA Production với session thật ở 375/1024/1280/1440px (chỉ đọc).
- Kết quả local ngày 08/12 (đợt sửa email đơn hàng): BE `npm test` 93/0, `npm run test:db` 169/169; Admin 55/55 + build; FE 68/68 + build, resource-build 5/5.
- Production đã kiểm:
  - Ngày 29/11 (sau deploy `cecefb3`): `/api/news|music|videos|products` trả URL `media.leeanhhuy.com`, không còn URL Supabase. Lần đọc thứ hai `cf-cache-status: HIT`; MP4 Range trả 206; teaser phát trên trang chủ.
  - `media:reconcile` sau deploy: added 0, failed 0.
  - Ngày 09/12: Admin đọc `/api/products` lỗi CORS khi trình duyệt đã mở website (Chrome dùng lại cache có `Access-Control-Allow-Origin` của website). Đã sửa ở Admin (PR #34, thêm tham số `_` khi đọc danh sách) và xác nhận trên Production.
  - Ngày 08/12: webhook Resend trả 401 khi sai chữ ký. Người dùng thử trên đơn test LAH33DSYXVULG: đổi email sang `bounced@resend.dev` → Resend báo bounce → đơn bị gắn cờ (log `store_email_bounced: flagged`) → đổi sang email thật → gửi lại thành công, đơn về FULFILLED, chỉ link mới còn hiệu lực.
  - Trước đó: webhook SePay trả 401 khi sai chữ ký; đơn SePay thật thành công.
- Chưa kiểm: nén/upload teaser thật trên Production; thiết bị iOS/Android thật cho video; VietQR sandbox.
- Kết quả local/fixture không thay thế nghiệm thu Production. `/health` và `/ready` không chứng minh nghiệp vụ.
