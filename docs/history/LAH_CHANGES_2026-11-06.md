# LAH — Nhật ký thay đổi và bàn giao ngày 06/11/2026

Múi giờ: Asia/Bangkok (UTC+7). Bản phát triển đã kiểm thử local và một số luồng dịch vụ thật; chưa phải phát hành production.

## Repository và branch

| Repo | Branch đồng bộ | Changelog |
| --- | --- | --- |
| Backend | `codex/backend-baseline-auth` | [BE](../../CHANGELOG.md) |
| Public FE | `codex/store-api-integration` | [FE](https://github.com/thinhtranphamquang/Landing-page-LAH-fe/blob/codex/store-api-integration/CHANGELOG.md) |
| Admin | `codex/admin-friendly-ui` | [Admin](https://github.com/thinhtranphamquang/Landing-page-LAH-admin/blob/codex/admin-friendly-ui/CHANGELOG.md) |

Ba repository độc lập. Đợt này đưa cả các commit baseline đã có ở local và thay đổi newsletter mới lên branch tương ứng. Không merge vào `main`, không force-push và không triển khai website.

Commit mới dùng Conventional Commits:

- BE: `feat(newsletter): integrate Resend confirmation and unsubscribe`
- FE: `feat(newsletter): add confirmation and unsubscribe pages`
- Admin: `docs(changelog): document CMS and newsletter integration`

Các commit baseline đã tồn tại được giữ nguyên lịch sử. Xem `git log` trên từng branch để đối chiếu SHA; file này không tự ghi SHA của commit chứa chính nó.

## Những gì đã hoàn thành

1. **Auth và quyền:** Admin dùng Supabase email/password; backend xác minh token và role quản trị. Store/CMS/newsletter có kiểm soát quyền riêng; thông tin nháp và liên hệ không được đọc công khai qua Data API.
2. **CMS/media:** Bài viết, Âm nhạc, Video có CRUD, mặc định Nháp, chỉ hiện Public sau Xuất bản. Tải PNG/JPEG/WebP tối đa 5 MiB vào Supabase Storage private. Chưa có dọn media thừa/hẹn giờ xuất bản.
3. **Store/cart:** CRUD thật, preserve ID/detail, giá nguyên VND, DIGITAL/PHYSICAL. Quote nạp lại giá server; hàng vật lý chưa có phí ship nên tổng chưa chốt. Checkout và MoMo chưa mở.
4. **Newsletter:** đăng ký Pending → email Resend → người dùng bấm xác nhận → Active; có hủy đăng ký. Hàng đợi private hỗ trợ thử lại/chống gửi trùng. Link xác nhận 24 giờ, hạn yêu cầu lại 1 giờ/địa chỉ; không tự tái kích hoạt người đã hủy.
5. **Giao diện:** giữ Admin tiếng Việt và Public Raleway/lime đã duyệt; chỉ thêm nội dung/chức năng cần cho API và newsletter.

## Bằng chứng kiểm thử gần nhất

| Phần | Kết quả ngày 06/11 | Giới hạn |
| --- | --- | --- |
| Backend | Build + 53/53 integration/unit tests PASS | PostgreSQL local; Auth/Storage/email provider trong suite được giả lập |
| Public FE | Build + 51/51 tests PASS | Không thay thế nghiệm thu production |
| Admin | Build + 24/24 tests PASS ở baseline | Lượt commit tài liệu không chạy lại ứng dụng |
| Browser newsletter | 375×812, 1440×900; Pending/Active/Unsubscribed, invalid link | DB QA local, không gửi thư từ fixture |
| Newsletter thật | Resend nhận yêu cầu; người dùng nhận Gmail, bấm xác nhận; Supabase Active | Website/link vẫn local, không phải chiến dịch marketing |
| Quyền dữ liệu | RLS/grants kiểm tra; anonymous đọc queue trả 401 | Không phải audit toàn bộ production |

Không gửi lại email hoặc chạy lại migration chỉ để commit/push. Các kết quả trên giữ ngày/bối cảnh của lần kiểm chứng thực tế.

## Cấu hình và dữ liệu

- Supabase đã áp dụng migrations Store/CMS/newsletter và `20261106101724_newsletter_email.sql`. Runner/report có trong backend. Không reset/seed remote khi checkout source.
- Resend domain gửi: `mail.leeanhhuy.com`; website gốc người dùng sở hữu: `leeanhhuy.com` ở GoDaddy.
- Các biến private chỉ ở backend: RESEND_API_KEY, RESEND_FROM, NEWSLETTER_EMAIL_ENABLED, NEWSLETTER_PUBLIC_URL, NEWSLETTER_TOKEN_SECRET cùng cấu hình DB/TLS hiện có. Xem `.env.example`; không overwrite `.env` đã tồn tại.
- FE/Admin dùng `VITE_API_URL`; Supabase publishable key chỉ dùng cho Auth client. Không đưa DB password/service-role/Resend key vào frontend.
- `.env` FE được track chỉ chứa URL API public. `.env` backend/Admin, API key, token thật, node_modules, build và artifact QA không nằm trong đợt push.
- Key Resend từng được chia sẻ trong chat cần thay trước production. Giữ secret ký newsletter riêng ổn định để không làm hỏng link đã gửi.
- Một liên hệ thật đã xác nhận được giữ lại. Fixture local và DB QA tmpfs đã dọn. Ảnh CMS QA nhỏ từ đợt trước vẫn private; không tuyên bố đã xóa toàn bộ Storage QA.

## Thứ tự công việc tiếp theo

1. **Chuẩn bị staging HTTPS:** chốt nơi host Public/Admin/backend và worker chạy liên tục; cấu hình domain/CORS/env, thay key Resend và thử lại luồng newsletter trên URL công khai.
2. **MoMo:** người dùng cần tài khoản merchant và khóa sandbox. Sau đó triển khai order/price snapshot, payment attempt, idempotency, IPN xác minh chữ ký và đối chiếu tiền/đơn, query/reconciliation. Không giao hàng từ redirect trình duyệt.
3. **Digital:** kho PDF private và YouTube metadata dành cho người mua, link tải có hạn hoặc phương thức giao file đã chốt, email delivery/retry sau payment xác minh; kiểm thử trọn vòng mua hàng.
4. **Physical:** chỉ giao Việt Nam; chốt phí ship, địa chỉ/điện thoại, tính tổng đơn physical/mixed và vận hành giao hàng. Không tự mặc định miễn phí.
5. **Newsletter campaign và vận hành:** nếu cần phát tin hàng loạt, bổ sung soạn/duyệt/gửi cho Active, unsubscribe/suppression, bounce/complaint và giới hạn gửi; chưa có chức năng này trong baseline hiện tại.
6. **Nghiệm thu/phát hành:** UAT, backup/restore, quản lý quyền, theo dõi lỗi/hàng đợi và tối ưu bundle. Mục tiêu go-live 30/11, dự phòng 01/12, hoàn tất trước 02/12/2026; chưa phải cam kết nghiệm thu.

Workspace gốc chỉ điều phối ba repo và không có GitHub remote. Bản tổng hợp này nằm trong backend để nhóm đọc trực tiếp từ GitHub; không tạo repo lồng nhau hoặc stage các repo con từ workspace root.
