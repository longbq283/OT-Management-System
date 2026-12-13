# OT Workspace trên Supabase

Trang tài khoản và nghiệp vụ là `kiem-tra-tai-khoan.html`. GitHub Pages tự mở trang này từ trang chủ. Khi phát triển trên localhost, mở đường dẫn tài khoản trực tiếp. Bản cục bộ vẫn có ở `?legacy=1#/backup`, dùng IndexedDB để đọc, xuất và khôi phục bản sao cũ. Đồng bộ GitHub cũ chỉ được kích hoạt bằng tham số `shared=1` trên localhost để phục vụ các bài kiểm thử mô phỏng.

## Bản cập nhật trần chung, báo cáo và nhắc duyệt

### Thứ tự triển khai

1. Sao lưu database. Kiểm tra đã có `202612120003_gmail_approval_delivery_claims.sql` và các migration trước đó. Đối chiếu tên và đối tượng trong database nếu lịch sử Supabase dùng mã thời gian khác. Hai migration mới chuyển hàm cũ vào schema riêng, chỉ chạy một lần.
2. Trong SQL Editor, chạy toàn bộ [20261213130521_shared_daily_quota.sql](../supabase/migrations/20261213130521_shared_daily_quota.sql). Đối chiếu trần và danh sách rà soát bên dưới.
3. Chạy [20261213130523_approval_delivery.sql](../supabase/migrations/20261213130523_approval_delivery.sql). Giữ bảng và RPC gửi cũ để tương thích trong khi chuyển phiên bản. Khóa gửi cũ không chứa mã phiếu, nên chọn lúc đã qua 30 phút từ lần nhắc cuối và tránh thao tác nhắc trong khi chuyển bản.
4. Triển khai bản web lên GitHub Pages từ nhánh phát hành. Kiểm tra trang `kiem-tra-tai-khoan.html` nhận mã mới và mở được đường dẫn duyệt rồi cập nhật Edge Function. Cách này giúp liên kết trong thư mới hoạt động ngay khi nhận.
5. Ở thư mục gốc repo, với Supabase CLI đã đăng nhập và liên kết đúng dự án, chạy `supabase functions deploy ot-remind-approval --no-verify-jwt`. Đóng gói cả `index.ts` và `delivery.ts`. Hàm xác thực Bearer bằng Auth và gọi RPC nhắc với quyền người dùng trước khi dùng quyền dịch vụ. Giữ nguyên `OT_GMAIL_USER`, `OT_GMAIL_APP_PASSWORD`, TLS cổng 465 và cấu hình Supabase Auth/OTP. Không đặt bí mật trong mã trình duyệt.

### Nguồn trần và dữ liệu cũ

- Khi nâng cấp, `ot_private.daily_caps` khởi tạo mỗi ngày bằng **mức lớn nhất** của các lịch dự án đã có cho ngày đó. Lịch thiếu mức riêng dùng 120 phút với NT và 240 phút với NN/L. Cách này giữ khả năng chấm của dự án có mức cao nhất. Ví dụ A đặt 60 và B đặt 120 thì tổng tối đa là 120, riêng A tối đa 60. Hãy rà soát các ngoại lệ trước khi mở kỳ.
- Sau khởi tạo, thay đổi lịch dự án không nâng trần chung. Ngày chưa có cấu hình chung lấy 120 phút từ thứ Hai đến thứ Sáu, 240 phút thứ Bảy và Chủ nhật. **Quản trị hệ thống → Lịch & kỳ nhập → Trần OT chung của tất cả dự án** cho phép đặt giờ theo ngày, gồm lễ, ngày làm bù và ngày cấm OT. Muốn cho phép chia 8 giờ cuối tuần, đặt trần chung ngày đó là 8 và kiểm tra mức riêng của từng dự án. Thay đổi trần được ghi nhật ký. Trần thấp hơn có thể khiến phiếu đang chờ cần trả lại để chỉnh.
- Mỗi mã cán bộ và tháng có một hàng khóa ghi trong `ot_private.quota_fences`. Sau khi lấy khóa, trigger kiểm tra từng ngày theo phút nguyên. Mỗi dự án giữ số lớn hơn giữa giờ hiệu lực và giờ xin duyệt của ngày đó. Phiếu trả lại hoặc đã thay thế không giữ giờ. Thành viên mất quyền ở dự án cũ vẫn bị tính giờ, ẩn định danh dự án đó. Ghi Excel theo lô sẽ hoàn tác cả lô khi có lỗi. Bản tổng hợp không có ngày không thể phân bổ để kiểm tra trần ngày. Hạn mức tháng và năm vẫn là cảnh báo.
- Không tự cắt giờ lịch sử. Chủ database chạy truy vấn sau trong SQL Editor để liệt kê ngày vượt mức, đếm bản tổng hợp và xác nhận các quyền. Đối chiếu từng trường hợp với nghiệp vụ trước khi điều chỉnh.

```sql
select * from ot_private.quota_review order by work_day, employee_code;
select count(*) as aggregate_only from public.ot_entries where active and source='summary';
select to_regprocedure('public.ot_month_caps(integer,integer)') as caps_rpc,
       to_regprocedure('public.ot_review_periods(uuid,bigint,integer)') as review_rpc,
       has_function_privilege('authenticated',
         'public.ot_reserve_delivery(uuid,bigint,integer,integer,uuid)','execute') as client_can_reserve,
       has_function_privilege('service_role',
         'public.ot_reserve_delivery(uuid,bigint,integer,integer,uuid)','execute') as service_can_reserve;
```

Hai RPC phải hiện tên, hai cột quyền lần lượt là `false` và `true`.

### Kiểm tra sau triển khai

Dùng dự án thử, hai tài khoản quản trị và hòm thư thử được phép nhận nhắc.

1. Cho một cán bộ thuộc A và B. Kiểm tra 60 + 60 phút được lưu sau xác nhận, 120 + 1 bị chặn. Thử 180 + 300 và 480 + 1 ở ngày đặt 480 phút. Gửi phiếu sửa giảm, kiểm tra giờ đang giữ chỉ giảm sau duyệt. Trả lại phiếu tăng rồi kiểm tra phần giờ được giải phóng.
2. Nhập giờ và đơn vị, tải lại cùng tab, chọn khôi phục hoặc bỏ nháp. Khi có sửa từ phiên khác, đối chiếu trước khi xác nhận. Nháp nằm trong `sessionStorage` của tab, không khôi phục được sau khi đóng tab hoặc đăng xuất. Nếu trình duyệt chặn lưu trữ, giao diện cảnh báo nháp chỉ còn trong bộ nhớ.
3. Với từng vai trò quản trị, đổi nhanh dự án và kỳ. Kiểm tra nút xuất khóa lúc tải, CSV và Excel đúng từ khóa. Tìm kiếm chỉ lọc danh sách cán bộ và tệp phân tích. Số chờ và thao tác nhắc tính cho cả nhóm theo dự án và kỳ. Xóa tìm kiếm, chọn báo cáo tháng của một dự án rồi mở tệp trình ký. Kiểm tra mã có số 0 đầu, công thức và A3 ngang.
4. Nhắc tháng 12 rồi nhắc năm có thêm phiếu tháng 11. Kiểm tra riêng từng người nhận, lời nhắc mới chỉ gửi cho phần chưa nhắc trong 30 phút. Lần bỏ qua không kéo dài cửa sổ. Gmail chấp nhận chỉ xác nhận máy chủ đã nhận thư. Khi SMTP từ chối rõ ràng, có thể thử lại. Khi mất phản hồi, giữ chỗ 30 phút để tránh gửi lặp. Dù email lỗi, kiểm tra lời nhắc trong ứng dụng và trạng thái chờ vẫn còn.
5. Mở thư bằng người duyệt chính và người duyệt thay khi đã đăng xuất. Sau đăng nhập phải vào **Duyệt bảng chấm OT** đúng nhóm, dự án và kỳ. Với nhiều tháng, chọn từ danh sách kỳ. Sau khi duyệt hoặc trả lại, mở lại liên kết và kiểm tra trạng thái. Tài khoản ngoài quyền không được thấy chi tiết. Kiểm tra RPC báo cáo và nhắc ngoài dự án trả `42501`. RPC đọc phiếu và danh sách kỳ ngoài quyền trả danh sách rỗng.
6. Kiểm tra trên điện thoại, dùng phím Tab và Escape để mở, đóng và trở về nút trước đó. Thử lại đăng nhập, đổi mật khẩu bằng mật khẩu cũ và quên mật khẩu bằng OTP trên tài khoản thử.

### Chạy lại kiểm thử

- `npm test` đã gồm `tests/browser/ot-workflows.cjs`. Đặt `OT_SIGNING_CHECK` bằng đường dẫn tuyệt đối đến tệp XLSX thử nếu muốn lưu lại tệp tải từ Chromium. Nên chạy trên bản sao vì bộ tổng hợp ghi kết quả vào docs.
- Chạy `deno check --no-lock --node-modules-dir=none supabase/functions/ot-remind-approval/index.ts` và `deno test --no-lock --node-modules-dir=none supabase/functions/ot-remind-approval/delivery_test.ts tests/edge/reminder_test.ts`. Kiểm thử dùng dịch vụ gửi giả lập.
- Chỉ dùng PostgreSQL thử nghiệm trống. Nạp `supabase/tests/fixture.sql`, sau đó toàn bộ migration theo tên tăng dần. Với `psql -v ON_ERROR_STOP=1`, chạy lần lượt `personal-ot-concurrency.sql`, `approval-reminders.sql`, `quota-fixture.sql`, `shared-quota.sql` trong `supabase/tests`. Cuối cùng chạy `bash supabase/tests/quota-race.sh "$TEST_DATABASE_URL"`. Fixture và bài song song ghi dữ liệu giả, cần database thử riêng mỗi lần.

## Triển khai database

1. Sao lưu database trên Supabase trước khi cập nhật. Chạy `supabase/inspect.sql` trong SQL Editor và đối chiếu bốn bảng hiện có, ACL, RLS, ràng buộc và các hàm đăng ký. Migration được viết theo các tên cột đã cung cấp, khóa dự án và hồ sơ kiểu UUID, khóa kỳ gồm dự án/năm/tháng, cột phiên bản là số nguyên có giá trị mặc định 0. Kiểm tra cả các policy hạn chế hiện có nếu database có thêm policy riêng.
2. Chạy `supabase/migrations/202611250001_ot_workspace.sql` một lần bằng chủ sở hữu các bảng. Migration chạy trong transaction, kiểm tra cấu trúc trước khi thêm quyền đọc, bảng phiên bản OT, nhật ký và các RPC ghi. Nếu lỗi cấu trúc, trùng mã hoặc trùng khóa, điều tra dữ liệu và schema trước khi chạy lại. Migration giữ các dòng hiện tại.
3. Chạy `supabase/migrations/202611260001_project_admins.sql`, sau đó chạy `supabase/migrations/202611260002_workspace_roles_calendar.sql`, `supabase/migrations/202611260003_ot_daily_limits.sql`, `supabase/migrations/202611260004_user_management.sql` và `supabase/migrations/202611270001_account_activation.sql`. Chỉ chạy những migration chưa từng áp dụng, theo thứ tự tên tệp.
4. Trong **Authentication → Email Templates → Confirm signup**, dùng `{{ .Token }}` trong nội dung để gửi mã OTP đăng ký. Giữ xác nhận email bật, kiểm tra cấu hình SMTP và Site URL. Nếu dùng mẫu Việt hóa, ví dụ nội dung là “Mã xác nhận đăng ký OT Workspace của bạn là {{ .Token }}.” Trang xác nhận bằng `type: signup`.
5. Người dự kiến quản trị tự đăng ký bằng địa chỉ BIDV của mình rồi xác nhận OTP thật. Hồ sơ vẫn ở trạng thái chờ duyệt. Sau đó điền đúng email và mã cán bộ 8 số vào `supabase/first-admin.sql` và chạy trong SQL Editor. Script kiểm tra email đã xác nhận và từ chối chạy nếu đã có admin hoạt động. Sau khi cấp quyền, đăng xuất và đăng nhập lại.
6. Admin tạo dự án, duyệt tài khoản và phân công. Chọn vai trò quản trị, lưu lịch của tháng rồi mở kỳ theo dự án, năm và tháng. Để xác minh thực tế, dùng tài khoản kiểm thử được phép nhận email và một dự án thử với dữ liệu giả lập. Kiểm tra nhận OTP, đăng nhập, trạng thái chờ duyệt, ghi trong kỳ mở và từ chối trong kỳ khóa.

Trang dùng khóa publishable công khai. Mật khẩu và OTP chỉ gửi trực tiếp đến Supabase. Access token được lưu trong tab tối đa 30 phút từ lúc đăng nhập hoặc đến khi Supabase hết hạn token, tùy mốc nào đến trước. Tải lại trang trong cùng tab vẫn giữ phiên. Đăng xuất xóa token và dữ liệu của tài khoản khỏi giao diện.

## Đăng ký báo HTTP 500

HTTP 500 khi bấm **Đăng ký** là phản hồi lỗi của máy chủ cho `POST /auth/v1/signup`. Trong Supabase Dashboard, mở **Logs → Auth**, tìm yêu cầu theo thời điểm thử hoặc mã yêu cầu nếu giao diện hiển thị.

- Nếu log ghi `Database error saving new user`, mở **Logs → Postgres** cùng thời điểm để tìm lỗi gốc. Kiểm tra trigger trên `auth.users`, hàm `public.ot_handle_auth_user()` và ràng buộc của `public.ot_profiles`. Ứng dụng gửi `full_name` và `employee_code` đã đủ tám chữ số.
- Nếu log báo Auth Hook thất bại, kiểm tra cấu hình **Before User Created**, hàm `public.ot_require_bidv_email(jsonb)` và quyền thực thi của `supabase_auth_admin`.
- Nếu log ghi `Error sending confirmation email`, kiểm tra cấu hình SMTP, địa chỉ người gửi và nội dung mẫu **Confirm signup**. Khi tài khoản đã được tạo nhưng email chưa đến, dùng **Đã đăng ký? Nhập mã OTP → Gửi lại mã OTP** ngay trong khung Đăng ký.

Dùng thông báo lỗi gốc hoặc mã yêu cầu đã che thông tin riêng tư khi trao đổi. Giữ mật khẩu, OTP và thông tin xác thực SMTP trong giao diện thiết lập tương ứng.

## Quyền và nghiệp vụ

- Hồ sơ chờ duyệt hoặc bị vô hiệu hóa chỉ đọc được hồ sơ của mình. Người dùng hoạt động đọc OT của chính mình trong các dự án được phân công. Quản trị hệ thống quản lý danh mục, duyệt tài khoản, phân công, kỳ nhập và nhật ký. Mục **Phân quyền quản trị dự án** cho phép cấp hoặc thu hồi quyền theo từng dự án sau khi hồ sơ đã được duyệt. Quản trị dự án xem báo cáo và mở/khóa kỳ trong các dự án được giao. Việc duyệt tài khoản, cấp quyền và nhập thay cả kỳ vẫn thuộc quản trị hệ thống. Các bảng cho tài khoản ứng dụng quyền đọc theo RLS. Thao tác ghi đi qua RPC.
- Người dùng nhập theo ngày hoặc đọc dòng khớp mã cán bộ trong Excel. Admin có thể nhập một lô cho cả dự án/kỳ. Hệ thống kiểm tra quyền sở hữu, phân công, trạng thái dự án/kỳ và hai phiên bản ngay trong transaction.
- Mỗi cán bộ chỉ có một phiên bản hiệu lực cho một dự án/kỳ. Người dùng chỉ thay thế phiên bản của mình. Khi admin chọn thay thế cả kỳ, các bản hiện hành của kỳ được lưu vào lịch sử, gồm cả người vắng mặt trong file mới. Xem trước và xác nhận trước khi lưu.
- NN bao gồm L. Khi có dữ liệu ngày, database tính lại NT/NN từ chi tiết. Các báo cáo tái sử dụng bộ tính hạn mức 40 giờ/tháng và 200 giờ/năm, không chặn vì vượt hạn mức. Lọc dự án chỉ lọc phần hiển thị. Hạn mức và cảnh báo trùng ngày dùng toàn bộ dữ liệu tài khoản có quyền đọc.
- Tài khoản có thể tải JSON dữ liệu mình được phép đọc. Admin có thêm nhật ký, phân công và hồ sơ. JSON này dùng để đối chiếu và lưu trữ; khôi phục đầy đủ một dự án Supabase dùng công cụ backup/restore của Supabase. Bản cục bộ vẫn có chức năng khôi phục JSON IndexedDB.

## Quản lý người dùng

- **Quản trị hệ thống → Quản lý → Quản lý người dùng → Thêm người dùng**. Trong biểu mẫu **Thêm người dùng**, tích từng dự án hoặc bấm **Chọn tất cả dự án**. Để trống nếu muốn phân công sau.
- **Quản trị dự án → Thành viên dự án → Tạo tài khoản cho dự án này**. Chọn dự án đang quản lý rồi nhập ba thông tin trên. Chọn một, nhiều hoặc tất cả các dự án đang hoạt động trong phạm vi quản lý. Cán bộ được thêm ngay với quyền thành viên và cần đổi mật khẩu lần đầu. Cán bộ có tài khoản hoạt động có thể được thêm theo mã cán bộ tại cùng màn hình.
- **Chỉnh sửa và duyệt tài khoản** cho phép sửa họ tên, duyệt hoặc khóa quyền truy cập. Mã cán bộ có thể sửa trước khi có lịch sử OT. Khóa tài khoản và gỡ thành viên vẫn giữ lịch sử. Quyền quản trị dự án được cấp riêng trong **Phân quyền quản trị dự án**. Nếu dự án ngừng hoạt động hoặc người gửi đã mất quyền, tài khoản chờ quản trị hệ thống xử lý.

Các liên kết kích hoạt đã gửi trước đây tiếp tục mở màn đặt mật khẩu trong thời hạn hiệu lực. Tài khoản tạo mới qua màn quản trị dùng luồng tạo sẵn bên dưới.

## Tạo sẵn tài khoản và đổi mật khẩu

1. Sau migration `202611270002_members_and_ot_approval.sql`, chạy [202612010001_provisioned_accounts.sql](../supabase/migrations/202612010001_provisioned_accounts.sql), rồi chạy [202612010002_provision_multiple_projects.sql](../supabase/migrations/202612010002_provision_multiple_projects.sql) trong **SQL Editor**. Với project đã bật tạo sẵn tài khoản, chỉ cần migration danh sách dự án và triển khai lại Edge Function ở bước 2.
2. Vào **Edge Functions → Deploy a new function → Via Editor**. Tạo hoặc cập nhật `ot-provision-user` bằng [index.ts](../supabase/functions/ot-provision-user/index.ts). Trong **Details**, tắt **Verify JWT with legacy secret** cho function này. Function tự xác thực yêu cầu tạo tài khoản và database kiểm tra quyền theo dự án. CLI tương đương `supabase functions deploy ot-provision-user --project-ref zlvukgylpcuwpvmkuxgm --no-verify-jwt`.
3. Trong cấu hình đăng nhập **Authentication → Sign In / Providers → Email**, đặt **Minimum password length** là `6` nếu đang cao hơn. Trong **Authentication → Emails → Reset password**, dùng `{{ .Token }}` để gửi mã OTP. Mẫu đăng ký **Confirm signup** vẫn phục vụ người tự đăng ký.
4. Quản trị viên nhập họ tên, mã cán bộ, email BIDV và có thể chọn đơn vị. Ô **Mật khẩu tạm** điền sẵn `123456` và cho sửa. Cả hai vai trò quản trị chọn dự án ngay khi tạo. Danh sách mở đầu chưa chọn dự án nào. Quản trị dự án cần chọn ít nhất một dự án do mình quản lý. Đặt đơn vị **Ban QLPTCB** nếu cần thêm tài khoản vào nhóm duyệt trước ngày sử dụng.
5. Supabase Auth tạo tài khoản bằng bí mật ngẫu nhiên nội bộ. Mật khẩu tạm chỉ xác nhận yêu cầu đổi mật khẩu lần đầu. Người dùng nhận OTP qua email BIDV, nhập mã và đặt mật khẩu mới khác mã tạm, sau đó đăng nhập lại. Có thể dùng **Quên mật khẩu** để lấy OTP nếu cần.
6. Người đã đăng nhập mở **Đổi mật khẩu**, nhập mật khẩu hiện tại và mật khẩu mới, bấm **Lưu mật khẩu** rồi đăng nhập lại. Luồng này xác thực lại bằng mật khẩu cũ. **Quên mật khẩu** tiếp tục dùng OTP.
7. Nếu thư OTP chưa đến, tìm `POST /recover` trong **Logs → Auth** theo thời điểm gửi hoặc mã yêu cầu trên màn hình. Với HTTP 429, kiểm tra **Authentication → Rate Limits**. Với lỗi gửi thư, đối chiếu cấu hình SMTP và nhật ký nhà cung cấp. Với HTTP 200, kiểm tra mục thư rác, vùng cách ly thư BIDV và nội dung mẫu **Reset password** có `{{ .Token }}`.

## Duyệt OT theo nhóm và kích hoạt tự động

1. Trong **SQL Editor**, chạy [202611270002_members_and_ot_approval.sql](../supabase/migrations/202611270002_members_and_ot_approval.sql) sau migration `202611270001_account_activation.sql`. Chạy mỗi migration một lần. Website tải tính năng mới khi Supabase đã nhận các RPC bổ sung.
2. Cán bộ xác minh email BIDV bằng OTP hoặc liên kết kích hoạt. Sau xác minh, người tự đăng ký được kích hoạt hồ sơ khi vào workspace và cần được phân công dự án. Mã cán bộ đã có chủ vẫn cần quản trị hệ thống đối chiếu.
3. **Quản trị hệ thống → Quản lý → Quản lý người dùng** cho phép sửa họ tên, mã cán bộ và đơn vị, gửi mã đặt lại mật khẩu tới email BIDV, tạm khóa, mở khóa hoặc xóa tài khoản khỏi OT Workspace. Xóa thu hồi quyền dự án và giữ lịch sử OT. Mật khẩu mới do cán bộ đặt bằng mã nhận qua email. Email hiển thị là định danh Supabase Auth hiện tại.
4. **Phân công dự án** của quản trị hệ thống và **Thành viên dự án** của quản trị dự án có danh sách chọn nhiều. Tìm bằng mã cán bộ hoặc họ tên để phân công cùng lúc. Quản trị dự án chỉ thao tác trên dự án được giao.
5. Đặt đơn vị hồ sơ của các cán bộ cần cấu hình thành **Ban QLPTCB** trước khi dùng **Cấu hình nhóm duyệt**. Migration gợi ý đơn vị hồ sơ từ bản OT có hiệu lực gần nhất. Chọn trưởng nhóm, người duyệt thay và các cán bộ của nhóm trong dự án. Nhóm chưa bật duyệt và đơn vị khác tiếp tục lưu trực tiếp.
6. Trưởng nhóm vào **Thành viên → Duyệt bảng chấm OT**, chọn dự án và kỳ. Bảng chấm chỉ xem, có đủ ngày, giới hạn và tổng OT. Có thể duyệt riêng, duyệt các phiếu chọn, duyệt toàn bộ phiếu chờ trong kỳ hoặc trả lại kèm lý do. Phiếu của chính người duyệt cần người khác được phân công. Quyền duyệt và việc ghi bản hiệu lực được kiểm tra trên Supabase.
7. Khóa kỳ dừng gửi mới nhưng vẫn cho phép xử lý các phiếu đã gửi. Nếu lịch hoặc giới hạn đã đổi, trả lại phiếu để cán bộ gửi lại theo lịch mới. Bản đang hiệu lực được giữ đến khi bản sửa được duyệt. Các dòng Excel thuộc nhóm duyệt cũng được chuyển vào hàng chờ. Phần **Chuyển dữ liệu cũ** của quản trị hệ thống nằm trong **Nhập Excel**.

## Chọn vai trò và lịch làm việc

Khi cập nhật cơ chế lưu OT cá nhân, chạy [202612030001_personal_ot_concurrency.sql](../supabase/migrations/202612030001_personal_ot_concurrency.sql) sau migration `202612010002_provision_multiple_projects.sql`. Màn chấm kiểm tra phiên bản của bảng và phiếu duyệt của từng cán bộ. Nhập Excel theo lô vẫn kiểm tra phiên bản của toàn kỳ. Bản web tương thích với backend cũ và sử dụng cơ chế lưu cũ cho tới khi Supabase nhận migration.

- Một hồ sơ có thể đồng thời giữ ba vai trò. **Quản trị hệ thống** quản lý toàn hệ thống. **Quản trị dự án** xem báo cáo và chỉnh lịch, mở/khóa kỳ ở các dự án được giao quyền quản trị. **Thành viên** chỉ xem, xuất và nhập giờ của chính mình trong các dự án được phân công làm thành viên. Quản trị hệ thống có thể cấp quyền quản trị dự án và phân công thành viên cho chính tài khoản mình nếu cần cả ba vai trò.
- Sau đăng nhập, chọn **Thành viên → Nhập giờ OT của tôi** hoặc **Quản trị dự án → Cấu hình lịch và kỳ của dự án**. Có thể mở thẳng bằng đường dẫn `kiem-tra-tai-khoan.html#nhap-ot` hoặc `kiem-tra-tai-khoan.html#cau-hinh-du-an`. Trang kiểm tra quyền sau khi đăng nhập. Tài khoản chỉ có một vai trò được mở thẳng giao diện tương ứng. Đổi vai trò tải dữ liệu theo phạm vi mới. Quyền đã cấp cho tài khoản được Supabase kiểm tra độc lập với lựa chọn trên giao diện.
- Trong **Lịch & kỳ nhập**, chọn dự án, năm và tháng. Bảng hiện tất cả ngày trong tháng để chỉnh từng cột thành **NT** (ngày thường), **NN** (ngày nghỉ) hoặc **L** (ngày lễ). Lịch gợi ý lấy thứ Bảy và Chủ nhật là ngày nghỉ. Quản trị viên xác nhận các ngoại lệ và ngày lễ theo lịch của đơn vị trước khi bấm **Lưu lịch tháng**. Mục **Xem đủ 12 tháng** hiển thị cả năm. Dòng **Giới hạn (giờ)** cho phép chỉnh riêng từng ngày. Mặc định ngày thường 2 giờ, ngày nghỉ và ngày lễ 4 giờ; 0 giờ cấm nhập OT ngày đó.
- Sau khi lưu lịch, bấm **Mở kỳ** ngay dưới bảng. Muốn sửa ngày lễ phát sinh, khóa kỳ, lưu lịch mới rồi mở lại. Kỳ cũ còn mở mà chưa có lịch cần khóa để bổ sung lịch trước khi tiếp tục nhập. Lịch chỉnh mới áp dụng cho lần nhập mới; báo cáo đã lưu giữ phân loại gốc.
- Trong **Nhập OT**, thành viên thấy ngay bảng của kỳ đang mở nếu có, có thể đổi dự án hoặc tháng rồi nhập số giờ vào từng cột ngày hoặc dán một hàng giờ từ Excel. Có thể nhập số thập phân như `1,5` hoặc giờ:phút như `1:30`. Khi kỳ khóa hoặc thiếu lịch, vẫn có thể nhập nháp trong phiên đăng nhập. Dùng **Tải lại dữ liệu** sau khi quản trị viên lưu lịch và mở kỳ. Bảng dự kiến cập nhật ngay bên dưới. Với ngày trùng dự án, xác nhận một lần trong hộp thoại. Với các ngày khác, tích xác nhận rồi bấm **Xác nhận lưu OT** khi kỳ đã mở và dữ liệu hợp lệ. Sửa giờ hoặc đơn vị sẽ bỏ dấu xác nhận cũ. Chức năng nhập tệp Excel nằm trong vai trò quản trị hệ thống. Hệ thống lấy loại ngày theo lịch đã lưu và kiểm tra lại tại Supabase. Nhập Excel mới cần số giờ theo ngày để kiểm tra giới hạn. Luồng chuyển dữ liệu lịch sử của quản trị hệ thống vẫn nhận bản tổng hợp không có ngày; hệ thống không suy ra giới hạn từng ngày từ dữ liệu này.

## Bảng chấm công trình ký

- Thành viên điền **Đơn vị (Ban/TT)** ngay trên bảng nhập. Đơn vị được gợi ý từ kỳ đã lưu gần nhất đến thời điểm đang nhập. Nếu chuyển đơn vị, sửa trước khi lưu kỳ mới. Hồ sơ của các kỳ trước giữ đơn vị tại thời điểm lưu.
- Quản trị hệ thống hoặc quản trị dự án vào **Báo cáo**, chọn một dự án, tháng, năm rồi bấm **Xuất bảng trình ký**. Ở **Tất cả dự án**, chọn dự án cụ thể trong ô **Dự án** để bật nút xuất. Tệp Excel chứa toàn bộ giờ đã lưu của dự án trong tháng đã chọn, theo bố cục họ tên, mã cán bộ, đơn vị, từng ngày, loại ngày, tổng NT/NN và khu vực **Lập bảng** / **Phó Giám đốc Ban**. Bản xuất đặt in ngang A3 và giữ mã cán bộ dạng văn bản.
- Để tránh một bảng có tổng sai, cần có chi tiết theo ngày, đơn vị và loại ngày thống nhất trong dữ liệu đã lưu. Nếu lịch đã đổi sau khi một số người nhập và các bản ghi cùng ngày có phân loại khác nhau, rà soát và lưu lại trước khi xuất. Báo cáo phân tích thường vẫn có thể xuất riêng.

## Nhắc duyệt từ báo cáo

1. Áp dụng [202612120001_approval_reminders.sql](../supabase/migrations/202612120001_approval_reminders.sql) trong **SQL Editor** sau `202612030001_personal_ot_concurrency.sql`, rồi triển khai bản web lên GitHub Pages. Các RPC mới kiểm tra quyền quản trị tại Supabase. Khi chọn vai trò quản trị dự án, tài khoản phải có phân quyền đang hoạt động trên dự án.
2. Áp dụng `202612120002_approval_request_details_and_email.sql` và triển khai Edge Function `ot-remind-approval` với `--no-verify-jwt` vì hàm tự xác minh phiên bằng Supabase Auth. Trong **Edge Functions → Secrets**, đặt `RESEND_API_KEY` và `OT_APPROVAL_EMAIL_FROM` với địa chỉ gửi thuộc miền đã xác minh tại Resend. Để dùng Gmail, áp dụng thêm `202612120003_gmail_approval_delivery_claims.sql` rồi cập nhật Edge Function. Đặt `OT_GMAIL_USER` thành địa chỉ Gmail gửi và `OT_GMAIL_APP_PASSWORD` thành mật khẩu ứng dụng của tài khoản đó. Hàm ưu tiên Gmail khi các secret này được cấu hình và dùng TLS trực tiếp qua cổng 465. Sau khi nâng cấp theo hướng dẫn đầu trang, hệ thống chống trùng theo từng phiếu và người nhận trong 30 phút. Cấu hình SMTP của Supabase Auth tiếp tục phục vụ OTP. Khi thiếu cấu hình email, ứng dụng vẫn lưu lời nhắc và báo rõ trạng thái email.
3. Dùng hai dự án thử và một kỳ có cả bảng đã lưu lẫn bảng đang chờ. Mở **Báo cáo** bằng từng vai trò quản trị. Đối chiếu tên nhóm, người duyệt chính, người duyệt thay và số bảng chờ khi đổi bộ lọc. Bấm **Xem bảng OT** để xem chi tiết theo ngày. Bấm xuất để kiểm tra cảnh báo, sau đó bấm **Nhắc duyệt** cho nhóm.
4. Đăng nhập bằng người duyệt chính và người duyệt thay, mở **Duyệt bảng chấm OT** và chọn đúng dự án, tháng, năm. Kiểm tra cột **Nhắc duyệt** hiện thời điểm đã nhắc và bảng vẫn ở trạng thái **Chờ duyệt**. Với kỳ có số bảng chờ bằng 0, bản xuất bắt đầu ngay. Mở tệp và đối chiếu tên dự án, kỳ và tổng giờ.
5. Dùng tài khoản chỉ quản trị dự án A để kiểm tra dự án B vắng mặt trong bộ lọc. Trên môi trường kiểm thử, dùng JWT của tài khoản này gọi `ot_report_approval_groups` và `ot_remind_approval_group` cho B. Cả hai RPC phải từ chối với SQLSTATE `42501`. Bộ kiểm thử [approval-reminders.sql](../supabase/tests/approval-reminders.sql) tái hiện các kiểm tra quyền và luồng nhắc trên PostgreSQL đã nạp fixture và toàn bộ migration.

## Chuyển dữ liệu cũ

1. Xuất JSON từ thiết bị gốc hoặc giữ một bản JSON dữ liệu chung GitHub ở nơi được phép lưu trữ. Giữ nguyên bản sao nguồn chứa lịch sử đầy đủ. Không commit bản sao, file Excel hoặc dữ liệu cán bộ.
2. Tạo dự án ở Supabase với mã khớp mã cũ, duyệt tài khoản đã xác nhận email và phân công đúng dự án. Mở tạm những kỳ cần nhập. Đối chiếu danh tính trước nếu hai mã cũ như `23` và `00000023` cùng tồn tại. Công cụ dừng khi gặp xung đột mã chuẩn hóa, mã bất hợp lệ, dự án chưa khớp hoặc cán bộ thiếu phân công.
3. Vào **Sao lưu dữ liệu → Chuyển dữ liệu cũ**. Chọn JSON backup v1/v2/v3 hoặc JSON wrapper dữ liệu chung. Xem trước số dòng, giờ OT và trạng thái của từng kỳ. Công cụ chỉ chuyển các bản đang hiệu lực vào kỳ trống đang mở. Kỳ đã khớp được nhận diện khi kiểm tra lại. Nếu kỳ có dữ liệu khác, rà soát riêng trước khi thực hiện thao tác thay thế.
4. Xác nhận từng kỳ. Sau khi ghi, ứng dụng đọc phiên bản vừa nhập và đối chiếu từng dòng với nguồn, gồm NT, NN, phần chưa phân loại và chi tiết ngày. Xuất báo cáo tháng/năm để đối chiếu thêm, tải bản sao Supabase và khóa lại các kỳ lịch sử. Giữ lịch sử cũ trong bản JSON nguồn.
5. Dữ liệu từng công khai ở GitHub và lịch sử Git vẫn có thể được đọc. Triển khai đăng nhập không thay đổi quyền truy cập các phiên bản cũ. Chủ repository cần xử lý việc công khai theo quy trình bảo mật dữ liệu của đơn vị.

## Kiểm thử

- `npm test` chạy kiểm thử đơn vị, Chromium, tổng hợp và dài hạn. Kịch bản `tests/browser/supabase.cjs` mô phỏng API Supabase và dùng workbook giả lập. Hai bộ tổng hợp/dài hạn ghi báo cáo QA vào thư mục `docs`, nên có thể chạy toàn bộ trên một bản sao tạm của checkout.
- Fixture trong `supabase/tests` tái tạo schema hiện có theo mô tả. Trên **database PostgreSQL thử nghiệm trống**, chạy `fixture.sql` và hai migration đầu, rồi chạy `permissions.sql` và `project-admins.sql`. Áp dụng migration vai trò/lịch sau đó và chạy `workspace-calendar.sql`. Áp dụng migration giới hạn OT rồi chạy `daily-limits.sql`. Dùng `psql -v ON_ERROR_STOP=1` cho tất cả. Bộ test kiểm tra quyền ở SQL thật. Hook Email và API xác thực Supabase cần kiểm tra riêng trên dự án thật.
- Chạy [personal-ot-concurrency.sql](../supabase/tests/personal-ot-concurrency.sql) sau toàn bộ migration để kiểm tra lưu từ cùng một phiên bản kỳ, xung đột cùng cán bộ, quyền truy cập, phiếu chờ duyệt và kỳ khóa.
- Để chạy thử tải trên stack riêng có GoTrue và PostgREST, dùng schema OT và các migration cùng schema Auth thật. Nạp [supabase-ot-seed.sql](../tests/load/supabase-ot-seed.sql) vào database thử nghiệm trống, rồi chạy `node tests/load/supabase-ot.mjs`. Mặc định Auth chạy ở `127.0.0.1:45431` và REST ở `127.0.0.1:45432`. Có thể đặt `OT_LOAD_AUTH_URL` và `OT_LOAD_REST_URL` cho stack thử nghiệm khác. Bài thử đo lượt đăng nhập trong 55 giây, 200 lượt mở bảng cùng lúc, 200 lượt lưu chia ba dự án và dồn vào một dự án, rồi đối chiếu số bảng, tổng phút và quyền đọc. Kịch bản đăng nhập dồn cuối cùng báo riêng số lỗi giới hạn tần suất theo IP.
- Cấu hình chạy thử dùng PostgreSQL 17, GoTrue 2.177 và PostgREST 12.2. PostgreSQL có 100 kết nối tối đa, GoTrue và PostgREST mỗi dịch vụ dùng pool tối đa 32. GoTrue dùng `GOTRUE_RATE_LIMIT_TOKEN_REFRESH=1200` để đo lượt đăng nhập từ một IP trên môi trường thử nghiệm. Đo lại trên cấu hình và mạng thực tế trước khi mở kỳ đồng loạt.
