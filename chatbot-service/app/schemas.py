"""State Schema, Context Schema (Giải pháp kỹ thuật §11.3.2, §11.3.3) và DTO của API nội bộ (contract docs/api/chatbot.md §2)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Literal, NotRequired, TypedDict
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

# Intent có công cụ gọi API nghiệp vụ (bước 4 nối công cụ).
ToolIntent = Literal[
    "SEARCH_SLOTS",
    "BOOK",
    "VIEW_APPOINTMENTS",
    "RESCHEDULE",
    "CANCEL",
    "VIEW_TICKET",
    "VIEW_EXAM_PAYMENT",
    "VIEW_VISIT_HISTORY",
    "NEXT_STEP",
]

# Intent của GP §11.3.2, thêm EMERGENCY (dấu hiệu nguy hiểm, §11.3.4 bước 2) và HELP (chào hỏi, hỏi chatbot làm được gì).
Intent = Literal[
    "SEARCH_SLOTS",
    "BOOK",
    "VIEW_APPOINTMENTS",
    "RESCHEDULE",
    "CANCEL",
    "VIEW_TICKET",
    "VIEW_EXAM_PAYMENT",
    "VIEW_VISIT_HISTORY",
    "NEXT_STEP",
    "HOSPITAL_INFO",
    "SUGGEST_SPECIALTY",
    "OUT_OF_SCOPE",
    "EMERGENCY",
    "HELP",
]

Stage = Literal["COLLECTING", "AWAITING_CONFIRMATION", "DONE", "ABORTED"]

# Mã nút gợi ý (contract §6.2); nhãn hiển thị do web bệnh nhân giữ.
Suggestion = Literal[
    "SEARCH_SLOTS",
    "VIEW_APPOINTMENTS",
    "RESCHEDULE",
    "CANCEL",
    "VIEW_TICKET",
    "VIEW_EXAM_PAYMENT",
    "VIEW_VISIT_HISTORY",
    "NEXT_STEP",
    "SUGGEST_SPECIALTY",
]

TEXT_MAX_LENGTH = 1000


class ChatState(TypedDict):
    """Trạng thái hội thoại qua từng lượt. Chỉ mô tả hội thoại; trạng thái nghiệp vụ luôn đọc lại từ API .NET.

    Không lưu mô tả triệu chứng (chỉ lưu mã chuyên khoa đã gợi ý), access token hay định danh của người dùng.
    Bước 7 chuyển thành lớp kế thừa AgentState của LangChain, giữ nguyên các trường.
    """

    intent: NotRequired[Intent]
    stage: NotRequired[Stage]
    slots: NotRequired[dict]
    missing_slots: NotRequired[list[str]]
    # Danh sách vừa hiện, để hiểu "chọn 2" ở lượt kế tiếp. Có Id bác sĩ/lịch hẹn nên không đưa vào prompt (contract §5.2).
    choices: NotRequired[list[dict]]


@dataclass
class TurnScratch:
    """Kết quả phụ của một lượt do công cụ ghi lại, không đi qua model: lựa chọn bấm được (có Id), intent đã phục vụ,
    token hết hạn. Model chỉ nhận bản rút gọn không có Id (contract §7)."""

    today: date | None = None
    text: str = ""  # câu gốc của bệnh nhân, để tra cứu quy định; không ghi log
    options: list[TurnOption] = field(default_factory=list)
    intents: list[str] = field(default_factory=list)
    replies: list[str] = field(default_factory=list)  # câu trả lời theo mẫu của công cụ (return_direct)
    previous: ChatState = field(default_factory=dict)  # State trước lượt này (danh sách vừa hiện)
    state: dict | None = None  # State do công cụ cuối cùng trả (ví dụ đang hỏi ngày)
    proposal: Proposal | None = None
    session_expired: bool = False


@dataclass(frozen=True)
class ChatContext:
    """Ngữ cảnh cố định của một lượt, do .NET truyền sang từ phiên đã xác thực (contract §3.2).

    Công cụ đọc danh tính ở đây, không nhận UserId/PatientId do model điền. Không đưa vào prompt, checkpoint hay log
    (runtime context của LangChain không được lưu vào checkpoint).
    """

    user_id: str
    patient_id: str
    conversation_id: str
    access_token: str
    message_id: str
    locale: str = "vi"
    turn: TurnScratch = field(default_factory=TurnScratch)

    def __repr__(self) -> str:  # tránh lộ token/định danh nếu lỡ in ra log
        return "ChatContext(<redacted>)"


class _Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class TurnRequest(_Camel):
    conversation_id: UUID
    user_id: UUID
    patient_id: UUID
    message_id: UUID
    text: str | None = Field(default=None, max_length=TEXT_MAX_LENGTH)
    suggestion: Suggestion | None = None
    locale: Literal["vi"] = "vi"

    @model_validator(mode="after")
    def _one_input(self) -> TurnRequest:
        if self.text is not None:
            self.text = self.text.strip() or None
        if (self.text is None) == (self.suggestion is None):
            raise ValueError("Cần đúng một trong text hoặc suggestion.")
        return self


class Proposal(_Camel):
    """Thẻ xác nhận (contract §4): dựng từ dữ liệu .NET, không trường nào do model điền. Chatbot không thực thi; web gọi API .NET khi
    bệnh nhân bấm nút (BOT-05). doctor_id, service_date là nơi sẽ khám; với Cancel là của lịch bị hủy."""

    action: Literal["Book", "Reschedule", "Cancel"]
    summary: str
    doctor_id: UUID
    doctor_name: str | None = None
    doctor_rank_name: str | None = None
    specialty_name: str | None = None
    service_date: date
    fee: int
    currency: str
    appointment_id: UUID | None = None
    appointment_number: str | None = None
    # Chỉ khi đặt cho hồ sơ khác hồ sơ của cuộc trò chuyện (người nhà): Id lấy từ danh sách hồ sơ .NET trả, không do model điền.
    patient_id: UUID | None = None


class TurnOption(_Camel):
    """Lựa chọn bấm được trên khung chat (bác sĩ, lịch hẹn, chuyên khoa, lần khám). Số suất chỉ để tham khảo.
    Lần khám chỉ có Id: web đọc nội dung kết quả thẳng từ .NET, không qua chatbot."""

    kind: Literal["Doctor", "Appointment", "Specialty", "Encounter", "Profile", "Page"]
    label: str
    specialty_code: str | None = None
    doctor_id: UUID | None = None
    service_date: date | None = None
    appointment_id: UUID | None = None
    encounter_id: UUID | None = None
    page: Literal["TODAY_JOURNEY", "CLS_PAYMENTS"] | None = None  # kind=Page: trang có sẵn của web, web giữ đường dẫn
    proposal: Proposal | None = None


class TurnResponse(_Camel):
    reply: str
    intent: Intent | None = None
    suggestions: list[Suggestion] = []
    proposal: Proposal | None = None
    options: list[TurnOption] = []
    # Dấu hiệu cấp cứu (BOT-12): web hiện nút gọi 115, không hiện nút đặt lịch. .NET bỏ intent nhưng giữ trường này.
    emergency: bool = False
    # Dữ kiện có nhãn trường cho model (agent) đọc khi công cụ trả về; không có Id, không gửi ra API.
    facts: list[str] = Field(default_factory=list, exclude=True)
    # Câu trả lời bản cho model, khi reply có tên người nhà (contract §7); không gửi ra API.
    model_reply: str | None = Field(default=None, exclude=True)


class DeleteConversationRequest(_Camel):
    user_id: UUID


class HealthResponse(_Camel):
    available: bool
    model: str | None = None
