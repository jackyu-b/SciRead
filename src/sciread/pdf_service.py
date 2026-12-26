"""PyMuPDF wrapper: document management, HiDPI rendering, LRU cache, column-aware extraction."""

from __future__ import annotations

import base64
import hashlib
import re
import threading
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

import pymupdf

LIGATURE_MAP = str.maketrans(
    {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\ufb05": "st",
        "\ufb06": "st",
        "\u00a0": " ",
        "\u200b": "",
        "\u00ad": "",  # soft hyphen
    }
)

# Common hyphenated scientific prefixes that usually keep their hyphen at line break
KEEP_HYPHEN_PREFIXES = (
    "non-",
    "sub-",
    "pre-",
    "post-",
    "semi-",
    "multi-",
    "quasi-",
    "pseudo-",
    "macro-",
    "micro-",
    "nano-",
    "cross-",
    "self-",
    "co-",
    "counter-",
    "inter-",
    "intra-",
    "two-",
    "three-",
    "one-",
    "first-",
    "second-",
    "third-",
    "steady-",
    "time-",
    "space-",
    "high-",
    "low-",
    "finite-",
    "zero-",
    "well-",
    "ill-",
)

# Characters suggesting a line is an equation or standalone math/symbol expression
_MATH_LINE_RE = re.compile(
    r"(=|≈|≡|≤|≥|±|∂|∇|∫|∑|∏|√|∞|→|↦|∈|∀|∃|\(\d+[a-z]?\)\s*$)"
)
_LIST_START_RE = re.compile(r"^(\d+[\.\)]\s+|\(\d+\)\s+|[•·▪■◦–—-]\s+|[a-zA-Z]\)\s+)")
_HEADING_NUM_RE = re.compile(r"^(\d+(?:\.\d+)*\.?\s+[A-Z]|[IVX]+\.\s+[A-Z]|Abstract\b|Introduction\b|Conclusion|References\b|Appendix\b)")


@dataclass
class RenderedPage:
    page_index: int
    scale: float
    dpr: float
    width: int
    height: int
    stride: int
    samples: bytes
    is_rgba: bool = False


@dataclass
class VisionImage:
    mime_type: str
    data_b64: str
    width: int
    height: int
    size_bytes: int

    @property
    def data_url(self) -> str:
        return f"data:{self.mime_type};base64,{self.data_b64}"


def compute_doc_fingerprint(file_path: Path) -> str:
    """Compute a fast, stable SHA-256 fingerprint for a PDF file."""
    stat = file_path.stat()
    hasher = hashlib.sha256()
    hasher.update(str(stat.st_size).encode("ascii"))
    chunk = 65536
    with file_path.open("rb") as f:
        head = f.read(chunk)
        hasher.update(head)
        if stat.st_size > chunk:
            f.seek(max(0, stat.st_size - chunk))
            tail = f.read(chunk)
            hasher.update(tail)
    return hasher.hexdigest()[:20]


@dataclass
class _BlockItem:
    x0: float
    y0: float
    x1: float
    y1: float
    lines: list[tuple[str, float]]  # (line_text, avg_font_size)
    text: str

    @property
    def width(self) -> float:
        return self.x1 - self.x0

    @property
    def height(self) -> float:
        return self.y1 - self.y0

    @property
    def center_x(self) -> float:
        return 0.5 * (self.x0 + self.x1)


def _clean_text(s: str) -> str:
    s = s.translate(LIGATURE_MAP)
    s = re.sub(r"[ \t]+", " ", s)
    return s.strip()


def _join_block_lines(lines: list[tuple[str, float]]) -> str:
    """Join wrapped PDF lines inside a single text block, handling hyphenation and equations."""
    if not lines:
        return ""
    texts = [_clean_text(t) for t, _ in lines if _clean_text(t)]
    if not texts:
        return ""

    out: list[str] = [texts[0]]
    for nxt in texts[1:]:
        prev = out[-1]
        # Keep line break for list items, headings, or likely standalone equations
        if _LIST_START_RE.match(nxt) or _HEADING_NUM_RE.match(nxt):
            out.append(nxt)
            continue
        prev_math = bool(_MATH_LINE_RE.search(prev)) and len(prev) < 90
        nxt_math = bool(_MATH_LINE_RE.search(nxt)) and len(nxt) < 90
        if (prev_math and re.search(r"\(\d+[a-z]?\)\s*$", prev)) or (
            nxt_math and (nxt.startswith("=") or nxt.startswith("+") or re.search(r"\(\d+[a-z]?\)\s*$", nxt))
        ):
            out.append(nxt)
            continue

        # De-hyphenation across line break: "conti-" + "nuum" -> "continuum"
        if prev.endswith("-") and len(prev) >= 2 and prev[-2].isalpha() and nxt and nxt[0].islower():
            last_word = re.split(r"[\s(\[{/]+", prev)[-1].lower()
            if any(last_word.startswith(pref) for pref in KEEP_HYPHEN_PREFIXES):
                out[-1] = prev + nxt
            else:
                out[-1] = prev[:-1] + nxt
            continue

        # Also handle soft/em-hyphen unicode hyphen U+2010
        if prev.endswith("\u2010") and len(prev) >= 2 and prev[-2].isalpha() and nxt and nxt[0].islower():
            out[-1] = prev[:-1] + nxt
            continue

        # Normal space join
        out[-1] = f"{prev} {nxt}"

    return "\n".join(out)


def _order_blocks_column_aware(
    blocks: list[_BlockItem], page_width: float, page_height: float = 0.0
) -> list[_BlockItem]:
    """Order text blocks for single-column, two-column, or mixed academic layouts."""
    if len(blocks) <= 1 or page_width <= 0:
        return sorted(blocks, key=lambda b: (b.y0, b.x0))

    # Separate running header & bottom footer/page-number blocks so they never split columns
    headers: list[_BlockItem] = []
    footers: list[_BlockItem] = []
    body_blocks: list[_BlockItem] = []
    if page_height > 0:
        for b in blocks:
            if b.height < 28 and b.y1 < page_height * 0.055:
                headers.append(b)
            elif b.height < 36 and b.y0 > page_height * 0.91:
                footers.append(b)
            else:
                body_blocks.append(b)
    else:
        body_blocks = list(blocks)

    headers.sort(key=lambda b: (b.y0, b.x0))
    footers.sort(key=lambda b: (b.y0, b.x0))

    mid = page_width * 0.5
    # Classify blocks that clearly live in left or right column vs spanning full width
    left_candidates: list[_BlockItem] = []
    right_candidates: list[_BlockItem] = []
    span_blocks: list[_BlockItem] = []

    for b in body_blocks:
        crosses_mid = b.x0 < (mid - page_width * 0.04) and b.x1 > (mid + page_width * 0.04)
        wide = b.width > page_width * 0.56
        if crosses_mid and wide:
            span_blocks.append(b)
        elif b.center_x < mid and b.x1 <= mid + page_width * 0.045:
            left_candidates.append(b)
        elif b.center_x >= mid and b.x0 >= mid - page_width * 0.045:
            right_candidates.append(b)
        else:
            span_blocks.append(b)

    # Verify this page actually has a two-column structure (overlapping Y ranges between L and R)
    has_two_columns = False
    if len(left_candidates) >= 2 and len(right_candidates) >= 2:
        overlaps = 0
        for lb in left_candidates:
            for rb in right_candidates:
                overlap_y = min(lb.y1, rb.y1) - max(lb.y0, rb.y0)
                if overlap_y > 8.0:
                    overlaps += 1
                    break
        if overlaps >= 1:
            has_two_columns = True

    if not has_two_columns:
        return headers + sorted(body_blocks, key=lambda b: (round(b.y0, 1), b.x0)) + footers

    # Split page into horizontal bands separated by full-width spanning blocks
    span_sorted = sorted(span_blocks, key=lambda b: (b.y0, b.x0))
    # Merge vertically adjacent bands by each spanning block's y interval
    col_blocks = left_candidates + right_candidates
    ordered: list[_BlockItem] = []

    def _emit_region(y_min: float, y_max: float) -> None:
        l_part = [b for b in left_candidates if y_min <= 0.5 * (b.y0 + b.y1) < y_max]
        r_part = [b for b in right_candidates if y_min <= 0.5 * (b.y0 + b.y1) < y_max]
        l_part.sort(key=lambda b: (b.y0, b.x0))
        r_part.sort(key=lambda b: (b.y0, b.x0))
        ordered.extend(l_part)
        ordered.extend(r_part)

    cursor_y = -1e9
    for sb in span_sorted:
        sb_mid = 0.5 * (sb.y0 + sb.y1)
        # Only split columns if the spanning block is meaningfully tall or clearly wide
        if sb.width > page_width * 0.56:
            _emit_region(cursor_y, sb.y0 + 1.0)
            ordered.append(sb)
            cursor_y = sb.y0 + 1.0
        else:
            # Put short ambiguous block (e.g. equation number / centered title) in order
            _emit_region(cursor_y, sb_mid)
            ordered.append(sb)
            cursor_y = sb_mid

    _emit_region(cursor_y, 1e9)

    # Safety check: ensure no block lost or duplicated
    seen_ids = set()
    final: list[_BlockItem] = []
    for b in ordered:
        if id(b) not in seen_ids:
            seen_ids.add(id(b))
            final.append(b)
    for b in col_blocks + span_blocks:
        if id(b) not in seen_ids:
            seen_ids.add(id(b))
            final.append(b)
    return headers + final + footers


class PdfDocumentService:
    """Thread-safe PyMuPDF service with bounded LRU page render cache."""

    def __init__(self, max_cache_bytes: int = 96 * 1024 * 1024, max_cache_pages: int = 12) -> None:
        self._lock = threading.RLock()
        self._doc: pymupdf.Document | None = None
        self.file_path: Path | None = None
        self.doc_hash: str = ""
        self.page_count: int = 0
        self.toc: list[list] = []
        self._render_cache: OrderedDict[tuple[int, int, int], RenderedPage] = OrderedDict()
        self._cache_bytes: int = 0
        self._max_cache_bytes = max_cache_bytes
        self._max_cache_pages = max_cache_pages

    @property
    def is_open(self) -> bool:
        with self._lock:
            return self._doc is not None

    def open(self, file_path: str | Path) -> str:
        path = Path(file_path).resolve()
        if not path.exists():
            raise FileNotFoundError(f"PDF 文件不存在: {path}")
        doc_hash = compute_doc_fingerprint(path)
        new_doc = pymupdf.open(str(path))
        if new_doc.needs_pass:
            new_doc.close()
            raise PermissionError("该 PDF 文件受密码保护，暂不支持直接打开。")
        with self._lock:
            if self._doc is not None:
                try:
                    self._doc.close()
                except Exception:
                    pass
            self._doc = new_doc
            self.file_path = path
            self.doc_hash = doc_hash
            self.page_count = len(new_doc)
            try:
                self.toc = new_doc.get_toc() or []
            except Exception:
                self.toc = []
            self._render_cache.clear()
            self._cache_bytes = 0
        return doc_hash

    def close(self) -> None:
        with self._lock:
            if self._doc is not None:
                try:
                    self._doc.close()
                except Exception:
                    pass
                self._doc = None
            self.file_path = None
            self.doc_hash = ""
            self.page_count = 0
            self.toc = []
            self._render_cache.clear()
            self._cache_bytes = 0

    def get_page_size(self, page_index: int) -> tuple[float, float]:
        with self._lock:
            if self._doc is None or not (0 <= page_index < self.page_count):
                return (595.0, 842.0)
            rect = self._doc[page_index].rect
            return (float(rect.width), float(rect.height))

    def get_title(self) -> str:
        with self._lock:
            if self._doc is None:
                return ""
            meta = self._doc.metadata or {}
            title = (meta.get("title") or "").strip()
            if title:
                return title
            return self.file_path.name if self.file_path else ""

    def render_page(self, page_index: int, scale: float, dpr: float = 1.0) -> RenderedPage:
        """Render a page into RGB bytes with LRU caching."""
        scale = max(0.25, min(5.0, float(scale)))
        dpr = max(1.0, min(3.0, float(dpr)))
        # Quantize key to avoid thrashing cache on tiny float jitter
        key = (page_index, round(scale * 100), round(dpr * 100))

        with self._lock:
            cached = self._render_cache.get(key)
            if cached is not None:
                self._render_cache.move_to_end(key)
                return cached
            if self._doc is None:
                raise RuntimeError("尚未打开 PDF 文档")
            if not (0 <= page_index < self.page_count):
                raise IndexError(f"页码超出范围: {page_index + 1}")

            page = self._doc[page_index]
            eff_scale = scale * dpr
            # Cap extremely large pixel outputs to protect memory
            max_side = 4200
            rect = page.rect
            longest = max(rect.width, rect.height) * eff_scale
            if longest > max_side and longest > 0:
                eff_scale *= max_side / longest

            mat = pymupdf.Matrix(eff_scale, eff_scale)
            pix = page.get_pixmap(matrix=mat, alpha=False, colorspace=pymupdf.csRGB)
            result = RenderedPage(
                page_index=page_index,
                scale=scale,
                dpr=dpr,
                width=pix.width,
                height=pix.height,
                stride=pix.stride,
                samples=bytes(pix.samples),
                is_rgba=False,
            )

            self._render_cache[key] = result
            self._cache_bytes += len(result.samples)
            while (
                len(self._render_cache) > self._max_cache_pages
                or self._cache_bytes > self._max_cache_bytes
            ) and len(self._render_cache) > 1:
                _, evicted = self._render_cache.popitem(last=False)
                self._cache_bytes -= len(evicted.samples)
            return result

    def render_page_for_vision(
        self,
        page_index: int,
        dpi: int = 150,
        max_dim: int = 1600,
        image_format: str = "jpeg",
        jpeg_quality: int = 88,
    ) -> VisionImage:
        """Render page to a balanced-resolution base64 image for Vision API models."""
        with self._lock:
            if self._doc is None:
                raise RuntimeError("尚未打开 PDF 文档")
            if not (0 <= page_index < self.page_count):
                raise IndexError(f"页码超出范围: {page_index + 1}")
            page = self._doc[page_index]
            scale = max(72, min(300, dpi)) / 72.0
            rect = page.rect
            longest = max(rect.width, rect.height) * scale
            if longest > max_dim and longest > 0:
                scale *= max_dim / longest
            mat = pymupdf.Matrix(scale, scale)
            pix = page.get_pixmap(matrix=mat, alpha=False, colorspace=pymupdf.csRGB)

        fmt = image_format.lower()
        if fmt == "png":
            raw = pix.tobytes("png")
            mime = "image/png"
        else:
            raw = pix.tobytes("jpeg", jpg_quality=max(50, min(100, int(jpeg_quality))))
            mime = "image/jpeg"

        return VisionImage(
            mime_type=mime,
            data_b64=base64.b64encode(raw).decode("ascii"),
            width=pix.width,
            height=pix.height,
            size_bytes=len(raw),
        )

    def extract_page_text(self, page_index: int) -> str:
        """Extract page text with column-aware ordering, de-hyphenation, and ligature cleanup."""
        with self._lock:
            if self._doc is None:
                raise RuntimeError("尚未打开 PDF 文档")
            if not (0 <= page_index < self.page_count):
                raise IndexError(f"页码超出范围: {page_index + 1}")
            page = self._doc[page_index]
            page_width = float(page.rect.width)
            page_height = float(page.rect.height)
            raw_dict = page.get_text("dict", flags=pymupdf.TEXT_PRESERVE_WHITESPACE | pymupdf.TEXT_DEHYPHENATE)
            # Fallback plain text check for edge-case PDFs
            fallback_text = None

        items: list[_BlockItem] = []
        for blk in raw_dict.get("blocks", []):
            if blk.get("type") != 0:  # text block only
                continue
            bbox = blk.get("bbox", (0, 0, 0, 0))
            block_lines: list[tuple[str, float]] = []
            for ln in blk.get("lines", []):
                spans = ln.get("spans", [])
                if not spans:
                    continue
                line_parts: list[str] = []
                sizes: list[float] = []
                prev_x1: float | None = None
                for sp in spans:
                    txt = sp.get("text", "")
                    if not txt:
                        continue
                    sp_bbox = sp.get("bbox", (0, 0, 0, 0))
                    # Insert space if spans have a noticeable horizontal gap
                    if prev_x1 is not None and (sp_bbox[0] - prev_x1) > max(1.5, sp.get("size", 10) * 0.16):
                        if line_parts and not line_parts[-1].endswith(" ") and not txt.startswith(" "):
                            line_parts.append(" ")
                    line_parts.append(txt)
                    sizes.append(float(sp.get("size", 10.0)))
                    prev_x1 = float(sp_bbox[2])
                line_str = _clean_text("".join(line_parts))
                if line_str:
                    avg_sz = sum(sizes) / len(sizes) if sizes else 10.0
                    block_lines.append((line_str, avg_sz))
            if not block_lines:
                continue
            joined = _join_block_lines(block_lines)
            if joined:
                items.append(
                    _BlockItem(
                        x0=float(bbox[0]),
                        y0=float(bbox[1]),
                        x1=float(bbox[2]),
                        y1=float(bbox[3]),
                        lines=block_lines,
                        text=joined,
                    )
                )

        if not items:
            with self._lock:
                if self._doc is not None and 0 <= page_index < self.page_count:
                    fallback_text = _clean_text(self._doc[page_index].get_text("text"))
            return fallback_text or ""

        ordered = _order_blocks_column_aware(items, page_width, page_height)
        return "\n\n".join(b.text for b in ordered)

    def get_text_in_rect(self, page_index: int, rect_pdf: tuple[float, float, float, float]) -> str:
        """Extract selected text inside a PDF coordinate rectangle."""
        with self._lock:
            if self._doc is None or not (0 <= page_index < self.page_count):
                return ""
            page = self._doc[page_index]
            clip = pymupdf.Rect(*rect_pdf)
            text = page.get_text("text", clip=clip) or ""
        return text.translate(LIGATURE_MAP).strip()

    def get_page_raw_text(self, page_index: int) -> str:
        with self._lock:
            if self._doc is None or not (0 <= page_index < self.page_count):
                return ""
            return self._doc[page_index].get_text("text").translate(LIGATURE_MAP)

    def cache_stats(self) -> dict[str, int]:
        with self._lock:
            return {
                "cached_pages": len(self._render_cache),
                "cache_bytes": self._cache_bytes,
            }
