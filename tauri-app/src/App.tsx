import { useCallback, useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type {
  AppConfig,
  FitMode,
  MtProvider,
  NormalizedCropRect,
  ReaderState,
  ReadingMode,
  SearchHit,
  SnippetAction,
  SnippetEngine,
  SnippetKind,
  ThemeMode,
  TocItem,
  TranslationError,
  TranslationMode,
} from "./types";
import { api } from "./lib/ipc";
import { formatPageLabel } from "./lib/pageTracker";
import {
  buildSegmentsForMt,
  buildStructuredTextForLlm,
  fuseLayoutWithSpans,
  PP_DOCLAYOUT_S_KEY,
  type FusedRegion,
} from "./lib/layoutFusion";
import { ppDocLayoutSDetector } from "./lib/layoutRuntime";
import { HeaderBar } from "./components/HeaderBar";
import { Sidebar } from "./components/Sidebar";
import { PdfPane, type PdfPaneHandle } from "./components/PdfPane";
import { TranslationPane } from "./components/TranslationPane";
import { SnippetPopover } from "./components/SnippetPopover";
import { SettingsModal } from "./components/SettingsModal";

const DEFAULT_CONFIG: AppConfig = {
  active_profile_id: "deepseek-chat",
  profiles: [
    {
      id: "deepseek-chat",
      name: "DeepSeek V3 (文本)",
      base_url: "https://api.deepseek.com/v1",
      api_key: "",
      model: "deepseek-chat",
      supports_vision: false,
      temperature: 0.1,
      max_tokens: 4096,
      timeout: 90,
      max_retries: 2,
      stream: true,
      image_dpi: 150,
      image_max_dim: 1600,
      image_format: "jpeg",
      image_quality: 88,
      extra_body: {},
    },
  ],
  preferences: {
    auto_translate: false,
    auto_translate_delay_ms: 350,
    default_mode: "text",
    theme: "light",
    translation_font_size: 15,
    zoom_factor: 1.25,
    fit_mode: "fit_width",
    reading_mode: "continuous",
    strip_thinking_tags: true,
    custom_system_prompt: "",
    cache_enabled: true,
    snippet_engine: "mt",
    mt_provider: "google",
    snippet_profile_id: "",
    vision_snippet_profile_id: "",
    crop_dpi: 280,
    layout_enabled: true,
  },
};

const DEFAULT_STATE: ReaderState = {
  window_geometry_b64: "",
  splitter_sizes: [640, 640],
  last_open_file: "",
  recent_files: [],
  doc_progress: {},
  toc_visible: false,
};

export default function App() {
  const pdfRef = useRef<PdfPaneHandle>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const activeReqIdRef = useRef(0);
  const autoTimerRef = useRef<number | null>(null);

  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [readerState, setReaderState] = useState<ReaderState>(DEFAULT_STATE);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  // Document state
  const [docPath, setDocPath] = useState("");
  const [fileName, setFileName] = useState("");
  const [docHash, setDocHash] = useState("");
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(0);
  const [pageLabels, setPageLabels] = useState<string[] | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [cachedPages, setCachedPages] = useState<Set<number>>(new Set());

  // UI state
  const [mode, setMode] = useState<TranslationMode>("text");
  const [zoom, setZoom] = useState(1.25);
  const [effectiveScale, setEffectiveScale] = useState(1.25);
  const [fitMode, setFitMode] = useState<FitMode>("fit_width");
  const [readingMode, setReadingMode] = useState<ReadingMode>("continuous");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<"toc" | "search" | "pages">("toc");
  const [cropMode, setCropMode] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [extractedPreview, setExtractedPreview] = useState("");

  // Independent snippet (selection / region crop) popover state
  const snippetReqSeqRef = useRef(100000);
  const activeSnippetReqIdRef = useRef(0);
  const [snipOpen, setSnipOpen] = useState(false);
  const [snipKind, setSnipKind] = useState<SnippetKind>("text");
  const [snipAction, setSnipAction] = useState<SnippetAction>("translate");
  const [snipPageIndex, setSnipPageIndex] = useState(0);
  const [snipSourceText, setSnipSourceText] = useState("");
  const [snipImageUrl, setSnipImageUrl] = useState("");
  const [snipImageSize, setSnipImageSize] = useState("");
  const [snipCustomQ, setSnipCustomQ] = useState("");
  const [snipMarkdown, setSnipMarkdown] = useState("");
  const [snipModelName, setSnipModelName] = useState("");
  const [snipEngine, setSnipEngine] = useState<SnippetEngine>("mt");
  const [snipMtProvider, setSnipMtProvider] = useState<MtProvider>("google");
  const [snipFromCache, setSnipFromCache] = useState(false);
  const [snipLoading, setSnipLoading] = useState(false);
  const [snipStreaming, setSnipStreaming] = useState(false);
  const [snipElapsedMs, setSnipElapsedMs] = useState(0);
  const [snipPromptTok, setSnipPromptTok] = useState(0);
  const [snipCompTok, setSnipCompTok] = useState(0);
  const [snipError, setSnipError] = useState<TranslationError | null>(null);

  // Translation state
  const [markdown, setMarkdown] = useState("");
  const [isTranslating, setIsTranslating] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [fromCache, setFromCache] = useState(false);
  const [offlineFallback, setOfflineFallback] = useState(false);
  const [modelName, setModelName] = useState("");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [promptTokens, setPromptTokens] = useState(0);
  const [completionTokens, setCompletionTokens] = useState(0);
  const [error, setError] = useState<TranslationError | null>(null);

  // Strict stale-guard refs so async streaming/results can NEVER overwrite another page/mode/doc
  const activeDocHashRef = useRef("");
  const activePageRef = useRef(0);
  const activeModeRef = useRef<TranslationMode>("text");
  const activeProfileIdRef = useRef("deepseek-chat");
  const activeReqMetaRef = useRef<{
    id: number;
    docHash: string;
    pageIndex: number;
    mode: TranslationMode;
    profileId: string;
  } | null>(null);

  useEffect(() => {
    activeDocHashRef.current = docHash;
  }, [docHash]);
  useEffect(() => {
    activePageRef.current = currentPage;
  }, [currentPage]);
  useEffect(() => {
    activeModeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    activeProfileIdRef.current = config.active_profile_id;
  }, [config.active_profile_id]);

  // Sync theme attribute on root
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", config.preferences.theme);
  }, [config.preferences.theme]);

  // Initial load from Rust backend
  useEffect(() => {
    let mounted = true;
    const init = async () => {
      try {
        const [cfg, st, initialPdf] = await Promise.all([
          api.loadConfig(),
          api.loadState(),
          api.getInitialPdf(),
        ]);
        if (!mounted) return;
        setConfig(cfg);
        setReaderState(st);
        setMode(cfg.preferences.default_mode);
        setZoom(cfg.preferences.zoom_factor);
        setEffectiveScale(cfg.preferences.zoom_factor);
        setFitMode(cfg.preferences.fit_mode);
        setReadingMode(cfg.preferences.reading_mode === "single" ? "single" : "continuous");
        setSidebarOpen(st.toc_visible);
        const total = (st.splitter_sizes?.[0] || 640) + (st.splitter_sizes?.[1] || 640);
        if (total > 100) {
          setSplitRatio(Math.max(0.25, Math.min(0.75, st.splitter_sizes[0] / total)));
        }
        if (initialPdf) {
          await loadPdfFromPath(initialPdf, st);
        }
      } catch (err) {
        console.warn("Init warning:", err);
      }
    };
    init();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen to streaming chunks from Rust (strictly guarded against stale doc/page/mode/profile)
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    api
      .onTranslateChunk(({ request_id, partial_markdown }) => {
        const meta = activeReqMetaRef.current;
        if (
          !meta ||
          request_id !== meta.id ||
          request_id !== activeReqIdRef.current ||
          meta.docHash !== activeDocHashRef.current ||
          meta.pageIndex !== activePageRef.current ||
          meta.mode !== activeModeRef.current ||
          meta.profileId !== activeProfileIdRef.current
        ) {
          return;
        }
        setIsStreaming(true);
        setMarkdown(partial_markdown);
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  // Listen to streaming chunks for independent snippet popover
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    api
      .onSnippetChunk(({ request_id, partial_markdown }) => {
        if (request_id !== activeSnippetReqIdRef.current) return;
        setSnipStreaming(true);
        setSnipMarkdown(partial_markdown);
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  const runSnippet = useCallback(
    async (params: {
      kind: SnippetKind;
      action: SnippetAction;
      pageIndex: number;
      sourceText?: string;
      imageDataUrl?: string;
      imageSizeLabel?: string;
      customQuestion?: string;
      engineOverride?: SnippetEngine;
      mtProviderOverride?: MtProvider;
      forceRefresh?: boolean;
    }) => {
      const reqId = ++snippetReqSeqRef.current;
      activeSnippetReqIdRef.current = reqId;
      const effEngine: SnippetEngine =
        params.kind === "region" || params.action !== "translate"
          ? "llm"
          : (params.engineOverride ?? config.preferences.snippet_engine ?? "mt");
      const effMtProvider: MtProvider =
        params.mtProviderOverride ?? config.preferences.mt_provider ?? "google";

      setSnipOpen(true);
      setSnipKind(params.kind);
      setSnipAction(params.action);
      setSnipPageIndex(params.pageIndex);
      setSnipSourceText(params.sourceText ?? "");
      setSnipImageUrl(params.imageDataUrl ?? "");
      setSnipImageSize(params.imageSizeLabel ?? "");
      setSnipEngine(effEngine);
      setSnipMtProvider(effMtProvider);
      setSnipError(null);
      setSnipFromCache(false);
      setSnipMarkdown("");
      setSnipModelName("");
      setSnipElapsedMs(0);
      setSnipPromptTok(0);
      setSnipCompTok(0);

      // For custom question without text yet, just show the popover ready for input
      if (params.action === "custom" && !(params.customQuestion ?? "").trim()) {
        setSnipLoading(false);
        setSnipStreaming(false);
        return;
      }

      setSnipLoading(true);
      setSnipStreaming(false);
      try {
        const res = await api.translateSnippet({
          request_id: reqId,
          kind: params.kind,
          action: params.action,
          doc_hash: docHash,
          page_index: params.pageIndex,
          source_text: params.sourceText ?? "",
          image_data_url: params.imageDataUrl ?? "",
          custom_question: params.customQuestion ?? "",
          engine_override: params.engineOverride ?? null,
          mt_provider_override: effEngine === "mt" ? effMtProvider : null,
          force_refresh: Boolean(params.forceRefresh),
        });
        if (reqId !== activeSnippetReqIdRef.current) return;
        setSnipMarkdown(res.markdown_text);
        setSnipModelName(res.model_name);
        setSnipEngine(res.engine);
        setSnipFromCache(res.from_cache);
        setSnipElapsedMs(res.elapsed_ms);
        setSnipPromptTok(res.prompt_tokens);
        setSnipCompTok(res.completion_tokens);
      } catch (err) {
        if (reqId !== activeSnippetReqIdRef.current) return;
        const te = err as Partial<TranslationError>;
        if (te.kind === "cancelled") return;
        setSnipError({
          message: te.message || String(err),
          kind: te.kind || "unknown",
          retryable: Boolean(te.retryable),
        });
      } finally {
        if (reqId === activeSnippetReqIdRef.current) {
          setSnipLoading(false);
          setSnipStreaming(false);
        }
      }
    },
    [docHash, config.preferences.snippet_engine, config.preferences.mt_provider],
  );

  const handleTextSnippetAction = useCallback(
    (text: string, pageIndex: number, action: SnippetAction) => {
      runSnippet({ kind: "text", action, pageIndex, sourceText: text });
    },
    [runSnippet],
  );

  const handleRegionCropped = useCallback(
    async (rect: NormalizedCropRect) => {
      setCropMode(false);
      if (!pdfRef.current) return;
      try {
        const dpi = config.preferences.crop_dpi || 280;
        const img = await pdfRef.current.cropRegionForVision(rect, { dpi });
        runSnippet({
          kind: "region",
          action: "translate",
          pageIndex: rect.pageIndex,
          imageDataUrl: img.dataUrl,
          imageSizeLabel: `${img.width} × ${img.height} px · ${dpi} DPI`,
        });
      } catch (err) {
        setSnipOpen(true);
        setSnipKind("region");
        setSnipError({
          message: `局部截图失败：${err instanceof Error ? err.message : String(err)}`,
          kind: "unknown",
          retryable: false,
        });
      }
    },
    [config.preferences.crop_dpi, runSnippet],
  );

  const handleCancelSnippet = useCallback(() => {
    if (activeSnippetReqIdRef.current) {
      api.cancelTranslation(activeSnippetReqIdRef.current).catch(() => {});
      activeSnippetReqIdRef.current = 0;
    }
    setSnipLoading(false);
    setSnipStreaming(false);
  }, []);

  // Listen to Tauri native file drag & drop
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "drop") {
          const pdf = event.payload.paths.find((p) => p.toLowerCase().endsWith(".pdf"));
          if (pdf) {
            loadPdfFromPath(pdf);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readerState]);

  const persistProgress = useCallback(
    (hash: string, page: number, path: string, curMode: TranslationMode, curTocVisible?: boolean) => {
      setReaderState((prev) => {
        const recents = path
          ? [path, ...prev.recent_files.filter((f) => f !== path)].slice(0, 15)
          : prev.recent_files;
        const next: ReaderState = {
          ...prev,
          last_open_file: path || prev.last_open_file,
          recent_files: recents,
          toc_visible: curTocVisible ?? prev.toc_visible,
          doc_progress: hash
            ? {
                ...prev.doc_progress,
                [hash]: { page: Math.max(0, page), mode: curMode, path },
              }
            : prev.doc_progress,
        };
        api.saveState(next).catch(() => {});
        return next;
      });
    },
    [],
  );

  const loadPdfFromPath = useCallback(
    async (path: string, stateSnapshot?: ReaderState) => {
      try {
        const [meta, bytes] = await Promise.all([
          api.openPdfMeta(path),
          api.readPdfBytes(path),
        ]);
        // Cancel any in-flight translation
        if (activeReqIdRef.current) {
          api.cancelTranslation(activeReqIdRef.current).catch(() => {});
          activeReqIdRef.current = 0;
          activeReqMetaRef.current = null;
        }
        setIsTranslating(false);
        setIsStreaming(false);
        setError(null);
        setMarkdown("");
        setDocPath(meta.path);
        setFileName(meta.file_name);
        setDocHash(meta.doc_hash);
        activeDocHashRef.current = meta.doc_hash;
        setPageLabels(null);
        setCachedPages(new Set(meta.cached_pages));
        setSearchQuery("");
        setSearchHits([]);
        setExtractedPreview("");

        const st = stateSnapshot ?? readerState;
        const saved = st.doc_progress?.[meta.doc_hash];
        const startPage = saved?.page ?? 0;
        setCurrentPage(startPage);
        activePageRef.current = startPage;
        setPdfBytes(bytes);
        persistProgress(meta.doc_hash, startPage, meta.path, saved?.mode || mode);
      } catch (err) {
        setError({
          message: `无法打开 PDF：${err instanceof Error ? err.message : String(err)}`,
          kind: "config",
          retryable: false,
        });
      }
    },
    [readerState, mode, persistProgress],
  );

  const handleOpenPdfDialog = useCallback(async () => {
    const selected = await openDialog({
      multiple: false,
      filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
    });
    if (typeof selected === "string") {
      await loadPdfFromPath(selected);
    }
  }, [loadPdfFromPath]);

  const runTranslation = useCallback(
    async (pageIdx: number, curMode: TranslationMode, forceRefresh = false) => {
      if (!docHash || !pdfRef.current) return;

      const isMtPage = config.active_profile_id.startsWith("__mt__");
      const profile = isMtPage
        ? undefined
        : (config.profiles.find((p) => p.id === config.active_profile_id) ??
          config.profiles[0]);
      const profileId = isMtPage ? config.active_profile_id : (profile?.id ?? "");
      const targetDocHash = docHash;

      const reqId = ++requestSeqRef.current;
      activeReqIdRef.current = reqId;
      activeReqMetaRef.current = {
        id: reqId,
        docHash: targetDocHash,
        pageIndex: pageIdx,
        mode: curMode,
        profileId,
      };
      const isStillCurrent = () =>
        reqId === activeReqIdRef.current &&
        targetDocHash === activeDocHashRef.current &&
        pageIdx === activePageRef.current &&
        curMode === activeModeRef.current &&
        profileId === activeProfileIdRef.current;

      setError(null);
      setIsTranslating(true);
      setIsStreaming(false);
      setFromCache(false);
      setOfflineFallback(false);
      if (forceRefresh) {
        setMarkdown("");
      }

      try {
        // Fast path: check cache first unless forceRefresh
        if (!forceRefresh && config.preferences.cache_enabled) {
          const cached = await api.getCachedTranslation(targetDocHash, pageIdx, curMode, false);
          if (!isStillCurrent()) return;
          if (cached) {
            setMarkdown(cached.markdown_text);
            setModelName(cached.model_name);
            setElapsedMs(cached.elapsed_ms);
            setPromptTokens(cached.prompt_tokens);
            setCompletionTokens(cached.completion_tokens);
            setFromCache(true);
            setOfflineFallback(false);
            setIsTranslating(false);
            setIsStreaming(false);
            return;
          }
        }

        let sourceText = "";
        let imageDataUrl = "";

        if (curMode === "vision") {
          // STRICT: Vision LLM mode NEVER loads/calls layout analysis model or attaches extracted text!
          const img = await pdfRef.current.renderPageForVision(pageIdx, {
            dpi: profile?.image_dpi ?? 150,
            maxDim: profile?.image_max_dim ?? 1600,
            format: profile?.image_format ?? "jpeg",
            quality: profile?.image_quality ?? 88,
          });
          imageDataUrl = img.dataUrl;
        } else {
          // Text extraction mode (shared by BOTH traditional MT and Text LLM)
          let fusedRegions: FusedRegion[] | null = null;
          if (config.preferences.layout_enabled !== false) {
            try {
              const cachedLayout = await api.getPageLayout(
                targetDocHash,
                pageIdx,
                PP_DOCLAYOUT_S_KEY,
              );
              const rawSpanData = await pdfRef.current.getPageRawSpans(pageIdx);
              if (cachedLayout && cachedLayout.boxes_json) {
                const boxes = JSON.parse(cachedLayout.boxes_json);
                fusedRegions = fuseLayoutWithSpans(
                  boxes,
                  rawSpanData.spans,
                  rawSpanData.pageW,
                  rawSpanData.pageH,
                );
              } else {
                const compStatus = await api.getLayoutComponentStatus();
                if (compStatus.installed && isStillCurrent()) {
                  const frame = await pdfRef.current.renderPageRgbaForLayout(pageIdx, 480);
                  const { boxes, inferMs } = await ppDocLayoutSDetector.detect(
                    frame.rgba,
                    frame.imgW,
                    frame.imgH,
                    frame.pageW,
                    frame.pageH,
                  );
                  fusedRegions = fuseLayoutWithSpans(
                  boxes,
                  rawSpanData.spans,
                  rawSpanData.pageW,
                  rawSpanData.pageH,
                );
                  const structured = buildStructuredTextForLlm(fusedRegions);
                  api
                    .putPageLayout({
                      doc_hash: targetDocHash,
                      page_index: pageIdx,
                      detector_key: PP_DOCLAYOUT_S_KEY,
                      boxes_json: JSON.stringify(boxes),
                      structured_text: structured,
                      width: frame.pageW,
                      height: frame.pageH,
                      infer_ms: inferMs,
                    })
                    .catch(() => {});
                }
              }
            } catch (layoutErr) {
              console.warn("Layout analysis fallback to heuristic:", layoutErr);
              fusedRegions = null;
            }
          }

          if (fusedRegions && fusedRegions.length > 0 && isMtPage) {
            // MT + Layout enhanced path: preserve standalone formula regions as crisp 260 DPI PDF crops!
            const mtProvider: MtProvider = (config.active_profile_id.startsWith("__mt__:")
              ? config.active_profile_id.slice("__mt__:".length)
              : config.preferences.mt_provider) as MtProvider;
            const segments = buildSegmentsForMt(fusedRegions);
            const textPayload = segments
              .filter((s): s is Extract<typeof s, { text: string }> => s.kind !== "formula")
              .map((s) => s.text);
            const previewText = buildStructuredTextForLlm(fusedRegions);
            if (isStillCurrent()) setExtractedPreview(previewText);

            const [translatedTexts, usedModel, elapsed] = await api.translateMtTexts(
              mtProvider,
              textPayload,
            );
            if (!isStillCurrent()) return;

            const spanInfo = await pdfRef.current.getPageRawSpans(pageIdx);
            const pw = Math.max(1, spanInfo.pageW);
            const ph = Math.max(1, spanInfo.pageH);
            const outBlocks: string[] = [];
            let ti = 0;
            for (const seg of segments) {
              if (seg.kind === "formula") {
                try {
                  const pad = 4;
                  const crop = await pdfRef.current.cropRegionForVision(
                    {
                      pageIndex: pageIdx,
                      u0: Math.max(0, (seg.bbox[0] - pad) / pw),
                      v0: Math.max(0, (seg.bbox[1] - pad) / ph),
                      u1: Math.min(1, (seg.bbox[2] + pad) / pw),
                      v1: Math.min(1, (seg.bbox[3] + pad) / ph),
                    },
                    { dpi: 260, format: "png", maxDim: 1400 },
                  );
                  outBlocks.push(`![formula](${crop.dataUrl})`);
                } catch {
                  if (seg.fallbackText) outBlocks.push(`\`${seg.fallbackText}\``);
                }
              } else {
                const tr = (translatedTexts[ti++] ?? seg.text).trim();
                if (!tr) continue;
                if (seg.kind === "heading") {
                  outBlocks.push(`${seg.level === 1 ? "#" : "##"} ${tr}`);
                } else {
                  outBlocks.push(tr);
                }
              }
            }
            const assembled = outBlocks.join("\n\n");
            if (assembled.trim()) {
              await api.saveMtPageCache({
                docHash: targetDocHash,
                pageIndex: pageIdx,
                provider: mtProvider,
                modelName: usedModel || mtProvider,
                markdownText: assembled,
                sourceChars: previewText.length,
                elapsedMs: elapsed,
              });
              if (targetDocHash === activeDocHashRef.current) {
                setCachedPages((prev) => {
                  if (prev.has(pageIdx)) return prev;
                  const next = new Set(prev);
                  next.add(pageIdx);
                  return next;
                });
              }
              if (!isStillCurrent()) return;
              setMarkdown(assembled);
              setModelName(usedModel || mtProvider);
              setElapsedMs(elapsed);
              setPromptTokens(0);
              setCompletionTokens(0);
              setFromCache(false);
              setOfflineFallback(false);
              return;
            }
          }

          if (fusedRegions && fusedRegions.length > 0) {
            sourceText = buildStructuredTextForLlm(fusedRegions);
          } else {
            sourceText = await pdfRef.current.extractPageText(pageIdx);
          }
          if (isStillCurrent()) setExtractedPreview(sourceText);
        }

        if (!isStillCurrent()) return;

        const resp = await api.translatePage({
          request_id: reqId,
          doc_hash: targetDocHash,
          page_index: pageIdx,
          mode: curMode,
          source_text: sourceText,
          image_data_url: imageDataUrl,
          force_refresh: forceRefresh,
          profile_id: profileId || null,
        });

        // Always mark page as cached in grid for matching document even if user scrolled away
        if (targetDocHash === activeDocHashRef.current) {
          setCachedPages((prev) => {
            if (prev.has(pageIdx)) return prev;
            const next = new Set(prev);
            next.add(pageIdx);
            return next;
          });
        }

        if (!isStillCurrent()) return;

        setMarkdown(resp.markdown_text);
        setModelName(resp.model_name);
        setElapsedMs(resp.elapsed_ms);
        setPromptTokens(resp.prompt_tokens);
        setCompletionTokens(resp.completion_tokens);
        setFromCache(resp.from_cache);
        setOfflineFallback(resp.offline_fallback);
      } catch (err) {
        if (!isStillCurrent()) return;
        const te = err as Partial<TranslationError>;
        if (te.kind === "cancelled") {
          return;
        }
        setError({
          message: te.message || String(err),
          kind: te.kind || "unknown",
          retryable: Boolean(te.retryable),
        });
      } finally {
        if (reqId === activeReqIdRef.current) {
          activeReqMetaRef.current = null;
          setIsTranslating(false);
          setIsStreaming(false);
        }
      }
    },
    [docHash, config],
  );

  // Check cache whenever page / mode / docHash changes (and optionally auto-translate)
  useEffect(() => {
    if (!docHash) return;
    if (autoTimerRef.current) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }

    let cancelled = false;
    const syncCache = async () => {
      const hit = await api.getCachedTranslation(docHash, currentPage, mode, true);
      if (cancelled) return;

      if (hit && !hit.offline_fallback) {
        // Cancel stale translation from previous page
        if (activeReqIdRef.current) {
          api.cancelTranslation(activeReqIdRef.current).catch(() => {});
          activeReqIdRef.current = 0;
          activeReqMetaRef.current = null;
        }
        setIsTranslating(false);
        setIsStreaming(false);
        setError(null);
        setMarkdown(hit.markdown_text);
        setModelName(hit.model_name);
        setElapsedMs(hit.elapsed_ms);
        setPromptTokens(hit.prompt_tokens);
        setCompletionTokens(hit.completion_tokens);
        setFromCache(true);
        setOfflineFallback(false);
      } else {
        if (activeReqIdRef.current) {
          api.cancelTranslation(activeReqIdRef.current).catch(() => {});
          activeReqIdRef.current = 0;
          activeReqMetaRef.current = null;
        }
        setIsTranslating(false);
        setIsStreaming(false);
        setError(null);
        if (hit) {
          setMarkdown(hit.markdown_text);
          setModelName(hit.model_name);
          setElapsedMs(hit.elapsed_ms);
          setPromptTokens(hit.prompt_tokens);
          setCompletionTokens(hit.completion_tokens);
          setFromCache(true);
          setOfflineFallback(true);
        } else {
          setMarkdown("");
          setModelName("");
          setElapsedMs(0);
          setPromptTokens(0);
          setCompletionTokens(0);
          setFromCache(false);
          setOfflineFallback(false);
        }

        if (config.preferences.auto_translate) {
          autoTimerRef.current = window.setTimeout(() => {
            runTranslation(currentPage, mode, false);
          }, config.preferences.auto_translate_delay_ms);
        }
      }
    };

    syncCache();
    return () => {
      cancelled = true;
      if (autoTimerRef.current) {
        window.clearTimeout(autoTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docHash, currentPage, mode, config.active_profile_id]);

  const handleCancel = useCallback(() => {
    if (activeReqIdRef.current) {
      api.cancelTranslation(activeReqIdRef.current).catch(() => {});
      activeReqIdRef.current = 0;
      activeReqMetaRef.current = null;
    }
    setIsTranslating(false);
    setIsStreaming(false);
  }, []);

  const handlePageJump = useCallback(
    (pageIdx: number) => {
      if (pageCount <= 0) return;
      const clamped = Math.max(0, Math.min(pageCount - 1, pageIdx));
      setCurrentPage(clamped);
      pdfRef.current?.scrollToPage(clamped);
      if (docHash) persistProgress(docHash, clamped, docPath, mode);
    },
    [pageCount, docHash, docPath, mode, persistProgress],
  );

  const handleVisiblePageChange = useCallback(
    (pageIdx: number) => {
      setCurrentPage((prev) => {
        if (prev === pageIdx) return prev;
        if (docHash) persistProgress(docHash, pageIdx, docPath, mode);
        return pageIdx;
      });
    },
    [docHash, docPath, mode, persistProgress],
  );

  const handleDocumentLoaded = useCallback(
    ({
      pageCount: count,
      toc: outline,
      pageLabels: labels,
      computedZoom,
    }: {
      pageCount: number;
      toc: TocItem[];
      pageLabels: string[] | null;
      computedZoom: number;
    }) => {
      setPageCount(count);
      setToc(outline);
      setPageLabels(labels);
      setEffectiveScale(computedZoom);
      // Scroll to saved page if > 0
      window.setTimeout(() => {
        const saved = readerState.doc_progress?.[docHash]?.page ?? 0;
        if (saved > 0 && saved < count) {
          setCurrentPage(saved);
          activePageRef.current = saved;
          pdfRef.current?.scrollToPage(saved);
        }
      }, 120);
    },
    [readerState.doc_progress, docHash],
  );

  const saveConfigQuick = useCallback(async (next: AppConfig) => {
    setConfig(next);
    if (next.preferences.reading_mode === "single" || next.preferences.reading_mode === "continuous") {
      setReadingMode(next.preferences.reading_mode);
    }
    try {
      await api.saveConfig(next);
    } catch (e) {
      console.warn("Save config failed:", e);
    }
  }, []);

  const handleCycleTheme = useCallback(() => {
    const order: ThemeMode[] = ["light", "sepia", "dark"];
    const next = order[(order.indexOf(config.preferences.theme) + 1) % order.length];
    saveConfigQuick({
      ...config,
      preferences: { ...config.preferences, theme: next },
    });
  }, [config, saveConfigQuick]);

  const handleRunSearch = useCallback(async (q: string) => {
    if (!q.trim() || !pdfRef.current) {
      setSearchHits([]);
      return;
    }
    setIsSearching(true);
    try {
      const hits = await pdfRef.current.searchDocument(q);
      setSearchHits(hits);
    } finally {
      setIsSearching(false);
    }
  }, []);

  // Split-pane dragging
  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (e: MouseEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const ratio = (e.clientX - rect.left) / rect.width;
      setSplitRatio(Math.max(0.24, Math.min(0.76, ratio)));
    };
    const onUp = () => {
      setIsDraggingSplit(false);
      const container = splitContainerRef.current;
      if (container) {
        const w = container.clientWidth;
        const left = Math.round(w * splitRatio);
        const right = Math.max(0, w - left);
        setReaderState((prev) => {
          const next = { ...prev, splitter_sizes: [left, right] as [number, number] };
          api.saveState(next).catch(() => {});
          return next;
        });
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isDraggingSplit, splitRatio]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const editing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if (e.ctrlKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        handleOpenPdfDialog();
      } else if (e.ctrlKey && e.key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (e.ctrlKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.ctrlKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSidebarOpen(true);
        setSidebarTab("search");
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (pageCount > 0) setCropMode((v) => !v);
      } else if (e.ctrlKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        setMode((m) => (m === "text" ? "vision" : "text"));
      } else if ((e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "t")) {
        e.preventDefault();
        runTranslation(currentPage, mode, true);
      } else if ((e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "t") || e.key === "F5") {
        e.preventDefault();
        runTranslation(currentPage, mode, false);
      } else if (e.key === "Escape") {
        if (settingsOpen) {
          setSettingsOpen(false);
        } else if (cropMode) {
          setCropMode(false);
        } else if (snipOpen) {
          handleCancelSnippet();
          setSnipOpen(false);
        } else if (isTranslating) {
          handleCancel();
        }
      } else if (!editing && !settingsOpen && pageCount > 0) {
        if (e.key === "ArrowLeft" || e.key === "PageUp") {
          e.preventDefault();
          handlePageJump(currentPage - 1);
        } else if (e.key === "ArrowRight" || e.key === "PageDown") {
          e.preventDefault();
          handlePageJump(currentPage + 1);
        } else if (e.key === "Home") {
          e.preventDefault();
          handlePageJump(0);
        } else if (e.key === "End") {
          e.preventDefault();
          handlePageJump(pageCount - 1);
        } else if (e.ctrlKey && (e.key === "=" || e.key === "+")) {
          e.preventDefault();
          setFitMode("custom");
          setZoom((z) => Math.min(3.5, z + 0.15));
        } else if (e.ctrlKey && e.key === "-") {
          e.preventDefault();
          setFitMode("custom");
          setZoom((z) => Math.max(0.45, z - 0.15));
        } else if (e.ctrlKey && e.key === "0") {
          e.preventDefault();
          setFitMode("fit_width");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleOpenPdfDialog,
    runTranslation,
    handleCancel,
    handleCancelSnippet,
    handlePageJump,
    currentPage,
    mode,
    pageCount,
    settingsOpen,
    cropMode,
    snipOpen,
    isTranslating,
  ]);

  return (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: "var(--bg-app)" }}>
      <HeaderBar
        fileName={fileName}
        pageCount={pageCount}
        currentPage={currentPage}
        zoom={effectiveScale}
        fitMode={fitMode}
        readingMode={readingMode}
        printedPageLabel={formatPageLabel(currentPage, pageLabels).printed}
        mode={mode}
        theme={config.preferences.theme}
        sidebarOpen={sidebarOpen}
        cropMode={cropMode}
        autoTranslate={config.preferences.auto_translate}
        isTranslating={isTranslating}
        profiles={config.profiles}
        activeProfileId={config.active_profile_id}
        recentFiles={readerState.recent_files}
        onToggleSidebar={() => {
          setSidebarOpen((v) => {
            const next = !v;
            persistProgress(docHash, currentPage, docPath, mode, next);
            return next;
          });
        }}
        onToggleCropMode={() => setCropMode((v) => !v)}
        onOpenPdf={handleOpenPdfDialog}
        onOpenRecent={(p) => loadPdfFromPath(p)}
        onPageChange={handlePageJump}
        onZoomChange={(z, fm) => {
          setZoom(z);
          setFitMode(fm);
        }}
        onReadingModeChange={(rm) => {
          setReadingMode(rm);
          saveConfigQuick({
            ...config,
            preferences: { ...config.preferences, reading_mode: rm },
          });
        }}
        onModeChange={setMode}
        onProfileChange={(id) =>
          saveConfigQuick({ ...config, active_profile_id: id })
        }
        onTranslate={() => runTranslation(currentPage, mode, false)}
        onRetranslate={() => runTranslation(currentPage, mode, true)}
        onCancel={handleCancel}
        onToggleAutoTranslate={() =>
          saveConfigQuick({
            ...config,
            preferences: {
              ...config.preferences,
              auto_translate: !config.preferences.auto_translate,
            },
          })
        }
        onCycleTheme={handleCycleTheme}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <Sidebar
            toc={toc}
            pageCount={pageCount}
            currentPage={currentPage}
            cachedPages={cachedPages}
            searchQuery={searchQuery}
            searchHits={searchHits}
            isSearching={isSearching}
            activeTab={sidebarTab}
            onTabChange={setSidebarTab}
            onSearchQueryChange={setSearchQuery}
            onRunSearch={handleRunSearch}
            onJumpToPage={(idx, q) => {
              if (q !== undefined) setSearchQuery(q);
              handlePageJump(idx);
            }}
            onClose={() => {
              setSidebarOpen(false);
              persistProgress(docHash, currentPage, docPath, mode, false);
            }}
          />
        )}

        <div
          ref={splitContainerRef}
          className="flex min-w-0 flex-1 overflow-hidden"
          style={{ cursor: isDraggingSplit ? "col-resize" : "default" }}
        >
          <div
            className="min-w-[260px] overflow-hidden"
            style={{ width: `${splitRatio * 100}%` }}
          >
            <PdfPane
              ref={pdfRef}
              pdfBytes={pdfBytes}
              fileName={fileName}
              currentPage={currentPage}
              zoom={zoom}
              fitMode={fitMode}
              readingMode={readingMode}
              cropMode={cropMode}
              searchQuery={searchQuery}
              recentFiles={readerState.recent_files}
              onDocumentLoaded={handleDocumentLoaded}
              onVisiblePageChange={handleVisiblePageChange}
              onEffectiveScaleChange={setEffectiveScale}
              onZoomChange={(z, fm) => {
                setZoom(z);
                setFitMode(fm);
              }}
              onOpenPdf={handleOpenPdfDialog}
              onOpenRecent={(p) => loadPdfFromPath(p)}
              onTextSnippetAction={handleTextSnippetAction}
              onRegionCropped={handleRegionCropped}
              onRequestCropMode={() => setCropMode(true)}
            />
          </div>

          {/* Draggable divider */}
          <div
            onMouseDown={() => setIsDraggingSplit(true)}
            className="group relative z-10 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center transition-colors"
            style={{
              backgroundColor: isDraggingSplit ? "var(--accent)" : "var(--border)",
            }}
            title="拖拽调整双栏比例"
          />

          <div className="min-w-[260px] flex-1 overflow-hidden">
            <TranslationPane
              hasDoc={pageCount > 0}
              pageIndex={currentPage}
              printedPageLabel={formatPageLabel(currentPage, pageLabels).printed}
              markdown={markdown}
              isTranslating={isTranslating}
              isStreaming={isStreaming}
              fromCache={fromCache}
              offlineFallback={offlineFallback}
              modelName={modelName}
              mode={mode}
              elapsedMs={elapsedMs}
              promptTokens={promptTokens}
              completionTokens={completionTokens}
              fontSize={config.preferences.translation_font_size}
              error={error}
              extractedPreview={extractedPreview}
              onRequestTranslate={(force) => runTranslation(currentPage, mode, Boolean(force))}
              onSwitchMode={setMode}
              onOpenSettings={() => setSettingsOpen(true)}
              onLoadExtractedPreview={async () => {
                if (pdfRef.current) {
                  const text = await pdfRef.current.extractPageText(currentPage);
                  setExtractedPreview(text);
                }
              }}
            />
          </div>
        </div>
      </div>

      <SnippetPopover
        open={snipOpen}
        kind={snipKind}
        action={snipAction}
        pageIndex={snipPageIndex}
        sourceText={snipSourceText}
        imageDataUrl={snipImageUrl}
        imageSizeLabel={snipImageSize}
        customQuestion={snipCustomQ}
        markdown={snipMarkdown}
        modelName={snipModelName}
        engine={snipEngine}
        mtProvider={snipMtProvider}
        mtProviderLabel={
          snipMtProvider === "bing"
            ? "Bing Translator"
            : snipMtProvider === "mymemory"
              ? "MyMemory MT"
              : "Google Translate"
        }
        fromCache={snipFromCache}
        isLoading={snipLoading}
        isStreaming={snipStreaming}
        elapsedMs={snipElapsedMs}
        promptTokens={snipPromptTok}
        completionTokens={snipCompTok}
        error={snipError}
        fontSize={config.preferences.translation_font_size}
        onClose={() => {
          handleCancelSnippet();
          setSnipOpen(false);
        }}
        onCancel={handleCancelSnippet}
        onSwitchAction={(nextAction, engineOverride, mtProviderOverride) =>
          runSnippet({
            kind: snipKind,
            action: nextAction,
            pageIndex: snipPageIndex,
            sourceText: snipSourceText,
            imageDataUrl: snipImageUrl,
            imageSizeLabel: snipImageSize,
            customQuestion: nextAction === "custom" ? snipCustomQ : "",
            engineOverride,
            mtProviderOverride,
          })
        }
        onCustomQuestionChange={setSnipCustomQ}
        onSubmitCustom={() =>
          runSnippet({
            kind: "region",
            action: "custom",
            pageIndex: snipPageIndex,
            imageDataUrl: snipImageUrl,
            imageSizeLabel: snipImageSize,
            customQuestion: snipCustomQ,
          })
        }
        onRetranslate={() =>
          runSnippet({
            kind: snipKind,
            action: snipAction,
            pageIndex: snipPageIndex,
            sourceText: snipSourceText,
            imageDataUrl: snipImageUrl,
            imageSizeLabel: snipImageSize,
            customQuestion: snipAction === "custom" ? snipCustomQ : "",
            engineOverride: snipKind === "text" && snipAction === "translate" ? snipEngine : undefined,
            mtProviderOverride:
              snipKind === "text" && snipAction === "translate" && snipEngine === "mt"
                ? snipMtProvider
                : undefined,
            forceRefresh: true,
          })
        }
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <SettingsModal
        open={settingsOpen}
        config={config}
        currentDocHash={docHash}
        onClose={() => setSettingsOpen(false)}
        onSave={saveConfigQuick}
        onCacheCleared={() => {
          if (docHash) {
            api.listCachedPages(docHash).then((pages) => setCachedPages(new Set(pages)));
          }
          setMarkdown("");
          setFromCache(false);
        }}
      />
    </div>
  );
}
