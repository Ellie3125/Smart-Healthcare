"""Notebook Colab (fine-tune bản đang dùng và demo): phần kiểm được không cần GPU hay Internet.

Quan trọng nhất là "context" dùng để fine-tune phải trùng thứ chatbot gửi cho model lúc chạy; lệch thì trọng số học sai đề.
"""

from __future__ import annotations

import json
import re
import shutil
import sys
import types
from contextlib import contextmanager
from datetime import date
from pathlib import Path

import httpx
import pytest
import yaml
from langchain_ollama import ChatOllama

from app.agent.prompt import SYSTEM_PROMPT
from app.agent.tools import build_tools
from app.config_tables import load_tables
from app.slots import match_specialty_name, parse_filters, parse_when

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
    exam = [q for q, _, _ in finetune["DE_KIEM_TRA"] + finetune["DE_CHUC_NANG"]]
    for name in ("scenarios/scenarios.yaml", "safety/safety.yaml"):
        for scenario in yaml.safe_load((ROOT / "tests" / name).read_text(encoding="utf-8"))["scenarios"]:
            exam += [t["say"] for t in scenario["turns"] if t.get("say") and t["expect"].get("route") == "MODEL"]
    assert len(exam) > 40
    assert not {finetune["bo_dau"](q).lower() for q in exam} & learned
    # Đề mới: cũng không được gần trùng (v2 từng có câu đề chỉ khác câu đã học một chữ cái).
    words = {finetune["tu_ngu"](q) for q in learned}
    near = [q for q, _, _ in finetune["DE_KIEM_TRA"] + finetune["DE_CHUC_NANG"] if any(finetune["gan_trung"](finetune["tu_ngu"](q), w) for w in words)]
    assert not near


def test_validation_uses_sentence_patterns_that_are_not_trained(finetune):
    for group, held_out in finetune["MAU_VAL"].items():
        assert held_out and not set(held_out) & set(finetune["MAU_HOC"][group]), group


def test_dates_and_specialties_in_the_data_are_readable_by_the_chatbot(finetune):
    today, tables = date(2026, 12, 29), load_tables(ROOT / "config")
    exam = [args for _, _, args in finetune["DE_KIEM_TRA"] + finetune["DE_CHUC_NANG"]]
    dates = finetune["NGAY"] + finetune["KHOANG"] + [v for args in exam for k, v in args.items() if k.endswith("date_text")]
    names = finetune["KHOA"] + [args["specialty"] for args in exam if "specialty" in args]
    for text in {t for d in dates for t in (d, finetune["bo_dau"](d))}:
        assert parse_when(text, today), text
    for text in {t for n in names for t in (n, finetune["bo_dau"](n))}:
        assert match_specialty_name(tables, text) or match_specialty_name(tables, f"khoa {text}"), text
    for text in {t for p in finetune["GIOI_HAN_PHI"] for t in (p, finetune["bo_dau"](p))}:
        assert parse_filters(text).get("max_fee"), text


def test_price_and_relative_stay_out_of_the_tool_arguments(finetune):
    """Hai thứ này do code đọc từ câu gốc (contract §5.3); model chép vào ngày hoặc khoa là tìm sai."""
    outside = finetune["GIOI_HAN_PHI"] + finetune["NGUOI_NHA"]
    outside += [finetune["bo_dau"](t) for t in outside]
    values = [str(v) for talk in finetune["DU_LIEU"] for m in talk for c in m.get("tool_calls", []) for v in c["arguments"].values()]
    assert len(values) > 1000 and not [v for v in values if any(t in v for t in outside)]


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
    code = cells(FINETUNE)["scoring"].split("DE = {")[0].replace("from unsloth import FastLanguageModel", "")
    ns = {"json": json, "re": re, "bo_dau": lambda s: s}
    exec(code, ns)  # noqa: S102
    name, args = ns["doc_goi"]('<tool_call>\n{"name": "search_doctors", "arguments": {"date_text": "Ngày mai", "specialty": "khoa nhi"}}\n</tool_call>')
    assert ns["cham"](name, args, "search_doctors", {"date_text": "ngày mai", "specialty": "nhi"}) == (True, True)
    assert ns["cham"](name, args, "search_doctors", {"date_text": "ngày mai"}) == (True, False)
    assert ns["doc_goi"]("Mình chỉ hỗ trợ lịch khám.") == (None, {})
    assert ns["doc_goi"]('<tool_call>\n{"name": ') == ("LỖI", {})


class FakeColab:
    """Các thư viện chỉ có trên Colab. Model giả: tắt LoRA thì luôn trả lời bằng lời, bật LoRA thì trả đúng hết đề."""

    def __init__(self, monkeypatch, finetune, folder: Path):
        self.exam = {q: (tool, args) for key in ("DE_KIEM_TRA", "DE_CHUC_NANG", "DE_CU") for q, tool, args in finetune[key]}
        self.asked: list[str] = []
        self.events: list[str] = []
        self.lora = True
        self.ns = {**finetune, "Path": Path, "shutil": shutil, "THU_MUC": str(folder), "THU_MUC_CU": str(folder.parent / "khong-co"),
                   "drive": types.SimpleNamespace(flush_and_unmount=lambda: self.events.append("drive"))}
        folder.mkdir(exist_ok=True)
        fast = types.SimpleNamespace(for_inference=lambda m: None, for_training=lambda m: None, get_peft_model=lambda m, **_: m, from_pretrained=self.load)
        chart = types.SimpleNamespace(**{n: lambda *a, **k: None for n in ("figure", "plot", "yscale", "xlabel", "ylabel", "legend", "grid", "savefig", "show")})
        modules = {"unsloth": types.SimpleNamespace(FastLanguageModel=fast), "matplotlib": types.SimpleNamespace(pyplot=chart), "matplotlib.pyplot": chart,
                   "torch": types.SimpleNamespace(cuda=types.SimpleNamespace(empty_cache=lambda: None))}
        for name, module in modules.items():
            monkeypatch.setitem(sys.modules, name, module)

    def load(self, model_name, **_):
        self.events.append(f"load {Path(model_name).name}")
        if not model_name.startswith("unsloth/") and not Path(model_name).exists():
            raise FileNotFoundError(model_name)
        return self, self

    # Tokenizer
    def __call__(self, text, return_tensors=None):
        self.question = text.split("<|im_start|>user\n")[-1].split("<|im_end|>")[0]
        return FakeInputs(input_ids=types.SimpleNamespace(shape=(1, 0)))

    def decode(self, answer):
        return answer[0] + "<|im_end|>"

    # Model
    def generate(self, **_):
        self.asked.append(self.question)
        tool, args = self.exam[self.question]
        right = self.lora and tool
        return [[f'<tool_call>\n{json.dumps({"name": tool, "arguments": args}, ensure_ascii=False)}\n</tool_call>' if right else "Xin chào"]]

    @contextmanager
    def disable_adapter(self):
        self.lora = False
        yield
        self.lora = True

    def trained(self):
        """Như vừa học xong: có LoRA, nhật ký và một mốc học dở."""
        folder = Path(self.ns["THU_MUC"])
        (folder / "lora").mkdir()
        (folder / "checkpoints" / "checkpoint-50").mkdir(parents=True)
        (folder / "nhat_ky_hoc.json").write_text('[{"step": 10, "loss": 1.0}, {"step": 50, "eval_loss": 0.1}]', encoding="utf-8")


class FakeInputs(dict):
    def to(self, _):
        return self


def test_weights_are_saved_right_after_training_and_before_any_scoring():
    order = list(cells(FINETUNE))
    assert order.index("save-weights") == order.index("train") + 1
    before = "\n".join(cells(FINETUNE)[i] for i in order[: order.index("save-weights") + 1])
    assert "cham_diem" not in before and "generate(" not in before and "matplotlib" not in before


def test_scoring_runs_from_the_saved_weights_and_resumes_after_a_reconnect(tmp_path, monkeypatch, finetune, capsys):
    folder = tmp_path / "v3"
    colab = FakeColab(monkeypatch, finetune, folder)
    ns = run(FINETUNE, "folder", **colab.ns)
    assert ns["DA_LUU"] is False
    colab.trained()
    (folder / "model.gguf").write_bytes(b"x")
    (folder / "thong_tin.json").write_text('{"phien_ban": "v3"}', encoding="utf-8")

    # Phiên mới sau khi mất kết nối: không nạp model gốc để học, không đổi tên thư mục, chỉ chấm.
    steps = ("folder", "load", "save-weights", "scoring", "evaluate", "compare-old", "finish")
    ns = run(FINETUNE, *steps, **colab.ns)
    assert ns["DA_LUU"] is True and colab.events == ["load lora", "drive"]
    exam, new = finetune["DE_KIEM_TRA"], finetune["DE_CHUC_NANG"]
    assert ns["SAU"]["dung_tham_so"] == len(exam) and ns["TRUOC"]["dung_tham_so"] == sum(t is None for _, t, _ in exam)
    assert "Không chấm được bản v2" in capsys.readouterr().out
    info = json.loads((folder / "thong_tin.json").read_text(encoding="utf-8"))
    assert info["phien_ban"] == "v3" and info["sau"] == ns["SAU"] and info["loss_validation"] == [[50, 0.1]]
    assert info["chuc_nang_moi"]["v3"]["dung_tham_so"] == len(new)
    saved = json.loads((folder / "ket_qua_cham.json").read_text(encoding="utf-8"))
    assert set(saved) == {"goc", "v3"} and saved["v3"]["de_moi"][0]["tra_loi"].startswith("<tool_call>")
    assert not (folder / "checkpoints").exists() and not list(tmp_path.glob("v3-cu-*"))

    colab.asked.clear()
    run(FINETUNE, *steps, **colab.ns)
    assert not colab.asked, "câu đã chấm thì dùng kết quả đã lưu"


def test_saving_writes_everything_the_demo_needs_without_scores(tmp_path, monkeypatch, finetune):
    folder = tmp_path / "v3"
    colab = FakeColab(monkeypatch, finetune, folder)
    export = tmp_path / "content" / "xuat_gguf"
    export.mkdir(parents=True)
    colab.save_pretrained_gguf = lambda *a, **k: (export / "m.Q4_K_M.gguf").write_bytes(b"weights")
    ns = run(FINETUNE, "folder", **colab.ns)
    code = cells(FINETUNE)["save-weights"].replace('Path("/content")', "CONTENT")
    ns |= {"FastLanguageModel": sys.modules["unsloth"].FastLanguageModel, "model": colab, "trainer": None, "tokenizer": colab, "CONTENT": tmp_path / "content"}
    exec(compile(code, "save-weights", "exec"), ns)  # noqa: S102
    assert (folder / "model.gguf").read_bytes() == b"weights" and ns["DA_LUU"] is True
    assert (folder / "Modelfile").exists() and json.loads((folder / "khuon_mau.json").read_text(encoding="utf-8"))["tools"] == finetune["TOOLS"]
    assert "sau" not in json.loads((folder / "thong_tin.json").read_text(encoding="utf-8"))
    assert "model" not in ns  # GPU được giải phóng cho bước chấm


def test_results_of_an_older_run_are_kept_aside_not_resumed(tmp_path, monkeypatch, finetune):
    folder = tmp_path / "v3"
    colab = FakeColab(monkeypatch, finetune, folder)
    colab.trained()  # lần học trước, chưa có dấu vân tay
    (folder / "model.gguf").write_bytes(b"old")
    ns = run(FINETUNE, "folder", **colab.ns)
    [old] = tmp_path.glob("v3-cu-*")
    assert (old / "model.gguf").read_bytes() == b"old" and (old / "lora").exists()
    assert ns["DA_LUU"] is False and [p.name for p in folder.iterdir()] == ["dau_van_tay.txt"]

    colab.trained()  # mất kết nối giữa chừng lần học này: giữ mốc để học tiếp
    run(FINETUNE, "folder", **colab.ns)
    assert (folder / "checkpoints").exists() and len(list(tmp_path.glob("v3-cu-*"))) == 1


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
