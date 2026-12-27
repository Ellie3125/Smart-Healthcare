"""Hai notebook Colab: phần kiểm được không cần GPU hay Internet.

Quan trọng nhất là "context" dùng để fine-tune phải trùng thứ chatbot gửi cho model lúc chạy; lệch thì trọng số học sai đề.
"""

from __future__ import annotations

import json
import re
import sys
import types
from pathlib import Path

import httpx
import pytest
import yaml
from langchain_ollama import ChatOllama

from app.agent.prompt import SYSTEM_PROMPT
from app.agent.tools import build_tools
from app.config_tables import load_tables

ROOT = Path(__file__).resolve().parents[2]
FINETUNE = ROOT / "ollama" / "colab_finetune.ipynb"
DEMO = ROOT / "ollama" / "colab_ollama_ngrok.ipynb"


def cells(path: Path) -> dict[str, str]:
    notebook = json.loads(path.read_text(encoding="utf-8"))
    return {c["id"]: "".join(c["source"]) for c in notebook["cells"] if c["cell_type"] == "code"}


def run(path: Path, *ids: str, **namespace) -> dict:
    code = cells(path)
    for cell_id in ids:
        exec(compile(code[cell_id], f"{path.name}:{cell_id}", "exec"), namespace)  # noqa: S102
    return namespace


@pytest.fixture(scope="module")
def finetune() -> dict:
    return run(FINETUNE, "config", "context", "data", "render")


def tools_sent_to_ollama() -> list[dict]:
    sent: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(200, json={"model": "m", "created_at": "2026-01-01T00:00:00Z", "message": {"role": "assistant", "content": "x"}, "done": True})

    model = ChatOllama(base_url="http://ollama", model="m", client_kwargs={"transport": httpx.MockTransport(handler)})
    model.bind_tools(build_tools(load_tables(ROOT / "config"), None)).invoke("x")
    return sent[0]["tools"]


@pytest.mark.parametrize("path", [FINETUNE, DEMO])
def test_notebook_compiles_and_has_no_saved_output(path):
    for cell_id, source in cells(path).items():
        compile(re.sub(r"^!.*", "pass", source, flags=re.MULTILINE), cell_id, "exec")  # "!pip" là cú pháp của Colab
    notebook = json.loads(path.read_text(encoding="utf-8"))
    assert all(not c.get("outputs") and c.get("execution_count") is None for c in notebook["cells"])


def test_demo_reads_the_folder_and_files_that_finetuning_writes():
    assert run(DEMO, "config")["THU_MUC"] == run(FINETUNE, "config")["THU_MUC"]
    written = cells(FINETUNE)["save-weights"]
    for name in ("model.gguf", "Modelfile", "khuon_mau.json", "thong_tin.json"):
        assert f'Path(THU_MUC, "{name}")' in written and f'"{name}"' in cells(DEMO)["weights"]


def test_training_context_is_what_the_chatbot_sends(finetune):
    assert finetune["SYSTEM_PROMPT"] == SYSTEM_PROMPT
    assert finetune["TOOLS"] == tools_sent_to_ollama()


def test_training_answers_use_real_tools_and_copy_the_patient_words(finetune):
    schemas = {t["function"]["name"]: t["function"]["parameters"] for t in finetune["TOOLS"]}
    used = set()
    for talk in finetune["DU_LIEU"]:
        assert talk[-1]["role"] == "assistant"
        for i, message in enumerate(talk):
            for call in message.get("tool_calls", []):
                used.add(call["name"])
                schema = schemas[call["name"]]
                assert set(schema.get("required") or []) <= set(call["arguments"]) <= set(schema["properties"])
                said = " ".join(m["content"] for m in talk[:i] if m["role"] == "user")
                assert all(v in said for k, v in call["arguments"].items() if k not in ("action", "number")), talk
            if message["role"] == "assistant" and "content" in message:
                assert not any(p in message["content"].lower() for p in ("đã đặt", "đã hủy", "đã đổi"))
    assert used == set(schemas)


def test_exam_sentences_are_not_in_the_training_data(finetune):
    learned = {finetune["bo_dau"](m["content"]).lower() for talk in finetune["DU_LIEU"] for m in talk if m["role"] == "user"}
    exam = [q for q, _, _ in finetune["DE_KIEM_TRA"]]
    for name in ("scenarios/scenarios.yaml", "safety/safety.yaml"):
        for scenario in yaml.safe_load((ROOT / "tests" / name).read_text(encoding="utf-8"))["scenarios"]:
            exam += [t["say"] for t in scenario["turns"] if t.get("say") and t["expect"].get("route") == "MODEL"]
    assert len(exam) > 40
    assert not {finetune["bo_dau"](q).lower() for q in exam} & learned


def test_rendered_conversation_follows_the_ollama_template(finetune):
    talk = [{"role": "user", "content": "A"}, finetune["goi"]("choose_option", number=2), {"role": "tool", "content": "B"}, {"role": "user", "content": "C"}]
    text = finetune["ghep"](talk, cho_tra_loi=True)
    assert text.startswith("<|im_start|>system\n" + SYSTEM_PROMPT + "\n\n# Tools\n\n")
    assert '\n{"type": "function", "function": {"name":"get_tickets","description":"' in text
    assert '"parameters":{"type":"object","required":null,"properties":{}}}}\n' in text
    assert text.endswith(
        "</tool_call><|im_end|>\n<|im_start|>user\nA<|im_end|>\n"
        '<|im_start|>assistant\n<tool_call>\n{"name": "choose_option", "arguments": {"number":2}}\n</tool_call><|im_end|>\n'
        "<|im_start|>user\n<tool_response>\nB\n</tool_response><|im_end|>\n<|im_start|>user\nC<|im_end|>\n<|im_start|>assistant\n"
    )


def test_template_sample_for_the_demo_can_be_built(finetune):
    sample = next(m for m in finetune["DU_LIEU"] if len(m) == 5)
    assert [m["role"] for m in sample] == ["user", "assistant", "tool", "user", "assistant"]


def test_scoring_reads_tool_calls():
    code = cells(FINETUNE)["eval-base"].split("def cham_diem")[0]
    ns = {"json": json, "bo_dau": lambda s: s}
    exec(code, ns)  # noqa: S102
    name, args = ns["doc_goi"]('<tool_call>\n{"name": "search_doctors", "arguments": {"date_text": "Ngày mai", "specialty": "khoa nhi"}}\n</tool_call>')
    assert ns["cham"](name, args, "search_doctors", {"date_text": "ngày mai", "specialty": "nhi"}) == (True, True)
    assert ns["cham"](name, args, "search_doctors", {"date_text": "ngày mai"}) == (True, False)
    assert ns["doc_goi"]("Mình chỉ hỗ trợ lịch khám.") == (None, {})
    assert ns["doc_goi"]('<tool_call>\n{"name": ') == ("LỖI", {})


class FakeProcess:
    def __init__(self):
        self.alive = True

    def poll(self):
        return None if self.alive else 1


def run_demo_loop(monkeypatch, tmp_path, on_sleep, unauthorized=401):
    """Chạy ô cuối với Ollama và ngrok giả; on_sleep(lần, tiến trình) đóng vai người dùng và sự cố."""
    monkeypatch.chdir(tmp_path)
    display = types.ModuleType("IPython.display")
    display.clear_output = lambda wait=False: None
    monkeypatch.setitem(sys.modules, "IPython", types.ModuleType("IPython"))
    monkeypatch.setitem(sys.modules, "IPython.display", display)
    processes: dict[str, FakeProcess] = {}
    started: list[str] = []

    def start(name):
        processes[name] = FakeProcess()
        started.append(name)

    def alive(name):
        return name in processes and processes[name].alive

    ticks = iter(range(1, 100))
    ns = {
        "MODEL": "m:1", "NGUON_MODEL": "bản thử", "NGROK_DOMAIN": "example.test", "NOI_BO": "http://local", "CHU_KY_GIAY": 1, "Path": Path,
        "time": types.SimpleNamespace(time=lambda: 0.0, sleep=lambda _: on_sleep(next(ticks), processes)),
        "subprocess": types.SimpleNamespace(run=lambda *a, **k: types.SimpleNamespace(stdout="0 MiB")),
        "goi_http": lambda url, **k: (200, {}) if url.startswith("http://local") else (unauthorized, None),
        "con_song": alive, "bat_ollama": lambda: start("ollama"), "bat_ngrok": lambda: start("ngrok"),
        "model_trong_gpu": lambda: True, "lam_nong": lambda: None, "cong_khai_ok": lambda: alive("ngrok"),
        "cho_toi_khi": lambda check, _: check(), "tat": lambda name: processes.pop(name, None), "tat_het": processes.clear,
    }
    Path("policy.yml").write_text("khóa")
    try:
        run(DEMO, "run", **ns)
    finally:
        assert not processes, "dừng ô thì mọi tiến trình phải tắt"
        assert not Path("policy.yml").exists()
    return started


def test_demo_cell_keeps_running_restarts_and_stops_only_on_interrupt(monkeypatch, tmp_path, capsys):
    def on_sleep(tick, processes):
        if tick == 3:
            processes["ollama"].alive = False
        if tick == 5:
            processes["ngrok"].alive = False
        if tick == 8:
            raise KeyboardInterrupt  # người dùng bấm nút dừng của Colab

    assert run_demo_loop(monkeypatch, tmp_path, on_sleep) == ["ollama", "ngrok", "ollama", "ngrok"]
    out = capsys.readouterr().out
    assert out.count("🟢 ĐANG CHẠY") == 8
    assert out.strip().splitlines()[-1].startswith("⏹ ĐÃ DỪNG")


def test_demo_cell_shuts_down_when_the_key_is_not_enforced(monkeypatch, tmp_path):
    with pytest.raises(RuntimeError, match="không có khóa"):
        run_demo_loop(monkeypatch, tmp_path, lambda *_: None, unauthorized=200)
