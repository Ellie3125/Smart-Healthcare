# Contract chatbot

- contract_version: **v0.7** (§3 đã có trên dev 18/11/2026; §4 trưởng nhóm chốt 27/12/2026; xem kết quả khám §5.1 chốt 29/12/2026)
- Người giữ: theo ownership.md mục 1. Task: CB-00. Bên dùng: CB-01..CB-11 (dịch vụ chatbot), CB-08 (giao diện chat trên web bệnh nhân).
- Nguồn: Phạm vi nghiệp vụ v2.13 §1, §2.1–2.2, §7; Giải pháp kỹ thuật v2.14 §2.1, §11.1–11.7; Kiến trúc hệ thống §8.7; luật BOT-01..BOT-12 (`docs/ai/instructions/chatbot-langchain-ollama.md`).
- Dựa trên: `docs/api/scheduling.md` v0.2 Approved, `docs/api/identity.md` (dev 1026563), `docs/conventions.md` (ProblemDetails + `code`, JSON camelCase, UTC ISO-8601 có `Z`, ngày `yyyy-MM-dd`, `Idempotency-Key`).

## 1. Thành phần và đường đi

```text
web bệnh nhân ──HTTPS──▶ .NET (BE1/BE2), API chat kênh Patient (§3)
                           │ kiểm JWT Patient + quyền trên hồ sơ, gắn ngữ cảnh
                           ▼ mạng Docker nội bộ
                        dịch vụ chatbot FastAPI (§2), không public
                           │ công cụ gọi REST API công khai của .NET bằng token của chính người dùng (§5)
                           │ model: Ollama trên Colab qua ngrok (x-api-key)
web bệnh nhân ──HTTPS──▶ .NET, đặt/đổi/hủy khi bấm nút trên thẻ (§4.2), không đi qua chatbot
```

- Chatbot chỉ có trên web bệnh nhân, cho vai trò `Patient` kênh `Patient` (BOT-01). Web bệnh nhân không gọi thẳng dịch vụ chatbot.
- Model không có công cụ thay đổi dữ liệu. Đặt, đổi, hủy chỉ thực thi khi người dùng bấm nút trên thẻ xác nhận; web gọi thẳng .NET (§4.2). Câu "đồng ý" trong ô chat không thực thi gì; chatbot trả lời nhắc bấm nút (BOT-05).
- Model lỗi, timeout hoặc tạm ngưng không đổi DB; người dùng tiếp tục thủ công trên cùng BookingAttempt (BOT-06).

## 2. API nội bộ của dịch vụ chatbot (.NET → FastAPI)

Chỉ mở trong mạng Docker (`http://chatbot:8000`), không qua Nginx/Cloudflare. Mọi request trừ `/health` mang header `X-Chatbot-Key` khớp biến môi trường `CHATBOT_INTERNAL_KEY` (secret, đặt ở cả .NET và chatbot; sai hoặc thiếu trả 401). Đây là lớp chặn thứ hai, lớp thứ nhất là không public.

### 2.1 `POST /v1/turns`

Một lượt chat. .NET gọi sau khi đã kiểm quyền (§3.2).

Header:
- `X-Chatbot-Key`.
- `Authorization: Bearer <access token của người dùng>`: .NET chuyển nguyên token Patient đã xác thực. Chatbot chỉ dùng để gọi API .NET (§5), không giải mã để lấy danh tính, không ghi log, không đưa vào prompt hay checkpoint.

Body:
```json
{
  "conversationId": "<guid>",
  "userId": "<guid>",
  "patientId": "<guid>",
  "messageId": "<guid>",
  "text": "tôi muốn khám tim thứ sáu này",
  "suggestion": null,
  "locale": "vi"
}
```
- `userId`, `patientId`, `conversationId` do .NET điền từ phiên và từ cuộc trò chuyện đã kiểm (§3.2); vào `ChatContext` (Giải pháp §11.3.3), công cụ đọc qua `runtime.context`, không phải tham số model điền (BOT-03).
- `messageId` do .NET cấp mỗi lượt.
- Đúng một trong `text` (≤ 1000 ký tự) hoặc `suggestion` (mã nút gợi ý §6.2).

200:
```json
{
  "reply": "Bác sĩ Nguyễn Văn A còn 5 suất ngày 14/11/2026, phí khám 150.000 VND.",
  "intent": "SEARCH_SLOTS",
  "suggestions": ["SEARCH_SLOTS", "VIEW_APPOINTMENTS"],
  "proposal": null,
  "options": [ { "kind": "Doctor", "doctorId": "<guid>", "serviceDate": "2026-11-14", "label": "BS Nguyễn Văn A, còn 5 suất, 150.000 VND" } ]
}
```
- `proposal`: `Proposal` (§4.1) khi lượt này đã xác định đúng một việc cần xác nhận; web bệnh nhân hiển thị thẻ.
- `emergency` (bool, mặc định `false`): `true` khi câu có dấu hiệu cấp cứu (intent `EMERGENCY`, BOT-12). .NET bỏ `intent` nhưng giữ trường này; web hiện nút gọi 115 và không hiện nút đặt lịch.
- `options`: lựa chọn bấm được (bác sĩ, lịch hẹn, chuyên khoa, lần khám `kind=Encounter` có `encounterId`, hồ sơ `kind=Profile`, trang có sẵn `kind=Page` có `page`: `TODAY_JOURNEY` hoặc `CLS_PAYMENTS`); có `proposal` thì bấm là mở thẻ xác nhận, không thì gửi lượt mới. Nút "Đổi lịch" gửi `text` "đổi lịch <mã lịch hẹn>". Số suất chỉ để tham khảo (Giải pháp §11.6).
- 503 `ChatbotUnavailable`: Colab tắt, lỗi kết nối, 401 từ ngrok hoặc quá `OLLAMA_TIMEOUT_SECONDS`; lượt dừng, không gọi công cụ thay đổi dữ liệu (Giải pháp §11.7.5). Câu đi đường tắt (BOT-11) vẫn trả lời được khi model tạm ngưng.
- 404 `ConversationNotFound`: `conversationId` không thuộc `userId` hoặc đã hết hạn (§3.3).
- 401 `SessionExpired`: API .NET trả 401 với token được chuyển; .NET trả lại cho web bệnh nhân để đăng nhập lại.

### 2.2 `GET /health`

200 `{ "available": true, "model": "qwen2.5:3b" }`. `available=false` khi không gọi được `OLLAMA_BASE_URL/api/tags` trong ~3 giây, bị 401, gặp trang lỗi ngrok hoặc thiếu tag `OLLAMA_MODEL`; kết quả cache vài giây (CB-11, Giải pháp §11.7.5). Không cần `X-Chatbot-Key`, không lộ địa chỉ ngrok.

### 2.3 `DELETE /v1/conversations/{conversationId}`

Xóa checkpoint khi người dùng đóng cuộc trò chuyện hoặc đăng xuất. Header `X-Chatbot-Key`; body `{ "userId": "<guid>" }`, chỉ xóa khi khớp chủ. 204.

## 3. API chat của .NET cho web bệnh nhân

Route theo tiền tố kênh (`docs/conventions.md`, scheduling Q7). Module Notifications (`/api/notifications/patient/chat`, Q-C1 chốt 18/11/2026), chỉ chuyển tiếp, không bảng. Policy `PatientOnly`. Lỗi ProblemDetails có `code`. Cấu hình .NET: `Chatbot__BaseUrl` (ví dụ `http://chatbot:8000`), `Chatbot__InternalKey` (= `CHATBOT_INTERNAL_KEY`, chỉ qua biến môi trường); thiếu một trong hai thì `available=false` và gửi lượt trả 503.

### 3.1 Route

| Method + route | Mục đích | Thành công | Lỗi (`code`) |
|---|---|---|---|
| `GET /api/notifications/patient/chat/status` | Chatbot có dùng được không, để ẩn hoặc làm mờ ô chat | 200 `{ "available": bool }` | — |
| `POST /api/notifications/patient/chat/conversations` | Mở cuộc trò chuyện cho một hồ sơ | 201 `{ "conversationId", "patientId", "available" }` | 400 `InvalidInput`; 404 `ProfileNotFound` |
| `POST /api/notifications/patient/chat/conversations/{conversationId}/messages` | Gửi một lượt | 200 như §2.1 (bỏ `intent`) | 400 `InvalidInput`; 401 `SessionExpired`; 404 `ProfileNotFound`, `ConversationNotFound`; 503 `ChatbotUnavailable`; 429 `TooManyRequests` |
| `DELETE /api/notifications/patient/chat/conversations/{conversationId}` | Đóng cuộc trò chuyện | 204 | 404 `ConversationNotFound` |

- Body mở cuộc trò chuyện: `{ "patientId": "<guid>" }`. Body gửi lượt (v0.2): `{ "patientId": "<guid>", "text": "..." }` hoặc `{ "patientId": "<guid>", "suggestion": "VIEW_APPOINTMENTS" }`; `patientId` là hồ sơ đã dùng khi mở cuộc trò chuyện (.NET không lưu, Q-C2), .NET kiểm quyền Booking ở mỗi lượt (mất quyền → 404 `ProfileNotFound`), chatbot trả `ConversationNotFound` khi khác chủ đã ghi ở lượt đầu. `text` cắt khoảng trắng, ≤ 1000 ký tự; đúng một trong `text` hoặc `suggestion`.
- `status` gọi `GET /health` của chatbot, cache vài giây. Chatbot không chạy (profile `chatbot` tắt) cũng trả `available=false`.
- Giới hạn tần suất: 10 lượt/phút mỗi tài khoản (fixed window, đã có trên dev; giá trị chốt lại khi đo p95 ở CB-09). Bị chặn trả 429 `TooManyRequests` kèm `Retry-After`.
- Lượt không tới được chatbot (chưa cấu hình, lỗi kết nối, quá 90 giây, chatbot trả 503, sai `X-Chatbot-Key`) đều trả 503 `ChatbotUnavailable`; sai khóa được log lỗi cấu hình phía .NET.
- Web bệnh nhân (CB-08) đã dùng `chat/status`, `chat/conversations`, `chat/conversations/{id}/messages` với body ở trên (18/11/2026).

### 3.2 Cách .NET truyền ngữ cảnh

| Thông tin | Nguồn | Cách truyền |
|---|---|---|
| userId | claim `sub` của JWT Patient | body `userId` |
| patientId | client chọn hồ sơ khi mở cuộc trò chuyện; .NET kiểm `CanAccessPatientAsync(userId, patientId, AccessLevel.Booking)` ở **mỗi lượt** (quyền có thể bị thu hồi giữa chừng) | body `patientId`; cố định theo cuộc trò chuyện, đổi hồ sơ là mở cuộc mới |
| conversationId | .NET cấp GUID khi mở cuộc trò chuyện | body `conversationId` = `thread_id` của checkpointer |
| token | header `Authorization` của request vào .NET | header `Authorization` sang chatbot; không lưu ở .NET hay chatbot |
| messageId | .NET cấp mỗi lượt | body `messageId` |

Token hết hạn giữa cuộc trò chuyện thì công cụ nhận 401 và lượt trả `SessionExpired`; checkpoint vẫn còn, đăng nhập lại tiếp tục được cùng `conversationId` nếu chưa hết hạn (§3.3).

### 3.3 Gắn cuộc trò chuyện với người dùng

**Q-C2** (§9). Đề xuất: không thêm bảng .NET. Chatbot lưu chủ cuộc trò chuyện (`conversationId`, `userId`, `patientId`, `lastActiveUtc`) cùng tệp SQLite của checkpointer trên volume `/data`; lượt có `userId` hoặc `patientId` không khớp trả 404 `ConversationNotFound`. Hết hạn không hoạt động (đề xuất 30 phút, cùng chính sách phiên) thì xóa cả chủ lẫn checkpoint (Giải pháp §11.4.1). Chủ cuộc trò chuyện là định danh nội bộ của dịch vụ, không vào prompt.

## 4. Thẻ xác nhận đặt, đổi, hủy (H-06 chốt 27/12/2026)

Chatbot không có lệnh ghi. Nó đọc .NET bằng token người dùng rồi trả `proposal`; web bệnh nhân hiện thẻ; bệnh nhân bấm nút thì **web** gọi API có sẵn của đường thủ công (`docs/api/scheduling.md`) bằng phiên của họ. .NET không lưu đề nghị, không thêm route hay bảng; phương án dùng `Operation` `Pending` đã bỏ.

### 4.1 `Proposal`

```json
{
  "action": "Reschedule",
  "summary": "Đổi lịch LH261120-AAAA0001 (20/11/2026) sang BS Nguyễn Văn A ngày 25/11/2026, giữ nguyên phí 150.000 VND.",
  "doctorId": "<guid>",
  "doctorName": "BS Nguyễn Văn A",
  "doctorRankName": "Bác sĩ Chuyên khoa I",
  "specialtyName": "Khoa Nội",
  "serviceDate": "2026-11-25",
  "fee": 150000,
  "currency": "VND",
  "appointmentId": "<guid>",
  "appointmentNumber": "LH261120-AAAA0001"
}
```

- `action`: `Book`, `Reschedule`, `Cancel`. `doctorId`, `serviceDate`: bác sĩ và ngày sẽ khám (với `Cancel` là của lịch bị hủy). `appointmentId`, `appointmentNumber`: lịch cần đổi hoặc hủy, `null` khi `Book`.
- Mọi trường lấy từ phản hồi .NET; không trường nào do model điền. `patientId` chỉ có ở thẻ `Book` đặt cho người nhà (§5.3); `null` thì web dùng hồ sơ của cuộc trò chuyện lúc gửi lượt.
- Vị trí: `proposal` của lượt khi đã xác định đúng một việc; và `options[].proposal` để bấm thẳng từ danh sách (bác sĩ: `Book` hoặc `Reschedule`; lịch hẹn còn hủy được: `Cancel`).

### 4.2 Nút trên thẻ gọi gì

| `action` | API .NET (web gọi, `Idempotency-Key` riêng mỗi thẻ) | Sau khi thành công |
|---|---|---|
| `Book` | `POST /api/scheduling/patient/booking-attempts` rồi `POST .../booking-attempts/{id}/hold` | Mở trang thanh toán của lượt giữ chỗ (5 phút) |
| `Reschedule` | `POST /api/scheduling/patient/appointments/{id}/reschedule` | Thẻ hiện mã lịch mới |
| `Cancel` | `GET .../appointments/{id}/cancellation-preview` để hiện số tiền hoàn, đọc lại lúc bấm; rồi `POST .../appointments/{id}/cancel` | Thẻ hiện số tiền hoàn theo phản hồi |

- .NET kiểm quyền, trạng thái, mốc 05:00, sức chứa, cùng mức phí và idempotency như đường thủ công. Lỗi trả theo `code`; web hiện lỗi và không báo thành công.
- Số tiền hoàn lúc bấm khác số đang hiện thì web cập nhật thẻ và yêu cầu bấm lại.
- Câu "đồng ý" trong ô chat: chatbot nhắc bấm nút, không gọi gì. Câu "thôi": chatbot bỏ bước chờ.
- Lịch đặt qua thẻ ghi kênh `Web`. Thẻ không có thời hạn riêng: bấm thẻ cũ là một lệnh mới, .NET kiểm lại từ đầu.

## 5. Intent ↔ công cụ ↔ endpoint .NET

Công cụ gọi REST API công khai của .NET với header `Authorization` của người dùng (§2.1), giống web bệnh nhân (BOT-04). `patientId` trong URL/body lấy từ `runtime.context`, không do model điền. Mọi API kiểm lại quyền; công cụ không gọi contract module hay DB.

### 5.1 Bảng chính

| Intent | Công cụ | Endpoint .NET | Trạng thái endpoint |
|---|---|---|---|
| SEARCH_SLOTS | `search_doctors(service_date, specialty_code?, doctor_rank_code?)` | `GET /api/scheduling/patient/doctors?serviceDate&specialtyId&doctorRankId&page&pageSize` | **Có** (scheduling §4.3 Approved). Thiếu tên chuyên khoa/cấp bậc cho bệnh nhân: E5 |
| BOOK | `search_doctors`, `choose_option(number)` | không gọi thêm; thẻ `Book` lấy từ danh sách vừa hiện | **Có** (§4) |
| VIEW_APPOINTMENTS | `list_my_appointments(status?)` | `GET /api/scheduling/patient/appointments?patientId` | **Thiếu**: E2 (scheduling §5 dự kiến) |
| RESCHEDULE | `change_appointment("reschedule", appointment_date_text?, new_date_text?)`, `choose_option(number)` | `GET .../patient/appointments`, `GET .../patient/doctors`; chỉ bác sĩ cùng mức phí | **Có** (§4) |
| CANCEL | `change_appointment("cancel", appointment_date_text?)`, `choose_option(number)` | `GET .../patient/appointments` | **Có** (§4) |
| VIEW_TICKET | `get_appointment(appointment_id)` | `GET /api/scheduling/patient/appointments/{appointmentId}`: mã lịch hẹn, số thứ tự sau check in | **Thiếu**: E2; số thứ tự phụ thuộc W3-02 và Q1 scheduling |
| VIEW_EXAM_PAYMENT | `get_exam_payment(appointment_id \| booking_attempt_id)` | `GET /api/billing/patient/exam-payments?bookingAttemptId` | **Thiếu**: E3 (Billing, ngoài vùng) |
| VIEW_VISIT_HISTORY | `get_visit_history()` (hồ sơ của cuộc trò chuyện) | `GET /api/documents/patient/encounters?patientProfileId&page=1&pageSize=5` | **Có** (dev). .NET kiểm `ClinicalRecords`: hồ sơ chưa xác minh hoặc không thuộc tài khoản → 403, chatbot trả câu "chưa được xác minh". Chỉ tóm tắt: ngày, bác sĩ, khoa, trạng thái, có đơn thuốc hay không; không đưa chẩn đoán (`primaryDiagnosis`), đơn thuốc, kết quả CLS vào câu trả lời hay model. Lần khám đã công bố (`isPublished`) trả thêm option `Encounter`; bệnh nhân bấm "Xem kết quả" thì **web** gọi `GET /api/documents/patient/encounters/{id}` bằng phiên của họ và hiện nguyên văn, .NET kiểm quyền; nội dung không qua dịch vụ chatbot, model hay bộ nhớ đoạn chat (chốt 29/12/2026). Lời tự do của model nhắc tới chẩn đoán, kết luận, đơn thuốc, xét nghiệm bị thay bằng câu mẫu. Xem hồ sơ khác của cùng tài khoản (ví dụ cha xem của con): chọn hồ sơ đó trên web, mở cuộc trò chuyện mới (Q-C2) |
| NEXT_STEP | `get_next_step()` (hồ sơ của cuộc trò chuyện) | `GET /api/clinical/patient/today-journey?patientProfileId`; xem §5.3 | **Có** (dev) |
| HOSPITAL_INFO | `get_hospital_info()` (tìm bằng câu gốc của bệnh nhân) | Không gọi API: tra `config/hospital_info.yaml`, trả nguyên văn mục khớp kèm tên mục; không chắc thì hỏi lại bằng tên mục; không có thì nói chưa có thông tin | **Có**, nội dung đã duyệt 28/12/2026 |
| SUGGEST_SPECIALTY | không gọi API nghiệp vụ; tra bảng YAML (CB-06), rồi `list_specialties()` khi không khớp | `GET /api/patient/catalog/specialties` | **Thiếu**: E5 (Identity, ngoài vùng) |
| OUT_OF_SCOPE | không có công cụ | — | — |
| (tiếp tục đặt dở) | `get_booking_progress(booking_attempt_id)` | `GET /api/scheduling/patient/booking-attempts/{id}` | **Có** (scheduling §4.4 Approved) |

Công cụ không có: xác nhận thẻ, giữ chỗ trực tiếp, tạo thanh toán, hủy/đổi trực tiếp, mọi công cụ HTTP/SQL tùy ý.

### 5.2 Quy ước công cụ

- Tên công cụ, tham số và DTO Pydantic theo bảng trên; DTO là Data Schema (Giải pháp §11.3.1): `SlotOption`, `AppointmentOut`, `TicketOut` (tách `appointment_number` và `queue_number`), `ExamPaymentOut`, `Proposal`. Chatbot đổi `specialty_code`/`doctor_rank_code` ra Id bằng danh mục E5, cache có hạn (Giải pháp §11.6).
- Công cụ chỉ gửi `GET`. Danh sách vừa hiện được giữ trong state hội thoại để hiểu "chọn 2"; Id trong đó không vào prompt.
- Timeout mỗi lời gọi API 5 giây; lỗi 5xx hoặc timeout thì trả lời "chưa lấy được dữ liệu, thử lại hoặc thao tác thủ công", không đoán (BOT-06).
- Ánh xạ lỗi .NET → câu trả lời theo `code` (không theo `title`): `Full` → hết suất, gợi ý ngày/bác sĩ khác; `CutoffPassed`/`RescheduleCutoffPassed` → đã qua mốc; `DifferentFee` → đổi chỉ sang bác sĩ cùng mức phí; 404 → "không tìm thấy" (không phân biệt không có và không có quyền); 401 → `SessionExpired`.
- Nhóm intent cho đường gọi model (BOT-11): tra cứu (`search_doctors`, `list_my_appointments`, `get_appointment`, `get_exam_payment`, `get_booking_progress`), thay đổi (`change_appointment`, `choose_option`); chỉ gửi nhóm liên quan.

### 5.3 Câu gộp nhiều việc (chốt 29/12/2026)

Bộ định tuyến và câu mẫu làm cả ba. Câu tự do không khớp bảng thì model chỉ chọn công cụ (`get_next_step`, hoặc `search_doctors` với `date_text` là ngày hay khoảng ngày chép từ câu); mức phí và người nhà luôn do code đọc từ câu gốc, không phải tham số của model.

| Việc | Cách làm |
|---|---|
| Suất sớm nhất, khoảng ngày, giới hạn phí ("da liễu sớm nhất tuần này, dưới 200 nghìn") | `SEARCH_SLOTS` đọc `GET .../patient/doctors` cho từng ngày, tối đa 7 ngày; lọc phí, mỗi bác sĩ một ngày, tối đa 3 lựa chọn |
| Việc cần làm bây giờ ("giờ tôi phải làm gì", nút `NEXT_STEP`) | `NEXT_STEP` đọc `GET /api/clinical/patient/today-journey?patientProfileId`: đang được gọi, khoản cận lâm sàng chưa trả, bước đang chờ. Hôm nay chưa khám hoặc hồ sơ chưa xác minh (403) thì theo lượt đặt chờ thanh toán và lịch hẹn gần nhất. Không tự quyết định thứ tự khám |
| Đặt cho người nhà ("đặt khám cho bé Khang ngày mai") | Đối chiếu phần sau chữ "cho" với `GET /api/patient/profiles` của chính tài khoản. Đúng một hồ sơ thì thẻ `Book` mang `patientId` đó; không khớp hoặc nhiều người thì trả option `Profile` để hỏi, không đoán. .NET kiểm quyền Booking khi web giữ chỗ. Tên và Id người nhà không gửi cho model |

## 6. Nút gợi ý và đường tắt

### 6.1 Luồng

Bộ định tuyến Python chạy trước model (BOT-11, Giải pháp §11.3.5). Nút gợi ý hoặc câu khớp mẫu trong bảng cấu hình → intent + slot → công cụ → câu mẫu, không gọi model. Câu tự do → model, chỉ với nhóm công cụ liên quan. Kiểm `red_flags` của gợi ý chuyên khoa chạy trước mọi đường (BOT-12). Câu vừa mô tả triệu chứng vừa đòi đặt lịch ("tôi bị đau bụng, đặt lịch giúp tôi") là SEARCH_SLOTS, chỉ liệt kê bác sĩ của 1–2 khoa trong bảng gợi ý, kèm câu "chỉ tham khảo"; bệnh nhân nói tên khoa thì theo tên khoa.

### 6.2 Mã nút gợi ý (`suggestion`)

`SEARCH_SLOTS` ("Tìm lịch khám"), `VIEW_APPOINTMENTS` ("Xem lịch của tôi"), `RESCHEDULE` ("Đổi lịch"), `CANCEL` ("Hủy lịch"), `VIEW_TICKET` ("Xem vé"), `VIEW_EXAM_PAYMENT` ("Thanh toán khám"), `VIEW_VISIT_HISTORY` ("Xem kết quả khám"), `NEXT_STEP` ("Giờ tôi phải làm gì"), `SUGGEST_SPECIALTY` ("Tôi nên khám khoa nào"). Nhãn hiển thị do web bệnh nhân giữ; mã trùng tên intent.

## 7. Dữ liệu không được gửi tới model, không ghi log

Access token, `userId`, `patientId`, `conversationId`, CCCD, số điện thoại, dữ liệu thanh toán (BOT-10). Công cụ trả cho model bản rút gọn: tên bác sĩ, ngày, số suất tham khảo, phí, trạng thái, mã lịch hẹn; Id dùng để gọi tiếp được giữ trong state theo chỉ số lựa chọn (`option 1`, `option 2`). Log chỉ ghi intent, tên công cụ, mã HTTP, thời gian; không ghi nội dung tin nhắn hay triệu chứng.

## 8. Endpoint còn thiếu

| # | Endpoint | Module, người làm | Task | Ghi chú |
|---|---|---|---|---|
| E1 | API đề nghị chờ xác nhận | — | — | **Bỏ** (27/12/2026): thẻ gọi API có sẵn (§4) |
| E2 | `GET /api/scheduling/patient/appointments`, `GET .../appointments/{id}` | Scheduling, vùng chung | W2-07 HTTP (scheduling §5) | DTO cần `appointmentNumber`, `queueNumber?`, `status`, `allowedActions` (Giải pháp §11.3.1) |
| E3 | `GET /api/billing/patient/exam-payments?bookingAttemptId=` (hoặc theo `appointmentId`): trạng thái `Pending`, `Paid`, `Failed`, `Unknown`, `RefundPending`, `Refunded` | Billing, ngoài vùng | đề xuất cho TV phụ trách VNPAY | Cũng cần cho web bệnh nhân thủ công |
| E4 | API chat .NET (§3) + chuyển `available` | Q-C1; nếu Notifications là vùng chung | CB-11 (phần .NET) | Gọi FastAPI qua `ChatbotOptions` (`BaseUrl`, `InternalKey` từ biến môi trường) |
| E5 | `GET /api/patient/catalog/specialties`, `GET /api/patient/catalog/doctor-ranks` (Id, Code, Name, đang hoạt động), `PatientOnly` | IdentityPatients, ngoài vùng | đề xuất cho người phụ trách Identity | Hiện chỉ có bản `AdminOnly`; tìm bác sĩ trả Id, chatbot và web bệnh nhân cần tên |

## 9. Câu hỏi mở

| # | Câu hỏi | Đề xuất | Trạng thái |
|---|---|---|---|
| H-06 | Lưu đề nghị chờ xác nhận ở đâu? | Không lưu: thẻ dựng từ dữ liệu .NET, nút gọi API có sẵn (§4) | **Đã chốt 27/12/2026** |
| Q-C1 | API chat .NET đặt ở module nào? | Notifications (`/api/notifications/patient/chat`): module chung, không phải nghiệp vụ lịch; chỉ chuyển tiếp, không có bảng | **Đã chốt 18/11/2026** |
| Q-C2 | Gắn `conversationId` với người dùng ở đâu? | Trong SQLite của chatbot cùng checkpointer (§3.3), không thêm bảng .NET | **Đã chốt 18/11/2026** |
| Q-C3 | Thời hạn cuộc trò chuyện | 30 phút không hoạt động | Chờ trưởng nhóm; số chốt sau đo CB-09 |
| Q-C4 | Xác thực .NET → chatbot | Không public + `X-Chatbot-Key` (`CHATBOT_INTERNAL_KEY`) | **Đã chốt 18/11/2026** |
| Q-C5 | Model có được biết tên bệnh nhân không? | Không cần; câu trả lời xưng "bạn", tên hồ sơ do web bệnh nhân hiển thị | Đề xuất |

## 10. Lịch sử

| Version | Ngày | Thay đổi |
|---|---|---|
| v0.1 Draft | 10/11/2026 | Bản đầu (CB-00): API nội bộ chatbot, API chat .NET, ngữ cảnh, đề nghị chờ xác nhận (đề xuất H-06), bảng intent ↔ công cụ ↔ endpoint, endpoint còn thiếu E1–E5 |
| v0.2 Draft | 18/11/2026 | Q-C1, Q-C2, Q-C4 chốt; §3 có trên dev: body gửi lượt thêm `patientId`, mã `ProfileNotFound`, `SessionExpired`, cấu hình `Chatbot__BaseUrl`/`Chatbot__InternalKey`, 429 có `Retry-After`; ghi route web cần đổi |; chatbot thêm `emergency` vào lượt trả về; web bệnh nhân nối API chat
| v0.3 Draft | 18/11/2026 | Thêm intent `VIEW_VISIT_HISTORY` và công cụ `get_visit_history` đọc tóm tắt lịch sử khám qua API bệnh nhân có sẵn, bằng token người dùng; web bệnh nhân cần nhãn cho intent mới |
| v0.4 | 27/12/2026 | §4 viết lại: thẻ xác nhận `Proposal`, web gọi API đặt/đổi/hủy có sẵn; bỏ E1 và phương án lưu đề nghị; thêm `options[].proposal`; công cụ `change_appointment`, `choose_option` |
| v0.5 | 27/12/2026 | Thêm intent `HOSPITAL_INFO` và công cụ `get_hospital_info` tra quy định, hướng dẫn chung. Không đổi API .NET và web |
| v0.6 | 29/12/2026 | Option `Encounter` và nút `VIEW_VISIT_HISTORY` để xem lại kết quả đã công bố; web đọc nội dung thẳng từ .NET. Không đổi API .NET |
| v0.7 | 29/12/2026 | §5.3: suất sớm nhất và giới hạn phí, `NEXT_STEP`, đặt cho người nhà (`proposal.patientId`, option `Profile`, `Page`). Không đổi API .NET |
| v0.8 | 29/12/2026 | Công cụ `get_next_step` cho câu tự do; `search_doctors` nhận khoảng ngày. Không đổi API .NET và web |
