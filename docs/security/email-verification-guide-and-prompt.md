# Quy trình cài đặt chức năng Xác nhận Email (Bấm Link qua Gmail) & Prompt triển khai — Smart Healthcare

Tài liệu này hướng dẫn quy trình cài đặt chức năng **xác nhận email bằng liên kết (Verification Link) gửi qua Gmail SMTP** cho tài khoản bệnh nhân, tuân thủ kiến trúc Modular Monolith của **Smart Healthcare** (`IdentityPatients`, `Shared`, `SmartHealthcare.Worker`, `frontend/patient-web`) và quy ước trong [conventions.md](../conventions.md).

---

## 1. Kiến trúc & Chính sách nghiệp vụ

### Hiện trạng dự án
- Entity [AppUser.cs](../../backend/src/Modules/IdentityPatients/IdentityPatients.Domain/Entities/AppUser.cs) đã có sẵn `Email` (`string?`) và `EmailConfirmed` (`bool`), hiện được gán `false` khi đăng ký tại `AuthService.RegisterPatientAsync`.
- Hệ thống đã có sẵn `IUnitOfWork`, `OutboxWriter`/`OutboxDispatcher` (`Shared.Infrastructure`) và background worker `SmartHealthcare.Worker` trong [compose.yaml](../../compose.yaml).

### Chính sách đã chốt
1. **Hình thức xác nhận:** Gửi **link xác nhận một lần** qua Gmail SMTP.
   - Link trong email **trỏ về trang Frontend** (`/verify-email?token=...`), không trỏ trực tiếp về API `GET` của Backend. Frontend đọc `token` từ URL và chủ động gọi `POST` lên API — tránh trình quét bảo mật / link preview của Gmail tự kích hoạt làm hỏng token trước khi người dùng bấm.
2. **Chặn đăng nhập khi chưa xác nhận email:**
   - Khi đăng ký có nhập `Email`: tạo `AppUser` với `EmailConfirmed = false`, gửi link xác nhận về Gmail và **chưa cho phép đăng nhập sử dụng hệ thống** cho tới khi bấm link.
   - Khi gọi `POST auth/patient/login`: nếu `user.Email != null && !user.EmailConfirmed`, trả về `403 Forbidden` (`ProblemDetails` với `code = "EmailNotConfirmed"`) để Frontend hiển thị nút gửi lại email xác nhận.
   - Trường hợp người dùng đăng ký chỉ bằng số điện thoại (`Email == null`) giữ nguyên luồng hiện tại.

---

## 2. Quy trình cài đặt chi tiết

### Bước 1: Chuẩn bị cấu hình Gmail SMTP
1. **Tạo App Password trên Gmail:**
   - Bật **2-Step Verification** trên tài khoản Google dùng để gửi thư.
   - Vào **Google Account → Security → App passwords**, tạo mật khẩu ứng dụng 16 ký tự.
   - Thông số Gmail SMTP:
     - `SmtpHost`: `smtp.gmail.com`
     - `SmtpPort`: `587` (STARTTLS) hoặc `465` (SSL)
     - `Username`: `<dia-chi-gmail>@gmail.com`
     - `Password`: `<app-password-16-ky-tu>`
2. **Lưu cấu hình an toàn (không commit secret vào `appsettings.json`):**
   - Máy dev: dùng `dotnet user-secrets` cho `SmartHealthcare.Api` và `SmartHealthcare.Worker`:
     ```powershell
     $api = "backend/src/Bootstrapper/SmartHealthcare.Api"
     $worker = "backend/src/Bootstrapper/SmartHealthcare.Worker"
     $gmail = "your-address@gmail.com"
     dotnet user-secrets set "Email:FrontendBaseUrl" "http://localhost:3000" --project $api
     dotnet user-secrets set "Email:Enabled" "true" --project $worker
     dotnet user-secrets set "Email:Username" $gmail --project $worker
     dotnet user-secrets set "Email:FromAddress" $gmail --project $worker
     dotnet user-secrets set "Email:Password" "<Gmail App Password>" --project $worker
     ```
     Worker mặc định dùng STARTTLS qua cổng 587. Với cổng 465, đặt thêm `Email:SmtpPort=465` và `Email:UseSsl=true`. Áp dụng migration của `IdentityPatientsDbContext` bằng `dotnet ef database update` trước khi chạy API và Worker ở môi trường Development.
   - Docker/Staging/Prod: khai báo các biến môi trường `Email__*` tương ứng trong `compose.yaml` và `.env`.
3. **Khai báo package gửi mail:**
   - Thêm `MailKit` vào `backend/Directory.Packages.props` (repo bật `ManagePackageVersionsCentrally=true`) và tham chiếu trong `Shared.Infrastructure.csproj`.

### Bước 2: Tạo Port & Dịch vụ gửi Email ở tầng `Shared`
Tuân thủ quy ước tách module trong `docs/conventions.md`:
- **`Shared.Abstractions`:** Định nghĩa `EmailMessage` (To, Subject, HtmlBody, PlainTextBody) và interface `IEmailSender`.
- **`Shared.Infrastructure`:**
  - Tạo `EmailOptions` (bind từ section `"Email"`).
  - Cài đặt `MailKitEmailSender : IEmailSender` kết nối Gmail SMTP qua `MailKit.Net.Smtp.SmtpClient` (hỗ trợ STARTTLS port 587 / SSL port 465).

### Bước 3: Tạo bảng `[identity].[EmailVerificationToken]` & Migration
- **Entity trong `IdentityPatients.Domain` (`EmailVerificationToken`):**
  - `Id` (`Guid`)
  - `AppUserId` (`Guid`, FK tới `AppUser`)
  - `Email` (`string`, tối đa 256 ký tự)
  - `TokenHash` (`string`, SHA-256 dạng hex 64 ký tự — **không lưu token gốc** trong DB)
  - `ExpiresAtUtc` (`DateTime`) — gợi ý 24 giờ
  - `UsedAtUtc` (`DateTime?`)
  - `RevokedAtUtc` (`DateTime?`)
  - `CreatedAtUtc` (`DateTime`)
- **EF Configuration (`IdentityPatients.Infrastructure`):**
  - Map vào schema `identity`, đánh unique index cho `TokenHash` và index cho `(AppUserId, UsedAtUtc, RevokedAtUtc)`.
  - FK tới `AppUser.Id` (`OnDelete(DeleteBehavior.Cascade)`).
- **Migration:**
  - Chạy `dotnet ef migrations add AddEmailVerificationToken` cho `IdentityPatientsDbContext` (lưu lịch sử trong `[identity].[__EFMigrationsHistory]`, không auto-migrate khi app khởi động).

### Bước 4: Gửi Email bất đồng bộ qua `Outbox` + `SmartHealthcare.Worker`
1. Thêm `EventType.EmailVerificationRequested` vào `backend/src/Shared/Shared.Infrastructure/Persistence/Enums/EventType.cs`.
2. Trong cùng `IUnitOfWork` khi tạo `AppUser` + `EmailVerificationToken` (hoặc khi gửi lại link):
   - Dùng `OutboxWriter` ghi sự kiện `EmailVerificationRequested` chứa `EventId`, `Email`, `UserName`, `VerificationUrl` (`{FrontendBaseUrl}/verify-email?token={rawToken}`), `ExpiresAtUtc`.
3. Đăng ký `AddOutboxEvent<EmailVerificationRequestedEvent>()` và `IIntegrationEventHandler<EmailVerificationRequestedEvent>` cho `SmartHealthcare.Worker`:
   - Handler render email HTML tiếng Việt (nút bấm *"Xác nhận địa chỉ email"* + link dự phòng copy/paste) và gọi `IEmailSender`.
   - Ghi nhận vào bảng `ProcessedEvent` theo `EventId + HandlerName` trong transaction để đảm bảo idempotency khi `OutboxDispatcher` retry.

### Bước 5: Cập nhật `AuthService` & `AuthController` (`IdentityPatients`)
1. **`RegisterPatientAsync`:**
   - Khi `normalizedEmail != null`:
     - Sinh 32 byte ngẫu nhiên bằng `RandomNumberGenerator.GetBytes(32)`, encode Base64Url làm `rawToken`.
     - Băm `SHA256.HashData` ra `TokenHash` để lưu DB.
     - Tạo `AppUser` (`EmailConfirmed = false`), `EmailVerificationToken`, và ghi `OutboxMessage` trong cùng `IUnitOfWork`.
     - Trả kết quả thông báo cần xác nhận email (ví dụ `RequiresEmailVerification = true`, chưa cấp quyền đăng nhập app).
2. **`LoginPatientAsync`:**
   - Sau khi xác thực mật khẩu đúng và resolve channel `Patient`, kiểm tra `if (user.Email is not null && !user.EmailConfirmed)` → trả `403 Forbidden` (`ProblemDetails` có `code = "EmailNotConfirmed"`).
3. **Endpoint `POST auth/patient/email/verify`:**
   - Nhận `{ "token": "..." }`.
   - Tính SHA-256 của `token`, tìm `EmailVerificationToken` khớp `TokenHash`.
   - Kiểm tra `UsedAtUtc == null`, `RevokedAtUtc == null`, `ExpiresAtUtc > DateTime.UtcNow`. Nếu sai/hết hạn → trả `400 Bad Request` (mã `InvalidOrExpiredVerificationToken`).
   - Trong `IUnitOfWork`: gán `UsedAtUtc = now` và `AppUser.EmailConfirmed = true`.
4. **Endpoint `POST auth/patient/email/resend-verification`:**
   - Nhận `{ "email": "..." }`.
   - Áp dụng Rate Limiting (theo IP + Email) và **cooldown 60 giây** giữa các lần gửi.
   - Nếu tìm thấy user có `EmailConfirmed == false`: thu hồi các token cũ chưa dùng (`RevokedAtUtc = now`), tạo token mới và đẩy Outbox.
   - Luôn trả `200 OK` với thông báo trung tính để không lộ email đã tồn tại hay chưa.

### Bước 6: Cập nhật Frontend (`frontend/patient-web`)
1. **`RegisterPage.tsx`:**
   - Khi đăng ký có email thành công (`requiresEmailVerification`), điều hướng sang trang `/verify-email-pending` (kèm `email` trong state/query) hiển thị hướng dẫn mở Gmail (kèm nhắc kiểm tra mục Spam) và nút **"Gửi lại email xác nhận"** có đếm ngược 60 giây.
2. **Trang `/verify-email`:**
   - Đọc `token` từ URL (`useSearchParams`).
   - Hiển thị nút **"Hoàn tất xác nhận email"** hoặc tự động gọi `POST /auth/patient/email/verify` (nhớ dùng ref/guard tránh React StrictMode gọi 2 lần làm lần 2 báo token đã dùng).
   - Xử lý đủ 3 trạng thái: Đang xác nhận / Xác nhận thành công (nút sang `/login`) / Link hết hạn hoặc không hợp lệ (kèm form gửi lại email xác nhận).
3. **`LoginPage.tsx`:**
   - Khi API trả `403` với `code === 'EmailNotConfirmed'`, hiện thông báo rõ ràng kèm nút gọi `POST /auth/patient/email/resend-verification` hoặc chuyển sang `/verify-email-pending`.

### Bước 7: Kiểm thử & Dọn dữ liệu
- Viết test trong `backend/tests/IdentityPatients.Tests` / `backend/tests/SqlServerTests` (dùng fake `IEmailSender`):
  - Đăng ký có email tạo `EmailVerificationToken` + `OutboxMessage`, `EmailConfirmed == false`.
  - Đăng nhập khi chưa bấm link bị từ chối `403` (`EmailNotConfirmed`).
  - Xác nhận đúng `rawToken` → `EmailConfirmed = true`, dùng lại lần 2 bị từ chối, token hết hạn bị từ chối.
  - Gửi lại link mới → token cũ bị `RevokedAtUtc`, tôn trọng cooldown 60s.
- Chạy `ArchitectureTests` để đảm bảo không vi phạm phụ thuộc giữa 5 project.
- Bổ sung dọn token hết hạn/đã dùng quá hạn trong `TechnicalDataCleanupJob`.
- Chạy `npm run build` và test ở `frontend/patient-web`.

---

## 3. Prompt mẫu để giao cho AI Agent khác triển khai

> Copy toàn bộ khối prompt dưới đây gửi cho AI khác (Cursor / Codex / Claude Code / Antigravity phiên mới). Prompt đã đóng gói sẵn ngữ cảnh repo, đường dẫn file thực tế và tiêu chí nghiệm thu.

```text
Bạn đang làm việc trên repo SmartHealthCare (.NET 10 Modular Monolith + EF Core SQL Server + React/Vite TypeScript).
Hãy triển khai hoàn chỉnh chức năng **xác nhận email bằng liên kết (Verification Link) gửi qua Gmail SMTP** cho tài khoản bệnh nhân.

### 0. Quy ước bắt buộc của repo (đọc trước khi sửa)
- Đọc `docs/conventions.md` trước khi code:
  - Mỗi module có 5 project (`.Contracts`, `.Domain`, `.Application`, `.Infrastructure`, `.Api`). Tầng `.Application` không tham chiếu EF Core hay ASP.NET Core; không được làm gãy `ArchitectureTests`.
  - Mọi `DateTime` lưu UTC và tên thuộc tính kết thúc bằng `Utc`.
  - `IdentityPatientsDbContext` dùng schema `identity` và `__EFMigrationsHistory` trong schema `identity`. Không bật auto-migrate khi app khởi động.
  - Dùng `IUnitOfWork` khi ghi dữ liệu + `OutboxWriter` (`Shared.Infrastructure`).
  - Version NuGet khai báo tập trung tại `backend/Directory.Packages.props` (`ManagePackageVersionsCentrally=true`).

### 1. Chính sách nghiệp vụ cần đạt
- Tham khảo hiện trạng:
  - `backend/src/Modules/IdentityPatients/IdentityPatients.Domain/Entities/AppUser.cs` (đã có `Email`, `EmailConfirmed`).
  - `backend/src/Modules/IdentityPatients/IdentityPatients.Application/Auth/IAuthService.cs`
  - `backend/src/Modules/IdentityPatients/IdentityPatients.Infrastructure/Services/AuthService.cs`
  - `backend/src/Modules/IdentityPatients/IdentityPatients.Api/Controllers/AuthController.cs`
- **Khi đăng ký (`POST auth/patient/register`):**
  - Nếu có nhập `Email`: tạo `AppUser` với `EmailConfirmed = false`, sinh raw token ngẫu nhiên 32 byte (`RandomNumberGenerator.GetBytes(32)` -> Base64Url), chỉ lưu SHA-256 hash vào bảng mới `[identity].[EmailVerificationToken]` (`Id`, `AppUserId`, `Email`, `TokenHash`, `ExpiresAtUtc`, `UsedAtUtc`, `RevokedAtUtc`, `CreatedAtUtc`). Thời hạn token: 24 giờ.
  - **Không cấp `AccessToken` dùng app khi chưa xác nhận email** (trả về kết quả đăng ký cho biết `RequiresEmailVerification = true` và `Email`, không đăng nhập tự động).
  - Nếu đăng ký chỉ bằng `PhoneNumber` (`Email == null`): giữ nguyên luồng cấp `AccessToken` như hiện tại.
- **Khi đăng nhập (`POST auth/patient/login` -> `AuthService.LoginPatientAsync`):**
  - Nếu mật khẩu đúng, đúng kênh `Patient`, nhưng `user.Email != null && !user.EmailConfirmed`: từ chối đăng nhập, trả `403 Forbidden` (`ProblemDetails` với `code = "EmailNotConfirmed"`).

### 2. Hạ tầng gửi Gmail SMTP & Outbox/Worker
- Thêm package `MailKit` vào `backend/Directory.Packages.props` và `backend/src/Shared/Shared.Infrastructure/Shared.Infrastructure.csproj`.
- Trong `Shared.Abstractions`: tạo `EmailMessage` và interface `IEmailSender`.
- Trong `Shared.Infrastructure`:
  - Tạo `EmailOptions` (section `"Email"`): `Enabled`, `SmtpHost`, `SmtpPort`, `UseSsl`, `Username`, `Password`, `FromAddress`, `FromName`, `FrontendBaseUrl`.
  - Tạo `MailKitEmailSender : IEmailSender` hỗ trợ Gmail SMTP (`smtp.gmail.com:587` STARTTLS hoặc `465` SSL). Nếu `Enabled == false` ở môi trường test/dev chưa cấu hình SMTP thì không làm crash app (log rõ ràng hoặc dùng no-op/fake khi test).
  - Không hardcode mật khẩu vào `appsettings.json`; cập nhật `compose.yaml` (service `api` và `worker`) để truyền các biến môi trường `Email__*` (dạng `${EMAIL_...:-}` để không làm vỡ lệnh chạy khi chưa cấu hình).
- Tích hợp `Outbox`:
  - Thêm `EventType.EmailVerificationRequested` vào `backend/src/Shared/Shared.Infrastructure/Persistence/Enums/EventType.cs`.
  - Trong cùng `IUnitOfWork` khi đăng ký hoặc gửi lại link, dùng `OutboxWriter` ghi event chứa `Email`, `UserName`, `VerificationUrl` (`{FrontendBaseUrl}/verify-email?token={rawToken}`), `ExpiresAtUtc`.
  - Đăng ký `AddOutboxEvent<EmailVerificationRequestedEvent>()` + handler trong `SmartHealthcare.Worker` (chống lặp qua `ProcessedEvent` đúng pattern của `OutboxDispatcher`) để gửi email HTML tiếng Việt có nút bấm link và link copy dự phòng.

### 3. API & Database (`IdentityPatients`)
- Tạo entity `EmailVerificationToken`, EF configuration (unique index trên `TokenHash`, FK tới `AppUser` `OnDelete(Cascade)`), cập nhật `IdentityPatientsDbContext`, và tạo EF Core Migration mới trong `IdentityPatients.Infrastructure/Persistence/Migrations`.
- Thêm vào `AuthController` & `AuthService`:
  - `POST auth/patient/email/verify` nhận `{ token }`: tính SHA-256 của `token`, kiểm tra tồn tại, `UsedAtUtc == null`, `RevokedAtUtc == null`, `ExpiresAtUtc > DateTime.UtcNow`. Nếu không hợp lệ trả `400 Bad Request` (`code = "InvalidOrExpiredVerificationToken"`). Nếu hợp lệ, trong cùng `IUnitOfWork` gán `UsedAtUtc = now` và `AppUser.EmailConfirmed = true`.
  - `POST auth/patient/email/resend-verification` nhận `{ email }`: gắn Rate Limiting (tương tự `AddPatientRegisterRateLimiter` trong `SmartHealthcare.Api`) và cooldown 60 giây. Nếu tìm thấy user có `EmailConfirmed == false`, thu hồi các token cũ chưa dùng (`RevokedAtUtc = now`), tạo token mới và đẩy Outbox. Luôn trả `200 OK` với thông báo trung tính để không lộ email đã tồn tại hay chưa.
- (Nếu phù hợp) Bổ sung dọn dẹp token hết hạn/đã dùng cũ vào `TechnicalDataCleanupJob`.

### 4. Frontend (`frontend/patient-web`)
- Kiểm tra `frontend/patient-web/src/App.tsx`, `src/types/auth.ts`, `src/contexts/AuthContext.tsx`, `src/pages/RegisterPage.tsx`, `src/pages/LoginPage.tsx`, `src/api/client.ts`.
- Cập nhật `RegisterPage.tsx` & `types/auth.ts`:
  - Khi đăng ký có email thành công (`requiresEmailVerification: true`), không gọi `login()`, điều hướng sang `/verify-email-pending` (hiển thị email nhận thư, nhắc kiểm tra Gmail/Spam, nút "Gửi lại email xác nhận" kèm đếm ngược 60 giây).
  - Nếu đăng ký chỉ bằng SĐT và backend trả `accessToken`, giữ nguyên luồng đăng nhập như cũ.
- Thêm route public `/verify-email` trong `App.tsx`:
  - Đọc `token` từ query string (`useSearchParams`).
  - Gọi `POST /auth/patient/email/verify` với guard tránh React StrictMode double-invoke làm token báo đã dùng ở lần gọi thứ 2 (hoặc cung cấp nút bấm xác nhận rõ ràng).
  - Hiển thị đủ trạng thái: đang xác nhận / thành công (kèm nút về `/login`) / link hết hạn hoặc không hợp lệ (kèm form nhập email để gửi lại link).
- Cập nhật `LoginPage.tsx`: khi API trả `403` với `code === "EmailNotConfirmed"`, hiển thị thông báo chưa xác nhận email kèm nút gửi lại email xác nhận / chuyển sang `/verify-email-pending`.

### 5. Kiểm thử & Bàn giao
- Viết unit/integration tests cho backend (mock/fake `IEmailSender`): đăng ký có email không trả accessToken, login khi chưa verify bị `403 EmailNotConfirmed`, verify đúng token -> `EmailConfirmed = true`, dùng lại token lần 2 thất bại, token hết hạn thất bại, resend thu hồi token cũ & chặn spam trong 60s.
- Cập nhật/bổ sung test Frontend ở `frontend/patient-web/src/test/` nếu cần.
- Chạy `dotnet test` (gồm `ArchitectureTests`) và `npm run build` / `npm test` tại `frontend/patient-web`, sửa hết lỗi phát sinh.
- Cuối cùng, hướng dẫn ngắn gọn các lệnh `dotnet user-secrets` để điền Gmail + App Password chạy thử trên máy local.
```
