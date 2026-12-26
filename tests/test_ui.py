"""UI tests for MainWindow (skipped cleanly if QtWebEngine shared libs are unavailable)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "scripts"))

try:
    from PySide6.QtWebEngineWidgets import QWebEngineView  # noqa: F401
    WEBENGINE_OK = True
    WEBENGINE_ERR = ""
except Exception as exc:
    WEBENGINE_OK = False
    WEBENGINE_ERR = str(exc)

pytestmark = pytest.mark.skipif(not WEBENGINE_OK, reason=f"QtWebEngine unavailable: {WEBENGINE_ERR}")


def test_main_window_dual_pane_cache_and_stale_guard(qtbot, tmp_path: Path, monkeypatch) -> None:
    from generate_sample_pdf import generate_stem_dual_column_pdf
    from sciread.cache import CacheEntry
    from sciread.prompts import build_prompt_hash
    from sciread.translator import TranslationResult
    from sciread.ui.main_window import MainWindow

    monkeypatch.setenv("SCIREAD_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("SCIREAD_CONFIG", str(tmp_path / "config.yaml"))

    pdf_path = generate_stem_dual_column_pdf(tmp_path / "paper.pdf")
    win = MainWindow(initial_pdf=pdf_path)
    qtbot.addWidget(win)
    win.show()

    assert win._pdf.is_open
    assert win._pdf.page_count == 3
    assert win._current_page == 0

    # Pre-populate cache for page 1 (index 0) and confirm instant cache hit
    prof = win._config.get_active_profile()
    ph = build_prompt_hash("text", win._config.preferences.custom_system_prompt)
    win._cache.put(
        CacheEntry(
            doc_hash=win._pdf.doc_hash,
            page_index=0,
            mode="text",
            model_key=prof.model_cache_key,
            prompt_hash=ph,
            model_name=prof.model,
            markdown_text="# 缓存测试\n\n$$\\sigma = E\\varepsilon$$",
        )
    )
    win.go_to_page(0, force_reload=True)
    assert "缓存测试" in win._trans_viewer.current_markdown

    # Navigate to page 2 and ensure stale result from old request_id is ignored
    win.go_to_page(1)
    assert win._current_page == 1
    win._active_translate_id = 42
    win._on_translate_finished(
        41,
        TranslationResult(markdown_text="STALE RESULT", model_name="old"),
        100,
    )
    assert "STALE RESULT" not in win._trans_viewer.current_markdown

    # Toggle mode & theme
    win._toggle_mode()
    assert win._current_mode == "vision"
    win._toggle_theme()
    assert win._config.preferences.theme == "dark"

    win.close()
    assert os.path.exists(tmp_path / "data" / "state.json")
