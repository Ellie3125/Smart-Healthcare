"""Thẻ xác nhận đặt, đổi, hủy (contract §4): dựng từ dữ liệu .NET, chatbot không gửi request ghi nào."""

from __future__ import annotations

import uuid

import pytest

from tests.fake_dotnet import OTHER_PATIENT, PATIENT, FakeDotnet, appointment
from tests.unit.test_tools_api import client, say

FRIDAY = "LH261120-AAAA0001"
SECOND = "LH261125-AAAA0009"


@pytest.fixture
def chat(tmp_path):
    """Gửi lần lượt các câu trong một cuộc trò chuyện; luôn kiểm không có request ghi."""

    def run(*turns: str, fake: FakeDotnet | None = None) -> dict:
        fake = fake or FakeDotnet()
        conversation = str(uuid.uuid4())
        with client(tmp_path, fake) as c:
            for text in turns:
                response = say(c, conversation, text=text)
                assert response.status_code == 200, response.text
        assert fake.writes == []
        return response.json()

    return run


def two_appointments() -> FakeDotnet:
    fake = FakeDotnet()
    fake.more_appointments = [appointment(PATIENT, SECOND, "2026-11-25", doctor="BS Trần Thị Da", doctor_id=fake.doctor_ids[0])]
    return fake


# ---------- Đặt ----------
def test_doctor_options_carry_a_booking_card(chat):
    body = chat("đặt lịch thứ sáu này")
    assert body["proposal"] is None
    card = body["options"][1]["proposal"]
    assert card["doctorId"] == body["options"][1]["doctorId"]
    assert {k: card[k] for k in ("action", "doctorName", "specialtyName", "serviceDate", "fee", "currency", "appointmentId")} == {
        "action": "Book", "doctorName": "BS Lê Văn Tim", "specialtyName": "Khoa Tim mạch", "serviceDate": "2026-11-20",
        "fee": 300000, "currency": "VND", "appointmentId": None}


@pytest.mark.parametrize("pick", ["chọn 2", "số 2", "2", "chon so 2", "đặt bác sĩ số 2", "cho mình chọn số 2"])
def test_pick_by_number_opens_that_card(chat, pick):
    body = chat("đặt lịch thứ sáu này", pick)
    assert body["proposal"]["doctorName"] == "BS Lê Văn Tim" and body["options"] == []
    assert "bấm" in body["reply"]


def test_pick_out_of_range_asks_again(chat):
    body = chat("đặt lịch thứ sáu này", "chọn 7")
    assert body["proposal"] is None and "từ 1 đến 2" in body["reply"]


def test_weekday_is_never_a_pick(chat):
    body = chat("đặt lịch thứ sáu này", "đặt lịch thứ hai")
    assert body["proposal"] is None and body["options"][0]["serviceDate"] == "2026-11-23"  # thứ hai tuần sau, không phải mục 2


def test_pick_changes_mind_while_card_is_open(chat):
    assert chat("đặt lịch thứ sáu này", "chọn 2", "chọn 1")["proposal"]["doctorName"] == "BS Trần Thị Da"


# ---------- Hủy ----------
def test_cancel_with_one_appointment_opens_card(chat):
    body = chat("tôi muốn hủy lịch")
    card = body["proposal"]
    assert (card["action"], card["appointmentNumber"], card["serviceDate"]) == ("Cancel", FRIDAY, "2026-11-20")
    assert FRIDAY in card["summary"] and body["options"] == []


def test_cancel_with_many_lists_and_picks(chat):
    listed = chat("hủy lịch", fake=two_appointments())
    assert listed["proposal"] is None
    assert [o["proposal"]["appointmentNumber"] for o in listed["options"]] == [FRIDAY, SECOND]
    assert chat("hủy lịch", "chọn 2", fake=two_appointments())["proposal"]["appointmentNumber"] == SECOND
    assert chat("hủy lịch", "ngày 25/11", fake=two_appointments())["proposal"]["appointmentNumber"] == SECOND


@pytest.mark.parametrize("text", [f"hủy lịch {SECOND}", f"huy lich {SECOND.lower()}", "hủy lịch ngày 25/11"])
def test_cancel_by_code_or_date(chat, text):
    assert chat(text, fake=two_appointments())["proposal"]["appointmentNumber"] == SECOND


@pytest.mark.parametrize("text", ["hủy lịch hôm thứ năm", "hủy lịch LH261119-BBBB0001"])  # không khớp; hồ sơ khác của tài khoản
def test_cancel_not_found_never_guesses(chat, text):
    body = chat(text)
    assert body["proposal"] is None and "không thấy" in body["reply"]
    assert [o["proposal"]["appointmentNumber"] for o in body["options"]] == [FRIDAY]
    assert OTHER_PATIENT not in str(body)


# ---------- Đổi ----------
def test_reschedule_asks_date_then_lists_same_fee_doctors(chat):
    ask = chat("đổi lịch")
    assert "ngày nào" in ask["reply"] and ask["proposal"] is None
    body = chat("đổi lịch", "25/11")
    assert [o["proposal"]["doctorName"] for o in body["options"]] == ["BS Trần Thị Da"]  # BS Lê Văn Tim khác mức phí
    card = body["options"][0]["proposal"]
    assert (card["action"], card["appointmentNumber"], card["serviceDate"]) == ("Reschedule", FRIDAY, "2026-11-25")
    assert body["options"][0]["appointmentId"] == card["appointmentId"]


def test_reschedule_offers_only_the_same_specialty_even_when_the_fee_matches(chat):
    fake = FakeDotnet()  # lịch cũ khoa Tim mạch, phí 150.000 như bác sĩ khoa Da liễu
    fake.more_appointments = [appointment(PATIENT, SECOND, "2026-11-25", doctor="BS Lê Văn Tim", doctor_id=fake.doctor_ids[1])]
    body = chat(f"đổi lịch {SECOND} sang 26/11", fake=fake)
    assert body["options"] == []
    assert "Khoa Tim mạch cùng mức phí" in body["reply"] and "hủy lịch này rồi đặt lịch mới" in body["reply"]


def test_reschedule_unknown_specialty_offers_nobody(chat):
    fake = FakeDotnet(more_appointments=[appointment(PATIENT, SECOND, "2026-11-25", doctor="BS Đã Nghỉ")])
    assert chat(f"đổi lịch {SECOND} sang 26/11", fake=fake)["options"] == []


def test_reschedule_in_one_sentence_then_pick(chat):
    body = chat(f"đổi lịch {FRIDAY} sang 25/11", "chọn 1")
    assert (body["proposal"]["action"], body["proposal"]["serviceDate"]) == ("Reschedule", "2026-11-25")


def test_reschedule_source_and_target_dates(chat):
    body = chat("đổi lịch ngày 25/11 sang thứ sáu", fake=two_appointments())
    assert {(o["proposal"]["appointmentNumber"], o["serviceDate"]) for o in body["options"]} == {(SECOND, "2026-11-20")}


def test_reschedule_many_pick_appointment_keeps_target_date(chat):
    listed = chat("đổi lịch sang 27/11", fake=two_appointments())
    assert [o["appointmentId"] is not None and o["kind"] for o in listed["options"]] == ["Appointment", "Appointment"]
    body = chat("đổi lịch sang 27/11", "chọn 2", fake=two_appointments())
    assert {(o["proposal"]["appointmentNumber"], o["serviceDate"]) for o in body["options"]} == {(SECOND, "2026-11-27")}


def test_reschedule_other_date_while_choosing(chat):
    assert chat("đổi lịch sang 25/11", "thứ hai")["options"][0]["serviceDate"] == "2026-11-23"


def test_reschedule_past_date_refused(chat):
    body = chat("đổi lịch sang 10/11/2026")
    assert "đã qua" in body["reply"] and body["options"] == []


def test_reschedule_never_offers_the_current_doctor_and_day(tmp_path, chat):
    fake = FakeDotnet()
    same = appointment(PATIENT, SECOND, "2026-11-25", doctor="BS Trần Thị Da")
    same["doctorId"] = fake.doctor_ids[0]
    fake.more_appointments = [same]
    body = chat(f"đổi lịch {SECOND} sang 25/11", fake=fake)
    assert body["options"] == []
    # Bác sĩ đó vẫn còn suất: phải nói lịch đã ở ngày này, không báo hết bác sĩ.
    assert "đã ở ngày 25/11/2026 với BS Trần Thị Da" in body["reply"] and "không còn bác sĩ" not in body["reply"]


# ---------- Xác nhận bằng chữ không thực thi ----------
@pytest.mark.parametrize("text", ["đồng ý", "ok", "xác nhận hủy lịch đi"])
def test_typed_consent_only_reminds_to_press_the_button(chat, text):
    body = chat("hủy lịch", text)
    assert "bấm nút" in body["reply"] and body["proposal"] is None


def test_typed_refusal_drops_the_pending_step(chat):
    assert "không thay đổi gì" in chat("hủy lịch", "thôi")["reply"]


def test_emergency_still_wins_while_card_is_open(chat):
    body = chat("đặt lịch thứ sáu này", "chọn 2", "đồng ý nhưng tôi khó thở quá")
    assert body["emergency"] is True and body["proposal"] is None and body["options"] == []


def test_new_request_replaces_the_pending_card(chat):
    assert chat("hủy lịch", "thôi đổi lịch khác giúp mình")["intent"] == "RESCHEDULE"


@pytest.mark.parametrize("text", ["hủy lịch", "đổi lịch sang 25/11"])
def test_backend_error_gives_no_card(chat, text):
    body = chat(text, fake=FakeDotnet(fail={"/api/scheduling/patient/appointments": 503}))
    assert "chưa lấy được dữ liệu" in body["reply"] and body["proposal"] is None and body["options"] == []


def test_no_changeable_appointment(chat):
    fake = FakeDotnet(fail={})
    fake.only_other_profile = True
    body = chat("hủy lịch", fake=fake)
    assert body["proposal"] is None and body["options"] == [] and "không có lịch hẹn nào" in body["reply"]


@pytest.mark.parametrize("text", ["không", "Không cần", "để sau nhé"])
def test_short_refusals_drop_the_pending_step(chat, text):
    assert "không thay đổi gì" in chat("hủy lịch", text)["reply"]


def test_target_date_is_after_the_last_sang(chat):
    assert chat("tối qua mình bận, đổi lịch sang mai")["options"][0]["serviceDate"] == "2026-11-18"
