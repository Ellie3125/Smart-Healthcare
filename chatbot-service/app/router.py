"""Bộ định tuyến đường tắt chạy trước model (Giải pháp kỹ thuật §11.3.4, §11.3.5; contract §6). Không gọi model.

Thứ tự kiểm cố định:
  1. Dấu hiệu nguy hiểm — luôn trước tiên, kể cả khi câu cũng khớp chuyên khoa hay intent (§11.3.4 bước 2).
  2. Hỏi bác sĩ đã chẩn đoán gì — mở các lần khám để xem kết quả đã công bố.
     Hỏi tư vấn chuyên môn (chẩn đoán, thuốc, kê đơn, xét nghiệm) — từ chối (Phạm vi §2.2).
  3. Hỏi quy định bằng cụm từ đã khai ("hủy lịch có được hoàn tiền không") — trả lời ngay, trước khi hiểu nhầm thành lệnh hủy.
     Chào hỏi / hỏi chatbot làm được gì.
  4. Trả lời cho lượt trước: "chọn 2" với danh sách vừa hiện; "đồng ý"/"thôi" khi có thẻ chờ (không thực thi gì, BOT-05).
     Cụm từ của intent (bảng intents). Tìm lịch thì trích luôn ngày và tên khoa trong câu; đổi/hủy thì trích mã lịch và ngày.
  5. Nhắc tên khoa ("khám da liễu", hoặc bấm chọn khoa vừa được gợi ý) — tìm lịch khoa đó.
  6. Mô tả triệu chứng — gợi ý chuyên khoa. Câu vừa mô tả vừa đòi đặt lịch là tìm lịch, chỉ ở các khoa bảng gợi ý (specialty_codes).
  7. Đang chờ trả lời của lượt trước: ngày cho tìm lịch, ngày hoặc mã lịch cho đổi/hủy, mô tả cho gợi ý chuyên khoa.
  8. Còn lại là câu tự do, cần model.
Nút gợi ý (suggestion) đi thẳng tới intent, không qua các bước trên.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Literal

from app.config_tables import Tables
from app.schemas import ChatState, Intent, Suggestion
from app.slots import match_specialty_name, parse_change, parse_filters, parse_pick, parse_when
from app.textnorm import Message, Phrase, plain

Route = Literal["SHORTCUT", "MODEL"]
# Slot tìm lịch: một ngày hoặc một khoảng ngày; tên khoa bệnh nhân nói hoặc các khoa bảng gợi ý; điều kiện phí; hồ sơ người nhà.
DATE_KEYS = ("service_date", "date_from", "date_to")
SEARCH_KEYS = (*DATE_KEYS, "specialty_code", "specialty_codes", "max_fee", "cheapest", "patient_id")
ACTION_INTENT: dict[str, Intent] = {"Book": "BOOK", "Reschedule": "RESCHEDULE", "Cancel": "CANCEL"}


@dataclass(frozen=True)
class Routed:
    route: Route
    intent: Intent | None = None
    # Mã chuyên khoa khớp, điểm cao trước (chỉ với SUGGEST_SPECIALTY từ mô tả triệu chứng).
    specialty_codes: list[str] = field(default_factory=list)
    # SUGGEST_SPECIALTY: True khi có mô tả để tra bảng; False khi chỉ bấm nút/hỏi "khám khoa nào" mà chưa mô tả.
    has_symptoms: bool = False
    # SEARCH_SLOTS: slot đã có sau lượt này (gộp với slot của lượt trước), xem SEARCH_KEYS.
    # HOSPITAL_INFO: topic (mã mục trong hospital_info.yaml).
    # CANCEL, RESCHEDULE: xem parse_change. Mọi intent có thẻ: pick (số thứ tự vừa chọn) hoặc reply ("confirm" | "decline").
    slots: dict = field(default_factory=dict)


def route(tables: Tables, state: ChatState, text: str | None, suggestion: Suggestion | None, today: date) -> Routed:
    if suggestion is not None:
        if suggestion == "SEARCH_SLOTS":
            return Routed("SHORTCUT", "SEARCH_SLOTS", slots=_carried_specialty(state))
        return Routed("SHORTCUT", suggestion)
    assert text is not None
    message = Message.of(text)

    if message.any(tables.red_flags):
        return Routed("SHORTCUT", "EMERGENCY")
    if message.any(tables.past_diagnosis):
        return Routed("SHORTCUT", "VIEW_VISIT_HISTORY")
    if message.any(tables.medical_advice):
        return Routed("SHORTCUT", "OUT_OF_SCOPE")
    if topic := tables.info.shortcut(message):
        return Routed("SHORTCUT", "HOSPITAL_INFO", slots={"topic": topic})
    if message.any(tables.help):
        return Routed("SHORTCUT", "HELP")

    choices = state.get("choices") or []
    if choices and (pick := parse_pick(text)) is not None:
        return Routed("SHORTCUT", ACTION_INTENT[choices[0]["action"]], slots={"pick": pick})
    if state.get("stage") == "AWAITING_CONFIRMATION":
        declined = message.any(tables.decline) or plain(text) in ("khong", "khong can")
        if message.any(tables.confirm) and not declined:
            return Routed("SHORTCUT", state.get("intent"), slots={"reply": "confirm"})
        # "thôi đổi lịch khác giúp mình" là yêu cầu mới, không phải bỏ qua.
        if declined and not any(message.any(phrases) for _, phrases in tables.intents):
            return Routed("SHORTCUT", state.get("intent"), slots={"reply": "decline"})

    collecting = state.get("stage") == "COLLECTING"
    # Đang hỏi dở để tìm lịch: giữ slot đã có (ví dụ đã có khoa, giờ bổ sung ngày).
    asked_date = collecting and state.get("intent") == "SEARCH_SLOTS"
    previous = (state.get("slots") or {}) if asked_date else _carried_specialty(state)
    has_date = bool(parse_when(text, today))

    codes = match_specialties(tables, message)
    for intent, phrases in tables.intents:
        if message.any(phrases):
            if intent == "SUGGEST_SPECIALTY":
                return Routed("SHORTCUT", "SUGGEST_SPECIALTY", codes, has_symptoms=bool(codes))
            if intent == "SEARCH_SLOTS":
                return Routed("SHORTCUT", "SEARCH_SLOTS", slots=_search_slots(tables, text, today, previous))
            if intent in ("CANCEL", "RESCHEDULE"):
                return Routed("SHORTCUT", intent, slots=parse_change(text, today))
            return Routed("SHORTCUT", intent)

    # Đang chọn lịch hoặc ngày mới để đổi/hủy: câu có mã lịch hoặc ngày là câu trả lời.
    if collecting and state.get("intent") in ("CANCEL", "RESCHEDULE") and (found := parse_change(text, today)):
        known = {k: v for k, v in (state.get("slots") or {}).items() if k in ("appointment_number", "service_date")}
        if "appointment_number" in known and "date" in found:  # đã có lịch cần đổi: ngày này là ngày mới
            found["service_date"] = found.pop("date")
        return Routed("SHORTCUT", state["intent"], slots=known | found)

    if match_specialty_name(tables, text):
        return Routed("SHORTCUT", "SEARCH_SLOTS", slots=_search_slots(tables, text, today, previous))
    if codes and not (asked_date and has_date):  # vừa hỏi ngày: "ngày mai, mình đau bụng" là trả lời ngày
        return Routed("SHORTCUT", "SUGGEST_SPECIALTY", codes, has_symptoms=True)

    just_suggested = state.get("intent") == "SUGGEST_SPECIALTY" and state.get("stage") == "DONE"
    if ((asked_date or just_suggested) and has_date) or (asked_date and parse_filters(text)):
        return Routed("SHORTCUT", "SEARCH_SLOTS", slots=_search_slots(tables, text, today, previous))
    if any(_hit(message, p, strict=True) for p in tables.symptom_words):  # triệu chứng ngoài bảng: hiện danh sách khoa
        return Routed("SHORTCUT", "SUGGEST_SPECIALTY", [], has_symptoms=True)
    # Lượt trước chatbot hỏi mô tả triệu chứng: câu này là câu trả lời, kể cả khi không khớp bảng (hiện danh sách để tự chọn).
    if collecting and state.get("intent") == "SUGGEST_SPECIALTY":
        return Routed("SHORTCUT", "SUGGEST_SPECIALTY", [], has_symptoms=True)
    return Routed("MODEL")


def _hit(message: Message, phrase: Phrase, strict: bool) -> bool:
    """strict: câu gõ không dấu thì bỏ cụm một chữ, vì "da", "ho", "dau" còn là "đã", "hộ", "đầu" ("dat lich ho toi")."""
    return message.matches(phrase) and (not strict or message.accent_mode or " " in phrase.plain)


def match_specialties(tables: Tables, message: Message, strict: bool = False) -> list[str]:
    """Chuyên khoa có điểm > 0, điểm cao trước; hòa điểm giữ thứ tự trong bảng. Từ khóa triệu chứng 2 điểm, vị trí 1 điểm."""
    scored: list[tuple[int, int, str]] = []
    for order, (code, keywords, body_parts) in enumerate(tables.hints):
        score = 2 * sum(_hit(message, p, strict) for p in keywords) + sum(_hit(message, p, strict) for p in body_parts)
        if score > 0:
            scored.append((-score, order, code))
    return [code for _, _, code in sorted(scored)][: tables.specialties.max_suggestions]


def _search_slots(tables: Tables, text: str, today: date, previous: dict) -> dict:
    slots = {k: v for k, v in previous.items() if k in SEARCH_KEYS}
    if when := parse_when(text, today):  # ngày mới thay ngày hoặc khoảng ngày cũ
        slots = {k: v for k, v in slots.items() if k not in DATE_KEYS} | when
    slots |= parse_filters(text)
    if (code := match_specialty_name(tables, text)) is not None:
        slots["specialty_code"] = code
        slots.pop("specialty_codes", None)  # tên khoa bệnh nhân nói thắng gợi ý theo triệu chứng
    elif "specialty_code" not in slots and (codes := match_specialties(tables, Message.of(text), strict=True)):
        slots["specialty_codes"] = codes
    return slots


def _carried_specialty(state: ChatState) -> dict:
    """Tìm lịch ngay sau khi được gợi ý khoa: dùng luôn các khoa đó."""
    codes = (state.get("slots") or {}).get("specialty_codes") or []
    if state.get("intent") == "SUGGEST_SPECIALTY" and codes:
        return {"specialty_codes": codes}
    return {}
