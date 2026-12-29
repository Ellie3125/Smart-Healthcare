"""Công cụ model được phép gọi (contract §5; Giải pháp §11.5). Whitelist: đúng các hàm build_tools trả về.

Mỗi công cụ bọc đúng hàm của đường tắt (app/intents.py) nên định dạng, lọc hồ sơ, xử lý lỗi và quy tắc "chỉ trả thẻ xác nhận, không gọi API ghi"
giữ nguyên. Danh tính lấy từ runtime.context (ChatContext do .NET truyền), không có tham số Id cho model điền (BOT-03).
Model nhận câu trả lời rút gọn không có Id; lựa chọn bấm được (có Id) ghi vào context.turn để trả thẳng cho web bệnh nhân.
Không có công cụ thay đổi dữ liệu; không có công cụ HTTP/SQL tùy ý.
"""

from __future__ import annotations

from typing import Literal

from langchain.tools import ToolRuntime, tool

from app.backend import SessionExpired
from app.config_tables import Tables
from app.intents import ToolIntentHandler
from app.router import ACTION_INTENT, Routed
from app.schemas import ChatContext
from app.slots import match_specialty_name, parse_change, parse_date, parse_filters, parse_when, today_vietnam

SESSION_EXPIRED_NOTE = "Phiên đăng nhập của bệnh nhân đã hết hạn. Dừng lại, không gọi thêm công cụ."


def build_tools(tables: Tables, handler: ToolIntentHandler) -> list:
    async def run(ctx: ChatContext, intent: str, slots: dict | None = None, note: str = "") -> str:
        """Chạy đúng hàm của đường tắt. Câu trả lời theo mẫu (kèm note cho bệnh nhân) ghi vào context.turn: công cụ là
        return_direct nên bệnh nhân nhận câu mẫu này, không qua lần gọi model thứ hai (Giải pháp §11.3.5). Model chỉ thấy
        kết quả ở các lượt sau, dưới dạng dữ kiện có nhãn trường, không có Id."""
        turn = ctx.turn
        today = turn.today or today_vietnam()
        try:
            response, state = await handler.handle(Routed("SHORTCUT", intent, slots=slots or {}), ctx, turn.previous, today)
        except SessionExpired:
            turn.session_expired = True
            return SESSION_EXPIRED_NOTE
        turn.intents.append(intent)
        turn.options.extend(response.options)
        turn.replies.append(f"{note} {response.reply}".strip())
        # Ví dụ hỏi ngày (COLLECTING): lượt sau bệnh nhân trả lời ngày thì đường tắt nối tiếp được.
        turn.state = state
        turn.proposal = response.proposal
        lines = [response.model_reply or response.reply]
        if response.proposal:
            lines.append("Đã hiện thẻ xác nhận, CHƯA thực hiện, chờ bệnh nhân bấm nút trên thẻ:")
            lines.extend(response.facts)
        if response.options:
            lines.append(f"Đã hiện {len(response.options)} lựa chọn cho bệnh nhân bấm. Dữ kiện từng dòng:")
            lines.extend(response.facts or [f"- {o.label}" for o in response.options])
        return "\n".join(lines)

    @tool(return_direct=True)
    async def search_doctors(date_text: str, runtime: ToolRuntime[ChatContext], specialty: str | None = None) -> str:
        """Tìm bác sĩ còn suất khám trong một ngày hoặc một khoảng ngày, kèm cấp bậc, chuyên khoa và phí khám.

        Args:
            date_text: ngày hoặc khoảng ngày đúng như bệnh nhân nói, ví dụ "ngày mai", "20/11", "tuần này", "sớm nhất", "rẻ nhất".
            specialty: tên chuyên khoa nếu bệnh nhân nói rõ, ví dụ "da liễu"; bỏ trống nếu bệnh nhân không nói.
        """
        ctx = runtime.context
        slots: dict = {}
        note = ""
        if specialty:
            # "nhi" chỉ nhận ở đây, không khai làm từ khóa chung: câu gõ không dấu "hom nao nhi" (nhỉ) sẽ bị hiểu thành Khoa Nhi.
            code = match_specialty_name(tables, specialty) or match_specialty_name(tables, f"khoa {specialty}")
            if code is None:
                # Không tự chọn khoa thay bệnh nhân: tìm mọi khoa và nói rõ.
                note = "Mình không thấy chuyên khoa bạn nhắc trong danh mục nhận đặt lịch, nên tìm ở mọi khoa."
            else:
                slots["specialty_code"] = code
        slots |= parse_when(date_text, ctx.turn.today or today_vietnam()) | parse_filters(ctx.turn.text)
        # Không hiểu ngày: hàm tìm lịch hỏi lại ngày theo câu mẫu; không đoán ngày.
        return await run(ctx, "SEARCH_SLOTS", slots, note)

    @tool(return_direct=True)
    async def list_my_appointments(runtime: ToolRuntime[ChatContext]) -> str:
        """Liệt kê lịch đã hẹn / đã đặt sắp tới của bệnh nhân (mã lịch hẹn, ngày, bác sĩ, trạng thái). Không cần ngày."""
        return await run(runtime.context, "VIEW_APPOINTMENTS")

    @tool(return_direct=True)
    async def get_tickets(runtime: ToolRuntime[ChatContext]) -> str:
        """Xem vé khám: mã lịch hẹn, trạng thái và hạn check-in của các lịch sắp tới."""
        return await run(runtime.context, "VIEW_TICKET")

    @tool(return_direct=True)
    async def get_exam_payments(runtime: ToolRuntime[ChatContext]) -> str:
        """Xem tình hình phí khám: lịch đã thanh toán, lượt đặt đang chờ thanh toán, khoản đang chờ hoàn."""
        return await run(runtime.context, "VIEW_EXAM_PAYMENT")

    @tool(return_direct=True)
    async def get_visit_history(runtime: ToolRuntime[ChatContext]) -> str:
        """Liệt kê các lần khám trước của hồ sơ đang chat, kèm nút để bệnh nhân tự mở đọc kết quả, kết luận, đơn thuốc đã công bố."""
        return await run(runtime.context, "VIEW_VISIT_HISTORY")

    @tool(return_direct=True)
    async def get_next_step(runtime: ToolRuntime[ChatContext]) -> str:
        """Xem việc bệnh nhân cần làm ngay bây giờ trong buổi khám hôm nay: đi phòng nào, đang chờ gì, tới lượt chưa."""
        return await run(runtime.context, "NEXT_STEP")

    @tool(return_direct=True)
    async def get_hospital_info(runtime: ToolRuntime[ChatContext]) -> str:
        """Tra quy định và hướng dẫn chung của bệnh viện: giấy tờ cần mang, giờ khám, quy trình, cách đặt, thanh toán, đổi, hủy, hoàn tiền.
        Không dùng cho lịch, vé hay khoản tiền của riêng bệnh nhân."""
        return await run(runtime.context, "HOSPITAL_INFO")

    @tool(return_direct=True)
    async def change_appointment(action: Literal["cancel", "reschedule"], runtime: ToolRuntime[ChatContext],
                                 appointment_date_text: str | None = None, new_date_text: str | None = None) -> str:
        """Chuẩn bị thẻ hủy hoặc đổi lịch hẹn để bệnh nhân tự bấm xác nhận. Không tự hủy hay đổi lịch.

        Args:
            action: "cancel" để hủy lịch, "reschedule" để đổi lịch.
            appointment_date_text: ngày hoặc mã của lịch đang có, đúng như bệnh nhân nói; bỏ trống nếu không nói.
            new_date_text: chỉ khi đổi lịch, ngày muốn đổi sang, đúng như bệnh nhân nói; bỏ trống nếu không nói.
        """
        ctx = runtime.context
        today = ctx.turn.today or today_vietnam()
        slots = parse_change(appointment_date_text or "", today)
        if "date" in slots:
            slots["from_date"] = slots.pop("date")
        if new_date_text and (new_date := parse_date(new_date_text, today)):
            slots["service_date"] = new_date.isoformat()
        return await run(ctx, "CANCEL" if action == "cancel" else "RESCHEDULE", slots)

    @tool(return_direct=True)
    async def choose_option(number: int, runtime: ToolRuntime[ChatContext]) -> str:
        """Bệnh nhân chọn một dòng trong danh sách vừa hiện (bác sĩ để đặt, lịch để hủy hoặc đổi): hiện thẻ xác nhận của dòng đó.

        Args:
            number: số thứ tự của dòng trong danh sách, bắt đầu từ 1.
        """
        ctx = runtime.context
        choices = ctx.turn.previous.get("choices")
        if not choices:
            return await run(ctx, "SEARCH_SLOTS", note="Mình chưa có danh sách nào để chọn.")
        return await run(ctx, ACTION_INTENT[choices[0]["action"]], {"pick": number})

    return [search_doctors, list_my_appointments, get_tickets, get_exam_payments, get_visit_history, get_next_step, get_hospital_info,
            change_appointment, choose_option]
