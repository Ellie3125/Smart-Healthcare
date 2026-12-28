"""Trích slot từ câu của bệnh nhân không cần model: ngày khám và chuyên khoa theo tên (Giải pháp §11.3.2, §11.3.5).

Ngày tính theo giờ Việt Nam (UTC+7, không có giờ mùa hè). Nhận: hôm nay, (ngày/sáng/chiều) mai, ngày kia/mốt, thứ hai..chủ nhật
(kèm "tuần sau/tới"), dd/mm, dd/mm/yyyy, dd-mm, "ngày 20", "ngày 20 tháng 11". Không nhận được thì trả None (hỏi lại hoặc để model).
"""

from __future__ import annotations

import re
import unicodedata
from datetime import UTC, date, datetime, timedelta, timezone

from app.config_tables import Tables
from app.textnorm import Message, Phrase, plain

VIETNAM = timezone(timedelta(hours=7))

# Viết có dấu: câu có dấu so với dạng có dấu, nên "số thứ tự" không bị hiểu là "thứ tư" (xem textnorm).
_WEEKDAYS = [  # Monday = 0
    (0, ["thứ hai", "thứ 2"]),
    (1, ["thứ ba", "thứ 3"]),
    (2, ["thứ tư", "thứ 4"]),
    (3, ["thứ năm", "thứ 5"]),
    (4, ["thứ sáu", "thứ 6"]),
    (5, ["thứ bảy", "thứ 7"]),
    (6, ["chủ nhật", "cn"]),
]
_WEEKDAY_PHRASES = [(day, [Phrase.of(p) for p in phrases]) for day, phrases in _WEEKDAYS]
_RELATIVE = [(0, ["hôm nay"]), (1, ["ngày mai", "sáng mai", "chiều mai"]), (2, ["ngày kia", "ngày mốt"])]
_RELATIVE_PHRASES = [(offset, [Phrase.of(p) for p in phrases]) for offset, phrases in _RELATIVE]
_NEXT_WEEK = [Phrase.of(p) for p in ("tuần sau", "tuần tới")]
_WEEKEND = [Phrase.of("cuối tuần")]
_THIS_WEEK = [Phrase.of(p) for p in ("tuần này", "trong tuần")]
_SOON = [Phrase.of(p) for p in ("sớm nhất", "sớm nhất có thể", "càng sớm càng tốt", "mấy ngày tới", "vài ngày tới")]
_CHEAPEST = [Phrase.of(p) for p in ("rẻ nhất", "phí thấp nhất", "giá thấp nhất")]
RANGE_DAYS = 7  # .NET chỉ tìm bác sĩ theo từng ngày: mỗi ngày trong khoảng là một lời gọi
_MAX_FEE = re.compile(
    r"\b(?:dưới|duoi|không quá|khong qua|tối đa|toi da)\s+(\d+(?:[.,]\d+)*)\s*(k|nghìn|nghin|ngàn|ngan|triệu|trieu|tr|đồng|dong|đ|d|vnd)?(?!\w)"
)
_NUMERIC = re.compile(r"(?<!\d)(\d{1,2})\s*[/-]\s*(\d{1,2})(?:\s*[/-]\s*(\d{4}))?(?!\d)")
_APPOINTMENT_NUMBER = re.compile(r"\bLH\d{6}-[0-9A-Z]{8}\b", re.IGNORECASE)
# "chọn 2", "số 2", "đặt bác sĩ số 2", "2". "Thứ hai" là ngày trong tuần, không phải mục 2.
_PICK = re.compile(r"(?:(?:cho )?(?:minh|toi) )?(?:(?:chon|dat|lay|huy|doi) )?(?:(?:bac si|lich|muc|so) )*(\d{1,2})")
_TARGET = re.compile(r"\b(?:sang|qua)\b", re.IGNORECASE)
_DAY_MONTH_WORDS = re.compile(r"\bngay (\d{1,2})(?: thang (\d{1,2}))?(?: nam (\d{4}))?\b")


def today_vietnam(now: datetime | None = None) -> date:
    return (now or datetime.now(UTC)).astimezone(VIETNAM).date()


def parse_date(text: str, today: date) -> date | None:
    # Dấu "/" và "-" bị bỏ khi chuẩn hóa, nên đọc dạng số trên chuỗi gốc.
    numeric = _NUMERIC.search(text)
    if numeric:
        day, month, year = int(numeric.group(1)), int(numeric.group(2)), numeric.group(3)
        return _build(day, month, int(year) if year else None, today)

    t = f" {plain(text)} "
    words = _DAY_MONTH_WORDS.search(t)
    if words:
        day = int(words.group(1))
        month = int(words.group(2)) if words.group(2) else None
        year = int(words.group(3)) if words.group(3) else None
        if month is None:
            candidate = _safe(today.year, today.month, day)
            if candidate is not None and candidate < today:
                nxt = today.replace(day=1) + timedelta(days=32)
                candidate = _safe(nxt.year, nxt.month, day)
            return candidate
        return _build(day, month, year, today)

    message = Message.of(text)
    for offset, phrases in _RELATIVE_PHRASES:
        if message.any(phrases):
            return today + timedelta(days=offset)
    if t.strip() == "mai":
        return today + timedelta(days=1)

    for weekday, phrases in _WEEKDAY_PHRASES:
        if message.any(phrases):
            target = today - timedelta(days=today.weekday()) + timedelta(days=weekday)
            if message.any(_NEXT_WEEK):
                target += timedelta(days=7)
            elif target < today:
                target += timedelta(days=7)
            return target
    return None


def parse_when(text: str, today: date) -> dict:
    """Ngày khám (service_date) hoặc khoảng tối đa 7 ngày (date_from, date_to) khi câu nói "tuần này", "cuối tuần", "sớm nhất"...
    Có ngày cụ thể thì theo ngày đó. Không nói gì về ngày → {}."""
    if day := parse_date(text, today):
        return {"service_date": day.isoformat()}
    message = Message.of(text)
    monday = today - timedelta(days=today.weekday())
    next_week = message.any(_NEXT_WEEK)
    if next_week:
        monday += timedelta(days=7)
    if message.any(_WEEKEND):
        first, last = monday + timedelta(days=5), monday + timedelta(days=6)
    elif next_week or message.any(_THIS_WEEK):
        first, last = monday, monday + timedelta(days=6)
    elif message.any(_SOON) or message.any(_CHEAPEST):
        first, last = today, today + timedelta(days=RANGE_DAYS - 1)
    else:
        return {}
    return {"date_from": max(first, today).isoformat(), "date_to": last.isoformat()}


def parse_filters(text: str) -> dict:
    """Điều kiện về phí khám trong câu: max_fee (đồng), cheapest (xếp theo phí). Số không rõ là tiền ("dưới 10 tuổi") thì bỏ qua."""
    filters: dict = {}
    if found := _MAX_FEE.search(unicodedata.normalize("NFC", text).lower()):
        number, unit = found.groups()
        if unit in ("triệu", "trieu", "tr"):
            fee = int(float(number.replace(",", ".")) * 1_000_000) if number.count(".") + number.count(",") <= 1 else 0
        else:
            fee = int(re.sub(r"[.,]", "", number)) * (1000 if unit in ("k", "nghìn", "nghin", "ngàn", "ngan") else 1)
        if fee >= 1000:
            filters["max_fee"] = fee
    if Message.of(text).any(_CHEAPEST):
        filters["cheapest"] = True
    return filters


def _build(day: int, month: int, year: int | None, today: date) -> date | None:
    if year is not None:
        return _safe(year, month, day)
    candidate = _safe(today.year, month, day)
    # Không ghi năm mà ngày đã qua trong năm nay: hiểu là năm sau (ví dụ tháng 12 hỏi "05/01").
    if candidate is not None and candidate < today:
        candidate = _safe(today.year + 1, month, day)
    return candidate


def _safe(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def parse_pick(text: str) -> int | None:
    """Số thứ tự trong danh sách vừa hiện, chỉ khi cả câu là lời chọn (câu có thêm ý khác thì không đoán)."""
    found = _PICK.fullmatch(plain(text))
    # Ngày dạng "20/11", "2-11" bị bỏ dấu thành nhiều số nên không khớp ở trên.
    return int(found.group(1)) if found else None


def parse_change(text: str, today: date) -> dict:
    """Lịch cần đổi/hủy và ngày mới trong câu: appointment_number, from_date (ngày của lịch), service_date (ngày mới, sau "sang"/"qua"),
    hoặc date khi câu chỉ có một ngày và không rõ là ngày của lịch hay ngày mới."""
    slots: dict = {}
    if number := _APPOINTMENT_NUMBER.search(text):
        slots["appointment_number"] = number.group(0).upper()
        text = text.replace(number.group(0), " ")
    *before, last = _TARGET.split(text)  # chữ "sang"/"qua" cuối cùng: "tối qua sốt, đổi lịch sang mai"
    if before:
        found = {"from_date": parse_date(" ".join(before), today), "service_date": parse_date(last, today)}
    else:
        found = {"date": parse_date(last, today)}
    return slots | {key: value.isoformat() for key, value in found.items() if value}


def match_specialty_name(tables: Tables, text: str) -> str | None:
    """Mã chuyên khoa khi câu nhắc tên khoa (tên đầy đủ hoặc tên gọi khác); nhiều khoa thì lấy khoa khai trước."""
    message = Message.of(text)
    for code, phrases in tables.specialty_names:
        if message.any(phrases):
            return code
    return None


def format_date(value: date) -> str:
    return value.strftime("%d/%m/%Y")


def date_examples(today: date, skip: date | None = None) -> str:
    """Ba ngày gần nhất làm ví dụ, ví dụ "ngày mai (28/12), ngày kia (29/12), thứ tư (30/12)"; skip: ngày của lịch đang đổi."""
    names = {1: "ngày mai", 2: "ngày kia"}
    days = [(n, today + timedelta(days=n)) for n in range(1, 5)]
    return ", ".join(f"{names.get(n) or _WEEKDAYS[d.weekday()][1][0]} ({d:%d/%m})" for n, d in [x for x in days if x[1] != skip][:3])
