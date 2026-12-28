"""Nhận người nhà trong câu đặt lịch ("cho bé Khang", "cho mẹ tôi"), đối chiếu với hồ sơ của chính tài khoản. Không cần model.

Chỉ đọc phần ngay sau chữ "cho". Không chắc là ai thì trả danh sách để hỏi lại; không bao giờ đoán, vì đặt nhầm người là mất suất và tiền.
"""

from __future__ import annotations

import re

from app.textnorm import accented, has_diacritics, plain
from app.tools.models import ProfileOut

# Từ chỉ người thân → quan hệ khai trong hồ sơ. "em" vừa là "tôi" vừa là em ruột nên chỉ dùng để đọc tiếp tên phía sau.
_KIN: dict[str, str | None] = {
    "con": "Child", "bé": "Child", "cháu": "Child", "bố": "Parent", "ba": "Parent", "cha": "Parent", "mẹ": "Parent", "má": "Parent",
    "vợ": "Spouse", "chồng": "Spouse", "ông": "Other", "bà": "Other", "anh": "Other", "chị": "Other", "cô": "Other", "chú": "Other",
    "bác": "Other", "dì": "Other", "cậu": "Other", "em": None, "gái": None, "trai": None, "nhỏ": None,
}
_KIN_PLAIN = {plain(word): relationship for word, relationship in _KIN.items()}
# "đặt lịch cho tôi" là đặt cho mình; "cho tôi ngày mai" chỉ là cách nói khi trả lời.
_FOR_MYSELF = re.compile(r"\b(?:dat|kham|lich)\b.*\bcho (?:toi|minh)\b")


def mentions_someone(text: str) -> bool:
    """Câu có "cho ..." cần đối chiếu hồ sơ; tránh gọi .NET ở mọi câu tìm lịch."""
    return " cho " in f" {plain(text)} "


def for_myself(text: str) -> bool:
    return bool(_FOR_MYSELF.search(plain(text)))


def find_people(text: str, profiles: list[ProfileOut], current_id: str) -> list[ProfileOut] | None:
    """None: câu không nói tới người khác. Một hồ sơ: đúng người đó. Nhiều hồ sơ: chưa rõ, phải hỏi lại."""
    normalize, kin = (accented, _KIN) if has_diacritics(text) else (plain, _KIN_PLAIN)
    raw = [w for w in re.split(r"[^\w]+", text) if w]
    words = [normalize(w) for w in raw]
    for start, word in enumerate(words):
        if word != "cho":
            continue
        i, relationships = start + 1, set()
        while i < len(words) and words[i] in kin:
            relationships.add(kin[words[i]])
            i += 1
        if i == start + 1 and raw[i:i + 1] == ["mai"]:  # "đặt lịch cho mai": ngày mai, không phải người tên Mai
            continue
        relationships.discard(None)
        if named := _by_name(words[i:], profiles, normalize):
            return named
        if not relationships:
            continue
        related = [p for p in profiles if p.relationship in relationships]
        # "cho bé Bin": có tên riêng nhưng không khớp hồ sơ nào, nên không lấy người con duy nhất thay vào.
        if not related or (i < len(raw) and raw[i][0].isupper()):
            return profiles
        return [p for p in related if p.patient_id == current_id] or related
    return None


def _by_name(words: list[str], profiles: list[ProfileOut], normalize) -> list[ProfileOut]:
    """Hồ sơ có tên (cả họ tên, hoặc các chữ cuối) đứng ngay đầu words; khớp dài nhất thắng."""
    best, found = 0, []
    for profile in profiles:
        name = normalize(profile.full_name).split()
        size = next((n for n in range(len(name), 0, -1) if words[:n] == name[-n:]), 0)
        if size > best:
            best, found = size, [profile]
        elif size and size == best:
            found.append(profile)
    return found
