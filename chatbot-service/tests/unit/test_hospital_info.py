"""Tra cứu quy định bệnh viện: tìm đúng mục, không đoán, trả nguyên văn, không gọi .NET, không làm mất việc đang dở."""

from __future__ import annotations

import uuid
from datetime import date

import pytest
from langchain_core.messages import AIMessage

from app.router import route
from tests.unit.test_agent import FREE_TEXT, ModelUp, ScriptedModel, app_with, call, say

TODAY = date(2026, 11, 17)

# (câu hỏi, mục đúng). Cách nói khác với `questions` trong tài liệu.
ANSWERED = [
    ("đi khám thì phải cầm theo cái gì", "documents"),
    ("mai đi khám thì chuẩn bị giấy tờ thế nào", "documents"),
    ("di kham can mang giay to gi", "documents"),
    ("sáng mấy giờ bác sĩ bắt đầu làm", "opening_hours"),
    ("một bác sĩ khám được mấy người mỗi ngày", "booking_cutoff"),
    ("mình muốn thêm hồ sơ cho mẹ", "relatives"),
    ("den muon co duoc kham khong", "check_in"),
    ("số thứ tự được phát khi nào", "queue_number"),
    ("quy trình khám bệnh ra sao", "visit_steps"),
    ("có đổi sang khoa khác được không", "reschedule_policy"),
    ("tiền hoàn có về tài khoản ngân hàng không", "refund_how"),
    ("trả bằng tiền mặt được chứ", "payment_methods"),
    ("khám một lần tốn khoảng bao nhiêu", "exam_fee"),
    ("trả tiền rồi mà web vẫn báo chưa thanh toán", "payment_problem"),
    ("phí xét nghiệm đóng khi nào", "cls_payment"),
    ("đơn thuốc cũ xem lại ở mục nào", "view_results"),
    ("khám có được bảo hiểm chi trả không", "insurance"),
    ("nửa đêm có cấp cứu không", "emergency_inpatient"),
]
# Tài liệu chưa có: không được trả lời như thể đã biết.
UNKNOWN = ["bệnh viện ở địa chỉ nào", "có chỗ gửi xe không", "số điện thoại tổng đài là bao nhiêu", "wifi mật khẩu là gì", "bác sĩ nào giỏi nhất",
           "thời tiết hôm nay thế nào", "bệnh viện có căng tin không"]


@pytest.mark.parametrize(("question", "topic"), ANSWERED)
def test_paraphrased_question_finds_its_entry(tables, question, topic):
    found = tables.info.search(question)
    assert found.entry and found.entry.id == topic


@pytest.mark.parametrize("question", UNKNOWN)
def test_question_outside_the_document_is_not_answered(tables, question):
    assert tables.info.search(question).entry is None


def test_every_entry_is_found_by_its_own_questions(tables):
    missed = [(e.id, q) for e in tables.info.info.entries for q in (e.title, *e.questions)
              if (found := tables.info.search(q).entry) is not None and found.id != e.id]
    assert missed == []


@pytest.mark.parametrize(
    ("text", "intent", "topic"),
    [
        ("hủy lịch có được hoàn tiền không", "HOSPITAL_INFO", "cancel_policy"),
        ("đổi lịch trước mấy giờ vậy", "HOSPITAL_INFO", "reschedule_policy"),
        ("Quy định hủy lịch", "HOSPITAL_INFO", "cancel_policy"),
        ("Số thứ tự khám", "HOSPITAL_INFO", "queue_number"),  # gõ đúng tên mục được gợi ý
        ("hủy lịch giúp mình", "CANCEL", None),  # lệnh vẫn là lệnh
        ("đổi lịch thứ sáu sang ngày mai", "RESCHEDULE", None),
        ("đặt lịch ngày mai", "SEARCH_SLOTS", None),
        ("tôi đau ngực, hủy lịch có được hoàn tiền không", "EMERGENCY", None),  # dấu hiệu nguy hiểm vẫn đi trước
    ],
)
def test_policy_question_is_not_mistaken_for_a_command(tables, text, intent, topic):
    routed = route(tables, {}, text, None, TODAY)
    assert (routed.route, routed.intent, routed.slots.get("topic")) == ("SHORTCUT", intent, topic)


def test_model_calls_the_tool_and_the_patient_gets_the_approved_text(tmp_path, tables):
    model = ScriptedModel(script=[call("get_hospital_info")], seen=[])
    fake = ModelUp()
    with app_with(tmp_path, model, fake) as c:
        body = say(c, str(uuid.uuid4()), "mai đi khám thì chuẩn bị giấy tờ thế nào").json()
    entry = tables.info.by_id["documents"]
    assert body["reply"] == f"{entry.title}\n{entry.answer}"
    assert body["intent"] == "HOSPITAL_INFO" and len(model.seen) == 1  # model không viết lại
    assert fake.requests == []  # không gọi .NET


def test_unsure_question_lists_titles_instead_of_guessing(tmp_path):
    model = ScriptedModel(script=[call("get_hospital_info"), call("get_hospital_info")], seen=[])
    with app_with(tmp_path, model) as c:
        near = say(c, str(uuid.uuid4()), "bệnh viện có căng tin không").json()["reply"]
        none = say(c, str(uuid.uuid4()), "wifi mật khẩu là gì").json()["reply"]
    assert near.startswith("Mình chưa chắc") and "“" in near
    assert none.startswith("Mình chưa có thông tin")


def test_question_in_the_middle_keeps_the_doctor_list(tmp_path):
    conversation = str(uuid.uuid4())
    model = ScriptedModel(script=[call("search_doctors", date_text="thứ sáu"), AIMessage(content="không dùng")], seen=[])
    with app_with(tmp_path, model, ModelUp()) as c:
        assert say(c, conversation, FREE_TEXT).json()["options"]
        assert say(c, conversation, "hủy lịch có được hoàn tiền không").json()["intent"] == "HOSPITAL_INFO"
        assert say(c, conversation, "chọn 1").json()["proposal"]["action"] == "Book"


def test_document_has_no_medical_advice_topics(tables):
    text = " ".join(e.answer.lower() for e in tables.info.info.entries)
    assert not any(word in text for word in ("chẩn đoán là", "liều", "uống thuốc", "nên xét nghiệm"))
    assert all(e.source.startswith("Phạm vi") for e in tables.info.info.entries)
