import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Code2,
  Coins,
  Copy,
  Database,
  Eye,
  Languages,
  RefreshCw,
  Settings,
  Sparkles,
} from "lucide-react";
import type { TranslationError, TranslationMode } from "../types";
import { renderMarkdownWithKatex } from "../lib/markdown";
import { formatMs, formatTokens } from "../lib/utils";

interface TranslationPaneProps {
  hasDoc: boolean;
  pageIndex: number;
  printedPageLabel: string | null;
  markdown: string;
  isTranslating: boolean;
  isStreaming: boolean;
  fromCache: boolean;
  offlineFallback: boolean;
  modelName: string;
  mode: TranslationMode;
  elapsedMs: number;
  promptTokens: number;
  completionTokens: number;
  fontSize: number;
  error: TranslationError | null;
  extractedPreview: string;
  onRequestTranslate: (forceRefresh?: boolean) => void;
  onSwitchMode: (mode: TranslationMode) => void;
  onOpenSettings: () => void;
  onLoadExtractedPreview: () => void;
}

export function TranslationPane({
  hasDoc,
  pageIndex,
  printedPageLabel,
  markdown,
  isTranslating,
  isStreaming,
  fromCache,
  offlineFallback,
  modelName,
  mode,
  elapsedMs,
  promptTokens,
  completionTokens,
  fontSize,
  error,
  extractedPreview,
  onRequestTranslate,
  onSwitchMode,
  onOpenSettings,
  onLoadExtractedPreview,
}: TranslationPaneProps) {
  const [copied, setCopied] = useState(false);
  const [showSource, setShowSource] = useState(false);

  const renderedHtml = useMemo(
    () => renderMarkdownWithKatex(markdown),
    [markdown],
  );

  const handleCopy = async () => {
    if (!markdown) return;
    await navigator.clipboard.writeText(markdown);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const toggleSource = () => {
    const next = !showSource;
    setShowSource(next);
    if (next && hasDoc) {
      onLoadExtractedPreview();
    }
  };

  return (
    <div
      className="flex h-full min-w-0 flex-col"
      style={{ backgroundColor: "var(--bg-surface)" }}
    >
      {/* Slim header & metadata bar */}
      <div
        className="flex h-8 shrink-0 items-center justify-between gap-2 border-b px-3 text-[11px]"
        style={{
          backgroundColor: "var(--bg-header)",
          borderColor: "var(--border)",
          color: "var(--text-secondary)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-medium">AI 译文</span>
          {hasDoc && (
            <span
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] tabular-nums"
              style={{
                backgroundColor: "var(--bg-subtle)",
                color: "var(--text-secondary)",
              }}
              title={
                printedPageLabel
                  ? `对应 PDF 物理第 ${pageIndex + 1} 页（原书印刷页码：${printedPageLabel}）`
                  : `对应 PDF 物理第 ${pageIndex + 1} 页`
              }
            >
              第 {pageIndex + 1} 页{printedPageLabel ? ` · 书页 ${printedPageLabel}` : ""}
            </span>
          )}
          {markdown && !isStreaming && fromCache && (
            <span
              className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
              style={{
                backgroundColor: offlineFallback ? "var(--warn-soft)" : "var(--success-soft)",
                color: offlineFallback ? "var(--warn)" : "var(--success)",
              }}
            >
              <Database className="h-2.5 w-2.5" />
              {offlineFallback ? "历史缓存" : "缓存命中"}
            </span>
          )}
          {isTranslating && (
            <span
              className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
              style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Sparkles className="h-2.5 w-2.5 animate-pulse" />
              {isStreaming ? "流式输出中" : "请求中..."}
            </span>
          )}
          {modelName && markdown && (
            <span className="hidden truncate text-[10px] sm:inline" style={{ color: "var(--text-muted)" }}>
              {modelName}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {markdown && elapsedMs > 0 && (
            <span
              className="hidden items-center gap-0.5 text-[10px] tabular-nums md:flex"
              style={{ color: "var(--text-muted)" }}
              title="翻译耗时"
            >
              <Clock className="h-2.5 w-2.5" />
              {formatMs(elapsedMs)}
            </span>
          )}
          {markdown && (promptTokens > 0 || completionTokens > 0) && (
            <span
              className="hidden items-center gap-0.5 text-[10px] tabular-nums lg:flex"
              style={{ color: "var(--text-muted)" }}
              title={`输入 ${promptTokens} / 输出 ${completionTokens} tokens`}
            >
              <Coins className="h-2.5 w-2.5" />
              {formatTokens(promptTokens)}/{formatTokens(completionTokens)}
            </span>
          )}
          {hasDoc && (
            <button
              onClick={toggleSource}
              title="预览 PDF.js 提取的阅读顺序文本"
              className="flex h-5 items-center gap-1 rounded px-1.5 text-[10px] font-medium transition-colors"
              style={{
                backgroundColor: showSource ? "var(--accent-soft)" : "transparent",
                color: showSource ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Code2 className="h-3 w-3" />
              <span className="hidden sm:inline">提取文本</span>
            </button>
          )}
          {markdown && (
            <button
              onClick={handleCopy}
              title="复制 Markdown 译文"
              className="flex h-5 items-center gap-1 rounded px-1.5 text-[10px] font-medium transition-colors"
              style={{ color: copied ? "var(--success)" : "var(--text-secondary)" }}
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span className="hidden sm:inline">{copied ? "已复制" : "复制"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main readable area */}
      <div className="flex-1 overflow-y-auto px-6 py-6 sm:px-9">
        <div className="mx-auto max-w-[76ch]">
          {/* Extracted text inspector */}
          {showSource && (
            <div
              className="animate-fade-in mb-5 rounded-xl border p-3"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border)",
              }}
            >
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium">
                <span style={{ color: "var(--text-secondary)" }}>
                  第 {pageIndex + 1} 页提取文本（按双栏阅读顺序修复后）
                </span>
                <span style={{ color: "var(--text-muted)" }}>
                  {extractedPreview.length} 字符
                </span>
              </div>
              <pre
                className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border p-2.5 font-mono text-[11px] leading-relaxed"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border)",
                  color: "var(--text-secondary)",
                }}
              >
                {extractedPreview || "(未提取到文本，可能是扫描版 PDF)"}
              </pre>
            </div>
          )}

          {/* Error banner */}
          {error && (
            <div
              className="animate-fade-in mb-5 rounded-xl border p-4"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor: "color-mix(in srgb, var(--danger) 35%, transparent)",
              }}
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  style={{ color: "var(--danger)" }}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold" style={{ color: "var(--danger)" }}>
                    翻译未完成
                  </div>
                  <p
                    className="mt-1 text-xs leading-relaxed"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {error.message}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(error.kind === "config" || error.kind === "auth") && (
                      <button
                        onClick={onOpenSettings}
                        className="flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium"
                        style={{
                          backgroundColor: "var(--bg-surface)",
                          borderColor: "var(--border)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <Settings className="h-3 w-3" />
                        打开设置
                      </button>
                    )}
                    {error.kind === "vision_unsupported" && (
                      <button
                        onClick={() => onSwitchMode("text")}
                        className="flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium"
                        style={{
                          backgroundColor: "var(--bg-surface)",
                          borderColor: "var(--border)",
                          color: "var(--text-primary)",
                        }}
                      >
                        切换至文本模式
                      </button>
                    )}
                    {mode === "text" && error.kind === "config" && (
                      <button
                        onClick={() => onSwitchMode("vision")}
                        className="flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium"
                        style={{
                          backgroundColor: "var(--bg-surface)",
                          borderColor: "var(--border)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <Eye className="h-3 w-3" />
                        尝试视觉识别
                      </button>
                    )}
                    <button
                      onClick={() => onRequestTranslate(true)}
                      className="flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium text-white"
                      style={{ backgroundColor: "var(--danger)" }}
                    >
                      <RefreshCw className="h-3 w-3" />
                      重试
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Markdown + KaTeX content */}
          {markdown ? (
            <article
              className={`sciread-prose animate-fade-in ${isStreaming ? "streaming-caret" : ""}`}
              style={{ fontSize: `${fontSize}px` }}
              dangerouslySetInnerHTML={{ __html: renderedHtml }}
            />
          ) : isTranslating ? (
            <div className="space-y-4 py-8">
              <div className="flex items-center gap-2 text-xs font-medium" style={{ color: "var(--accent)" }}>
                <Sparkles className="h-4 w-4 animate-pulse" />
                正在连接模型并生成第 {pageIndex + 1} 页译文...
              </div>
              <div className="space-y-2.5 opacity-55">
                <div className="h-5 w-2/3 animate-pulse rounded" style={{ backgroundColor: "var(--bg-subtle)" }} />
                <div className="h-3.5 w-full animate-pulse rounded" style={{ backgroundColor: "var(--bg-subtle)" }} />
                <div className="h-3.5 w-11/12 animate-pulse rounded" style={{ backgroundColor: "var(--bg-subtle)" }} />
                <div className="h-3.5 w-4/5 animate-pulse rounded" style={{ backgroundColor: "var(--bg-subtle)" }} />
                <div className="mt-4 h-16 w-full animate-pulse rounded-lg" style={{ backgroundColor: "var(--bg-subtle)" }} />
              </div>
            </div>
          ) : hasDoc ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div
                className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl"
                style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-muted)" }}
              >
                <Languages className="h-6 w-6" />
              </div>
              <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>
                第 {pageIndex + 1} 页尚未翻译
              </p>
              <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
                当前模式：{mode === "vision" ? "视觉识别翻译（复杂公式/扫描版）" : "文本提取翻译（低成本双栏修复）"}
              </p>
              <div className="mt-5 flex items-center gap-2">
                <button
                  onClick={() => onRequestTranslate(false)}
                  className="flex h-9 items-center gap-1.5 rounded-xl px-4 text-xs font-semibold transition-all"
                  style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
                >
                  <Languages className="h-3.5 w-3.5" />
                  翻译此页 (Ctrl+T)
                </button>
                <button
                  onClick={() => onSwitchMode(mode === "text" ? "vision" : "text")}
                  className="flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border)",
                    color: "var(--text-secondary)",
                  }}
                >
                  切到{mode === "text" ? "视觉" : "文本"}模式
                </button>
              </div>
              <div
                className="mt-8 grid grid-cols-2 gap-x-6 gap-y-1.5 text-left text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                <span>`Ctrl+T` / `F5` 翻译当前页</span>
                <span>`Ctrl+Shift+T` 重新翻译</span>
                <span>`Ctrl+M` 切换文本/视觉</span>
                <span>`Ctrl+F` 检索全文</span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-24 text-center">
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                打开 PDF 文献后，译文与本地 KaTeX 数学公式将在此处呈现
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
