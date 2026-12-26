import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Copy, Crop, FileUp, FolderOpen, History, Languages, Sparkles } from "lucide-react";
import type {
  FitMode,
  NormalizedCropRect,
  ReadingMode,
  SearchHit,
  SnippetAction,
  TocItem,
} from "../types";
import {
  cropPdfRegionToDataUrl,
  extractFromSpans,
  pdfjsItemsToSpans,
  renderPdfPageToDataUrl,
  withPageRenderLock,
  type RawPdfSpan,
} from "../lib/pdfExtractor";
import { formatPageLabel, pickDominantPage, type PageRectMetric } from "../lib/pageTracker";
import { fileNameFromPath } from "../lib/utils";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfPaneHandle {
  scrollToPage: (pageIndex: number) => void;
  extractPageText: (pageIndex: number) => Promise<string>;
  getPageRawSpans: (
    pageIndex: number,
  ) => Promise<{ spans: RawPdfSpan[]; pageW: number; pageH: number }>;
  renderPageRgbaForLayout: (
    pageIndex: number,
    targetDim?: number,
  ) => Promise<{
    rgba: Uint8ClampedArray;
    imgW: number;
    imgH: number;
    pageW: number;
    pageH: number;
  }>;
  renderPageForVision: (
    pageIndex: number,
    opts: { dpi: number; maxDim: number; format: "jpeg" | "png"; quality: number },
  ) => Promise<{ dataUrl: string; width: number; height: number }>;
  cropRegionForVision: (
    rect: NormalizedCropRect,
    opts: { dpi: number; maxDim?: number; format?: "jpeg" | "png"; quality?: number },
  ) => Promise<{ dataUrl: string; width: number; height: number }>;
  searchDocument: (query: string) => Promise<SearchHit[]>;
}

interface PdfPaneProps {
  pdfBytes: ArrayBuffer | null;
  fileName: string;
  currentPage: number;
  zoom: number;
  fitMode: FitMode;
  readingMode: ReadingMode;
  cropMode: boolean;
  searchQuery: string;
  recentFiles: string[];
  onDocumentLoaded: (info: {
    pageCount: number;
    toc: TocItem[];
    pageLabels: string[] | null;
    computedZoom: number;
  }) => void;
  onVisiblePageChange: (pageIndex: number) => void;
  onEffectiveScaleChange: (scale: number) => void;
  onZoomChange: (zoom: number, fitMode: FitMode) => void;
  onOpenPdf: () => void;
  onOpenRecent: (path: string) => void;
  onTextSnippetAction: (text: string, pageIndex: number, action: SnippetAction) => void;
  onRegionCropped: (rect: NormalizedCropRect) => void;
  onRequestCropMode: () => void;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageIndex: number;
  printedLabel: string | null;
  scale: number;
  baseWidth: number;
  baseHeight: number;
  searchQuery: string;
  shouldRender: boolean;
  onPageSizeKnown?: (pageIndex: number, w: number, h: number) => void;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function PdfPageCanvas({
  pdfDoc,
  pageIndex,
  printedLabel,
  scale,
  baseWidth,
  baseHeight,
  searchQuery,
  shouldRender,
  onPageSizeKnown,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const renderedKeyRef = useRef("");
  const renderedDocRef = useRef<PDFDocumentProxy | null>(null);

  const displayW = Math.max(1, Math.round(baseWidth * scale));
  const displayH = Math.max(1, Math.round(baseHeight * scale));

  useEffect(() => {
    if (!shouldRender) return;
    if (renderedDocRef.current !== pdfDoc) {
      renderedDocRef.current = pdfDoc;
      renderedKeyRef.current = "";
    }
    const key = `${pageIndex}@${Math.round(scale * 100)}`;
    let cancelled = false;

    const run = async () => {
      try {
        const page: PDFPageProxy = await pdfDoc.getPage(pageIndex + 1);
        if (cancelled) return;

        const unitVp = page.getViewport({ scale: 1.0 });
        if (
          onPageSizeKnown &&
          (Math.abs(unitVp.width - baseWidth) > 1 || Math.abs(unitVp.height - baseHeight) > 1)
        ) {
          onPageSizeKnown(pageIndex, unitVp.width, unitVp.height);
        }

        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(2.5, window.devicePixelRatio || 1);
        const vp = page.getViewport({ scale: scale * dpr });
        const cssVp = page.getViewport({ scale });

        // Guard max canvas size
        const maxSide = 4096;
        let actualDpr = dpr;
        if (Math.max(vp.width, vp.height) > maxSide) {
          actualDpr = Math.max(1, maxSide / Math.max(cssVp.width, cssVp.height));
        }
        const renderVp = page.getViewport({ scale: scale * actualDpr });

        if (renderedKeyRef.current !== key) {
          await withPageRenderLock(page, async () => {
            if (cancelled) return;
            // Cancel and await previous render before clearing/resizing canvas
            const prevTask = renderTaskRef.current;
            if (prevTask) {
              renderTaskRef.current = null;
              prevTask.cancel();
              try {
                await prevTask.promise;
              } catch {
                // ignore RenderingCancelledException
              }
            }
            if (cancelled) return;

            canvas.width = Math.max(1, Math.round(renderVp.width));
            canvas.height = Math.max(1, Math.round(renderVp.height));
            canvas.style.width = `${cssVp.width}px`;
            canvas.style.height = `${cssVp.height}px`;
            const ctx = canvas.getContext("2d", { alpha: false });
            if (!ctx) return;
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            const task = page.render({ canvasContext: ctx, viewport: renderVp });
            renderTaskRef.current = task;
            try {
              await task.promise;
            } finally {
              if (renderTaskRef.current === task) {
                renderTaskRef.current = null;
              }
            }
            if (!cancelled) {
              renderedKeyRef.current = key;
            }
          });
          if (cancelled) return;
        }

        // Render selectable text layer
        const tl = textLayerRef.current;
        if (tl) {
          const textContent = await page.getTextContent();
          if (cancelled) return;
          tl.innerHTML = "";
          tl.style.width = `${cssVp.width}px`;
          tl.style.height = `${cssVp.height}px`;
          const q = searchQuery.trim();
          const re = q ? new RegExp(`(${escapeRegExp(q)})`, "gi") : null;

          let prevEndX = -Infinity;
          let prevMidY = -Infinity;
          let prevStr = "";
          let prevSpan: HTMLSpanElement | null = null;
          for (const item of textContent.items) {
            if (!("str" in item) || !item.str || !item.transform) continue;
            const tx = pdfjsLib.Util.transform(cssVp.transform, item.transform);
            const fontHeight = Math.hypot(tx[2], tx[3]);
            const angle = Math.atan2(tx[1], tx[0]);
            const curLeft = tx[4];
            const curTop = tx[5] - fontHeight;
            const curMidY = curTop + fontHeight * 0.5;
            const targetW = item.width && item.width > 0 ? item.width * scale : 0;

            // Append a space inside the previous span when two PDF.js runs have a horizontal
            // or line-wrap gap so selection/copy never merges "in" + "structural" -> "instructural".
            if (prevSpan && prevEndX > -Infinity) {
              const sameLine = Math.abs(curMidY - prevMidY) <= Math.max(3, fontHeight * 0.45);
              if (
                sameLine &&
                curLeft - prevEndX > Math.max(1.2, fontHeight * 0.14) &&
                !prevStr.endsWith(" ") &&
                !item.str.startsWith(" ")
              ) {
                prevSpan.appendChild(document.createTextNode(" "));
              } else if (
                !sameLine &&
                curMidY - prevMidY > Math.max(4, fontHeight * 0.55) &&
                !prevStr.endsWith("\n") &&
                !prevStr.endsWith(" ") &&
                !prevStr.endsWith("-")
              ) {
                prevSpan.appendChild(document.createTextNode(" "));
              }
            }

            const span = document.createElement("span");
            span.style.fontSize = `${fontHeight}px`;
            span.style.fontFamily = item.fontName || "sans-serif";
            span.style.left = `${curLeft}px`;
            span.style.top = `${curTop}px`;
            if (Math.abs(angle) > 0.001) {
              span.style.transform = `rotate(${angle}rad)`;
            }
            if (targetW > 0) {
              span.style.width = `${targetW}px`;
              span.style.display = "inline-block";
            }
            if (re && re.test(item.str)) {
              re.lastIndex = 0;
              span.innerHTML = item.str
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(re, '<mark class="search-hit">$1</mark>');
            } else {
              span.textContent = item.str;
            }
            tl.appendChild(span);
            prevSpan = span;
            prevEndX = targetW > 0 ? curLeft + targetW : curLeft + item.str.length * fontHeight * 0.5;
            prevMidY = curMidY;
            prevStr = item.str;
          }
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== "RenderingCancelledException") {
          console.warn("PDF page render error:", err);
        }
      }
    };

    run();
    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
        renderTaskRef.current = null;
      }
    };
  }, [pdfDoc, pageIndex, scale, shouldRender, searchQuery]);

  return (
    <div
      data-page-index={pageIndex}
      className="relative mx-auto shrink-0 overflow-hidden rounded-[4px] bg-white transition-shadow"
      style={{
        width: `${displayW}px`,
        height: `${displayH}px`,
        boxShadow: "var(--shadow-page)",
      }}
    >
      <canvas ref={canvasRef} className="block" />
      <div ref={textLayerRef} className="pdf-text-layer" />
      <div
        className="pointer-events-none absolute bottom-1.5 right-2 rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums opacity-60"
        style={{ backgroundColor: "rgba(0,0,0,0.07)", color: "#222" }}
        title={
          printedLabel
            ? `PDF 物理页码 ${pageIndex + 1}（原书印刷页码：${printedLabel}）`
            : `PDF 物理页码 ${pageIndex + 1}`
        }
      >
        {printedLabel ? `${pageIndex + 1} · 书${printedLabel}` : pageIndex + 1}
      </div>
    </div>
  );
}

async function resolveOutline(
  pdfDoc: PDFDocumentProxy,
  items: Array<{ title: string; dest: unknown; items?: Array<{ title: string; dest: unknown; items?: unknown[] }> }>,
  level = 0,
): Promise<TocItem[]> {
  const result: TocItem[] = [];
  for (const raw of items) {
    let pageIndex = 0;
    try {
      let dest = raw.dest;
      if (typeof dest === "string") {
        dest = await pdfDoc.getDestination(dest);
      }
      if (Array.isArray(dest) && dest[0]) {
        pageIndex = await pdfDoc.getPageIndex(dest[0] as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
      }
    } catch {
      pageIndex = 0;
    }
    const children =
      raw.items && raw.items.length > 0
        ? await resolveOutline(
            pdfDoc,
            raw.items as typeof items,
            level + 1,
          )
        : [];
    result.push({
      title: raw.title || "(无标题)",
      pageIndex,
      level,
      children,
    });
  }
  return result;
}

export const PdfPane = forwardRef<PdfPaneHandle, PdfPaneProps>(function PdfPane(
  {
    pdfBytes,
    fileName,
    currentPage,
    zoom,
    fitMode,
    readingMode,
    cropMode,
    searchQuery,
    recentFiles,
    onDocumentLoaded,
    onVisiblePageChange,
    onEffectiveScaleChange,
    onZoomChange,
    onOpenPdf,
    onOpenRecent,
    onTextSnippetAction,
    onRegionCropped,
    onRequestCropMode,
  },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootWrapRef = useRef<HTMLDivElement>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageSizes, setPageSizes] = useState<Array<{ w: number; h: number }>>([]);
  const [pageLabels, setPageLabels] = useState<string[] | null>(null);
  const [visibleSet, setVisibleSet] = useState<Set<number>>(new Set([0, 1]));
  const [effectiveScale, setEffectiveScale] = useState(zoom);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Selection floating quick-action bar & right-click menu state
  const [selBar, setSelBar] = useState<{
    text: string;
    pageIndex: number;
    x: number;
    y: number;
  } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    text: string;
    pageIndex: number;
    x: number;
    y: number;
  } | null>(null);

  // Region crop drag state (screen coordinates relative to viewport)
  const [dragBox, setDragBox] = useState<{
    pageEl: HTMLElement;
    pageIndex: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);

  const currentPageRef = useRef(currentPage);
  const readingModeRef = useRef(readingMode);
  const programmaticScrollRef = useRef(false);
  const isAdjustingZoomRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const maxProgrammaticTimerRef = useRef<number | null>(null);
  const rafScrollRef = useRef<number | null>(null);
  const textCacheRef = useRef<Map<number, string>>(new Map());
  const rawTextCacheRef = useRef<Map<number, string>>(new Map());

  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    readingModeRef.current = readingMode;
  }, [readingMode]);

  const clearProgrammaticTimers = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (maxProgrammaticTimerRef.current !== null) {
      window.clearTimeout(maxProgrammaticTimerRef.current);
      maxProgrammaticTimerRef.current = null;
    }
  }, []);

  const reportEffectiveScale = useCallback(
    (s: number) => {
      setEffectiveScale(s);
      onEffectiveScaleChange(s);
    },
    [onEffectiveScaleChange],
  );

  const handlePageSizeKnown = useCallback((idx: number, w: number, h: number) => {
    setPageSizes((prev) => {
      if (idx < 0 || idx >= prev.length) return prev;
      if (Math.abs(prev[idx].w - w) <= 1 && Math.abs(prev[idx].h - h) <= 1) return prev;
      const copy = prev.slice();
      copy[idx] = { w, h };
      return copy;
    });
  }, []);

  const markVisibleAround = useCallback((pageIdx: number, total: number) => {
    setVisibleSet((prev) => {
      const target = [
        Math.max(0, pageIdx - 1),
        pageIdx,
        Math.min(total - 1, pageIdx + 1),
      ];
      if (target.every((i) => prev.has(i))) return prev;
      const next = new Set(prev);
      for (const i of target) next.add(i);
      return next;
    });
  }, []);

  // Load PDF document from ArrayBuffer
  useEffect(() => {
    if (!pdfBytes) {
      setPdfDoc((prev) => {
        prev?.destroy();
        return null;
      });
      setPageSizes([]);
      setPageLabels(null);
      setLoadError(null);
      textCacheRef.current.clear();
      rawTextCacheRef.current.clear();
      return;
    }

    let cancelled = false;
    setLoadError(null);
    textCacheRef.current.clear();
    rawTextCacheRef.current.clear();

    const load = async () => {
      try {
        const copy = pdfBytes.slice(0);
        const task = pdfjsLib.getDocument({ data: copy });
        const doc = await task.promise;
        if (cancelled) {
          doc.destroy();
          return;
        }

        const sizes: Array<{ w: number; h: number }> = [];
        const firstPage = await doc.getPage(1);
        const firstVp = firstPage.getViewport({ scale: 1.0 });
        for (let i = 1; i <= doc.numPages; i++) {
          if (i <= 20) {
            const p = await doc.getPage(i);
            const vp = p.getViewport({ scale: 1.0 });
            sizes.push({ w: vp.width, h: vp.height });
          } else {
            sizes.push({ w: firstVp.width, h: firstVp.height });
          }
        }

        let toc: TocItem[] = [];
        try {
          const outline = await doc.getOutline();
          if (outline && outline.length > 0) {
            toc = await resolveOutline(doc, outline as never);
          }
        } catch {
          toc = [];
        }

        let labels: string[] | null = null;
        try {
          const rawLabels = await doc.getPageLabels();
          if (Array.isArray(rawLabels) && rawLabels.length > 0) {
            labels = rawLabels.map((l) => (l ?? "").trim());
          }
        } catch {
          labels = null;
        }

        if (cancelled) {
          doc.destroy();
          return;
        }

        setPdfDoc((prev) => {
          prev?.destroy();
          return doc;
        });
        setPageSizes(sizes);
        setPageLabels(labels);
        const initialIdx = Math.max(0, Math.min(doc.numPages - 1, currentPageRef.current));
        setVisibleSet(
          new Set([
            Math.max(0, initialIdx - 1),
            initialIdx,
            Math.min(doc.numPages - 1, initialIdx + 1),
          ]),
        );

        // Compute fit scale
        const cw = scrollRef.current?.clientWidth || 640;
        const ch = scrollRef.current?.clientHeight || 800;
        let nextScale = zoom;
        if (fitMode === "fit_width") {
          nextScale = Math.max(0.45, Math.min(3.2, (cw - 44) / firstVp.width));
        } else if (fitMode === "fit_page") {
          nextScale = Math.max(
            0.35,
            Math.min(3.2, Math.min((cw - 44) / firstVp.width, (ch - 36) / firstVp.height)),
          );
        }
        reportEffectiveScale(nextScale);
        onDocumentLoaded({
          pageCount: doc.numPages,
          toc,
          pageLabels: labels,
          computedZoom: nextScale,
        });
      } catch (err) {
        if (!cancelled) {
          setLoadError(`无法解析 PDF 文件：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };

    load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfBytes]);

  // Recompute fit scale on resize / fitMode / zoom change (preserving anchored currentPage!)
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || pageSizes.length === 0) return;

    const recalc = (anchorScroll: boolean) => {
      const anchoredIdx = Math.max(0, Math.min(pageSizes.length - 1, currentPageRef.current));
      const refSize = pageSizes[anchoredIdx] ?? pageSizes[0];
      if (!refSize) return;
      let nextScale = zoom;
      if (fitMode === "fit_width") {
        nextScale = Math.max(0.45, Math.min(3.2, (container.clientWidth - 44) / refSize.w));
      } else if (fitMode === "fit_page") {
        nextScale = Math.max(
          0.35,
          Math.min(
            3.2,
            Math.min(
              (container.clientWidth - 44) / refSize.w,
              (container.clientHeight - 36) / refSize.h,
            ),
          ),
        );
      }

      if (anchorScroll && readingModeRef.current === "continuous") {
        isAdjustingZoomRef.current = true;
        reportEffectiveScale(nextScale);
        requestAnimationFrame(() => {
          const el = container.querySelector<HTMLElement>(`[data-page-index="${anchoredIdx}"]`);
          if (el) {
            el.scrollIntoView({ behavior: "auto", block: "start" });
          }
          window.setTimeout(() => {
            isAdjustingZoomRef.current = false;
          }, 120);
        });
      } else {
        reportEffectiveScale(nextScale);
      }
    };

    recalc(true);
    const ro = new ResizeObserver(() => recalc(true));
    ro.observe(container);
    return () => ro.disconnect();
  }, [fitMode, zoom, pageSizes.length, reportEffectiveScale]);

  // 1) Lazy-render observer (ONLY manages canvas mounting; NEVER changes active page!)
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !pdfDoc || pageSizes.length === 0 || readingMode !== "continuous") {
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        setVisibleSet((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const idx = Number((e.target as HTMLElement).dataset.pageIndex);
            if (Number.isNaN(idx)) continue;
            for (const cand of [
              Math.max(0, idx - 1),
              idx,
              Math.min(pageSizes.length - 1, idx + 1),
            ]) {
              if (!next.has(cand)) {
                next.add(cand);
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      },
      {
        root: container,
        rootMargin: "480px 0px",
        threshold: 0,
      },
    );

    const nodes = container.querySelectorAll("[data-page-index]");
    nodes.forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [pdfDoc, pageSizes.length, readingMode, effectiveScale]);

  // 2) Dominant visible page tracker (true viewport overlap + hysteresis, continuous mode ONLY)
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !pdfDoc || pageSizes.length === 0 || readingMode !== "continuous") {
      return;
    }

    const evaluateDominantPage = () => {
      if (programmaticScrollRef.current) {
        if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = window.setTimeout(() => {
          programmaticScrollRef.current = false;
          clearProgrammaticTimers();
        }, 120);
        return;
      }
      if (isAdjustingZoomRef.current) return;

      const viewRect = container.getBoundingClientRect();
      if (viewRect.height <= 0) return;

      const nodes = container.querySelectorAll<HTMLElement>("[data-page-index]");
      const rects: PageRectMetric[] = [];
      for (const node of nodes) {
        const idx = Number(node.dataset.pageIndex);
        if (Number.isNaN(idx)) continue;
        const r = node.getBoundingClientRect();
        // Skip pages far outside the real viewport for fast 774+ page scrolling
        if (r.bottom < viewRect.top - 50 || r.top > viewRect.bottom + 50) continue;
        rects.push({ pageIndex: idx, top: r.top, bottom: r.bottom });
      }

      const nextPage = pickDominantPage(
        viewRect.top,
        viewRect.height,
        rects,
        currentPageRef.current,
      );
      if (nextPage !== currentPageRef.current) {
        currentPageRef.current = nextPage;
        markVisibleAround(nextPage, pageSizes.length);
        onVisiblePageChange(nextPage);
      }
    };

    const onScroll = () => {
      if (rafScrollRef.current !== null) return;
      rafScrollRef.current = requestAnimationFrame(() => {
        rafScrollRef.current = null;
        evaluateDominantPage();
      });
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      if (rafScrollRef.current !== null) {
        cancelAnimationFrame(rafScrollRef.current);
        rafScrollRef.current = null;
      }
    };
  }, [
    pdfDoc,
    pageSizes.length,
    readingMode,
    effectiveScale,
    onVisiblePageChange,
    markVisibleAround,
    clearProgrammaticTimers,
  ]);

  // Reset scroll to top cleanly when navigating pages in single-page mode
  useEffect(() => {
    if (readingMode === "single" && scrollRef.current) {
      scrollRef.current.scrollTop = 0;
      markVisibleAround(currentPage, Math.max(1, pageSizes.length));
    }
  }, [readingMode, currentPage, pageSizes.length, markVisibleAround]);

  // When switching back to continuous mode, anchor cleanly to the current page
  useEffect(() => {
    if (readingMode !== "continuous" || !pdfDoc || !scrollRef.current) return;
    const targetIdx = currentPageRef.current;
    markVisibleAround(targetIdx, pageSizes.length);
    programmaticScrollRef.current = true;
    clearProgrammaticTimers();
    const raf = requestAnimationFrame(() => {
      const target = scrollRef.current?.querySelector<HTMLElement>(
        `[data-page-index="${targetIdx}"]`,
      );
      if (target) {
        target.scrollIntoView({ behavior: "auto", block: "start" });
      }
      settleTimerRef.current = window.setTimeout(() => {
        programmaticScrollRef.current = false;
        clearProgrammaticTimers();
      }, 150);
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingMode, pdfDoc]);

  // Ctrl + Wheel smooth zoom
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey && pdfDoc) {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.12 : -0.12;
        const next = Math.max(0.45, Math.min(3.5, effectiveScale + delta));
        onZoomChange(next, "custom");
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [pdfDoc, effectiveScale, onZoomChange]);

  const scrollToPage = useCallback(
    (pageIndex: number) => {
      const container = scrollRef.current;
      if (!container) return;
      const dist = Math.abs(pageIndex - currentPageRef.current);
      currentPageRef.current = pageIndex;
      markVisibleAround(pageIndex, Math.max(1, pageSizes.length));

      if (readingModeRef.current === "single") {
        container.scrollTop = 0;
        return;
      }

      const target = container.querySelector<HTMLElement>(`[data-page-index="${pageIndex}"]`);
      if (target) {
        programmaticScrollRef.current = true;
        clearProgrammaticTimers();
        // Use instant jump for long jumps (>4 pages) so 774+ page textbooks snap cleanly
        target.scrollIntoView({
          behavior: dist > 4 ? "auto" : "smooth",
          block: "start",
        });
        settleTimerRef.current = window.setTimeout(() => {
          programmaticScrollRef.current = false;
          clearProgrammaticTimers();
        }, 160);
        maxProgrammaticTimerRef.current = window.setTimeout(() => {
          programmaticScrollRef.current = false;
          clearProgrammaticTimers();
        }, 700);
      }
    },
    [markVisibleAround, pageSizes.length, clearProgrammaticTimers],
  );

  const getPageRawSpans = useCallback(
    async (pageIndex: number) => {
      if (!pdfDoc) return { spans: [] as RawPdfSpan[], pageW: 0, pageH: 0 };
      const page = await pdfDoc.getPage(pageIndex + 1);
      const vp = page.getViewport({ scale: 1.0 });
      const tc = await page.getTextContent();
      const spans = pdfjsItemsToSpans(
        tc.items as Array<{
          str?: string;
          transform?: number[];
          width?: number;
          height?: number;
          hasEOL?: boolean;
        }>,
        vp.height,
      );
      return { spans, pageW: vp.width, pageH: vp.height };
    },
    [pdfDoc],
  );

  const renderPageRgbaForLayout = useCallback(
    async (pageIndex: number, targetDim = 480) => {
      if (!pdfDoc) throw new Error("尚未打开 PDF 文档");
      const page = await pdfDoc.getPage(pageIndex + 1);
      return withPageRenderLock(page, async () => {
        const baseVp = page.getViewport({ scale: 1.0 });
        const scale = targetDim / Math.max(baseVp.width, baseVp.height, 1);
        const vp = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
        if (!ctx) throw new Error("无法创建版面分析画布");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp, intent: "print" }).promise;
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        return {
          rgba: new Uint8ClampedArray(imgData.data.buffer),
          imgW: canvas.width,
          imgH: canvas.height,
          pageW: baseVp.width,
          pageH: baseVp.height,
        };
      });
    },
    [pdfDoc],
  );

  const extractPageText = useCallback(
    async (pageIndex: number) => {
      if (!pdfDoc) return "";
      const cached = textCacheRef.current.get(pageIndex);
      if (cached !== undefined) return cached;
      const page = await pdfDoc.getPage(pageIndex + 1);
      const vp = page.getViewport({ scale: 1.0 });
      const tc = await page.getTextContent();
      const spans = pdfjsItemsToSpans(
        tc.items as Array<{
          str?: string;
          transform?: number[];
          width?: number;
          height?: number;
          hasEOL?: boolean;
        }>,
        vp.height,
      );
      const extracted = extractFromSpans(spans, vp.width, vp.height);
      textCacheRef.current.set(pageIndex, extracted);
      return extracted;
    },
    [pdfDoc],
  );

  const renderPageForVision = useCallback(
    async (
      pageIndex: number,
      opts: { dpi: number; maxDim: number; format: "jpeg" | "png"; quality: number },
    ) => {
      if (!pdfDoc) throw new Error("尚未打开 PDF 文档");
      const page = await pdfDoc.getPage(pageIndex + 1);
      return renderPdfPageToDataUrl(page, opts);
    },
    [pdfDoc],
  );

  const cropRegionForVision = useCallback(
    async (
      rect: NormalizedCropRect,
      opts: { dpi: number; maxDim?: number; format?: "jpeg" | "png"; quality?: number },
    ) => {
      if (!pdfDoc) throw new Error("尚未打开 PDF 文档");
      const page = await pdfDoc.getPage(rect.pageIndex + 1);
      return cropPdfRegionToDataUrl(page, rect, opts);
    },
    [pdfDoc],
  );

  const searchDocument = useCallback(
    async (query: string): Promise<SearchHit[]> => {
      const q = query.trim().toLowerCase();
      if (!pdfDoc || !q) return [];
      const hits: SearchHit[] = [];
      for (let i = 0; i < pdfDoc.numPages; i++) {
        let raw = rawTextCacheRef.current.get(i);
        if (raw === undefined) {
          const page = await pdfDoc.getPage(i + 1);
          const tc = await page.getTextContent();
          raw = tc.items
            .map((it) => ("str" in it ? it.str : ""))
            .join(" ")
            .replace(/\s+/g, " ");
          rawTextCacheRef.current.set(i, raw);
        }
        const low = raw.toLowerCase();
        const firstIdx = low.indexOf(q);
        if (firstIdx !== -1) {
          let count = 0;
          let pos = 0;
          while ((pos = low.indexOf(q, pos)) !== -1) {
            count++;
            pos += q.length;
          }
          const start = Math.max(0, firstIdx - 32);
          const end = Math.min(raw.length, firstIdx + q.length + 52);
          const snippet = `${start > 0 ? "…" : ""}${raw.slice(start, end)}${end < raw.length ? "…" : ""}`;
          hits.push({ pageIndex: i, snippet, count });
        }
      }
      return hits;
    },
    [pdfDoc],
  );

  useImperativeHandle(
    ref,
    () => ({
      scrollToPage,
      extractPageText,
      getPageRawSpans,
      renderPageRgbaForLayout,
      renderPageForVision,
      cropRegionForVision,
      searchDocument,
    }),
    [
      scrollToPage,
      extractPageText,
      getPageRawSpans,
      renderPageRgbaForLayout,
      renderPageForVision,
      cropRegionForVision,
      searchDocument,
    ],
  );

  // Dismiss menus on cropMode change or outside click
  useEffect(() => {
    if (cropMode) {
      setSelBar(null);
      setCtxMenu(null);
      window.getSelection()?.removeAllRanges();
    } else {
      setDragBox(null);
    }
  }, [cropMode]);

  useEffect(() => {
    const closeMenus = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest("[data-pdf-popover]")) {
        setCtxMenu(null);
      }
    };
    window.addEventListener("mousedown", closeMenus);
    return () => window.removeEventListener("mousedown", closeMenus);
  }, []);

  const readActiveSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return null;
    const text = sel.toString().replace(/[ \t]{2,}/g, " ").replace(/\s+\n/g, "\n").trim();
    if (!text) return null;
    const container = scrollRef.current;
    if (!container) return null;
    const anchor = sel.anchorNode;
    if (!anchor || !container.contains(anchor)) return null;
    const el = anchor instanceof HTMLElement ? anchor : anchor.parentElement;
    const pageEl = el?.closest<HTMLElement>("[data-page-index]");
    const pageIndex = pageEl ? Number(pageEl.dataset.pageIndex) : currentPageRef.current;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return { text, pageIndex: Number.isNaN(pageIndex) ? currentPageRef.current : pageIndex, rect };
  }, []);

  const handleMouseUp = useCallback(() => {
    if (cropMode) return;
    window.setTimeout(() => {
      const info = readActiveSelection();
      if (!info) {
        setSelBar(null);
        return;
      }
      const x = Math.max(12, Math.min(window.innerWidth - 230, info.rect.left + info.rect.width * 0.5 - 105));
      const y = info.rect.top > 96 ? info.rect.top - 42 : info.rect.bottom + 8;
      setSelBar({ text: info.text, pageIndex: info.pageIndex, x, y });
    }, 10);
  }, [cropMode, readActiveSelection]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (cropMode || !pdfDoc) return;
      e.preventDefault();
      const info = readActiveSelection();
      const pageEl = (e.target as HTMLElement)?.closest<HTMLElement>("[data-page-index]");
      const pageIndex = info
        ? info.pageIndex
        : pageEl
          ? Number(pageEl.dataset.pageIndex)
          : currentPageRef.current;
      const x = Math.min(window.innerWidth - 190, e.clientX);
      const y = Math.min(window.innerHeight - 170, e.clientY);
      setSelBar(null);
      setCtxMenu({
        text: info?.text ?? "",
        pageIndex: Number.isNaN(pageIndex) ? currentPageRef.current : pageIndex,
        x,
        y,
      });
    },
    [cropMode, pdfDoc, readActiveSelection],
  );

  // Interactive rectangle crop handlers (normalized against target [data-page-index])
  const handleCropMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (!cropMode || e.button !== 0 || !pdfDoc) return;
      const targetPage = (e.target as HTMLElement)?.closest<HTMLElement>("[data-page-index]");
      if (!targetPage) return;
      const pageIndex = Number(targetPage.dataset.pageIndex);
      if (Number.isNaN(pageIndex)) return;
      e.preventDefault();
      e.stopPropagation();
      setDragBox({
        pageEl: targetPage,
        pageIndex,
        startX: e.clientX,
        startY: e.clientY,
        curX: e.clientX,
        curY: e.clientY,
      });
    },
    [cropMode, pdfDoc],
  );

  useEffect(() => {
    if (!dragBox) return;
    const onMove = (e: MouseEvent) => {
      setDragBox((prev) => (prev ? { ...prev, curX: e.clientX, curY: e.clientY } : null));
    };
    const onUp = (e: MouseEvent) => {
      const box = dragBox;
      setDragBox(null);
      const pr = box.pageEl.getBoundingClientRect();
      if (pr.width <= 0 || pr.height <= 0) return;

      const left = Math.max(pr.left, Math.min(box.startX, e.clientX));
      const right = Math.min(pr.right, Math.max(box.startX, e.clientX));
      const top = Math.max(pr.top, Math.min(box.startY, e.clientY));
      const bottom = Math.min(pr.bottom, Math.max(box.startY, e.clientY));

      if (right - left < 12 || bottom - top < 12) return;
      onRegionCropped({
        pageIndex: box.pageIndex,
        u0: (left - pr.left) / pr.width,
        v0: (top - pr.top) / pr.height,
        u1: (right - pr.left) / pr.width,
        v1: (bottom - pr.top) / pr.height,
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragBox, onRegionCropped]);

  // Empty welcome state
  if (!pdfBytes) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center p-8 text-center"
        style={{ backgroundColor: "var(--bg-canvas)" }}
      >
        <div
          className="animate-fade-in flex w-full max-w-md flex-col items-center rounded-2xl border p-8"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <div
            className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl"
            style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <FileUp className="h-7 w-7" />
          </div>
          <h2 className="text-base font-semibold" style={{ color: "var(--text-primary)" }}>
            拖入 PDF 文件开始阅读
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            支持双栏科研论文、专业教材与复杂数学公式，本地离线 KaTeX 渲染，零 Python / Qt 依赖。
          </p>
          <button
            onClick={onOpenPdf}
            className="mt-5 flex h-9 items-center gap-2 rounded-xl px-5 text-xs font-semibold transition-all"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            <FolderOpen className="h-4 w-4" />
            选择 PDF 文献 (Ctrl+O)
          </button>

          {recentFiles.length > 0 && (
            <div
              className="mt-6 w-full border-t pt-4 text-left"
              style={{ borderColor: "var(--border)" }}
            >
              <div
                className="mb-2 flex items-center gap-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                <History className="h-3 w-3" />
                最近阅读
              </div>
              <div className="space-y-1">
                {recentFiles.slice(0, 4).map((p) => (
                  <button
                    key={p}
                    onClick={() => onOpenRecent(p)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
                    style={{ color: "var(--text-primary)" }}
                    onMouseEnter={(e) =>
                      (e.currentTarget.style.backgroundColor = "var(--bg-hover)")
                    }
                    onMouseLeave={(e) =>
                      (e.currentTarget.style.backgroundColor = "transparent")
                    }
                  >
                    <span className="truncate font-medium">{fileNameFromPath(p)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div ref={rootWrapRef} className="relative flex h-full min-w-0 flex-col">
      {/* Slim pane header */}
      <div
        className="flex h-8 shrink-0 items-center justify-between border-b px-3 text-[11px]"
        style={{
          backgroundColor: "var(--bg-header)",
          borderColor: "var(--border)",
          color: "var(--text-secondary)",
        }}
      >
        <span className="truncate font-medium">
          PDF 原文{fileName ? ` · ${fileName}` : ""}
        </span>
        <span className="shrink-0 tabular-nums" style={{ color: "var(--text-muted)" }}>
          {pageSizes.length > 0
            ? (() => {
                const lbl = formatPageLabel(currentPage, pageLabels);
                const printed = lbl.printed ? ` · 书页 ${lbl.printed}` : "";
                const rmode = readingMode === "single" ? " · 单页" : "";
                return `第 ${lbl.physical}/${pageSizes.length} 页${printed}${rmode} · ${Math.round(effectiveScale * 100)}%`;
              })()
            : "加载中..."}
        </span>
      </div>

      {/* Scrollable PDF canvas (single-page or continuous) */}
      <div
        ref={scrollRef}
        onMouseUp={handleMouseUp}
        onMouseDown={handleCropMouseDown}
        onContextMenu={handleContextMenu}
        onScroll={() => {
          if (selBar) setSelBar(null);
        }}
        className={`flex-1 overflow-auto px-4 py-5 ${cropMode ? "cursor-crosshair select-none" : ""}`}
        style={{ backgroundColor: "var(--bg-canvas)" }}
      >
        {cropMode && (
          <div
            className="pointer-events-none sticky top-1 z-30 mx-auto mb-2 w-fit rounded-full border px-3 py-1 text-[11px] font-medium"
            style={{
              backgroundColor: "var(--accent)",
              borderColor: "transparent",
              color: "var(--accent-fg)",
              boxShadow: "var(--shadow-sm)",
            }}
          >
            拖拽框选公式、段落或图表（Esc 退出）
          </div>
        )}
        {loadError && (
          <div
            className="mx-auto max-w-md rounded-xl border p-4 text-xs"
            style={{
              backgroundColor: "var(--danger-soft)",
              borderColor: "var(--danger)",
              color: "var(--danger)",
            }}
          >
            {loadError}
          </div>
        )}
        {pdfDoc && readingMode === "single" && pageSizes[currentPage] && (
          <div className="flex flex-col items-center">
            <PdfPageCanvas
              key={`single-${currentPage}`}
              pdfDoc={pdfDoc}
              pageIndex={currentPage}
              printedLabel={formatPageLabel(currentPage, pageLabels).printed}
              scale={effectiveScale}
              baseWidth={pageSizes[currentPage].w}
              baseHeight={pageSizes[currentPage].h}
              searchQuery={searchQuery}
              shouldRender={true}
              onPageSizeKnown={handlePageSizeKnown}
            />
          </div>
        )}
        {pdfDoc && readingMode === "continuous" && (
          <div className="flex flex-col items-center gap-4">
            {pageSizes.map((sz, idx) => (
              <PdfPageCanvas
                key={idx}
                pdfDoc={pdfDoc}
                pageIndex={idx}
                printedLabel={formatPageLabel(idx, pageLabels).printed}
                scale={effectiveScale}
                baseWidth={sz.w}
                baseHeight={sz.h}
                searchQuery={searchQuery}
                shouldRender={visibleSet.has(idx)}
                onPageSizeKnown={handlePageSizeKnown}
              />
            ))}
          </div>
        )}
      </div>

      {/* Live drag crop rectangle */}
      {dragBox && (() => {
        const pr = dragBox.pageEl.getBoundingClientRect();
        const left = Math.max(pr.left, Math.min(dragBox.startX, dragBox.curX));
        const top = Math.max(pr.top, Math.min(dragBox.startY, dragBox.curY));
        const width = Math.max(0, Math.min(pr.right, Math.max(dragBox.startX, dragBox.curX)) - left);
        const height = Math.max(0, Math.min(pr.bottom, Math.max(dragBox.startY, dragBox.curY)) - top);
        return (
          <div
            className="pointer-events-none fixed z-50 border-2 border-dashed"
            style={{
              left,
              top,
              width,
              height,
              borderColor: "var(--accent)",
              backgroundColor: "rgba(36, 94, 160, 0.14)",
            }}
          />
        );
      })()}

      {/* Selection quick-action bar */}
      {selBar && !cropMode && (
        <div
          data-pdf-popover
          className="animate-fade-in fixed z-50 flex items-center gap-1 rounded-xl border p-1"
          style={{
            left: selBar.x,
            top: selBar.y,
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-strong)",
            boxShadow: "var(--shadow-modal)",
          }}
        >
          <button
            onClick={() => {
              const { text, pageIndex } = selBar;
              setSelBar(null);
              onTextSnippetAction(text, pageIndex, "translate");
            }}
            className="flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium transition-colors"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            <Languages className="h-3 w-3" />
            翻译
          </button>
          <button
            onClick={() => {
              const { text, pageIndex } = selBar;
              setSelBar(null);
              onTextSnippetAction(text, pageIndex, "explain_term");
            }}
            className="flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition-colors"
            style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-primary)" }}
          >
            <Sparkles className="h-3 w-3" style={{ color: "var(--accent)" }} />
            解释
          </button>
          <button
            onClick={() => {
              navigator.clipboard.writeText(selBar.text).catch(() => {});
              setSelBar(null);
            }}
            title="复制选中文本"
            className="flex h-7 w-7 items-center justify-center rounded-lg"
            style={{ color: "var(--text-secondary)" }}
          >
            <Copy className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Right-click context menu */}
      {ctxMenu && (
        <div
          data-pdf-popover
          className="animate-fade-in fixed z-50 w-44 rounded-xl border p-1"
          style={{
            left: ctxMenu.x,
            top: ctxMenu.y,
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            boxShadow: "var(--shadow-modal)",
          }}
        >
          {ctxMenu.text && (
            <>
              <button
                onClick={() => {
                  const { text, pageIndex } = ctxMenu;
                  setCtxMenu(null);
                  onTextSnippetAction(text, pageIndex, "translate");
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
              >
                <Languages className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                翻译选中文本
              </button>
              <button
                onClick={() => {
                  const { text, pageIndex } = ctxMenu;
                  setCtxMenu(null);
                  onTextSnippetAction(text, pageIndex, "explain_term");
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
              >
                <Sparkles className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                解释选中术语
              </button>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(ctxMenu.text).catch(() => {});
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3.5 w-3.5" style={{ color: "var(--text-secondary)" }} />
                复制选中文本
              </button>
              <div className="my-1 border-t" style={{ borderColor: "var(--border)" }} />
            </>
          )}
          <button
            onClick={() => {
              setCtxMenu(null);
              onRequestCropMode();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
          >
            <Crop className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            框选截图翻译
          </button>
        </div>
      )}
    </div>
  );
});
