"""Công cụ chỉ đọc của chatbot (contract docs/api/chatbot.md §5.1). Whitelist: chỉ các hàm trong file này.

Danh tính lấy từ ChatContext (do .NET truyền), không nhận UserId/PatientId làm tham số (BOT-03). API .NET trả dữ liệu của mọi hồ sơ
tài khoản đại diện; công cụ lọc đúng hồ sơ của cuộc trò chuyện. Không có công cụ thay đổi dữ liệu: đặt, đổi, hủy do
web bệnh nhân gọi .NET khi người dùng bấm nút trên thẻ xác nhận (contract §4).

Thiếu so với contract (ghi lại để nối khi .NET có):
  - E5 danh mục chuyên khoa cho bệnh nhân: tìm bác sĩ lọc theo tên khoa thay vì specialtyId.
  - E3 trạng thái thanh toán phí khám: ghép từ lịch hẹn (đã xác nhận nghĩa là đã thu), lượt đặt dở và yêu cầu hoàn.
  - Số thứ tự khám: DTO lịch hẹn chưa có.
"""

from __future__ import annotations

from datetime import date
from uuid import UUID

from app.backend import BackendClient, BackendNotFound
from app.schemas import ChatContext
from app.textnorm import plain
from app.tools.models import AppointmentOut, JourneyOut, JourneyStepOut, PendingBookingOut, ProfileOut, RefundOut, SlotOption, VisitOut

PAGE_SIZE = 50  # tối đa của API .NET


class ReadTools:
    def __init__(self, backend: BackendClient) -> None:
        self._backend = backend

    async def search_doctors(self, ctx: ChatContext, service_date: date, specialty_names: list[str] | None = None) -> list[SlotOption]:
        """Bác sĩ còn suất trong ngày, lọc theo các tên chuyên khoa nếu có. Bác sĩ hết suất bị bỏ."""
        wanted = {plain(name) for name in specialty_names or []}
        options = []
        for item in await self._doctor_items(ctx, service_date):
            if item.get("availableSlots", 0) <= 0:
                continue
            if wanted and plain(item.get("specialtyName") or "") not in wanted:
                continue
            options.append(
                SlotOption(
                    doctor_id=item["doctorId"],
                    doctor_name=item["fullName"],
                    doctor_level=item.get("doctorRankName"),
                    specialty_name=item.get("specialtyName"),
                    service_date=service_date,
                    remaining_hint=item["availableSlots"],
                    exam_fee=item["examFee"],
                    currency=item.get("currency") or "VND",
                )
            )
        return options

    async def doctor_specialty(self, ctx: ChatContext, doctor_id: UUID, dates: list[date]) -> str | None:
        """Tên khoa của bác sĩ, đọc từ danh sách bác sĩ của các ngày này (API lịch hẹn không trả khoa); kể cả khi đã hết suất."""
        for day in dates:
            for item in await self._doctor_items(ctx, day):
                if UUID(item["doctorId"]) == doctor_id and item.get("specialtyName"):
                    return item["specialtyName"]
        return None

    async def _doctor_items(self, ctx: ChatContext, service_date: date) -> list[dict]:
        page = await self._backend.get(
            "/api/scheduling/patient/doctors",
            ctx.access_token,
            {"serviceDate": service_date.isoformat(), "page": 1, "pageSize": PAGE_SIZE},
        )
        return page.get("items", [])

    async def list_my_appointments(self, ctx: ChatContext) -> list[AppointmentOut]:
        """Lịch hẹn của hồ sơ trong cuộc trò chuyện, mới nhất trước (một trang 50)."""
        page = await self._backend.get(
            "/api/scheduling/patient/appointments", ctx.access_token, {"page": 1, "pageSize": PAGE_SIZE}
        )
        return [_appointment(item) for item in page.get("items", []) if item.get("patientId") == ctx.patient_id]

    async def list_pending_bookings(self, ctx: ChatContext) -> list[PendingBookingOut]:
        items = await self._backend.get("/api/scheduling/patient/booking-attempts/recoverable", ctx.access_token)
        return [
            PendingBookingOut(
                booking_attempt_id=item["bookingAttemptId"],
                service_date=item["serviceDate"],
                status=item["status"],
                expires_at_utc=item.get("expiresAtUtc"),
            )
            for item in items
            if item.get("patientId") == ctx.patient_id
        ]

    async def list_my_refunds(self, ctx: ChatContext) -> list[RefundOut]:
        items = await self._backend.get("/api/billing/patient/refunds", ctx.access_token, {"patientId": ctx.patient_id})
        return [
            RefundOut(
                refund_request_id=item["refundRequestId"],
                status=item["status"],
                amount=item["amount"],
                currency=item.get("currency") or "VND",
                appointment_id=item.get("appointmentId"),
            )
            for item in items
        ]

    async def list_profiles(self, ctx: ChatContext) -> list[ProfileOut]:
        """Các hồ sơ còn hiệu lực của tài khoản."""
        return [
            ProfileOut(patient_id=item["patientId"], full_name=item["fullName"], relationship=item["relationship"])
            for item in await self._backend.get("/api/patient/profiles", ctx.access_token)
            if item.get("isActive", True)
        ]

    async def today_journey(self, ctx: ChatContext) -> JourneyOut | None:
        """Hành trình hôm nay của hồ sơ trong cuộc trò chuyện; None khi .NET không cho xem (hồ sơ chưa xác minh)."""
        try:
            item = await self._backend.get("/api/clinical/patient/today-journey", ctx.access_token, {"patientProfileId": ctx.patient_id})
        except BackendNotFound:
            return None
        return JourneyOut(
            encounter_status=item.get("encounterStatus"),
            call_text=item.get("currentCallText"),
            unpaid_cls=item.get("unpaidClsCount") or 0,
            steps=[
                JourneyStepOut(title=s["title"], location=s.get("location") or "", status=s["status"],
                               number=s.get("displayNumber") or s.get("queueNumber"), detail=s.get("detail"),
                               is_check_in=str(s["id"]).startswith("check-in-"))
                for s in item.get("steps", [])
            ],
        )

    async def list_visit_history(self, ctx: ChatContext, limit: int) -> list[VisitOut]:
        """Lượt khám gần nhất của hồ sơ trong cuộc trò chuyện. .NET chỉ mở cho hồ sơ đã xác minh (quyền ClinicalRecords);
        hồ sơ chưa xác minh hoặc không thuộc tài khoản → 403 (BackendNotFound)."""
        page = await self._backend.get(
            "/api/documents/patient/encounters", ctx.access_token, {"patientProfileId": ctx.patient_id, "page": 1, "pageSize": limit}
        )
        return [
            VisitOut(
                encounter_id=item["id"],
                checked_in_at_utc=item["serviceDate"],
                doctor_name=item.get("doctorName"),
                specialty_name=item.get("specialtyName"),
                status=item["status"],
                has_prescription=bool(item.get("hasPrescription")),
                is_published=bool(item.get("isPublished")),
            )
            for item in page.get("items", [])
        ]


def _appointment(item: dict) -> AppointmentOut:
    return AppointmentOut(
        appointment_id=item["appointmentId"],
        appointment_number=item["appointmentNumber"],
        doctor_id=item["doctorId"],
        doctor_name=item.get("doctorName"),
        service_date=item["serviceDate"],
        status=item["status"],
        fee=item["appliedConsultationFee"],
        currency=item.get("currency") or "VND",
        check_in_deadline_utc=item.get("checkInDeadlineUtc"),
    )
