"""Tra cứu quy định, hướng dẫn chung của bệnh viện (config/hospital_info.yaml): tìm mục khớp rồi trả nguyên văn câu đã duyệt.

Tìm theo từ khóa có trọng số (từ hiếm quan trọng hơn), chạy trong bộ nhớ, không cần model hay dịch vụ khác. Không chắc thì hỏi lại bằng
tên mục, không đoán.
shortcut: chỉ hiểu câu có chung từ (hoặc từ đồng nghĩa đã khai) với tài liệu; khi có hàng trăm mục thì đổi sang tìm bằng embedding.
"""

from __future__ import annotations

import math
from collections import Counter
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.textnorm import Message, Phrase, accented, has_diacritics, plain

SURE = 0.6  # phần câu hỏi (theo trọng số từ) mà mục phải chứa để trả lời luôn
MAYBE = 0.3  # từ đây tới SURE: hỏi lại bằng tên vài mục gần nhất
CLEAR_LEAD = 0.05  # hai mục sát điểm nhau thì cũng hỏi lại
ANSWER_WEIGHT = 0.4  # từ chỉ có trong câu trả lời đáng tin ít hơn từ có trong cách hỏi


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class InfoEntry(_Strict):
    id: str = Field(pattern=r"^[a-z][a-z0-9_]*$")
    title: str = Field(min_length=1)
    source: str = Field(min_length=1)
    questions: list[str] = Field(min_length=2)
    shortcuts: list[str] = []
    answer: str = Field(min_length=1, max_length=600)


class HospitalInfo(_Strict):
    version: str
    status: Literal["draft", "approved"]
    reviewed_by: str | None = None
    fillers: list[str] = []
    synonyms: list[list[str]] = []
    entries: list[InfoEntry] = Field(min_length=1)

    @model_validator(mode="after")
    def _consistent(self) -> HospitalInfo:
        ids = [e.id for e in self.entries]
        if len(ids) != len(set(ids)):
            raise ValueError("hospital_info có id trùng.")
        if self.status == "approved" and not self.reviewed_by:
            raise ValueError("Tài liệu đã duyệt (approved) phải ghi reviewed_by.")
        return self


@dataclass(frozen=True)
class Found:
    entry: InfoEntry | None = None  # mục trả lời được ngay
    near: tuple[InfoEntry, ...] = ()  # chưa chắc: các mục gần nhất để hỏi lại


class InfoIndex:
    def __init__(self, info: HospitalInfo) -> None:
        self.info = info
        self.by_id = {e.id: e for e in info.entries}
        self._shortcuts = [(e.id, [Phrase.of(s) for s in e.shortcuts]) for e in info.entries]
        # Câu có dấu so với chữ có dấu ("tới" khác "tôi"); câu gõ không dấu mới so với chữ đã bỏ dấu (như textnorm).
        self._accented = _Table(info, accented)
        self._plain = _Table(info, plain)

    def shortcut(self, message: Message) -> str | None:
        """Mục trả lời ngay: câu có cụm từ đã khai, hoặc gõ đúng tên mục vừa được gợi ý."""
        typed = message.text.strip()
        return next((e.id for e, (_, phrases) in zip(self.info.entries, self._shortcuts)
                     if message.any(phrases) or typed in (accented(e.title), plain(e.title))), None)

    def search(self, text: str) -> Found:
        ranked = (self._accented if has_diacritics(text) else self._plain).rank(text)
        best = ranked[0][0]
        if best >= SURE and best - ranked[1][0] >= CLEAR_LEAD:
            return Found(entry=self.by_id[ranked[0][1]])
        return Found(near=tuple(self.by_id[entry_id] for score, entry_id in ranked[:3] if score >= MAYBE))


class _Table:
    def __init__(self, info: HospitalInfo, normalize) -> None:
        self._normalize = normalize
        self._fillers = {w for f in info.fillers for w in normalize(f).split()}
        # Đổi mọi từ đồng nghĩa về từ đầu nhóm.
        self._synonyms = [(f" {normalize(word)} ", f" {normalize(group[0])} ") for group in info.synonyms for word in group[1:]]
        self._rows = []
        for e in info.entries:
            asked = set().union(*(self._terms(t) for t in (e.title, *e.questions, *e.shortcuts)))
            self._rows.append((e.id, asked, self._terms(e.answer) - asked))
        seen = Counter(term for _, asked, answer in self._rows for term in asked | answer)
        self._weight = {term: math.log(1 + len(self._rows) / count) for term, count in seen.items()}
        self._unknown = math.log(1 + len(self._rows))

    def rank(self, text: str) -> list[tuple[float, str]]:
        terms = self._terms(text)
        # Mẫu số chỉ tính từ đơn: từ lạ làm giảm điểm, cặp từ khớp là điểm thưởng.
        total = sum(self._weight.get(t, self._unknown) for t in terms if " " not in t)
        if not total:
            return [(0.0, entry_id) for entry_id, _, _ in self._rows]
        return sorted(((sum(self._weight.get(t, 0) * (1 if t in asked else ANSWER_WEIGHT if t in answer else 0) for t in terms) / total, entry_id)
                       for entry_id, asked, answer in self._rows), reverse=True)

    def _terms(self, text: str) -> set[str]:
        """Từ đơn và cặp từ liền nhau ("xét nghiệm", "tiền mặt"), đã bỏ từ đệm."""
        line = f" {self._normalize(text)} "
        for word, main in self._synonyms:
            line = line.replace(word, main)
        words = [w for w in line.split() if w not in self._fillers]
        return set(words) | {f"{a} {b}" for a, b in zip(words, words[1:])}
