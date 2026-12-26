"""Settings dialog: multi-profile OpenAI API configs, reader prefs, and cache management."""

from __future__ import annotations

import copy
import json
import uuid
from typing import Callable

from PySide6.QtCore import Qt, QThreadPool, QUrl
from PySide6.QtGui import QDesktopServices
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QDoubleSpinBox,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QMessageBox,
    QPlainTextEdit,
    QPushButton,
    QSpinBox,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)

from sciread.cache import TranslationCache
from sciread.config import ApiProfile, AppConfig
from sciread.paths import get_config_path, get_user_data_dir
from sciread.prompts import DEFAULT_SYSTEM_PROMPT
from sciread.workers import TestConnectionWorker


def _format_bytes(num: int) -> str:
    if num < 1024:
        return f"{num} B"
    if num < 1024 * 1024:
        return f"{num / 1024:.1f} KB"
    return f"{num / (1024 * 1024):.2f} MB"


class SettingsDialog(QDialog):
    """Tabbed configuration dialog for API profiles, translation prefs, and cache."""

    def __init__(
        self,
        config: AppConfig,
        cache: TranslationCache,
        current_doc_hash: str = "",
        parent: QWidget | None = None,
        on_cache_cleared: Callable[[], None] | None = None,
    ) -> None:
        super().__init__(parent)
        self.setWindowTitle("设置 — 模型接口与阅读偏好")
        self.resize(840, 620)

        self._config = copy.deepcopy(config)
        self._cache = cache
        self._current_doc_hash = current_doc_hash
        self._on_cache_cleared = on_cache_cleared
        self._loading_profile = False
        self._current_row = -1
        self._pool = QThreadPool.globalInstance()
        self._active_test_worker: TestConnectionWorker | None = None

        root = QVBoxLayout(self)
        self._tabs = QTabWidget(self)
        self._tabs.addTab(self._build_api_tab(), "模型与 API 配置")
        self._tabs.addTab(self._build_prefs_tab(), "翻译与阅读偏好")
        self._tabs.addTab(self._build_cache_tab(), "本地缓存与数据")
        root.addWidget(self._tabs)

        buttons = QDialogButtonBox(
            QDialogButtonBox.StandardButton.Save | QDialogButtonBox.StandardButton.Cancel
        )
        buttons.button(QDialogButtonBox.StandardButton.Save).setText("保存设置")
        buttons.button(QDialogButtonBox.StandardButton.Cancel).setText("取消")
        buttons.accepted.connect(self._on_save)
        buttons.rejected.connect(self.reject)
        root.addWidget(buttons)

        self._populate_profile_list()
        self._load_prefs()
        self._refresh_cache_stats()

    @property
    def result_config(self) -> AppConfig:
        return self._config

    # ------------------------------------------------------------------ Tab 1: API
    def _build_api_tab(self) -> QWidget:
        page = QWidget()
        layout = QHBoxLayout(page)
        layout.setSpacing(12)

        left = QVBoxLayout()
        left.addWidget(QLabel("接口配置列表"))
        self._profile_list = QListWidget()
        self._profile_list.setMinimumWidth(210)
        self._profile_list.currentRowChanged.connect(self._on_profile_selected)
        left.addWidget(self._profile_list, 1)

        btn_row1 = QHBoxLayout()
        self._btn_add = QPushButton("新建")
        self._btn_dup = QPushButton("复制")
        self._btn_del = QPushButton("删除")
        self._btn_add.clicked.connect(self._add_profile)
        self._btn_dup.clicked.connect(self._duplicate_profile)
        self._btn_del.clicked.connect(self._delete_profile)
        btn_row1.addWidget(self._btn_add)
        btn_row1.addWidget(self._btn_dup)
        btn_row1.addWidget(self._btn_del)
        left.addLayout(btn_row1)

        self._btn_set_default = QPushButton("设为当前使用模型")
        self._btn_set_default.clicked.connect(self._set_active_profile)
        left.addWidget(self._btn_set_default)
        layout.addLayout(left, 0)

        right = QVBoxLayout()
        form = QFormLayout()
        form.setFieldGrowthPolicy(QFormLayout.FieldGrowthPolicy.ExpandingFieldsGrow)

        self._ed_name = QLineEdit()
        self._ed_name.textEdited.connect(self._on_name_edited)
        self._ed_base_url = QLineEdit()
        self._ed_base_url.setPlaceholderText("例如 https://api.deepseek.com/v1")

        key_row = QHBoxLayout()
        self._ed_api_key = QLineEdit()
        self._ed_api_key.setEchoMode(QLineEdit.EchoMode.Password)
        self._ed_api_key.setPlaceholderText("sk-...")
        self._btn_toggle_key = QPushButton("显示")
        self._btn_toggle_key.setCheckable(True)
        self._btn_toggle_key.setFixedWidth(56)
        self._btn_toggle_key.toggled.connect(
            lambda checked: self._ed_api_key.setEchoMode(
                QLineEdit.EchoMode.Normal if checked else QLineEdit.EchoMode.Password
            )
        )
        key_row.addWidget(self._ed_api_key, 1)
        key_row.addWidget(self._btn_toggle_key)

        self._ed_model = QLineEdit()
        self._ed_model.setPlaceholderText("例如 deepseek-chat / gpt-4o-mini / qwen-vl-plus")

        caps_row = QHBoxLayout()
        self._chk_vision = QCheckBox("支持视觉输入 (图片/公式识别)")
        self._chk_stream = QCheckBox("启用流式输出")
        caps_row.addWidget(self._chk_vision)
        caps_row.addWidget(self._chk_stream)
        caps_row.addStretch(1)

        param_row = QHBoxLayout()
        self._sp_temp = QDoubleSpinBox()
        self._sp_temp.setRange(0.0, 2.0)
        self._sp_temp.setSingleStep(0.05)
        self._sp_max_tok = QSpinBox()
        self._sp_max_tok.setRange(256, 32768)
        self._sp_max_tok.setSingleStep(256)
        self._sp_timeout = QSpinBox()
        self._sp_timeout.setRange(10, 600)
        self._sp_retries = QSpinBox()
        self._sp_retries.setRange(0, 5)
        param_row.addWidget(QLabel("Temp:"))
        param_row.addWidget(self._sp_temp)
        param_row.addWidget(QLabel("MaxTok:"))
        param_row.addWidget(self._sp_max_tok)
        param_row.addWidget(QLabel("超时(s):"))
        param_row.addWidget(self._sp_timeout)
        param_row.addWidget(QLabel("重试:"))
        param_row.addWidget(self._sp_retries)

        img_row = QHBoxLayout()
        self._sp_img_dpi = QSpinBox()
        self._sp_img_dpi.setRange(72, 300)
        self._sp_img_max = QSpinBox()
        self._sp_img_max.setRange(800, 3200)
        self._sp_img_max.setSingleStep(100)
        self._cb_img_fmt = QComboBox()
        self._cb_img_fmt.addItems(["jpeg", "png"])
        self._sp_img_qual = QSpinBox()
        self._sp_img_qual.setRange(50, 100)
        img_row.addWidget(QLabel("DPI:"))
        img_row.addWidget(self._sp_img_dpi)
        img_row.addWidget(QLabel("最大边:"))
        img_row.addWidget(self._sp_img_max)
        img_row.addWidget(QLabel("格式:"))
        img_row.addWidget(self._cb_img_fmt)
        img_row.addWidget(QLabel("质量:"))
        img_row.addWidget(self._sp_img_qual)

        self._ed_extra_body = QPlainTextEdit()
        self._ed_extra_body.setMaximumHeight(110)
        self._ed_extra_body.setPlaceholderText('JSON 格式，例如：\n{"enable_thinking": false}')

        extra_helper = QHBoxLayout()
        btn_no_think = QPushButton("填入关闭深度思考示例")
        btn_no_think.clicked.connect(
            lambda: self._ed_extra_body.setPlainText(json.dumps({"enable_thinking": False}, indent=2))
        )
        btn_clear_extra = QPushButton("清空")
        btn_clear_extra.clicked.connect(lambda: self._ed_extra_body.setPlainText("{}"))
        extra_helper.addWidget(btn_no_think)
        extra_helper.addWidget(btn_clear_extra)
        extra_helper.addStretch(1)

        form.addRow("配置名称：", self._ed_name)
        form.addRow("Base URL：", self._ed_base_url)
        form.addRow("API Key：", key_row)
        form.addRow("Model ID：", self._ed_model)
        form.addRow("模型能力：", caps_row)
        form.addRow("请求参数：", param_row)
        form.addRow("视觉图像：", img_row)
        form.addRow("Extra Body：", self._ed_extra_body)
        form.addRow("", extra_helper)
        right.addLayout(form)

        test_row = QHBoxLayout()
        self._btn_test = QPushButton("测试连接")
        self._btn_test.clicked.connect(self._test_current_profile)
        self._lbl_test_status = QLabel("")
        self._lbl_test_status.setWordWrap(True)
        test_row.addWidget(self._btn_test)
        test_row.addWidget(self._lbl_test_status, 1)
        right.addLayout(test_row)
        right.addStretch(1)

        layout.addLayout(right, 1)
        return page

    # ------------------------------------------------------------------ Tab 2: Prefs
    def _build_prefs_tab(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)

        grp_read = QGroupBox("阅读与翻译行为")
        form = QFormLayout(grp_read)

        self._cb_default_mode = QComboBox()
        self._cb_default_mode.addItem("文本提取翻译 (默认低成本)", "text")
        self._cb_default_mode.addItem("视觉识别翻译 (复杂公式/扫描版)", "vision")

        self._chk_auto_trans = QCheckBox("翻页后自动触发翻译（未命中缓存时）")
        self._sp_auto_delay = QSpinBox()
        self._sp_auto_delay.setRange(100, 3000)
        self._sp_auto_delay.setSingleStep(50)
        self._sp_auto_delay.setSuffix(" ms")

        self._cb_theme = QComboBox()
        self._cb_theme.addItem("学术浅色 (护眼米白)", "light")
        self._cb_theme.addItem("深色夜间", "dark")

        self._sp_font_size = QSpinBox()
        self._sp_font_size.setRange(11, 30)
        self._sp_font_size.setSuffix(" px")

        self._chk_strip_think = QCheckBox("自动隐藏推理模型的 <think>...</think> 思考过程")
        self._chk_cache_enabled = QCheckBox("启用本地 SQLite 译文缓存（推荐）")

        form.addRow("默认翻译模式：", self._cb_default_mode)
        form.addRow("自动翻译：", self._chk_auto_trans)
        form.addRow("翻页防抖延迟：", self._sp_auto_delay)
        form.addRow("界面主题：", self._cb_theme)
        form.addRow("译文字号：", self._sp_font_size)
        form.addRow("输出清理：", self._chk_strip_think)
        form.addRow("缓存开关：", self._chk_cache_enabled)
        layout.addWidget(grp_read)

        grp_prompt = QGroupBox("自定义系统提示词（留空则使用内置理工科专业翻译提示词）")
        p_layout = QVBoxLayout(grp_prompt)
        self._ed_prompt = QPlainTextEdit()
        self._ed_prompt.setPlaceholderText("留空使用内置提示词（覆盖固体力学、连续介质力学、热力学、流体、电磁、等离子体、传热、数值计算）")
        p_layout.addWidget(self._ed_prompt, 1)

        p_btns = QHBoxLayout()
        btn_fill_default = QPushButton("加载内置提示词以便微调")
        btn_fill_default.clicked.connect(lambda: self._ed_prompt.setPlainText(DEFAULT_SYSTEM_PROMPT))
        btn_reset_prompt = QPushButton("恢复默认（清空自定义）")
        btn_reset_prompt.clicked.connect(lambda: self._ed_prompt.setPlainText(""))
        p_btns.addWidget(btn_fill_default)
        p_btns.addWidget(btn_reset_prompt)
        p_btns.addStretch(1)
        p_layout.addLayout(p_btns)
        layout.addWidget(grp_prompt, 1)
        return page

    # ------------------------------------------------------------------ Tab 3: Cache
    def _build_cache_tab(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)

        grp_info = QGroupBox("本地数据与缓存统计")
        form = QFormLayout(grp_info)
        self._lbl_cfg_path = QLabel(str(get_config_path()))
        self._lbl_cfg_path.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self._lbl_db_path = QLabel(str(self._cache.db_path))
        self._lbl_db_path.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self._lbl_stats = QLabel("统计中...")
        form.addRow("配置文件：", self._lbl_cfg_path)
        form.addRow("缓存数据库：", self._lbl_db_path)
        form.addRow("缓存统计：", self._lbl_stats)
        layout.addWidget(grp_info)

        btn_row = QHBoxLayout()
        btn_open_dir = QPushButton("打开数据目录")
        btn_open_dir.clicked.connect(
            lambda: QDesktopServices.openUrl(QUrl.fromLocalFile(str(get_user_data_dir())))
        )
        btn_clear_doc = QPushButton("清空当前文档缓存")
        btn_clear_doc.setEnabled(bool(self._current_doc_hash))
        btn_clear_doc.clicked.connect(self._clear_current_doc_cache)
        btn_clear_all = QPushButton("清空全部缓存")
        btn_clear_all.setObjectName("dangerBtn")
        btn_clear_all.clicked.connect(self._clear_all_cache)

        btn_row.addWidget(btn_open_dir)
        btn_row.addWidget(btn_clear_doc)
        btn_row.addWidget(btn_clear_all)
        btn_row.addStretch(1)
        layout.addLayout(btn_row)

        tip = QLabel(
            "说明：译文缓存按「文档指纹 + 页码 + 翻译模式 + 模型/接口 + 提示词哈希」独立索引。\n"
            "断网时仍可正常浏览 PDF、查阅所有已缓存译文并使用本地 KaTeX 渲染数学公式。"
        )
        tip.setWordWrap(True)
        tip.setStyleSheet("opacity: 0.75; margin-top: 8px;")
        layout.addWidget(tip)
        layout.addStretch(1)
        return page

    # ------------------------------------------------------------------ Profile logic
    def _populate_profile_list(self) -> None:
        self._profile_list.blockSignals(True)
        self._profile_list.clear()
        select_row = 0
        for idx, p in enumerate(self._config.profiles):
            mark = "★ " if p.id == self._config.active_profile_id else ""
            vis = " [视觉]" if p.supports_vision else ""
            self._profile_list.addItem(QListWidgetItem(f"{mark}{p.name}{vis}"))
            if p.id == self._config.active_profile_id:
                select_row = idx
        self._profile_list.blockSignals(False)
        if self._config.profiles:
            self._current_row = -1
            self._profile_list.setCurrentRow(select_row)

    def _refresh_list_labels(self) -> None:
        for idx, p in enumerate(self._config.profiles):
            item = self._profile_list.item(idx)
            if item:
                mark = "★ " if p.id == self._config.active_profile_id else ""
                vis = " [视觉]" if p.supports_vision else ""
                item.setText(f"{mark}{p.name}{vis}")

    def _commit_current_profile(self, *, strict_json: bool = False) -> bool:
        if self._loading_profile or not (0 <= self._current_row < len(self._config.profiles)):
            return True
        raw_extra = self._ed_extra_body.toPlainText().strip()
        extra_dict = {}
        if raw_extra:
            try:
                parsed = json.loads(raw_extra)
                if not isinstance(parsed, dict):
                    raise ValueError("Extra Body 必须是 JSON 对象 ({...})")
                extra_dict = parsed
            except Exception as exc:
                if strict_json:
                    QMessageBox.warning(self, "Extra Body 格式错误", f"请修正 JSON 格式：\n{exc}")
                    return False
                return True

        p = self._config.profiles[self._current_row]
        p.name = self._ed_name.text().strip() or "未命名模型"
        p.base_url = self._ed_base_url.text().strip()
        p.api_key = self._ed_api_key.text().strip()
        p.model = self._ed_model.text().strip()
        p.supports_vision = self._chk_vision.isChecked()
        p.stream = self._chk_stream.isChecked()
        p.temperature = float(self._sp_temp.value())
        p.max_tokens = int(self._sp_max_tok.value())
        p.timeout = int(self._sp_timeout.value())
        p.max_retries = int(self._sp_retries.value())
        p.image_dpi = int(self._sp_img_dpi.value())
        p.image_max_dim = int(self._sp_img_max.value())
        p.image_format = self._cb_img_fmt.currentText()
        p.image_quality = int(self._sp_img_qual.value())
        p.extra_body = extra_dict
        self._refresh_list_labels()
        return True

    def _on_profile_selected(self, row: int) -> None:
        if self._current_row >= 0:
            self._commit_current_profile(strict_json=False)
        self._current_row = row
        if not (0 <= row < len(self._config.profiles)):
            return
        p = self._config.profiles[row]
        self._loading_profile = True
        try:
            self._ed_name.setText(p.name)
            self._ed_base_url.setText(p.base_url)
            self._ed_api_key.setText(p.api_key)
            self._ed_model.setText(p.model)
            self._chk_vision.setChecked(p.supports_vision)
            self._chk_stream.setChecked(p.stream)
            self._sp_temp.setValue(p.temperature)
            self._sp_max_tok.setValue(p.max_tokens)
            self._sp_timeout.setValue(p.timeout)
            self._sp_retries.setValue(p.max_retries)
            self._sp_img_dpi.setValue(p.image_dpi)
            self._sp_img_max.setValue(p.image_max_dim)
            self._cb_img_fmt.setCurrentText(p.image_format)
            self._sp_img_qual.setValue(p.image_quality)
            self._ed_extra_body.setPlainText(
                json.dumps(p.extra_body, ensure_ascii=False, indent=2) if p.extra_body else "{}"
            )
            self._lbl_test_status.setText("")
        finally:
            self._loading_profile = False

    def _on_name_edited(self, text: str) -> None:
        if 0 <= self._current_row < len(self._config.profiles):
            self._config.profiles[self._current_row].name = text.strip() or "未命名模型"
            self._refresh_list_labels()

    def _add_profile(self) -> None:
        self._commit_current_profile()
        new_p = ApiProfile(
            id=uuid.uuid4().hex[:8],
            name="新模型配置",
            base_url="https://api.openai.com/v1",
            api_key="",
            model="",
            supports_vision=False,
        )
        self._config.profiles.append(new_p)
        self._populate_profile_list()
        self._profile_list.setCurrentRow(len(self._config.profiles) - 1)

    def _duplicate_profile(self) -> None:
        if not (0 <= self._current_row < len(self._config.profiles)):
            return
        self._commit_current_profile()
        dup = copy.deepcopy(self._config.profiles[self._current_row])
        dup.id = uuid.uuid4().hex[:8]
        dup.name = f"{dup.name} (副本)"
        self._config.profiles.append(dup)
        self._populate_profile_list()
        self._profile_list.setCurrentRow(len(self._config.profiles) - 1)

    def _delete_profile(self) -> None:
        if len(self._config.profiles) <= 1:
            QMessageBox.information(self, "无法删除", "至少需要保留一个模型配置。")
            return
        row = self._current_row
        if not (0 <= row < len(self._config.profiles)):
            return
        removed = self._config.profiles.pop(row)
        if removed.id == self._config.active_profile_id:
            self._config.active_profile_id = self._config.profiles[0].id
        self._current_row = -1
        self._populate_profile_list()

    def _set_active_profile(self) -> None:
        if 0 <= self._current_row < len(self._config.profiles):
            self._config.active_profile_id = self._config.profiles[self._current_row].id
            self._refresh_list_labels()

    def _test_current_profile(self) -> None:
        if not self._commit_current_profile(strict_json=True):
            return
        if not (0 <= self._current_row < len(self._config.profiles)):
            return
        prof = copy.deepcopy(self._config.profiles[self._current_row])
        self._btn_test.setEnabled(False)
        self._lbl_test_status.setStyleSheet("")
        self._lbl_test_status.setText("正在测试连接...")
        worker = TestConnectionWorker(prof)
        worker.signals.finished.connect(self._on_test_finished)
        self._active_test_worker = worker
        self._pool.start(worker)

    def _on_test_finished(self, ok: bool, msg: str) -> None:
        self._btn_test.setEnabled(True)
        color = "#1f6f3d" if ok else "#b83a32"
        self._lbl_test_status.setStyleSheet(f"color: {color};")
        self._lbl_test_status.setText(msg)

    # ------------------------------------------------------------------ Prefs & Cache
    def _load_prefs(self) -> None:
        prefs = self._config.preferences
        idx = self._cb_default_mode.findData(prefs.default_mode)
        self._cb_default_mode.setCurrentIndex(max(0, idx))
        self._chk_auto_trans.setChecked(prefs.auto_translate)
        self._sp_auto_delay.setValue(prefs.auto_translate_delay_ms)
        tidx = self._cb_theme.findData(prefs.theme)
        self._cb_theme.setCurrentIndex(max(0, tidx))
        self._sp_font_size.setValue(prefs.translation_font_size)
        self._chk_strip_think.setChecked(prefs.strip_thinking_tags)
        self._chk_cache_enabled.setChecked(prefs.cache_enabled)
        self._ed_prompt.setPlainText(prefs.custom_system_prompt)

    def _refresh_cache_stats(self) -> None:
        st = self._cache.stats()
        self._lbl_stats.setText(
            f"共 {st['entries']} 页译文 · {st['docs']} 篇文档 · "
            f"累计 Token {st['prompt_tokens'] + st['completion_tokens']:,} "
            f"(入 {st['prompt_tokens']:,} / 出 {st['completion_tokens']:,}) · "
            f"占用 {_format_bytes(st['size_bytes'])}"
        )

    def _clear_current_doc_cache(self) -> None:
        if not self._current_doc_hash:
            return
        reply = QMessageBox.question(self, "确认清空", "确定要删除当前 PDF 的所有本地译文缓存吗？")
        if reply == QMessageBox.StandardButton.Yes:
            self._cache.delete_document(self._current_doc_hash)
            self._refresh_cache_stats()
            if self._on_cache_cleared:
                self._on_cache_cleared()

    def _clear_all_cache(self) -> None:
        reply = QMessageBox.question(self, "确认清空", "确定要清空全部本地译文缓存吗？此操作不可撤销。")
        if reply == QMessageBox.StandardButton.Yes:
            self._cache.clear_all()
            self._refresh_cache_stats()
            if self._on_cache_cleared:
                self._on_cache_cleared()

    def _on_save(self) -> None:
        if not self._commit_current_profile(strict_json=True):
            return
        prefs = self._config.preferences
        prefs.default_mode = self._cb_default_mode.currentData() or "text"
        prefs.auto_translate = self._chk_auto_trans.isChecked()
        prefs.auto_translate_delay_ms = int(self._sp_auto_delay.value())
        prefs.theme = self._cb_theme.currentData() or "light"
        prefs.translation_font_size = int(self._sp_font_size.value())
        prefs.strip_thinking_tags = self._chk_strip_think.isChecked()
        prefs.cache_enabled = self._chk_cache_enabled.isChecked()
        prefs.custom_system_prompt = self._ed_prompt.toPlainText().strip()
        self.accept()
