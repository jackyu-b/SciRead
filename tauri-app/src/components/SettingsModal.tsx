import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  Loader2,
  Plus,
  Server,
  Sliders,
  Star,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type {
  ApiProfile,
  AppConfig,
  AppPathsInfo,
  CacheStats,
  LayoutComponentStatus,
  LayoutDownloadProgress,
  MtProvider,
  ReadingMode,
  SnippetEngine,
  ThemeMode,
} from "../types";
import { api } from "../lib/ipc";
import { disposeLayoutWorker } from "../lib/layoutRuntime";
import { formatBytes, formatTokens } from "../lib/utils";

interface SettingsModalProps {
  open: boolean;
  config: AppConfig;
  currentDocHash: string;
  onClose: () => void;
  onSave: (cfg: AppConfig) => Promise<void>;
  onCacheCleared: () => void;
}

export function SettingsModal({
  open,
  config,
  currentDocHash,
  onClose,
  onSave,
  onCacheCleared,
}: SettingsModalProps) {
  const [tab, setTab] = useState<"api" | "prefs" | "cache">("api");
  const [draft, setDraft] = useState<AppConfig>(() => structuredClone(config));
  const [selectedId, setSelectedId] = useState(config.active_profile_id);
  const [showKey, setShowKey] = useState(false);
  const [extraText, setExtraText] = useState("{}");
  const [extraError, setExtraError] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [pathsInfo, setPathsInfo] = useState<AppPathsInfo | null>(null);
  const [cacheNotice, setCacheNotice] = useState("");
  const [layoutStatus, setLayoutStatus] = useState<LayoutComponentStatus | null>(null);
  const [layoutDownloading, setLayoutDownloading] = useState(false);
  const [layoutProgress, setLayoutProgress] = useState<LayoutDownloadProgress | null>(null);
  const [layoutError, setLayoutError] = useState("");

  useEffect(() => {
    if (!open) return;
    const cloned = structuredClone(config);
    setDraft(cloned);
    const active = cloned.active_profile_id || cloned.profiles[0]?.id || "";
    setSelectedId(active);
    const prof = cloned.profiles.find((p) => p.id === active);
    setExtraText(JSON.stringify(prof?.extra_body ?? {}, null, 2));
    setExtraError("");
    setTestResult(null);
    setCacheNotice("");
    api.getCacheStats().then(setCacheStats).catch(() => {});
    api.getPathsInfo().then(setPathsInfo).catch(() => {});
    api.getLayoutComponentStatus().then(setLayoutStatus).catch(() => {});
    setLayoutError("");
    setLayoutProgress(null);
  }, [open, config]);

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | undefined;
    api
      .onLayoutDownloadProgress((p) => setLayoutProgress(p))
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [open]);

  if (!open) return null;

  const selected =
    draft.profiles.find((p) => p.id === selectedId) ?? draft.profiles[0];

  const selectProfile = (id: string) => {
    // Save current extraText first if valid
    setSelectedId(id);
    const next = draft.profiles.find((p) => p.id === id);
    setExtraText(JSON.stringify(next?.extra_body ?? {}, null, 2));
    setExtraError("");
    setTestResult(null);
    setShowKey(false);
  };

  const updateSelected = (patch: Partial<ApiProfile>) => {
    if (!selected) return;
    setDraft((prev) => ({
      ...prev,
      profiles: prev.profiles.map((p) =>
        p.id === selected.id ? { ...p, ...patch } : p,
      ),
    }));
  };

  const addProfile = () => {
    const id = Math.random().toString(16).slice(2, 10);
    const created: ApiProfile = {
      id,
      name: "新模型配置",
      base_url: "https://api.openai.com/v1",
      api_key: "",
      model: "",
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
    };
    setDraft((prev) => ({ ...prev, profiles: [...prev.profiles, created] }));
    setSelectedId(id);
    setExtraText("{}");
    setTestResult(null);
  };

  const duplicateProfile = () => {
    if (!selected) return;
    const id = Math.random().toString(16).slice(2, 10);
    const copy: ApiProfile = {
      ...structuredClone(selected),
      id,
      name: `${selected.name} (副本)`,
    };
    setDraft((prev) => ({ ...prev, profiles: [...prev.profiles, copy] }));
    setSelectedId(id);
    setTestResult(null);
  };

  const deleteProfile = () => {
    if (!selected || draft.profiles.length <= 1) return;
    const remaining = draft.profiles.filter((p) => p.id !== selected.id);
    const nextActive =
      draft.active_profile_id === selected.id
        ? remaining[0].id
        : draft.active_profile_id;
    setDraft((prev) => ({
      ...prev,
      active_profile_id: nextActive,
      profiles: remaining,
    }));
    selectProfile(remaining[0].id);
  };

  const handleExtraTextChange = (val: string) => {
    setExtraText(val);
    try {
      const parsed = val.trim() ? JSON.parse(val) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        updateSelected({ extra_body: parsed });
        setExtraError("");
      } else {
        setExtraError("Extra Body 必须是 JSON 对象");
      }
    } catch {
      setExtraError("JSON 格式有误");
    }
  };

  const handleTest = async () => {
    if (!selected || extraError) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testConnection(selected);
      setTestResult(res);
    } catch (e) {
      setTestResult({ ok: false, message: String(e) });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveClick = async () => {
    if (extraError) {
      setTab("api");
      return;
    }
    await onSave(draft);
    onClose();
  };

  const handleClearDocCache = async () => {
    if (!currentDocHash) return;
    const removed = await api.clearDocumentCache(currentDocHash);
    setCacheNotice(`已清除当前文献的 ${removed} 条缓存`);
    setCacheStats(await api.getCacheStats());
    onCacheCleared();
  };

  const handleClearAllCache = async () => {
    const removed = await api.clearAllCache();
    setCacheNotice(`已清空全部 ${removed} 条本地缓存`);
    setCacheStats(await api.getCacheStats());
    onCacheCleared();
  };

  const inputStyle = {
    backgroundColor: "var(--bg-surface)",
    borderColor: "var(--border)",
    color: "var(--text-primary)",
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(10, 14, 20, 0.45)", backdropFilter: "blur(3px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="animate-fade-in flex h-[640px] w-full max-w-[880px] flex-col overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: "var(--bg-header)",
          borderColor: "var(--border)",
          boxShadow: "var(--shadow-modal)",
        }}
      >
        {/* Top bar */}
        <div
          className="flex h-13 shrink-0 items-center justify-between border-b px-5"
          style={{ borderColor: "var(--border)" }}
        >
          <div className="flex items-center gap-5">
            <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
              设置
            </h2>
            <nav className="flex items-center gap-1">
              {[
                { id: "api" as const, icon: Server, label: "模型与 API" },
                { id: "prefs" as const, icon: Sliders, label: "阅读与翻译" },
                { id: "cache" as const, icon: Database, label: "缓存与数据" },
              ].map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setTab(item.id)}
                    className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: active ? "var(--accent-soft)" : "transparent",
                      color: active ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>
          <button
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5">
          {tab === "api" && selected && (
            <div className="flex h-full gap-5">
              {/* Left profile list */}
              <div className="flex w-56 shrink-0 flex-col gap-2">
                <div className="flex-1 space-y-1 overflow-y-auto pr-1">
                  {draft.profiles.map((p) => {
                    const isSel = p.id === selected.id;
                    const isActive = p.id === draft.active_profile_id;
                    return (
                      <button
                        key={p.id}
                        onClick={() => selectProfile(p.id)}
                        className="flex w-full flex-col gap-0.5 rounded-xl border px-3 py-2 text-left transition-all"
                        style={{
                          backgroundColor: isSel ? "var(--bg-surface)" : "transparent",
                          borderColor: isSel ? "var(--accent)" : "transparent",
                          boxShadow: isSel ? "var(--shadow-sm)" : "none",
                        }}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className="truncate text-xs font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {p.name}
                          </span>
                          {isActive && (
                            <Star
                              className="h-3 w-3 shrink-0 fill-current"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                        </div>
                        <span
                          className="truncate text-[10px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {p.model || "(未填 Model)"}
                          {p.supports_vision ? " · 视觉" : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    onClick={addProfile}
                    className="flex h-7 items-center justify-center gap-1 rounded-lg border text-[11px]"
                    style={inputStyle}
                  >
                    <Plus className="h-3 w-3" /> 新建
                  </button>
                  <button
                    onClick={duplicateProfile}
                    className="flex h-7 items-center justify-center gap-1 rounded-lg border text-[11px]"
                    style={inputStyle}
                  >
                    <Copy className="h-3 w-3" /> 复制
                  </button>
                  <button
                    disabled={draft.profiles.length <= 1}
                    onClick={deleteProfile}
                    className="flex h-7 items-center justify-center gap-1 rounded-lg border text-[11px] disabled:opacity-35"
                    style={inputStyle}
                  >
                    <Trash2 className="h-3 w-3" /> 删除
                  </button>
                </div>
                <button
                  disabled={draft.active_profile_id === selected.id}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, active_profile_id: selected.id }))
                  }
                  className="flex h-8 items-center justify-center rounded-lg border text-xs font-medium disabled:opacity-45"
                  style={{
                    backgroundColor:
                      draft.active_profile_id === selected.id
                        ? "var(--accent-soft)"
                        : "var(--bg-surface)",
                    borderColor:
                      draft.active_profile_id === selected.id
                        ? "var(--accent)"
                        : "var(--border)",
                    color:
                      draft.active_profile_id === selected.id
                        ? "var(--accent)"
                        : "var(--text-primary)",
                  }}
                >
                  {draft.active_profile_id === selected.id ? "当前使用模型" : "设为当前使用模型"}
                </button>
              </div>

              {/* Right profile form */}
              <div className="flex-1 space-y-3.5 overflow-y-auto pr-1">
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                      配置名称
                    </span>
                    <input
                      value={selected.name}
                      onChange={(e) => updateSelected({ name: e.target.value })}
                      className="h-8 rounded-lg border px-2.5 text-xs outline-none"
                      style={inputStyle}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                      Model ID
                    </span>
                    <input
                      value={selected.model}
                      onChange={(e) => updateSelected({ model: e.target.value })}
                      placeholder="deepseek-chat / gpt-4o-mini / qwen-vl-plus"
                      className="h-8 rounded-lg border px-2.5 text-xs outline-none"
                      style={inputStyle}
                    />
                  </label>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                    Base URL (OpenAI 兼容接口)
                  </span>
                  <input
                    value={selected.base_url}
                    onChange={(e) => updateSelected({ base_url: e.target.value })}
                    placeholder="https://api.deepseek.com/v1"
                    className="h-8 rounded-lg border px-2.5 text-xs outline-none"
                    style={inputStyle}
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                    API Key
                  </span>
                  <div className="flex gap-1.5">
                    <input
                      type={showKey ? "text" : "password"}
                      value={selected.api_key}
                      onChange={(e) => updateSelected({ api_key: e.target.value })}
                      placeholder="sk-..."
                      className="h-8 flex-1 rounded-lg border px-2.5 text-xs outline-none"
                      style={inputStyle}
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border"
                      style={inputStyle}
                      title={showKey ? "隐藏" : "显示"}
                    >
                      {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </label>

                <div className="flex items-center gap-5 pt-0.5">
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={selected.supports_vision}
                      onChange={(e) => updateSelected({ supports_vision: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    支持视觉输入 (图片/公式识别)
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={selected.stream}
                      onChange={(e) => updateSelected({ stream: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    启用流式输出
                  </label>
                </div>

                {/* Request params */}
                <div className="grid grid-cols-4 gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>Temp</span>
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={2}
                      value={selected.temperature}
                      onChange={(e) =>
                        updateSelected({ temperature: Number(e.target.value) || 0 })
                      }
                      className="h-8 rounded-lg border px-2 text-xs tabular-nums outline-none"
                      style={inputStyle}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>Max Tokens</span>
                    <input
                      type="number"
                      step={256}
                      min={256}
                      max={32768}
                      value={selected.max_tokens}
                      onChange={(e) =>
                        updateSelected({ max_tokens: Number(e.target.value) || 4096 })
                      }
                      className="h-8 rounded-lg border px-2 text-xs tabular-nums outline-none"
                      style={inputStyle}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>超时 (s)</span>
                    <input
                      type="number"
                      min={10}
                      max={600}
                      value={selected.timeout}
                      onChange={(e) =>
                        updateSelected({ timeout: Number(e.target.value) || 90 })
                      }
                      className="h-8 rounded-lg border px-2 text-xs tabular-nums outline-none"
                      style={inputStyle}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>重试次数</span>
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={selected.max_retries}
                      onChange={(e) =>
                        updateSelected({ max_retries: Number(e.target.value) || 0 })
                      }
                      className="h-8 rounded-lg border px-2 text-xs tabular-nums outline-none"
                      style={inputStyle}
                    />
                  </label>
                </div>

                {/* Vision image params */}
                <div className="grid grid-cols-4 gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>视觉 DPI</span>
                    <input
                      type="number"
                      min={72}
                      max={300}
                      value={selected.image_dpi}
                      onChange={(e) =>
                        updateSelected({ image_dpi: Number(e.target.value) || 150 })
                      }
                      className="h-8 rounded-lg border px-2 text-xs tabular-nums outline-none"
                      style={inputStyle}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>最大边 (px)</span>
                    <input
                      type="number"
                      step={100}
                      min={800}
                      max={3200}
                      value={selected.image_max_dim}
                      onChange={(e) =>
                        updateSelected({ image_max_dim: Number(e.target.value) || 1600 })
                      }
                      className="h-8 rounded-lg border px-2 text-xs tabular-nums outline-none"
                      style={inputStyle}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>图像格式</span>
                    <select
                      value={selected.image_format}
                      onChange={(e) =>
                        updateSelected({
                          image_format: e.target.value === "png" ? "png" : "jpeg",
                        })
                      }
                      className="h-8 rounded-lg border px-2 text-xs outline-none"
                      style={inputStyle}
                    >
                      <option value="jpeg">JPEG</option>
                      <option value="png">PNG</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>JPEG 质量</span>
                    <input
                      type="number"
                      min={50}
                      max={100}
                      value={selected.image_quality}
                      onChange={(e) =>
                        updateSelected({ image_quality: Number(e.target.value) || 88 })
                      }
                      className="h-8 rounded-lg border px-2 text-xs tabular-nums outline-none"
                      style={inputStyle}
                    />
                  </label>
                </div>

                {/* Extra Body */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                      Extra Body (JSON)
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          handleExtraTextChange(
                            JSON.stringify({ enable_thinking: false }, null, 2),
                          )
                        }
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                      >
                        关闭深度思考示例
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExtraTextChange("{}")}
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                      >
                        清空
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    value={extraText}
                    onChange={(e) => handleExtraTextChange(e.target.value)}
                    className="rounded-lg border p-2 font-mono text-[11px] outline-none"
                    style={inputStyle}
                  />
                  {extraError && (
                    <span className="text-[11px]" style={{ color: "var(--danger)" }}>
                      {extraError}
                    </span>
                  )}
                </div>

                {/* Test connection */}
                <div className="flex items-center gap-3 pt-1">
                  <button
                    disabled={testing || Boolean(extraError)}
                    onClick={handleTest}
                    className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium disabled:opacity-45"
                    style={inputStyle}
                  >
                    {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    测试连接
                  </button>
                  {testResult && (
                    <div
                      className="flex min-w-0 items-center gap-1.5 text-xs"
                      style={{
                        color: testResult.ok ? "var(--success)" : "var(--danger)",
                      }}
                    >
                      {testResult.ok ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="truncate">{testResult.message}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === "prefs" && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-4">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                    默认翻译模式
                  </span>
                  <select
                    value={draft.preferences.default_mode}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        preferences: {
                          ...prev.preferences,
                          default_mode: e.target.value === "vision" ? "vision" : "text",
                        },
                      }))
                    }
                    className="h-9 rounded-lg border px-3 text-xs outline-none"
                    style={inputStyle}
                  >
                    <option value="text">文本提取翻译（默认低成本）</option>
                    <option value="vision">视觉识别翻译（复杂公式/扫描版）</option>
                  </select>
                </label>

                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                    默认阅读模式
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "continuous", label: "连续滚动" },
                        { id: "single", label: "单页对照" },
                      ] as Array<{ id: ReadingMode; label: string }>
                    ).map((rm) => {
                      const active = (draft.preferences.reading_mode || "continuous") === rm.id;
                      return (
                        <button
                          key={rm.id}
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              preferences: { ...prev.preferences, reading_mode: rm.id },
                            }))
                          }
                          className="h-9 rounded-lg border text-xs font-medium transition-all"
                          style={{
                            backgroundColor: active ? "var(--accent-soft)" : "var(--bg-surface)",
                            borderColor: active ? "var(--accent)" : "var(--border)",
                            color: active ? "var(--accent)" : "var(--text-primary)",
                          }}
                        >
                          {rm.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                    界面主题
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: "light", label: "学术浅色" },
                        { id: "sepia", label: "护眼米黄" },
                        { id: "dark", label: "深色夜间" },
                      ] as Array<{ id: ThemeMode; label: string }>
                    ).map((t) => {
                      const active = draft.preferences.theme === t.id;
                      return (
                        <button
                          key={t.id}
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              preferences: { ...prev.preferences, theme: t.id },
                            }))
                          }
                          className="h-9 rounded-lg border text-xs font-medium transition-all"
                          style={{
                            backgroundColor: active ? "var(--accent-soft)" : "var(--bg-surface)",
                            borderColor: active ? "var(--accent)" : "var(--border)",
                            color: active ? "var(--accent)" : "var(--text-primary)",
                          }}
                        >
                          {t.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <label className="flex flex-col gap-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                      译文字号
                    </span>
                    <span className="tabular-nums" style={{ color: "var(--accent)" }}>
                      {draft.preferences.translation_font_size} px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={24}
                    value={draft.preferences.translation_font_size}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        preferences: {
                          ...prev.preferences,
                          translation_font_size: Number(e.target.value),
                        },
                      }))
                    }
                    className="accent-[var(--accent)]"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                      自动翻译防抖延迟
                    </span>
                    <span className="tabular-nums" style={{ color: "var(--accent)" }}>
                      {draft.preferences.auto_translate_delay_ms} ms
                    </span>
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={2000}
                    step={50}
                    value={draft.preferences.auto_translate_delay_ms}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        preferences: {
                          ...prev.preferences,
                          auto_translate_delay_ms: Number(e.target.value),
                        },
                      }))
                    }
                    className="accent-[var(--accent)]"
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-6">
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.preferences.auto_translate}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        preferences: { ...prev.preferences, auto_translate: e.target.checked },
                      }))
                    }
                    className="accent-[var(--accent)]"
                  />
                  翻页后自动触发翻译
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.preferences.strip_thinking_tags}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        preferences: {
                          ...prev.preferences,
                          strip_thinking_tags: e.target.checked,
                        },
                      }))
                    }
                    className="accent-[var(--accent)]"
                  />
                  自动隐藏推理模型的 &lt;think&gt;...&lt;/think&gt;
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.preferences.cache_enabled}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        preferences: { ...prev.preferences, cache_enabled: e.target.checked },
                      }))
                    }
                    className="accent-[var(--accent)]"
                  />
                  启用本地 SQLite 缓存
                </label>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                    自定义系统提示词（留空使用内置理工科专业翻译提示词）
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        const def = await api.getDefaultPrompt();
                        setDraft((prev) => ({
                          ...prev,
                          preferences: { ...prev.preferences, custom_system_prompt: def },
                        }));
                      }}
                      className="rounded px-2 py-1 text-[10px]"
                      style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                    >
                      载入内置提示词
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          preferences: { ...prev.preferences, custom_system_prompt: "" },
                        }))
                      }
                      className="rounded px-2 py-1 text-[10px]"
                      style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                    >
                      恢复默认
                    </button>
                  </div>
                </div>
                <textarea
                  rows={8}
                  value={draft.preferences.custom_system_prompt}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      preferences: {
                        ...prev.preferences,
                        custom_system_prompt: e.target.value,
                      },
                    }))
                  }
                  placeholder="留空则自动使用内置面向力学/热力学/流体/电磁/等离子体/传热/数值计算的翻译提示词..."
                  className="rounded-xl border p-3 text-xs leading-relaxed outline-none"
                  style={inputStyle}
                />
              </div>

              {/* Independent selection & crop translation settings */}
              <div
                className="space-y-3 rounded-xl border p-4"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border)",
                }}
              >
                <div className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                  划词选区与局部截图设置（独立于整页翻译）
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      默认划词翻译引擎
                    </span>
                    <select
                      value={draft.preferences.snippet_engine || "mt"}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          preferences: {
                            ...prev.preferences,
                            snippet_engine: e.target.value as SnippetEngine,
                          },
                        }))
                      }
                      className="h-8 rounded-lg border px-2 text-xs outline-none"
                      style={inputStyle}
                    >
                      <option value="mt">传统机器翻译（免费/快速）</option>
                      <option value="llm">LLM 大模型翻译（术语更准）</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      机器翻译服务商
                    </span>
                    <select
                      value={draft.preferences.mt_provider || "google"}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          preferences: {
                            ...prev.preferences,
                            mt_provider: e.target.value as MtProvider,
                          },
                        }))
                      }
                      className="h-8 rounded-lg border px-2 text-xs outline-none"
                      style={inputStyle}
                    >
                      <option value="google">Google Translate（免 Key）</option>
                      <option value="bing">Bing Translator（免 Key / 备用）</option>
                      <option value="mymemory">MyMemory MT（免 Key / 备用）</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      划词 / 术语解释 LLM 模型
                    </span>
                    <select
                      value={draft.preferences.snippet_profile_id || ""}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          preferences: {
                            ...prev.preferences,
                            snippet_profile_id: e.target.value,
                          },
                        }))
                      }
                      className="h-8 rounded-lg border px-2 text-xs outline-none"
                      style={inputStyle}
                    >
                      <option value="">跟随整页当前模型</option>
                      {draft.profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      局部截图视觉模型
                    </span>
                    <select
                      value={draft.preferences.vision_snippet_profile_id || ""}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          preferences: {
                            ...prev.preferences,
                            vision_snippet_profile_id: e.target.value,
                          },
                        }))
                      }
                      className="h-8 rounded-lg border px-2 text-xs outline-none"
                      style={inputStyle}
                    >
                      <option value="">自动选用首个视觉模型</option>
                      {draft.profiles
                        .filter((p) => p.supports_vision)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>
                <label className="flex flex-col gap-1 pt-1">
                  <div className="flex justify-between text-[11px]">
                    <span style={{ color: "var(--text-secondary)" }}>
                      局部截图独立分辨率（不受屏幕缩放影响）
                    </span>
                    <span className="tabular-nums" style={{ color: "var(--accent)" }}>
                      {draft.preferences.crop_dpi || 280} DPI
                    </span>
                  </div>
                  <input
                    type="range"
                    min={150}
                    max={400}
                    step={10}
                    value={draft.preferences.crop_dpi || 280}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        preferences: {
                          ...prev.preferences,
                          crop_dpi: Number(e.target.value),
                        },
                      }))
                    }
                    className="accent-[var(--accent)]"
                  />
                </label>
                <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                  主机器翻译引擎限流 (429) 或不可达时，将自动按备用顺序在 Google / Bing / MyMemory 间切换；整页「文本提取」模式也可直接在顶部模型下拉框中选择「机器翻译（免费/文本）」。
                </p>
              </div>

              {/* Optional ONNX Layout Analysis (Text mode ONLY!) */}
              <div
                className="space-y-3 rounded-xl border p-4"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                    增强版面分析（PP-DocLayout-S，仅文本提取模式）
                  </div>
                  <span
                    className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: layoutStatus?.installed
                        ? "var(--success-soft)"
                        : "var(--bg-subtle)",
                      color: layoutStatus?.installed
                        ? "var(--success)"
                        : "var(--text-secondary)",
                    }}
                  >
                    {layoutStatus?.installed
                      ? `已安装 · ${formatBytes(layoutStatus.total_bytes)}`
                      : `未安装 · 可选 ${formatBytes(layoutStatus?.expected_bytes ?? 17_657_379)}`}
                  </span>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.preferences.layout_enabled !== false}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        preferences: {
                          ...prev.preferences,
                          layout_enabled: e.target.checked,
                        },
                      }))
                    }
                    className="accent-[var(--accent)]"
                  />
                  启用 ONNX 版面增强（仅作用于传统机翻与文本 LLM；视觉 LLM 模式绝不调用）
                </label>
                <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                  按需下载 Apache-2.0 的 PP-DocLayout-S 模型（4.69 MB）与 ONNX Runtime Web WASM 运行时（12.1 MB），在 Web Worker 中离线推理；自动过滤图表/页眉页脚噪声，传统机翻时保留独立公式高清原图。
                </p>
                {layoutDownloading && layoutProgress && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px]" style={{ color: "var(--text-secondary)" }}>
                      <span>正在下载 {layoutProgress.file}</span>
                      <span className="tabular-nums">
                        {formatBytes(layoutProgress.overall_received)} /{" "}
                        {formatBytes(layoutProgress.overall_total)}
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: "var(--bg-subtle)" }}
                    >
                      <div
                        className="h-full transition-all"
                        style={{
                          width: `${Math.min(100, Math.round((layoutProgress.overall_received / Math.max(1, layoutProgress.overall_total)) * 100))}%`,
                          backgroundColor: "var(--accent)",
                        }}
                      />
                    </div>
                  </div>
                )}
                {layoutError && (
                  <div className="text-[11px]" style={{ color: "var(--danger)" }}>
                    {layoutError}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  {!layoutStatus?.installed ? (
                    <button
                      disabled={layoutDownloading}
                      onClick={async () => {
                        setLayoutDownloading(true);
                        setLayoutError("");
                        try {
                          const st = await api.downloadLayoutComponents();
                          setLayoutStatus(st);
                        } catch (e) {
                          setLayoutError(String(e));
                        } finally {
                          setLayoutDownloading(false);
                        }
                      }}
                      className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
                      style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
                    >
                      {layoutDownloading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {layoutDownloading ? "下载中..." : "一键下载增强组件"}
                    </button>
                  ) : (
                    <button
                      onClick={async () => {
                        disposeLayoutWorker();
                        await api.removeLayoutComponents();
                        setLayoutStatus(await api.getLayoutComponentStatus());
                      }}
                      className="flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium"
                      style={inputStyle}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      删除已下载组件
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === "cache" && (
            <div className="space-y-5">
              <div className="grid grid-cols-4 gap-3">
                {[
                  { label: "整页缓存页数", value: String(cacheStats?.entries ?? 0) },
                  { label: "局部缓存条数", value: String(cacheStats?.snippet_entries ?? 0) },
                  {
                    label: "累计 Token",
                    value: formatTokens(
                      (cacheStats?.prompt_tokens ?? 0) +
                        (cacheStats?.completion_tokens ?? 0),
                    ),
                  },
                  {
                    label: "数据库体积",
                    value: formatBytes(cacheStats?.size_bytes ?? 0),
                  },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-xl border p-3.5"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border)",
                    }}
                  >
                    <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {stat.label}
                    </div>
                    <div
                      className="mt-1 text-lg font-semibold tabular-nums"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {stat.value}
                    </div>
                  </div>
                ))}
              </div>

              {pathsInfo && (
                <div
                  className="space-y-2 rounded-xl border p-4 text-xs"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border)",
                  }}
                >
                  <div className="font-medium" style={{ color: "var(--text-primary)" }}>
                    数据文件位置（与原 Qt 版本 100% 兼容）
                  </div>
                  <div className="space-y-1 font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    <div className="truncate">配置: {pathsInfo.config_path}</div>
                    <div className="truncate">缓存: {pathsInfo.cache_db_path}</div>
                    <div className="truncate">状态: {pathsInfo.state_path}</div>
                  </div>
                  <button
                    onClick={() => api.openPathInExplorer(pathsInfo.data_dir)}
                    className="mt-1 flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium"
                    style={inputStyle}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    打开数据目录
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  disabled={!currentDocHash}
                  onClick={handleClearDocCache}
                  className="flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium disabled:opacity-40"
                  style={inputStyle}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清除当前文献缓存
                </button>
                <button
                  onClick={async () => {
                    const removed = await api.clearSnippetsCache();
                    setCacheNotice(`已清空 ${removed} 条局部翻译缓存`);
                    setCacheStats(await api.getCacheStats());
                  }}
                  className="flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium"
                  style={inputStyle}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清空局部缓存
                </button>
                <button
                  onClick={async () => {
                    const removed = await api.clearLayoutCache();
                    setCacheNotice(`已清空 ${removed} 条版面分析缓存`);
                    setCacheStats(await api.getCacheStats());
                  }}
                  className="flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium"
                  style={inputStyle}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清空版面缓存 ({cacheStats?.layout_entries ?? 0})
                </button>
                <button
                  onClick={handleClearAllCache}
                  className="flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--danger-soft)",
                    borderColor: "color-mix(in srgb, var(--danger) 35%, transparent)",
                    color: "var(--danger)",
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清空全部缓存
                </button>
                {cacheNotice && (
                  <span className="text-xs" style={{ color: "var(--success)" }}>
                    {cacheNotice}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex h-14 shrink-0 items-center justify-end gap-2 border-t px-5"
          style={{ borderColor: "var(--border)" }}
        >
          <button
            onClick={onClose}
            className="flex h-8 items-center rounded-lg border px-4 text-xs font-medium"
            style={inputStyle}
          >
            取消
          </button>
          <button
            onClick={handleSaveClick}
            className="flex h-8 items-center rounded-lg px-4 text-xs font-semibold"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
}
