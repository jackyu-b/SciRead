import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Coins,
  Copy,
  Database,
  GripHorizontal,
  Languages,
  RefreshCw,
  Send,
  Settings,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import type {
  MtProvider,
  SnippetAction,
  SnippetEngine,
  SnippetKind,
  TranslationError,
} from "../types";
import { renderMarkdownWithKatex } from "../lib/markdown";
import { formatMs, formatTokens } from "../lib/utils";

interface SnippetPopoverProps {
  open: boolean;
  kind: SnippetKind;
  action: SnippetAction;
  pageIndex: number;
  sourceText: string;
  imageDataUrl: string;
  imageSizeLabel: string;
  customQuestion: string;
  markdown: string;
  modelName: string;
  engine: SnippetEngine;
  mtProvider: MtProvider;
  mtProviderLabel: string;
  fromCache: boolean;
  isLoading: boolean;
  isStreaming: boolean;
  elapsedMs: number;
  promptTokens: number;
  completionTokens: number;
  error: TranslationError | null;
  fontSize: number;
  onClose: () => void;
  onCancel: () => void;
  onSwitchAction: (
    action: SnippetAction,
    engineOverride?: SnippetEngine,
    mtProviderOverride?: MtProvider,
  ) => void;
  onCustomQuestionChange: (q: string) => void;
  onSubmitCustom: () => void;
  onRetranslate: () => void;
  onOpenSettings: () => void;
}

const TEXT_ACTIONS: Array<{ id: SnippetAction; label: string }> = [
  { id: "translate", label: "翻译" },
  { id: "explain_term", label: "术语解释" },
];

const REGION_ACTIONS: Array<{ id: SnippetAction; label: string }> = [
  { id: "translate", label: "翻译" },
  { id: "explain_formula", label: "公式解释" },
  { id: "extract_latex", label: "LaTeX" },
  { id: "explain_figure", label: "图表解释" },
  { id: "custom", label: "自定义" },
];

export function SnippetPopover({
  open,
  kind,
  action,
  pageIndex,
  sourceText,
  imageDataUrl,
  imageSizeLabel,
  customQuestion,
  markdown,
  modelName,
  engine,
  mtProvider,
  mtProviderLabel,
  fromCache,
  isLoading,
  isStreaming,
  elapsedMs,
  promptTokens,
  completionTokens,
  error,
  fontSize,
  onClose,
  onCancel,
  onSwitchAction,
  onCustomQuestionChange,
  onSubmitCustom,
  onRetranslate,
  onOpenSettings,
}: SnippetPopoverProps) {
  const [copied, setCopied] = useState(false);
  // Explicit viewport-clamped (left, top); null = default bottom-right anchor
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
  } | null>(null);

  const renderedHtml = useMemo(() => renderMarkdownWithKatex(markdown), [markdown]);

  const clampToViewport = useCallback(
    (left: number, top: number, rectW?: number, rectH?: number) => {
      const margin = 12;
      const el = panelRef.current;
      const w = rectW ?? el?.offsetWidth ?? 460;
      const h = rectH ?? el?.offsetHeight ?? 240;
      const maxLeft = Math.max(margin, window.innerWidth - w - margin);
      const maxTop = Math.max(margin, window.innerHeight - h - margin);
      return {
        left: Math.min(Math.max(margin, left), maxLeft),
        top: Math.min(Math.max(margin, top), maxTop),
      };
    },
    [],
  );

  // Re-clamp whenever popover grows (long paragraph streaming/loading) or viewport resizes
  useLayoutEffect(() => {
    if (!open) return;
    const syncBounds = () => {
      setPos((prev) => {
        if (!prev) return prev;
        const el = panelRef.current;
        if (!el) return prev;
        const next = clampToViewport(prev.left, prev.top, el.offsetWidth, el.offsetHeight);
        if (Math.abs(next.left - prev.left) < 0.5 && Math.abs(next.top - prev.top) < 0.5) {
          return prev;
        }
        return next;
      });
    };

    syncBounds();
    window.addEventListener("resize", syncBounds);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && panelRef.current) {
      ro = new ResizeObserver(syncBounds);
      ro.observe(panelRef.current);
    }
    return () => {
      window.removeEventListener("resize", syncBounds);
      ro?.disconnect();
    };
  }, [open, markdown, error, kind, action, clampToViewport]);

  if (!open) return null;

  const actions = kind === "region" ? REGION_ACTIONS : TEXT_ACTIONS;

  const handleCopy = async () => {
    if (!markdown) return;
    await navigator.clipboard.writeText(markdown);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const onHeaderMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startLeft: rect.left,
      startTop: rect.top,
    };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const rawLeft = dragRef.current.startLeft + (ev.clientX - dragRef.current.startX);
      const rawTop = dragRef.current.startTop + (ev.clientY - dragRef.current.startY);
      setPos(clampToViewport(rawLeft, rawTop, el.offsetWidth, el.offsetHeight));
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onUp);
  };

  const onHeaderDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    setPos(null);
  };

  return (
    <div
      ref={panelRef}
      className="fixed z-40 flex w-[460px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border"
      style={{
        ...(pos
          ? { left: `${pos.left}px`, top: `${pos.top}px` }
          : { bottom: "20px", right: "20px" }),
        maxHeight: "min(72vh, calc(100vh - 68px))",
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-strong)",
        boxShadow: "var(--shadow-modal)",
      }}
    >
      {/* Draggable header (double-click to reset position) */}
      <div
        onMouseDown={onHeaderMouseDown}
        onDoubleClick={onHeaderDoubleClick}
        title="拖动移动位置，双击重置到右下角"
        className="flex h-10 shrink-0 cursor-move items-center justify-between gap-2 border-b px-3 select-none"
        style={{
          backgroundColor: "var(--bg-header)",
          borderColor: "var(--border)",
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <GripHorizontal className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
          <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
            {kind === "region" ? "局部截图助手" : "划词翻译"}
          </span>
          <span
            className="rounded px-1.5 py-0.5 text-[10px] tabular-nums"
            style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
          >
            第 {pageIndex + 1} 页
          </span>
          {fromCache && markdown && !isStreaming && (
            <span
              className="flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
              style={{ backgroundColor: "var(--success-soft)", color: "var(--success)" }}
            >
              <Database className="h-2.5 w-2.5" />
              缓存
            </span>
          )}
          {isLoading && (
            <span
              className="flex items-center gap-1 text-[10px] font-medium"
              style={{ color: "var(--accent)" }}
            >
              <Sparkles className="h-2.5 w-2.5 animate-pulse" />
              {isStreaming ? "生成中" : "请求中"}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isLoading ? (
            <button
              onClick={onCancel}
              title="停止"
              className="flex h-6 w-6 items-center justify-center rounded-md"
              style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}
            >
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          ) : (
            <button
              onClick={onRetranslate}
              title="忽略缓存重新生成"
              className="flex h-6 w-6 items-center justify-center rounded-md"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          )}
          {markdown && (
            <button
              onClick={handleCopy}
              title="复制结果 Markdown"
              className="flex h-6 w-6 items-center justify-center rounded-md"
              style={{ color: copied ? "var(--success)" : "var(--text-secondary)" }}
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            </button>
          )}
          <button
            onClick={onClose}
            title="关闭 (Esc)"
            className="flex h-6 w-6 items-center justify-center rounded-md"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Action pills + Engine switch */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b px-3 py-1.5"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-header)" }}
      >
        <div className="flex flex-wrap items-center gap-1">
          {actions.map((a) => {
            const active = a.id === action;
            return (
              <button
                key={a.id}
                onClick={() => onSwitchAction(a.id)}
                className="h-6 rounded-md px-2 text-[11px] font-medium transition-all"
                style={{
                  backgroundColor: active ? "var(--accent)" : "var(--bg-subtle)",
                  color: active ? "var(--accent-fg)" : "var(--text-secondary)",
                }}
              >
                {a.label}
              </button>
            );
          })}
        </div>

        {kind === "text" && action === "translate" && (
          <div className="flex items-center gap-1">
            {engine === "mt" && (
              <select
                value={mtProvider}
                onChange={(e) =>
                  onSwitchAction("translate", "mt", e.target.value as MtProvider)
                }
                title="选择机器翻译引擎（失败自动回退备用引擎）"
                className="h-6 cursor-pointer rounded-md border px-1.5 text-[10px] font-medium outline-none"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--bg-surface)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="google">Google</option>
                <option value="bing">Bing</option>
                <option value="mymemory">MyMemory</option>
              </select>
            )}
            <div
              className="flex items-center rounded-md border p-0.5 text-[10px]"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
            >
              <button
                onClick={() => onSwitchAction("translate", "mt", mtProvider)}
                title={`切换机器翻译 (${mtProviderLabel})`}
                className="rounded px-1.5 py-0.5 font-medium"
                style={{
                  backgroundColor: engine === "mt" ? "var(--accent-soft)" : "transparent",
                  color: engine === "mt" ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                MT
              </button>
              <button
                onClick={() => onSwitchAction("translate", "llm")}
                title="切换 LLM 翻译"
                className="rounded px-1.5 py-0.5 font-medium"
                style={{
                  backgroundColor: engine === "llm" ? "var(--accent-soft)" : "transparent",
                  color: engine === "llm" ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                LLM
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Scrollable body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {/* Source preview */}
        {kind === "region" && imageDataUrl ? (
          <div
            className="overflow-hidden rounded-lg border p-1.5"
            style={{ borderColor: "var(--border)", backgroundColor: "#ffffff" }}
          >
            <img
              src={imageDataUrl}
              alt="PDF 局部截图"
              className="mx-auto max-h-36 w-auto object-contain"
            />
            {imageSizeLabel && (
              <div className="mt-1 text-right text-[10px] tabular-nums text-neutral-400">
                {imageSizeLabel}
              </div>
            )}
          </div>
        ) : kind === "text" && sourceText ? (
          <div
            className="line-clamp-3 rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border)",
              color: "var(--text-secondary)",
            }}
            title={sourceText}
          >
            {sourceText}
          </div>
        ) : null}

        {/* Custom question input */}
        {kind === "region" && action === "custom" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSubmitCustom();
            }}
            className="flex gap-1.5"
          >
            <input
              type="text"
              value={customQuestion}
              onChange={(e) => onCustomQuestionChange(e.target.value)}
              placeholder="输入针对截图的提问（如：推导第二步怎么来的？）"
              className="h-8 flex-1 rounded-lg border px-2.5 text-xs outline-none"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="submit"
              disabled={isLoading || !customQuestion.trim()}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg disabled:opacity-40"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        )}

        {/* Error card */}
        {error && (
          <div
            className="rounded-xl border p-3 text-xs"
            style={{
              backgroundColor: "var(--danger-soft)",
              borderColor: "color-mix(in srgb, var(--danger) 35%, transparent)",
            }}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                style={{ color: "var(--danger)" }}
              />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="leading-relaxed" style={{ color: "var(--text-primary)" }}>
                  {error.message}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={onOpenSettings}
                    className="flex h-6 items-center gap-1 rounded border px-2 text-[10px]"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <Settings className="h-2.5 w-2.5" />
                    打开设置
                  </button>
                  {kind === "text" && engine === "mt" && (
                    <button
                      onClick={() => onSwitchAction("translate", "llm")}
                      className="flex h-6 items-center gap-1 rounded border px-2 text-[10px]"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <Languages className="h-2.5 w-2.5" />
                      改用 LLM
                    </button>
                  )}
                  <button
                    onClick={onRetranslate}
                    className="flex h-6 items-center gap-1 rounded px-2 text-[10px] text-white"
                    style={{ backgroundColor: "var(--danger)" }}
                  >
                    重试
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Result Markdown + KaTeX */}
        {markdown ? (
          <article
            className={`sciread-prose ${isStreaming ? "streaming-caret" : ""}`}
            style={{ fontSize: `${Math.max(12, fontSize - 1)}px`, lineHeight: 1.72 }}
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
        ) : isLoading ? (
          <div className="space-y-2 py-2 opacity-60">
            <div className="h-3.5 w-5/6 animate-pulse rounded" style={{ backgroundColor: "var(--bg-subtle)" }} />
            <div className="h-3.5 w-full animate-pulse rounded" style={{ backgroundColor: "var(--bg-subtle)" }} />
            <div className="h-3.5 w-3/4 animate-pulse rounded" style={{ backgroundColor: "var(--bg-subtle)" }} />
          </div>
        ) : null}
      </div>

      {/* Footer stats */}
      {(modelName || elapsedMs > 0) && (
        <div
          className="flex h-7 shrink-0 items-center justify-between border-t px-3 text-[10px] tabular-nums"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-header)",
            color: "var(--text-muted)",
          }}
        >
          <span className="truncate">{modelName || (engine === "mt" ? mtProviderLabel : "")}</span>
          <div className="flex shrink-0 items-center gap-2">
            {elapsedMs > 0 && (
              <span className="flex items-center gap-0.5">
                <Clock className="h-2.5 w-2.5" />
                {formatMs(elapsedMs)}
              </span>
            )}
            {(promptTokens > 0 || completionTokens > 0) && (
              <span className="flex items-center gap-0.5">
                <Coins className="h-2.5 w-2.5" />
                {formatTokens(promptTokens)}/{formatTokens(completionTokens)}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
