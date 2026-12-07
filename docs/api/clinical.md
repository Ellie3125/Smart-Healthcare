# Contract Clinical

- contract_version: v0.9 Draft, 08/12/2026 (gộp v0.5 bệnh án và vòng đời/kết quả CLS với v0.3 chỉ định CLS).
- Phạm vi bản này: nhập sinh hiệu; bệnh án bác sĩ draft/publish/amend và lịch sử (PR #141); tạo đợt chỉ định CLS; Start/Finish CLS, xác minh vé thật, draft/publish kết quả và quyền đọc nội dung CLS. Không sửa luồng tiền Billing hoặc schema.
- Căn cứ: giao việc CLN-01 ngày 17/11/2026; ERD v2.4 với bổ sung RespiratoryRate/NurseNote qua PR #123; Phạm vi nghiệp vụ v2.12; Giải pháp kỹ thuật v2.14; conventions.md.
- Trạng thái tích hợp: map trong `MapClinicalEndpoints`, cả Production và Development. `IdentityNurseStaffDirectory` gọi reader `GetActiveStaffAsync` đã có qua PR #126, chỉ nhận StaffType=Nurse. HTTP test có cả directory giả để cô lập transport và luồng Production với Identity/Clinical/audit/idempotency trên SQL Server thật.

## 1. Ghi một lần đo

`POST /api/clinical/staff/nurse/encounters/{encounterId:guid}/vitals`

Kênh **Staff**, policy **NurseOnly**. Ẩn danh 401; vai trò khác hoặc Nurse ở kênh Patient 403. Từ `sub`/NameIdentifier lấy AppUser.Id, tra Staff.Id của Nurse đang hoạt động qua Identity; thiếu hoặc không hợp lệ trả 403. Không lấy actor từ body và không dùng AppUser.Id thay Staff.Id.

Header `Content-Type: application/json`; một header `Idempotency-Key`, 1–128 ký tự ASCII hiển thị, không khoảng trắng. TTL 24 giờ, scope theo AppUser + `Clinical.RecordVitals`. Cùng khóa và cùng encounter/nội dung số đo trả nguyên kết quả 201 đã lưu; số bằng nhau như 70 và 70.00 được coi cùng nội dung. Khác nội dung 409 `IdempotencyConflict`; bản ghi còn đang chạy 409 `RequestInProgress`. Key mới tạo một lần đo mới. Replay sau khi lượt khám kết thúc chỉ trả kết quả cũ, không ghi thêm.

### Request

Các trường đều nullable hoặc có thể bỏ qua. Chỉ số dùng JSON number, ghi chú dùng string. Một lần đo thiếu chỉ số vẫn hợp lệ; tất cả null vẫn lưu được nếu điều dưỡng xác nhận gửi.

| Trường | Kiểu / đơn vị | Ngưỡng | Số chữ số thập phân tối đa |
|---|---|---|---|
| weightKg | decimal / kg | 0.5–500 | 2 |
| heightCm | decimal / cm | 20–260 | 1 |
| systolicBp | decimal / mmHg | 40–300 | 2 |
| diastolicBp | decimal / mmHg | 20–200 | 2 |
| heartRate | int / nhịp/phút | 20–250 | 0 |
| temperatureC | decimal / °C | 30–45 | 1 |
| spo2 | decimal / % | 40–100 | 2 |
| respiratoryRate | int / lần/phút | 4–80 | 0 |
| nurseNote | string | tối đa 1000 UTF-16 code units, theo nvarchar(1000) | — |

Có đủ hai chỉ số huyết áp thì tâm thu phải lớn hơn tâm trương. Không âm thầm làm tròn số trước khi ghi DB. Body không cần `encounterId`, `patientName`, `ticketNumber`, `recordedByStaffId`, `userId` hoặc `version`; các trường ngoài DTO không làm thay đổi định danh/actor.

```json
{
  "weightKg": 70, "heightCm": 175,
  "systolicBp": 120, "diastolicBp": 80,
  "heartRate": 72, "temperatureC": 36.5, "spo2": 98,
  "respiratoryRate": 16, "nurseNote": "Ghi chú giả lập"
}
```

### Response 201

`{ vitalSign, bmi }`, trong đó `vitalSign` là `VitalSignDto` hiện hữu: `id`, `encounterId`, `weightKg?`, `heightCm?`, `systolicBP?`, `diastolicBP?`, `pulseRate?`, `bodyTemperature?`, `spO2?`, `respiratoryRate?`, `nurseNote?`, `recordedByStaffId`, `recordedAtUtc`.

`bmi` là số thập phân một chữ số, tính bằng `BmiCalculator`/`BmiResult` khi có cả cân nặng và chiều cao; thiếu một trong hai thì null. `recordedAtUtc` là UTC ISO-8601 `Z`, lấy giờ DB sau khi khóa Encounter. Không RowVersion: VitalSign chỉ ghi thêm, bản hiện hành theo RecordedAtUtc mới nhất. Không sửa bản ghi trước đó.

### Lỗi

ProblemDetails có extension `code`, không đưa số đo/ghi chú hoặc exception vào title/detail. 401/403 từ auth có thể không có body.

| HTTP | code | Khi nào |
|---|---|---|
| 400 | InvalidInput | Body JSON sai/null, giá trị/precision không hợp lệ, Guid rỗng hoặc header idempotency thiếu/sai |
| 401 | — | Chưa đăng nhập hoặc token thiếu actor hợp lệ |
| 403 | — | Sai vai trò/kênh hoặc không xác minh được Nurse đang hoạt động |
| 404 | EncounterNotFound | Không có lượt khám |
| 409 | EncounterClosed | Lượt Completed hoặc Abandoned, yêu cầu ghi mới |
| 409 | IdempotencyConflict | Cùng key, khác encounter hoặc nội dung |
| 409 | RequestInProgress | Cùng key/nội dung còn đang xử lý |
| 415 | UnsupportedMediaType | Không gửi JSON |

## 2. Transaction và audit

`RecordVitalsService.RecordAsync(encounterId, staffId, userId, request, key, ct)` nhận Staff.Id đã xác minh ở tầng Api. Service mở IUnitOfWork, lấy idempotency trước rồi khóa PK Encounter bằng UPDLOCK/HOLDLOCK, đọc lại trạng thái, lấy giờ DB, ghi VitalSign + AuditLog + response idempotency trong cùng transaction. ClinicalDbContext phải là UoW participant (host Api hiện có). Lỗi bất kỳ bước nào rollback cả ba bản ghi. Hai backend cùng key không nhân đôi lần đo.

Audit: actor là AppUser.Id, RecordId là VitalSign.Id; NewValues chỉ chứa EncounterId/RecordedByStaffId, ChangedColumns nêu các cột đã ghi. Không sao chép số đo hoặc nurseNote vào audit hạ tầng. Không đổi hàng chờ, Encounter status hoặc phát Outbox khi lưu sinh hiệu.

## 3. Tích hợp Identity

Reader thực tế đã có qua PR #126: `IIdentityPatientsModule.GetActiveStaffAsync(Guid appUserId, CancellationToken ct)` trả `ActiveStaffDto?`, chỉ khi Staff và AppUser đang hoạt động. Adapter thuộc Clinical gọi reader này rồi kiểm `StaffType == "Nurse"`. Không sửa Identity hoặc suy Staff.Id từ body/JWT sub. Query Identity theo unique Staff.AppUserId và AppUser PK, không thêm schema/index trong thay đổi này.

Adapter đăng ký trong AddClinicalApi; MapClinicalEndpoints gọi MapNurseVitalsRoutes. Test Production kiểm cả trường hợp đang là Doctor nhưng token còn vai trò Nurse, Staff bị tắt, AppUser bị tắt: 403, kể cả replay key cũ. ClinicalDbContext đã được host Api đăng ký làm UoW participant; không cần sửa Bootstrapper.

## 4. Đối chiếu web nhân viên

| Web đang gọi | Contract / việc cần sửa ở web |
|---|---|
| PUT `/api/clinical/staff/nurse/encounters/{encounterId}/vitals` | Đổi POST, một lần đo một dòng; gửi số hoặc null, không chuỗi rỗng; bỏ version. Đọc response `{vitalSign,bmi}` và ánh xạ tên trường VitalSignDto như mục 1 |
| GET `/api/clinical/staff/nurse/queue` | Dùng GET `/api/scheduling/staff/rooms/{roomId}/queue?page=1&pageSize=50`, Scheduling v0.8 §4.6. Response envelope có items; item hiện không có EncounterId/patientName, cần nối context phù hợp |
| POST `/api/clinical/staff/nurse/queue/{encounterId}/call` | Dùng POST `/api/scheduling/staff/rooms/{roomId}/call-next`, body `{stationId?}`, §4.8; server chọn lượt tiếp theo |
| GET form sinh hiệu hiện tại | Chưa thuộc phần API mới của bản này; không tuyên bố luồng màn hình đã tích hợp |

Toast sau lưu phải phản ánh đã lưu sinh hiệu; thao tác này không tự chuyển vé sang hàng chờ bác sĩ. UI và E2E do người phụ trách web triển khai/kiểm chứng.

## 5. Bệnh án bác sĩ (Staff, DoctorOnly)

| Method / route | Hành vi / response 200 |
|---|---|
| GET `/api/clinical/staff/doctor/encounters/{id}/record` | Đọc bản hiện hành và chẩn đoán, lấy version để ghi |
| PUT `/api/clinical/staff/doctor/encounters/{encounterId}/draft` | Thay thế nội dung và chẩn đoán của bản Draft |
| POST `.../encounters/{encounterId}/publish` | Phát hành bản Draft đã lưu, thêm revision 1 Published |
| POST `.../encounters/{encounterId}/amend` | Thay thế nội dung/chẩn đoán của bản Published, thêm revision Amended mới; bản hiện hành vẫn Published |

Mọi route kiểm vai trò Doctor + kênh Staff. AppUserId lấy từ sub/NameIdentifier, DoctorId từ claim `doctor_id` do server ký; không lấy từ body và không đồng nhất hai ID. Chỉ OriginalDoctor của Encounter được đọc/ghi qua các route này (cùng guard với `IsOriginalDoctorAsync`, kiểm lại sau khóa Encounter). Thiếu claim actor hợp lệ hoặc sai bác sĩ trả 403. Ẩn danh 401. Không đổi đăng nhập/token/Identity.

Response là `{ record: EncounterClinicalRecordDto, diagnoses: EncounterDiagnosisDto[], version: string }`. `version` là RowVersion 8 byte mã hóa base64, không phải số thứ tự. Đây là thay đổi envelope của GET record **bác sĩ**; các route đọc nurse/patient vẫn trả EncounterClinicalRecordDto. Bệnh nhân/người đại diện Verified chỉ đọc record Published thuộc quyền; Draft trả 404. Tên trường DTO hiện hữu giữ nguyên, gồm `postCLSConclusion`, `icD10Code` (JSON camelCase của ICD10Code), `diagnosisType` = Initial/Final; tất cả timestamp UTC có `Z`.

Ba lệnh ghi nhận JSON, một header `Idempotency-Key` 1–128 ký tự ASCII hiển thị, không khoảng trắng, TTL 24 giờ, scope AppUser + `Clinical.Record.Draft|Publish|Amend`. Cùng khóa và cùng nội dung đã chuẩn hóa: draft/amend replay response 200; khác payload 409 IdempotencyConflict; đang xử lý 409 RequestInProgress. Replay không vượt quyền hoặc trạng thái: Encounter Completed/Abandoned luôn từ chối ghi; draft sau Published luôn 409 AlreadyPublished. **Publish lặp luôn 409 AlreadyPublished**, kể cả cùng khóa; không tạo revision thứ hai.

### Request draft / amend

`version` bắt buộc, base64 8 byte. `diagnoses` bắt buộc là mảng (có thể rỗng), tối đa 100 mục; mục null bị từ chối. Tám trường nội dung nullable: `chiefComplaint`, `symptoms`, `medicalHistory`, `clinicalExaminationNotes`, `initialClinicalImpression`, `postCLSConclusion`, `treatmentPlan`, `followUpInstructions`. Đây là thay thế toàn bộ: trường nội dung bỏ qua thành null; client phải gửi lại trường cần giữ. Amend thêm `reason` bắt buộc, trim, 1–1000 UTF-16 code units. Lệnh này không kê đơn.

Mỗi chẩn đoán: `diagnosisType` bắt buộc Initial hoặc Final; `icd10Code` trim + uppercase, kiểm `^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$`; `diagnosisName` bắt buộc sau trim, tối đa 200 UTF-16 code units; `isPrimary` mặc định false; `clinicalNotes` nullable, lưu rỗng khi bỏ qua. Id/EncounterId/actor/thời điểm do server cấp. Kiểm định dạng ICD-10 không phải tra danh mục; không dùng chẩn đoán cũ làm catalog.

```json
{
  "version": "AAAAAAAAB9E=",
  "symptoms": "Triệu chứng giả lập", "postCLSConclusion": "Kết luận giả lập",
  "diagnoses": [{ "diagnosisType": "Initial", "icd10Code": "A00.1", "diagnosisName": "Tên chẩn đoán giả lập", "isPrimary": true }]
}
```

Publish chỉ cần `{ "version": "AAAAAAAAB9E=" }`; phát hành nội dung và chẩn đoán đang lưu, không thay bằng các trường nội dung gửi kèm. Amend gửi cùng cấu trúc draft và thêm reason. PublishedAtUtc giữ thời điểm phát hành đầu; LastUpdatedUtc/revision ChangedAtUtc là giờ DB sau khóa.

### Trạng thái, transaction và lỗi

Clinical khóa Encounter rồi EncounterClinicalRecord bằng UPDLOCK/HOLDLOCK, kiểm quyền/trạng thái, kiểm idempotency và RowVersion, lấy giờ DB. Bản hiện hành + thay thế chẩn đoán + revision (nếu publish/amend) + audit + hoàn tất idempotency commit/rollback cùng IUnitOfWork. Draft không ghi revision. Số revision = MAX + 1 sau khóa bản hiện hành, dùng unique index đã có. Revision chỉ ghi thêm, snapshot nội dung **sau** thao tác cùng danh sách chẩn đoán; không xóa/sửa revision trước. Không kết thúc Encounter hoặc thay đổi hàng chờ trong các lệnh này.

Audit hạ tầng chỉ ID, action, status và số revision; không chép nội dung bệnh án/chẩn đoán/lý do vào AuditLog. Nội dung và lý do nằm trong Clinical revision. Không thêm schema/migration.

| HTTP | code | Điều kiện |
|---|---|---|
| 400 | InvalidInput | JSON/null, version thiếu/sai base64 hoặc không đủ 8 byte; thiếu/sai key; Guid rỗng; dữ liệu chẩn đoán/lý do không hợp lệ |
| 401/403 | — hoặc Forbidden | Chưa đăng nhập / sai vai trò/kênh/claim/bác sĩ ban đầu |
| 404 | EncounterNotFound / ClinicalRecordNotFound | Thiếu lượt khám / bản hiện hành |
| 409 | EncounterClosed | Encounter Completed hoặc Abandoned |
| 409 | AlreadyPublished | Ghi draft hoặc publish trên bản Published (publish lặp không ghi thêm) |
| 409 | NotPublished | Amend bản chưa Published |
| 409 | VersionConflict | RowVersion cũ hoặc có writer khác vừa ghi |
| 409 | IdempotencyConflict / RequestInProgress | Khác payload cùng key / key còn chạy |
| 409 | HistoryUnavailable | Bệnh án Published cũ chưa có revision nền; giữ nguyên dữ liệu, cần người phụ trách chốt bổ sung lịch sử, không tự bịa bản cũ |
| 415 | UnsupportedMediaType | Không gửi JSON |

### Ánh xạ cho Hoàng

| Web đang gọi / gửi | Contract cần dùng |
|---|---|
| GET `/api/clinical/staff/icd10?q=...` | **Chưa có route**, không thuộc việc này; tạm cho nhập tay mã + tên |
| GET `/staff/doctor/encounters/{id}` mong workspace | Route hiện hữu vẫn EncounterDto; lấy bệnh án/chẩn đoán/version từ GET `/staff/doctor/encounters/{id}/record` |
| PUT `/draft`: clinicalNotes, conclusion, followUpInstruction | `clinicalExaminationNotes`, `postCLSConclusion`, `followUpInstructions`; gửi đủ nội dung cần giữ + diagnoses |
| version dạng number | Đổi sang chuỗi base64 từ response `version` |
| saveDoctorDraft không có Idempotency-Key | Thêm key theo quy tắc trên |
| amend: amendedConclusion, amendReason | Gửi cấu trúc đầy đủ với `postCLSConclusion`, `reason` + `diagnoses` và version |
| prescriptionItems | Không lưu bởi các API này; phần kê đơn có contract riêng, không coi lưu bệnh án là lưu đơn |

Contract v0.2 là Draft chờ review; thay đổi backend không chứng minh UI hoặc E2E đã tích hợp.

## 6. Vòng đời CLS — contract trong tiến trình

`IClinicalModule.StartClsServiceAsync(ClsServiceCommand, ct)` và `FinishClsServiceAsync(ClsServiceCommand, ct)` do Scheduling gọi **bên trong UoW đang mở của caller**, sau khi cập nhật trạng thái vé tương ứng. Không tự mở transaction hoặc commit. `ClsServiceCommand(ServiceOrderItemId, RoomId, PerformedByUserId, OperationId?)`: caller đã xác minh phiên phòng, quyền và thanh toán; không lấy RoomId/actor từ body của bệnh nhân.

| Method | Điều kiện vé / item | Tác dụng |
|---|---|---|
| StartClsServiceAsync | Vé CLS thật đúng RoomId/item/Encounter, QueueStatus InProgress; order Confirmed, Encounter chưa đóng; item Ordered/SampleCollected | Item InProgress, audit metadata; đang InProgress thì no-op |
| FinishClsServiceAsync | Vé CLS thật đúng RoomId/item/Encounter, QueueStatus Finished; item InProgress | Item ServiceFinished + CompletedAtUtc giờ DB; tạo đúng một CLSResult Draft với nội dung rỗng và PerformedAtUtc, để Documents có ResultId thật trước upload. Item ServiceFinished/Completed thì no-op |

Khóa Encounter rồi ServiceOrderItem bằng UPDLOCK/HOLDLOCK trong transaction của caller. Giờ DB đọc sau khóa. Caller lỗi sau lời gọi sẽ rollback cả trạng thái Scheduling, item/result và audit. Không có migration, không tự đặt Published hoặc phát ResultPublished khi Finish.

Lỗi in-process là ClinicalException: InvalidRequest (ID rỗng), OrderItemNotFound (thiếu vé/item), Forbidden (sai phòng hoặc Encounter của vé không khớp), EncounterClosed, InvalidStatusTransition (vé/order/item sai trạng thái). Thiếu transaction Clinical participant ném InvalidOperationException, không có thay đổi. Default interface methods chỉ phục vụ fake cũ; bản host ClinicalInfrastructure nối writer thật qua factory, không mặc định thành công.

## 6. Vé CLS thật cho Documents / publisher

Scheduling công bố IClsTicketReader.GetByIdAsync/GetByItemAsync, trả ClsTicketContext(TicketId, EncounterId, ServiceOrderItemId, RoomId, QueueStatus, TicketNumber), null nếu thiếu hoặc không phải vé CLS. Chỉ query schema Scheduling theo PK/index item.

ISchedulingModule.ValidateClsTicketForRoomAsync hiện đọc ticket thật, kiểm RoomId, rồi qua Clinical read contract lấy Encounter.PatientId và CLSResult.Id đúng item. Chưa có result Draft/thiếu dữ liệu/sai phòng trả null. IsServiceFinished chỉ true khi QueueStatus Finished và item ServiceFinished/Completed; IsResultReturned theo CLSResult Published. PatientName/DateOfBirth null khi không có nguồn Identity thích hợp. Bỏ fallback cấp ID ngẫu nhiên/dữ liệu giả; host thiếu wiring cũng từ chối. Cần owner cập nhật docs/api/scheduling.md (lõi riêng).

## 7. Kết quả nháp và publish CLS

Cả ba route map ở Production và Development, RoomAccountOnly/Staff. Actor lấy từ sub và room_id của JWT, áp validator phiên thiết bị hiện có. Không nhận PatientId, StaffId hoặc tên bác sĩ làm bằng chứng quyền.

| Method / route | Request | Response |
|---|---|---|
| GET /api/clinical/staff/room/results/{orderItemId} | Không body | Draft envelope bên dưới |
| PUT cùng route | {summaryText,technicalConclusion?,version,readingDoctorId?} | Draft envelope mới, version mới |
| POST cùng route + /publish | {version,readingDoctorId?}, một Idempotency-Key | Receipt {resultId,orderItemId,resultStatus:"Published",version,publishedAtUtc}; không chứa nội dung |

Draft envelope: {resultId,orderItemId,queueTicketId,resultStatus:"Draft",summaryText,technicalConclusion,version,readingDoctorId?,readingDoctorName?,readingDoctors:[{doctorId,fullName}]}. Không chứa tệp, tên/ngày sinh bệnh nhân hoặc StaffId. queueTicketId do server suy từ orderItemId; dùng để gọi API Documents hiện có.

version là chuỗi base64 của rowversion SQL Server đúng8byte, KHÔNG là JSON number. summaryText trim, bắt buộc1..4000 UTF-16 code units; technicalConclusion trim, rỗng được, tối đa16000. Lưu vào ResultSummary và DetailedFindings. PUT chỉ cập nhật Draft bằng version hiện hành, không ghi revision/Outbox.

Vé CLS phải thuộc phòng, QueueStatus Finished, item ServiceFinished, order Confirmed, Encounter chưa Completed/Abandoned. Bác sĩ đọc lấy từ IIdentityPatientsModule.GetRoomReadingDoctorsAsync(roomId,atUtc): một query danh sách Doctor/Staff/AppUser/Room active, StaffType Doctor, phòng CLS, StaffShiftAssignment đúng ngày Việt Nam và StartsAtUtc<=giờDB<EndsAtUtc, gộp bác sĩ trùng. Một bác sĩ thì auto chọn; nhiều bác sĩ phải chọn DoctorId trong danh sách. Draft lưu StaffId đã xác minh vào ApprovedByStaffId; publish kiểm lại bác sĩ vẫn trong ca, đã hết ca phải chọn lại. ApprovedAtUtc và PerformedByStaffId không dùng theo ERD, không thêm bước duyệt.

Publish mở IUnitOfWork: idempotency24h scope AppUser + Clinical.PublishClsResult → khóa Encounter/item/result → kiểm version/trạng thái/ca → kiểm tệp hiện có đã Uploaded và có UploadedAtUtc → CLSResult Published + PublishedAtUtc giờDB, item Completed, revision1 Published chứa snapshot nội dung → Documents.MarkClsResultFilesPublishedAsync → audit metadata → ResultPublished Outbox → receipt idempotency; commit một lần. Lỗi publisher/caller rollback cả revision/result/item/files/audit/idempotency. Không gọi R2 trong transaction. Audit hạ tầng không sao chép nội dung kết quả.

Cùng key/nội dung trả đúng receipt cũ, kể cả lượt đã đóng, không xem lại nội dung. Cùng key khác nội dung trả409 IdempotencyConflict. Key mới sau Published trả409 ResultAlreadyPublished. Không đổi Draft/sửa nội dung Published qua các route này. Key1..128 ASCII hiển thị, không khoảng trắng; version chuẩn hóa base64 trước hash.

| HTTP | code / trường hợp |
|---|---|
| 400 | InvalidInput: JSON/null/version/key/độ dài sai, ID rỗng hoặc chọn bác sĩ ngoài danh sách/thiếu lựa chọn khi có nhiều bác sĩ |
| 401 | Anonymous/actor không hợp lệ/phiên phòng thật bị vô hiệu hoặc thiếu token phiên |
| 403 | Sai role/channel, thiếu room_id, vé khác phòng hoặc Encounter không khớp |
| 404 | ResultNotFound: thiếu vé/item/result |
| 409 | EncounterClosed, ServiceNotFinished, OrderNotActive, ResultAlreadyPublished, ConcurrencyConflict, ReadingDoctorUnavailable, FilesNotReady, IdempotencyConflict, RequestInProgress |
| 415 | UnsupportedMediaType |

### 7.1 Đọc nội dung đã phát hành

GET service-orders cho bác sĩ yêu cầu DoctorId đúng OriginalDoctor; chỉ trả Result Published, ẩn Draft/Cancelled. Nurse chỉ nhận metadata, Result=null. Route room/encounters/{id}/service-orders cũ giới hạn item theo vé đúng phòng bằng reader batch Scheduling; mọi Result=null, nội dung Draft chỉ đọc từ route mới theo orderItemId. Bệnh nhân phải có ClinicalRecords access (Verified), chỉ nhận Result Published sau IsPostClsConclusionPublishedAsync=true. Không dùng quyền Booking để xem bệnh án. Bác sĩ ban đầu xem Published ngay; phòng không xem lại sau publish.

### 7.2 Event và phần cần phối hợp trước chạy xuyên module

Canonical Clinical.Contracts.ResultPublished v1 phát mỗi item: EventId,EncounterId,ServiceOrderId,CLSResultId,ServiceOrderItemId,OccurredAtUtc,OperationId,Version. Tên CLR khớp EventType.ResultPublished, AggregateType CLSResult/AggregateId resultId; không dùng tên lớp cũ dài vượt cột EventType. Payload chỉ IDs/time, subscriber phải đọc lại readiness của cả đợt và chống replay/out-of-order.

Worker registration/consumer chưa đổi (lõi riêng): phối hợp đăng ký ResultPublished và handler W3-06 sau khi rebase; không bật luồng demo trước khi consumer thật sẵn sàng. #125/#128 chỉ hoàn wiring writer thật/rebase/test và đưa ra khỏi Draft **sau CLN-04 merge**. Không tự merge.

Documents hiện tạo metadata Draft trước R2 rồi cập nhật Uploaded; precheck ở Clinical chặn file đang tải đã nhìn thấy, chưa loại được upload mới chen giữa precheck/commit. Chủ Documents cần guard atomic ở bước ghi metadata/finalize và publish files để không thêm/ghi đè metadata sau Result Published, không phát hành file chưa Uploaded, không giữ transaction khi stream R2. Chưa sửa module Documents trong scope này; đây là điều kiện phối hợp trước nghiệm thu upload/publish đồng thời.

### 7.3 Ánh xạ cho Hoàng

| Web hiện tại | Contract / việc cần sửa |
|---|---|
| GET/PUT room/results/{orderItemId}, POST .../publish | Route đã có; version đổi number→base64 string; PUT trả Draft, POST trả receipt và UI khóa xem lại |
| readingDoctorName tự nhập, availableShiftDoctors:string[] | Chọn readingDoctorId từ readingDoctors[{doctorId,fullName}]; tên chỉ hiển thị, không dùng để ghi StaffId |
| draftFiles trong Clinical DTO | Đọc GET /api/documents/staff/room/results/{queueTicketId}/files riêng |
| Upload Documents bằng orderItemId | Cùng route hiện có nhưng path ID là queueTicketId do Clinical trả; giữ multipart/file và header theo contract Documents |
| ticketNumber/patientName/serviceCode/serviceName trong Draft DTO giả | Không có trong response mới; ghép context hàng chờ được phép, không giả dữ liệu trên server |

Không sửa frontend; UI/E2E/R2 thật chưa kiểm. Sửa/gỡ kết quả Published cần task riêng, schema revision đã có nhưng chưa triển khai trong bản publish này.

## 8. Tạo đợt chỉ định CLS

`POST /api/clinical/staff/doctor/encounters/{encounterId}/cls-orders`, Staff, DoctorOnly. AppUserId từ sub/NameIdentifier, DoctorId từ claim ký `doctor_id`; chỉ OriginalDoctor của Encounter. Không lấy actor/PatientId/tên/giá hoặc phòng từ body. Ẩn danh 401, sai vai trò/kênh/claim/bác sĩ 403.

JSON `{ "serviceIds": ["00000000-0000-0000-0000-000000000001"] }`; 1–50 ID khác rỗng, không trùng. `Content-Type: application/json`, một `Idempotency-Key` 1–128 ký tự ASCII hiển thị không khoảng trắng. Scope AppUser + Clinical.OrderCls, TTL 24h; cùng key và tập ID (không phụ thuộc thứ tự) replay 201; khác nội dung 409 IdempotencyConflict, đang xử lý 409 RequestInProgress. Quyền và Encounter chưa kết thúc kiểm trước replay.

Response 201: `{ order: ServiceOrderDto, tickets: ClsTicketsCreated }`. `order` chứa id, encounterId, orderRoundNumber, orderedAtUtc, prescribedByDoctorId, orderBatchStatus Confirmed, hasActiveReturnTicket false, items; item gồm id, serviceOrderId, medicalServiceId, serviceNameSnapshot, appliedPrice, itemStatus Ordered, isMandatory, completedAtUtc null, result null. `tickets` gồm clsTickets và returnTicket (Scheduling DTO). Tên và IsMandatoryDefault lấy qua IClsServiceDirectory của Scheduling, chỉ đọc theo batch ID đang hoạt động; appliedPrice từ ChargeDto.UnitPrice do Billing tự tra. Tiền VND, timestamp UTC `Z`. Vé quay lại Deferred, chưa active nên hasActiveReturnTicket false.

### Transaction

Khóa Encounter UPDLOCK/HOLDLOCK → kiểm OriginalDoctor/trạng thái → idempotency → đọc directory active → giờ DB → round MAX+1 của Encounter → tạo ServiceOrder Draft + ServiceOrderItem → IBillingModule.CreateClsChargesAsync (EncounterId, PatientId, ServiceOrderId, mỗi item quantity1) → ISchedulingModule.CreateClsTicketsAsync (vé CLS + một vé quay lại Deferred) → ghi snapshot giá, order Confirmed, Encounter WaitingCLS → audit + response idempotency. Tất cả cùng IUnitOfWork; Clinical/Billing/Scheduling/Shared phải là participant (host Api hiện có). Không gọi cổng thanh toán trong transaction. Bất kỳ lỗi Billing/Scheduling nào rollback cả order/items/fees/tickets/audit/idempotency; không giữ lại đợt Draft rác.

Audit chỉ EncounterId, round, DoctorId và số item. Không tạo migration hoặc FK chéo schema. Không thay đổi bộ đếm suất khám đầu; không tự kết thúc Encounter.

| HTTP | code | Điều kiện |
|---|---|---|
| 400 | InvalidInput | JSON/null, Guid hoặc danh sách dịch vụ không hợp lệ, thiếu/sai key |
| 401/403 | — hoặc Forbidden | Chưa đăng nhập / sai vai trò/kênh/claim/OriginalDoctor |
| 404 | EncounterNotFound | Thiếu lượt khám |
| 409 | EncounterClosed | Completed/Abandoned |
| 409 | ClsBatchInProgress | Encounter đang WaitingCLS: đợt trước chưa xong, không mở đợt mới (tránh vé quay lại thứ hai) |
| 409 | MedicalServiceUnavailable | Dịch vụ thiếu/ngừng hoặc Scheduling không tìm được phòng hoạt động |
| 409 | IdempotencyConflict / RequestInProgress | Khóa xung đột / đang xử lý |
| 409 | PriceNotConfigured / AmbiguousPrice / DuplicateCharge | Billing từ chối cấu hình giá/khoản phí |
| 409 | InitialTicketNotFound | Scheduling không có vé khám đầu của Encounter |
| 409 | InvalidInput / InvalidRequest từ dependency | Scheduling/Billing từ chối command theo contract; transaction rollback |
| 415 | UnsupportedMediaType | Không gửi JSON |

### Hủy một mục CLS — yêu cầu còn thiếu

Chưa map lệnh hủy hoặc giả ghi Cancelled. IBillingModule chưa có hàm xử lý hủy theo ServiceOrderItemId (bao gồm phí chưa trả và khoản đã trả theo chính sách owner), ISchedulingModule chưa công bố lệnh hủy vé cho Clinical. Cần chủ contract chốt lệnh tham gia UoW, khóa tài chính/vé và idempotency; sau đó Clinical khóa Encounter/item, chỉ nhận item chưa thực hiện, đổi Cancelled và gọi hai module cùng transaction. Không tự sửa thu/hoàn tiền. Phần này còn chờ contract cho W3-13/W3-07.

### Ánh xạ web

Web `orderClsServices` dùng đúng POST route và body serviceIds/Idempotency-Key. Response là order+tickets, cần reload workspace; không phải DoctorEncounterWorkspaceDto. Route GET `/api/clinical/staff/doctor/cls-services` chưa thuộc việc này; danh mục thuộc Scheduling. Các API draft/publish/amend là PR độc lập; UI/E2E chưa kiểm chứng.

Scheduling công bố IClsServiceDirectory.GetAsync(IReadOnlyList<Guid>, ct) trả OrderableClsService(Id, Name, IsMandatory), 1–50 ID distinct nonempty; chỉ trả active, không ghi/không cache schema khác. Cần chủ docs/api/scheduling.md bổ sung mục contract này (lõi riêng), không sửa tài liệu lõi trong PR này.

## 9. Tiến trình lượt khám theo hàng đợi (thêm 18/11/2026, trưởng nhóm chốt)

`IClinicalModule.StartReturnVisitAsync(encounterId, performedByUserId)` và `FinishConsultationAsync(encounterId, performedByUserId)` do Scheduling gọi trong IUnitOfWork của lệnh hàng đợi, sau khi đổi trạng thái vé.

| Lệnh | Quy tắc |
|---|---|
| Bác sĩ bắt đầu vé quay lại | `WaitingCLS` → `ReturningDoctor` (bác sĩ đọc kết quả, có thể chỉ định đợt mới); trạng thái khác không đổi |
| Bác sĩ khám xong vé khám đầu hoặc vé quay lại | `WaitingCLS` (vừa chỉ định CLS) hoặc `Completed`: không đổi. `InProgress`/`ReturningDoctor`: bệnh án phải `Published`, Encounter → `Completed`, `CompletedAtUtc` = giờ DB, AuditLog. Chưa phát hành: `ClinicalException(RecordNotPublished)`, rollback cả vé |
| Lượt khám `Abandoned` | `EncounterClosed` |

Sau khi Encounter `Completed`, job kết thúc phiên (Scheduling) chuyển lịch hẹn `CheckedIn` sang `Completed` khi không còn vé mở.

## 14. Staff lists — v0.7, 18/11/2026

Hai GET chỉ đọc, kênh Staff. Không tạo alias cho route Scheduling đã có. Không thay schema hoặc trạng thái luồng khám.

### GET `/api/clinical/staff/nurse/queue?roomId={guid}&page=1&pageSize=50`
Policy NurseOnly; 401 ẩn danh; 403 sai role/channel, actor không hợp lệ, Nurse/AppUser/Room không active hoặc không có ca đúng phòng/ngày GMT+7 tại giờ DB, trong khoảng `[StartsAtUtc,EndsAtUtc)`. Ca hết hạn bị từ chối trước khi đọc vé/context. `roomId` bắt buộc, Guid không rỗng. `page` 1..1000, `pageSize` 1..100, ngoài giới hạn 400 InvalidInput; query không parse được là framework 400.
Response `{items,page,pageSize,hasMore}`, không totalCount. Items là vé InitialConsultation trong ngày GMT+7 hiện tại, trạng thái Waiting/Called/InProgress/Deferred; thứ tự QueuedAtUtc, SequenceNumber, Id, trang đọc size+1. Chỉ ghép Encounter có OriginalRoomId đúng phòng. `hasMore` phản ánh trang vé Scheduling (vé chưa có Encounter bị bỏ, không tự lấy dữ liệu phòng khác).
Item: `{encounterId,queueTicketId,ticketNumber,patientName,doctorId,specialtyName,status,encounterStatus,version,lastVitalsAtUtc?}`. `status` là trạng thái vé; Encounter giữ enum hiện có; `version` base64 rowversion, không number; `lastVitalsAtUtc` UTC ISO-8601 hoặc null nếu chưa đo. Tên bệnh nhân lấy batch Identity; thiếu contact trả chuỗi rỗng, không đoán tên. Không trả năm sinh/tên bác sĩ vì contract batch hiện tại chưa có; UI dùng doctorId và bỏ năm sinh cho tới khi có reader được chốt.
Scheduling công bố `ISchedulingModule.GetClinicalQueueAsync(roomId,atUtc,page,pageSize,ct)` chỉ trả DTO vé, không IQueryable/entity. Clinical kiểm ca trước lời gọi. `atUtc` do server lấy từ IDbClock, không query từ client. Identity công bố `IsNurseOnDutyAsync(appUserId,roomId,atUtc,ct)` theo OWN-10 bổ sung trong phiên; default method ném NotSupportedException. Không query chéo schema, không N+1.

### GET `/api/clinical/staff/doctor/records?keyword={encounterId}&page=1&pageSize=50`
Policy DoctorOnly (Staff); 401/403 như trên, thiếu DoctorId hợp lệ 403. Chỉ Encounter.OriginalDoctorId bằng claim DoctorId, có EncounterClinicalRecord; bác sĩ khác nhận trang rỗng. Không mở quyền admin. Keyword vắng/trống: không lọc; có keyword chỉ nhận exact EncounterId GUID không rỗng, sai 400 InvalidInput. Schema không có EncounterCode và reader tên bệnh nhân để tìm toàn bộ; không tạo mã/tra cứu tên giả. Phân trang như nurse, thứ tự CheckedInAtUtc giảm dần rồi Id tăng. Mỗi dòng gồm `{id,patientId,patientName,serviceDate,diagnosis,status}`; serviceDate yyyy-MM-dd theo GMT+7, status Draft/Published/Amended; diagnosis là chẩn đoán chính đầu tiên (rồi Id), rỗng khi chưa có. Chỉ ghép tên bệnh nhân batch trên trang hiện tại.

### Ánh xạ cho frontend (Hoàng)
| Route web đang gọi | Backend thật / thay đổi web |
|---|---|
| GET nurse/queue | Route mới cùng prefix Clinical; thêm roomId; đọc envelope.items; version string; xem DTO ở trên |
| POST nurse/queue/{encounterId}/call | POST `/api/scheduling/staff/rooms/{roomId}/call-next`, body `{stationId?}`; server chọn người tiếp theo, không chọn tùy ý EncounterId; response vé hoặc 204 |
| GET doctor/queues | GET `/api/scheduling/staff/rooms/{roomId}/queue?page=1&pageSize=50`; envelope.items; phân nhóm TicketType InitialConsultation/ReturnConsultation; không có encounterId/patientName trong DTO hiện có, cần reader context được chốt riêng nếu màn hình cần những trường đó |
| POST doctor/call-next | POST `/api/scheduling/staff/rooms/{roomId}/call-next`, body `{stationId?}`; bỏ queueKind, chính sách trộn do server chọn; response queueTicketId/ticketNumber, không encounterId |
| GET doctor/records | Route mới cùng prefix Clinical; envelope.items; keyword chỉ exact EncounterId; dùng id thay encounterCode |
| GET room/queue | GET `/api/scheduling/staff/rooms/{roomId}/queue`; `RoomAccount` bị 403 sai RoomId; đọc envelope.items, dùng queueTicketId |
| POST room/queue/{orderItemId}/action | Call → rooms/{roomId}/call-next; ConfirmPresence/Start → tickets/{queueTicketId}/start; Defer → tickets/{queueTicketId}/requeue; FinishProcedure → tickets/{queueTicketId}/finish, tất cả dưới `/api/scheduling/staff`; không gửi orderItemId/version số; body theo contract Scheduling |

Không tạo route thứ hai cho các command. GET doctor/room queue hiện có chưa chứa toàn bộ DTO màn hình giả; phần cần context thêm cần chốt contract, không tự suy từ client. Build/test backend không chứng minh web đã tích hợp.


## Hành trình hôm nay — v0.8,18/11/2026

GET `/api/clinical/patient/today-journey?patientProfileId=<guid>` dùng PatientOnly/Patient, Cache-Control:no-store. Query optional; nếu có phải đúng một Guid khác rỗng. Sai query400 InvalidInput; ẩn danh/actorJWT không phải Guid hợp lệ401; sai role/kênh403.

Identity reader chỉ trả PatientId/FullName sau quyền ClinicalRecords hiện có: AppUser active thuộc kênh Patient (không Staff/RoomAccount), liên kết active và Verified. Không truyền profile thì cần đúng một hồ sơ Self active (xét mọi trạng thái xác minh), không tự lấy hồ sơ người thân. Identity báo trạng thái qua PatientJourneyException trong contract, trước khi Clinical đọc Encounter/queues/Billing; không truy vấn chéo schema. Không đổi schema/auth/token.

Bổ sung v0.9 (08/12/2026), mọi lỗi dưới đây có `detail` tiếng Việt và `Cache-Control: no-store`:

| Trường hợp | HTTP | code | detail |
| --- | --- | --- | --- |
| Self active của chính tài khoản còn Pending, bỏ trống query hoặc chọn đúng Self | 403 | PROFILE_PENDING_VERIFICATION | Hồ sơ đang chờ tiếp tân xác minh. Vui lòng đến quầy tiếp nhận để được xác minh. |
| Bỏ trống query nhưng không có Self active | 404 | SelfProfileNotFound | Tài khoản chưa có hồ sơ chính chủ. Vui lòng tạo hồ sơ hoặc liên hệ quầy tiếp nhận. |
| Self active của chính tài khoản bị Rejected, mặc định hoặc chọn đúng Self | 404 | SelfProfileRejected | Hồ sơ chính chủ đã bị từ chối xác minh. Vui lòng liên hệ quầy tiếp nhận. |
| Explicit profile không tồn tại/không thuộc quyền; hồ sơ người thân chưa Verified; Self Revoked; account inactive/Staff/RoomAccount; mặc định có nhiều Self active | 404 | NotFound | Không tìm thấy hồ sơ hoặc bạn không có quyền xem hành trình của hồ sơ này. |

Self Verified và người thân explicit Verified giữ response 200 hiện hành. Trạng thái hồ sơ của tài khoản khác không được tiết lộ. Backend trước thay đổi chưa có endpoint nào trả PROFILE_PENDING_VERIFICATION; 403 biểu thị liên kết chưa đủ quyền ClinicalRecords.

Response200 khớp TodayJourneyDto:
`{patientProfileId,patientName,serviceDate,appointmentId?,encounterStatus?,currentCallText?,unpaidClsCount,steps:[{id,title,location,status,queueNumber?,updatedAt?,displayNumber?,resultStatus?,detail?}]}`. Các field nullable trảnull khi chưa có. serviceDate yyyy-MM-dd theo DBclock GMT+7; thời điểm UTC ISO8601Z.

Bổ sung 07/12/2026 (tương thích ngược, thêm field): `resultStatus` chỉ có ở chặng CLS, là trạng thái CLSResult của mục chỉ định (Draft/Approved/Published/Cancelled), null khi chưa có kết quả. `detail` là câu cho bệnh nhân, không chứa nội dung kết quả: CLS có kết quả Published → "Đã có kết quả."; CLS Finished chưa Published → "Đã thực hiện, đang chờ trả kết quả."; vé quay lại Deferred → "Đang chờ kết quả: <tên các chặng CLS chưa Published>. Khi đủ kết quả, hệ thống tự xếp bạn vào hàng chờ gặp lại bác sĩ." (không còn chặng nào chờ thì "Đang chờ hệ thống xếp lượt gặp lại bác sĩ."); các trường hợp khác null. Đọc kết quả một lần theo danh sách ServiceOrderItemId của các vé trong response.

- Chọn lượt đang mở (InProgress/WaitingCLS/ReturningDoctor) của bệnh nhân, kể cả từ hôm trước; nếu không có, lấy lượt đã kết thúc trong ngày, mới nhất CheckedInAtUtc rồiId. Không chọn lượt bắt đầu từ ngày tương lai. Khi có nhiều lượt cũ do dữ liệu lỗi, ưu tiên active mới nhất; chỉ một hành trình trong response.
- Clinical chỉ đọc Encounter của mình. Scheduling qua ISchedulingModule đọc lịch cùng patient/ngày và các vé của lượt đã chọn có QueuedAtUtc trong ngày `[00:00,00:00 hôm sau)` GMT+7. QueuedAtUtc là COALESCE(ActivatedAtUtc,IssuedAtUtc), vì vậy vé quay lại cấp hôm trước nhưng kích hoạt hôm nay vẫn hiện. Caller Clinical kiểm quyền và cặp Encounter/Appointment trước khi gọi; Scheduling không query Clinical schema.
- Khi chưa có lượt, chọn lịch CheckedIn trước Scheduled rồi Completed, mới nhất ConfirmedAtUtc/Id trong ngày. Lịch Scheduled chưa check-in có một bước Waiting tại phòng được phân công. Không có lịch/lượt trảstepsrỗng,không404.
- Vé sort QueuedAtUtc,SequenceNumber,Id, bỏCancelled. Step id=QueueTicketId, queueNumber=TicketNumber; Finished→Completed, còn Waiting/Called/Deferred/InProgress giữ tên. title Khám ban đầu/Quay lại bác sĩ hoặc tên CLS snapshot từ khoản thu; thiếu snapshot dùng nhãn Cận lâm sàng. location lấy catalog phòng Identity trong một lần đọc, thiếu tên trảchuỗirỗng. updatedAt dùng timestamp trạng thái đã có, không tạo timestamp giả cho deferred.
- currentCallText chỉ có khi có vé Called, chọn CalledAtUtc mới nhất rồiId, hiển thị số và tên phòng. Không suy trạng thái Called từ payment hoặc sự kiện Outbox.
- unpaidClsCount đếm Charges của Billing.GetEncounterCostSummaryAsync: CLSService, Pending/PartiallyPaid và TotalAmount>PaidAmount; loạiPaid/Cancelled/Waived/giá0. Không dùng Clinical payment mirror để đoán số nợ; không sửa giá, phiếu thu/hoàn, PaymentIntent hoặc gọi VNPAY.
- Không trả chẩn đoán, kết luận, nội dung kết quả hoặc tệp. Đây là dữ liệu logistics đọc sống, không snapshot transaction xuyên module; trạng thái có thể thay đổi giữa các query.

Ví dụ dữ liệu giả:
```json
{"patientProfileId":"00000000-0000-0000-0000-000000000001","patientName":"Bệnh nhân thử","serviceDate":"2087-02-04","appointmentId":null,"encounterStatus":null,"currentCallText":null,"unpaidClsCount":0,"steps":[]}
```

## Context hàng chờ nhân viên — v0.8

Không tạo `/api/clinical/staff/doctor/queues` hoặc `/api/clinical/staff/room/queue`. Dùng GET `/api/scheduling/staff/rooms/{roomId}/queue?page=&pageSize=` hiện có; giữ envelope và thứ tự/ngày/trạng thái trước đây. Mỗi items thêm `encounterId`, `serviceOrderItemId` (nullable, vé CLS) và `patientName`. QueueTicketId vẫn dùng cho start/requeue/finish; ServiceOrderItemId dùng đọc/ghi kết quả Clinical. Các field QueueStatus/TicketType giữ enum backend, không tự đổi sang queueKind/status/version số của DTO web.

Reader Scheduling lấy ID trong schema mình; IClinicalModule.GetQueuePatientContextsAsync batch tối đa100lượt→PatientId, rồi IIdentityPatientsModule.GetPatientContactsAsync batch tên. Không N+1 hoặc join chéo schema; thiếu context/tên trảchuỗirỗng, không đoán tên. Phạm vi: giữ role staff đang được route cho phép; RoomAccount chỉ room_id của phiên, Doctor cần doctor_id/phòng của quota hôm nay; Nurse cần AppUserId và ca trực đang hoạt động đúng phòng/ngày theo DBclock, sai ca/phòng403. Nếu ngày đổi giữa đọc queue và kiểmca, Nurse403 và tải lại. Receptionist giữ quyền đọc route như trước. Admin/Patient không truy cập route staff này.

Public display vẫn dùng PublicQueueNumber riêng, chỉ TicketNumber/SequenceNumber, không thêmEncounterId/tên bệnh nhân. Nurse queue và doctor records từ#155 được giữ nguyên. Các method I<M>Module mới có default throw NotSupportedException; constructor/DI queue/report không thay, tương thích rebase#161.

| Web gọi | Route backend / khác biệt |
|---|---|
| GET /api/clinical/patient/today-journey | Cùng route/query/TodayJourneyDto; profile bỏ trống dùngSelf đúng quyền, chưa cólượt trả200stepsrỗng |
| GET /api/clinical/staff/doctor/queues | GET /api/scheduling/staff/rooms/{roomId}/queue; thêmencounterId/patientName; TicketType InitialConsultation/ReturnConsultation, trạng thái backend và envelope |
| GET /api/clinical/staff/room/queue | Cùng routeScheduling; thêmencounterId/patientName/serviceOrderItemId, phân véCLS; chưa đủserviceCode/resultStatus/readingDoctorName/version củaDTOweb |

Yêu cầu owner cập nhật contract lõi `docs/api/scheduling.md`: các field staff queue mới, Nurse room/shift403 và giữ publicDTO chỉsố. Không sửa file lõi trong PR này; không cần schema/migration/Bootstrapper. UI/E2E/device thật chưa kiểm.
