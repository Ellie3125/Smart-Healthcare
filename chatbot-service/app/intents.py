"""Intent có công cụ, chạy trên đường tắt: gọi công cụ chỉ đọc rồi ghép câu trả lời từ câu mẫu (không gọi model).

Lỗi .NET (5xx, timeout, từ chối) → câu "chưa lấy được dữ liệu", State giữ nguyên để hỏi lại (BOT-06). Token hết hạn → SessionExpired
lan ra ngoài để lượt trả 401 và web bệnh nhân đăng nhập lại.
Đặt, đổi, hủy: chatbot xác định đúng một việc rồi trả thẻ xác nhận (Proposal, contract §4). Web bệnh nhân gọi API .NET khi người dùng
bấm nút; chatbot không bao giờ gọi API ghi và không coi câu "đồng ý" là lệnh (BOT-05).
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from app.backend import BackendError, BackendNotFound, SessionExpired
from app.config_tables import Tables
from app.hospital_info import Found
from app.router import ACTION_INTENT, Routed
from app.schemas import ChatContext, ChatState, Proposal, TurnOption, TurnResponse
from app.slots import VIETNAM, date_examples, format_date
from app.tools.models import AppointmentOut, SlotOption
from app.tools.read_tools import ReadTools

MAX_OPTIONS = 5
TOOL_INTENTS = frozenset({"SEARCH_SLOTS", "BOOK", "VIEW_APPOINTMENTS", "RESCHEDULE", "CANCEL", "VIEW_TICKET", "VIEW_EXAM_PAYMENT", "VIEW_VISIT_HISTORY", "HOSPITAL_INFO"})


class ToolIntentHandler:
    def __init__(self, tables: Tables, tools: ReadTools) -> None:
        self._t = tables
        self._tools = tools

    async def handle(self, routed: Routed, ctx: ChatContext, state: ChatState, today: date) -> tuple[TurnResponse, ChatState]:
        slots = routed.slots
        try:
            if "reply" in slots:
                return self._answer_card(slots["reply"], state)
            if "pick" in slots:
                return await self._pick(slots["pick"], ctx, state, today)
            match routed.intent:
                case "SEARCH_SLOTS":
                    return await self._search(slots, ctx, state, today)
                case "VIEW_APPOINTMENTS":
                    return await self._appointments(ctx, today)
                case "VIEW_TICKET":
                    return await self._ticket(ctx, today)
                case "VIEW_EXAM_PAYMENT":
                    return await self._payments(ctx, today)
                case "HOSPITAL_INFO":
                    return self._hospital_info(slots.get("topic"), ctx.turn.text), state  # giữ State để đặt lịch dở vẫn tiếp tục được
                case "VIEW_VISIT_HISTORY":
                    return await self._visits(ctx)
                case "CANCEL":
                    return await self._cancel(slots, ctx, today)
                case "RESCHEDULE":
                    return await self._reschedule(slots, ctx, today)
                case _:  # BOOK chỉ tới từ việc chọn trong danh sách (pick)
                    raise ValueError(f"Intent {routed.intent} không có công cụ.")
        except SessionExpired:
            raise
        except BackendError:
            return TurnResponse(reply=self._t.template("backend_unavailable"), intent=routed.intent), state

    async def _search(self, slots: dict, ctx: ChatContext, previous: ChatState, today: date) -> tuple[TurnResponse, ChatState]:
        # Khoa bệnh nhân nói tên, hoặc các khoa bảng gợi ý theo triệu chứng (kèm câu "chỉ tham khảo", BOT-12).
        hinted = "specialty_code" not in slots and bool(slots.get("specialty_codes"))
        codes = slots["specialty_codes"] if hinted else [slots.get("specialty_code", "")]
        names = [self._t.specialty_by_code[c].name for c in codes if c in self._t.specialty_by_code]
        where = f" ở {' hoặc '.join(names)}" if names else ""
        intro = f"{self._t.template('specialty_match', names=', '.join(names))} {self._t.specialties.disclaimer}\n"
        if not hinted or (previous.get("slots") or {}).get("specialty_codes") == codes:  # lượt trước đã nói rồi
            intro = ""
        kept = {k: v for k, v in slots.items() if k in ("specialty_code", "specialty_codes")}
        ask_again: ChatState = {"intent": "SEARCH_SLOTS", "stage": "COLLECTING", "slots": kept, "missing_slots": ["service_date"]}
        if "service_date" not in slots:
            return TurnResponse(reply=intro + self._t.template("ask_date", specialty=where, examples=date_examples(today)), intent="SEARCH_SLOTS"), ask_again

        service_date = date.fromisoformat(slots["service_date"])
        if service_date < today:
            return TurnResponse(reply=self._t.template("past_date", date=format_date(service_date)), intent="SEARCH_SLOTS"), ask_again

        doctors = (await self._tools.search_doctors(ctx, service_date, names))[:MAX_OPTIONS]
        values = {"date": format_date(service_date), "specialty": where}
        if hinted:
            intro += self._t.template("search_other_specialty") + "\n"
        if not doctors:
            return TurnResponse(reply=intro + self._t.template("slots_none", **values), intent="SEARCH_SLOTS"), ask_again
        options = [_doctor_option(d, _doctor_card(d)) for d in doctors]
        state: ChatState = {"intent": "SEARCH_SLOTS", "stage": "DONE", "slots": slots, "choices": _choices(options)}
        return (
            TurnResponse(reply=intro + self._t.template("slots_found", **values), intent="SEARCH_SLOTS", options=options, facts=_doctor_facts(doctors)),
            state,
        )

    def _hospital_info(self, topic: str | None, question: str) -> TurnResponse:
        """Nguyên văn mục đã duyệt, kèm tên mục để bệnh nhân biết đang đọc về việc gì. Không gọi .NET, không để model viết lại."""
        found = Found(entry=self._t.info.by_id[topic]) if topic else self._t.info.search(question)
        if found.entry:
            reply = f"{found.entry.title}\n{found.entry.answer}"
        elif found.near:
            reply = self._t.template("info_near", titles="; ".join(f"“{e.title}”" for e in found.near))
        else:
            reply = self._t.template("info_none")
        return TurnResponse(reply=reply, intent="HOSPITAL_INFO")

    async def _appointments(self, ctx: ChatContext, today: date) -> tuple[TurnResponse, ChatState]:
        upcoming = _upcoming(await self._tools.list_my_appointments(ctx), today)
        if not upcoming:
            return (
                TurnResponse(reply=self._t.template("appointments_none"), intent="VIEW_APPOINTMENTS", suggestions=["SEARCH_SLOTS"]),
                _done("VIEW_APPOINTMENTS"),
            )
        return (
            TurnResponse(
                reply=self._t.template("appointments_list"),
                intent="VIEW_APPOINTMENTS",
                options=[self._appointment_option(a) for a in upcoming[:MAX_OPTIONS]],
                facts=[self._appointment_fact(i, a) for i, a in enumerate(upcoming[:MAX_OPTIONS], start=1)],
                suggestions=["VIEW_TICKET", "RESCHEDULE", "CANCEL"],
            ),
            _done("VIEW_APPOINTMENTS"),
        )

    async def _ticket(self, ctx: ChatContext, today: date) -> tuple[TurnResponse, ChatState]:
        upcoming = _upcoming(await self._tools.list_my_appointments(ctx), today)
        if not upcoming:
            return TurnResponse(reply=self._t.template("appointments_none"), intent="VIEW_TICKET"), _done("VIEW_TICKET")
        lines = []
        for a in upcoming[:3]:
            line = f"• Mã lịch hẹn {a.appointment_number}: {a.doctor_name or 'bác sĩ'}, ngày {format_date(a.service_date)}, {self._status(a.status)}"
            if a.status == "Scheduled" and a.check_in_deadline_utc:
                line += f"; check-in trước {_vn_time(a.check_in_deadline_utc)}"
            lines.append(line + ".")
        reply = "\n".join([*lines, self._t.template("ticket_hint")])
        return TurnResponse(reply=reply, intent="VIEW_TICKET"), _done("VIEW_TICKET")

    async def _payments(self, ctx: ChatContext, today: date) -> tuple[TurnResponse, ChatState]:
        appointments = _upcoming(await self._tools.list_my_appointments(ctx), today)
        pending = [p for p in await self._tools.list_pending_bookings(ctx) if p.status in ("Held", "WaitingPayment")]
        refunds = await self._tools.list_my_refunds(ctx)

        lines = []
        # Lịch hẹn chỉ được xác nhận sau khi phí khám đã thu (Phạm vi §5.1), nên lịch còn hiệu lực là đã thanh toán.
        for a in appointments[:MAX_OPTIONS]:
            lines.append(f"• Lịch {a.appointment_number} ngày {format_date(a.service_date)}: đã thanh toán phí khám {_money(a.fee, a.currency)}.")
        for p in pending[:MAX_OPTIONS]:
            deadline = f", giữ chỗ tới {_vn_time(p.expires_at_utc)}" if p.expires_at_utc else ""
            lines.append(f"• Lượt đặt lịch ngày {format_date(p.service_date)}: đang chờ thanh toán{deadline}.")
        for r in refunds[:MAX_OPTIONS]:
            label = self._t.routing.refund_status_labels.get(r.status, r.status)
            lines.append(f"• Hoàn phí khám {_money(r.amount, r.currency)}: {label}.")

        if not lines:
            return TurnResponse(reply=self._t.template("payments_none"), intent="VIEW_EXAM_PAYMENT"), _done("VIEW_EXAM_PAYMENT")
        reply = "\n".join([self._t.template("payments_header"), *lines])
        return TurnResponse(reply=reply, intent="VIEW_EXAM_PAYMENT"), _done("VIEW_EXAM_PAYMENT")

    async def _visits(self, ctx: ChatContext) -> tuple[TurnResponse, ChatState]:
        try:
            visits = await self._tools.list_visit_history(ctx, MAX_OPTIONS)
        except BackendNotFound:
            # .NET chỉ mở bệnh án cho hồ sơ đã xác minh danh tính; không đoán, không thử hồ sơ khác.
            return TurnResponse(reply=self._t.template("visits_not_verified"), intent="VIEW_VISIT_HISTORY"), _done("VIEW_VISIT_HISTORY")
        if not visits:
            return TurnResponse(reply=self._t.template("visits_none"), intent="VIEW_VISIT_HISTORY"), _done("VIEW_VISIT_HISTORY")
        labels = self._t.routing.visit_status_labels
        lines, options = [], []
        for v in sorted(visits, key=lambda v: v.checked_in_at_utc, reverse=True):
            day = v.checked_in_at_utc.astimezone(VIETNAM).strftime("%d/%m/%Y")
            parts = [v.doctor_name or "bác sĩ phụ trách", v.specialty_name, labels.get(v.status, v.status)]
            if v.has_prescription:
                parts.append("có đơn thuốc")
            lines.append(f"• {day}: {', '.join(p for p in parts if p)}.")
            if v.is_published:
                label = " – ".join(p for p in (day, v.doctor_name, v.specialty_name) if p)
                options.append(TurnOption(kind="Encounter", encounter_id=v.encounter_id, label=label))
        hint = self._t.template("visits_hint" if options else "visits_unpublished")
        reply = "\n".join([self._t.template("visits_header"), *lines, hint])
        return TurnResponse(reply=reply, intent="VIEW_VISIT_HISTORY", options=options), _done("VIEW_VISIT_HISTORY")

    async def _cancel(self, slots: dict, ctx: ChatContext, today: date) -> tuple[TurnResponse, ChatState]:
        changeable = await self._changeable(ctx, today)
        if not changeable:
            return TurnResponse(reply=self._t.template("change_none", action="hủy lịch"), intent="CANCEL"), _done("CANCEL")
        chosen = _matching(changeable, slots.get("appointment_number"), slots.get("from_date") or slots.get("date"))
        if len(chosen) == 1:
            return self._card(_cancel_card(chosen[0]), [])
        return self._which_appointment(chosen, changeable, "CANCEL", "hủy lịch", {})

    async def _reschedule(self, slots: dict, ctx: ChatContext, today: date) -> tuple[TurnResponse, ChatState]:
        changeable = await self._changeable(ctx, today)
        if not changeable:
            return TurnResponse(reply=self._t.template("change_none", action="đổi lịch"), intent="RESCHEDULE"), _done("RESCHEDULE")
        source, target = slots.get("from_date"), slots.get("service_date")
        if "date" in slots:  # "đổi lịch thứ sáu": là ngày của lịch nếu có lịch ngày đó, không thì là ngày muốn đổi sang
            if "appointment_number" not in slots and _matching(changeable, None, slots["date"]):
                source = slots["date"]
            else:
                target = slots["date"]

        chosen = _matching(changeable, slots.get("appointment_number"), source)
        kept = {"service_date": target} if target else {}
        if len(chosen) != 1:
            return self._which_appointment(chosen, changeable, "RESCHEDULE", "đổi lịch", kept)

        old = chosen[0]
        waiting: ChatState = {
            "intent": "RESCHEDULE", "stage": "COLLECTING", "slots": {"appointment_number": old.appointment_number}, "missing_slots": ["service_date"],
        }
        if target is None:
            reply = self._t.template("reschedule_ask_date", number=old.appointment_number, date=format_date(old.service_date),
                                     examples=date_examples(today, skip=old.service_date))
            return TurnResponse(reply=reply, intent="RESCHEDULE"), waiting
        service_date = date.fromisoformat(target)
        if service_date < today:
            return TurnResponse(reply=self._t.template("past_date", date=format_date(service_date)), intent="RESCHEDULE"), waiting

        # Cùng khoa với lịch cũ (chốt 27/12/2026) và cùng mức phí (Phạm vi §6.1; .NET kiểm lại phí). Bác sĩ đang khám đứng đầu.
        # Không biết khoa của lịch cũ thì không gợi ý bác sĩ khoa khác.
        specialty = await self._tools.doctor_specialty(ctx, old.doctor_id, [service_date, old.service_date])
        doctors = [
            d for d in (await self._tools.search_doctors(ctx, service_date, [specialty]) if specialty else [])
            if d.exam_fee == old.fee and (d.doctor_id, d.service_date) != (old.doctor_id, old.service_date)
        ]
        doctors = sorted(doctors, key=lambda d: d.doctor_id != old.doctor_id)[:MAX_OPTIONS]
        values = {"date": format_date(service_date), "number": old.appointment_number, "specialty": f" {specialty}" if specialty else ""}
        if not doctors and service_date == old.service_date:  # bác sĩ của chính lịch này có thể còn suất: không nói là hết
            reply = self._t.template("reschedule_same_day", **values, doctor=old.doctor_name or "bác sĩ hiện tại",
                                     examples=date_examples(today, skip=old.service_date))
            return TurnResponse(reply=reply, intent="RESCHEDULE"), waiting
        if not doctors:
            return TurnResponse(reply=self._t.template("reschedule_no_doctor", **values), intent="RESCHEDULE"), waiting
        options = [_doctor_option(d, _doctor_card(d, old)) for d in doctors]
        waiting["choices"] = _choices(options)
        return (
            TurnResponse(reply=self._t.template("reschedule_options", **values), intent="RESCHEDULE", options=options, facts=_doctor_facts(doctors)),
            waiting,
        )

    async def _changeable(self, ctx: ChatContext, today: date) -> list[AppointmentOut]:
        return [a for a in _upcoming(await self._tools.list_my_appointments(ctx), today) if a.changeable]

    def _which_appointment(self, chosen: list[AppointmentOut], changeable: list[AppointmentOut], intent: str, action: str,
                           slots: dict) -> tuple[TurnResponse, ChatState]:
        shown = (chosen or changeable)[:MAX_OPTIONS]
        options = [self._appointment_option(a) for a in shown]
        # Hủy: chọn xong là có thẻ. Đổi: còn phải chọn bác sĩ và ngày, nên chỉ nhớ mã lịch.
        choices = _choices(options) if intent == "CANCEL" else [
            {"action": "Reschedule", "appointment_number": a.appointment_number} for a in shown
        ]
        return (
            TurnResponse(
                reply=self._t.template("change_pick" if chosen else "change_not_found", action=action),
                intent=intent,  # type: ignore[arg-type]
                options=options,
                facts=[self._appointment_fact(i, a) for i, a in enumerate(shown, start=1)],
            ),
            {"intent": intent, "stage": "COLLECTING", "slots": slots, "missing_slots": ["appointment"], "choices": choices},  # type: ignore[typeddict-item]
        )

    async def _pick(self, number: int, ctx: ChatContext, state: ChatState, today: date) -> tuple[TurnResponse, ChatState]:
        choices = state.get("choices") or []
        if not 1 <= number <= len(choices):
            intent = ACTION_INTENT[choices[0]["action"]]
            return TurnResponse(reply=self._t.template("pick_out_of_range", count=str(len(choices))), intent=intent), state
        choice = choices[number - 1]
        if "doctor_id" in choice:
            return self._card(Proposal.model_validate(choice), choices)
        slots = (state.get("slots") or {}) | {"appointment_number": choice["appointment_number"]}
        return await self._reschedule(slots, ctx, today)

    def _card(self, proposal: Proposal, choices: list[dict]) -> tuple[TurnResponse, ChatState]:
        """Hiện thẻ. Giữ danh sách để bệnh nhân còn đổi ý bằng "chọn 1"."""
        intent = ACTION_INTENT[proposal.action]
        return (
            TurnResponse(reply=self._t.template("proposal_ready"), intent=intent, proposal=proposal, facts=[f"- {proposal.summary}"]),
            {"intent": intent, "stage": "AWAITING_CONFIRMATION", "choices": choices},
        )

    def _answer_card(self, reply: str, state: ChatState) -> tuple[TurnResponse, ChatState]:
        """Bệnh nhân gõ "đồng ý" hoặc "thôi" khi có thẻ: không gọi gì, chỉ nhắc bấm nút hoặc bỏ bước chờ."""
        intent = state["intent"]
        if reply == "confirm":
            return TurnResponse(reply=self._t.template("proposal_press_button"), intent=intent), state
        return TurnResponse(reply=self._t.template("proposal_dropped"), intent=intent), {"intent": intent, "stage": "ABORTED"}

    def _appointment_option(self, a: AppointmentOut) -> TurnOption:
        label = " – ".join(
            part for part in (a.appointment_number, format_date(a.service_date), a.doctor_name, self._status(a.status)) if part
        )
        return TurnOption(kind="Appointment", appointment_id=a.appointment_id, service_date=a.service_date, label=label,
                          proposal=_cancel_card(a) if a.changeable else None)

    def _appointment_fact(self, index: int, a: AppointmentOut) -> str:
        return (
            f"{index}. Mã lịch hẹn: {a.appointment_number} | Ngày: {format_date(a.service_date)}"
            f" | Bác sĩ: {a.doctor_name or 'không rõ'} | Trạng thái: {self._status(a.status)} | Phí đã trả: {_money(a.fee, a.currency)}"
        )

    def _status(self, status: str) -> str:
        return self._t.routing.status_labels.get(status, status)


def _upcoming(appointments: list[AppointmentOut], today: date) -> list[AppointmentOut]:
    """Lịch còn hiệu lực từ hôm nay trở đi, gần nhất trước."""
    return sorted((a for a in appointments if a.is_active and a.service_date >= today), key=lambda a: a.service_date)


def _matching(appointments: list[AppointmentOut], number: str | None, day: str | None) -> list[AppointmentOut]:
    """Lịch khớp mã (ưu tiên) hoặc ngày; không nêu gì thì mọi lịch."""
    if number:
        return [a for a in appointments if a.appointment_number == number]
    return [a for a in appointments if day is None or a.service_date.isoformat() == day]


def _doctor_card(d: SlotOption, old: AppointmentOut | None = None) -> Proposal:
    fee = _money(d.exam_fee, d.currency)
    where = f"{d.doctor_name} ngày {format_date(d.service_date)}"
    return Proposal(
        action="Reschedule" if old else "Book",
        summary=f"Đổi lịch {old.appointment_number} ({format_date(old.service_date)}) sang {where}, giữ nguyên phí {fee}."
        if old else f"Đặt lịch khám {where}, phí khám {fee}.",
        doctor_id=d.doctor_id, doctor_name=d.doctor_name, doctor_rank_name=d.doctor_level, specialty_name=d.specialty_name,
        service_date=d.service_date, fee=int(d.exam_fee), currency=d.currency,
        appointment_id=old.appointment_id if old else None, appointment_number=old.appointment_number if old else None,
    )


def _cancel_card(a: AppointmentOut) -> Proposal:
    return Proposal(
        action="Cancel", summary=f"Hủy lịch {a.appointment_number}: {a.doctor_name or 'bác sĩ'}, ngày {format_date(a.service_date)}.",
        doctor_id=a.doctor_id, doctor_name=a.doctor_name, service_date=a.service_date, fee=int(a.fee), currency=a.currency,
        appointment_id=a.appointment_id, appointment_number=a.appointment_number,
    )


def _doctor_option(d: SlotOption, card: Proposal) -> TurnOption:
    parts = (d.doctor_name, d.doctor_level, d.specialty_name, f"còn {d.remaining_hint} suất", _money(d.exam_fee, d.currency))
    return TurnOption(kind="Doctor", doctor_id=d.doctor_id, service_date=d.service_date, appointment_id=card.appointment_id,
                      label=" – ".join(p for p in parts if p), proposal=card)


def _doctor_facts(doctors: list[SlotOption]) -> list[str]:
    return [
        f"{i}. Tên: {d.doctor_name} | Cấp bậc: {d.doctor_level or 'không rõ'} | Khoa: {d.specialty_name or 'không rõ'}"
        f" | Còn: {d.remaining_hint} suất | Phí: {_money(d.exam_fee, d.currency)}"
        for i, d in enumerate(doctors, start=1)
    ]


def _choices(options: list[TurnOption]) -> list[dict]:
    return [o.proposal.model_dump(mode="json") for o in options if o.proposal]


def _done(intent: str) -> ChatState:
    return {"intent": intent, "stage": "DONE"}  # type: ignore[typeddict-item]


def _money(amount: Decimal, currency: str) -> str:
    return f"{int(amount):,}".replace(",", ".") + f" {currency}"


def _vn_time(moment: datetime) -> str:
    return moment.astimezone(VIETNAM).strftime("%H:%M %d/%m")
