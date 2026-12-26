export type TranslationMode = "text" | "vision";
export type ThemeMode = "light" | "sepia" | "dark";
export type FitMode = "fit_width" | "fit_page" | "custom";

export interface ApiProfile {
  id: string;
  name: string;
  base_url: string;
  api_key: string;
  model: string;
  supports_vision: boolean;
  temperature: number;
  max_tokens: number;
  timeout: number;
  max_retries: number;
  stream: boolean;
  image_dpi: number;
  image_max_dim: number;
  image_format: "jpeg" | "png";
  image_quality: number;
  extra_body: Record<string, unknown>;
}

export interface Preferences {
  auto_translate: boolean;
  auto_translate_delay_ms: number;
  default_mode: TranslationMode;
  theme: ThemeMode;
  translation_font_size: number;
  zoom_factor: number;
  fit_mode: FitMode;
  strip_thinking_tags: boolean;
  custom_system_prompt: string;
  cache_enabled: boolean;
}

export interface AppConfig {
  active_profile_id: string;
  profiles: ApiProfile[];
  preferences: Preferences;
}

export interface DocProgress {
  page: number;
  mode: TranslationMode;
  path: string;
}

export interface ReaderState {
  window_geometry_b64: string;
  splitter_sizes: [number, number];
  last_open_file: string;
  recent_files: string[];
  doc_progress: Record<string, DocProgress>;
  toc_visible: boolean;
}

export interface AppPathsInfo {
  config_path: string;
  data_dir: string;
  cache_db_path: string;
  state_path: string;
}

export interface PdfMetaInfo {
  path: string;
  file_name: string;
  doc_hash: string;
  file_size: number;
  cached_pages: number[];
}

export interface CacheStats {
  entries: number;
  docs: number;
  prompt_tokens: number;
  completion_tokens: number;
  size_bytes: number;
}

export interface TranslateResponse {
  request_id: number;
  markdown_text: string;
  model_name: string;
  mode: TranslationMode;
  prompt_tokens: number;
  completion_tokens: number;
  elapsed_ms: number;
  from_cache: boolean;
  offline_fallback: boolean;
}

export interface TranslationError {
  message: string;
  kind: string;
  retryable: boolean;
}

export interface TocItem {
  title: string;
  pageIndex: number;
  level: number;
  children: TocItem[];
}

export interface SearchHit {
  pageIndex: number;
  snippet: string;
  count: number;
}

export interface TestConnectionResult {
  ok: boolean;
  message: string;
}
