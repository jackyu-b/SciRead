"""Qt background workers for non-blocking PDF rendering and AI translation."""

from __future__ import annotations

import threading
from PySide6.QtCore import QObject, QRunnable, Signal

from sciread.config import ApiProfile
from sciread.pdf_service import PdfDocumentService, RenderedPage
from sciread.translator import TranslationError, TranslationResult, test_profile_connection, translate_page


class RenderSignals(QObject):
    finished = Signal(int, object)  # request_id, RenderedPage
    failed = Signal(int, str)       # request_id, error_message


class PdfRenderWorker(QRunnable):
    def __init__(
        self,
        request_id: int,
        pdf_service: PdfDocumentService,
        page_index: int,
        scale: float,
        dpr: float,
        cancel_event: threading.Event,
    ) -> None:
        super().__init__()
        self.request_id = request_id
        self.pdf_service = pdf_service
        self.page_index = page_index
        self.scale = scale
        self.dpr = dpr
        self.cancel_event = cancel_event
        self.signals = RenderSignals()

    def run(self) -> None:
        if self.cancel_event.is_set():
            return
        try:
            rendered: RenderedPage = self.pdf_service.render_page(
                self.page_index, self.scale, self.dpr
            )
            if not self.cancel_event.is_set():
                self.signals.finished.emit(self.request_id, rendered)
        except Exception as exc:
            if not self.cancel_event.is_set():
                self.signals.failed.emit(self.request_id, str(exc))


class TranslateSignals(QObject):
    chunk = Signal(int, str)         # request_id, partial_markdown
    finished = Signal(int, object, int)  # request_id, TranslationResult, source_chars
    failed = Signal(int, str, str)   # request_id, error_kind, error_message


class TranslateWorker(QRunnable):
    def __init__(
        self,
        request_id: int,
        pdf_service: PdfDocumentService,
        doc_hash: str,
        page_index: int,
        mode: str,
        profile: ApiProfile,
        custom_system_prompt: str,
        strip_thinking_tags: bool,
        cancel_event: threading.Event,
    ) -> None:
        super().__init__()
        self.request_id = request_id
        self.pdf_service = pdf_service
        self.doc_hash = doc_hash
        self.page_index = page_index
        self.mode = mode
        self.profile = profile
        self.custom_system_prompt = custom_system_prompt
        self.strip_thinking_tags = strip_thinking_tags
        self.cancel_event = cancel_event
        self.signals = TranslateSignals()

    def run(self) -> None:
        if self.cancel_event.is_set():
            return
        try:
            source_text = ""
            image_data_url = ""
            source_chars = 0

            if self.mode == "vision":
                if not self.profile.supports_vision:
                    raise TranslationError(
                        f"当前模型「{self.profile.name}」未启用视觉输入支持。请切换支持视觉的模型，或在设置中勾选“支持视觉输入”。",
                        kind="vision_unsupported",
                    )
                img = self.pdf_service.render_page_for_vision(
                    self.page_index,
                    dpi=self.profile.image_dpi,
                    max_dim=self.profile.image_max_dim,
                    image_format=self.profile.image_format,
                    jpeg_quality=self.profile.image_quality,
                )
                image_data_url = img.data_url
                source_chars = img.size_bytes
            else:
                source_text = self.pdf_service.extract_page_text(self.page_index)
                source_chars = len(source_text)

            if self.cancel_event.is_set():
                return

            def _emit_chunk(partial: str) -> None:
                if not self.cancel_event.is_set():
                    self.signals.chunk.emit(self.request_id, partial)

            result: TranslationResult = translate_page(
                self.profile,
                self.mode,
                source_text=source_text,
                image_data_url=image_data_url,
                custom_system_prompt=self.custom_system_prompt,
                strip_thinking_tags=self.strip_thinking_tags,
                cancel_event=self.cancel_event,
                on_chunk=_emit_chunk,
            )
            if not self.cancel_event.is_set():
                self.signals.finished.emit(self.request_id, result, source_chars)
        except TranslationError as te:
            if te.kind != "cancelled" and not self.cancel_event.is_set():
                self.signals.failed.emit(self.request_id, te.kind, te.message)
        except Exception as exc:
            if not self.cancel_event.is_set():
                self.signals.failed.emit(self.request_id, "unknown", str(exc))


class TestConnSignals(QObject):
    finished = Signal(bool, str)


class TestConnectionWorker(QRunnable):
    def __init__(self, profile: ApiProfile) -> None:
        super().__init__()
        self.profile = profile
        self.signals = TestConnSignals()

    def run(self) -> None:
        ok, msg = test_profile_connection(self.profile)
        self.signals.finished.emit(ok, msg)
