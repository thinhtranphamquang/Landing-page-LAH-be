# Changelog — LAH Backend

Ghi nhận theo ngày Asia/Bangkok (UTC+7). Đây là bản phát triển, chưa triển khai production.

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
- Migration đã áp dụng Supabase sau kiểm thử; [report metadata](reports/newsletter-email-migration-2026-11-06T10-27-06-061Z.json). Không reset hoặc seed dữ liệu remote.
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

Xem [nhật ký liên repo và công việc tiếp theo](docs/LAH_CHANGES_2026-11-06.md).
