"""Offline QWebEngineView wrapper for Markdown + KaTeX translation rendering."""

from __future__ import annotations

from PySide6.QtCore import QEvent, Qt, QUrl, Signal
from PySide6.QtGui import QDesktopServices, QGuiApplication, QWheelEvent
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineSettings
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QMenu, QVBoxLayout, QWidget

from sciread.paths import get_katex_dir
from sciread.renderer import build_reader_shell_html, js_call, markdown_to_html_fragment


class _OfflinePage(QWebEnginePage):
    """Prevents unexpected external navigation; opens clicked http links in system browser."""

    def acceptNavigationRequest(self, url: QUrl, nav_type, is_main_frame: bool) -> bool:  # noqa: N802
        scheme = url.scheme().lower()
        if scheme in ("file", "about", "data"):
            return True
        if nav_type == QWebEnginePage.NavigationType.NavigationTypeLinkClicked and scheme in ("http", "https"):
            QDesktopServices.openUrl(url)
            return False
        return False


class TranslationViewer(QWidget):
    """Dual-pane right-side viewer using bundled KaTeX + Markdown over QWebEngineView."""

    fontSizeStepRequested = Signal(int)  # +1 or -1
    copyMarkdownRequested = Signal()

    def __init__(self, *, theme: str = "light", font_size: int = 15, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._theme = theme
        self._font_size = font_size
        self._ready = False
        self._shut_down = False
        self._pending_js: list[str] = []
        self._current_markdown: str = ""

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)

        self._view = QWebEngineView(self)
        self._page = _OfflinePage(self._view)
        self._view.setPage(self._page)

        settings = self._view.settings()
        settings.setAttribute(QWebEngineSettings.WebAttribute.JavascriptEnabled, True)
        settings.setAttribute(QWebEngineSettings.WebAttribute.LocalContentCanAccessFileUrls, True)
        settings.setAttribute(QWebEngineSettings.WebAttribute.LocalContentCanAccessRemoteUrls, False)
        settings.setAttribute(QWebEngineSettings.WebAttribute.ErrorPageEnabled, False)

        self._view.setContextMenuPolicy(Qt.ContextMenuPolicy.CustomContextMenu)
        self._view.customContextMenuRequested.connect(self._show_context_menu)
        self._view.loadFinished.connect(self._on_load_finished)
        self._view.installEventFilter(self)

        layout.addWidget(self._view)
        self._load_shell()

    def _load_shell(self) -> None:
        self._ready = False
        html_str = build_reader_shell_html(theme=self._theme, font_size=self._font_size)
        base_url = QUrl.fromLocalFile(str(get_katex_dir().resolve()) + "/")
        self._view.setHtml(html_str, base_url)

    def _on_load_finished(self, ok: bool) -> None:
        self._ready = True
        if not ok:
            return
        pending, self._pending_js = self._pending_js, []
        for script in pending:
            self._page.runJavaScript(script)

    def _run_js(self, script: str) -> None:
        if self._shut_down or self._page is None:
            return
        if self._ready:
            self._page.runJavaScript(script)
        else:
            # Keep bounded queue so rapid streaming before ready keeps latest state
            if len(self._pending_js) > 30:
                self._pending_js = self._pending_js[-15:]
            self._pending_js.append(script)

    def eventFilter(self, obj, event) -> bool:  # noqa: N802
        if obj is self._view and event.type() == QEvent.Type.Wheel:
            if isinstance(event, QWheelEvent) and (event.modifiers() & Qt.KeyboardModifier.ControlModifier):
                dy = event.angleDelta().y()
                if dy > 0:
                    self.fontSizeStepRequested.emit(1)
                elif dy < 0:
                    self.fontSizeStepRequested.emit(-1)
                return True
        return super().eventFilter(obj, event)

    def _show_context_menu(self, pos) -> None:
        menu = QMenu(self)
        act_copy_sel = menu.addAction("复制选中文本")
        act_copy_md = menu.addAction("复制完整译文 (Markdown)")
        menu.addSeparator()
        act_inc = menu.addAction("增大译文字号 (Ctrl+滚轮↑)")
        act_dec = menu.addAction("减小译文字号 (Ctrl+滚轮↓)")

        chosen = menu.exec(self._view.mapToGlobal(pos))
        if chosen == act_copy_sel:
            self._page.triggerAction(QWebEnginePage.WebAction.Copy)
        elif chosen == act_copy_md:
            self.copy_markdown_to_clipboard()
        elif chosen == act_inc:
            self.fontSizeStepRequested.emit(1)
        elif chosen == act_dec:
            self.fontSizeStepRequested.emit(-1)

    @property
    def current_markdown(self) -> str:
        return self._current_markdown

    def set_theme(self, theme: str) -> None:
        self._theme = "dark" if theme == "dark" else "light"
        self._run_js(js_call("setTheme", self._theme))

    def set_font_size(self, px: int) -> None:
        self._font_size = max(11, min(30, int(px)))
        self._run_js(js_call("setFontSize", self._font_size))

    def set_meta(self, left_text: str, right_text: str = "") -> None:
        self._run_js(js_call("setMeta", left_text, right_text))

    def show_banner(self, kind: str, title: str, detail: str = "") -> None:
        self._run_js(js_call("setBanner", kind, title, detail))

    def clear_banner(self) -> None:
        self._run_js(js_call("setBanner", "info", "", ""))

    def show_empty(self, title: str, subtitle: str) -> None:
        self._current_markdown = ""
        self.set_meta("", "")
        self._run_js(js_call("setEmpty", title, subtitle))

    def set_markdown(self, md_text: str, *, is_streaming: bool = False, keep_scroll: bool = False) -> None:
        self._current_markdown = md_text
        fragment = markdown_to_html_fragment(md_text)
        self._run_js(js_call("setContent", fragment, is_streaming, keep_scroll))

    def copy_markdown_to_clipboard(self) -> bool:
        if not self._current_markdown.strip():
            return False
        QGuiApplication.clipboard().setText(self._current_markdown)
        self.copyMarkdownRequested.emit()
        return True

    def shutdown(self) -> None:
        """Explicitly tear down QWebEnginePage before QWebEngineView/Profile destruction."""
        if self._shut_down:
            return
        self._shut_down = True
        self._ready = False
        self._pending_js.clear()
        try:
            self._view.loadFinished.disconnect(self._on_load_finished)
        except Exception:
            pass
        try:
            self._view.stop()
        except Exception:
            pass
        try:
            import shiboken6

            page = self._page
            view = self._view
            self._page = None
            if page is not None and shiboken6.isValid(page):
                shiboken6.delete(page)
            if view is not None and shiboken6.isValid(view):
                shiboken6.delete(view)
        except Exception:
            pass
