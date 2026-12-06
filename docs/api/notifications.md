# Contract module Notifications (workflow)

- contract_version: **v0.8**
- Trạng thái: **Draft**, chờ trưởng nhóm duyệt (H-02).
- Người giữ: Claude Code (ownership.md mục 1). Task: W2-03.
- Mã nguồn: `backend/src/Modules/Notifications/Notifications.Contracts/IOperationTracker.cs`.
- Nguồn: Giải pháp v2.14 §2.2, §2.3, §4; ERD v2.4 `workflow.Operation`.

## 1. `IOperationTracker` (trong tiến trình)

| Method | Ý nghĩa | Ràng buộc |
|---|---|---|
| `StartAsync(StartOperation)` | Tạo Operation trạng thái `Running`, `CreatedAtUtc` = giờ DB | Gọi trong `IUnitOfWork`, cùng transaction với tác dụng nghiệp vụ |
| `CompleteAsync(operationId, status, failureReason)` | Đặt trạng thái cuối, `CompletedAtUtc` = giờ DB | Gọi trong `IUnitOfWork` |
| `GetAsync(operationId)` | Đọc `OperationView`, `null` nếu không có | Không cần transaction. Bên gọi kiểm quyền (`InitiatedByUserId`) trước khi trả ra HTTP (W2-04) |

Enum `OperationType`, `OperationStatus`, `TargetEntityType` trùng tên giá trị với ERD v2.4; `ArchitectureTests.OperationEnumParityTests` giữ hai bên khớp.

## 2. Cách Scheduling dùng (W2-03)

- Giữ chỗ là lệnh đồng bộ: `IIdempotencyStore.BeginAsync` (phạm vi `AppUser:{id}`, loại `Scheduling.HoldSlot`, giữ 24 giờ) → `StartAsync` → giữ chỗ → `CompleteAsync` (`Succeeded` khi giữ được; `NeedsAction` kèm `failureReason` = mã kết quả khi bị từ chối) → `IIdempotencyStore.CompleteAsync` với mã HTTP và body. Tất cả commit một lần.
- Gửi lặp cùng khóa và cùng nội dung trả lại đúng kết quả cũ, cùng `OperationId`, kể cả kết quả từ chối. Cùng khóa khác nội dung: `IdempotencyConflict`. Lỗi trước commit không để lại Operation hay bản ghi idempotency.
- Tạo BookingAttempt (`Scheduling.CreateBookingAttempt`) chỉ dùng idempotency, không tạo Operation (ERD không có loại tương ứng).

## 3. Thời gian thực: hub SignalR và `IRealtimeNotifier` (W4-01, v0.2)

Mã nguồn: `Notifications.Contracts/IRealtimeNotifier.cs`, `Notifications.Api/RealtimeHubs.cs`. Client chỉ dùng WebSockets với `skipNegotiation: true` (không sticky session); token gửi qua query `access_token`, Backend chỉ đọc query này ở đường dẫn `/hubs`. Client nhận sự kiện rồi tải lại dữ liệu qua REST; mất kết nối thì tự kết nối lại và tải lại.

| Hub | Ai kết nối | Nhóm | Sự kiện client đang nghe |
|---|---|---|---|
| `/hubs/staff` | Kênh Staff, vai trò Admin, Receptionist, Nurse, Doctor, RoomAccount (vai trò khác 401/403 trước khi nâng cấp WebSocket) | theo AppUser; tài khoản phòng thêm nhóm theo `room_id`; tiếp tân thêm nhóm `reception` | `NotificationReceived`, `QueueUpdated`, `SessionReplaced`, `AppointmentsUpdated` (tiếp tân) |
| `/hubs/patient` | `PatientOnly` | theo AppUser | `JourneyUpdated`, `QueueCalled`, `AppointmentsUpdated` |
| `/hubs/public-display?roomId=` | Ẩn danh (màn hình gọi số) | theo phòng; không có `roomId` thì nhóm mọi phòng | `DisplayBoardUpdated` (chỉ số vé, không PII) |

Nginx chặn `/hubs/staff` ở host công khai và `/hubs/patient`, `/hubs/public-display` ở host nhân viên.

`IRealtimeNotifier` (module khác gọi, ví dụ W4-02, W4-03): `ToStaffUserAsync`, `ToStaffRoomAsync`, `ToPatientUserAsync`, `ToPublicDisplayAsync(roomId, eventName, payload)`. Tên sự kiện ở `RealtimeEvents`. Gửi kiểu cố gắng, tối đa 3 giây: lỗi (Redis chết, không có kết nối) chỉ ghi log cảnh báo, không ném lỗi, nên gọi sau khi nghiệp vụ đã commit (thường trong handler Outbox ở Worker).

Gọi số (W4-02, v0.4): handler `QueueCalled` trong Worker ghi `ProcessedEvent` rồi mới gửi (ngoài transaction, kiểu cố gắng). `QueueUpdated` tới AppUser người bấm và nhóm phòng, payload `{ eventId, roomId, queueTicketId, stationId, ticketNumber, displayNumber?, calledAtUtc }`; `DisplayBoardUpdated` tới màn hình chờ, payload chỉ `{ ticketNumber, sequenceNumber, displayNumber? }` (không PII). Client chống trùng bằng `eventId` và tải lại REST khi nhận sự kiện hoặc kết nối lại. Chưa gửi tới web bệnh nhân (cần danh sách tài khoản được xem hồ sơ từ Identity).

Vé quay lại kích hoạt (QUE-001, v0.8): handler `ReturnTicketActivated` trong Worker ghi `ProcessedEvent` và thông báo bệnh nhân trong một transaction, rồi gửi kiểu cố gắng: `JourneyUpdated` tới mọi AppUser được xem hồ sơ bệnh nhân, `QueueUpdated` tới nhóm phòng; payload `{ eventId, roomId, queueTicketId, ticketNumber, activatedAtUtc }`, client tải lại REST.

Lịch hẹn xác nhận/hủy (v0.6): handler `AppointmentConfirmed`/`AppointmentCancelled` trong Worker lưu thông báo bệnh nhân, ghi `ProcessedEvent` rồi gửi `AppointmentsUpdated` tới mọi AppUser được xem hồ sơ (`GetPatientAppUserIdsAsync`), payload `{ eventId, appointmentId, kind, serviceDate }` với `kind` là `AppointmentConfirmed` hoặc `AppointmentCancelled`; cùng payload gửi tới nhóm `reception` của `/hubs/staff` (`ToReceptionAsync`) để màn check-in tải lại. Phát lại sự kiện không gửi lần hai. Web bệnh nhân tải lại danh sách lịch khi nhận; trang kết quả VNPAY đọc vé của `appointmentId` để hiện ngày khám. Độ trễ từ IPN tới sự kiện phụ thuộc `Outbox:PollIntervalSeconds` của Worker (Shared, vòng lặp phát Outbox).

Backplane: `ConnectionStrings:Redis` có giá trị thì Api (BE1, BE2) và Worker dùng Redis (`ChannelPrefix = SmartHealthcare`, `AbortOnConnectFail = false`: Redis chết Api vẫn khởi động, đặt lịch vẫn chạy); trống thì một instance không backplane (máy dev). Package `Microsoft.AspNetCore.SignalR.StackExchangeRedis` 10.0.15 (bản vá GHSA-wr8v-9x5q-ggcm).

## 3a. Thông báo trên web bệnh nhân (W4-03, v0.3, 17/11/2026)

Lưu bền trong `workflow.PatientNotification` (một dòng mỗi sự kiện × hồ sơ × loại; unique `(SourceEventId, PatientId, Kind)` nên xử lý lặp không tạo trùng) và `workflow.PatientNotificationRead` (đã đọc riêng từng tài khoản, PK `(NotificationId, AppUserId)`). Không lưu bệnh án, tên, điện thoại hay nội dung tự do: tiêu đề và nội dung sinh từ mẫu cố định theo `Kind`. Không push trong MVP.

`GET /api/notifications/patient/notifications?patientId=&unreadOnly=false&page=1&pageSize=50` — `PatientOnly`

- `patientId` bắt buộc (hồ sơ đang chọn); `pageSize` 1..100. Kiểm `CanAccessPatientAsync(user, patientId, Booking)` trước khi đọc. Thông báo `ResultsAvailable` chỉ hiện khi người gọi có quyền `ClinicalRecords` và bác sĩ đã phát hành kết luận sau CLS.
- 200 `{ items, unreadCount, hasMore }`; item `{ id, title, body, category: Appointment|Clinical|Queue, status: Sent|Read, createdAt, targetPath: null }`. `unreadCount` theo tài khoản đang đăng nhập.
- 400 `InvalidInput`; 404 khi không có quyền hồ sơ (không phân biệt với hồ sơ không tồn tại); 401/403.

`POST /api/notifications/patient/notifications/{id}/read` — `PatientOnly`

- Không body. 204; gọi lặp vẫn 204. 404 khi không có hoặc không còn quyền xem hồ sơ của thông báo.

`Kind`: AppointmentConfirmed, AppointmentCancelled, DoctorChanged, ClsOrdered, ResultsAvailable, TicketCalled, ReturnTicketActivated. Đã nối handler cho AppointmentConfirmed, AppointmentCancelled, TicketCalled (từ `QueueCalled`) và ReturnTicketActivated (từ sự kiện cùng tên, v0.8); các loại khác có mẫu, nối khi luồng phát sự kiện tương ứng xong. Câu chữ ReturnTicketActivated: "Đã đủ kết quả, mời quay lại phòng khám" / "Bạn đã được xếp vào hàng chờ của phòng khám ban đầu. Vui lòng quay lại phòng và chờ gọi số."

## 4. Lịch sử

| Version | Ngày | Thay đổi |
|---|---|---|
| v0.1 | 09/11/2026 | Bản đầu (W2-03) |
| v0.2 | 17/11/2026 | §3 hub SignalR, `IRealtimeNotifier`, Redis backplane (W4-01) |
| v0.3 | 17/11/2026 | §3a thông báo bệnh nhân lưu bền + đã đọc theo tài khoản (W4-03), migration Workflow `PatientNotifications` |
| v0.4 | 18/11/2026 | §3 sự kiện gọi số `QueueUpdated`, `DisplayBoardUpdated` (W4-02) |
| v0.5 | 19/11/2026 | §3 thêm `displayNumber` (nullable, theo Scheduling v0.17) vào `QueueCalled`/`QueueUpdated`/`DisplayBoardUpdated` |
| v0.6 | 19/11/2026 | §3 sự kiện `AppointmentsUpdated` trên `/hubs/patient` khi lịch xác nhận/hủy |
| v0.7 | 19/11/2026 | §3 nhóm `reception` trên `/hubs/staff`, `ToReceptionAsync`; `AppointmentsUpdated` thêm `serviceDate` |
| v0.8 | 06/12/2026 | §3 handler `ReturnTicketActivated`: thông báo bệnh nhân, `JourneyUpdated`, `QueueUpdated` tới phòng (theo Scheduling v0.18) |
