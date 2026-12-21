# LAH Backend — Project context

Cập nhật 27/11/2026. Trạng thái Production/cloud nằm trong handoff; file này mô tả kiến trúc và contract. Điểm vào: [bàn giao hiện trạng](docs/PROJECT_HANDOFF.md), [máy mới](docs/NEW_DEVICE_SETUP.md), [README](README.md), [ghi chú phát triển](docs/DEVELOPMENT_NOTES.md).


Báo cáo theo đợt (lịch sử, đã lên Production): [hiệu năng 18/11](docs/history/PERFORMANCE_2026-11-18.md), [media CDN 25–26/11](docs/history/PERFORMANCE_2026-11-25.md).

## Kiến trúc và source

- Express + TypeScript strict, Knex/PostgreSQL. `src/index.ts` mount route; `src/routes/`, `src/controllers/`, `src/services/` và validation liên quan giữ contract. Kiểm tra source thật trước khi đổi payload.
- `src/middlewares/authGuard.mdw.ts` xác minh Supabase Auth và app_metadata admin. `/api/auth/me` trả user đã xác minh; không proxy login/demo auth.
- `src/utils/db.util.ts`: DB/TLS/pool. `src/database/migrations/`: SQL đã track, các runner targeted ở `scripts/`; không có quy trình tự động apply tất cả khi deploy.
- `api/`, `vercel.json`: Vercel HTTP và Queue consumer. Node standalone `npm start` có newsletter worker riêng. `legacy/` không mount.

## API đang dùng

| Nhóm | Contract |
| --- | --- |
| CMS | Public `/api/news`, `/api/music`, `/api/videos` chỉ Published; CRUD `/api/admin/...` cần admin, Draft/Published |
| Ảnh | `/api/admin/media` upload/preview private; Published/ảnh sản phẩm được đồng bộ sang bucket public `lah-public-media` (CDN), API công khai trả URL CDN; `/api/media/:name` là fallback, cần Published reference hoặc ảnh sản phẩm |
| Video | `/api/admin/video-media/uploads` (ticket TUS; MP4 faststart, ≤ 15 MiB, 10–20,5 giây), complete/private preview; teaser Ready + Published được đồng bộ sang `lah-public-media`; `/api/video-media/:name` là fallback (signed redirect) |
| Store | `/api/products`, `/api/categories`; mọi product write cần admin, VND, chỉ bán sản phẩm số (cột DIGITAL/PHYSICAL còn trong schema), không stock/draft model giả |
| Newsletter | Signup/confirm/unsubscribe dưới `/api/newsletter`; `/api/admin/newsletter` chỉ đọc; Resend + durable outbox |
| Checkout | `/api/checkout/quote` tính giá DB và trả `paymentMethods`; `POST /api/checkout` (Idempotency-Key, `paymentMethod` SEPAY/VIETQR, SĐT tùy chọn) tạo đơn digital-only + QR; `GET /api/checkout/orders/:id?token=` trạng thái (tự đối soát sau 60 s). 503 `CHECKOUT_NOT_READY` trừ khi `CHECKOUT_ENABLED=true` và ít nhất một provider đủ env. MoMo `/api/payments` cũ vẫn 503, chờ xoá |
| VietQR partner | `POST /api/vietqr/api/token_generate` (Basic → JWT HS512 300 s, đã lên Production 23/11) và `POST /api/vietqr/bank/api/transaction-sync` (Bearer JWT; idempotent theo `referencenumber`; mọi giao dịch được ghi, lệch → `NEEDS_REVIEW`) |
| SePay | `POST /api/sepay/webhook` HMAC-SHA256 trên raw body (mount trước `express.json()`); đối soát qua SePay API v2 |
| Giao hàng số | Outbox `store_order_email` (Vercel Queue `lah-store-fulfillment` / worker Node), link `GET /api/downloads/:token` 30 ngày, 5 lượt, ký URL 60 s bucket riêng tư `lah-store-files` bằng `SUPABASE_SERVICE_ROLE_KEY` (chỉ BE) |
| Admin đơn hàng | `/api/admin/orders` (danh sách, chi tiết, reconcile, resend-email, resolve), `/api/admin/orders/transactions`, `/api/admin/store-files` (upload PDF ký URL, gắn PDF/YouTube cho sản phẩm) — đều `requireAdmin` |

Migration/bucket đã áp và env đang có trên Production: xem mục "Cloud đã áp dụng" của [handoff](docs/PROJECT_HANDOFF.md). Kế hoạch và ledger quyết định: [VietQR](docs/superpowers/plans/2026-11-23-vietqr-payment.md), [SePay](docs/superpowers/plans/2026-11-25-sepay-payment.md), [media](docs/superpowers/plans/2026-11-25-media-load-performance.md).

Home/Gallery/Profile chưa có CMS endpoint; `/api/tour` chưa mount dù Admin có mapping. Không đưa scaffold route vào để giả hoàn thiện module.

## Deployment và DB

- Vercel project `landing-page-lah-be`, domain `api.leeanhhuy.com`, Production Branch `release`; main là Preview. Production dùng Supabase transaction pooler Sydney 6543, TLS verify CA, pool max 3 tại lần kiểm chứng 06/11.
- Cấu hình private qua `.env` local hoặc Vercel env; không đưa secret vào FE. `.env.example` mặc định DB QA local/email disabled; `.env` máy cũ lại trỏ Supabase thật.
- Store read-only Data API, CMS draft/media policies và newsletter private ACL đã áp dụng. Registry video private; hai migration 07/11 đã áp dụng 08/11 với version remote khác filename. [Runbook video](docs/VIDEO_BACKGROUND_UPLOAD.md) và [báo cáo cloud](docs/reports/LAH_VIDEO_STORAGE_SETUP_2026-11-08.json) là điểm đối chiếu; không chạy lại vì timestamp khác.
- Kết quả test gần nhất ghi trong handoff. README có các kết quả baseline cũ được ghi ngày; không đọc chúng thành trạng thái hiện tại.

## Tiếp tục

Việc đang mở nằm ở mục "Việc đang mở" của handoff. Không tự bật/tắt payment, gửi email/campaign, seed CMS hoặc thay role chỉ để test.
