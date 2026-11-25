# LAH Backend — Project context

Cập nhật 19/11/2026 (source nhánh hiệu năng; các mốc cloud bên dưới có ngày riêng). Điểm vào: [bàn giao hiện trạng](docs/PROJECT_HANDOFF.md), [máy mới](docs/NEW_DEVICE_SETUP.md), [README](README.md).


Đợt hiệu năng 18/11: [thay đổi, kiểm chứng và giới hạn](docs/PERFORMANCE_2026-11-18.md). Video nền dùng clip cắt sẵn, lặp toàn file; bỏ chọn mốc trong Admin. Chưa merge/deploy Production đợt này.

## Kiến trúc và source

- Express + TypeScript strict, Knex/PostgreSQL. `src/index.ts` mount route; `src/routes/`, `src/controllers/`, `src/services/` và validation liên quan giữ contract. Kiểm tra source thật trước khi đổi payload.
- `src/middlewares/authGuard.mdw.ts` xác minh Supabase Auth và app_metadata admin. `/api/auth/me` trả user đã xác minh; không proxy login/demo auth.
- `src/utils/db.util.ts`: DB/TLS/pool. `src/database/migrations/`: SQL đã track, các runner targeted ở `scripts/`; không có quy trình tự động apply tất cả khi deploy.
- `api/`, `vercel.json`: Vercel HTTP và Queue consumer. Node standalone `npm start` có newsletter worker riêng. `legacy/` không mount.

## API đang dùng

| Nhóm | Contract |
| --- | --- |
| CMS | Public `/api/news`, `/api/music`, `/api/videos` chỉ Published; CRUD `/api/admin/...` cần admin, Draft/Published |
| Ảnh | `/api/admin/media` upload/preview private; public `/api/media/:name` cần Published reference |
| Video | `/api/admin/video-media/uploads`, complete/private preview; public `/api/video-media/:name` kiểm tra Ready + Published trước signed redirect |
| Store | `/api/products`, `/api/categories`; mọi product write cần admin, VND + DIGITAL/PHYSICAL, không stock/draft model giả |
| Newsletter | Signup/confirm/unsubscribe dưới `/api/newsletter`; `/api/admin/newsletter` chỉ đọc; Resend + durable outbox |
| Checkout (VietQR, 23/11, nhánh `codex/vietqr-checkout`) | `/api/checkout/quote` tính giá DB; `POST /api/checkout` (Idempotency-Key) tạo đơn digital-only + QR VietQR; `GET /api/checkout/orders/:id?token=` trạng thái (tự đối soát check-order sau 60 s). Vẫn 503 `CHECKOUT_NOT_READY` trừ khi `CHECKOUT_ENABLED=true` **và** đủ `VIETQR_*`. MoMo scaffold vẫn trả 503 (xoá ở Task 9) |
| VietQR partner | `POST /api/vietqr/api/token_generate` (Basic → JWT HS512 300 s, đã lên Production 23/11) và `POST /api/vietqr/bank/api/transaction-sync` (Bearer JWT; idempotent theo `referencenumber`; mọi giao dịch được ghi, lệch → `NEEDS_REVIEW`) |
| SePay (25/11, nhánh `claude/sepay-payment`) | `POST /api/sepay/webhook` HMAC-SHA256 raw body; checkout chọn `paymentMethod` (VIETQR/SEPAY); đối soát qua SePay API v2; migration `20261125090000_payment_providers.sql` chưa áp cloud |
| Giao hàng số | Outbox `store_order_email` (Vercel Queue `lah-store-fulfillment` / worker Node), link `GET /api/downloads/:token` 30 ngày, 5 lượt, ký URL 60 s bucket riêng tư `lah-store-files` bằng `SUPABASE_SERVICE_ROLE_KEY` (chỉ BE) |
| Admin đơn hàng | `/api/admin/orders` (danh sách, chi tiết, reconcile, resend-email, resolve), `/api/admin/orders/transactions`, `/api/admin/store-files` (upload PDF ký URL, gắn PDF/YouTube cho sản phẩm) — đều `requireAdmin` |

Chưa áp dụng cloud: migration `20261123150000_store_orders.sql` (runner `scripts/store-orders-migrate.cjs`, chỉ chạy khi người dùng duyệt), bucket `lah-store-files` (tạo qua Storage API: private, 50 MB, `application/pdf`), env `CHECKOUT_ENABLED`, `VIETQR_*`, `PUBLIC_API_URL`, `SUPABASE_SERVICE_ROLE_KEY`. Kế hoạch và ledger quyết định: [VietQR](docs/superpowers/plans/2026-11-23-vietqr-payment.md).

Home/Gallery/Profile chưa có CMS endpoint; `/api/tour` chưa mount dù Admin có mapping. Không đưa scaffold route vào để giả hoàn thiện module.

## Deployment và DB

- Vercel project `landing-page-lah-be`, domain `api.leeanhhuy.com`, Production Branch `release`; main là Preview. Production dùng Supabase transaction pooler Sydney 6543, TLS verify CA, pool max 3 tại lần kiểm chứng 06/11.
- Cấu hình private qua `.env` local hoặc Vercel env; không đưa secret vào FE. `.env.example` mặc định DB QA local/email disabled; `.env` máy cũ lại trỏ Supabase thật.
- Store read-only Data API, CMS draft/media policies và newsletter private ACL đã áp dụng. Registry video private; hai migration 07/11 đã áp dụng 08/11 với version remote khác filename. [Runbook video](docs/VIDEO_BACKGROUND_UPLOAD.md) và [báo cáo cloud](docs/reports/LAH_VIDEO_STORAGE_SETUP_2026-11-08.json) là điểm đối chiếu; không chạy lại vì timestamp khác.
- Bộ local gần nhất: build + 59/59 DB tests; Auth/Storage fixture. Chưa nghiệm thu live upload video. README có các kết quả baseline cũ được ghi ngày; không đọc chúng thành trạng thái hiện tại.

## Tiếp tục

Theo yêu cầu người dùng: xác minh Admin deployment rồi nghiệm thu video thật; các việc payment/order/fulfillment, merchant và phí ship vẫn còn. Không tự bật payment, gửi email/campaign, seed CMS hoặc thay role chỉ để test. Quyết định chung và giới hạn trong `docs/PROJECT_HANDOFF.md`.
