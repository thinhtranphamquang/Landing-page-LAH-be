# LAH — Nhật ký bàn giao liên repo 04–26/11/2026 (lưu trữ, không cập nhật)

> **Đây là bản lưu trữ đã đóng băng** của `docs/PROJECT_HANDOFF.md` trước ngày 27/11/2026, khi file đó còn được ghi nối tiếp theo từng đợt. Nhiều mục bên dưới ghi "chưa merge", "chưa áp cloud", "503" và đã bị thay thế. **Hiện trạng chỉ nằm ở [`../PROJECT_HANDOFF.md`](../PROJECT_HANDOFF.md).** Dùng file này để tra lý do, SHA và bằng chứng của một đợt cũ; không làm lại việc chỉ vì ghi chú ở đây. File giống hệt nhau trong cả ba repo và không cần sửa nữa.

File này và `NEW_DEVICE_SETUP.md` có bản giống nhau trong cả ba repo để clone một repo vẫn có context chung. Khi thay đổi contract/trạng thái chung, cập nhật ba bản trong cùng đợt bàn giao và ghi rõ phần chưa xác minh. Tài liệu repo chỉ phụ thuộc file đã track; không yêu cầu lịch sử chat hoặc file trên máy cũ.

## Cập nhật 26/11/2026 — tối ưu tải media: bucket public `lah-public-media` (nhánh `claude/media-performance`, chưa merge, chưa rollout)

Quy định "media chỉ private + signed redirect" được người dùng thay đổi có chủ đích cho **media Published và ảnh sản phẩm**: BE (service role) đồng bộ chúng sang bucket **public** `lah-public-media` và API công khai trả URL CDN `…/storage/v1/object/public/lah-public-media/<name>`. Draft không bao giờ vào bucket; DB chỉ lưu đường dẫn `/api/...`; route cũ `/api/media|video-media` vẫn là fallback và dành cho Admin. Chi tiết, rollout và giới hạn: BE `docs/PERFORMANCE_2026-11-25.md`; spec/plan trong BE `docs/superpowers/`.

- **Code (nhánh `claude/media-performance`, mỗi repo; đã merge 26/11)**: BE `730d684` (26/11: reconcile upload lại object bị mất khỏi bucket + ngân sách 45 giây trong cron; trên `41c8da6` fix review tổng và `da29cd0`), Admin `7645c5f`, FE `f194edc`. Admin nén teaser trong trình duyệt (Mediabunny `1.65.2`, MP4 H.264 faststart không audio, 10–20 giây, ≤ 15 MiB, cần Chrome/Edge); BE chốt chặn ticket/`complete` (MP4, ≤ 15 MiB, 10–20,5 giây, `moov` trước `mdat`); bảng `public_media_objects` + đồng bộ sau khi lưu (kiểm tra kích thước/MIME trước khi tải) + reconcile hằng ngày so với bảng và danh sách object thật trong bucket (kết quả có `failed`, `pending`); FE preconnect tới origin `VITE_SUPABASE_URL`.
- **Rollout (người dùng, đúng thứ tự)**: (1) release Admin; (2) tạo bucket `lah-public-media` public, 15 MiB, MIME `image/png, image/jpeg, image/webp, video/mp4`, không policy ghi; (3) trong thư mục BE: `npm run db:public-media` (audit) rồi `node scripts/public-media-migrate.cjs --apply` (không dùng `npm run … -- --apply` trên PowerShell 5.1: `--` bị nuốt, chỉ chạy lại audit); (4) release BE (cần `SUPABASE_SERVICE_ROLE_KEY` đã có); (5) `npm run media:reconcile` một lần (chạy local cần `SUPABASE_SERVICE_ROLE_KEY` trong `.env` BE local; tự build; phải thấy `enabled: true`, `failed: 0`, nếu không lệnh thoát mã lỗi) hoặc chờ cron `0 2 * * *` = 02:00 UTC (09:00 giờ Việt Nam); (6) đặt `VITE_SUPABASE_URL` trên Vercel FE rồi release FE; (7) upload lại teaser 26 MB qua Admin, Save + Publish; (8) đo bằng GET: URL `…/object/public/lah-public-media/…`, `cf-cache-status: HIT` ở lần lặp. Hai lệnh script chạm cloud qua `.env`, chỉ người dùng chạy.
- **Rollback**: quay BE về bản trước nhánh thì Unpublish/xoá không còn gỡ object public và không có cron reconcile: chạy `npm run media:reconcile` từ nhánh này sau mỗi lần Unpublish, hoặc `TRUNCATE public_media_objects` **trước** rồi mới làm rỗng bucket `lah-public-media` (route fallback `/api` vẫn chạy). Nếu chỉ làm rỗng bucket mà BE mới vẫn chạy: chạy `npm run media:reconcile` để upload lại (cron hằng ngày cũng tự sửa). Chi tiết: `PERFORMANCE_2026-11-25.md` mục Rollback.
- **Kiểm thử local/fixture 25–26/11 (không phải nghiệm thu Production)**: BE `730d684`: `npm test` 83 pass/0 fail/92 DB-skip, `npm run test:db` 159/159 (cần Docker Desktop đang chạy; cổng 55432 bận thì đặt `LAH_TEST_DB_PORT` cho cả 3 lệnh trong cùng terminal); Admin 54/54 + build; FE build + 56/56, resource-build 5/5. Chưa chạy: nén/upload video thật, hai script cloud (chỉ `node --check`), Storage/CDN thật.
- **Giới hạn**: Supabase Free không purge cache, bản edge có thể sống tới 7 ngày (`max-age=604800`) sau Unpublish; egress Free 5 GB cached + 5 GB origin/tháng; Admin cần Chrome/Edge. Lỗi nhỏ hoãn: xem `PERFORMANCE_2026-11-25.md`.
- **Trạng thái rollout 26/11**: đã lên Production — Admin `main` `08de78a`, BE `release` `2273d93`, FE `release` `52e4d79` (`VITE_SUPABASE_URL` đã đặt); bucket `lah-public-media` (public) + bảng `public_media_objects` đã có; `media:reconcile` `added: 2, failed: 0, enabled: true`. Đo Production: ảnh qua CDN `HIT`, ~0,24–0,32 giây so với 0,76–1,19 giây qua `/api/media`. **Còn lại:** upload teaser mới qua Admin (video cũ đã được người dùng gỡ, `/api/videos` đang rỗng) rồi đo teaser qua CDN.

## Cập nhật 25/11/2026 (khuya) — checkout: chọn phương thức bằng ô logo, thêm SĐT (đã merge, đã lên Production)

Đã merge 25/11: BE #38 (main e0fb13d), FE #39 (main 3f9ac76), Admin #17 (main 4181dea = Admin Production READY). Lên Production qua BE #39 (`release` 02bd6d8, READY) và FE #40 (`release` bbff743). Kiểm chứng Production: `POST /api/checkout` có `phone` cùng sản phẩm không tồn tại trả 409 `CART_CHANGED` (BE cũ trả 400), không tạo đơn. FE Production phục vụ bundle mới: trang checkout thật có Contact + SĐT, không còn Refresh prices, chỉ hiện ô SePay (VietQR chưa cấu hình trên Production). Chưa thử tạo đơn thật có SĐT.

- **FE checkout** (`src/pages/CheckoutPage.jsx`, `src/styles/commerce.css`, `src/components/elements/PaymentMethodLogo.jsx`): thứ tự mới là *Contact* (email, nhập lại email, họ tên, **SĐT tùy chọn**) rồi *Payment*. Phương thức hiện dạng ô logo, kể cả khi chỉ có một phương thức, và **không chọn sẵn**. Chọn xong mới mở panel 3 bước, ô đồng ý và nút Pay. Bấm Pay khi còn lỗi thì focus vào ô lỗi đầu tiên. **Bỏ nút "Refresh prices"**: quote đã tự chạy khi vào trang và khi giỏ đổi, `POST /api/checkout` tính lại giá phía server, và `CART_CHANGED` tự quote lại; nút "Check again" khi lỗi vẫn giữ. Logo trong `src/assets/payment/`: `sepay.svg` lấy từ trang brand assets chính thức của SePay (sepay.vn/brand-assets.html, chỉ cắt viewBox sát hình), `vietqr.svg` lấy từ Wikimedia Commons `File:VietQR_Logo.svg` (CC0, bản vẽ lại; nhãn hiệu thuộc NAPAS). Đã kiểm tra cả hai file chỉ có path/g/style, không script hay link ngoài. Khi có file chính thức từ NAPAS/VietQR thì thay `vietqr.svg`. Phương thức không có logo vẫn dùng biểu tượng QR trung tính.
- **BE**: `customer.phone` tùy chọn ở `POST /api/checkout` (để trống được; chuẩn hoá về `+`? và 9–15 chữ số qua `normalisePhone` trong `order.service.ts`). Admin orders trả thêm `customerPhone`. Migration mới **`20261125170000_store_order_phone.sql`** (cột `store_order.customer_phone` cho phép null + CHECK, revoke cột cho anon/authenticated) và runner `scripts/store-order-phone-migrate.cjs` (audit chỉ đọc; `--apply` khi người dùng duyệt). **Đã áp Supabase** 25/11 ~21:51 (UTC+7), trước khi BE lên `release` (runner `--apply`, báo cáo `reports/store-order-phone-migration-2026-11-25T14-51-05-489Z.json`, sha256 976bcc1a3c96…; cột + CHECK có, anon/authenticated không truy cập được, số dòng không đổi) — **không chạy lại**. File migration không được chứa `?` vì knex `raw()` trong `setup-test-db.cjs` coi đó là placeholder.
- **Admin**: trang Đơn hàng hiện SĐT dưới email (danh sách và chi tiết) khi có.
- **Kiểm thử local 25/11**: BE `npm test` 80 pass/0 fail; `npm run test:db` 136/136 (gồm `store-order-phone-schema.test.cjs`). `tests/order-checkout.test.cjs` đã dùng đúng 30 request/phút của rate limit, nên ca HTTP "SĐT sai" được thay bằng unit test `normalisePhone`. FE build + 54/54, resource-build 3/3. Admin `npm test` 44/44 + build. Browser QA với API QA local (DB test, provider giả, cổng 3003): desktop + mobile 375px, chọn SePay, tạo đơn, QR hiện ra, DB lưu `0901234567`. Chưa xem trang admin trên trình duyệt; chưa thử trên Production.

## Cập nhật 25/11/2026 (tối) — form sản phẩm digital-only (nhánh `claude/store-product-form`, PR mở, chưa merge)

- **Trạng thái SePay sau merge**: BE #32/FE #33/Admin #15 đã merge 25/11; lên Production qua BE #33 (`release` 8888295) và FE #34 (`release` 2dcd2c6). Migration `20261125090000_payment_providers.sql` **đã áp Supabase** 25/11 (runner `scripts/payment-providers-migrate.cjs --apply`, báo cáo `reports/payment-providers-migration-2026-11-25T10-25-45-145Z.json`) — không chạy lại. Vercel BE Production đã có `SEPAY_*`, `PUBLIC_API_URL`, `CRON_SECRET`; webhook Live SePay đã tạo. Kiểm chứng Production: `/api/sepay/webhook` 401 khi sai chữ ký, `/api/internal/fulfillment-sweep` 401 khi thiếu secret, checkout vẫn 503 (`CHECKOUT_ENABLED` chưa bật — chỉ người dùng bật).
- **Admin**: form sản phẩm bỏ Hình thức giao hàng, Thông tin giao/nhận, Thông tin tình trạng, Đường dẫn riêng (store chỉ bán digital). Sản phẩm mới tự lưu `DIGITAL`, `Instant delivery`, `PDF sent by email after payment.`, link `/store/product/<slug>` (slug bỏ dấu tiếng Việt); sản phẩm cũ giữ giá trị đã có. Thêm nút **Tải ảnh từ máy** cho sản phẩm. Tải **PDF ngay khi thêm sản phẩm**: file lên kho riêng tư trước, gắn vào sản phẩm sau khi lưu; nếu bước gắn lỗi, modal mở lại chế độ sửa với nút "Gắn file PDF đã tải". Danh sách sản phẩm có nhãn **Thiếu PDF**.
- **BE**: `GET /api/admin/store-files/products` (admin, chỉ sản phẩm có PDF). `/api/media/:name` công khai thêm ảnh được **bất kỳ sản phẩm** tham chiếu (sản phẩm không có nháp). Migration mới `20261125150000_store_product_images.sql` (thay policy `lah_cms_image_read` trên `storage.objects`, thêm điều kiện `public.product.image_url`) + runner `scripts/store-product-images-migrate.cjs` (audit chỉ đọc; `--apply` khi người dùng duyệt). **Chưa áp cloud** — trước khi áp, ảnh sản phẩm tải lên vẫn 404 công khai.
- **FE**: ảnh sản phẩm dạng `/api/media/...` được ghép theo `VITE_API_URL`.
- **Kiểm thử local 25/11**: BE `npm run test:db` 135/135 (DB sạch), `npm test` 79 pass/0 fail; FE build + 52/52, resource-build 3/3; Admin `npm test` 44/44 + build. Test checkout/reconcile không còn phụ thuộc biến SePay trong `.env` máy dev. Chưa xem modal Admin trên trình duyệt (cần phiên Supabase admin thật).

## Cập nhật 25/11/2026 — SePay, phương thức thanh toán thứ hai (nhánh `claude/sepay-payment`, đã merge 25/11)

Quyết định 25/11: khách **chọn phương thức** ở checkout (VietQR, SePay; MoMo sau này). SePay dùng **chung tài khoản MB cá nhân** với VietQR và là nguồn chính cho go-live 30/11 nếu VietQR chưa duyệt. Kế hoạch: BE `docs/superpowers/plans/2026-11-25-sepay-payment.md`.

- **BE**: lớp nhà cung cấp `src/services/payments/` (VietQR bọc client cũ; SePay tự tạo QR NAPAS/EMVCo có CRC, không gọi dịch vụ ngoài); webhook `POST /api/sepay/webhook` (HMAC-SHA256 trên raw body, gắn trước `express.json()`, phản hồi `{"success": true}`); `POST /api/checkout` nhận `paymentMethod`, quote trả `paymentMethods`; đối soát theo nhà cung cấp của đơn (SePay qua `GET https://userapi.sepay.vn/v2/transactions`, cần `SEPAY_API_TOKEN`). Một lần chuyển khoản được cả hai bên báo thì bên đến sau ghi `SAME_PAYMENT`.
- **Migration mới `20261125090000_payment_providers.sql`** (runner `scripts/payment-providers-migrate.cjs`): `store_order.payment_method`, cho phép provider `SEPAY`. **Chưa áp lên Supabase** — chỉ áp khi người dùng duyệt, sau khi merge.
- **FE**: ô chọn phương thức (chỉ hiện khi bật ≥ 2), khung QR ghi tên phương thức. **Admin**: hiện phương thức đơn và nhà cung cấp giao dịch.
- **Env BE mới**: `SEPAY_WEBHOOK_SECRET`, `SEPAY_BANK_BIN` (`970422`), `SEPAY_BANK_ACCOUNT`, `SEPAY_ACCOUNT_NAME`, `SEPAY_BANK_NAME`, `SEPAY_API_TOKEN` (tuỳ chọn, toàn quyền), `SEPAY_API_BASE`.
- **SePay dashboard** (người dùng): đã liên kết MB 25/11; còn cấu hình mã thanh toán (tiền tố `LAH`, hậu tố 10 "Số và chữ"), Test mode, webhook thật trỏ `https://api.leeanhhuy.com/api/sepay/webhook`.
- **Kiểm thử local 25/11**: BE `npm run test:db` 134/134 (DB sạch), `npm test` 79 pass/0 fail; FE build + 51/51, resource-build 3/3; Admin 41/41 + build. Browser QA FE với BE local: chọn SePay → QR → webhook ký HMAC giả lập → "Payment received". Chưa thử với SePay Test mode/thật.

## Cập nhật 24/11/2026 — VietQR checkout (PR mở, chưa merge)

Quyết định 23/11: thanh toán chuyển từ MoMo sang **VietQR** (tài khoản MB), Store **chỉ bán sản phẩm số**, giao PDF qua email sau khi xác nhận tiền. Kế hoạch, ledger quyết định và lỗi nhỏ còn lại: BE `docs/superpowers/plans/2026-11-23-vietqr-payment.md` và `...-ledger.md`.

| Repo | Đã lên Production | PR đang mở (nhánh `codex/vietqr-checkout` → `main`) |
| --- | --- | --- |
| BE | Task 0 `POST /api/vietqr/api/token_generate` (BE #26 → main, #27 → `release:2e493a9`), env `VIETQR_PARTNER_*` đã đặt, trả 401 khi thiếu Basic auth | [BE #28](https://github.com/thinhtranphamquang/Landing-page-LAH-be/pull/28): đơn hàng, webhook `transaction-sync`, đối soát `check-order`, outbox email + link tải, Admin API, cron dọn email |
| FE | — | [FE #29](https://github.com/thinhtranphamquang/Landing-page-LAH-fe/pull/29): form khách, QR VietQR (`qrcode@1.5.4`), poll trạng thái |
| Admin | — | [Admin #13](https://github.com/thinhtranphamquang/Landing-page-LAH-admin/pull/13): trang Đơn hàng, file PDF/YouTube cho sản phẩm số |

- **Vẫn đóng**: `POST /api/checkout` trả 503 `CHECKOUT_NOT_READY` tới khi BE có `CHECKOUT_ENABLED=true` **và** đủ `VIETQR_*`. Chỉ người dùng bật.
- **Chưa làm trên cloud**: migration `20261123150000_store_orders.sql` (runner `scripts/store-orders-migrate.cjs`, chạy khi được duyệt), bucket private `lah-store-files` (50 MB, `application/pdf`), env `VIETQR_API_BASE/USERNAME/PASSWORD/BANK_CODE/BANK_ACCOUNT/ACCOUNT_NAME`, `PUBLIC_API_URL`, `SUPABASE_SERVICE_ROLE_KEY` (chỉ BE), `CRON_SECRET`.
- **VietQR**: link khai báo `vietqr.vn/merchant/request` trong docs trả 404; đăng ký môi trường Test qua email `sales@vietqr.vn`/`itsupport@vietqr.vn` hoặc 0922333636. Chưa có credentials sandbox.
- **Kiểm thử local 24/11** (không phải nghiệm thu Production): BE `npm run test:db` trên DB sạch và `npm test` xanh, FE build + Node tests xanh, Admin `npm test` xanh. Browser QA FE với BE local + VietQR giả lập (tạo đơn → QR → webhook → "Payment received"). Admin chưa xem trên trình duyệt (cần phiên Supabase thật).
- **Còn lại trước Golive (Task 9)**: thử sandbox VietQR (xác nhận đơn vị `transactiontime`, `referenceNumber` hai kênh, định dạng `bankaccount`), logo VietQR chính thức, xoá scaffold MoMo, nghiệm thu Golive.

## Cập nhật 23/11/2026 — trạng thái Git sau khi merge đợt tài nguyên

Fetch ngày 23/11 xác nhận người dùng đã merge toàn bộ đợt tối ưu tài nguyên và PR tài liệu bổ sung; các ghi chú “PR tài liệu bổ sung chờ merge” trong mục 19/11 bên dưới đã được thay thế.

| Repo | PR vào main (20/11) | main | PR main → release (20/11) | Production branch |
| --- | --- | --- | --- | --- |
| FE | [FE #23](https://github.com/thinhtranphamquang/Landing-page-LAH-fe/pull/23) | `d08531e` | [FE #24](https://github.com/thinhtranphamquang/Landing-page-LAH-fe/pull/24) | `release:a3e1223` |
| BE | [BE #22](https://github.com/thinhtranphamquang/Landing-page-LAH-be/pull/22) | `1f53ea6` | [BE #23](https://github.com/thinhtranphamquang/Landing-page-LAH-be/pull/23) | `release:9282231` |
| Admin | [Admin #11](https://github.com/thinhtranphamquang/Landing-page-LAH-admin/pull/11) | `ca85d56` | — (Admin main là Production) | `main:ca85d56` |

- FE và BE: tree `release` trùng `main` tại thời điểm fetch, nên Production branch đã chứa đợt tài nguyên (runtime chỉ FE) và tài liệu 19/11.
- Admin: nhánh `release` cũ (`11e38bd`, 30/06) không phải Production Branch; không dùng làm bằng chứng.
- Nhánh `codex/landing-resource-loading` đã nằm trọn trong `main` ở cả ba repo; không còn việc mở trên nhánh này.
- Đây là bằng chứng Git. Trạng thái Vercel deployment READY của các SHA trên, header cache trên Production, điện thoại thật và live upload video **chưa được kiểm tra** trong lượt 23/11. Không có thay đổi runtime, migration, cloud hay CMS trong lượt này; chỉ cập nhật hai tài liệu chung.

## Cập nhật 19/11/2026 — Production và đợt tối ưu tài nguyên tiếp theo

Người dùng đã tự merge đợt hiệu năng trước. Fetch và đối chiếu deployment trong lượt audit 19/11 xác nhận FE `main:ea54f86`, `release:35d00c7`; BE `main:6214442`, `release:b37296d`; Admin `main:d531532`. Cả ba Production READY tại lúc audit; source được fetch lại trước đợt triển khai này. FE PR19/20, BE PR18/19 và Admin PR9 đã merge. Các ghi chú “PR mở/chưa merge” phía dưới là lịch sử đã được thay thế.

Đợt tiếp theo trên `codex/landing-resource-loading` chỉ sửa runtime FE: WebP hero desktop/portrait và preload đúng route/viewport; font local có giấy phép; lazy JS/CSS cho Store/Product/Checkout/newsletter action; immutable cache cho static assets có hash. Giữ CMS đọc song song 3 collection, thiết kế, cart, consent và video guards. BE/Admin chỉ đồng bộ hai tài liệu bàn giao/setup, không sửa runtime hay migration. **Đã commit/push; người dùng đã merge FE #21, BE #20, Admin #10 trong lượt bàn giao ngày 19/11.** Kế hoạch và bằng chứng trong FE `docs/superpowers/plans/2026-11-19-resource-loading.md`, `docs/PERFORMANCE_2026-11-19.md`.

Video Production được audit vẫn là file 27,831,858 bytes; không thay file/CMS trong đợt này. Tối ưu hero/font/bundle không đồng nghĩa video dài đã nhẹ đi. Người dùng tiếp tục tự chuẩn bị clip ngắn trước upload. CMS image derivatives, aggregate API và prerendering chưa triển khai. Header cache thật cần kiểm tra trên Preview sau PR; Vite preview local không áp dụng `vercel.json`.

### PR tài nguyên đã được người dùng merge

| Repo | Commit nội dung ban đầu | PR vào main |
| --- | --- | --- |
| FE | `bae561f744bb7252cf215fec9de4606e5c07a100` | [FE #21](https://github.com/thinhtranphamquang/Landing-page-LAH-fe/pull/21) |
| BE | `8737bf185e98a9d2670aa6d4c8347cf965264e68` | [BE #20](https://github.com/thinhtranphamquang/Landing-page-LAH-be/pull/20) |
| Admin | `227e637fd5255046091f81ee30260a6866f2e23b` | [Admin #10](https://github.com/thinhtranphamquang/Landing-page-LAH-admin/pull/10) |

Ba PR từ `codex/landing-resource-loading` vào `main` đã được tài khoản `thinhtranphamquang` merge trong khi lượt kiểm tra/bàn giao vẫn chạy. Git xác nhận FE main `463f1fa`, release `a27bc24`; BE main `6e203dd`, release `8e7b27a`; Admin main `1dbe4b6`. Các SHA release này là bằng chứng Git, không thay thế kiểm tra deployment Production. Commit bàn giao sau các commit nội dung trên chỉ cập nhật tài liệu và bằng chứng HTTP Preview; phần tài liệu này được đưa vào PR bổ sung riêng, không đưa lại thay đổi runtime. Kiểm chứng trước commit: FE build + 43/43 Node tests; BE/Admin docs-only kiểm tra diff, đường dẫn/lệnh, hai file chung và credential patterns. Review độc lập và browser/A-B ở FE report ngày 19/11. Kiểm tra checks tại HEAD mới nhất trước merge; không xem build success là nghiệm thu nội dung live.

FE Preview của commit runtime `bae561f` đã kiểm tra HTTP: JS/CSS/WOFF2/WebP có hash 200 + immutable một năm, HTML/deep links 200 + revalidate, asset thiếu 404 text/plain thay vì HTML. Bằng chứng trong FE `docs/reports/PREVIEW_RESOURCE_HEADERS_2026-11-19.json`; không thay thế nghiệm thu điện thoại thật hoặc Production.

Người dùng tiếp tục review/merge PR tài liệu bổ sung bằng **Create a merge commit**. Các PR bổ sung dùng cùng nhánh `codex/landing-resource-loading` vào `main`; xem danh sách PR đang mở của từng repo để lấy HEAD mới nhất. FE/BE vẫn giữ quy trình main → release riêng; Admin main là Production. Không có migration hoặc yêu cầu đổi CMS; trợ lý không merge, bật auto-merge hay deploy Production thủ công.

## Lịch sử đợt sửa hiệu năng 18–19/11/2026 — đã merge theo snapshot phía trên

Cả ba repo ở `codex/landing-load-performance`, baseline FE `73b3260`, Admin `30c38f7`, BE `12ea71e`. Đã giảm request CMS 5→3, cache media có giới hạn sau kiểm tra Published/Ready, ETag revalidation, preload gần section/nav intent và giữ player. Admin bỏ mốc cắt; người dùng cắt clip ngoài Admin, landing lặp toàn file, kể cả bản ghi cũ. **Cần thay clip dài trước rollout FE nếu không muốn phát toàn file cũ.** Không có migration/cloud mutation. Chi tiết và kết quả 40 FE/34 Admin/59 DB tests trong [báo cáo hiệu năng](../PERFORMANCE_2026-11-18.md); mục Git/deployment cũ bên dưới là lịch sử, không mô tả deployment của đợt này.

Ngày 19/11, người dùng chọn tạo ba PR từ nhánh hiệu năng vào `main`, giữ quy trình hiện tại. Sau khi người dùng merge, FE/BE cần PR riêng `main → release`; Admin merge `main` sẽ kích hoạt Production. Dùng **Create a merge commit**, không squash/rebase. Kiểm chứng trước commit ngày 19/11: FE 40/40 + build; Admin 34/34 + build; BE `npm test` 47 pass/7 DB skip và `test:db` 59/59 không skip. Không đổi schema/cloud hoặc nội dung CMS thật.

### PR đã tạo ngày 19/11/2026

| Repo | Commit tính năng | PR vào main |
| --- | --- | --- |
| BE | `d428cc24613f579673c5ffbf100be1542247eaa2` | [BE #18](https://github.com/thinhtranphamquang/Landing-page-LAH-be/pull/18) |
| Admin | `8a6e6a6d974b11a79ae4453e7c922afea0ef564f` | [Admin #9](https://github.com/thinhtranphamquang/Landing-page-LAH-admin/pull/9) |
| FE | `f070960f65a95079f21c63a1b7a8c76a52b5420c` | [FE #19](https://github.com/thinhtranphamquang/Landing-page-LAH-fe/pull/19) |

Đã push ba nhánh; PR mở để người dùng review/merge, chưa merge Production. Commit cập nhật tài liệu sau commit tính năng chỉ bổ sung liên kết bàn giao. Kiểm tra check/Preview tại HEAD mới nhất của từng PR trước khi merge; không lấy kết quả deployment 08/11 làm bằng chứng cho đợt này. Sau khi người dùng merge vào main, tạo PR main → release riêng cho BE/FE. Admin main là Production. Không bật auto-merge.

## 1. Phạm vi và quyết định đã chốt

- Mục tiêu hoàn tất trước **02/12/2026**; go-live đề xuất 30/11, dự phòng 01/12. Đây là mục tiêu, chưa phải nghiệm thu.
- Ba repo độc lập dưới owner GitHub `thinhtranphamquang`: `Landing-page-LAH-fe` (public), `Landing-page-LAH-admin` (quản trị), `Landing-page-LAH-be` (API/DB). Không stage repo con từ thư mục cha.
- Cả ba chạy trên Vercel. FE: `www.leeanhhuy.com` (apex chuyển hướng), Admin: `admin.leeanhhuy.com`, API: `api.leeanhhuy.com`. Production Branch **FE/BE: release; Admin: main**. Merge FE/BE vào main chỉ tạo Preview.
- FE/Admin React/Vite, CSS thủ công, Raleway và lime/off-white/ink. Không chuyển framework, thêm UI library hoặc mở lại public TOUR/GALLERY/PROFILE nếu người dùng chưa yêu cầu. Admin đã được duyệt, giữ thiết kế hiện tại.
- Bán digital + physical, giá nguyên VND; MoMo được chọn; digital dự kiến PDF qua email, có thể kèm YouTube; physical chỉ Việt Nam, phí ship chưa chốt. Không suy ra thanh toán đã hoạt động.
- Supabase PostgreSQL/Auth/Storage, project `lfnaagqmelgibnghkhjr`, Sydney. Resend gửi xác nhận newsletter, domain `mail.leeanhhuy.com` đã Verified. Không cần hỏi lại lựa chọn provider.

## 2. Git và deployment đã kiểm chứng

Fetch ngày 08/11 xác nhận các PR tính năng đã merge:

| Repo | Source tính năng | main | Production branch | Bằng chứng |
| --- | --- | --- | --- | --- |
| FE | `7a0c5ae` | `2bb6080` (PR15) | `release:4510440` (PR16) | Vercel READY và alias đúng SHA đã kiểm tra trong lượt cấu hình video 08/11 |
| Admin | `8b32d69` | `884c74f` (PR7) | `main` | Git đã xác nhận merge; chưa xác minh deployment của SHA này trong lượt tài liệu |
| BE | `b5f2341` | `36b9c5a` (PR12) | `release:2c08223` (PR13) | Vercel READY, alias đúng SHA, `/ready` 200 trong lượt cấu hình video 08/11 |

Đây là baseline trước PR tài liệu `codex/docs-device-handoff`, không dùng các SHA này để reset phiên mới. Luôn fetch, xem status/diff và đối chiếu commit mới. Không cần merge lại PR tính năng trên.

Người dùng tự merge. Khi có thay đổi liên repo: backend/schema/storage trước, Admin sau, FE sau cùng. Dùng **Create a merge commit**, không squash/rebase; FE/BE cần main → release nếu muốn đưa thay đổi lên Production. Đợt bàn giao này chỉ tài liệu, không yêu cầu migration hay deploy thủ công.

## 3. Hành vi hiện hành

### Public landing và nội dung

- Tên trang/tiêu đề lớn: **Lee Anh Huy**; site name metadata: **Lee Anh Huy OFFICIAL SITE**. Logo LAH giữ nguyên; Google quyết định thời điểm cập nhật kết quả tìm kiếm.
- Hero chỉ hiện ảnh/logo/navigation; bỏ tên, OFFICIAL SITE và Explore khỏi phần nhìn thấy, giữ H1 hỗ trợ accessibility. Nav NEWS/MUSIC/VIDEO/NEWSLETTER/STORE.
- Desktop snap 240 ms + release delay 80 ms khi section vừa viewport; mobile/nội dung dài cuộn tự nhiên, tôn trọng reduced motion.
- NEWS hỗn hợp tối đa 10 slide, ảnh contain. MUSIC giới thiệu từng release; `streamUrl`, `youtubeUrl`, `shopUrl` độc lập, không suy ra MV từ link nghe.
- Public CMS chỉ Published. Empty/loading/error là dữ liệu thật; không dựng sample hoặc đổi lỗi API thành danh sách rỗng thành công. Draft không public.

### Video nền và Admin

- Native MP4/WebM muted, loop toàn bộ file đã cắt sẵn; FE bỏ qua mốc legacy; không iframe YouTube nền, không nút Pause background. Play mở full YouTube riêng. View More/trang danh sách video chưa làm.
- Admin upload tối đa 50 MiB, nguồn 1–1,800 giây. Tự cắt trước upload; Admin chỉ preview toàn clip, upload, lưu/xuất bản. Không chọn mốc/default 15 giây; khi lưu hai field legacy về null. Chỉ đổi link YouTube không tự đổi file nền.
- TUS upload trực tiếp tới private Storage bằng ticket backend, chunk 6 MiB, progress/cancel/retry. Backend kiểm tra người upload, size/MIME/header trước khi registry Ready. Duration do browser khai báo, chưa có server ffprobe.
- Không cắt/nén/transcode file; chưa cleanup media hay resume sau reload. Upload không tự lưu/xuất bản bản ghi. Public signed read 60 giây, Admin preview 15 phút; unpublish chặn request cấp mới; bytes/link đã cấp chịu TTL Storage/CDN, không bảo đảm thu hồi tức thì.
- Thiếu/lỗi clip hoặc reduced motion dùng poster; offscreen/tab ẩn/modal dừng nền. Clip QA trên máy cũ không được đưa lên CMS Production.

### Auth, CMS, newsletter và store

- Admin đăng nhập Supabase thật, backend `/api/auth/me` kiểm tra `app_metadata.role=admin`. Không demo login/localStorage flag/user_metadata cấp quyền. Không có allowlist email hardcode.
- NEWS/MUSIC/VIDEO CRUD qua protected API, Draft/Published; ảnh private `lah-cms`. Store CRUD server; newsletter danh sách server chỉ đọc. Home/Gallery/Profile còn local draft; Tour có mapping `/tour` nhưng backend chưa mount route, không coi là đã hoạt động.
- 401/403 đóng quyền Admin. Recheck mạng/5xx giữ editor đã xác minh và báo lỗi; không cấp quyền cho phiên chưa xác minh. Backend vẫn guard từng request.
- Newsletter Pending → email Resend → explicit POST confirm → Active; POST unsubscribe → Unsubscribed. GET không đổi consent. Vercel Queue xử lý outbox, Node standalone có worker riêng. Cloud gửi/xác nhận đã được kiểm chứng 06/11; không campaign, bounce/complaint flow hoặc tự reactivate Unsubscribed.
- Store giá VND, `delivery_type` DIGITAL/PHYSICAL, AVAILABLE/PRE_ORDER/SOLD_OUT. Quote tính lại giá từ DB; physical/mixed có phí ship/total null. Checkout VietQR digital-only có trong PR 24/11 (xem đầu file) nhưng vẫn trả 503 CHECKOUT_NOT_READY tới khi bật `CHECKOUT_ENABLED`; MoMo/IPN cũ trả 503. PDF đã bán nằm ở bucket private `lah-store-files`, chỉ giao qua link email có hạn.

## 4. Storage/migration đã áp dụng — không chạy lại theo tên timestamp

Ngày 08/11 đã tạo **private `lah-cms-video`**, giới hạn **52,428,800 bytes**, MIME **video/mp4, video/webm**. Bucket ảnh `lah-cms` vẫn private, 5 MiB, PNG/JPEG/WebP.

| File backend | Remote migration version / name |
| --- | --- |
| `20261107101642_cms_video_uploads.sql` | `20261108144604` / `cms_video_uploads` |
| `20261107101708_cms_video_storage_policies.sql` | `20261108145441` / `cms_video_storage_policies` |

Timestamp remote do MCP cấp khác filename local. Đối chiếu tên/nội dung/schema/history trước mọi thao tác; **không chạy lại chỉ vì version khác**. Những migration cũ có targeted runner riêng, ledger MCP không mô tả đầy đủ lịch sử; không dùng `supabase db push/reset` mù.

Registry bật RLS, anon/authenticated không quyền table/column, Data API GET 401. Storage INSERT chỉ admin app_metadata, SELECT admin hoặc Published reference; không UPDATE/DELETE. Snapshot lúc cấu hình: CMS 3 records, Storage 6 objects, bucket video 0 files. Đây không phải số lượng hiện tại được bảo đảm.

Bằng chứng đã track tại backend `docs/reports/LAH_VIDEO_STORAGE_SETUP_2026-11-08.json`; contract/runbook tại backend `docs/VIDEO_BACKGROUND_UPLOAD.md`. Chỉ tạo bucket bằng Storage Dashboard/API, không SQL ghi trực tiếp Storage metadata. Không đổi quyền rộng để chữa lỗi auth/upload.

## 5. Bằng chứng kiểm thử và phần còn thiếu

- Trước đóng gói tính năng: FE build + 39 tests; Admin build + 35 tests; BE build + 59/59 PostgreSQL integration tests. Browser 13/13 luồng chính + 5/5 upload edge. Các con số có phạm vi/ngày, không phải kết quả chạy lại ở phiên mới.
- PostgreSQL QA thật local; Auth/Storage của video QA là fixture. Browser scripts/clip/log trong `output/playwright` bị ignore, không có trong clone. Các unit/integration tests đã track vẫn chạy được theo `NEW_DEVICE_SETUP.md`.
- Cloud bucket/policy/ACL và FE/BE deployment đã kiểm tra riêng; **chưa nghiệm thu upload/save/reload/publish/loop/full Play/unpublish bằng video thật trên Production**. Cần xác minh Admin READY đúng commit trước bước này, dùng nội dung được người dùng cho phép.
- Admin còn advisory bundle >500 kB; chưa kiểm tra video trên thiết bị iOS/Android thật. HTTP `/health` hoặc `/ready` không chứng minh schema/nghiệp vụ/thanh toán đầy đủ.
- Các việc tiếp theo phải theo yêu cầu người dùng: nghiệm thu video, dữ liệu CMS thật, nghiệp vụ payment/order/fulfillment và phí ship. Đây không phải lệnh triển khai tự động toàn bộ backlog.

## 6. Nối tiếp phiên khác

Mở `NEW_DEVICE_SETUP.md`. Không cần file root từ máy cũ để nắm trạng thái hiện hành. Nếu có `LAH_PROJECT_HANDOFF_2026-11-04.md` ở workspace cũ, đó là lịch sử bổ sung đến mục 45 và các cập nhật sau; các quyết định cũ “chưa commit/PR/chưa apply” đã được thay thế theo snapshot trên. Không phục hồi demo auth, fallback mẫu, YouTube background hoặc thanh toán mock theo tài liệu lịch sử.

Cuối mỗi công việc đáng kể, ghi ngày, source SHA, thay đổi, kiểm chứng, giới hạn và bước còn lại vào docs đã track. Không lưu secret, signed URL, dữ liệu người dùng, PID hoặc đường dẫn tuyệt đối của máy cũ làm điều kiện khởi động.
