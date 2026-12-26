"""Smooth HiDPI PDF page viewer with zoom, fit modes, wheel edge paging, and region copy."""

from __future__ import annotations

import time
from typing import Callable

from PySide6.QtCore import QPoint, QRect, Qt, Signal
from PySide6.QtGui import (
    QColor,
    QGuiApplication,
    QImage,
    QMouseEvent,
    QPainter,
    QPen,
    QPixmap,
    QWheelEvent,
)
from PySide6.QtWidgets import (
    QMenu,
    QScrollArea,
    QSizePolicy,
    QWidget,
)

from sciread.pdf_service import RenderedPage


class _PdfCanvas(QWidget):
    """Draws the rendered PDF page pixmap with paper shadow and selection rectangle."""

    regionSelected = Signal(tuple)  # (x0, y0, x1, y1) normalized in [0, 1]
    copyPageRequested = Signal()
    fitWidthRequested = Signal()
    fitPageRequested = Signal()
    nextPageRequested = Signal()
    prevPageRequested = Signal()

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._pixmap: QPixmap | None = None
        self._logical_w: int = 0
        self._logical_h: int = 0
        self._margin: int = 16
        self._dragging: bool = False
        self._drag_start = QPoint()
        self._drag_end = QPoint()
        self._dark_theme: bool = False
        self.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Fixed)
        self.setCursor(Qt.CursorShape.CrossCursor)
        self.setMouseTracking(False)

    def set_theme(self, theme: str) -> None:
        self._dark_theme = theme == "dark"
        self.update()

    def set_page_image(self, rendered: RenderedPage) -> None:
        fmt = QImage.Format.Format_RGBA8888 if rendered.is_rgba else QImage.Format.Format_RGB888
        img = QImage(
            rendered.samples,
            rendered.width,
            rendered.height,
            rendered.stride,
            fmt,
        ).copy()
        img.setDevicePixelRatio(rendered.dpr)
        pm = QPixmap.fromImage(img)
        self._pixmap = pm
        self._logical_w = max(1, round(rendered.width / rendered.dpr))
        self._logical_h = max(1, round(rendered.height / rendered.dpr))
        self.setFixedSize(self._logical_w + self._margin * 2, self._logical_h + self._margin * 2)
        self._dragging = False
        self.update()

    def clear_page(self) -> None:
        self._pixmap = None
        self._logical_w = 0
        self._logical_h = 0
        self.setFixedSize(300, 300)
        self.update()

    def _page_rect(self) -> QRect:
        return QRect(self._margin, self._margin, self._logical_w, self._logical_h)

    def paintEvent(self, event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)

        if self._pixmap is None:
            p.setPen(QColor("#8a929c" if not self._dark_theme else "#788292"))
            p.drawText(self.rect(), Qt.AlignmentFlag.AlignCenter, "打开 PDF 文件开始阅读 (Ctrl+O)")
            return

        pr = self._page_rect()
        # Subtle paper drop shadow
        shadow_color = QColor(0, 0, 0, 40 if not self._dark_theme else 90)
        p.fillRect(pr.adjusted(3, 4, 4, 5), shadow_color)
        # Paper border
        p.fillRect(pr, QColor("#ffffff"))
        p.drawPixmap(pr, self._pixmap)
        p.setPen(QPen(QColor("#c8c3b8" if not self._dark_theme else "#3a4250"), 1))
        p.drawRect(pr.adjusted(0, 0, -1, -1))

        if self._dragging:
            sel = QRect(self._drag_start, self._drag_end).normalized().intersected(pr)
            if sel.width() > 2 and sel.height() > 2:
                p.fillRect(sel, QColor(44, 94, 138, 45))
                p.setPen(QPen(QColor("#2c5e8a"), 1.5, Qt.PenStyle.DashLine))
                p.drawRect(sel)

    def mousePressEvent(self, event: QMouseEvent) -> None:  # noqa: N802
        if event.button() == Qt.MouseButton.LeftButton and self._pixmap is not None:
            pr = self._page_rect()
            if pr.contains(event.position().toPoint()):
                self._dragging = True
                self._drag_start = event.position().toPoint()
                self._drag_end = self._drag_start
                self.update()
                return
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event: QMouseEvent) -> None:  # noqa: N802
        if self._dragging:
            self._drag_end = event.position().toPoint()
            self.update()
            return
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event: QMouseEvent) -> None:  # noqa: N802
        if event.button() == Qt.MouseButton.LeftButton and self._dragging:
            self._dragging = False
            pr = self._page_rect()
            sel = QRect(self._drag_start, event.position().toPoint()).normalized().intersected(pr)
            self.update()
            if sel.width() > 8 and sel.height() > 8 and pr.width() > 0 and pr.height() > 0:
                nx0 = (sel.left() - pr.left()) / pr.width()
                ny0 = (sel.top() - pr.top()) / pr.height()
                nx1 = (sel.right() - pr.left()) / pr.width()
                ny1 = (sel.bottom() - pr.top()) / pr.height()
                self.regionSelected.emit((nx0, ny0, nx1, ny1))
            return
        super().mouseReleaseEvent(event)

    def contextMenuEvent(self, event) -> None:  # noqa: N802
        if self._pixmap is None:
            return
        menu = QMenu(self)
        act_copy = menu.addAction("复制本页全部原文")
        menu.addSeparator()
        act_fw = menu.addAction("适合宽度")
        act_fp = menu.addAction("适合页面")
        menu.addSeparator()
        act_prev = menu.addAction("上一页")
        act_next = menu.addAction("下一页")

        chosen = menu.exec(event.globalPos())
        if chosen == act_copy:
            self.copyPageRequested.emit()
        elif chosen == act_fw:
            self.fitWidthRequested.emit()
        elif chosen == act_fp:
            self.fitPageRequested.emit()
        elif chosen == act_prev:
            self.prevPageRequested.emit()
        elif chosen == act_next:
            self.nextPageRequested.emit()


class PdfViewer(QScrollArea):
    """Scrollable PDF page container handling zoom, fit modes, wheel edge paging, and text copy."""

    pageTurnRequested = Signal(int)      # -1 or +1
    zoomRequested = Signal(float, str)   # scale, fit_mode ("custom"|"fit_width"|"fit_page")
    regionTextRequested = Signal(tuple)  # normalized (nx0, ny0, nx1, ny1)
    copyPageRequested = Signal()

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("pdfScroll")
        self.setWidgetResizable(False)
        self.setAlignment(Qt.AlignmentFlag.AlignHCenter | Qt.AlignmentFlag.AlignTop)
        self._canvas = _PdfCanvas(self)
        self.setWidget(self._canvas)

        self._zoom: float = 1.25
        self._fit_mode: str = "fit_width"
        self._page_size_pt: tuple[float, float] = (595.0, 842.0)
        self._last_edge_turn: float = 0.0
        self._resize_callback: Callable[[], None] | None = None

        self._canvas.regionSelected.connect(self.regionTextRequested)
        self._canvas.copyPageRequested.connect(self.copyPageRequested)
        self._canvas.fitWidthRequested.connect(lambda: self.set_fit_mode("fit_width"))
        self._canvas.fitPageRequested.connect(lambda: self.set_fit_mode("fit_page"))
        self._canvas.prevPageRequested.connect(lambda: self.pageTurnRequested.emit(-1))
        self._canvas.nextPageRequested.connect(lambda: self.pageTurnRequested.emit(1))

    @property
    def zoom(self) -> float:
        return self._zoom

    @property
    def fit_mode(self) -> str:
        return self._fit_mode

    def set_theme(self, theme: str) -> None:
        self._canvas.set_theme(theme)

    def set_page_size_pt(self, width_pt: float, height_pt: float) -> None:
        self._page_size_pt = (max(10.0, width_pt), max(10.0, height_pt))

    def compute_effective_scale(self) -> float:
        pw, ph = self._page_size_pt
        vw = max(120, self.viewport().width() - 40)
        vh = max(120, self.viewport().height() - 40)
        if self._fit_mode == "fit_width":
            return max(0.25, min(5.0, vw / pw))
        if self._fit_mode == "fit_page":
            return max(0.25, min(5.0, min(vw / pw, vh / ph)))
        return max(0.25, min(5.0, self._zoom))

    def set_fit_mode(self, mode: str) -> None:
        if mode not in ("custom", "fit_width", "fit_page"):
            return
        self._fit_mode = mode
        eff = self.compute_effective_scale()
        self._zoom = eff
        self.zoomRequested.emit(eff, self._fit_mode)

    def set_zoom(self, scale: float) -> None:
        self._fit_mode = "custom"
        self._zoom = max(0.25, min(5.0, float(scale)))
        self.zoomRequested.emit(self._zoom, self._fit_mode)

    def zoom_in(self) -> None:
        self.set_zoom(self.compute_effective_scale() * 1.18)

    def zoom_out(self) -> None:
        self.set_zoom(self.compute_effective_scale() / 1.18)

    def display_page(self, rendered: RenderedPage, *, reset_scroll: bool = False) -> None:
        self._canvas.set_page_image(rendered)
        if reset_scroll:
            self.verticalScrollBar().setValue(0)
            self.horizontalScrollBar().setValue(0)

    def clear_page(self) -> None:
        self._canvas.clear_page()

    def copy_to_clipboard(self, text: str) -> None:
        if text:
            QGuiApplication.clipboard().setText(text)

    def wheelEvent(self, event: QWheelEvent) -> None:  # noqa: N802
        # Ctrl + Wheel zooms smoothly
        if event.modifiers() & Qt.KeyboardModifier.ControlModifier:
            dy = event.angleDelta().y()
            if dy > 0:
                self.zoom_in()
            elif dy < 0:
                self.zoom_out()
            event.accept()
            return

        # Scroll-edge page turning with cooldown to prevent skipping pages accidentally
        vbar = self.verticalScrollBar()
        dy = event.angleDelta().y()
        now = time.monotonic()
        if dy < 0 and vbar.value() >= vbar.maximum() and now - self._last_edge_turn > 0.35:
            # Only turn when already at bottom (or page fits completely inside viewport)
            self._last_edge_turn = now
            self.pageTurnRequested.emit(1)
            event.accept()
            return
        if dy > 0 and vbar.value() <= vbar.minimum() and now - self._last_edge_turn > 0.35:
            self._last_edge_turn = now
            self.pageTurnRequested.emit(-1)
            event.accept()
            return

        super().wheelEvent(event)
