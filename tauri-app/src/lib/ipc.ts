import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ApiProfile,
  AppConfig,
  AppPathsInfo,
  CacheStats,
  LayoutComponentStatus,
  LayoutDownloadProgress,
  PageLayoutCacheEntry,
  PdfMetaInfo,
  ReaderState,
  MtProvider,
  SnippetAction,
  SnippetEngine,
  SnippetKind,
  SnippetResponse,
  TestConnectionResult,
  TranslateResponse,
  TranslationMode,
} from "../types";

export const api = {
  getInitialPdf: () => invoke<string | null>("get_initial_pdf"),
  getPathsInfo: () => invoke<AppPathsInfo>("get_paths_info"),
  getDefaultPrompt: () => invoke<string>("get_default_prompt"),
  loadConfig: () => invoke<AppConfig>("load_app_config"),
  saveConfig: (cfg: AppConfig) => invoke<string>("save_app_config", { cfg }),
  loadState: () => invoke<ReaderState>("load_reader_state"),
  saveState: (readerState: ReaderState) =>
    invoke<void>("save_reader_state", { readerState }),
  openPdfMeta: (path: string) => invoke<PdfMetaInfo>("open_pdf_meta", { path }),
  readPdfBytes: (path: string) => invoke<ArrayBuffer>("read_pdf_bytes", { path }),
  getCachedTranslation: (
    docHash: string,
    pageIndex: number,
    mode: TranslationMode,
    allowFallback: boolean,
  ) =>
    invoke<TranslateResponse | null>("get_cached_translation", {
      docHash,
      pageIndex,
      mode,
      allowFallback,
    }),
  listCachedPages: (docHash: string) =>
    invoke<number[]>("list_cached_pages", { docHash }),
  getCacheStats: () => invoke<CacheStats>("get_cache_stats"),
  clearDocumentCache: (docHash: string) =>
    invoke<number>("clear_document_cache", { docHash }),
  clearAllCache: () => invoke<number>("clear_all_cache"),
  clearSnippetsCache: () => invoke<number>("clear_snippets_cache"),
  clearLayoutCache: () => invoke<number>("clear_layout_cache"),
  getPageLayout: (docHash: string, pageIndex: number, detectorKey: string) =>
    invoke<PageLayoutCacheEntry | null>("get_page_layout", {
      docHash,
      pageIndex,
      detectorKey,
    }),
  putPageLayout: (entry: PageLayoutCacheEntry) =>
    invoke<void>("put_page_layout", { entry }),
  getLayoutComponentStatus: () =>
    invoke<LayoutComponentStatus>("get_layout_component_status"),
  downloadLayoutComponents: () =>
    invoke<LayoutComponentStatus>("download_layout_components"),
  removeLayoutComponents: () => invoke<void>("remove_layout_components"),
  readLayoutAsset: (name: string) =>
    invoke<ArrayBuffer>("read_layout_asset", { name }),
  translateMtTexts: (provider: MtProvider, texts: string[]) =>
    invoke<[string[], string, number]>("translate_mt_texts_cmd", {
      provider,
      texts,
    }),
  saveMtPageCache: (params: {
    docHash: string;
    pageIndex: number;
    provider: MtProvider;
    modelName: string;
    markdownText: string;
    sourceChars: number;
    elapsedMs: number;
  }) => invoke<void>("save_mt_page_cache", params),
  onLayoutDownloadProgress: (
    cb: (payload: LayoutDownloadProgress) => void,
  ): Promise<UnlistenFn> =>
    listen<LayoutDownloadProgress>("layout-download-progress", (ev) =>
      cb(ev.payload),
    ),
  cancelTranslation: (requestId: number) =>
    invoke<void>("cancel_translation", { requestId }),
  translateSnippet: (req: {
    request_id: number;
    kind: SnippetKind;
    action: SnippetAction;
    doc_hash: string;
    page_index: number;
    source_text: string;
    image_data_url: string;
    custom_question: string;
    engine_override?: SnippetEngine | null;
    mt_provider_override?: MtProvider | null;
    force_refresh: boolean;
  }) => invoke<SnippetResponse>("translate_snippet_cmd", { req }),
  onSnippetChunk: (
    cb: (payload: { request_id: number; partial_markdown: string }) => void,
  ): Promise<UnlistenFn> =>
    listen<{ request_id: number; partial_markdown: string }>(
      "snippet-chunk",
      (ev) => cb(ev.payload),
    ),
  translatePage: (req: {
    request_id: number;
    doc_hash: string;
    page_index: number;
    mode: TranslationMode;
    source_text: string;
    image_data_url: string;
    force_refresh: boolean;
    profile_id?: string | null;
  }) => invoke<TranslateResponse>("translate_page_cmd", { req }),
  testConnection: (profile: ApiProfile) =>
    invoke<TestConnectionResult>("test_connection_cmd", { profile }),
  openPathInExplorer: (target: string) =>
    invoke<void>("open_path_in_explorer", { target }),
  onTranslateChunk: (
    cb: (payload: { request_id: number; partial_markdown: string }) => void,
  ): Promise<UnlistenFn> =>
    listen<{ request_id: number; partial_markdown: string }>(
      "translate-chunk",
      (ev) => cb(ev.payload),
    ),
};
