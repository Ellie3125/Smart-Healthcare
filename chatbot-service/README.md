# chatbot-service — chatbot cho bệnh nhân

Chatbot trên web bệnh nhân, giúp bệnh nhân và người đại diện thao tác lịch khám bằng hội thoại tiếng Việt.

## Chatbot làm được

- Tìm bác sĩ và lịch khám còn trống theo cấp bậc, chuyên khoa, ngày; cho biết phí khám.
- Đặt, đổi, hủy lịch khám. Mọi thao tác thay đổi đều hiện thẻ xác nhận; web chỉ gọi API khi bệnh nhân bấm nút trên thẻ.
- Xem lịch của tôi, tra vé, mã lịch hẹn, số thứ tự khám.
- Xem trạng thái thanh toán phí khám.
- Gợi ý chuyên khoa tham khảo từ mô tả triệu chứng của bệnh nhân; nếu có dấu hiệu nguy hiểm thì khuyên đi cấp cứu ngay.
- Nút gợi ý nhanh: "Xem lịch của tôi", "Đổi lịch", "Hủy lịch", "Xem vé", "Tôi nên khám khoa nào".

## Chatbot không làm

- Không chẩn đoán, không chọn thuốc, không kê đơn, không đề xuất cận lâm sàng, không quyết định thứ tự khám.
- Không xem hay thao tác dữ liệu của người khác ngoài hồ sơ bệnh nhân mình được quyền.
- Không trả lời câu hỏi ngoài phạm vi lịch khám, vé và thanh toán khám.

## Khi nào dùng được

Chatbot chỉ hoạt động trong buổi demo. Ngoài giờ demo, ô chat hiện trạng thái tạm ngưng; mọi chức năng khác của web bệnh nhân vẫn dùng bình thường qua giao diện.
