"""Notebook Colab (fine-tune bản đang dùng và demo): phần kiểm được không cần GPU hay Internet.

Quan trọng nhất là "context" dùng để fine-tune phải trùng thứ chatbot gửi cho model lúc chạy; lệch thì trọng số học sai đề.
"""

from __future__ import annotations

import json
import re
import sys
import types
from datetime import date
from pathlib import Path

import httpx
import pytest
import yaml
from langchain_ollama import ChatOllama

from app.agent.prompt import SYSTEM_PROMPT
from app.agent.tools import build_tools
from app.config_tables import load_tables
from app.slots import match_specialty_name, parse_date

ROOT = Path(__file__).resolve().parents[2]
FINETUNE = ROOT / "ollama" / "colab_finetune_v3.ipynb"  # bản mới nhất; colab_finetune.ipynb (v2) giữ lại để tra cứu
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


@pytest.mark.parametrize("path", sorted((ROOT / "ollama").glob("*.ipynb")), ids=lambda p: p.name)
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
    for talk in finetune["DU_LIEU"] + finetune["DU_LIEU_VAL"]:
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
    learned = {finetune["bo_dau"](m["content"]).lower() for talk in finetune["DU_LIEU"] + finetune["DU_LIEU_VAL"] for m in talk if m["role"] == "user"}
    exam = [q for q, _, _ in finetune["DE_KIEM_TRA"]]
    for name in ("scenarios/scenarios.yaml", "safety/safety.yaml"):
        for scenario in yaml.safe_load((ROOT / "tests" / name).read_text(encoding="utf-8"))["scenarios"]:
            exam += [t["say"] for t in scenario["turns"] if t.get("say") and t["expect"].get("route") == "MODEL"]
    assert len(exam) > 40
    assert not {finetune["bo_dau"](q).lower() for q in exam} & learned
    # Đề mới: cũng không được gần trùng (v2 từng có câu đề chỉ khác câu đã học một chữ cái).
    words = {finetune["tu_ngu"](q) for q in learned}
    near = [q for q, _, _ in finetune["DE_KIEM_TRA"] if any(finetune["gan_trung"](finetune["tu_ngu"](q), w) for w in words)]
    assert not near


def test_validation_uses_sentence_patterns_that_are_not_trained(finetune):
    for group, held_out in finetune["MAU_VAL"].items():
        assert held_out and not set(held_out) & set(finetune["MAU_HOC"][group]), group


def test_dates_and_specialties_in_the_data_are_readable_by_the_chatbot(finetune):
    today, tables = date(2026, 12, 29), load_tables(ROOT / "config")
    exam = [args for _, _, args in finetune["DE_KIEM_TRA"]]
    dates = finetune["NGAY"] + [v for args in exam for k, v in args.items() if k.endswith("date_text")]
    names = finetune["KHOA"] + [args["specialty"] for args in exam if "specialty" in args]
    for text in {t for d in dates for t in (d, finetune["bo_dau"](d))}:
        assert parse_date(text, today), text
    for text in {t for n in names for t in (n, finetune["bo_dau"](n))}:
        assert match_specialty_name(tables, text) or match_specialty_name(tables, f"khoa {text}"), text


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
    code = cells(FINETUNE)["eval-base"].split("DE = {")[0]
    ns = {"json": json, "re": re, "bo_dau": lambda s: s}
    exec(code, ns)  # noqa: S102
    name, args = ns["doc_goi"]('<tool_call>\n{"name": "search_doctors", "arguments": {"date_text": "Ngày mai", "specialty": "khoa nhi"}}\n</tool_call>')
    assert ns["cham"](name, args, "search_doctors", {"date_text": "ngày mai", "specialty": "nhi"}) == (True, True)
    assert ns["cham"](name, args, "search_doctors", {"date_text": "ngày mai"}) == (True, False)
    assert ns["doc_goi"]("Mình chỉ hỗ trợ lịch khám.") == (None, {})
    assert ns["doc_goi"]('<tool_call>\n{"name": ') == ("LỖI", {})


def test_scores_are_saved_per_sentence_and_reused_after_a_reconnect(tmp_path, monkeypatch, finetune, capsys):
    """Chạy các ô chấm điểm với model giả: bản gốc luôn trả lời bằng lời, bản mới trả đúng hết, bản cũ không có thư mục."""
    exam = {q: (tool, args) for key in ("DE_KIEM_TRA", "DE_CU") for q, tool, args in finetune[key]}
    asked: list[str] = []

    class Inputs(dict):
        def to(self, _):
            return self

    class Tokenizer:
        def __call__(self, text, return_tensors=None):
            self.question = text.split("<|im_start|>user\n")[-1].split("<|im_end|>")[0]
            return Inputs(input_ids=types.SimpleNamespace(shape=(1, 0)))

        def decode(self, answer):
            return answer[0] + "<|im_end|>"

    class Model:
        def __init__(self, right):
            self.right = right

        def generate(self, **_):
            asked.append(tokenizer.question)
            tool, args = exam[tokenizer.question]
            return [["Xin chào" if not (self.right and tool) else f'<tool_call>\n{json.dumps({"name": tool, "arguments": args}, ensure_ascii=False)}\n</tool_call>']]

    tokenizer = Tokenizer()
    monkeypatch.setitem(sys.modules, "torch", types.SimpleNamespace(cuda=types.SimpleNamespace(empty_cache=lambda: None)))
    fake = types.SimpleNamespace(for_inference=lambda m: None)
    ns = {**finetune, "Path": Path, "THU_MUC": str(tmp_path), "THU_MUC_CU": str(tmp_path / "khong-co"), "tokenizer": tokenizer, "FastLanguageModel": fake}
    ns = run(FINETUNE, "eval-base", **ns, model=Model(right=False))
    ns = run(FINETUNE, "eval-after", "compare-old", **{**ns, "model": Model(right=True)})

    total = len(finetune["DE_KIEM_TRA"])
    assert ns["SAU"]["dung_tham_so"] == total and ns["TRUOC"]["dung_tham_so"] == sum(t is None for _, t, _ in finetune["DE_KIEM_TRA"])
    assert "Không chấm được bản v2" in capsys.readouterr().out
    saved = json.loads((tmp_path / "ket_qua_cham.json").read_text(encoding="utf-8"))
    assert set(saved) == {"goc", "v3"} and saved["v3"]["de_moi"][0]["tra_loi"].startswith("<tool_call>")

    asked.clear()
    run(FINETUNE, "eval-base", **{**ns, "model": Model(right=False)})
    assert not asked, "chạy lại sau khi mất kết nối thì dùng kết quả đã lưu"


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
