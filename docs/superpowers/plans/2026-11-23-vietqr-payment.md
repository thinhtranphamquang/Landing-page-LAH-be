# VietQR Payment + Digital Order — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mở checkout Store digital-only: khách điền thông tin → BE tạo đơn với giá tính lại từ DB → VietQR dynamic QR → webhook `transaction-sync` xác nhận đã trả → email giao sản phẩm digital qua outbox.

**Architecture:** BE là nguồn sự thật duy nhất cho giá, đơn và trạng thái thanh toán. FE chỉ hiển thị QR và poll trạng thái; không bao giờ coi redirect/poll của trình duyệt là bằng chứng thanh toán. VietQR gọi 2 endpoint đối tác do BE tự host (`token_generate` + `transaction-sync`); webhook idempotent theo `transactionid`, mọi lệch (sai số tiền, trễ hạn, không khớp đơn) đều được lưu và đẩy sang `NEEDS_REVIEW` chứ không bị bỏ. Giao hàng dùng outbox bền vững giống newsletter (Vercel Queue + worker local).

**Tech Stack:** Express + TypeScript strict, Knex/PostgreSQL (Supabase), Ajv, Node `crypto` (JWT HS512 tự ký — không thêm thư viện), Resend, `@vercel/queue`; FE React 19 + Vite; Admin React 19 + Supabase Storage.

**Spec:** Tài liệu VietQR (https://api.vietqr.vn/ — các trang `api-vietqr-callback/*`, `bang-ma-loi`, `check-order`, `refund`, đọc ngày 23/11/2026) + quyết định phạm vi 23/11 (digital-only, VietQR thay MoMo, go-live 30/11, hạn chót 02/12) + `docs/PROJECT_HANDOFF.md`.

## Global Constraints

- Giá nguyên VND; `amount` gửi VietQR = `total` của đơn (integer, > 0, ≤ 99,999,999).
- Digital-only: giỏ có bất kỳ sản phẩm `delivery_type='PHYSICAL'` → 409 `PHYSICAL_NOT_SUPPORTED`; `SOLD_OUT` → 409 `CART_CHANGED` như quote hiện tại.
- VietQR `qrType: 0` (dynamic), `transType: "C"`, `orderId` ≤ 13 ký tự, `content` ≤ 23 ký tự (đã xác nhận lại 23/11), không dấu, không ký tự đặc biệt. Ta dùng `content = orderCode` (13 ký tự) nên dư biên.
- Khoá chống trùng giao dịch là `referenceNumber` (docs retry yêu cầu partner kiểm `referenceNumber`; check-order cũng trả `referenceNumber`). `transactionid` chỉ lưu tham khảo.
- VietQR retry tối đa 10 lần (5 lần phút đầu, sau đó 1 lần/phút) khi timeout/lỗi kết nối hoặc mã lỗi partner khai báo — webhook phải trả trong < 5 s và idempotent.
- Trang thanh toán phải hiển thị logo VietQR (yêu cầu Golive dịch vụ).
- Đã duyệt 23/11: thêm dependency FE `qrcode`; xoá hẳn scaffold MoMo (`payment.route/controller/service`, biến `MOMO_*`) cho tới khi có yêu cầu MoMo mới.
- Base URL: dev `https://dev.vietqr.org/vqr`, prod `https://api.vietqr.org/vqr` — chọn bằng env, không hard-code.
- Checkout vẫn 503 `CHECKOUT_NOT_READY` trừ khi `CHECKOUT_ENABLED=true` **và** đủ mọi env VietQR. Có key không đồng nghĩa mở checkout (giữ quy tắc AGENTS.md).
- Không log/print `Authorization`, Basic credentials, JWT, secret, signed URL, hay toàn bộ payload webhook chưa lọc.
- Bảng mới: RLS bật, revoke `anon`/`authenticated`/`PUBLIC` (copy khối DO từ `20261106101724_newsletter_email.sql`); bucket file sản phẩm private. Migration áp bằng runner riêng trong `scripts/`, không `db push`.
- Không gửi email thật/không gọi VietQR prod khi test; test dùng fake HTTP + DB local `lah-baseline-test`.

## Review Focus

1. **Webhook gửi lặp / gửi đồng thời cùng `transactionid`** → chỉ 1 bản ghi, 1 email, cả hai lần đều trả 200 `error:false` cùng `reftransactionid`. (Task 4: `transaction-sync is idempotent under concurrent duplicates`)
2. **Khách chuyển sai số tiền hoặc trả sau khi đơn hết hạn** → tiền vẫn được ghi nhận, đơn `NEEDS_REVIEW`, không gửi hàng, Admin thấy. (Task 4: `amount mismatch and late payment go to NEEDS_REVIEW`)
3. **Webhook không tới (VietQR lỗi, cold start, timeout)** → poll trạng thái/nút Admin gọi `check-order` và tự chuyển `PAID`. (Task 5: `reconcile marks paid from check-order status 1`)
4. **Khách bấm "Thanh toán" hai lần / reload trang QR** → cùng một đơn, không tạo QR mới (E165 orderId trùng). (Task 3: `same Idempotency-Key returns same order`)
5. **Giá đổi giữa lúc quote và lúc tạo đơn** → đơn dùng giá DB tại thời điểm tạo, snapshot vào `store_order_item`; FE hiển thị tổng từ response tạo đơn chứ không từ giỏ. (Task 3: `order snapshots current DB price`)

---

## Luồng nghiệp vụ

### Tạo đơn
1. FE `/store/checkout`: quote như hiện tại → form `email`, `confirmEmail`, `fullName`, checkbox đồng ý điều khoản giao hàng digital. Sinh `Idempotency-Key` (UUID, lưu `sessionStorage` theo `cartKey`).
2. `POST /api/checkout` (rate limit 10/phút/IP): Ajv validate → tính lại giá (dùng chung hàm với quote) → chặn PHYSICAL → **transaction 1**: insert `store_order` (`PENDING_PAYMENT`, `expires_at = now()+15m`) + `store_order_item` snapshot; nếu `idempotency_key` trùng → trả đơn cũ.
3. Ngoài transaction: `vietqr.getToken()` (cache trong memory tới `expires_in - 30s`) → `vietqr.generateQr()`. Thành công → update `qr_code`, `qr_link`, `vietqr_transaction_ref_id`. Lỗi → đơn `PAYMENT_INIT_FAILED`, trả 502 `QR_UNAVAILABLE` (FE cho "Thử lại", tạo đơn mới với key mới).
4. Response 201: `{ orderId, orderCode, statusToken, amount, currency:'VND', qrCode, bank:{ bankCode, bankName, bankAccount, accountName }, transferContent, expiresAt, status }`. `statusToken` là token ngẫu nhiên 32 byte (DB chỉ lưu SHA-256).
5. FE hiển thị QR (render từ chuỗi `qrCode`), số tài khoản, số tiền, nội dung CK (nút copy), đếm ngược; poll `GET /api/checkout/orders/:orderId?token=` mỗi 4 s (dừng khi tab ẩn, dừng hẳn khi trạng thái cuối). `PAID`/`FULFILLED` → màn "Đã nhận thanh toán, kiểm tra email", xoá giỏ. `EXPIRED` → "QR đã hết hạn".

### Webhook VietQR
- `POST /api/vietqr/api/token_generate`: Basic auth so khớp constant-time với `VIETQR_PARTNER_USERNAME/PASSWORD` → trả `{ access_token, token_type:'Bearer', expires_in:300 }` (JWT HS512, `iss='lah-api'`, `aud='vietqr'`, `exp`).
- `POST /api/vietqr/bank/api/transaction-sync`: verify Bearer (pin alg HS512, `exp`, `aud`) → Ajv body (`bankaccount, amount, transType, content, transactionid, transactiontime, referencenumber, orderId`) → **một transaction**:
  1. `INSERT payment_transaction ... ON CONFLICT (provider, reference_number) DO NOTHING RETURNING id`; nếu trùng → đọc id cũ, trả 200 (idempotent).
  2. Tìm đơn `SELECT ... FOR UPDATE` theo `orderId` = `order_code` (fallback: parse `order_code` trong `content`).
  3. Phân loại `match_result`: `MATCHED` | `AMOUNT_MISMATCH` | `LATE` (đơn đã EXPIRED) | `ALREADY_PAID` | `UNKNOWN_ORDER` | `WRONG_ACCOUNT` | `DEBIT_IGNORED` (transType `D`).
  4. `MATCHED` + đơn `PENDING_PAYMENT` → `PAID`, `paid_at`, insert outbox `store_order_email` (kind `FULFILLMENT`). Các loại lệch → đơn (nếu có) `NEEDS_REVIEW`.
  5. Commit → publish queue (sau commit, lỗi publish không làm hỏng webhook — worker quét `Pending` vẫn gửi).
- Response luôn đúng format VietQR: 200 `{ error:false, errorReason:null, toastMessage:'', object:{ reftransactionid:<payment_transaction.id> } }` cho mọi giao dịch **đã ghi nhận** (kể cả lệch — tiền đã vào, retry không giúp gì); 401 `INVALID_AUTH_HEADER`/`INVALID_TOKEN`; 400 `INVALID_PAYLOAD`; 500 `TRANSACTION_FAILED` chỉ khi DB lỗi (để VietQR retry).

### Trạng thái đơn
| Trạng thái | Vào khi | Ra |
| --- | --- | --- |
| `PENDING_PAYMENT` | Tạo đơn, QR OK | `PAID`, `EXPIRED`, `NEEDS_REVIEW` |
| `PAYMENT_INIT_FAILED` | VietQR generate lỗi | cuối (khách tạo đơn mới) |
| `EXPIRED` | Hết `expires_at` (lazy khi đọc + reconcile) | `NEEDS_REVIEW` nếu tiền tới trễ |
| `PAID` | Webhook/reconcile khớp | `FULFILLED` |
| `FULFILLED` | Email giao hàng Resend nhận | (Admin gửi lại không đổi trạng thái) |
| `NEEDS_REVIEW` | Mọi lệch | Admin: `PAID` (chấp nhận) / `REFUNDED` / `CANCELLED` |
| `REFUNDED`, `CANCELLED` | Admin thao tác thủ công | cuối |

Chuyển trạng thái chỉ qua `orderState.transition(from, to)`; bảng trên là whitelist, sai → throw.

### Xử lý lỗi (tóm tắt)
| Tình huống | Xử lý |
| --- | --- |
| VietQR token/generate timeout (8 s) hoặc 5xx | 1 lần retry token khi E74/E199; còn lại `PAYMENT_INIT_FAILED` + 502 `QR_UNAVAILABLE` |
| E165 (orderId trùng) | Không retry với code mới; đánh dấu đơn lỗi, log `VIETQR_E165` |
| E34/E46/E166 | Bug cấu hình/format → 502 + log code (không log body) |
| Webhook token sai/hết hạn | 401, không ghi DB |
| Webhook lặp | 200 idempotent |
| DB lỗi trong webhook | 500 `TRANSACTION_FAILED` → VietQR retry |
| Webhook mất | Reconcile qua `check-order` (poll FE khi đơn pending > 60 s, throttle 1 lần/30 s/đơn; nút Admin) |
| Resend lỗi | Outbox retry backoff như newsletter; quá hạn → `Failed`, Admin "Gửi lại" |
| Đơn cũ không trả | Lazy `EXPIRED` khi đọc; không cần cron cho go-live |

---

## File map

**BE (`Landing-page-LAH-be`)**
- Create `src/database/migrations/20261124xxxxxx_store_orders.sql` — `store_order`, `store_order_item`, `payment_transaction`, `store_order_email`, `store_download`; cột `product.digital_file_path`, `product.digital_youtube_url`; RLS/revoke.
- Create `scripts/store-orders-migrate.cjs` — runner audit/--apply theo mẫu `newsletter-email-migrate.cjs`.
- Create `src/services/checkoutPricing.service.ts` — tách logic quote ra để quote + tạo đơn dùng chung.
- Create `src/services/vietqr.client.ts` — getToken/generateQr/checkOrder (fetch, timeout, map lỗi).
- Create `src/services/order.service.ts`, `src/services/orderState.ts`.
- Create `src/services/vietqrWebhook.service.ts`, `src/utils/partnerJwt.util.ts`.
- Create `src/services/orderFulfillment.service.ts` (+ worker + queue), `api/store-fulfillment-worker.js`.
- Create `src/routes/vietqr.route.ts`, `src/routes/adminOrders.route.ts`, `src/routes/download.route.ts`.
- Modify `src/routes/checkout.route.ts`, `src/index.ts`, `vercel.json` (function + queue topic `lah-store-fulfillment`), `.env.example`.
- Delete `src/routes/payment.route.ts`, `src/controllers/payment.controller.ts`, `src/services/payment.service.ts` và mount `/api/payments` (MoMo scaffold — đã duyệt xoá 23/11).
- Tests: `tests/vietqr-client.test.cjs`, `tests/vietqr-webhook.test.cjs`, `tests/order-checkout.test.cjs`, `tests/order-fulfillment.test.cjs`, cập nhật `tests/checkout.test.cjs`, DB tests trong `scripts/test-db.cjs`.
- Docs: `AGENTS.md`, `PROJECT_CONTEXT.md`, `docs/PROJECT_HANDOFF.md` (đồng bộ 3 repo).

**FE (`Landing-page-LAH-fe`)**
- Modify `src/services/checkoutApiCore.js` (+ test), `src/pages/CheckoutPage.jsx`, `src/styles/commerce.css`.
- Create `src/components/elements/VietQrPayment.jsx`, `src/hooks/useOrderStatus.js`.
- Dependency mới (đã duyệt 23/11): `qrcode` (render QR từ chuỗi EMVCo, không gọi dịch vụ ngoài). Thêm asset logo VietQR chính thức (lấy từ VietQR, không tự vẽ lại).

**Admin (`Landing-page-LAH-admin`)**
- Modify `src/services/adminEndpoints.js` (`orders: "/admin/orders"`), `src/App.jsx`, `src/components/AdminUI.jsx`, `src/styles/workspace.css`.
- Create `src/services/ordersApiCore.js` (+ `tests/ordersApiCore.test.js`); trường upload PDF/YouTube trong editor sản phẩm.

---

### Task 0 (làm trước tiên): Endpoint `token_generate` cho đăng ký merchant

Form `vietqr.vn/merchant/request` có nút "Test Get Token" — VietQR gọi thử endpoint token của **ta**, nên endpoint này phải chạy trên URL công khai cố định **trước** khi gửi form.

**Files:** Create `src/utils/partnerJwt.util.ts`, `src/routes/vietqr.route.ts` (chỉ route token); Modify `src/index.ts`; Test `tests/vietqr-partner-token.test.cjs`.

**Interfaces — Produces:** `POST /api/vietqr/api/token_generate`; `signPartnerJwt/verifyPartnerJwt` (đặc tả ở Task 2 — Task 2 dùng lại, không viết lại). Route trả 503 nếu thiếu `VIETQR_PARTNER_USERNAME/PASSWORD/JWT_SECRET`; không đụng DB, không mở checkout.

- [ ] Test: `token_generate 401 on wrong Basic`, `200 returns access_token/token_type Bearer/expires_in 300`, `503 when partner env missing`, `rate limited 30/min`.
- [ ] FAIL → implement → PASS (`npm test`). Commit, PR vào `release` để có URL `https://api.leeanhhuy.com` (Preview URL đổi theo mỗi deploy và có Deployment Protection — không dùng để khai báo).
- [ ] Người dùng tự tạo user/password/secret ngẫu nhiên, đặt vào Vercel env Production của BE (không dán vào chat), redeploy.
- [ ] Điền form: Địa chỉ kết nối `https://api.leeanhhuy.com`, URL Path `/api/vietqr`, mã KH không dấu (vd `LEEANHHUY`), ngân hàng MB + số TK + tên chủ TK không dấu, Basic user/pass vừa tạo → bấm "Test Get Token" → báo `itsupport@vietqr.vn` / 0922333636 kèm Merchant Name.

### Task 1: Schema đơn hàng + migration runner

**Files:** Create migration + `scripts/store-orders-migrate.cjs`; Modify `scripts/setup-test-db.cjs`, `scripts/test-db.cjs`.

**Interfaces — Produces (bảng):**
- `store_order(id uuid pk, order_code text unique check ~ '^LAH[0-9A-Z]{10}$', status text check in (7 trạng thái), customer_email text, customer_name text, total bigint check >0, currency text default 'VND', idempotency_key uuid unique, status_token_hash text, qr_code text, qr_link text, vietqr_transaction_ref_id text, transfer_content text, expires_at, paid_at, fulfilled_at, review_reason text, created_at, updated_at)`
- `store_order_item(order_id fk, product_id, title, unit_price bigint, quantity int, line_total bigint)`
- `payment_transaction(id uuid pk, provider text default 'VIETQR', reference_number text not null, provider_transaction_id text null, order_id uuid null fk, amount bigint, trans_type text, content text, bank_account_last4 text, transaction_time timestamptz, match_result text, source text check in ('WEBHOOK','RECONCILE'), received_at, unique(provider, reference_number))` + partial unique index `(order_id) WHERE match_result='MATCHED'` (một đơn chỉ PAID một lần).
- `store_order_email` — cùng cột outbox như `newsletter_email` nhưng `order_id` thay `subscriber_id`, thêm `kind`.
- `store_download(id uuid, order_id, product_id, token_hash text unique, expires_at, download_count int, max_downloads int default 5)`
- `product.digital_file_path text null`, `product.digital_youtube_url text null`.

- [ ] Viết DB test `store order tables are private and constrained` (anon/authenticated không có quyền; insert `order_code` sai format bị reject; trùng `reference_number` bị reject; hai giao dịch `MATCHED` cùng `order_id` bị reject).
- [ ] Chạy `npm run db:test:up && npm run db:test:setup && npm run test:db` → FAIL.
- [ ] Viết migration + runner (audit read-only mặc định, `--apply` assert host Supabase, ghi report, không backfill).
- [ ] Chạy lại → PASS. Commit.

### Task 2: VietQR client + partner JWT

**Files:** Create `src/services/vietqr.client.ts`; Test `tests/vietqr-client.test.cjs`. (`partnerJwt.util.ts` đã có từ Task 0 — chỉ bổ sung test `verifyPartnerJwt` dưới đây nếu Task 0 chưa phủ.)

**Interfaces — Produces:**
- `createVietqrClient(cfg: VietqrConfig, fetchImpl = fetch)` → `{ getToken(): Promise<string>; generateQr(i: { orderCode: string; amount: number; content: string }): Promise<VietqrQr>; checkOrder(orderCode: string): Promise<VietqrOrderStatus[]> }`
- `VietqrQr = { qrCode; qrLink; bankCode; bankName; bankAccount; userBankName; transactionRefId }`; `VietqrOrderStatus = { orderId; referenceNumber; amount: number; status: 0|1|2; timePaid: number|null }`.
- `class VietqrError extends Error { code: string /* 'E74' | 'TIMEOUT' | 'HTTP_502' ... */; retryable: boolean }`
- `readVietqrConfig(env): VietqrConfig | null` (null nếu thiếu bất kỳ biến nào: `VIETQR_API_BASE, VIETQR_USERNAME, VIETQR_PASSWORD, VIETQR_BANK_CODE, VIETQR_BANK_ACCOUNT, VIETQR_ACCOUNT_NAME, VIETQR_PARTNER_USERNAME, VIETQR_PARTNER_PASSWORD, VIETQR_PARTNER_JWT_SECRET` ≥ 32 byte).
- `signPartnerJwt(secret, nowSec): { token, expiresIn: 300 }`, `verifyPartnerJwt(secret, token, nowSec): boolean` — HS512, kiểm `alg`, `aud='vietqr'`, `exp`, so sánh chữ ký bằng `timingSafeEqual`.

- [ ] Test: `getToken sends Basic auth and caches until expiry-30s`; `generateQr sends qrType 0, transType C, amount as number, orderId ≤13, content ≤19`; `amount returned as string "6868" is parsed to number`; `E74 triggers one token refresh then succeeds`; `timeout 8s maps to VietqrError TIMEOUT retryable`; `checkOrder checkSum = md5(bankAccount + username)`; `verifyPartnerJwt rejects alg none, wrong aud, expired, tampered`.
- [ ] Chạy `npm run build && node --test tests/vietqr-client.test.cjs` → FAIL; implement; PASS. Commit.

### Task 3: Tạo đơn + trạng thái đơn (public)

**Files:** Create `checkoutPricing.service.ts`, `order.service.ts`, `orderState.ts`; Modify `checkout.route.ts`; Test `tests/order-checkout.test.cjs`, cập nhật `tests/checkout.test.cjs`.

**Interfaces:**
- Consumes: `createVietqrClient`, `readVietqrConfig` (Task 2); bảng Task 1.
- Produces: `priceCart(items): Promise<PricedCart>` (ném `CartError{code:'CART_CHANGED'|'PHYSICAL_NOT_SUPPORTED'}`); `createOrder(input, idempotencyKey, deps): Promise<CreatedOrder>`; `getOrderStatus(orderId, token): Promise<{ status, expiresAt, paidAt } | null>`; `transition(from: OrderStatus, to: OrderStatus): void`.
- HTTP: `POST /api/checkout` (body `{ items, customer:{ email, fullName }, acceptTerms:true }`, header `Idempotency-Key`); `GET /api/checkout/orders/:orderId?token=` → 404 khi token sai (không lộ đơn tồn tại).
- Quote: `paymentMethod:'vietqr'`, `checkoutAvailable` = flag + config đủ + giỏ toàn DIGITAL; blockers `['PAYMENT_NOT_READY']` khi flag tắt, `['PHYSICAL_NOT_SUPPORTED']` khi có physical.

- [ ] Test: `checkout stays 503 CHECKOUT_NOT_READY when flag off even with full config`; `order snapshots current DB price`; `physical item → 409 PHYSICAL_NOT_SUPPORTED`; `same Idempotency-Key returns same order without second generateQr`; `generateQr failure → 502 QR_UNAVAILABLE and order PAYMENT_INIT_FAILED`; `status endpoint 404 on wrong token, lazily returns EXPIRED after expires_at`; `transfer content matches ^LAH[0-9A-Z]{10}$ and ≤19 chars`.
- [ ] FAIL → implement (DB transaction chỉ bao insert; gọi VietQR ngoài transaction) → PASS (unit + `npm run test:db`). Commit.

### Task 4: Webhook VietQR

**Files:** Create `vietqrWebhook.service.ts`, `src/routes/vietqr.route.ts`; Modify `src/index.ts` (mount `/api/vietqr`, bỏ qua CORS check vì server-to-server); Test `tests/vietqr-webhook.test.cjs` + DB test.

**Interfaces:**
- Consumes: `signPartnerJwt/verifyPartnerJwt` (Task 2), `transition` (Task 3), `enqueueFulfillment(orderId, trx)` (Task 6 — Task 4 dùng stub insert outbox trực tiếp).
- Produces: `POST /api/vietqr/api/token_generate`, `POST /api/vietqr/bank/api/transaction-sync`; `handleTransactionSync(body, deps): Promise<{ http: number; body: VietqrSyncResponse }>`.

- [ ] Test: `token_generate rejects wrong Basic with 401 and constant-time compare`; `transaction-sync 401 INVALID_AUTH_HEADER without Bearer`; `matched credit marks order PAID and enqueues one email`; `transaction-sync is idempotent under concurrent duplicates` (DB test, 2 request song song); `amount mismatch and late payment go to NEEDS_REVIEW and still return 200`; `unknown orderId recorded as UNKNOWN_ORDER`; `transType D ignored but recorded`; `DB failure returns 500 TRANSACTION_FAILED`; `response never echoes bank account or token`.
- [ ] FAIL → implement → PASS. Commit.

### Task 5: Reconcile qua check-order

**Files:** Modify `order.service.ts`, `checkout.route.ts`; Test thêm vào `tests/order-checkout.test.cjs`.

**Interfaces — Produces:** `reconcileOrder(orderId, deps): Promise<OrderStatus>` — gọi `checkOrder(orderCode)`; `status 1` + amount khớp → ghi `payment_transaction` (`reference_number` = `referenceNumber`, `source='RECONCILE'`, cùng unique key với webhook) rồi `PAID`; `status 2` → `EXPIRED`. Gọi từ GET status khi pending > 60 s (throttle 30 s/đơn bằng cột `last_reconciled_at`) và từ Admin.

- [ ] Test: `reconcile marks paid from check-order status 1`; `reconcile + later webhook for same referenceNumber does not double-enqueue`; `reconcile then webhook with different referenceNumber for same order → second is ALREADY_PAID, no second email`; `reconcile throttled within 30s`; `check-order error leaves status unchanged`.
- [ ] FAIL → implement → PASS. Commit.

### Task 6: Giao hàng digital (outbox + download)

**Files:** Create `orderFulfillment.service.ts`, `orderFulfillmentWorker.service.ts`, `src/routes/download.route.ts`, `api/store-fulfillment-worker.js`; Modify `vercel.json`, `src/index.ts`; Test `tests/order-fulfillment.test.cjs`.

**Interfaces — Produces:**
- `enqueueFulfillment(orderId, trx)`; worker `processFulfillmentBatch(deps)` (lease/backoff copy từ newsletter worker); khi gửi: tạo `store_download` (token ngẫu nhiên, lưu hash, hạn 30 ngày, tối đa 5 lượt) cho mỗi item có `digital_file_path`; email Resend gồm tóm tắt đơn, link `https://api.leeanhhuy.com/api/downloads/:token`, YouTube link nếu có; Resend `Idempotency-Key = order-email/<emailId>`; thành công → đơn `FULFILLED`.
- `GET /api/downloads/:token` → kiểm hash, hạn, lượt, đơn `PAID|FULFILLED` → 302 tới signed URL 60 s của bucket private `lah-store-files` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`).

- [ ] Test: `worker sends once and marks FULFILLED`; `Resend 5xx retries with backoff, 4xx marks Failed`; `download 404 for unknown/expired token, 410 after max downloads`; `download refuses order in NEEDS_REVIEW`; `email html escapes product titles and customer name`.
- [ ] FAIL → implement → PASS. Commit.

### Task 7: Admin — đơn hàng + file sản phẩm

**Files:** BE `src/routes/adminOrders.route.ts` (`requireAdmin`); Admin files như File map; Tests `tests/ordersApiCore.test.js` (Admin) + BE `tests/admin-orders.test.cjs`.

**Interfaces — Produces:** `GET /api/admin/orders?status=&q=` (phân trang 50), `GET /api/admin/orders/:id` (kèm items, transactions, email status), `POST /api/admin/orders/:id/reconcile`, `POST /api/admin/orders/:id/resend-email`, `POST /api/admin/orders/:id/resolve` (body `{ to: 'PAID'|'REFUNDED'|'CANCELLED', note }`, ghi `review_reason`); upload PDF lên `lah-store-files` qua ticket BE (theo mẫu video TUS/ticket, ≤ 50 MiB, `application/pdf`).

- [ ] Test BE: `all admin order routes 401 without admin role`; `resolve only allowed from NEEDS_REVIEW`; `resend-email requires PAID|FULFILLED`. Test Admin: `ordersApiCore surfaces API errors, no mock fallback`.
- [ ] FAIL → implement (UI tiếng Việt, theo layout Admin đã duyệt) → PASS: `npm test` (Admin), `npm test` (BE). Commit từng repo.

### Task 8: FE checkout VietQR

**Files:** như File map; Test `src/services/checkoutApiCore.test.js` + BE contract test import `checkoutApiCore.js`.

**Interfaces:**
- Consumes: `POST /api/checkout`, `GET /api/checkout/orders/:id` (Task 3).
- Produces: `createCheckoutApi(apiClient).submitCheckout({ items, customer, idempotencyKey }) → { ok:true, order } | { ok:false, code, message, unavailableIds }`; `getOrderStatus(orderId, token)`; `useOrderStatus(order)` (poll 4 s, dừng khi `document.hidden` hoặc trạng thái cuối, tối đa 20 phút).

- [ ] Test: `submitCheckout sends Idempotency-Key header and never sends prices`; `maps 503 CHECKOUT_NOT_READY, 409 PHYSICAL_NOT_SUPPORTED, 502 QR_UNAVAILABLE to user messages`; `rejects response whose amount is not a positive integer`.
- [ ] FAIL → implement (giữ thiết kế Raleway/lime/off-white/ink; `prefers-reduced-motion` cho đếm ngược; QR có `alt` + hiển thị text số TK/nội dung để copy) → PASS: `npm run build`, FE test command, `node --test scripts/resource-build.test.js`. Commit.

### Task 9: Bỏ MoMo, env, tài liệu, nghiệm thu sandbox

- [ ] Xoá scaffold MoMo + biến `MOMO_*`; `.env.example` thêm biến VietQR (giá trị rỗng) + `CHECKOUT_ENABLED=false`.
- [ ] Preview BE (nhánh `main`) với env sandbox → đăng ký URL preview với VietQR → generate QR thật trên `dev.vietqr.org` → gọi `test/transaction-callback` → xác nhận đơn `PAID`, email tới hộp thư test của chính chủ dự án (chỉ khi người dùng đồng ý gửi).
- [ ] Cập nhật `AGENTS.md`, `PROJECT_CONTEXT.md`, `docs/PROJECT_HANDOFF.md` ×3 (ngày, SHA, test đã chạy, giới hạn). Không coi sandbox là nghiệm thu Production.

---

## Việc ngoài code (đường găng cho 30/11)

1. **Ngay:** Task 0 → điền form `vietqr.vn/merchant/request` (tài khoản MB đã liên kết) → báo `itsupport@vietqr.vn` / 0922333636 (hoặc `sales@vietqr.vn`). VietQR duyệt rồi cấp username/password môi trường Test.
2. Song song lúc chờ: Task 1–8 chạy hoàn toàn bằng fake HTTP + DB local, không cần credentials.
3. Có credentials Test → Task 9 sandbox (generate QR + `test/transaction-callback`). Ghi lại thực tế: QR dynamic hết hạn sau bao lâu, `transactionid` có trùng `referencenumber` không.
4. Retry webhook: docs nói VietQR gửi file khai báo bộ mã lỗi cần retry — khai báo `TRANSACTION_FAILED` (HTTP 500) là mã cần retry; 401/400 không retry.
5. Nghiệm thu GoLive: tải file đính kèm trang "Nghiệm thu GoLive", điền thông tin PROD, gửi đội kỹ thuật → nhận credentials prod → bật `CHECKOUT_ENABLED=true` trên Production BE sau khi người dùng duyệt.

Các điểm docs chưa nói (không chặn triển khai, đã có phương án phòng thủ): thời hạn QR (ta tự đặt 15 phút + `NEEDS_REVIEW` cho tiền tới trễ); quan hệ `transactionid`/`referenceNumber` (khoá theo `referenceNumber` + partial unique theo đơn); IP nguồn webhook (xác thực bằng JWT, không dựa IP).

Nếu VietQR chưa duyệt kịp 30/11: go-live với checkout 503 (như hiện tại); không có phương án "chuyển khoản thủ công không xác minh".
