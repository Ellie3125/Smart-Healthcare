"""Fixture dùng chung của unit test."""

from __future__ import annotations

import uuid

import pytest

from tests.fake_dotnet import FakeDotnet
from tests.unit.test_tools_api import client, say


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
