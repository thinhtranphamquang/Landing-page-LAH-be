# Tối ưu tải landing — 18/11/2026

## Phạm vi và trạng thái

Source trên nhánh `codex/landing-load-performance` của cả ba repo; chưa merge/deploy Production. Ngày 19/11, người dùng chọn ba PR vào `main`, sau đó FE/BE qua PR riêng `main → release`; Admin dùng `main` làm Production. Không sửa CMS, video, bucket, policy hoặc migration Production. Baseline đã fetch, sạch và khớp origin trước khi sửa: FE `73b326038eec28077757974288315d346b133ad1`, Admin `30c38f78e761c085cfda6d041236c027ffe62d34`, BE `12ea71e06cafee20f899718e59f18fbac927ec00`.

Đã đọc [obra/superpowers](https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7), bản local ở workspace `tools/skills/superpowers` (không cài plugin/hooks toàn cục). Áp dụng systematic-debugging, test-driven-development, verification-before-completion và requesting-code-review; dùng finishing-a-development-branch khi chuẩn bị commit/PR ngày 19/11; dùng thêm hướng dẫn Supabase, Vercel caching và Playwright cho phần liên quan.

## Thay đổi theo thứ tự ưu tiên

1. **Chia sẻ request CMS đang chạy:** NEWS carousel, MUSIC và VIDEO dùng chung pending request theo endpoint. Lần mở landing chỉ gọi `/news`, `/music`, `/videos` mỗi endpoint một lần: 5 → 3 request. Mỗi section vẫn phân trang riêng. Kết quả hoàn tất/lỗi không bị giữ trong bộ nhớ frontend, để Retry và lần tải mới thấy trạng thái hiện tại.
2. **Tái sử dụng media sau kiểm tra quyền:** mọi lần đọc ảnh/video công khai vẫn kiểm tra Published; video còn kiểm tra Ready. Ảnh UUID bất biến được cache riêng trong mỗi process tối đa 25 MiB/128 mục/60 giây; Admin không dùng hoặc điền cache này. Collection public và ảnh public dùng `private, no-cache, must-revalidate` + ETag: trình duyệt có thể dùng lại bytes sau xác minh, không được tự phục vụ bản cũ. Lỗi/404/Admin vẫn no-store.
3. **Giảm ký link lặp:** video vẫn ký quyền đọc 60 giây; backend giữ cùng URL tối đa 30 giây từ trước khi bắt đầu ký, tối đa 128 mục/256 KiB, chỉ sau kiểm tra Published/Ready mỗi request. Giảm gọi Storage và tránh đổi cache key liên tục. Không log URL/token. Có `Server-Timing` tách DB và media/signing để đo tiếp các lần chậm.
4. **Chuẩn bị trước, giữ player:** video chưa gắn `src` ở hero; chuẩn bị khi cách section khoảng một chiều cao viewport hoặc có pointer/focus/click VIDEO. Intent được giữ cả khi API chưa trả về. Reduced motion/Data Saver/2G không tải trước theo phỏng đoán. Player giữ nguyên khi rời/quay lại; offscreen, tab ẩn, popup và reduced motion đều pause. Media lỗi có một lần reload URL API gốc cho clip managed, chỉ khi visible; lần lỗi tiếp theo về poster, không retry vô hạn.
5. **Clip cắt sẵn:** Admin bỏ hai mốc cắt và thao tác lấy frame; preview lặp toàn bộ clip. Upload/complete vẫn riêng với Save/Publish. Admin gửi hai field legacy là null; backend chấp nhận field số cũ để tương thích rollout nhưng lưu null khi sửa. FE bỏ qua mọi mốc đã lưu và không mặc định 15 giây đầu. Không xử lý/transcode video server.

## Quyết định cache và giới hạn

Không bật `s-maxage` cho toàn bộ CMS/URL kiểm tra quyền: cache edge bỏ qua handler có thể tiếp tục trả nội dung sau khi chuyển Draft. Đợt này dùng cache media **sau** kiểm tra trạng thái và ETag revalidation. Cache RAM chia sẻ giữa khách đi qua cùng function instance, không phải cache toàn cầu; cold instance vẫn đọc Storage/DB. Chưa triển khai cache CDN chung cho JSON CMS với invalidation đa vùng.

Tái sử dụng signed URL tạo điều kiện dùng lại cache Storage, nhưng test fixture chỉ chứng minh giảm lượt ký, chưa chứng minh CDN HIT Production. Theo [Supabase Smart CDN](https://supabase.com/docs/guides/storage/cdn/smart-cdn), thời hạn token và TTL CDN độc lập; bytes/link đã cấp không thể thu hồi tức thì, và cache CDN có thể tồn tại quá hạn token. Backend từ chối **yêu cầu cấp mới** sau unpublish. Không kéo dài TTL ký hoặc thay metadata cacheControl upload trong đợt này. [Vercel Cache-Control](https://vercel.com/docs/caching/cache-control-headers) mô tả khác biệt giữa browser và CDN cache.

Đây không phải bằng chứng đã giải quyết mọi timeout API Production. `Server-Timing` giúp tách thời gian DB/Storage; cần đo cold/warm sau khi release để kết luận. Clip dài đang có trên CMS thật chưa được thay. Khi FE mới được release, clip cũ cũng phát **toàn bộ file**; cần chủ động chuẩn bị và upload clip ngắn trước rollout FE nếu không muốn hiển thị toàn bộ clip cũ. Khuyến nghị biên tập: 5–15 giây, 720p, khoảng 2–5 MB; giới hạn upload hiện tại vẫn 50 MiB, 1–1.800 giây.

## Kiểm chứng đã chạy

Node tests, build cả ba repo và bộ DB được chạy lại thành công ngày **19/11/2026** trước commit. Browser QA/đo A/B bên dưới thực hiện ngày 18/11.

- FE: 40/40 Node tests; build pass.
- Admin: 34/34 tests; build pass. Cảnh báo chunk >500 kB đã có từ trước, không phải lỗi build.
- BE: build + `npm test`: 47 pass, 7 bài DB được skip; `npm run test:db`: 59/59 pass, không skip. Hai unit test media cache thuộc npm test, kiểm tra dedupe, TTL, retry, giới hạn dung lượng/số mục.
- DB thật PostgreSQL 16 local; Auth/Storage/TUS là fixture. Kiểm tra upload/Ready, Published→Draft, conditional image request không vượt quyền, DB unavailable không được trả cache, malformed image trả 502, public signing tái sử dụng, Admin/RLS/write guards.
- Browser Chrome local 1440×900 và mobile 375×812: 3 request CMS; không source video ở hero; preload trước khi section visible; qua legacy end=4 giây; native loop hết file; chỉ một `loadstart` qua exit/re-entry; modal/reduced motion/visibility handler pause; mobile keyboard focus và Data Saver. Wide 2560×1080 không gắn nguồn ở hero. Fixture dài 75 giây phát qua giây 16,2 và loop tại cuối file, không cắt mặc định ở 15 giây.
- Lỗi focus VIDEO trước API: fixture tái hiện false trước sửa, true sau sửa. Lỗi redirect Storage 403: trước sửa 1 request/không phục hồi; sau sửa 2 request/phát lại. Khi tiếp tục 403: chỉ 2 request rồi poster. Đây là lỗi HTTP fixture, không phải kiểm chứng token hết hạn thật trên Supabase.
- Admin component thật + API/TUS fixture: upload file 15 giây, full-file preview/loop, Save bỏ mốc cũ, remove link, không tràn ngang 375px. Không nghiệm thu live login/upload trong lượt này.
- Số đo minh họa **local, sau hover preload**, bao gồm chuyển section: click→play 615 ms; quay lại→play 296 ms. Không so sánh trực tiếp với Production 7,2 giây/4,0 giây trong điều tra 09/11 vì file, mạng và cache khác nhau.
- Review độc lập theo Superpowers: đã sửa intent trước API, rootMargin tính theo chiều cao, 502 ảnh lỗi; không còn blocker. Không có migration/schema cloud mới.

## Đo A/B với nội dung Published thật — 18/11, 23:37 Asia/Bangkok

Đã chạy hai production build local: trước sửa tại 4180 (FE HEAD `73b3260`) và working tree sau sửa tại 4181. Cả hai đi qua proxy chỉ đọc cùng API Production hiện tại; đây không phải phép đo backend mới. Không sửa CMS/cloud. Mỗi bản 5 lượt, thứ tự xen kẽ, browser context mới từng lượt, HTTP cache trình duyệt tắt, Chrome 157.0.8103.79, 1440×900, mạng thực không throttle. Cả 10 lượt hoàn tất, không có lỗi CMS.

| Chỉ số (trung vị) | Trước | Sau | Giảm |
| --- | --- | --- | --- |
| Request collection CMS | 5 | 3 | 40% số request |
| NEWS/MUSIC/VIDEO dựng xong dữ liệu DOM | 1.288 ms | 1.031 ms | 20,0% thời gian |
| Bấm VIDEO lần đầu → playing | 5.315 ms | 4.005 ms | 24,6% thời gian |
| NEWS → quay lại VIDEO → playing | 3.998 ms | 284 ms | 92,9% thời gian |
| Media loadstart qua hai lần vào Video | 2 | 1 | Player được giữ lại |

Độ dao động: CMS readiness trước 1.068–2.001 ms, sau 864–2.821 ms; một lượt sau chậm hơn lượt trước. First-video trước 4.888–7.821 ms, sau 2.394–4.579 ms. Re-entry trước 3.722–5.681 ms, sau 278–285 ms. CMS readiness chỉ đo dữ liệu DOM, không đo hoàn tất mọi ảnh lazy-loaded; timing video bắt đầu ở click và gồm chuyển section. 5 lượt là mẫu nhỏ, không phải cam kết Production/SLA hoặc % cải thiện chung toàn trang.

Video của cả hai preview được cấp qua API thật rồi redirect tới private Supabase bucket `lah-cms-video`; không dùng fixture video local. HEAD Storage: 27.831.858 bytes; browser duration 75,73873 giây. CMS vẫn lưu mốc cũ 10–25 giây: FE trước sửa lặp đoạn này, FE sau sửa lặp toàn file. Repo còn `public/videos/lah-video-teaser.mp4` (68.483.226 bytes) và hai clip QA trong output; chúng không phải file đang được CMS chọn. Không tải bản cloud về local trong lượt này.

Số liệu thô đã bỏ query/token ở FE `output/load-comparison-20261118/measurements-20261118.json` (ignored). Phần cache backend mới, Vercel cold start và lợi ích clip cắt ngắn chưa nằm trong phép so sánh này.

## Chạy lại và rollout

Các tests Node/DB theo `NEW_DEVICE_SETUP.md`. Windows máy này giữ dải cổng 55431–55530; đã dùng container tạm riêng `lah-performance-qa-20261118` ở **127.0.0.1:5544**, tmpfs. Thiết lập `$env:LAH_TEST_DB_PORT='5544'` chỉ cho terminal QA, không đổi `.env`; helper chỉ cho đổi cổng số, giữ host/user/database fixture local. Container QA còn chạy; không dùng lệnh down của project khác hoặc PID lịch sử để dọn.

Để tái kiểm browser: dùng fixture video cục bộ và API/TUS giả lập, không dùng CMS Production làm dữ liệu thử. Kiểm tra hero → hover/focus VIDEO trước/sau API → Video → NEWS → Video → Play/Escape; reduced motion, tab hidden, viewport rộng/mobile; giả lập 403 một lần rồi thành công, 403 liên tục, lỗi DB và unpublish. Artifacts/script QA của lượt này nằm trong `output/playwright/` ignored trên máy hiện tại; bảng trên ghi kết quả, không phụ thuộc artifact để hiểu contract.

Trước rollout: thay clip dài bằng clip cắt sẵn phù hợp; release BE và Admin trước hoặc cùng đợt FE vì FE cũ vẫn mặc định 15 giây khi không có mốc. Không cần apply lại migration/bucket. Sau rollout được phê duyệt, đo fresh-browser/mobile network thực, response timing và cache hit; kiểm tra quyền draft/unpublish bằng quy trình nghiệm thu được phép. Chưa có thao tác merge/deploy trong đợt sửa này.
