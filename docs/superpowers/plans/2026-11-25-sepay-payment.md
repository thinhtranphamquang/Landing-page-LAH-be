# SePay — phương thức thanh toán thứ hai (kế hoạch 25/11/2026)

**Mục tiêu:** khách chọn phương thức (VietQR, SePay; MoMo sau này) ở trang checkout. SePay vừa là phương thức riêng vừa là dự phòng khi VietQR chưa duyệt. Không đổi phần đơn hàng, giao hàng, link tải.

**Quyết định của người dùng 25/11:** SePay là lựa chọn riêng cho khách; dùng chung tài khoản MB cá nhân với VietQR; SePay là nguồn chính cho go-live 30/11 nếu VietQR chưa duyệt.

**Docs SePay (đọc 25/11):** webhook biến động số dư (`id`, `code`, `content`, `transferType`, `transferAmount`, `referenceCode`, `accountNumber`, `transactionDate` giờ VN), xác thực HMAC-SHA256 `X-SePay-Signature: sha256=<hex>` + `X-SePay-Timestamp`, chuỗi ký `{timestamp}.{raw_body}`, lệch > 300 s thì từ chối; phản hồi bắt buộc HTTP 200/201 body `{"success": true}`; retry 8 lần ~33 phút; dedup theo `id`; mã thanh toán cấu hình tiền tố `LAH`, hậu tố 10 ký tự "Số và chữ"; API `GET https://userapi.sepay.vn/v2/transactions` (Bearer token, 3 req/s).

## Thiết kế
- **Nhà cung cấp thanh toán** (`src/services/payments/`): interface `PaymentProvider { method, label, createPayment(order), findPaidTransactions(order) }`; `vietqr.provider.ts` bọc client VietQR hiện có; `sepay.provider.ts` tự tạo chuỗi QR NAPAS (EMVCo, CRC16-CCITT) và đối soát qua API SePay; `registry.ts` bật/tắt từng phương thức theo env.
- **DB** (migration mới, bổ sung): `store_order.payment_method` (`VIETQR` | `SEPAY`, mặc định `VIETQR`); `payment_transaction.provider` cho phép `SEPAY`.
- **Ghi nhận thanh toán** nhận `provider`; khoá chống trùng theo `(provider, reference_number)`. Vì dùng chung một tài khoản MB, mỗi lần chuyển khoản có thể được cả VietQR và SePay báo: thông báo đến trước (bên nào cũng được) xác nhận đơn, thông báo sau từ bên kia (cùng số tiền, ≤ 5 phút) ghi `SAME_PAYMENT`.
- **Webhook** `POST /api/sepay/webhook` gắn **trước** `express.json()` với `express.raw` để kiểm HMAC trên body gốc.
- **Checkout**: body có `paymentMethod`; quote trả `paymentMethods` (các phương thức đang bật). Status/Admin reconcile dùng nhà cung cấp của đơn.
- **FE**: chọn phương thức; khung QR ghi rõ phương thức. **Admin**: hiện phương thức đơn và nhà cung cấp của giao dịch.
- **Env mới (BE)**: `SEPAY_WEBHOOK_SECRET`, `SEPAY_BANK_BIN` (MB `970422`), `SEPAY_BANK_ACCOUNT`, `SEPAY_ACCOUNT_NAME`, `SEPAY_BANK_NAME`, `SEPAY_API_TOKEN` (tuỳ chọn, cho đối soát), `SEPAY_API_BASE` (mặc định `https://userapi.sepay.vn/v2`).

## Kiểm thử bắt buộc
CRC/payload QR; webhook: thiếu secret 503, sai chữ ký/timestamp cũ/body bị sửa 401, payload sai 400, khớp đơn → PAID + đúng `{"success":true}`, gửi lặp cùng `id` → một bản ghi, VietQR rồi SePay cùng giao dịch → `SAME_PAYMENT` một email, tiền ra bị bỏ qua; checkout theo phương thức, phương thức tắt → 409; đối soát qua API SePay; migration riêng tư; hợp đồng FE↔BE.

## Chưa rõ (kiểm tra bằng Test mode SePay)
Tham số lọc nội dung của API v2 (`transaction_content`); `id` webhook và `id` API không liên kết (dùng `referenceCode` hoặc `SEPAY-<id>`); quota gói FREE tính trên mọi giao dịch hay chỉ giao dịch có mã.

## Kết quả thử với SePay Test mode (25/11, máy local + DB test)
- Webhook thật từ sandbox (SePay CLI `webhook listen` chuyển về `localhost:3001/api/sepay/webhook`, HMAC-SHA256): HTTP 200, chữ ký hợp lệ, đơn `MATCHED` → `PAID`, `transactionDate` giờ VN chuyển đúng sang UTC. Trường `code` không có (mã đơn 13 ký tự > giới hạn `--code` 10 của CLI) nên BE tách mã đơn từ `content` — hoạt động đúng.
- API v2 sandbox `https://userapi-sandbox.sepay.vn/v2/transactions?transaction_content=<mã đơn>` trả đúng giao dịch; `reference_number` của API **trùng** `referenceCode` của webhook (`SB…`) → webhook và đối soát dedupe theo cùng khoá. `id` webhook là số (vd 54091), không dùng làm khoá chung.
- Email giao hàng cố ý tắt khi thử (`EMAIL_CONFIG_UNAVAILABLE`, chờ thử lại) — không gửi email thật.
