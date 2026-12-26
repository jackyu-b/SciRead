import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  FolderOpen,
  History,
  Languages,
  Maximize2,
  Minus,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Sun,
  BookOpen,
  File,
  Rows3,
  Scan,
  Zap,
} from "lucide-react";
import type { ApiProfile, FitMode, ReadingMode, ThemeMode, TranslationMode } from "../types";
import { cx, fileNameFromPath } from "../lib/utils";

interface HeaderBarProps {
  fileName: string;
  pageCount: number;
  currentPage: number;
  zoom: number;
  fitMode: FitMode;
  readingMode: ReadingMode;
  printedPageLabel: string | null;
  mode: TranslationMode;
  theme: ThemeMode;
  sidebarOpen: boolean;
  cropMode: boolean;
  autoTranslate: boolean;
  isTranslating: boolean;
  profiles: ApiProfile[];
  activeProfileId: string;
  recentFiles: string[];
  onToggleSidebar: () => void;
  onToggleCropMode: () => void;
  onOpenPdf: () => void;
  onOpenRecent: (path: string) => void;
  onPageChange: (pageIndex: number) => void;
  onZoomChange: (zoom: number, fitMode: FitMode) => void;
  onReadingModeChange: (readingMode: ReadingMode) => void;
  onModeChange: (mode: TranslationMode) => void;
  onProfileChange: (profileId: string) => void;
  onTranslate: () => void;
  onRetranslate: () => void;
  onCancel: () => void;
  onToggleAutoTranslate: () => void;
  onCycleTheme: () => void;
  onOpenSettings: () => void;
}

export function HeaderBar({
  fileName,
  pageCount,
  currentPage,
  zoom,
  fitMode,
  readingMode,
  printedPageLabel,
  mode,
  theme,
  sidebarOpen,
  cropMode,
  autoTranslate,
  isTranslating,
  profiles,
  activeProfileId,
  recentFiles,
  onToggleSidebar,
  onToggleCropMode,
  onOpenPdf,
  onOpenRecent,
  onPageChange,
  onZoomChange,
  onReadingModeChange,
  onModeChange,
  onProfileChange,
  onTranslate,
  onRetranslate,
  onCancel,
  onToggleAutoTranslate,
  onCycleTheme,
  onOpenSettings,
}: HeaderBarProps) {
  const [pageInput, setPageInput] = useState(String(currentPage + 1));
  const [recentOpen, setRecentOpen] = useState(false);
  const recentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPageInput(String(currentPage + 1));
  }, [currentPage]);

  useEffect(() => {
    if (!recentOpen) return;
    const handler = (e: MouseEvent) => {
      if (recentRef.current && !recentRef.current.contains(e.target as Node)) {
        setRecentOpen(false);
      }
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [recentOpen]);

  const commitPageInput = () => {
    const num = parseInt(pageInput, 10);
    if (!Number.isNaN(num) && pageCount > 0) {
      const clamped = Math.max(1, Math.min(pageCount, num));
      onPageChange(clamped - 1);
      setPageInput(String(clamped));
    } else {
      setPageInput(String(currentPage + 1));
    }
  };

  const hasDoc = pageCount > 0;
  const ThemeIcon = theme === "dark" ? Moon : theme === "sepia" ? BookOpen : Sun;
  const themeLabel = theme === "dark" ? "深色" : theme === "sepia" ? "护眼" : "浅色";

  return (
    <header
      className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3 select-none"
      style={{
        backgroundColor: "var(--bg-header)",
        borderColor: "var(--border)",
      }}
    >
      {/* Left: Brand, Sidebar, Open PDF */}
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          onClick={onToggleSidebar}
          title="显示/隐藏侧栏 (Ctrl+B)"
          className={cx(
            "flex h-8 w-8 items-center justify-center rounded-lg transition-colors",
            sidebarOpen ? "font-semibold" : "",
          )}
          style={{
            backgroundColor: sidebarOpen ? "var(--accent-soft)" : "transparent",
            color: sidebarOpen ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <div className="relative flex items-center" ref={recentRef}>
          <button
            onClick={onOpenPdf}
            title="打开 PDF (Ctrl+O)"
            className="flex h-8 items-center gap-1.5 rounded-l-lg border px-2.5 text-xs font-medium transition-colors hover:brightness-95"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border)",
              color: "var(--text-primary)",
            }}
          >
            <FolderOpen className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span className="hidden sm:inline">打开</span>
          </button>
          <button
            onClick={() => setRecentOpen((v) => !v)}
            title="最近打开"
            className="flex h-8 w-6 items-center justify-center rounded-r-lg border border-l-0 transition-colors"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border)",
              color: "var(--text-secondary)",
            }}
          >
            <ChevronDown className="h-3 w-3" />
          </button>

          {recentOpen && (
            <div
              className="animate-fade-in absolute left-0 top-9 z-50 w-80 overflow-hidden rounded-xl border p-1.5"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border)",
                boxShadow: "var(--shadow-modal)",
              }}
            >
              <div
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                <History className="h-3 w-3" />
                最近打开的文献
              </div>
              {recentFiles.length === 0 ? (
                <div
                  className="px-2.5 py-3 text-center text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  暂无历史记录
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto">
                  {recentFiles.map((path) => (
                    <button
                      key={path}
                      onClick={() => {
                        setRecentOpen(false);
                        onOpenRecent(path);
                      }}
                      className="flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left transition-colors"
                      style={{ color: "var(--text-primary)" }}
                      onMouseEnter={(e) =>
                        (e.currentTarget.style.backgroundColor = "var(--bg-hover)")
                      }
                      onMouseLeave={(e) =>
                        (e.currentTarget.style.backgroundColor = "transparent")
                      }
                    >
                      <span className="truncate text-xs font-medium">
                        {fileNameFromPath(path)}
                      </span>
                      <span
                        className="truncate text-[10px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {path}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div
          className="ml-1 hidden max-w-[200px] truncate text-xs font-medium lg:block"
          style={{ color: "var(--text-secondary)" }}
          title={fileName || "SciRead"}
        >
          {fileName || "SciRead"}
        </div>
      </div>

      {/* Center: Pager + Zoom + Mode segmented pill */}
      <div className="flex items-center gap-2">
        {/* Page navigation */}
        <div
          className="flex h-8 items-center rounded-lg border px-1"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
          }}
        >
          <button
            disabled={!hasDoc || currentPage <= 0}
            onClick={() => onPageChange(currentPage - 1)}
            title="上一页 (← / PageUp)"
            className="flex h-6 w-6 items-center justify-center rounded disabled:opacity-30"
            style={{ color: "var(--text-secondary)" }}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <input
            type="text"
            inputMode="numeric"
            aria-label="PDF 物理页码"
            title={
              hasDoc
                ? printedPageLabel
                  ? `PDF 物理页码 ${currentPage + 1} / ${pageCount}（原书印刷页码：${printedPageLabel}）`
                  : `PDF 物理页码 ${currentPage + 1} / ${pageCount}`
                : "页码"
            }
            disabled={!hasDoc}
            value={hasDoc ? pageInput : "0"}
            onChange={(e) => setPageInput(e.target.value)}
            onBlur={commitPageInput}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commitPageInput();
                (e.target as HTMLInputElement).blur();
              }
            }}
            className="h-6 w-9 bg-transparent text-center text-xs font-medium tabular-nums outline-none disabled:opacity-40"
            style={{ color: "var(--text-primary)" }}
          />
          <span
            className="pr-1 text-xs tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            / {pageCount}
          </span>
          <button
            disabled={!hasDoc || currentPage >= pageCount - 1}
            onClick={() => onPageChange(currentPage + 1)}
            title="下一页 (→ / PageDown)"
            className="flex h-6 w-6 items-center justify-center rounded disabled:opacity-30"
            style={{ color: "var(--text-secondary)" }}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Zoom controls */}
        <div
          className="hidden h-8 items-center rounded-lg border px-1 md:flex"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
          }}
        >
          <button
            disabled={!hasDoc}
            onClick={() => onZoomChange(Math.max(0.5, zoom - 0.15), "custom")}
            title="缩小 (Ctrl+-)"
            className="flex h-6 w-6 items-center justify-center rounded disabled:opacity-30"
            style={{ color: "var(--text-secondary)" }}
          >
            <Minus className="h-3 w-3" />
          </button>
          <button
            disabled={!hasDoc}
            onClick={() =>
              onZoomChange(zoom, fitMode === "fit_width" ? "fit_page" : "fit_width")
            }
            title="切换适宽 / 适页 (Ctrl+0)"
            className="flex h-6 min-w-[46px] items-center justify-center rounded px-1 text-[11px] font-medium tabular-nums disabled:opacity-30"
            style={{ color: "var(--text-primary)" }}
          >
            {fitMode === "fit_width"
              ? `${Math.round(zoom * 100)}%`
              : fitMode === "fit_page"
                ? "适页"
                : `${Math.round(zoom * 100)}%`}
          </button>
          <button
            disabled={!hasDoc}
            onClick={() => onZoomChange(Math.min(3.5, zoom + 0.15), "custom")}
            title="放大 (Ctrl++)"
            className="flex h-6 w-6 items-center justify-center rounded disabled:opacity-30"
            style={{ color: "var(--text-secondary)" }}
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            disabled={!hasDoc}
            onClick={() => onZoomChange(zoom, "fit_width")}
            title="适合宽度"
            className="ml-0.5 flex h-6 w-6 items-center justify-center rounded disabled:opacity-30"
            style={{
              backgroundColor: fitMode === "fit_width" ? "var(--accent-soft)" : "transparent",
              color: fitMode === "fit_width" ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            <Maximize2 className="h-3 w-3" />
          </button>
        </div>

        {/* Reading mode segmented toggle (single vs continuous) */}
        <div
          className="hidden h-8 items-center rounded-lg border p-0.5 lg:flex"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: "var(--border)",
          }}
        >
          <button
            onClick={() => onReadingModeChange("single")}
            title="单页对照模式（左右严格锁定同一 PDF 页）"
            className="flex h-[26px] items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-all"
            style={{
              backgroundColor: readingMode === "single" ? "var(--bg-surface)" : "transparent",
              color: readingMode === "single" ? "var(--accent)" : "var(--text-secondary)",
              boxShadow: readingMode === "single" ? "var(--shadow-sm)" : "none",
            }}
          >
            <File className="h-3 w-3" />
            单页
          </button>
          <button
            onClick={() => onReadingModeChange("continuous")}
            title="连续滚动模式（以视口主要可见页同步译文）"
            className="flex h-[26px] items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-all"
            style={{
              backgroundColor: readingMode === "continuous" ? "var(--bg-surface)" : "transparent",
              color: readingMode === "continuous" ? "var(--accent)" : "var(--text-secondary)",
              boxShadow: readingMode === "continuous" ? "var(--shadow-sm)" : "none",
            }}
          >
            <Rows3 className="h-3 w-3" />
            连续
          </button>
        </div>

        {/* Mode segmented toggle */}
        <div
          className="flex h-8 items-center rounded-lg border p-0.5"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: "var(--border)",
          }}
        >
          <button
            onClick={() => onModeChange("text")}
            title="文本提取翻译 (Ctrl+M 切换)"
            className="flex h-[26px] items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-all"
            style={{
              backgroundColor: mode === "text" ? "var(--bg-surface)" : "transparent",
              color: mode === "text" ? "var(--accent)" : "var(--text-secondary)",
              boxShadow: mode === "text" ? "var(--shadow-sm)" : "none",
            }}
          >
            <FileText className="h-3 w-3" />
            文本
          </button>
          <button
            onClick={() => onModeChange("vision")}
            title="视觉识别翻译 (复杂公式/扫描版，Ctrl+M 切换)"
            className="flex h-[26px] items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-all"
            style={{
              backgroundColor: mode === "vision" ? "var(--bg-surface)" : "transparent",
              color: mode === "vision" ? "var(--accent)" : "var(--text-secondary)",
              boxShadow: mode === "vision" ? "var(--shadow-sm)" : "none",
            }}
          >
            <Eye className="h-3 w-3" />
            视觉
          </button>
        </div>
      </div>

      {/* Right: Model + Translate + Auto + Theme + Settings */}
      <div className="flex items-center gap-1.5">
        <select
          value={activeProfileId}
          onChange={(e) => onProfileChange(e.target.value)}
          title="选择模型配置"
          className="hidden h-8 max-w-[165px] cursor-pointer rounded-lg border px-2 text-xs font-medium outline-none xl:block"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            color: "var(--text-primary)",
          }}
        >
          <optgroup label="LLM 大模型">
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.supports_vision ? `👁 ${p.name}` : p.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="免费机器翻译（仅文本）">
            <option value="__mt__:google">🌐 Google 翻译</option>
            <option value="__mt__:bing">🌐 Bing 翻译</option>
            <option value="__mt__:mymemory">🌐 MyMemory 翻译</option>
          </optgroup>
        </select>

        {isTranslating ? (
          <button
            onClick={onCancel}
            title="停止翻译 (Esc)"
            className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-white transition-colors"
            style={{ backgroundColor: "var(--danger)" }}
          >
            <Square className="h-3 w-3 fill-current" />
            停止
          </button>
        ) : (
          <button
            disabled={!hasDoc}
            onClick={onTranslate}
            title="翻译当前页 (Ctrl+T / F5)"
            className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-all disabled:opacity-40"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            <Languages className="h-3.5 w-3.5" />
            翻译
          </button>
        )}

        <button
          disabled={!hasDoc}
          onClick={onToggleCropMode}
          title="框选局部截图翻译 (Ctrl+Shift+S)"
          className="flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:opacity-35"
          style={{
            backgroundColor: cropMode ? "var(--accent-soft)" : "var(--bg-surface)",
            borderColor: cropMode ? "var(--accent)" : "var(--border)",
            color: cropMode ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          <Scan className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">框选</span>
        </button>

        <button
          disabled={!hasDoc || isTranslating}
          onClick={onRetranslate}
          title="忽略缓存重新翻译 (Ctrl+Shift+T)"
          className="flex h-8 w-8 items-center justify-center rounded-lg border transition-colors disabled:opacity-35"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>

        <button
          onClick={onToggleAutoTranslate}
          title="翻页时自动翻译"
          className="hidden h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors sm:flex"
          style={{
            backgroundColor: autoTranslate ? "var(--accent-soft)" : "var(--bg-surface)",
            borderColor: autoTranslate ? "var(--accent)" : "var(--border)",
            color: autoTranslate ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          <Zap className="h-3 w-3" />
          自动
        </button>

        <button
          onClick={onCycleTheme}
          title={`切换主题（当前：${themeLabel}）`}
          className="flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          <ThemeIcon className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">{themeLabel}</span>
        </button>

        <button
          onClick={onOpenSettings}
          title="设置 (Ctrl+,)"
          className="flex h-8 w-8 items-center justify-center rounded-lg border transition-colors"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          <Settings className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
