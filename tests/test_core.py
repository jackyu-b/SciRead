"""Core unit & integration tests (no network or GUI required)."""

from __future__ import annotations

import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import openai
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "scripts"))

from generate_sample_pdf import generate_stem_dual_column_pdf
from sciread.cache import CacheEntry, TranslationCache
from sciread.config import (
    ApiProfile,
    AppConfig,
    ReaderState,
    load_config,
    load_state,
    save_config,
    save_state,
)
from sciread.paths import get_katex_dir
from sciread.pdf_service import PdfDocumentService, _join_block_lines, compute_doc_fingerprint
from sciread.prompts import build_prompt_hash, get_system_prompt
from sciread.renderer import build_reader_shell_html, markdown_to_html_fragment
from sciread.translator import (
    TranslationError,
    build_messages,
    strip_thinking_and_wrapper,
    translate_page,
)


@pytest.fixture
def sample_pdf(tmp_path: Path) -> Path:
    return generate_stem_dual_column_pdf(tmp_path / "stem_sample.pdf")


# ------------------------------------------------------------------ Config & State
def test_config_roundtrip_and_extra_body(tmp_path: Path) -> None:
    cfg_path = tmp_path / "config.yaml"
    cfg = AppConfig(
        active_profile_id="p2",
        profiles=[
            ApiProfile(
                id="p1",
                name="DeepSeek",
                base_url="https://api.deepseek.com/v1",
                api_key="sk-test-1",
                model="deepseek-chat",
                supports_vision=False,
                extra_body={"enable_thinking": False},
            ),
            ApiProfile(
                id="p2",
                name="VisionModel",
                base_url="https://example.com/v1",
                api_key="sk-test-2",
                model="vision-1",
                supports_vision=True,
                image_dpi=180,
                image_format="png",
            ),
        ],
    )
    save_config(cfg, cfg_path)
    loaded = load_config(cfg_path)
    assert loaded.active_profile_id == "p2"
    assert loaded.get_active_profile().supports_vision is True
    assert loaded.get_active_profile().image_format == "png"
    assert loaded.get_profile("p1").extra_body == {"enable_thinking": False}
    assert loaded.get_profile("p1").model_cache_key != loaded.get_profile("p2").model_cache_key


def test_reader_state_progress_and_recents(tmp_path: Path) -> None:
    st_path = tmp_path / "state.json"
    st = ReaderState()
    st.record_progress("hashA", 4, "/papers/a.pdf", "text")
    st.record_progress("hashB", 12, "/papers/b.pdf", "vision")
    st.record_progress("hashA", 7, "/papers/a.pdf", "text")
    save_state(st, st_path)

    loaded = load_state(st_path)
    assert loaded.get_saved_page("hashA") == 7
    assert loaded.get_saved_page("hashB") == 12
    assert loaded.recent_files[0] == "/papers/a.pdf"
    assert len(loaded.recent_files) == 2


# ------------------------------------------------------------------ Cache
def test_cache_separates_doc_page_mode_model_prompt(tmp_path: Path) -> None:
    cache = TranslationCache(tmp_path / "cache.sqlite3")
    try:
        cache.put(
            CacheEntry(
                doc_hash="doc1",
                page_index=0,
                mode="text",
                model_key="m1",
                prompt_hash="ph1",
                model_name="deepseek-chat",
                markdown_text="译文A-文本-模型1",
                prompt_tokens=100,
                completion_tokens=200,
                elapsed_ms=1200,
            )
        )
        cache.put(
            CacheEntry(
                doc_hash="doc1",
                page_index=0,
                mode="vision",
                model_key="m2",
                prompt_hash="ph2",
                model_name="gpt-4o-mini",
                markdown_text="译文A-视觉-模型2",
                prompt_tokens=500,
                completion_tokens=220,
                elapsed_ms=2500,
            )
        )

        assert cache.get("doc1", 0, "text", "m1", "ph1").markdown_text == "译文A-文本-模型1"
        assert cache.get("doc1", 0, "vision", "m2", "ph2").markdown_text == "译文A-视觉-模型2"
        assert cache.get("doc1", 0, "text", "m2", "ph1") is None
        assert cache.get("doc1", 1, "text", "m1", "ph1") is None
        assert cache.get_any_for_page("doc1", 0, mode="vision").markdown_text == "译文A-视觉-模型2"

        st = cache.stats()
        assert st["entries"] == 2
        assert st["docs"] == 1
        assert st["prompt_tokens"] == 600
        assert st["completion_tokens"] == 420

        assert cache.delete_document("doc1") == 2
        assert cache.stats()["entries"] == 0
    finally:
        cache.close()


# ------------------------------------------------------------------ PDF service
def test_pdf_dual_column_order_and_single_column_extraction(sample_pdf: Path) -> None:
    svc = PdfDocumentService(max_cache_pages=2)
    try:
        doc_hash = svc.open(sample_pdf)
        assert doc_hash == compute_doc_fingerprint(sample_pdf)
        assert svc.page_count == 3
        assert len(svc.toc) == 6

        # Page 1: Full-width title/abstract -> Left col (1. Introduction) -> Right col (2. Thermodynamic)
        p1_text = svc.extract_page_text(0)
        idx_title = p1_text.find("Thermo-Mechanical Coupling")
        idx_abs = p1_text.find("Abstract")
        idx_intro = p1_text.find("1. Introduction")
        idx_eq1 = p1_text.find("div(sigma)")
        idx_thermo = p1_text.find("2. Thermodynamic Framework")
        idx_table = p1_text.find("Table 1.")
        assert 0 <= idx_title < idx_abs < idx_intro < idx_eq1 < idx_thermo < idx_table

        # Page 2: Single-column MHD equations
        p2_text = svc.extract_page_text(1)
        assert "Navier-Stokes" in p2_text
        assert "Maxwell" in p2_text
        assert "Debye length" in p2_text

        # Page 3: 4. Numerical Convergence before References
        p3_text = svc.extract_page_text(2)
        assert p3_text.find("4. Numerical Convergence") < p3_text.find("References")

        # Rendering + bounded LRU cache
        r0 = svc.render_page(0, 1.0, 1.0)
        assert r0.width > 500 and r0.height > 700
        svc.render_page(1, 1.0, 1.0)
        svc.render_page(2, 1.0, 1.0)
        assert svc.cache_stats()["cached_pages"] == 2

        # Vision rendering
        vis = svc.render_page_for_vision(0, dpi=150, max_dim=1400, image_format="jpeg", jpeg_quality=85)
        assert vis.mime_type == "image/jpeg"
        assert max(vis.width, vis.height) <= 1400
        assert vis.data_url.startswith("data:image/jpeg;base64,")
        assert vis.size_bytes > 5000

        # Region copy
        txt_rect = svc.get_text_in_rect(0, (40, 40, 550, 120))
        assert "Thermo-Mechanical" in txt_rect
    finally:
        svc.close()


def test_join_block_lines_dehyphenation() -> None:
    lines = [
        ("In conti-", 10.0),
        ("nuum mechanics, non-", 10.0),
        ("linear effects matter.", 10.0),
    ]
    out = _join_block_lines(lines)
    assert "continuum mechanics," in out
    assert "non-linear effects matter." in out


# ------------------------------------------------------------------ Renderer & KaTeX
def test_markdown_latex_math_protection_and_offline_shell() -> None:
    md = """\
# 第 1 章 柯西应力张量

行内公式 $\\sigma_{ij} = C_{ijkl}\\varepsilon_{kl}$ 且 $a_1 * b_2$ 不应被破坏，价格为 \\$100。

$$
\\nabla \\cdot \\boldsymbol{\\sigma} + \\rho \\mathbf{b} = \\mathbf{0} \\tag{1}
$$

\\begin{align}
\\frac{\\partial u}{\\partial t} &= \\nu \\nabla^2 u
\\end{align}

| 参数 | 数值 | 单位 |
| --- | --- | --- |
| $E$ | 2.4 | $\\mathrm{GPa}$ |

```python
x = "$not_math$"
```

存疑处：[公式待核对: sigma_?]。
"""
    html_frag = markdown_to_html_fragment(md)
    # Underscores and asterisks inside math must NOT be converted to <em> tags
    assert "<em>" not in html_frag
    assert 'class="math-inline"' in html_frag
    assert 'class="math-display"' in html_frag
    assert "\\sigma_{ij} = C_{ijkl}\\varepsilon_{kl}" in html_frag
    assert "\\nabla \\cdot \\boldsymbol{\\sigma}" in html_frag
    assert "\\tag{1}" in html_frag
    assert "\\begin{align}" in html_frag
    assert "<table>" in html_frag
    assert "$not_math$" in html_frag  # code block preserved
    assert 'class="uncertain-badge"' in html_frag

    shell = build_reader_shell_html(theme="dark", font_size=16)
    assert "file://" in shell
    assert "https://" not in shell
    assert "http://" not in shell
    assert (get_katex_dir() / "katex.min.js").exists()
    assert (get_katex_dir() / "katex.min.css").exists()


def test_prompts_and_thinking_stripper() -> None:
    h_text = build_prompt_hash("text", "")
    h_vis = build_prompt_hash("vision", "")
    h_custom = build_prompt_hash("text", "Custom prompt")
    assert len({h_text, h_vis, h_custom}) == 3
    assert "柯西应力张量" in get_system_prompt("")

    raw = "<think>let me analyze this equation</think>\n```markdown\n# 标题\n$$x=1$$\n```"
    assert strip_thinking_and_wrapper(raw, strip_thinking=True) == "# 标题\n$$x=1$$"
    assert "<think>" in strip_thinking_and_wrapper(raw, strip_thinking=False)

    # Incomplete streaming <think> is hidden cleanly
    assert strip_thinking_and_wrapper("<think>reasoning in progress...", True) == ""


# ------------------------------------------------------------------ Translator
def test_translate_page_streaming_and_extra_body() -> None:
    profile = ApiProfile(
        name="Test",
        base_url="https://mock.local/v1",
        api_key="sk-mock",
        model="mock-chat",
        stream=True,
        extra_body={"enable_thinking": False},
    )

    chunks = [
        SimpleNamespace(
            choices=[SimpleNamespace(delta=SimpleNamespace(content="<think>hmm</think>"))],
            usage=None,
        ),
        SimpleNamespace(
            choices=[SimpleNamespace(delta=SimpleNamespace(content="# 结论\n\n"))],
            usage=None,
        ),
        SimpleNamespace(
            choices=[SimpleNamespace(delta=SimpleNamespace(content="应力张量为 $\\sigma$。"))],
            usage=None,
        ),
        SimpleNamespace(
            choices=[],
            usage=SimpleNamespace(prompt_tokens=120, completion_tokens=45),
        ),
    ]

    class FakeStream:
        def __init__(self, items):
            self._items = items
            self.closed = False

        def __iter__(self):
            return iter(self._items)

        def close(self):
            self.closed = True

    fake_stream = FakeStream(chunks)
    captured_kwargs = {}

    def fake_create(**kwargs):
        captured_kwargs.update(kwargs)
        return fake_stream

    fake_client = MagicMock()
    fake_client.chat.completions.create.side_effect = fake_create

    emitted = []
    with patch("sciread.translator._build_client", return_value=fake_client):
        res = translate_page(
            profile,
            "text",
            source_text="Conclusion. Stress tensor is sigma.",
            on_chunk=emitted.append,
        )

    assert captured_kwargs["extra_body"] == {"enable_thinking": False}
    assert captured_kwargs["stream"] is True
    assert res.markdown_text == "# 结论\n\n应力张量为 $\\sigma$。"
    assert res.prompt_tokens == 120
    assert res.completion_tokens == 45
    assert fake_stream.closed is True


def test_translate_page_vision_payload_and_capability_guard() -> None:
    non_vision = ApiProfile(
        name="TextOnly",
        base_url="https://mock.local/v1",
        api_key="sk-mock",
        model="text-only",
        supports_vision=False,
    )
    with pytest.raises(TranslationError) as exc_info:
        translate_page(non_vision, "vision", image_data_url="data:image/jpeg;base64,abc")
    assert exc_info.value.kind == "vision_unsupported"

    msgs = build_messages("vision", image_data_url="data:image/jpeg;base64,XYZ")
    assert msgs[1]["content"][1]["type"] == "image_url"
    assert msgs[1]["content"][1]["image_url"]["url"].startswith("data:image/jpeg;base64,")


def test_translate_page_cancellation_and_retry() -> None:
    profile = ApiProfile(
        name="Test",
        base_url="https://mock.local/v1",
        api_key="sk-mock",
        model="mock-chat",
        stream=False,
        max_retries=2,
    )
    cancel_evt = threading.Event()
    cancel_evt.set()
    with pytest.raises(TranslationError) as exc_info:
        translate_page(profile, "text", source_text="hello", cancel_event=cancel_evt)
    assert exc_info.value.kind == "cancelled"

    # Simulate transient 429 then success
    calls = {"n": 0}
    fake_client = MagicMock()

    def flaky_create(**_kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            req = MagicMock()
            resp = MagicMock(status_code=429, headers={})
            raise openai.RateLimitError("rate limited", response=resp, body={})
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content="译文成功"))],
            usage=SimpleNamespace(prompt_tokens=10, completion_tokens=5),
        )

    fake_client.chat.completions.create.side_effect = flaky_create
    with patch("sciread.translator._build_client", return_value=fake_client), patch("sciread.translator.time.sleep"):
        res = translate_page(profile, "text", source_text="test")
    assert calls["n"] == 2
    assert res.markdown_text == "译文成功"
