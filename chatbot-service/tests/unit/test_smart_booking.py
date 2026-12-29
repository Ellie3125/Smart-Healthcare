"""Suất sớm nhất, lọc giá, đặt cho người nhà, việc cần làm tiếp (contract §5.3). Hôm nay là thứ ba 17/11/2026."""

from __future__ import annotations

import uuid
from datetime import date

import pytest
from langchain_core.messages import AIMessage

from app.slots import parse_filters, parse_when
from tests.fake_dotnet import OTHER_PATIENT, FakeDotnet
from tests.unit.test_agent import ModelUp, ScriptedModel, app_with, call
from tests.unit.test_agent import say as say_model

TODAY = date(2026, 11, 17)
DOCTORS = "/api/scheduling/patient/doctors"


# ---------- Khoảng ngày và giá ----------
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("tuần này", ("2026-11-17", "2026-11-22")),
        ("tuần sau", ("2026-11-23", "2026-11-29")),
        ("cuối tuần này", ("2026-11-21", "2026-11-22")),
        ("cuối tuần sau", ("2026-11-28", "2026-11-29")),
        ("sớm nhất", ("2026-11-17", "2026-11-23")),
        ("sớm nhất tuần sau", ("2026-11-23", "2026-11-29")),
        ("bac si som nhat", ("2026-11-17", "2026-11-23")),
        ("mấy ngày tới", ("2026-11-17", "2026-11-23")),
    ],
)
def test_ranges(text, expected):
    found = parse_when(text, TODAY)
    assert (found["date_from"], found["date_to"]) == expected and "service_date" not in found


def test_weekend_asked_on_sunday_is_only_that_day():
    found = parse_when("cuối tuần này", date(2026, 11, 22))
    assert (found["date_from"], found["date_to"]) == ("2026-11-22", "2026-11-22")


def test_a_named_day_wins_over_the_week():
    assert parse_when("thứ tư tuần sau, sớm nhất", TODAY) == {"service_date": "2026-11-25"}
    assert parse_when("khám da liễu", TODAY) == {}


@pytest.mark.parametrize(
    ("text", "fee"),
    [("dưới 200 nghìn", 200000), ("duoi 200k", 200000), ("không quá 200.000đ", 200000), ("tối đa 1,5 triệu", 1500000), ("dưới 300 ngàn", 300000),
     ("dưới 250000", 250000), ("trẻ dưới 10 tuổi", None), ("phí 200 nghìn", None)],
)
def test_max_fee(text, fee):
    assert parse_filters(text).get("max_fee") == fee


# ---------- Tìm suất sớm nhất ----------
def test_earliest_takes_the_first_day_of_each_doctor(chat):
    fake = FakeDotnet()
    fake.doctors_by_day = {"2026-11-17": [], "2026-11-18": [], "2026-11-19": [0]}
    body = chat("tìm bác sĩ sớm nhất", fake=fake)
    assert [(o["proposal"]["doctorName"], o["serviceDate"]) for o in body["options"]] == [
        ("BS Trần Thị Da", "2026-11-19"), ("BS Lê Văn Tim", "2026-11-20")]
    assert "19/11/2026" in body["options"][0]["label"]  # nhiều ngày nên mỗi dòng phải ghi ngày
    assert [r.url.params["serviceDate"] for r in fake.requests if r.url.path == DOCTORS] == [f"2026-11-{d}" for d in range(17, 24)]


def test_cheapest_first(chat):
    fake = FakeDotnet()
    fake.doctors_by_day = {"2026-11-17": [1], "2026-11-18": [0, 1]}
    body = chat("tìm bác sĩ rẻ nhất tuần này", fake=fake)
    assert [o["proposal"]["fee"] for o in body["options"]] == [150000, 300000]


def test_price_limit_also_applies_to_one_day_and_is_kept_while_asking_the_date(chat):
    assert [o["proposal"]["fee"] for o in chat("đặt lịch ngày mai dưới 200 nghìn")["options"]] == [150000]
    assert [o["proposal"]["fee"] for o in chat("tìm bác sĩ dưới 200 nghìn", "ngày mai")["options"]] == [150000]


def test_nothing_in_the_range_says_the_conditions(chat):
    body = chat("tìm bác sĩ sớm nhất dưới 50 nghìn")
    assert body["options"] == [] and "không quá 50.000 VND" in body["reply"] and "23/11/2026" in body["reply"]


def test_pick_after_a_range_books_that_day(chat):
    assert chat("tìm bác sĩ sớm nhất tuần sau", "chọn 1")["proposal"]["serviceDate"] == "2026-11-23"


# ---------- Đặt cho người nhà ----------
@pytest.mark.parametrize("text", ["đặt lịch cho bé Khang ngày mai", "dat lich cho be khang ngay mai", "đặt khám da liễu ngày mai cho con tôi",
                                  "đặt lịch cho Nguyễn Bảo Khang ngày mai", "cho mình đặt lịch cho bé Khang ngày mai"])
def test_card_is_for_the_named_relative(chat, text):
    body = chat(text)
    assert "Nguyễn Bảo Khang" in body["reply"]
    assert {o["proposal"]["patientId"] for o in body["options"]} == {OTHER_PATIENT}


def test_relative_is_kept_through_the_questions(chat):
    asked = chat("đặt lịch cho bé Khang")
    assert "ngày nào" in asked["reply"]
    for answer in ("ngày mai", "cho mình ngày mai nhé"):
        assert chat("đặt lịch cho bé Khang", answer, "chọn 1")["proposal"]["patientId"] == OTHER_PATIENT


@pytest.mark.parametrize("text", ["đặt lịch ngày mai", "đặt lịch cho tôi ngày mai", "đặt lịch cho kịp ngày mai"])
def test_without_a_relative_the_card_has_no_other_patient(chat, text):
    body = chat(text)
    assert len(body["options"]) == 2 and all(o["proposal"]["patientId"] is None for o in body["options"])


def test_mai_is_tomorrow_unless_it_is_written_as_a_name(chat):
    fake = FakeDotnet()
    fake.profiles.append({"patientId": str(uuid.uuid4()), "fullName": "Trần Thị Mai", "relationship": "Parent", "isActive": True})
    assert "Trần Thị Mai" not in chat("đặt lịch cho mai", fake=fake)["reply"]
    for text in ("đặt lịch cho Mai", "đặt lịch cho mẹ mai"):
        assert "Trần Thị Mai" in chat(text, fake=fake)["reply"]


def test_saying_for_me_drops_the_relative(chat):
    body = chat("đặt lịch cho bé Khang ngày mai", "đặt lịch cho tôi ngày mai")
    assert all(o["proposal"]["patientId"] is None for o in body["options"])


@pytest.mark.parametrize("text", ["đặt lịch cho mẹ tôi ngày mai", "đặt lịch cho bé Bin ngày mai"])
def test_unknown_relative_is_asked_not_guessed(chat, text):
    body = chat(text)
    assert [(o["kind"], o["label"]) for o in body["options"]] == [("Profile", "Nguyễn Minh Tâm"), ("Profile", "Nguyễn Bảo Khang")]
    assert body["proposal"] is None


def test_two_children_are_asked_then_the_answer_continues(chat):
    fake = FakeDotnet()
    fake.profiles.append({"patientId": str(uuid.uuid4()), "fullName": "Nguyễn Gia Hân", "relationship": "Child", "isActive": True})
    fake.profiles.append({"patientId": str(uuid.uuid4()), "fullName": "Nguyễn Đã Khóa", "relationship": "Child", "isActive": False})
    first = chat("đặt khám da liễu cho con tôi ngày mai", fake=fake)
    assert [o["label"] for o in first["options"]] == ["Nguyễn Bảo Khang", "Nguyễn Gia Hân"]
    body = chat("đặt khám da liễu cho con tôi ngày mai", "đặt lịch cho Nguyễn Gia Hân", fake=fake)
    assert [(o["proposal"]["patientId"], o["proposal"]["specialtyName"], o["serviceDate"]) for o in body["options"]] == [
        (fake.profiles[2]["patientId"], "Khoa Da liễu", "2026-11-18")]


def test_name_and_id_of_the_relative_never_reach_the_model_from_the_tool(tmp_path):
    model = ScriptedModel(script=[call("search_doctors", date_text="ngày mai"), AIMessage(content="Phí 150.000 VND.")], seen=[])
    conversation = str(uuid.uuid4())
    with app_with(tmp_path, model, ModelUp()) as c:
        body = say_model(c, conversation, "ngày mai có ai rảnh cho bé Khang không ta").json()
        say_model(c, conversation, "người đầu tiên phí bao nhiêu")
    assert "Nguyễn Bảo Khang" in body["reply"] and body["options"][0]["proposal"]["patientId"] == OTHER_PATIENT
    sent = "\n".join(str(m.content) for m in model.seen[1])
    assert "Nguyễn Bảo Khang" not in sent and OTHER_PATIENT not in sent


def test_model_may_pass_a_week_as_the_date(tmp_path):
    model = ScriptedModel(script=[call("search_doctors", date_text="tuần sau", specialty="da liễu")], seen=[])
    with app_with(tmp_path, model, ModelUp()) as c:
        body = say_model(c, str(uuid.uuid4()), "tuần sau ai rảnh nhỉ").json()
    assert [o["serviceDate"] for o in body["options"]] == ["2026-11-23"]


# ---------- Việc cần làm tiếp ----------
def step(title, status, **extra):
    return {"id": str(uuid.uuid4()), "title": title, "location": "Phòng Siêu âm 1", "status": status, "queueNumber": "V1", "displayNumber": "SA-007", **extra}


def journey(**values) -> FakeDotnet:
    fake = FakeDotnet()
    fake.journey |= values
    return fake


ASK = "giờ tôi phải làm gì"


def test_called_and_unpaid_come_first(chat):
    fake = journey(encounterStatus="WaitingCLS", currentCallText="Đang gọi số SA-007 tại Phòng Siêu âm 1", unpaidClsCount=2, steps=[step("Siêu âm bụng", "Called")])
    body = chat(ASK, fake=fake)
    assert body["intent"] == "NEXT_STEP"
    assert body["reply"].index("SA-007") < body["reply"].index("2 dịch vụ")
    assert [(o["kind"], o["page"]) for o in body["options"]] == [("Page", "CLS_PAYMENTS"), ("Page", "TODAY_JOURNEY")]


def test_waiting_step_says_where_and_which_number(chat):
    body = chat(ASK, fake=journey(encounterStatus="WaitingCLS", steps=[step("Khám ban đầu", "Completed"), step("Siêu âm bụng", "Waiting")]))
    assert all(text in body["reply"] for text in ("Siêu âm bụng", "Phòng Siêu âm 1", "SA-007")) and "Khám ban đầu" not in body["reply"]


def test_waiting_for_results(chat):
    detail = "Đang chờ kết quả: Siêu âm bụng. Khi đủ kết quả, hệ thống tự xếp bạn vào hàng chờ gặp lại bác sĩ."
    assert detail in chat(ASK, fake=journey(encounterStatus="WaitingCLS", steps=[step("Quay lại bác sĩ", "Deferred", detail=detail)]))["reply"]
    done = chat(ASK, fake=journey(encounterStatus="WaitingCLS", steps=[step("Siêu âm bụng", "Completed")]))
    assert "chờ trả kết quả" in done["reply"]


def test_check_in_today(chat):
    fake = journey(steps=[step("Tiếp nhận tại quầy", "Waiting", id="check-in-1", displayNumber=None, queueNumber=None)])
    assert "check-in" in chat(ASK, fake=fake)["reply"]


def test_finished_visit_offers_the_results(chat):
    body = chat(ASK, fake=journey(encounterStatus="Completed", steps=[step("Khám ban đầu", "Completed")]))
    assert "đã xong" in body["reply"] and body["suggestions"] == ["VIEW_VISIT_HISTORY"]


def test_no_visit_today_points_to_payment_then_appointment_then_booking(chat):
    body = chat(ASK)
    assert "21/11/2026" in body["reply"] and "thanh toán" in body["reply"] and "18/11/2026" in body["reply"]
    fake = FakeDotnet()
    fake.only_other_profile = True
    fake.fail = {"/api/clinical/patient/today-journey": 403}  # hồ sơ chưa xác minh: vẫn trả lời theo lịch hẹn
    fake.pending_bookings = []
    empty = chat(ASK, fake=fake)
    assert "chưa có lịch" in empty["reply"] and empty["suggestions"] == ["SEARCH_SLOTS"]


def test_backend_down_does_not_guess(chat):
    body = chat(ASK, fake=FakeDotnet(fail={"/api/clinical/patient/today-journey": 503}))
    assert "chưa lấy được dữ liệu" in body["reply"]


# ---------- Câu tự do: model chỉ chọn công cụ, phần còn lại do code (CB-022) ----------
def test_model_asking_the_date_keeps_the_relative_and_the_price(tmp_path):
    model = ScriptedModel(script=[AIMessage(content="Bạn muốn khám ngày nào?")], seen=[])
    conversation = str(uuid.uuid4())
    with app_with(tmp_path, model, ModelUp()) as c:
        asked = say_model(c, conversation, "đăng ký giúp cho bé Khang, phí dưới 200 nghìn thôi").json()
        body = say_model(c, conversation, "ngày mai").json()
    assert "ngày nào" in asked["reply"] and len(model.seen) == 1
    assert [(o["proposal"]["patientId"], o["proposal"]["fee"]) for o in body["options"]] == [(OTHER_PATIENT, 150000)]


def test_model_can_ask_for_the_next_step(tmp_path):
    fake = ModelUp()
    fake.journey |= {"encounterStatus": "WaitingCLS", "steps": [step("Siêu âm bụng", "Waiting")]}
    model = ScriptedModel(script=[call("get_next_step")], seen=[])
    with app_with(tmp_path, model, fake) as c:
        body = say_model(c, str(uuid.uuid4()), "lấy máu xong rồi, mình qua phòng nào nữa").json()
    assert body["intent"] == "NEXT_STEP" and "Phòng Siêu âm 1" in body["reply"]
