# Changelog — LAH Backend

## 2026-12-21 — Sắp xếp lại cấu trúc thư mục

- Thêm `src/database/migrations/README.md`: thứ tự áp dụng, runner tương ứng, lý do tên file lẫn số/timestamp. Không đổi tên migration đã áp.
- Chuyển `sample_data.sql` (không runner/test nào dùng) sang `src/database/seeds/`.
- Chuyển báo cáo theo ngày (`LAH_CHANGES_2026-11-06`, `PERFORMANCE_2026-11-18`, `PERFORMANCE_2026-11-25`) vào `docs/history/`, sửa link. Đồng bộ handoff/hướng dẫn máy mới với FE (`npm test`, `docs/LAH_DESIGN_SYSTEM.md`).
- Kiểm tra: link Markdown tương đối đều hợp lệ; `npm test` 93/0 (103 test DB bỏ qua, không đổi schema/route). Chưa deploy.
## 2026-12-21 — Gỡ thông tin vận hành khỏi repo public

- Bỏ track `reports/*.json` và `docs/reports/*.json` (báo cáo migration chụp từ cloud: project ref, ACL bảng); file vẫn giữ local, thêm `/reports/` và `/docs/reports/` vào `.gitignore`. Version migration remote vẫn ghi trong handoff mục 4.
- Bỏ email tài khoản admin khỏi `docs/DEVELOPMENT_NOTES.md`; sửa link tới báo cáo trong PROJECT_CONTEXT, VIDEO_BACKGROUND_UPLOAD, handoff.
- Chỉ đổi tài liệu và file theo dõi; không chạy lại test ứng dụng.
## 2026-12-21 — Dọn code chết và file thừa

- Xoá `src/constants.ts` (template email của dự án khác, không ai import), `src/entities/category.entity.ts` (rỗng), `payment.controller.ts` + `payment.service.ts` (scaffold MoMo không còn mount). `/api/payments/momo` và `/momo/ipn` vẫn trả 503 qua `payment.route.ts`.
- Xoá `legacy/` (scaffold account/personnel không thuộc LAH; còn trong lịch sử Git), `startMock.sh`/`stopMock.sh`/`docker-compose.yml` và script `startMock`/`stopMock` (thay bằng `db:test:*`), `.eslintrc.json` (không có eslint). Giữ `public/.gitkeep`: project Vercel dùng `public/` làm Output Directory, thiếu thư mục này thì build lỗi `STATIC_BUILD_NO_OUT_DIR`. Cập nhật AGENTS, PROJECT_CONTEXT, DEVELOPMENT_NOTES, `.vercelignore`.
- Kiểm tra: `npm test` 93/0 (103 test DB bỏ qua vì không chạy Postgres local; thay đổi không đụng route ghi/DB). Không đổi hành vi runtime. Chưa deploy.

## 2026-12-08 — Khôi phục email giao hàng sai/bị trả về

- `POST /api/admin/orders/:id/customer-email` (requireAdmin): đổi email nhận hàng của đơn đã thanh toán kèm ghi chú bắt buộc; vô hiệu mọi link tải đang còn hạn (địa chỉ cũ có thể là của người khác), xếp email giao hàng mới; từ chối khi đang có email Pending. Đơn bị cờ `EMAIL_BOUNCED` trở về `PAID` rồi thành `FULFILLED` khi gửi xong; cờ kiểm tra thanh toán khác giữ nguyên. Ghi audit (email đã che) vào `review_reason`.
- `POST /api/resend/webhook` (mount trước `express.json()`, chữ ký Svix, env `RESEND_WEBHOOK_SECRET`, thiếu thì 503): sự kiện `email.bounced` của email đơn hàng gắn `error_code=BOUNCED` và chuyển đơn sang `NEEDS_REVIEW` nếu người nhận vẫn là email hiện tại. Không cần migration.
- Kiểm tra: `npm run build`, `npm test` 93/0, `npm run test:db` 169/169 (file test mới `order-email-recovery`). Đã lên Production 08/12 (`release` `f506db1`, PR #60 → #61); người dùng đã tạo webhook Resend (`email.bounced`), đặt `RESEND_WEBHOOK_SECRET` và thử bounce thành công trên đơn test.

## 2026-12-01 — Giữ cờ NEEDS_REVIEW khi gửi email đơn hàng (M4)

- `dispatchFulfillmentEmail`: sau khi gửi email chỉ chuyển đơn `PAID` → `FULFILLED`. Đơn `NEEDS_REVIEW` (ví dụ khách chuyển tiền hai lần) giữ nguyên trạng thái và `review_reason`, chỉ ghi `fulfilled_at`; Admin chấp nhận `PAID` thì vẫn về `FULFILLED` như cũ.
- `recordPayment`: kiểm tra "cùng một khoản từ nguồn khác" (`SAME_PAYMENT`) áp dụng cả cho đơn `NEEDS_REVIEW` đã có `paid_at`, để webhook báo trễ khoản đầu tiên không bị tính là lần trả thứ ba (Codex review phát hiện).
- Kiểm tra: `npm run build`, `npm test` 91/0, `npm run test:db` 169/169 (Postgres local, 2 test mới). Chưa deploy.

## 2026-12-01 — Email đơn hàng trỏ về email hỗ trợ

- `buildFulfillmentEmail` (`src/services/orderFulfillment.service.ts`): đặt `reply_to` = email hỗ trợ đã công khai (`STORE_SUPPORT_EMAIL`), thêm dòng hướng dẫn liên hệ trong 7 ngày kèm mã đơn và link `https://www.leeanhhuy.com/refund-policy`. `EmailPayload` có trường tùy chọn `reply_to`. Email đã chuẩn bị trước đó (payload đã lưu) không đổi.
- Kiểm tra: `npm run build`, `npm test` 91/0 (98 skip, test mới cho `reply_to` và nội dung). `test:db` chưa chạy lại vì Docker không chạy; thay đổi chỉ ở template email. Chưa deploy.

## 2026-11-30 — Store: tính PDF một lần, chặn bán thiếu PDF, giữ sản phẩm đã bán

- `priceCart` (`src/services/checkoutPricing.service.ts`): gộp dòng trùng `productId`; sản phẩm DIGITAL luôn tính số lượng 1 (trước đây khách có thể trả ×99 mà chỉ nhận 1 link). Sản phẩm DIGITAL đang AVAILABLE mà chưa có `product_digital_asset.file_path` trả 409 `CART_CHANGED` ở quote và tạo đơn; PRE_ORDER vẫn bán (giao thủ công). Đọc sản phẩm có `FOR SHARE OF p`.
- `DELETE /api/products/:id` và `PUT /api/admin/store-files/products/:id` với `fileName: null`: trả 409 `PRODUCT_HAS_ORDERS` khi sản phẩm nằm trong đơn đã trả tiền hoặc đơn `PENDING_PAYMENT`/`EXPIRED` tạo trong 1 ngày; khoá dòng sản phẩm `FOR UPDATE`. Chỉ chặn gỡ khi đang có PDF, nên PRE_ORDER không PDF vẫn sửa được link YouTube. Thay PDF mới vẫn được.
- Hạn chế: link tải vẫn trỏ PDF hiện tại của sản phẩm (chưa chốt phiên bản theo đơn); đơn có món giao thủ công vẫn tự thành FULFILLED sau khi gửi email.
- Codex viết phần lớn test DB và review lần hai; Claude sửa theo review (đơn chưa trả tiền gần đây, khoá dòng, PRE_ORDER không PDF). Kiểm tra: `npm run build`, `npm test` 90/0 (98 skip), `npm run test:db` 166/166 (Postgres local). Chưa deploy.

## 2026-11-30 — Quy tắc commit

- `AGENTS.md`: thêm quy tắc Conventional Commits và yêu cầu mọi nội dung đưa lên GitHub (commit, tên nhánh, PR, comment review) viết bằng tiếng Anh; tài liệu trong repo vẫn tiếng Việt. Quy tắc giống nhau ở ba repo.
- Chỉ tài liệu: không đổi runtime. Kiểm tra diff và secret; không chạy lại app suites.

## 2026-11-29 — Public media sang Cloudflare R2 (PR #49, Production `release` `cecefb3`)

- `src/utils/r2.util.ts` mới (API S3 của R2 qua `aws4fetch` 1.0.20, không retry, lỗi chỉ mang HTTP status). `publicMedia.service.ts` ghi, xoá và list trên R2 thay cho bucket public Supabase; URL công khai là `${PUBLIC_MEDIA_BASE_URL}/<name>`; URL Supabase cũ vẫn được chuẩn hoá về `/api/...`. Service tắt nếu thiếu `R2_*` hoặc `PUBLIC_MEDIA_BASE_URL`; khi đó Preview/local không ghi bucket thật.
- Hạ tầng (qua Cloudflare API): bucket R2 `lah-public-media` (APAC), custom domain `media.leeanhhuy.com` (TLS ≥ 1.2), r2.dev tắt.
- Test: `npm test` 90/0 và `npm run test:db` 161/161 (Postgres local). Cutover 29/11: backfill R2 (added 3), deploy, reconcile lại (added 0, failed 0); Production trả URL `media.leeanhhuy.com`, teaser phát được.

## 2026-11-27 — Dọn docs lỗi thời (P1)

- `docs/NEW_DEVICE_SETUP.md` (giống nhau ở ba repo): bỏ SHA lịch sử, nhắc `CLAUDE.md`/`docs/history/`, thêm nhóm env checkout/media.
- Cập nhật `PROJECT_CONTEXT.md` (bảng API checkout/SePay/media CDN, bỏ ghi chú "chưa áp cloud") và `README.md` (phạm vi hiện tại; mục 06/11 và MoMo đánh dấu lịch sử). Xoá `export_tree.txt`, `export_tree.txt~` lỗi thời.
- Chỉ tài liệu/tệp không dùng ở runtime. Kiểm tra link/path, file chung và secret; không chạy lại app suites.

## 2026-11-27 — Cấu trúc docs cho agent

- `docs/PROJECT_HANDOFF.md` viết lại thành snapshot hiện trạng (ghi đè, không ghi nối tiếp); nhật ký cũ chuyển sang `docs/history/PROJECT_HANDOFF_LOG_2026-11.md` (thêm ghi chú lưu trữ, đóng băng, giống nhau ở ba repo).
- Thêm `CLAUDE.md` track trong repo, chỉ nạp `@AGENTS.md`; thêm quy tắc cập nhật handoff vào AGENTS. Sửa dòng checkout lỗi thời trong AGENTS.
- Chỉ tài liệu: không đổi runtime, env, cloud hay CMS. Kiểm tra link/path, đồng nhất file chung và secret; không chạy lại app suites.

## 2026-11-08 — Bàn giao dự án và thiết lập máy mới

- Bổ sung/cập nhật AGENTS, PROJECT_CONTEXT, docs/PROJECT_HANDOFF và docs/NEW_DEVICE_SETUP để phiên mới có đủ context ngay trong Git, không phụ thuộc lịch sử chat/file root máy cũ.
- Đồng bộ trạng thái tính năng đã merge, Storage/migration đã áp dụng và giới hạn nghiệm thu video Production; chỉnh mô tả scaffold/API/auth lỗi thời. Các mục cũ bên dưới là lịch sử theo ngày, không phải yêu cầu chạy lại migration/merge.
- Chỉ tài liệu: không đổi runtime, secrets, dữ liệu CMS hoặc cấu hình cloud. Kiểm tra diff/link/path/scripts và dữ liệu nhạy cảm; không chạy lại app suites. Git merge không thay thế live video acceptance.

Ghi nhận theo ngày Asia/Bangkok (UTC+7). Bằng chứng mới không thay thế lịch sử kiểm thử cũ.

## 2026-11-08 — Chuẩn bị PR upload video nền

- Người dùng đã duyệt thử local và yêu cầu commit/push/tạo PR. Nhánh `codex/video-background-upload` được chuẩn bị từ main hiện hành; chưa merge hoặc triển khai Production.
- Bộ kiểm thử gần nhất: backend 59/59 với PostgreSQL local, browser 13/13 + 5/5 với Auth/Storage giả lập. Lượt đóng gói PR chỉ đổi tài liệu, không đổi runtime sau kiểm thử.
- Trước khi triển khai Admin: tạo bucket private `lah-cms-video`, áp dụng hai migration mới và release backend. Merge Git không tự thực hiện cấu hình Storage/migration; hướng dẫn tại `docs/VIDEO_BACKGROUND_UPLOAD.md`.

## Unreleased — 2026-11-07 — Upload video nền và chọn đoạn lặp

- Thêm upload ticket TUS trực tiếp đến bucket private `lah-cms-video`, xác minh file trước khi cho CMS sử dụng; MP4/WebM tối đa 50 MiB. API quản trị giữ `requireAdmin`, registry có RLS và không mở Data API.
- Lưu `teaserStartSeconds`/`teaserEndSeconds` trong JSONB, kiểm tra đoạn 1–60 giây và thời lượng đã khai báo. Public chỉ cấp link đọc ngắn hạn cho video Published; không truyền file lớn qua Vercel.
- Hai migration mới chỉ được kiểm thử local. Chưa tạo bucket, áp dụng migration hoặc thay đổi dữ liệu cloud; chưa commit/PR/deploy theo yêu cầu người dùng.
- Build + 59/59 kiểm thử PostgreSQL local đạt; browser luồng chính 13/13 và upload edge 5/5 đạt với Auth/Storage giả lập. Xem [hướng dẫn cấu hình và giới hạn](docs/VIDEO_BACKGROUND_UPLOAD.md).

## 2026-11-07 — Contract link âm nhạc và preview video

- Music nhận `youtubeUrl` tùy chọn, lưu trong JSONB CMS, độc lập `streamUrl`/`shopUrl`; hỗ trợ xóa giá trị và bản ghi cũ chưa có trường này.
- Chuẩn hóa kiểm tra URL video YouTube cụ thể cho Music/Video; teaser tùy chọn chỉ nhận URL file MP4/WebM, cho phép query string. Không coi URL trang YouTube là clip trực tiếp.
- Giữ requireAdmin, Draft/Published và policy media; không migration hoặc chỉnh dữ liệu Production.
- `npm run test:db` build + 56/56 PASS với PostgreSQL local, gồm lưu/đọc/sửa/xóa link, URL sai và teaser. Browser QA dùng DB local/Auth fixture; không gửi email hoặc chạy worker Production.
- Release backend trước Admin mới để whitelist nhận `youtubeUrl`; FE thiếu trường sẽ ẩn View More. Bản sửa được chuẩn bị cho PR theo yêu cầu commit/push ngày 07/11; chưa merge/deploy Production.

## 2026-11-06 — Khôi phục lockfile sau merge release

- Kiểm tra sau PR #7 phát hiện `package-lock.json` trên main/release không parse được JSON (dòng 2016), kèm metadata dependency bị trộn giữa các package.
- Khôi phục nguyên lockfile từ commit đã kiểm chứng `4f55274`; dependencies/devDependencies khớp package.json hiện tại, giữ `@vercel/queue` 0.11.0.
- `npm ci --dry-run --ignore-scripts --no-audit --no-fund` và `npm run build` đạt. Không nâng phiên bản, sửa runtime hoặc ghi dữ liệu Production.
- FE/BE release và Admin main đã có deployment READY; các domain đúng deployment sau merge, API /ready/CMS và deep links đều 200.

## 2026-11-06 — Sửa Vercel production và worker newsletter

- Production kết nối Supabase transaction pooler bằng TLS có xác minh CA; pool tối đa 3 connection/function.
- CORS exact allowlist, trim cấu hình, origin không được phép trả 403 thay vì lỗi 500.
- Tách HTTP/Queue thành Vercel Functions, đóng gói CA, chạy cùng region Sydney với DB.
- Vercel Queue chỉ mang job UUID; DB vẫn giữ payload private, lease/backoff/idempotency và giới hạn 6 lần/23 giờ.
- Signup rollback nếu publish queue thất bại; consumer xử lý race trước commit, duplicate và orphan an toàn.
- Không khởi động polling interval trên Vercel; standalone Node vẫn dùng worker cũ.
- Build và **56/56 tests** với PostgreSQL QA local đạt. Không migration remote hoặc reset DB.
- `/ready`, CMS/categories trên domain API trả 200; anonymous auth 401; đúng CORS cho FE/Admin.
- Người dùng xác nhận đăng nhập Admin thật; email production được Resend nhận sau 1 lần và DB xác nhận Active lúc `2026-11-06T12:22:28.423Z`.
- Chi tiết vận hành/nhánh/giới hạn: `docs/VERCEL_DEPLOYMENT_2026-11-06.md`.

## 2026-11-06 — Resend newsletter

### Thay đổi

- Gửi email xác nhận qua Resend bằng cấu hình riêng của backend; không thêm secret vào frontend.
- Lưu đăng ký Pending và hàng đợi email trong một transaction; chỉ chuyển Active sau khi người dùng bấm xác nhận.
- Thêm POST `/api/newsletter/confirm` và `/api/newsletter/unsubscribe`; link ký HMAC riêng theo mục đích, xác nhận hết hạn sau 24 giờ.
- Thử gửi lại có backoff, lease và idempotency key; giới hạn 6 lần và dừng trước 23 giờ. Xóa payload sau khi job kết thúc.
- Giới hạn yêu cầu email xác nhận 1 lần/giờ/địa chỉ; giữ nguyên dữ liệu liên hệ khi đăng ký lặp; không tự tái kích hoạt Unsubscribed.
- Migration `20261106101724_newsletter_email.sql`: thêm thông tin xác nhận và bảng private `newsletter_email`, RLS và thu hồi cả table/column grants của Data API.
- Thêm runner audit/apply migration, cấu hình mẫu và hướng dẫn xử lý lỗi gửi email trong README.
- Sửa fixture kiểm thử quyền Store thiếu trường `delivery_type`; không đổi hành vi Store.

### Kiểm chứng

- Build đạt; `npm run test:db`: **53/53 PASS**, PostgreSQL local, provider email giả lập.
- Migration đã áp dụng Supabase sau kiểm thử; report metadata lưu local trong `reports/`. Không reset hoặc seed dữ liệu remote.
- Data API anonymous đọc hàng đợi trả 401.
- Một email thử được người dùng cho phép: Resend chấp nhận lần đầu, người dùng nhận Gmail và bấm xác nhận; DB ghi nhận Active.
- Kiểm thử browser local chứng minh GET link không đổi consent, confirm/hủy và lỗi link hoạt động.

### Vận hành và giới hạn

- Cần áp dụng migration trước khi bật `NEWSLETTER_EMAIL_ENABLED`; cấu hình theo `.env.example` và README.
- Giữ `NEWSLETTER_TOKEN_SECRET` riêng tư, ổn định; thay API key Resend không cần đổi secret ký link.
- Link đang dùng website local. Khi deploy cần HTTPS, backend/worker chạy liên tục và cấu hình origin đúng.
- Chưa có campaign, bounce/complaint webhook, resubscribe, đơn hàng, thanh toán hoặc giao PDF.

## 2026-11-06 — Baseline được đưa lên GitHub cùng đợt

- `d562914`: chuẩn hóa Express/TypeScript, xác thực Supabase admin, Store CRUD/contracts, TLS và kiểm thử DB; scaffold không dùng được chuyển sang `legacy/`.
- `d56787d`: CMS Nháp/Xuất bản, media private Supabase Storage, lưu newsletter DB, giá VND và checkout quote từ giá server.
- MoMo/checkout/IPN chưa hoàn thiện được giữ đóng; không nhận tổng tiền client hoặc tạo thành công giả.

Xem [nhật ký liên repo và công việc tiếp theo](docs/history/LAH_CHANGES_2026-11-06.md).
