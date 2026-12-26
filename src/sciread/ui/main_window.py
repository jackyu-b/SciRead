"""Main dual-pane reading window for SciRead."""

from __future__ import annotations

import base64
import threading
from pathlib import Path

from PySide6.QtCore import QByteArray, QSize, Qt, QThreadPool, QTimer
from PySide6.QtGui import QAction, QKeySequence, QShortcut
from PySide6.QtWidgets import (
    QApplication,
    QComboBox,
    QFileDialog,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMenu,
    QMessageBox,
    QPushButton,
    QSpinBox,
    QSplitter,
    QStatusBar,
    QToolBar,
    QToolButton,
    QTreeWidget,
    QTreeWidgetItem,
    QVBoxLayout,
    QWidget,
)

from sciread import APP_TITLE
from sciread.cache import CacheEntry, TranslationCache
from sciread.config import (
    AppConfig,
    ReaderState,
    load_config,
    load_state,
    save_config,
    save_state,
)
from sciread.pdf_service import PdfDocumentService, RenderedPage
from sciread.prompts import build_prompt_hash
from sciread.translator import TranslationResult
from sciread.ui.pdf_viewer import PdfViewer
from sciread.ui.settings_dialog import SettingsDialog
from sciread.ui.theme import get_palette, get_stylesheet
from sciread.ui.trans_viewer import TranslationViewer
from sciread.workers import PdfRenderWorker, TranslateWorker


class MainWindow(QMainWindow):
    """Dual-pane PDF & AI translation reader window."""

    def __init__(self, initial_pdf: str | Path | None = None) -> None:
        super().__init__()
        self.setWindowTitle(APP_TITLE)
        self.resize(1360, 880)

        self._config: AppConfig = load_config()
        self._state: ReaderState = load_state()
        self._cache = TranslationCache()
        self._pdf = PdfDocumentService()
        self._pool = QThreadPool.globalInstance()
        self._pool.setMaxThreadCount(max(4, self._pool.maxThreadCount()))

        self._current_page: int = 0
        self._current_mode: str = self._config.preferences.default_mode
        self._in_flight_key: tuple[str, int, str, str, str] | None = None

        self._active_render_id: int = 0
        self._render_cancel: threading.Event | None = None
        self._active_translate_id: int = 0
        self._translate_cancel: threading.Event | None = None
        self._is_translating: bool = False

        # Debounce timers for smooth resize & rapid page turning
        self._resize_timer = QTimer(self)
        self._resize_timer.setSingleShot(True)
        self._resize_timer.setInterval(120)
        self._resize_timer.timeout.connect(self._re_render_if_fit_mode)

        self._auto_trans_timer = QTimer(self)
        self._auto_trans_timer.setSingleShot(True)
        self._auto_trans_timer.timeout.connect(self._trigger_auto_translate)

        self._status_toast_timer = QTimer(self)
        self._status_toast_timer.setSingleShot(True)
        self._status_toast_timer.setInterval(2600)
        self._status_toast_timer.timeout.connect(self._update_status_bar)

        self._build_ui()
        self._build_toolbar()
        self._build_shortcuts()
        self._apply_theme(self._config.preferences.theme)
        self._restore_window_state()
        self._sync_controls_from_config()

        # Startup PDF loading
        target_pdf = Path(initial_pdf) if initial_pdf else None
        if target_pdf and target_pdf.exists():
            self.open_pdf(target_pdf)
        elif self._state.last_open_file and Path(self._state.last_open_file).exists():
            self.open_pdf(self._state.last_open_file, restore_page=True)
        else:
            self._trans_viewer.show_empty(
                "欢迎使用 SciRead 双栏 AI 文献阅读器",
                "点击左上角“打开 PDF”（或按 Ctrl+O）载入英文论文/教材。\n支持文本提取与视觉识别双模式、多模型切换、离线 KaTeX 公式渲染及本地译文缓存。",
            )
            self._update_status_bar()

    # ------------------------------------------------------------------ UI Build
    def _build_ui(self) -> None:
        central = QWidget(self)
        self.setCentralWidget(central)
        outer = QHBoxLayout(central)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(0)

        # Collapsible TOC Drawer
        self._toc_panel = QWidget(self)
        self._toc_panel.setFixedWidth(250)
        toc_layout = QVBoxLayout(self._toc_panel)
        toc_layout.setContentsMargins(0, 0, 0, 0)
        toc_layout.setSpacing(0)
        toc_hdr = QLabel("文档目录")
        toc_hdr.setObjectName("paneHeader")
        self._toc_tree = QTreeWidget()
        self._toc_tree.setHeaderHidden(True)
        self._toc_tree.itemClicked.connect(self._on_toc_item_clicked)
        toc_layout.addWidget(toc_hdr)
        toc_layout.addWidget(self._toc_tree, 1)
        self._toc_panel.setVisible(False)
        outer.addWidget(self._toc_panel)

        # Dual-pane Splitter
        self._splitter = QSplitter(Qt.Orientation.Horizontal, self)
        self._splitter.setChildrenCollapsible(False)

        # Left pane: PDF
        left_wrap = QWidget()
        l_lay = QVBoxLayout(left_wrap)
        l_lay.setContentsMargins(0, 0, 0, 0)
        l_lay.setSpacing(0)
        l_hdr_bar = QWidget()
        l_hdr_bar.setStyleSheet("background: transparent;")
        l_hdr_lay = QHBoxLayout(l_hdr_bar)
        l_hdr_lay.setContentsMargins(0, 0, 0, 0)
        l_hdr_lay.setSpacing(0)
        self._lbl_pdf_hdr = QLabel("PDF 原文  ·  拖拽框选复制 / Ctrl+滚轮缩放")
        self._lbl_pdf_hdr.setObjectName("paneHeader")
        l_hdr_lay.addWidget(self._lbl_pdf_hdr, 1)

        self._pdf_viewer = PdfViewer(self)
        self._pdf_viewer.pageTurnRequested.connect(self._step_page)
        self._pdf_viewer.zoomRequested.connect(self._on_zoom_requested)
        self._pdf_viewer.regionTextRequested.connect(self._on_region_text_requested)
        self._pdf_viewer.copyPageRequested.connect(self._copy_pdf_page_text)
        l_lay.addWidget(l_hdr_bar)
        l_lay.addWidget(self._pdf_viewer, 1)

        # Right pane: AI Translation
        right_wrap = QWidget()
        r_lay = QVBoxLayout(right_wrap)
        r_lay.setContentsMargins(0, 0, 0, 0)
        r_lay.setSpacing(0)
        r_hdr = QWidget()
        r_hdr_lay = QHBoxLayout(r_hdr)
        r_hdr_lay.setContentsMargins(0, 0, 0, 0)
        r_hdr_lay.setSpacing(0)
        self._lbl_trans_hdr = QLabel("AI 译文 (Markdown + 本地 KaTeX)")
        self._lbl_trans_hdr.setObjectName("paneHeader")
        self._btn_copy_md = QPushButton("复制译文")
        self._btn_copy_md.setFixedHeight(24)
        self._btn_copy_md.setToolTip("复制当前页完整 Markdown 译文（含 LaTeX 公式）")
        self._btn_copy_md.clicked.connect(self._copy_translation_markdown)
        r_hdr_lay.addWidget(self._lbl_trans_hdr, 1)
        r_hdr_lay.addWidget(self._btn_copy_md)

        self._trans_viewer = TranslationViewer(
            theme=self._config.preferences.theme,
            font_size=self._config.preferences.translation_font_size,
            parent=self,
        )
        self._trans_viewer.fontSizeStepRequested.connect(self._step_font_size)
        r_lay.addWidget(r_hdr)
        r_lay.addWidget(self._trans_viewer, 1)

        self._splitter.addWidget(left_wrap)
        self._splitter.addWidget(right_wrap)
        self._splitter.setStretchFactor(0, 1)
        self._splitter.setStretchFactor(1, 1)
        self._splitter.splitterMoved.connect(lambda *_: self._resize_timer.start())
        outer.addWidget(self._splitter, 1)

        # Status bar
        sb = QStatusBar(self)
        self.setStatusBar(sb)
        self._st_doc = QLabel("未打开文档")
        self._st_trans = QLabel("")
        self._st_zoom = QLabel("100%")
        sb.addWidget(self._st_doc, 1)
        sb.addPermanentWidget(self._st_trans)
        sb.addPermanentWidget(self._st_zoom)

    def _build_toolbar(self) -> None:
        tb = QToolBar("主工具栏", self)
        tb.setMovable(False)
        tb.setIconSize(QSize(16, 16))
        self.addToolBar(Qt.ToolBarArea.TopToolBarArea, tb)

        # Open & Recents
        self._btn_open = QToolButton()
        self._btn_open.setText("打开 PDF")
        self._btn_open.setToolTip("打开 PDF 文件 (Ctrl+O)")
        self._btn_open.setPopupMode(QToolButton.ToolButtonPopupMode.MenuButtonPopup)
        self._btn_open.clicked.connect(self._prompt_open_pdf)
        self._recent_menu = QMenu(self)
        self._recent_menu.aboutToShow.connect(self._populate_recent_menu)
        self._btn_open.setMenu(self._recent_menu)
        tb.addWidget(self._btn_open)

        self._btn_toc = QPushButton("目录")
        self._btn_toc.setCheckable(True)
        self._btn_toc.setToolTip("显示/隐藏目录 (Ctrl+B)")
        self._btn_toc.toggled.connect(self._toggle_toc)
        tb.addWidget(self._btn_toc)

        tb.addSeparator()

        # Page navigation
        self._btn_prev = QPushButton("‹")
        self._btn_prev.setFixedWidth(30)
        self._btn_prev.setToolTip("上一页 (Left / PageUp)")
        self._btn_prev.clicked.connect(lambda: self._step_page(-1))
        tb.addWidget(self._btn_prev)

        self._sp_page = QSpinBox()
        self._sp_page.setMinimum(1)
        self._sp_page.setMaximum(1)
        self._sp_page.setFixedWidth(64)
        self._sp_page.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._sp_page.setToolTip("输入页码后回车跳转 (Ctrl+G)")
        self._sp_page.editingFinished.connect(self._on_page_spin_committed)
        tb.addWidget(self._sp_page)

        self._lbl_total_pages = QLabel(" / 0")
        tb.addWidget(self._lbl_total_pages)

        self._btn_next = QPushButton("›")
        self._btn_next.setFixedWidth(30)
        self._btn_next.setToolTip("下一页 (Right / PageDown)")
        self._btn_next.clicked.connect(lambda: self._step_page(1))
        tb.addWidget(self._btn_next)

        tb.addSeparator()

        # Zoom controls
        btn_zout = QPushButton("−")
        btn_zout.setFixedWidth(28)
        btn_zout.setToolTip("缩小 PDF (Ctrl+-)")
        btn_zout.clicked.connect(self._pdf_viewer.zoom_out)
        tb.addWidget(btn_zout)

        self._lbl_zoom_pct = QLabel("100%")
        self._lbl_zoom_pct.setFixedWidth(44)
        self._lbl_zoom_pct.setAlignment(Qt.AlignmentFlag.AlignCenter)
        tb.addWidget(self._lbl_zoom_pct)

        btn_zin = QPushButton("+")
        btn_zin.setFixedWidth(28)
        btn_zin.setToolTip("放大 PDF (Ctrl++)")
        btn_zin.clicked.connect(self._pdf_viewer.zoom_in)
        tb.addWidget(btn_zin)

        self._btn_fit_w = QPushButton("适宽")
        self._btn_fit_w.setCheckable(True)
        self._btn_fit_w.setToolTip("适合宽度 (Ctrl+0)")
        self._btn_fit_w.clicked.connect(lambda: self._pdf_viewer.set_fit_mode("fit_width"))
        tb.addWidget(self._btn_fit_w)

        self._btn_fit_p = QPushButton("适页")
        self._btn_fit_p.setCheckable(True)
        self._btn_fit_p.setToolTip("适合整页")
        self._btn_fit_p.clicked.connect(lambda: self._pdf_viewer.set_fit_mode("fit_page"))
        tb.addWidget(self._btn_fit_p)

        tb.addSeparator()

        # Translation mode & model
        self._cb_mode = QComboBox()
        self._cb_mode.addItem("文本提取", "text")
        self._cb_mode.addItem("视觉识别", "vision")
        self._cb_mode.setToolTip("切换翻译模式 (Ctrl+M)")
        self._cb_mode.currentIndexChanged.connect(self._on_mode_changed)
        tb.addWidget(self._cb_mode)

        self._cb_profile = QComboBox()
        self._cb_profile.setMinimumWidth(145)
        self._cb_profile.setMaximumWidth(210)
        self._cb_profile.setToolTip("选择 AI 模型配置")
        self._cb_profile.currentIndexChanged.connect(self._on_profile_combo_changed)
        tb.addWidget(self._cb_profile)

        self._btn_translate = QPushButton("翻译")
        self._btn_translate.setObjectName("primaryBtn")
        self._btn_translate.setToolTip("翻译当前页（优先读取缓存） (Ctrl+T / F5)")
        self._btn_translate.clicked.connect(lambda: self.translate_current_page(force=False))
        tb.addWidget(self._btn_translate)

        self._btn_retranslate = QPushButton("重译")
        self._btn_retranslate.setToolTip("忽略缓存重新翻译当前页 (Ctrl+Shift+T)")
        self._btn_retranslate.clicked.connect(lambda: self.translate_current_page(force=True))
        tb.addWidget(self._btn_retranslate)

        self._btn_stop = QPushButton("停止")
        self._btn_stop.setVisible(False)
        self._btn_stop.setToolTip("取消当前翻译请求 (Esc)")
        self._btn_stop.clicked.connect(self._cancel_translation)
        tb.addWidget(self._btn_stop)

        self._btn_auto = QPushButton("自动")
        self._btn_auto.setCheckable(True)
        self._btn_auto.setToolTip("开启后翻页自动翻译未缓存页面")
        self._btn_auto.toggled.connect(self._on_auto_toggled)
        tb.addWidget(self._btn_auto)

        # Spacer
        spacer = QWidget()
        spacer.setMinimumWidth(8)
        spacer.setSizePolicy(
            spacer.sizePolicy().horizontalPolicy().Expanding,
            spacer.sizePolicy().verticalPolicy().Preferred,
        )
        tb.addWidget(spacer)

        # Translation font size & Theme & Settings
        btn_fdec = QPushButton("A-")
        btn_fdec.setFixedWidth(34)
        btn_fdec.setToolTip("减小译文字号")
        btn_fdec.clicked.connect(lambda: self._step_font_size(-1))
        tb.addWidget(btn_fdec)

        btn_finc = QPushButton("A+")
        btn_finc.setFixedWidth(34)
        btn_finc.setToolTip("增大译文字号")
        btn_finc.clicked.connect(lambda: self._step_font_size(1))
        tb.addWidget(btn_finc)

        self._btn_theme = QPushButton("深色")
        self._btn_theme.setToolTip("切换浅色/深色主题")
        self._btn_theme.clicked.connect(self._toggle_theme)
        tb.addWidget(self._btn_theme)

        self._btn_settings = QPushButton("设置")
        self._btn_settings.setToolTip("管理 API 模型、提示词与缓存 (Ctrl+,)")
        self._btn_settings.clicked.connect(self._open_settings)
        tb.addWidget(self._btn_settings)

    def _build_shortcuts(self) -> None:
        bindings = [
            ("Ctrl+O", self._prompt_open_pdf),
            ("Ctrl+T", lambda: self.translate_current_page(force=False)),
            ("F5", lambda: self.translate_current_page(force=False)),
            ("Ctrl+Shift+T", lambda: self.translate_current_page(force=True)),
            ("Ctrl+M", self._toggle_mode),
            ("Ctrl+B", lambda: self._btn_toc.toggle()),
            ("Ctrl+G", self._focus_page_spin),
            ("Ctrl+,", self._open_settings),
            ("Ctrl+Q", self.close),
            ("Ctrl+=", self._pdf_viewer.zoom_in),
            ("Ctrl++", self._pdf_viewer.zoom_in),
            ("Ctrl+-", self._pdf_viewer.zoom_out),
            ("Ctrl+0", lambda: self._pdf_viewer.set_fit_mode("fit_width")),
            ("PageUp", lambda: self._step_page(-1)),
            ("PageDown", lambda: self._step_page(1)),
            ("Home", lambda: self.go_to_page(0)),
            ("End", lambda: self.go_to_page(max(0, self._pdf.page_count - 1))),
            ("Escape", self._cancel_translation),
        ]
        self._shortcuts: list[QShortcut] = []
        for seq, slot in bindings:
            sc = QShortcut(QKeySequence(seq), self)
            sc.setContext(Qt.ShortcutContext.WindowShortcut)
            sc.activated.connect(slot)
            self._shortcuts.append(sc)

        # Left/Right page navigation when not editing text
        for seq, delta in (("Left", -1), ("Right", 1)):
            sc = QShortcut(QKeySequence(seq), self)
            sc.setContext(Qt.ShortcutContext.WindowShortcut)
            sc.activated.connect(lambda d=delta: self._step_page_if_not_editing(d))
            self._shortcuts.append(sc)

    def _step_page_if_not_editing(self, delta: int) -> None:
        fw = self.focusWidget()
        if isinstance(fw, (QSpinBox,)):
            return
        self._step_page(delta)

    # ------------------------------------------------------------------ Config/Theme sync
    def _apply_theme(self, theme: str) -> None:
        t = "dark" if theme == "dark" else "light"
        app = QApplication.instance()
        if app is not None:
            app.setPalette(get_palette(t))
        self.setStyleSheet(get_stylesheet(t))
        self._pdf_viewer.set_theme(t)
        self._trans_viewer.set_theme(t)
        self._btn_theme.setText("浅色" if t == "dark" else "深色")

    def _sync_controls_from_config(self) -> None:
        prefs = self._config.preferences
        self._cb_mode.blockSignals(True)
        midx = self._cb_mode.findData(self._current_mode)
        self._cb_mode.setCurrentIndex(max(0, midx))
        self._cb_mode.blockSignals(False)

        self._cb_profile.blockSignals(True)
        self._cb_profile.clear()
        active_idx = 0
        for i, p in enumerate(self._config.profiles):
            label = f"{p.name} [视觉]" if p.supports_vision else p.name
            self._cb_profile.addItem(label, p.id)
            if p.id == self._config.active_profile_id:
                active_idx = i
        self._cb_profile.setCurrentIndex(active_idx)
        self._cb_profile.blockSignals(False)

        self._btn_auto.blockSignals(True)
        self._btn_auto.setChecked(prefs.auto_translate)
        self._btn_auto.blockSignals(False)

        self._trans_viewer.set_font_size(prefs.translation_font_size)
        self._update_fit_buttons(prefs.fit_mode)
        self._pdf_viewer._fit_mode = prefs.fit_mode
        self._pdf_viewer._zoom = prefs.zoom_factor

    def _update_fit_buttons(self, fit_mode: str) -> None:
        self._btn_fit_w.setChecked(fit_mode == "fit_width")
        self._btn_fit_p.setChecked(fit_mode == "fit_page")

    def _restore_window_state(self) -> None:
        if self._state.window_geometry_b64:
            try:
                raw = base64.b64decode(self._state.window_geometry_b64.encode("ascii"))
                self.restoreGeometry(QByteArray(raw))
            except Exception:
                pass
        if self._state.splitter_sizes and sum(self._state.splitter_sizes) > 200:
            self._splitter.setSizes(self._state.splitter_sizes)
        else:
            self._splitter.setSizes([680, 680])
        self._btn_toc.setChecked(self._state.toc_visible)

    def _persist_state(self) -> None:
        geo = self.saveGeometry()
        self._state.window_geometry_b64 = base64.b64encode(bytes(geo)).decode("ascii")
        self._state.splitter_sizes = self._splitter.sizes()
        self._state.toc_visible = self._toc_panel.isVisible()
        if self._pdf.is_open and self._pdf.file_path:
            self._state.record_progress(
                self._pdf.doc_hash,
                self._current_page,
                str(self._pdf.file_path),
                self._current_mode,
            )
        save_state(self._state)

    # ------------------------------------------------------------------ Document ops
    def _prompt_open_pdf(self) -> None:
        start_dir = ""
        if self._state.last_open_file:
            p = Path(self._state.last_open_file).parent
            if p.exists():
                start_dir = str(p)
        file_path, _ = QFileDialog.getOpenFileName(
            self, "打开 PDF 文献", start_dir, "PDF 文档 (*.pdf);;All Files (*)"
        )
        if file_path:
            self.open_pdf(file_path, restore_page=True)

    def _populate_recent_menu(self) -> None:
        self._recent_menu.clear()
        existing = [f for f in self._state.recent_files if Path(f).exists()]
        if not existing:
            act = self._recent_menu.addAction("（暂无最近文档）")
            act.setEnabled(False)
            return
        for fpath in existing[:10]:
            name = Path(fpath).name
            act = QAction(name, self._recent_menu)
            act.setToolTip(fpath)
            act.triggered.connect(lambda _=False, p=fpath: self.open_pdf(p, restore_page=True))
            self._recent_menu.addAction(act)

    def open_pdf(self, file_path: str | Path, *, restore_page: bool = False) -> bool:
        self._cancel_translation()
        self._cancel_render()
        self._auto_trans_timer.stop()
        try:
            doc_hash = self._pdf.open(file_path)
        except Exception as exc:
            QMessageBox.critical(self, "无法打开 PDF", str(exc))
            return False

        title = self._pdf.get_title()
        self.setWindowTitle(f"{title} — SciRead")
        self._populate_toc()

        total = self._pdf.page_count
        self._sp_page.blockSignals(True)
        self._sp_page.setMinimum(1)
        self._sp_page.setMaximum(max(1, total))
        self._sp_page.blockSignals(False)
        self._lbl_total_pages.setText(f" / {total}")

        start_page = 0
        if restore_page:
            saved = self._state.get_saved_page(doc_hash)
            if 0 <= saved < total:
                start_page = saved

        self._state.record_progress(doc_hash, start_page, str(self._pdf.file_path), self._current_mode)
        save_state(self._state)

        self.go_to_page(start_page, force_reload=True)
        return True

    def _populate_toc(self) -> None:
        self._toc_tree.clear()
        toc = self._pdf.toc
        if not toc:
            placeholder = QTreeWidgetItem(["（无内置书签目录）"])
            placeholder.setData(0, Qt.ItemDataRole.UserRole, -1)
            self._toc_tree.addTopLevelItem(placeholder)
            return

        stack: list[tuple[int, QTreeWidgetItem]] = []
        for entry in toc:
            if len(entry) < 3:
                continue
            level, title, page_num = int(entry[0]), str(entry[1]), int(entry[2]) - 1
            item = QTreeWidgetItem([title.strip() or f"第 {page_num + 1} 页"])
            item.setData(0, Qt.ItemDataRole.UserRole, max(0, page_num))
            while stack and stack[-1][0] >= level:
                stack.pop()
            if stack:
                stack[-1][1].addChild(item)
            else:
                self._toc_tree.addTopLevelItem(item)
            stack.append((level, item))
        self._toc_tree.expandToDepth(1)

    def _on_toc_item_clicked(self, item: QTreeWidgetItem, _col: int) -> None:
        page_idx = item.data(0, Qt.ItemDataRole.UserRole)
        if isinstance(page_idx, int) and page_idx >= 0:
            self.go_to_page(page_idx)

    def _toggle_toc(self, visible: bool) -> None:
        self._toc_panel.setVisible(visible)
        if self._pdf.is_open:
            self._resize_timer.start()

    # ------------------------------------------------------------------ Page nav & rendering
    def _focus_page_spin(self) -> None:
        self._sp_page.setFocus()
        self._sp_page.selectAll()

    def _on_page_spin_committed(self) -> None:
        target = self._sp_page.value() - 1
        self.go_to_page(target)

    def _step_page(self, delta: int) -> None:
        if not self._pdf.is_open:
            return
        self.go_to_page(self._current_page + delta)

    def go_to_page(self, page_index: int, *, force_reload: bool = False) -> None:
        if not self._pdf.is_open:
            return
        target = max(0, min(self._pdf.page_count - 1, int(page_index)))
        if not force_reload and target == self._current_page:
            return

        # Cancel any in-flight request for the previous page immediately
        self._cancel_translation()
        self._auto_trans_timer.stop()

        self._current_page = target
        self._sp_page.blockSignals(True)
        self._sp_page.setValue(target + 1)
        self._sp_page.blockSignals(False)
        self._btn_prev.setEnabled(target > 0)
        self._btn_next.setEnabled(target < self._pdf.page_count - 1)

        self._state.record_progress(
            self._pdf.doc_hash, target, str(self._pdf.file_path), self._current_mode
        )
        self._request_pdf_render(reset_scroll=True)
        self._show_cached_or_prepare_translation()
        self._update_status_bar()

    def _cancel_render(self) -> None:
        if self._render_cancel is not None:
            self._render_cancel.set()
            self._render_cancel = None

    def _request_pdf_render(self, *, reset_scroll: bool = False) -> None:
        if not self._pdf.is_open:
            return
        self._cancel_render()
        w_pt, h_pt = self._pdf.get_page_size(self._current_page)
        self._pdf_viewer.set_page_size_pt(w_pt, h_pt)
        scale = self._pdf_viewer.compute_effective_scale()
        dpr = max(1.0, float(self.devicePixelRatioF()))

        self._active_render_id += 1
        req_id = self._active_render_id
        cancel_evt = threading.Event()
        self._render_cancel = cancel_evt
        self._pending_reset_scroll = reset_scroll

        pct = f"{round(scale * 100)}%"
        self._lbl_zoom_pct.setText(pct)
        self._st_zoom.setText(f"缩放 {pct}")

        worker = PdfRenderWorker(
            req_id, self._pdf, self._current_page, scale, dpr, cancel_evt
        )
        worker.signals.finished.connect(self._on_render_finished)
        worker.signals.failed.connect(self._on_render_failed)
        self._pool.start(worker)

    def _on_render_finished(self, request_id: int, rendered: RenderedPage) -> None:
        if request_id != self._active_render_id:
            return
        self._pdf_viewer.display_page(rendered, reset_scroll=getattr(self, "_pending_reset_scroll", False))

    def _on_render_failed(self, request_id: int, err_msg: str) -> None:
        if request_id != self._active_render_id:
            return
        self._show_toast(f"PDF 渲染失败：{err_msg}")

    def _on_zoom_requested(self, scale: float, fit_mode: str) -> None:
        self._config.preferences.zoom_factor = round(scale, 3)
        self._config.preferences.fit_mode = fit_mode
        self._update_fit_buttons(fit_mode)
        if self._pdf.is_open:
            self._request_pdf_render(reset_scroll=False)

    def _re_render_if_fit_mode(self) -> None:
        if self._pdf.is_open and self._pdf_viewer.fit_mode in ("fit_width", "fit_page"):
            self._request_pdf_render(reset_scroll=False)

    def resizeEvent(self, event) -> None:  # noqa: N802
        super().resizeEvent(event)
        if self._pdf.is_open and self._pdf_viewer.fit_mode in ("fit_width", "fit_page"):
            self._resize_timer.start()

    # ------------------------------------------------------------------ Copy helpers
    def _on_region_text_requested(self, norm_rect: tuple) -> None:
        if not self._pdf.is_open:
            return
        w_pt, h_pt = self._pdf.get_page_size(self._current_page)
        nx0, ny0, nx1, ny1 = norm_rect
        rect = (nx0 * w_pt, ny0 * h_pt, nx1 * w_pt, ny1 * h_pt)
        text = self._pdf.get_text_in_rect(self._current_page, rect)
        if text:
            self._pdf_viewer.copy_to_clipboard(text)
            self._show_toast(f"已复制框选原文 ({len(text)} 字符)")
        else:
            self._show_toast("框选区域未检测到可选文本（可能是扫描图片）")

    def _copy_pdf_page_text(self) -> None:
        if not self._pdf.is_open:
            return
        text = self._pdf.extract_page_text(self._current_page)
        if text:
            self._pdf_viewer.copy_to_clipboard(text)
            self._show_toast(f"已复制本页原文 ({len(text)} 字符)")

    def _copy_translation_markdown(self) -> None:
        if self._trans_viewer.copy_markdown_to_clipboard():
            self._show_toast("已复制译文 Markdown")
        else:
            self._show_toast("当前页暂无可复制译文")

    # ------------------------------------------------------------------ Translation workflow
    def _current_cache_key(self) -> tuple[str, int, str, str, str] | None:
        if not self._pdf.is_open:
            return None
        profile = self._config.get_active_profile()
        if not profile:
            return None
        prompt_hash = build_prompt_hash(
            self._current_mode, self._config.preferences.custom_system_prompt
        )
        return (
            self._pdf.doc_hash,
            self._current_page,
            self._current_mode,
            profile.model_cache_key,
            prompt_hash,
        )

    def _mode_label(self, mode: str) -> str:
        return "视觉识别" if mode == "vision" else "文本提取"

    def _show_cached_or_prepare_translation(self) -> None:
        """Load cached translation immediately; otherwise queue auto-translate or prompt."""
        if not self._pdf.is_open:
            return
        key = self._current_cache_key()
        if self._config.preferences.cache_enabled and key is not None:
            entry = self._cache.get(*key)
            if entry is not None:
                self._trans_viewer.clear_banner()
                self._display_cache_entry(entry)
                return

        # No exact cache hit: check auto-translate
        if self._config.preferences.auto_translate:
            self._trans_viewer.clear_banner()
            self._trans_viewer.show_empty(
                f"第 {self._current_page + 1} 页 · 即将自动翻译",
                f"模式：{self._mode_label(self._current_mode)}",
            )
            self._auto_trans_timer.start(self._config.preferences.auto_translate_delay_ms)
        else:
            # Show hint (or note if another model/mode has cache)
            alt = self._cache.get_any_for_page(self._pdf.doc_hash, self._current_page)
            if alt is not None:
                self._display_cache_entry(alt, is_alt=True)
            else:
                self._trans_viewer.clear_banner()
                self._trans_viewer.show_empty(
                    f"第 {self._current_page + 1} 页尚未翻译",
                    f"点击工具栏“翻译”或按 Ctrl+T / F5 开始翻译（当前模式：{self._mode_label(self._current_mode)}）。",
                )
        self._st_trans.setText("未缓存")

    def _display_cache_entry(self, entry: CacheEntry, *, is_alt: bool = False) -> None:
        mode_str = self._mode_label(entry.mode)
        tok_total = entry.prompt_tokens + entry.completion_tokens
        right_parts = [f"{entry.model_name or '未知模型'}"]
        if tok_total:
            right_parts.append(f"{tok_total:,} tok")
        if entry.elapsed_ms:
            right_parts.append(f"{entry.elapsed_ms / 1000:.1f}s")

        if is_alt:
            self._trans_viewer.show_banner(
                "info",
                f"显示已有缓存（{mode_str} · {entry.model_name}）",
                "当前选择的模式/模型暂无缓存。如需用当前配置生成，请点击“翻译”。",
            )
            self._trans_viewer.set_meta(f"第 {entry.page_index + 1} 页 · 历史缓存 ({mode_str})", " · ".join(right_parts))
        else:
            self._trans_viewer.clear_banner()
            self._trans_viewer.set_meta(f"第 {entry.page_index + 1} 页 · 缓存命中 ({mode_str})", " · ".join(right_parts))

        self._trans_viewer.set_markdown(entry.markdown_text, is_streaming=False, keep_scroll=False)
        self._st_trans.setText(f"缓存 · {mode_str} · {entry.model_name}")

    def _trigger_auto_translate(self) -> None:
        if self._pdf.is_open and not self._is_translating:
            self.translate_current_page(force=False)

    def translate_current_page(self, *, force: bool = False) -> None:
        if not self._pdf.is_open:
            self._show_toast("请先打开 PDF 文档")
            return
        profile = self._config.get_active_profile()
        if not profile:
            self._open_settings()
            return

        key = self._current_cache_key()
        if key is None:
            return

        # Prevent duplicate submission of exact same in-flight request
        if not force and self._is_translating and self._in_flight_key == key:
            return

        # Check cache unless forced re-translation
        if not force and self._config.preferences.cache_enabled:
            entry = self._cache.get(*key)
            if entry is not None:
                self._display_cache_entry(entry)
                return

        # Cancel any prior translation first
        self._cancel_translation()

        # Pre-check API key / vision capability gracefully
        if not profile.api_key.strip():
            self._trans_viewer.show_banner(
                "warn",
                "尚未配置 API Key",
                f"请点击右上角“设置”，为「{profile.name}」填入有效的 API Key 后重试。",
            )
            self._st_trans.setText("未配置 Key")
            return
        if self._current_mode == "vision" and not profile.supports_vision:
            self._trans_viewer.show_banner(
                "warn",
                f"当前模型「{profile.name}」不支持视觉输入",
                "请在工具栏切换标注为 [视觉] 的模型，或改用“文本提取”模式，或在设置中开启“支持视觉输入”。",
            )
            self._st_trans.setText("模型不支持视觉")
            return

        self._active_translate_id += 1
        req_id = self._active_translate_id
        cancel_evt = threading.Event()
        self._translate_cancel = cancel_evt
        self._in_flight_key = key
        self._is_translating = True
        self._set_translating_ui(True)

        mode_str = self._mode_label(self._current_mode)
        self._trans_viewer.clear_banner()
        self._trans_viewer.set_meta(f"第 {self._current_page + 1} 页 · 正在翻译 ({mode_str})", profile.model)
        self._trans_viewer.show_empty("正在请求 AI 翻译...", f"{profile.name} ({profile.model}) · {mode_str}")
        self._st_trans.setText(f"翻译中 · {mode_str}...")

        worker = TranslateWorker(
            request_id=req_id,
            pdf_service=self._pdf,
            doc_hash=self._pdf.doc_hash,
            page_index=self._current_page,
            mode=self._current_mode,
            profile=profile,
            custom_system_prompt=self._config.preferences.custom_system_prompt,
            strip_thinking_tags=self._config.preferences.strip_thinking_tags,
            cancel_event=cancel_evt,
        )
        worker.signals.chunk.connect(self._on_translate_chunk)
        worker.signals.finished.connect(self._on_translate_finished)
        worker.signals.failed.connect(self._on_translate_failed)
        self._pool.start(worker)

    def _cancel_translation(self) -> None:
        self._auto_trans_timer.stop()
        if self._translate_cancel is not None:
            self._translate_cancel.set()
            self._translate_cancel = None
        if self._is_translating:
            self._is_translating = False
            self._in_flight_key = None
            self._active_translate_id += 1  # Invalidate any queued signals immediately
            self._set_translating_ui(False)
            self._st_trans.setText("已取消")

    def _set_translating_ui(self, active: bool) -> None:
        self._btn_stop.setVisible(active)
        self._btn_translate.setEnabled(not active)
        self._btn_retranslate.setEnabled(not active)

    def _on_translate_chunk(self, request_id: int, partial_md: str) -> None:
        if request_id != self._active_translate_id:
            return
        self._trans_viewer.set_markdown(partial_md, is_streaming=True, keep_scroll=True)

    def _on_translate_finished(self, request_id: int, result: TranslationResult, source_chars: int) -> None:
        if request_id != self._active_translate_id:
            return
        key = self._in_flight_key
        self._is_translating = False
        self._in_flight_key = None
        self._translate_cancel = None
        self._set_translating_ui(False)

        mode_str = self._mode_label(result.mode)
        tok_total = result.prompt_tokens + result.completion_tokens
        right_parts = [result.model_name]
        if tok_total:
            right_parts.append(f"{tok_total:,} tok")
        right_parts.append(f"{result.elapsed_ms / 1000:.1f}s")

        self._trans_viewer.clear_banner()
        self._trans_viewer.set_meta(f"第 {self._current_page + 1} 页 · {mode_str}", " · ".join(right_parts))
        self._trans_viewer.set_markdown(result.markdown_text, is_streaming=False, keep_scroll=False)
        self._st_trans.setText(f"完成 · {result.elapsed_ms / 1000:.1f}s · {tok_total:,} tok" if tok_total else f"完成 · {result.elapsed_ms / 1000:.1f}s")

        if key is not None and self._config.preferences.cache_enabled:
            doc_hash, page_idx, mode, model_key, prompt_hash = key
            self._cache.put(
                CacheEntry(
                    doc_hash=doc_hash,
                    page_index=page_idx,
                    mode=mode,
                    model_key=model_key,
                    prompt_hash=prompt_hash,
                    model_name=result.model_name,
                    markdown_text=result.markdown_text,
                    source_chars=source_chars,
                    prompt_tokens=result.prompt_tokens,
                    completion_tokens=result.completion_tokens,
                    elapsed_ms=result.elapsed_ms,
                )
            )

    def _on_translate_failed(self, request_id: int, kind: str, message: str) -> None:
        if request_id != self._active_translate_id:
            return
        self._is_translating = False
        self._in_flight_key = None
        self._translate_cancel = None
        self._set_translating_ui(False)

        # Offline fallback: if network/timeout error and any cached page exists, display it with warning
        if kind in ("network", "timeout", "rate_limit") and self._pdf.is_open:
            alt = self._cache.get_any_for_page(self._pdf.doc_hash, self._current_page)
            if alt is not None:
                self._display_cache_entry(alt, is_alt=True)
                self._trans_viewer.show_banner(
                    "warn",
                    f"翻译请求失败（已回退显示本地缓存）",
                    message,
                )
                self._st_trans.setText("离线缓存回退")
                return

        self._trans_viewer.show_banner("error", "翻译失败", message)
        if not self._trans_viewer.current_markdown:
            self._trans_viewer.show_empty("翻译未完成", message)
        self._st_trans.setText(f"错误：{kind}")

    # ------------------------------------------------------------------ Toolbar actions
    def _on_mode_changed(self, _index: int) -> None:
        mode = self._cb_mode.currentData() or "text"
        if mode == self._current_mode:
            return
        self._current_mode = mode
        self._config.preferences.default_mode = mode
        save_config(self._config)
        self._cancel_translation()
        if self._pdf.is_open:
            self._show_cached_or_prepare_translation()
        self._update_status_bar()

    def _toggle_mode(self) -> None:
        next_mode = "vision" if self._current_mode == "text" else "text"
        idx = self._cb_mode.findData(next_mode)
        if idx >= 0:
            self._cb_mode.setCurrentIndex(idx)

    def _on_profile_combo_changed(self, _index: int) -> None:
        pid = self._cb_profile.currentData()
        if not pid or pid == self._config.active_profile_id:
            return
        self._config.active_profile_id = pid
        save_config(self._config)
        self._cancel_translation()
        if self._pdf.is_open:
            self._show_cached_or_prepare_translation()
        self._update_status_bar()

    def _on_auto_toggled(self, checked: bool) -> None:
        self._config.preferences.auto_translate = checked
        save_config(self._config)
        if checked and self._pdf.is_open:
            self._show_cached_or_prepare_translation()

    def _step_font_size(self, delta: int) -> None:
        new_sz = max(11, min(30, self._config.preferences.translation_font_size + delta))
        self._config.preferences.translation_font_size = new_sz
        self._trans_viewer.set_font_size(new_sz)
        save_config(self._config)
        self._show_toast(f"译文字号：{new_sz}px")

    def _toggle_theme(self) -> None:
        new_theme = "dark" if self._config.preferences.theme == "light" else "light"
        self._config.preferences.theme = new_theme
        self._apply_theme(new_theme)
        save_config(self._config)

    def _open_settings(self) -> None:
        dlg = SettingsDialog(
            self._config,
            self._cache,
            current_doc_hash=self._pdf.doc_hash if self._pdf.is_open else "",
            parent=self,
            on_cache_cleared=lambda: self._show_cached_or_prepare_translation() if self._pdf.is_open else None,
        )
        if dlg.exec() == SettingsDialog.DialogCode.Accepted:
            self._config = dlg.result_config
            save_config(self._config)
            self._current_mode = self._config.preferences.default_mode
            self._apply_theme(self._config.preferences.theme)
            self._sync_controls_from_config()
            if self._pdf.is_open:
                self._show_cached_or_prepare_translation()
            self._update_status_bar()
            self._show_toast("设置已保存")

    # ------------------------------------------------------------------ Status bar & close
    def _update_status_bar(self) -> None:
        if not self._pdf.is_open or not self._pdf.file_path:
            self._st_doc.setText("未打开文档")
            return
        prof = self._config.get_active_profile()
        prof_name = prof.name if prof else "未选择模型"
        self._st_doc.setText(
            f"{self._pdf.file_path.name}  ·  第 {self._current_page + 1}/{self._pdf.page_count} 页  ·  "
            f"{self._mode_label(self._current_mode)}  ·  {prof_name}"
        )

    def _show_toast(self, message: str) -> None:
        self._st_doc.setText(message)
        self._status_toast_timer.start()

    def closeEvent(self, event) -> None:  # noqa: N802
        self._cancel_translation()
        self._cancel_render()
        self._resize_timer.stop()
        self._auto_trans_timer.stop()
        self._status_toast_timer.stop()
        self._persist_state()
        save_config(self._config)
        self._pdf.close()
        self._cache.close()
        self._trans_viewer.shutdown()
        self._pool.waitForDone(300)
        event.accept()
        super().closeEvent(event)
