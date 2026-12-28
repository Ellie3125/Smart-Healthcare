"""Công cụ chỉ đọc qua API thật của dịch vụ, với .NET giả trả JSON đúng hình dạng DTO hiện có trên dev."""

from __future__ import annotations

import uuid

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.settings import Settings
from tests.conftest import CONFIG_DIR
from tests.fake_dotnet import HEADERS, KEY, NOW, OTHER_PATIENT, PATIENT, TOKEN, USER, FakeDotnet, appointment  # noqa: F401


def client(tmp_path, fake: FakeDotnet) -> TestClient:
    settings = Settings(chatbot_internal_key=KEY, data_dir=tmp_path, config_dir=CONFIG_DIR, health_cache_seconds=0,
                        ollama_base_url="https://model.example.test", ollama_api_key="k",
                        dotnet_api_base_url="http://api.example.test")
    return TestClient(create_app(settings, transport=httpx.MockTransport(fake), clock=lambda: NOW))


def say(c: TestClient, conversation: str, **content) -> httpx.Response:
    body = {"conversationId": conversation, "userId": USER, "patientId": PATIENT, "messageId": str(uuid.uuid4()), **content}
    return c.post("/v1/turns", json=body, headers=HEADERS)


@pytest.fixture
def conversation():
    return str(uuid.uuid4())


def test_search_asks_for_date_then_lists_doctors_of_that_specialty(tmp_path, conversation):
    fake = FakeDotnet()
    with client(tmp_path, fake) as c:
        ask = say(c, conversation, text="tôi muốn khám da liễu").json()
        found = say(c, conversation, text="thứ sáu này").json()
    assert ask["intent"] == "SEARCH_SLOTS" and "Khoa Da liễu" in ask["reply"] and ask["options"] == []
    assert "20/11/2026" in found["reply"]
    assert [o["kind"] for o in found["options"]] == ["Doctor"]  # chỉ bác sĩ Da liễu còn suất
    label = found["options"][0]["label"]
    assert "BS Trần Thị Da" in label and "còn 12 suất" in label and "150.000 VND" in label
    assert found["options"][0]["serviceDate"] == "2026-11-20"
    assert fake.requests[-1].url.params["serviceDate"] == "2026-11-20"


def test_past_date_is_refused_without_calling_dotnet(tmp_path, conversation):
    fake = FakeDotnet()
    with client(tmp_path, fake) as c:
        response = say(c, conversation, text="đặt lịch ngày 10/11/2026").json()
    assert "đã qua" in response["reply"]
    assert fake.requests == []


def test_my_appointments_only_upcoming_active_of_this_patient(tmp_path, conversation):
    with client(tmp_path, FakeDotnet()) as c:
        response = say(c, conversation, suggestion="VIEW_APPOINTMENTS").json()
    labels = [o["label"] for o in response["options"]]
    assert [label.split(" – ")[0] for label in labels] == ["LH261118-AAAA0002", "LH261120-AAAA0001"]  # gần nhất trước
    assert "đã check-in" in labels[0]
    assert all("BBBB" not in label for label in labels)


def test_ticket_shows_number_status_and_checkin_deadline(tmp_path, conversation):
    with client(tmp_path, FakeDotnet()) as c:
        reply = say(c, conversation, text="cho tôi xem vé").json()["reply"]
    assert "LH261120-AAAA0001" in reply and "check-in trước 11:00 20/11" in reply
    assert "Số thứ tự khám được cấp khi tiếp tân check-in" in reply
    assert "BBBB" not in reply


def test_exam_payment_combines_appointments_pending_booking_and_refund(tmp_path, conversation):
    with client(tmp_path, FakeDotnet()) as c:
        reply = say(c, conversation, suggestion="VIEW_EXAM_PAYMENT").json()["reply"]
    assert "LH261120-AAAA0001 ngày 20/11/2026: đã thanh toán phí khám 150.000 VND" in reply
    assert "Lượt đặt lịch ngày 21/11/2026: đang chờ thanh toán, giữ chỗ tới 09:05 17/11" in reply
    assert "Hoàn phí khám 150.000 VND: đã duyệt, nhận tiền mặt tại quầy tiếp tân" in reply
    assert reply.count("Lượt đặt lịch") == 1  # không lấy lượt của hồ sơ khác


def test_visit_history_is_summary_only_for_this_profile(tmp_path, conversation):
    fake = FakeDotnet()
    with client(tmp_path, fake) as c:
        response = say(c, conversation, text="xem lịch sử khám của tôi").json()
    reply = response["reply"]
    assert response["intent"] == "VIEW_VISIT_HISTORY"
    assert "10/11/2026: BS Nguyễn Văn A, Khoa Nội, đã khám xong, có đơn thuốc." in reply
    assert "02/10/2026: BS Trần Thị Da, Khoa Da liễu, đang chờ kết quả cận lâm sàng." in reply
    assert reply.index("10/11/2026") < reply.index("02/10/2026")  # mới nhất trước
    # Chỉ lần khám đã công bố mới có nút xem kết quả; web tự đọc nội dung bằng Id này.
    assert [(o["kind"], o["encounterId"] is not None, o["label"]) for o in response["options"]] == [
        ("Encounter", True, "10/11/2026 – BS Nguyễn Văn A – Khoa Nội")]
    # Chỉ tóm tắt: không nhắc chẩn đoán, không lộ mã nội bộ.
    assert "Viêm họng" not in str(response) and "PK-" not in str(response)
    assert [r.url.path for r in fake.requests] == ["/api/documents/patient/encounters"]


def test_results_button_and_nothing_published_yet(tmp_path, conversation):
    fake = FakeDotnet()
    fake.encounters = fake.encounters[1:]
    with client(tmp_path, fake) as c:
        response = say(c, conversation, suggestion="VIEW_VISIT_HISTORY").json()
    assert response["options"] == [] and "chưa công bố kết quả" in response["reply"]


def test_visit_history_of_unverified_profile_explains_instead_of_guessing(tmp_path, conversation):
    with client(tmp_path, FakeDotnet(fail={"/api/documents/patient/encounters": 403})) as c:
        response = say(c, conversation, text="lịch sử khám").json()
    assert "chưa được xác minh" in response["reply"]
    assert "Bác sĩ" not in response["reply"]


def test_expired_token_returns_session_expired_and_keeps_conversation(tmp_path, conversation):
    with client(tmp_path, FakeDotnet(fail={"/api/scheduling/patient/appointments": 401})) as c:
        expired = say(c, conversation, suggestion="VIEW_APPOINTMENTS")
        still_there = say(c, conversation, text="xin chào")
    assert (expired.status_code, expired.json()["code"]) == (401, "SessionExpired")
    assert still_there.status_code == 200


@pytest.mark.parametrize("status", [500, 503, 409])
def test_backend_errors_answer_without_guessing(tmp_path, conversation, status):
    with client(tmp_path, FakeDotnet(fail={"/api/scheduling/patient/doctors": status})) as c:
        response = say(c, conversation, text="đặt lịch ngày mai")
    assert response.status_code == 200
    assert "chưa lấy được dữ liệu" in response.json()["reply"]
    assert response.json()["options"] == []


def test_dotnet_timeout_is_handled(tmp_path, conversation):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "model.example.test":
            return httpx.Response(404)
        raise httpx.ReadTimeout("timeout", request=request)

    settings = Settings(chatbot_internal_key=KEY, data_dir=tmp_path, config_dir=CONFIG_DIR, dotnet_api_base_url="http://api.example.test")
    with TestClient(create_app(settings, transport=httpx.MockTransport(handler), clock=lambda: NOW)) as c:
        response = say(c, conversation, suggestion="VIEW_TICKET")
    assert response.status_code == 200 and "chưa lấy được dữ liệu" in response.json()["reply"]


def test_tools_work_while_model_is_down(tmp_path, conversation):
    with client(tmp_path, FakeDotnet()) as c:
        assert c.get("/health").json()["available"] is False
        assert say(c, conversation, suggestion="VIEW_TICKET").status_code == 200
