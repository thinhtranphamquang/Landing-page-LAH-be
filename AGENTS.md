# LAH Backend — hướng dẫn cho phiên làm việc mới

## Đọc trước khi sửa

1. `PROJECT_CONTEXT.md` và `docs/PROJECT_HANDOFF.md` (hiện trạng liên repo).
2. `README.md`, `docs/DEVELOPMENT_NOTES.md`, `package.json`; `docs/NEW_DEVICE_SETUP.md` nếu đổi máy.
3. Source liên quan; media: `docs/VIDEO_BACKGROUND_UPLOAD.md`; triển khai: `docs/VERCEL_DEPLOYMENT_2026-11-06.md`.

Repo này chỉ phụ trách Express/TypeScript, API/auth, Knex/PostgreSQL, media/email/commerce. Public UI ở `Landing-page-LAH-fe`, quản trị ở `Landing-page-LAH-admin`. Đọc AGENTS của repo đó nếu sửa chéo. Không phụ thuộc chat cũ hay file root ngoài Git; lịch sử dated không thay thế snapshot/source hiện tại.

## Quy tắc bắt buộc

- Kiểm tra status/HEAD/diff trước; fetch khi đối chiếu remote. Giữ thay đổi người dùng, không reset/clean/stash để làm sạch baseline. Nhánh mới `claude/` (nhánh cũ trước 23/11 dùng `codex/`); stage explicit file đúng phạm vi. Không tự merge/deploy/ghi Production từ checklist.
- Commit theo Conventional Commits: `<type>(<scope>): <mô tả>`, type là `feat`/`fix`/`docs`/`style`/`refactor`/`test`/`chore` (scope tuỳ chọn), dòng đầu ≤ 72 ký tự, thể mệnh lệnh, kết thúc bằng dòng `Co-Authored-By` khi agent tạo commit. **Mọi nội dung đưa lên GitHub viết bằng tiếng Anh**: commit message (tiêu đề và thân), tên nhánh, tiêu đề và mô tả PR, comment review. Tài liệu trong repo (AGENTS, handoff, CHANGELOG, specs) vẫn viết tiếng Việt.
- Giữ TypeScript strict và noEmitOnError, không đưa scaffold `legacy/` trở lại runtime.
- Mọi route ghi quản trị giữ `requireAdmin`, xác minh Supabase và `app_metadata.role=admin`. Không tin user_metadata/email/client flag hoặc trả thành công khi auth unavailable.
- Public CMS chỉ Published; draft và media không được lộ. Lỗi DB/Auth/Storage phải được báo đúng, không sample fallback.
- Bảng mới cần grants/RLS riêng. `anon`/`authenticated` không có quyền ghi Data API. Không sửa Storage metadata trực tiếp bằng SQL, không mở public bucket hoặc policy rộng để chữa lỗi.
- Bucket video và hai migration đã áp dụng (mapping trong handoff). Kiểm tra project/schema/history trước; không db push/reset/apply lại mù. Chỉ thay DB/cloud trong phạm vi người dùng đã yêu cầu.
- Không in `.env`, URL DB có password, token, signed URL hay secret. Không ghi đè cấu hình đã có. Giữ TLS verify và CA; không tắt chứng chỉ để vượt lỗi. `.env` máy cũ trỏ Supabase thật; `npm start` có thể chạy email worker.
- Checkout trả 503 `CHECKOUT_NOT_READY` trừ khi `CHECKOUT_ENABLED=true` và ít nhất một provider (`SEPAY_*` hoặc `VIETQR_*`) đủ cấu hình. Production đã bật từ 25/11 với SePay; chỉ người dùng bật/tắt hoặc thêm provider, không bật ở môi trường khác chỉ vì đã có key. MoMo `/api/payments` cũ vẫn 503 (chờ xoá). Giữ quote server-authoritative, không giao PDF từ redirect trình duyệt. Không gửi campaign hoặc mail thử khi chưa được yêu cầu.

## Kiểm chứng và bàn giao

- Code: `npm run build`, `npm test`; thay auth/DB/route ghi phải chạy `npm run db:test:up`, `npm run db:test:setup`, `npm run test:db`. Tests cần ba repo cùng cấp; dùng PostgreSQL local cố định, không đổi script sang remote.
- Chỉ `db:test:down` khi người dùng không còn dùng DB QA; tmpfs mất dữ liệu khi stop. Không dừng tiến trình dựa trên PID lịch sử.
- Docs-only: kiểm tra link/path, diff, lệnh/scripts và secret; không cần chạy lại app suites.
- Ghi đúng ngày/phạm vi test. `/health` là HTTP, `/ready` là DB connectivity, không phải nghiệm thu CMS/payment.
- Cập nhật tài liệu đã track khi có thay đổi đáng kể. `docs/PROJECT_HANDOFF.md` và `docs/NEW_DEVICE_SETUP.md` được giữ đồng nhất trong ba repo; không thêm credentials hay log người dùng. Handoff là snapshot hiện trạng: sửa/ghi đè dòng liên quan, không thêm mục "Cập nhật ngày" lên đầu; chi tiết theo đợt vào `CHANGELOG.md`. Giữ AGENTS ngắn, chi tiết ở docs.
