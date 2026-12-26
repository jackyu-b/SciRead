import { useState } from "react";
import { BookMarked, CheckCircle2, Grid3X3, Search, X } from "lucide-react";
import type { SearchHit, TocItem } from "../types";

interface SidebarProps {
  toc: TocItem[];
  pageCount: number;
  currentPage: number;
  cachedPages: Set<number>;
  searchQuery: string;
  searchHits: SearchHit[];
  isSearching: boolean;
  activeTab: "toc" | "search" | "pages";
  onTabChange: (tab: "toc" | "search" | "pages") => void;
  onSearchQueryChange: (q: string) => void;
  onRunSearch: (q: string) => void;
  onJumpToPage: (pageIndex: number, highlightQuery?: string) => void;
  onClose: () => void;
}

function TocNodeList({
  items,
  currentPage,
  onJump,
}: {
  items: TocItem[];
  currentPage: number;
  onJump: (pageIndex: number) => void;
}) {
  return (
    <ul className="space-y-0.5">
      {items.map((item, idx) => {
        const active = item.pageIndex === currentPage;
        return (
          <li key={`${item.title}-${item.pageIndex}-${idx}`}>
            <button
              onClick={() => onJump(item.pageIndex)}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors"
              style={{
                paddingLeft: `${8 + item.level * 12}px`,
                backgroundColor: active ? "var(--accent-soft)" : "transparent",
                color: active ? "var(--accent)" : "var(--text-primary)",
                fontWeight: active || item.level === 0 ? 500 : 400,
              }}
              onMouseEnter={(e) => {
                if (!active) e.currentTarget.style.backgroundColor = "var(--bg-hover)";
              }}
              onMouseLeave={(e) => {
                if (!active) e.currentTarget.style.backgroundColor = "transparent";
              }}
            >
              <span className="truncate" title={item.title}>
                {item.title}
              </span>
              <span
                className="shrink-0 text-[10px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                {item.pageIndex + 1}
              </span>
            </button>
            {item.children.length > 0 && (
              <TocNodeList
                items={item.children}
                currentPage={currentPage}
                onJump={onJump}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Sidebar({
  toc,
  pageCount,
  currentPage,
  cachedPages,
  searchQuery,
  searchHits,
  isSearching,
  activeTab,
  onTabChange,
  onSearchQueryChange,
  onRunSearch,
  onJumpToPage,
  onClose,
}: SidebarProps) {
  const [localInput, setLocalInput] = useState(searchQuery);

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchQueryChange(localInput);
    onRunSearch(localInput);
  };

  return (
    <aside
      className="flex h-full w-64 shrink-0 flex-col border-r"
      style={{
        backgroundColor: "var(--bg-header)",
        borderColor: "var(--border)",
      }}
    >
      {/* Tabs */}
      <div
        className="flex h-10 shrink-0 items-center justify-between border-b px-2"
        style={{ borderColor: "var(--border)" }}
      >
        <div className="flex items-center gap-0.5">
          {[
            { id: "toc" as const, icon: BookMarked, label: "目录" },
            { id: "search" as const, icon: Search, label: "搜索" },
            { id: "pages" as const, icon: Grid3X3, label: "页面" },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => onTabChange(tab.id)}
                className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: active ? "var(--accent-soft)" : "transparent",
                  color: active ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                <Icon className="h-3 w-3" />
                {tab.label}
              </button>
            );
          })}
        </div>
        <button
          onClick={onClose}
          title="收起侧栏"
          className="flex h-6 w-6 items-center justify-center rounded"
          style={{ color: "var(--text-muted)" }}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-2.5">
        {activeTab === "toc" && (
          <>
            {toc.length === 0 ? (
              <div
                className="px-2 py-8 text-center text-xs leading-relaxed"
                style={{ color: "var(--text-muted)" }}
              >
                该 PDF 未包含书签目录
              </div>
            ) : (
              <TocNodeList
                items={toc}
                currentPage={currentPage}
                onJump={(p) => onJumpToPage(p)}
              />
            )}
          </>
        )}

        {activeTab === "search" && (
          <div className="flex flex-col gap-2.5">
            <form onSubmit={submitSearch} className="flex items-center gap-1.5">
              <div
                className="flex flex-1 items-center gap-1.5 rounded-lg border px-2 py-1.5"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border)",
                }}
              >
                <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                <input
                  type="text"
                  value={localInput}
                  onChange={(e) => setLocalInput(e.target.value)}
                  placeholder="搜索文献全文..."
                  className="w-full bg-transparent text-xs outline-none"
                  style={{ color: "var(--text-primary)" }}
                />
                {localInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setLocalInput("");
                      onSearchQueryChange("");
                      onRunSearch("");
                    }}
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </form>

            {isSearching && (
              <div className="py-4 text-center text-xs" style={{ color: "var(--text-muted)" }}>
                正在检索...
              </div>
            )}

            {!isSearching && searchQuery && searchHits.length === 0 && (
              <div className="py-6 text-center text-xs" style={{ color: "var(--text-muted)" }}>
                未找到匹配项
              </div>
            )}

            {!isSearching && searchHits.length > 0 && (
              <div className="space-y-1.5">
                <div className="px-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                  共在 {searchHits.length} 页中找到匹配
                </div>
                {searchHits.map((hit) => (
                  <button
                    key={hit.pageIndex}
                    onClick={() => onJumpToPage(hit.pageIndex, searchQuery)}
                    className="flex w-full flex-col gap-1 rounded-lg border p-2 text-left transition-colors"
                    style={{
                      backgroundColor:
                        hit.pageIndex === currentPage
                          ? "var(--accent-soft)"
                          : "var(--bg-surface)",
                      borderColor:
                        hit.pageIndex === currentPage ? "var(--accent)" : "var(--border)",
                    }}
                  >
                    <div className="flex items-center justify-between text-[11px] font-medium">
                      <span style={{ color: "var(--accent)" }}>
                        第 {hit.pageIndex + 1} 页
                      </span>
                      <span style={{ color: "var(--text-muted)" }}>{hit.count} 处</span>
                    </div>
                    <p
                      className="line-clamp-2 text-[11px] leading-snug"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {hit.snippet}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === "pages" && (
          <div>
            <div
              className="mb-2 flex items-center justify-between px-1 text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              <span>共 {pageCount} 页</span>
              <span className="flex items-center gap-1" style={{ color: "var(--success)" }}>
                <CheckCircle2 className="h-3 w-3" />
                已缓存 {cachedPages.size} 页
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {Array.from({ length: pageCount }, (_, i) => {
                const active = i === currentPage;
                const cached = cachedPages.has(i);
                return (
                  <button
                    key={i}
                    onClick={() => onJumpToPage(i)}
                    className="relative flex h-9 items-center justify-center rounded-lg border text-xs font-medium tabular-nums transition-all"
                    style={{
                      backgroundColor: active
                        ? "var(--accent)"
                        : cached
                          ? "var(--success-soft)"
                          : "var(--bg-surface)",
                      borderColor: active
                        ? "var(--accent)"
                        : cached
                          ? "color-mix(in srgb, var(--success) 40%, transparent)"
                          : "var(--border)",
                      color: active
                        ? "var(--accent-fg)"
                        : cached
                          ? "var(--success)"
                          : "var(--text-secondary)",
                    }}
                    title={cached ? `第 ${i + 1} 页（已有缓存）` : `第 ${i + 1} 页`}
                  >
                    {i + 1}
                    {cached && !active && (
                      <span
                        className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: "var(--success)" }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
