# LAH — Tiếp tục trên máy mới

Cập nhật 23/11/2026. Áp dụng cho cả ba repo; đọc `PROJECT_HANDOFF.md` trước. Source, tài liệu và test đã track đi theo Git. `.env`, phiên đăng nhập, plugin/CLI credentials, server đang chạy và dữ liệu QA tạm không đi theo Git.

## 1. Lấy đúng source và context

Cài Git, Node.js/npm tương thích lockfile (máy kiểm thử: Node 22.14.0, npm 11.13.0), Docker Desktop nếu chạy PostgreSQL integration tests. Dùng `npm ci`, không tự nâng package/đổi lockfile để chuẩn bị máy.

Clone ba repo vào cùng thư mục cha, giữ nguyên tên vì backend tests import service của FE/Admin:

```sh
git clone https://github.com/thinhtranphamquang/Landing-page-LAH-fe.git
git clone https://github.com/thinhtranphamquang/Landing-page-LAH-admin.git
git clone https://github.com/thinhtranphamquang/Landing-page-LAH-be.git
```

Các PR tài liệu 08/11 và đợt hiệu năng 18–19/11 đã merge. Snapshot kiểm tra 19/11: Production FE `release:35d00c7`, BE `release:b37296d`, Admin `main:d531532`. Luôn fetch và đối chiếu mới; không reset về SHA lịch sử. FE/BE tiếp tục quy trình PR vào main rồi main → release; Admin main là Production.

Đợt tài nguyên tiếp theo dùng nhánh `codex/landing-resource-loading`: runtime chỉ FE; BE/Admin chỉ đồng bộ docs. FE #21, BE #20, Admin #10 đã được người dùng merge ngày 19/11; Git mới xác nhận FE main 463f1fa/release a27bc24, BE main 6e203dd/release 8e7b27a, Admin main 1dbe4b6. Ngày 20/11 người dùng merge tiếp PR tài liệu bổ sung (FE #23, BE #22, Admin #11) và main → release (FE #24, BE #23); fetch 23/11: FE main d08531e/release a3e1223, BE main 1f53ea6/release 9282231, Admin main ca85d56. Nhánh này đã nằm trọn trong main; tạo nhánh `claude/` mới từ `origin/main` cho việc tiếp theo. Xem `PROJECT_HANDOFF.md` mục 23/11. FE có WebP và WOFF2 đã chuẩn bị; build bình thường chỉ cần `npm ci` và `npm run build`, không cần Python hay gọi Google Fonts. Chỉ khi tái tạo tài sản mới xem FE `scripts/README.md`. API URL local cho nội dung/media phải là URL tuyệt đối có `/api`; client hiện dùng URL này để resolve media Published.

```sh
git -C Landing-page-LAH-fe fetch origin
git -C Landing-page-LAH-admin fetch origin
git -C Landing-page-LAH-be fetch origin
git -C Landing-page-LAH-fe switch release
git -C Landing-page-LAH-admin switch main
git -C Landing-page-LAH-be switch release
```

Các lệnh switch dành cho clone mới, sạch. Với thư mục đã có công việc, kiểm tra `git status --short --branch` và diff trước; không reset/clean/stash để ép đồng bộ. Tạo nhánh công việc mới tiền tố `claude/` (từ 23/11; nhánh cũ dùng `codex/`) từ baseline đã chọn, không làm trực tiếp trên Production branch.

Mỗi repo có `AGENTS.md`, `PROJECT_CONTEXT.md`, bản bàn giao và hướng dẫn này. Mở thư mục repo cần làm hoặc cả thư mục cha, yêu cầu Codex đọc rõ từng `AGENTS.md` liên quan. Không giả định hướng dẫn nằm trên Git root của repo con sẽ tự được nạp. Các skill/CLI/plugin từng có trên máy cũ là hỗ trợ tùy chọn; kiểm tra khả dụng trước khi dùng, không yêu cầu API key nếu kết nối đã hoạt động.

## 2. Cấu hình riêng tư

Chạy `npm ci` trong từng repo. Nếu chưa có cấu hình, sao chép `.env.example` sang `.env.local` cho FE/Admin, `.env` cho BE. **Không ghi đè file đã có**. Ví dụ PowerShell, chạy trong đúng repo:

```powershell
# FE hoặc Admin
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
# BE: chỉ chạy dòng này khi cwd là backend
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Chuyển secret bằng password manager hoặc kênh riêng tư; không qua Git/chat/PR/log. Không copy nguyên credential cache/OIDC token từ `.vercel` hoặc `.codex`. Đăng nhập lại công cụ quản lý khi cần; không cần cloud CLI để chỉ build/unit test.

| Thành phần | Cấu hình cần kiểm tra |
| --- | --- |
| FE | `VITE_API_URL`, bao gồm `/api`, ví dụ `http://127.0.0.1:3001/api`; tuỳ chọn `VITE_SUPABASE_URL` (URL project Supabase, public) để preconnect tới media CDN, để trống khi chạy local |
| Admin | `VITE_API_URL`, `VITE_PUBLIC_SITE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` |
| BE | `PORT`, `CORS_ORIGIN`, `DATABASE_URL`, `DB_SSL`, `DB_SSL_CA_FILE`, `DB_POOL_MAX`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` theo môi trường |
| BE email | `NEWSLETTER_EMAIL_ENABLED`, `RESEND_API_KEY`, `RESEND_FROM`, `NEWSLETTER_PUBLIC_URL`, `NEWSLETTER_TOKEN_SECRET` khi thực sự cần email |

Lệnh BE chạm **cloud thật** qua `.env`, chỉ người dùng chạy sau khi duyệt, không dùng khi thiết lập máy mới: `npm run db:public-media` (audit chỉ đọc, báo cáo cả bucket `lah-public-media` lẫn bảng; ghi bảng `public_media_objects` bằng `node scripts/public-media-migrate.cjs --apply`, dừng nếu bucket chưa có hoặc không public — trên Windows PowerShell 5.1 đừng dùng `npm run db:public-media -- --apply` vì `--` bị nuốt) và `npm run media:reconcile` (tự build rồi đồng bộ lại bucket public; thoát mã lỗi khi tắt hoặc có `failed`; chạy local cần `SUPABASE_SERVICE_ROLE_KEY` trong `.env` BE). Chạy các lệnh BE trong thư mục `Landing-page-LAH-be`, không phải thư mục gốc workspace. Rollout đầy đủ: `PERFORMANCE_2026-11-25.md` (BE).

Vite chỉ nhận URL và publishable key, không DB password/service-role/Resend/signing secret. Biến đúng là **VITE_API_URL**, không phải VITE_API_BASE_URL. Restart Vite sau đổi env. Backend đọc `.env`; không giả định nó tự đọc `.env.local` như Vite.

Nếu cần cloud DB, chứng chỉ `certs/supabase-prod-ca-2021.crt` đã track trong backend; cập nhật đường dẫn `DB_SSL_CA_FILE` theo máy mới, giữ TLS verify. Backend `.env` trên máy cũ trỏ **Supabase thật**: copy nó không tạo môi trường QA. Không bật email worker với production DB/secret để thử local tùy tiện; giữ `NEWSLETTER_EMAIL_ENABLED=false` khi chưa có yêu cầu gửi mail. Không tự tạo lại admin, đổi role hoặc xoay signing secret; signing secret ổn định cần để link cũ còn hợp lệ.

## 3. Build và test không đụng Production

Chạy trong từng repo tương ứng:

```sh
# FE
npm ci
npm run build
# Admin
npm ci
npm test
npm run build
# BE
npm ci
npm test
```

FE chưa có npm test script. PowerShell, trong repo FE, chạy các test đã track:

```powershell
$lahTestFiles = @(Get-ChildItem src -Recurse -Filter *.test.js | ForEach-Object { $_.FullName })
node --test $lahTestFiles
# Nhánh tài nguyên 19/11: sau npm run build, kiểm tra artifact/hints/licenses.
node --test scripts/resource-build.test.js
```

Backend integration tests, Docker Desktop phải sẵn sàng:

```sh
npm run db:test:up
npm run db:test:setup
npm run test:db
# Chỉ dọn khi không còn người dùng/server QA đang cần DB này:
npm run db:test:down
```

Compose project `lah-baseline-test`, PostgreSQL 16, bind `127.0.0.1:55432`, database `lah_test`, tmpfs. Stop sẽ mất dữ liệu QA, cần setup lại. Script test/setup cố định local, không lấy production DATABASE_URL. Test dùng PostgreSQL thật và Auth/Storage fixture; không phải nghiệm thu Supabase cloud. Không chạy migration/reset remote để chữa lỗi setup máy mới.

Cập nhật 18/11: nếu Windows giữ cổng 55432, chọn cổng localhost trống, đặt `$env:LAH_TEST_DB_PORT='5544'` trước **cả** ba lệnh up/setup/test:db trong cùng terminal. Compose và test helper cùng dùng cổng này; host/database/credential QA vẫn cố định local, không lấy DATABASE_URL cloud. Không chạy hai container cùng cổng; kiểm tra `docker ps` và dùng đúng compose project đã tạo khi dọn. Bỏ biến bằng `Remove-Item Env:LAH_TEST_DB_PORT` sau khi xong. Đợt hiệu năng hiện dùng container riêng 5544 như [báo cáo](PERFORMANCE_2026-11-18.md), không phải compose project mặc định.

## 4. Chạy ba ứng dụng local

Sau setup DB local, kiểm tra `.env` BE vẫn dùng kết nối local từ `.env.example`, `DB_SSL=false`, email disabled và CORS cho `http://127.0.0.1:5173,http://127.0.0.1:5174`. Dùng ba terminal:

```sh
# BE
npm run build
npm start
# FE
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
# Admin
npm run dev -- --host 127.0.0.1 --port 5174 --strictPort
```

FE/Admin API trỏ `http://127.0.0.1:3001/api`; Admin public site trỏ `http://127.0.0.1:5173`. `/ready` 200 kiểm tra DB, Admin ở `/admin/login`. Collection rỗng là đúng khi DB mới không có CMS/product. Supabase Auth thật cần URL/publishable key và tài khoản được cấp role; không có demo login.

**Giới hạn local media:** PostgreSQL Docker không bao gồm Supabase Storage/Auth. Chỉ cấu hình Supabase URL thật sẽ khiến upload gọi Storage thật, trong khi reference CMS còn ở DB local; đây không phải môi trường upload cô lập hay đầy đủ. Không thử upload/publish lên cloud như một bước setup mặc định. Muốn QA video phải chuẩn bị Auth/Storage fixture hoặc môi trường Supabase test riêng. Các script fixture/clip ở `output/playwright` trên máy cũ chưa track nên không tự tái tạo từ clone; có thể dùng integration tests đã track để kiểm tra contract trước.

Các port 3002/3003/5175/5176/5177 ghi trong lịch sử là server QA máy cũ, không phải cấu hình bắt buộc. Không dùng PID cũ để dừng tiến trình; kiểm tra cổng/command line trên máy đang dùng. Dữ liệu localStorage/Profile, DB tmpfs và Storage fixture trong memory cũng không đồng bộ sang thiết bị khác.

## 5. Prompt bắt đầu và bàn giao tiếp

```text
Đọc AGENTS.md, PROJECT_CONTEXT.md, docs/PROJECT_HANDOFF.md và docs/NEW_DEVICE_SETUP.md
trong repo đang làm, cùng AGENTS.md của repo liên quan. Kiểm tra Git/source thực tế.
Phân biệt bằng chứng lịch sử với điều mới kiểm tra. Bucket lah-cms-video và hai
migration đã áp dụng: đối chiếu mapping trong handoff, không tự chạy lại.
Tiếp tục yêu cầu hiện tại của tôi; không tự mở payment/campaign hoặc thay CMS thật.
```

Trước khi đổi máy lần tiếp theo: commit/push công việc đã được cho phép, ghi rõ phần chưa commit và cấu hình cần chuyển riêng, cập nhật tài liệu đã track. Sau khi merge: fetch và xác nhận SHA nhánh/Production; build thành công không tự chứng minh deployment hoặc upload thật hoạt động.
