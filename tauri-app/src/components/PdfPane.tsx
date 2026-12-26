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
import { FileUp, FolderOpen, History } from "lucide-react";
import type { FitMode, SearchHit, TocItem } from "../types";
import {
  extractFromSpans,
  pdfjsItemsToSpans,
  renderPdfPageToDataUrl,
} from "../lib/pdfExtractor";
import { fileNameFromPath } from "../lib/utils";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfPaneHandle {
  scrollToPage: (pageIndex: number) => void;
  extractPageText: (pageIndex: number) => Promise<string>;
  renderPageForVision: (
    pageIndex: number,
    opts: { dpi: number; maxDim: number; format: "jpeg" | "png"; quality: number },
  ) => Promise<{ dataUrl: string; width: number; height: number }>;
  searchDocument: (query: string) => Promise<SearchHit[]>;
}

interface PdfPaneProps {
  pdfBytes: ArrayBuffer | null;
  fileName: string;
  currentPage: number;
  zoom: number;
  fitMode: FitMode;
  searchQuery: string;
  recentFiles: string[];
  onDocumentLoaded: (info: { pageCount: number; toc: TocItem[]; computedZoom: number }) => void;
  onVisiblePageChange: (pageIndex: number) => void;
  onZoomChange: (zoom: number, fitMode: FitMode) => void;
  onOpenPdf: () => void;
  onOpenRecent: (path: string) => void;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageIndex: number;
  scale: number;
  baseWidth: number;
  baseHeight: number;
  searchQuery: string;
  shouldRender: boolean;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function PdfPageCanvas({
  pdfDoc,
  pageIndex,
  scale,
  baseWidth,
  baseHeight,
  searchQuery,
  shouldRender,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const [renderedKey, setRenderedKey] = useState("");

  const displayW = Math.max(1, Math.round(baseWidth * scale));
  const displayH = Math.max(1, Math.round(baseHeight * scale));

  useEffect(() => {
    if (!shouldRender) return;
    const key = `${pageIndex}@${Math.round(scale * 100)}`;
    let cancelled = false;

    const run = async () => {
      try {
        const page: PDFPageProxy = await pdfDoc.getPage(pageIndex + 1);
        if (cancelled) return;

        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(2.5, window.devicePixelRatio || 1);
        const vp = page.getViewport({ scale: scale * dpr });
        const cssVp = page.getViewport({ scale });

        // Guard max canvas size
        const maxSide = 4096;
        let actualDpr = dpr;
        if (Math.max(vp.width, vp.height) > maxSide) {
          actualDpr = Math.max(1, (maxSide / Math.max(cssVp.width, cssVp.height)));
        }
        const renderVp = page.getViewport({ scale: scale * actualDpr });

        if (renderTaskRef.current) {
          renderTaskRef.current.cancel();
          renderTaskRef.current = null;
        }

        if (renderedKey !== key) {
          canvas.width = Math.max(1, Math.round(renderVp.width));
          canvas.height = Math.max(1, Math.round(renderVp.height));
          canvas.style.width = `${cssVp.width}px`;
          canvas.style.height = `${cssVp.height}px`;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const task = page.render({ canvasContext: ctx, viewport: renderVp });
          renderTaskRef.current = task;
          await task.promise;
          if (cancelled) return;
          setRenderedKey(key);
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

          for (const item of textContent.items) {
            if (!("str" in item) || !item.str || !item.transform) continue;
            const tx = pdfjsLib.Util.transform(cssVp.transform, item.transform);
            const fontHeight = Math.hypot(tx[2], tx[3]);
            const angle = Math.atan2(tx[1], tx[0]);
            const span = document.createElement("span");
            span.style.fontSize = `${fontHeight}px`;
            span.style.fontFamily = item.fontName || "sans-serif";
            span.style.left = `${tx[4]}px`;
            span.style.top = `${tx[5] - fontHeight}px`;
            if (Math.abs(angle) > 0.001) {
              span.style.transform = `rotate(${angle}rad)`;
            }
            if (item.width && item.width > 0) {
              const targetW = item.width * scale;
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
  }, [pdfDoc, pageIndex, scale, shouldRender, searchQuery, renderedKey]);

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
        className="pointer-events-none absolute bottom-1.5 right-2 rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums opacity-50"
        style={{ backgroundColor: "rgba(0,0,0,0.06)", color: "#333" }}
      >
        {pageIndex + 1}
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
    searchQuery,
    recentFiles,
    onDocumentLoaded,
    onVisiblePageChange,
    onZoomChange,
    onOpenPdf,
    onOpenRecent,
  },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageSizes, setPageSizes] = useState<Array<{ w: number; h: number }>>([]);
  const [visibleSet, setVisibleSet] = useState<Set<number>>(new Set([0, 1]));
  const [effectiveScale, setEffectiveScale] = useState(zoom);
  const [loadError, setLoadError] = useState<string | null>(null);
  const programmaticScrollRef = useRef(false);
  const textCacheRef = useRef<Map<number, string>>(new Map());
  const rawTextCacheRef = useRef<Map<number, string>>(new Map());

  // Load PDF document from ArrayBuffer
  useEffect(() => {
    if (!pdfBytes) {
      setPdfDoc((prev) => {
        prev?.destroy();
        return null;
      });
      setPageSizes([]);
      setLoadError(null);
      textCacheRef.current.clear();
      rawTextCacheRef.current.clear();
      return;
    }

    let cancelled = false;
    let createdDoc: PDFDocumentProxy | null = null;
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
        createdDoc = doc;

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

        if (cancelled) {
          doc.destroy();
          return;
        }

        setPdfDoc((prev) => {
          prev?.destroy();
          return doc;
        });
        setPageSizes(sizes);
        setVisibleSet(new Set([0, 1, 2]));

        // Compute fit scale
        const cw = scrollRef.current?.clientWidth || 640;
        const ch = scrollRef.current?.clientHeight || 800;
        let nextScale = zoom;
        if (fitMode === "fit_width") {
          nextScale = Math.max(0.5, Math.min(3.0, (cw - 44) / firstVp.width));
        } else if (fitMode === "fit_page") {
          nextScale = Math.max(
            0.4,
            Math.min(3.0, Math.min((cw - 44) / firstVp.width, (ch - 36) / firstVp.height)),
          );
        }
        setEffectiveScale(nextScale);
        onDocumentLoaded({ pageCount: doc.numPages, toc, computedZoom: nextScale });
      } catch (err) {
        if (!cancelled) {
          setLoadError(`无法解析 PDF 文件：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };

    load();
    return () => {
      cancelled = true;
      if (createdDoc && !pdfDoc) {
        // handled above
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfBytes]);

  // Recompute fit scale on resize / fitMode / zoom change
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || pageSizes.length === 0) return;

    const recalc = () => {
      const refSize = pageSizes[Math.min(currentPage, pageSizes.length - 1)] ?? pageSizes[0];
      if (!refSize) return;
      if (fitMode === "fit_width") {
        const s = Math.max(0.45, Math.min(3.2, (container.clientWidth - 44) / refSize.w));
        setEffectiveScale(s);
      } else if (fitMode === "fit_page") {
        const s = Math.max(
          0.35,
          Math.min(
            3.2,
            Math.min(
              (container.clientWidth - 44) / refSize.w,
              (container.clientHeight - 36) / refSize.h,
            ),
          ),
        );
        setEffectiveScale(s);
      } else {
        setEffectiveScale(zoom);
      }
    };

    recalc();
    const ro = new ResizeObserver(recalc);
    ro.observe(container);
    return () => ro.disconnect();
  }, [fitMode, zoom, pageSizes, currentPage]);

  // Observe visible pages for lazy rendering & active page sync
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !pdfDoc || pageSizes.length === 0) return;

    const io = new IntersectionObserver(
      (entries) => {
        setVisibleSet((prev) => {
          const next = new Set(prev);
          for (const e of entries) {
            const idx = Number((e.target as HTMLElement).dataset.pageIndex);
            if (!Number.isNaN(idx) && e.isIntersecting) {
              next.add(Math.max(0, idx - 1));
              next.add(idx);
              next.add(Math.min(pageSizes.length - 1, idx + 1));
            }
          }
          return next;
        });

        if (programmaticScrollRef.current) return;
        let bestIdx = -1;
        let bestRatio = 0;
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio > bestRatio) {
            bestRatio = e.intersectionRatio;
            bestIdx = Number((e.target as HTMLElement).dataset.pageIndex);
          }
        }
        if (bestIdx >= 0 && bestRatio >= 0.28) {
          onVisiblePageChange(bestIdx);
        }
      },
      {
        root: container,
        rootMargin: "420px 0px",
        threshold: [0.0, 0.25, 0.5, 0.75],
      },
    );

    const nodes = container.querySelectorAll("[data-page-index]");
    nodes.forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [pdfDoc, pageSizes.length, effectiveScale, onVisiblePageChange]);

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

  const scrollToPage = useCallback((pageIndex: number) => {
    const container = scrollRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`[data-page-index="${pageIndex}"]`);
    if (target) {
      programmaticScrollRef.current = true;
      setVisibleSet((prev) => {
        const next = new Set(prev);
        next.add(Math.max(0, pageIndex - 1));
        next.add(pageIndex);
        next.add(pageIndex + 1);
        return next;
      });
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      window.setTimeout(() => {
        programmaticScrollRef.current = false;
      }, 420);
    }
  }, []);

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
      renderPageForVision,
      searchDocument,
    }),
    [scrollToPage, extractPageText, renderPageForVision, searchDocument],
  );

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
    <div className="flex h-full min-w-0 flex-col">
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
            ? `第 ${currentPage + 1}/${pageSizes.length} 页 · ${Math.round(effectiveScale * 100)}%`
            : "加载中..."}
        </span>
      </div>

      {/* Continuous scrollable PDF canvas */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-auto px-4 py-5"
        style={{ backgroundColor: "var(--bg-canvas)" }}
      >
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
        {pdfDoc && (
          <div className="flex flex-col items-center gap-4">
            {pageSizes.map((sz, idx) => (
              <PdfPageCanvas
                key={idx}
                pdfDoc={pdfDoc}
                pageIndex={idx}
                scale={effectiveScale}
                baseWidth={sz.w}
                baseHeight={sz.h}
                searchQuery={searchQuery}
                shouldRender={visibleSet.has(idx)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
