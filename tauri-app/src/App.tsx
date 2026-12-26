import { useCallback, useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type {
  AppConfig,
  FitMode,
  ReaderState,
  SearchHit,
  ThemeMode,
  TocItem,
  TranslationError,
  TranslationMode,
} from "./types";
import { api } from "./lib/ipc";
import { HeaderBar } from "./components/HeaderBar";
import { Sidebar } from "./components/Sidebar";
import { PdfPane, type PdfPaneHandle } from "./components/PdfPane";
import { TranslationPane } from "./components/TranslationPane";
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
    strip_thinking_tags: true,
    custom_system_prompt: "",
    cache_enabled: true,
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
  const [toc, setToc] = useState<TocItem[]>([]);
  const [cachedPages, setCachedPages] = useState<Set<number>>(new Set());

  // UI state
  const [mode, setMode] = useState<TranslationMode>("text");
  const [zoom, setZoom] = useState(1.25);
  const [fitMode, setFitMode] = useState<FitMode>("fit_width");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<"toc" | "search" | "pages">("toc");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [extractedPreview, setExtractedPreview] = useState("");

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
        setFitMode(cfg.preferences.fit_mode);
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

  // Listen to streaming chunks from Rust
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    api
      .onTranslateChunk(({ request_id, partial_markdown }) => {
        if (request_id !== activeReqIdRef.current) return;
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
        }
        setIsTranslating(false);
        setIsStreaming(false);
        setError(null);
        setMarkdown("");
        setDocPath(meta.path);
        setFileName(meta.file_name);
        setDocHash(meta.doc_hash);
        setCachedPages(new Set(meta.cached_pages));
        setSearchQuery("");
        setSearchHits([]);
        setExtractedPreview("");
        setPdfBytes(bytes);

        const st = stateSnapshot ?? readerState;
        const saved = st.doc_progress?.[meta.doc_hash];
        const startPage = saved?.page ?? 0;
        setCurrentPage(startPage);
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

      const reqId = ++requestSeqRef.current;
      activeReqIdRef.current = reqId;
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
          const cached = await api.getCachedTranslation(docHash, pageIdx, curMode, false);
          if (reqId !== activeReqIdRef.current) return;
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

        const profile =
          config.profiles.find((p) => p.id === config.active_profile_id) ??
          config.profiles[0];
        let sourceText = "";
        let imageDataUrl = "";

        if (curMode === "vision") {
          const img = await pdfRef.current.renderPageForVision(pageIdx, {
            dpi: profile?.image_dpi ?? 150,
            maxDim: profile?.image_max_dim ?? 1600,
            format: profile?.image_format ?? "jpeg",
            quality: profile?.image_quality ?? 88,
          });
          imageDataUrl = img.dataUrl;
        } else {
          sourceText = await pdfRef.current.extractPageText(pageIdx);
          setExtractedPreview(sourceText);
        }

        if (reqId !== activeReqIdRef.current) return;

        const resp = await api.translatePage({
          request_id: reqId,
          doc_hash: docHash,
          page_index: pageIdx,
          mode: curMode,
          source_text: sourceText,
          image_data_url: imageDataUrl,
          force_refresh: forceRefresh,
          profile_id: profile?.id ?? null,
        });

        if (reqId !== activeReqIdRef.current) return;

        setMarkdown(resp.markdown_text);
        setModelName(resp.model_name);
        setElapsedMs(resp.elapsed_ms);
        setPromptTokens(resp.prompt_tokens);
        setCompletionTokens(resp.completion_tokens);
        setFromCache(resp.from_cache);
        setOfflineFallback(resp.offline_fallback);
        setCachedPages((prev) => {
          const next = new Set(prev);
          next.add(pageIdx);
          return next;
        });
      } catch (err) {
        if (reqId !== activeReqIdRef.current) return;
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
    ({ pageCount: count, toc: outline, computedZoom }: { pageCount: number; toc: TocItem[]; computedZoom: number }) => {
      setPageCount(count);
      setToc(outline);
      if (fitMode !== "custom") setZoom(computedZoom);
      // Scroll to saved page if > 0
      window.setTimeout(() => {
        const saved = readerState.doc_progress?.[docHash]?.page ?? 0;
        if (saved > 0 && saved < count) {
          setCurrentPage(saved);
          pdfRef.current?.scrollToPage(saved);
        }
      }, 180);
    },
    [fitMode, readerState.doc_progress, docHash],
  );

  const saveConfigQuick = useCallback(async (next: AppConfig) => {
    setConfig(next);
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
    handlePageJump,
    currentPage,
    mode,
    pageCount,
    settingsOpen,
    isTranslating,
  ]);

  return (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: "var(--bg-app)" }}>
      <HeaderBar
        fileName={fileName}
        pageCount={pageCount}
        currentPage={currentPage}
        zoom={zoom}
        fitMode={fitMode}
        mode={mode}
        theme={config.preferences.theme}
        sidebarOpen={sidebarOpen}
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
        onOpenPdf={handleOpenPdfDialog}
        onOpenRecent={(p) => loadPdfFromPath(p)}
        onPageChange={handlePageJump}
        onZoomChange={(z, fm) => {
          setZoom(z);
          setFitMode(fm);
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
              searchQuery={searchQuery}
              recentFiles={readerState.recent_files}
              onDocumentLoaded={handleDocumentLoaded}
              onVisiblePageChange={handleVisiblePageChange}
              onZoomChange={(z, fm) => {
                setZoom(z);
                setFitMode(fm);
              }}
              onOpenPdf={handleOpenPdfDialog}
              onOpenRecent={(p) => loadPdfFromPath(p)}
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
