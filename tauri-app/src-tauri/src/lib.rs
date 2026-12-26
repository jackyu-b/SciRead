mod cache;
mod config;
mod layout;
mod paths;
mod prompts;
mod translator;

use cache::{CacheEntry, CacheStats, PageLayoutCacheEntry, SnippetCacheEntry, TranslationCache};
use config::{load_config, load_state, save_config, save_state, ApiProfile, AppConfig, ReaderState};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{ipc::Response, AppHandle, Emitter, State};

struct AppState {
    cache: TranslationCache,
    config: Mutex<AppConfig>,
    state: Mutex<ReaderState>,
    cancels: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    initial_pdf: Mutex<Option<String>>,
}

#[derive(Debug, Clone, Serialize)]
struct AppPathsInfo {
    config_path: String,
    data_dir: String,
    cache_db_path: String,
    state_path: String,
}

#[derive(Debug, Clone, Serialize)]
struct PdfMetaInfo {
    path: String,
    file_name: String,
    doc_hash: String,
    file_size: u64,
    cached_pages: Vec<usize>,
}

#[derive(Debug, Clone, Serialize)]
struct TranslateChunkEvent {
    request_id: u64,
    partial_markdown: String,
}

#[derive(Debug, Clone, Deserialize)]
struct TranslateRequest {
    request_id: u64,
    doc_hash: String,
    page_index: usize,
    mode: String,
    source_text: String,
    image_data_url: String,
    force_refresh: bool,
    profile_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct TranslateResponse {
    request_id: u64,
    markdown_text: String,
    model_name: String,
    mode: String,
    prompt_tokens: u64,
    completion_tokens: u64,
    elapsed_ms: u64,
    from_cache: bool,
    offline_fallback: bool,
}

#[derive(Debug, Clone, Serialize)]
struct TestConnectionResult {
    ok: bool,
    message: String,
}

/// Fast SHA-256 fingerprint matching Python baseline `compute_doc_fingerprint`.
fn compute_doc_fingerprint(path: &PathBuf) -> Result<(String, u64), String> {
    let meta = fs::metadata(path).map_err(|e| format!("无法读取文件信息: {e}"))?;
    let size = meta.len();
    let mut file = File::open(path).map_err(|e| format!("无法打开 PDF 文件: {e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(size.to_string().as_bytes());

    let chunk_size = 65536usize;
    let mut buf = vec![0u8; chunk_size];
    let n = file.read(&mut buf).map_err(|e| format!("读取文件失败: {e}"))?;
    hasher.update(&buf[..n]);

    if size as usize > chunk_size {
        let seek_pos = size.saturating_sub(chunk_size as u64);
        file.seek(SeekFrom::Start(seek_pos))
            .map_err(|e| format!("读取文件尾部失败: {e}"))?;
        let n2 = file.read(&mut buf).map_err(|e| format!("读取文件失败: {e}"))?;
        hasher.update(&buf[..n2]);
    }
    Ok((hex::encode(hasher.finalize())[..20].to_string(), size))
}

#[tauri::command]
fn get_initial_pdf(state: State<'_, AppState>) -> Option<String> {
    state.initial_pdf.lock().take()
}

#[tauri::command]
fn get_paths_info() -> AppPathsInfo {
    AppPathsInfo {
        config_path: paths::get_config_path().to_string_lossy().to_string(),
        data_dir: paths::get_user_data_dir().to_string_lossy().to_string(),
        cache_db_path: paths::get_cache_db_path().to_string_lossy().to_string(),
        state_path: paths::get_state_path().to_string_lossy().to_string(),
    }
}

#[tauri::command]
fn get_default_prompt() -> String {
    prompts::DEFAULT_SYSTEM_PROMPT.trim().to_string()
}

#[tauri::command]
fn load_app_config(state: State<'_, AppState>) -> AppConfig {
    let cfg = load_config();
    *state.config.lock() = cfg.clone();
    cfg
}

#[tauri::command]
fn save_app_config(cfg: AppConfig, state: State<'_, AppState>) -> Result<String, String> {
    let saved_path = save_config(&cfg)?;
    let mut normalized = cfg;
    normalized.normalize();
    *state.config.lock() = normalized;
    Ok(saved_path)
}

#[tauri::command]
fn load_reader_state(state: State<'_, AppState>) -> ReaderState {
    let st = load_state();
    *state.state.lock() = st.clone();
    st
}

#[tauri::command]
fn save_reader_state(reader_state: ReaderState, state: State<'_, AppState>) -> Result<(), String> {
    save_state(&reader_state)?;
    *state.state.lock() = reader_state;
    Ok(())
}

#[tauri::command]
fn open_pdf_meta(path: String, state: State<'_, AppState>) -> Result<PdfMetaInfo, String> {
    let pb = PathBuf::from(&path);
    if !pb.exists() {
        return Err(format!("PDF 文件不存在：{path}"));
    }
    let (doc_hash, file_size) = compute_doc_fingerprint(&pb)?;
    let file_name = pb
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document.pdf")
        .to_string();
    let cached_pages = state.cache.list_cached_pages(&doc_hash);
    Ok(PdfMetaInfo {
        path,
        file_name,
        doc_hash,
        file_size,
        cached_pages,
    })
}

#[tauri::command]
fn read_pdf_bytes(path: String) -> Result<Response, String> {
    let bytes = fs::read(&path).map_err(|e| format!("读取 PDF 字节失败: {e}"))?;
    Ok(Response::new(bytes))
}

fn parse_mt_profile_id<'a>(id: &'a str, default_provider: &'a str) -> Option<&'a str> {
    if let Some(rest) = id.strip_prefix("__mt__:") {
        return match rest {
            "google" | "bing" | "mymemory" => Some(rest),
            _ => Some(default_provider),
        };
    }
    if id == "__mt__" {
        return Some(default_provider);
    }
    None
}

#[tauri::command]
fn get_cached_translation(
    doc_hash: String,
    page_index: usize,
    mode: String,
    allow_fallback: bool,
    state: State<'_, AppState>,
) -> Option<TranslateResponse> {
    let cfg = state.config.lock().clone();
    let mt_opt = if mode == "text" {
        parse_mt_profile_id(&cfg.active_profile_id, &cfg.preferences.mt_provider)
    } else {
        None
    };
    let (model_key, prompt_hash) = if let Some(provider) = mt_opt {
        (format!("mt:{provider}"), "mt-text".to_string())
    } else {
        let prof = cfg.get_active_profile()?;
        (
            prof.model_cache_key(),
            prompts::build_prompt_hash(&mode, &cfg.preferences.custom_system_prompt),
        )
    };

    if let Some(entry) = state
        .cache
        .get(&doc_hash, page_index, &mode, &model_key, &prompt_hash)
    {
        return Some(TranslateResponse {
            request_id: 0,
            markdown_text: entry.markdown_text,
            model_name: entry.model_name,
            mode: entry.mode,
            prompt_tokens: entry.prompt_tokens,
            completion_tokens: entry.completion_tokens,
            elapsed_ms: entry.elapsed_ms,
            from_cache: true,
            offline_fallback: false,
        });
    }

    if allow_fallback {
        let entry = state
            .cache
            .get_any_for_page(&doc_hash, page_index, Some(&mode))
            .or_else(|| state.cache.get_any_for_page(&doc_hash, page_index, None))?;
        return Some(TranslateResponse {
            request_id: 0,
            markdown_text: entry.markdown_text,
            model_name: entry.model_name,
            mode: entry.mode,
            prompt_tokens: entry.prompt_tokens,
            completion_tokens: entry.completion_tokens,
            elapsed_ms: entry.elapsed_ms,
            from_cache: true,
            offline_fallback: true,
        });
    }

    None
}

#[tauri::command]
fn list_cached_pages(doc_hash: String, state: State<'_, AppState>) -> Vec<usize> {
    state.cache.list_cached_pages(&doc_hash)
}

#[tauri::command]
fn get_cache_stats(state: State<'_, AppState>) -> CacheStats {
    state.cache.stats()
}

#[tauri::command]
fn clear_document_cache(doc_hash: String, state: State<'_, AppState>) -> Result<usize, String> {
    state.cache.delete_document(&doc_hash)
}

#[derive(Debug, Clone, Deserialize)]
struct SnippetRequest {
    request_id: u64,
    kind: String, // "text" or "region"
    action: String, // "translate", "explain_term", "explain_formula", "extract_latex", "explain_figure", "custom"
    doc_hash: String,
    page_index: usize,
    source_text: String,
    image_data_url: String,
    custom_question: String,
    engine_override: Option<String>, // "mt" or "llm" (text translate only)
    mt_provider_override: Option<String>, // "google" | "bing" | "mymemory"
    force_refresh: bool,
}

#[derive(Debug, Clone, Serialize)]
struct SnippetResponse {
    request_id: u64,
    markdown_text: String,
    model_name: String,
    engine: String, // "mt" or "llm"
    prompt_tokens: u64,
    completion_tokens: u64,
    elapsed_ms: u64,
    from_cache: bool,
}

#[tauri::command]
fn clear_all_cache(state: State<'_, AppState>) -> Result<usize, String> {
    state.cache.clear_all()
}

#[tauri::command]
fn clear_snippets_cache(state: State<'_, AppState>) -> Result<usize, String> {
    state.cache.clear_snippets()
}

#[tauri::command]
fn clear_layout_cache(state: State<'_, AppState>) -> Result<usize, String> {
    state.cache.clear_layouts()
}

#[tauri::command]
fn get_page_layout(
    doc_hash: String,
    page_index: usize,
    detector_key: String,
    state: State<'_, AppState>,
) -> Option<PageLayoutCacheEntry> {
    state.cache.get_page_layout(&doc_hash, page_index, &detector_key)
}

#[tauri::command]
fn put_page_layout(entry: PageLayoutCacheEntry, state: State<'_, AppState>) -> Result<(), String> {
    state.cache.put_page_layout(&entry)
}

#[tauri::command]
fn get_layout_component_status() -> layout::LayoutComponentStatus {
    layout::get_status()
}

#[tauri::command]
async fn download_layout_components(app: AppHandle) -> Result<layout::LayoutComponentStatus, String> {
    layout::download_components(&app).await
}

#[tauri::command]
fn remove_layout_components() -> Result<(), String> {
    layout::remove_components()
}

#[tauri::command]
fn read_layout_asset(name: String) -> Result<Response, String> {
    let bytes = layout::read_asset(&name)?;
    Ok(Response::new(bytes))
}

#[tauri::command]
async fn translate_mt_texts_cmd(
    provider: String,
    texts: Vec<String>,
) -> Result<(Vec<String>, String, u64), translator::TranslationError> {
    let started = std::time::Instant::now();
    let mut out = Vec::with_capacity(texts.len());
    let mut used_model = String::new();
    for t in texts {
        if t.trim().is_empty() {
            out.push(String::new());
            continue;
        }
        let res = translator::translate_mt(&provider, &t).await?;
        if used_model.is_empty() {
            used_model = res.model_name;
        }
        out.push(res.markdown_text);
    }
    Ok((out, used_model, started.elapsed().as_millis() as u64))
}

#[tauri::command]
fn save_mt_page_cache(
    doc_hash: String,
    page_index: usize,
    provider: String,
    model_name: String,
    markdown_text: String,
    source_chars: usize,
    elapsed_ms: u64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let cfg = state.config.lock().clone();
    if !cfg.preferences.cache_enabled || doc_hash.is_empty() {
        return Ok(());
    }
    state.cache.put(&CacheEntry {
        doc_hash,
        page_index,
        mode: "text".to_string(),
        model_key: format!("mt:{provider}"),
        prompt_hash: "mt-text".to_string(),
        model_name,
        markdown_text,
        source_chars,
        prompt_tokens: 0,
        completion_tokens: 0,
        elapsed_ms,
        created_at: 0.0,
        updated_at: 0.0,
    })
}

fn pick_snippet_llm_profile<'a>(cfg: &'a AppConfig, is_region: bool) -> Option<&'a ApiProfile> {
    if is_region {
        let pref_id = cfg.preferences.vision_snippet_profile_id.trim();
        if !pref_id.is_empty() {
            if let Some(p) = cfg.get_profile(pref_id) {
                return Some(p);
            }
        }
        if let Some(active) = cfg.get_active_profile() {
            if active.supports_vision {
                return Some(active);
            }
        }
        return cfg
            .profiles
            .iter()
            .find(|p| p.supports_vision)
            .or_else(|| cfg.get_active_profile());
    }
    let pref_id = cfg.preferences.snippet_profile_id.trim();
    if !pref_id.is_empty() {
        if let Some(p) = cfg.get_profile(pref_id) {
            return Some(p);
        }
    }
    cfg.get_active_profile()
}

#[tauri::command]
async fn translate_snippet_cmd(
    req: SnippetRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SnippetResponse, translator::TranslationError> {
    let cfg = state.config.lock().clone();
    let is_region = req.kind == "region";

    // Decide engine: term explanation & region crop always use LLM; text translate honors setting/override
    let use_mt = !is_region
        && req.action == "translate"
        && req
            .engine_override
            .as_deref()
            .unwrap_or(&cfg.preferences.snippet_engine)
            == "mt";

    let content_for_hash = if is_region {
        req.image_data_url.as_str()
    } else {
        req.source_text.as_str()
    };

    let active_mt_provider = req
        .mt_provider_override
        .as_deref()
        .filter(|p| matches!(*p, "google" | "bing" | "mymemory"))
        .unwrap_or(&cfg.preferences.mt_provider);

    let (engine_tag, engine_key) = if use_mt {
        (
            "mt".to_string(),
            format!("mt:{active_mt_provider}"),
        )
    } else {
        let prof = pick_snippet_llm_profile(&cfg, is_region).ok_or_else(|| {
            translator::TranslationError {
                message: "尚未配置任何模型接口，请先前往「设置 → 模型与 API」添加。".to_string(),
                kind: "config".to_string(),
                retryable: false,
            }
        })?;
        ("llm".to_string(), format!("llm:{}", prof.model_cache_key()))
    };

    let cache_key = prompts::build_snippet_cache_key(
        &req.kind,
        &req.action,
        &engine_key,
        &req.custom_question,
        content_for_hash,
    );

    if cfg.preferences.cache_enabled && !req.force_refresh {
        if let Some(hit) = state.cache.get_snippet(&cache_key) {
            return Ok(SnippetResponse {
                request_id: req.request_id,
                markdown_text: hit.markdown_text,
                model_name: hit.model_name,
                engine: engine_tag,
                prompt_tokens: hit.prompt_tokens,
                completion_tokens: hit.completion_tokens,
                elapsed_ms: hit.elapsed_ms,
                from_cache: true,
            });
        }
    }

    let result = if use_mt {
        translator::translate_mt(active_mt_provider, &req.source_text).await?
    } else {
        let prof = pick_snippet_llm_profile(&cfg, is_region)
            .cloned()
            .ok_or_else(|| translator::TranslationError {
                message: "尚未配置任何模型接口。".to_string(),
                kind: "config".to_string(),
                retryable: false,
            })?;
        let cancel = Arc::new(AtomicBool::new(false));
        state.cancels.lock().insert(req.request_id, cancel.clone());
        let app_clone = app.clone();
        let req_id = req.request_id;
        let res = translator::translate_snippet_llm(
            &prof,
            &req.kind,
            &req.action,
            &req.source_text,
            &req.image_data_url,
            &req.custom_question,
            cfg.preferences.strip_thinking_tags,
            cancel,
            move |partial| {
                let _ = app_clone.emit(
                    "snippet-chunk",
                    TranslateChunkEvent {
                        request_id: req_id,
                        partial_markdown: partial,
                    },
                );
            },
        )
        .await;
        state.cancels.lock().remove(&req.request_id);
        res?
    };

    if cfg.preferences.cache_enabled {
        let _ = state.cache.put_snippet(&SnippetCacheEntry {
            cache_key,
            kind: req.kind,
            action: req.action,
            doc_hash: req.doc_hash,
            page_index: req.page_index,
            engine_key,
            model_name: result.model_name.clone(),
            markdown_text: result.markdown_text.clone(),
            prompt_tokens: result.prompt_tokens,
            completion_tokens: result.completion_tokens,
            elapsed_ms: result.elapsed_ms,
        });
    }

    Ok(SnippetResponse {
        request_id: req.request_id,
        markdown_text: result.markdown_text,
        model_name: result.model_name,
        engine: engine_tag,
        prompt_tokens: result.prompt_tokens,
        completion_tokens: result.completion_tokens,
        elapsed_ms: result.elapsed_ms,
        from_cache: false,
    })
}

#[tauri::command]
fn cancel_translation(request_id: u64, state: State<'_, AppState>) {
    if request_id == 0 {
        for flag in state.cancels.lock().values() {
            flag.store(true, Ordering::Relaxed);
        }
        return;
    }
    if let Some(flag) = state.cancels.lock().get(&request_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
async fn translate_page_cmd(
    req: TranslateRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TranslateResponse, translator::TranslationError> {
    let cfg = state.config.lock().clone();
    let selected_id = req.profile_id.as_deref().unwrap_or(&cfg.active_profile_id);
    if let Some(mt_provider) = parse_mt_profile_id(selected_id, &cfg.preferences.mt_provider) {
        if req.mode == "vision" {
            return Err(translator::TranslationError {
                message: "传统机器翻译仅支持「文本提取」模式，请切换回「文本」模式或改用支持视觉输入的 LLM 模型。".to_string(),
                kind: "vision_unsupported".to_string(),
                retryable: false,
            });
        }
        if req.source_text.trim().is_empty() {
            return Err(translator::TranslationError {
                message: "当前页面未提取到可用文本（可能是扫描版 PDF），请切换到「视觉识别」模式并选择视觉模型。".to_string(),
                kind: "config".to_string(),
                retryable: false,
            });
        }
        let model_key = format!("mt:{mt_provider}");
        let prompt_hash = "mt-text".to_string();
        if cfg.preferences.cache_enabled && !req.force_refresh && !req.doc_hash.is_empty() {
            if let Some(entry) =
                state
                    .cache
                    .get(&req.doc_hash, req.page_index, &req.mode, &model_key, &prompt_hash)
            {
                return Ok(TranslateResponse {
                    request_id: req.request_id,
                    markdown_text: entry.markdown_text,
                    model_name: entry.model_name,
                    mode: entry.mode,
                    prompt_tokens: 0,
                    completion_tokens: 0,
                    elapsed_ms: entry.elapsed_ms,
                    from_cache: true,
                    offline_fallback: false,
                });
            }
        }
        let mt_res = translator::translate_mt(mt_provider, &req.source_text).await?;
        if cfg.preferences.cache_enabled && !req.doc_hash.is_empty() {
            let _ = state.cache.put(&CacheEntry {
                doc_hash: req.doc_hash,
                page_index: req.page_index,
                mode: req.mode.clone(),
                model_key,
                prompt_hash,
                model_name: mt_res.model_name.clone(),
                markdown_text: mt_res.markdown_text.clone(),
                source_chars: req.source_text.chars().count(),
                prompt_tokens: 0,
                completion_tokens: 0,
                elapsed_ms: mt_res.elapsed_ms,
                created_at: 0.0,
                updated_at: 0.0,
            });
        }
        return Ok(TranslateResponse {
            request_id: req.request_id,
            markdown_text: mt_res.markdown_text,
            model_name: mt_res.model_name,
            mode: req.mode,
            prompt_tokens: 0,
            completion_tokens: 0,
            elapsed_ms: mt_res.elapsed_ms,
            from_cache: false,
            offline_fallback: false,
        });
    }

    let prof = req
        .profile_id
        .as_deref()
        .and_then(|id| cfg.get_profile(id))
        .or_else(|| cfg.get_active_profile())
        .cloned()
        .ok_or_else(|| translator::TranslationError {
            message: "尚未配置任何模型接口，请先前往「设置」添加。".to_string(),
            kind: "config".to_string(),
            retryable: false,
        })?;

    let prompt_hash = prompts::build_prompt_hash(&req.mode, &cfg.preferences.custom_system_prompt);
    let model_key = prof.model_cache_key();

    if cfg.preferences.cache_enabled && !req.force_refresh && !req.doc_hash.is_empty() {
        if let Some(entry) =
            state
                .cache
                .get(&req.doc_hash, req.page_index, &req.mode, &model_key, &prompt_hash)
        {
            return Ok(TranslateResponse {
                request_id: req.request_id,
                markdown_text: entry.markdown_text,
                model_name: entry.model_name,
                mode: entry.mode,
                prompt_tokens: entry.prompt_tokens,
                completion_tokens: entry.completion_tokens,
                elapsed_ms: entry.elapsed_ms,
                from_cache: true,
                offline_fallback: false,
            });
        }
    }

    let cancel = Arc::new(AtomicBool::new(false));
    state.cancels.lock().insert(req.request_id, cancel.clone());

    let app_clone = app.clone();
    let request_id = req.request_id;
    let res = translator::translate_page(
        &prof,
        &req.mode,
        &req.source_text,
        &req.image_data_url,
        &cfg.preferences.custom_system_prompt,
        cfg.preferences.strip_thinking_tags,
        cancel,
        move |partial| {
            let _ = app_clone.emit(
                "translate-chunk",
                TranslateChunkEvent {
                    request_id,
                    partial_markdown: partial,
                },
            );
        },
    )
    .await;

    state.cancels.lock().remove(&req.request_id);

    let result = res?;

    if cfg.preferences.cache_enabled && !req.doc_hash.is_empty() {
        let entry = CacheEntry {
            doc_hash: req.doc_hash,
            page_index: req.page_index,
            mode: req.mode.clone(),
            model_key,
            prompt_hash,
            model_name: result.model_name.clone(),
            markdown_text: result.markdown_text.clone(),
            source_chars: req.source_text.chars().count(),
            prompt_tokens: result.prompt_tokens,
            completion_tokens: result.completion_tokens,
            elapsed_ms: result.elapsed_ms,
            created_at: 0.0,
            updated_at: 0.0,
        };
        let _ = state.cache.put(&entry);
    }

    Ok(TranslateResponse {
        request_id: req.request_id,
        markdown_text: result.markdown_text,
        model_name: result.model_name,
        mode: result.mode,
        prompt_tokens: result.prompt_tokens,
        completion_tokens: result.completion_tokens,
        elapsed_ms: result.elapsed_ms,
        from_cache: false,
        offline_fallback: false,
    })
}

#[tauri::command]
async fn test_connection_cmd(profile: ApiProfile) -> TestConnectionResult {
    let mut normalized = profile;
    normalized.normalize();
    let (ok, message) = translator::test_profile_connection(&normalized).await;
    TestConnectionResult { ok, message }
}

#[tauri::command]
fn open_path_in_explorer(target: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
        Ok(())
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db_path = paths::get_cache_db_path();
    let cache = TranslationCache::open(db_path).expect("failed to initialize SQLite cache");
    let cfg = load_config();
    let st = load_state();
    let cli_pdf = std::env::args()
        .skip(1)
        .find(|a| a.to_lowercase().ends_with(".pdf") && PathBuf::from(a).exists());

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .manage(AppState {
            cache,
            config: Mutex::new(cfg),
            state: Mutex::new(st),
            cancels: Mutex::new(HashMap::new()),
            initial_pdf: Mutex::new(cli_pdf),
        })
        .invoke_handler(tauri::generate_handler![
            get_initial_pdf,
            get_paths_info,
            get_default_prompt,
            load_app_config,
            save_app_config,
            load_reader_state,
            save_reader_state,
            open_pdf_meta,
            read_pdf_bytes,
            get_cached_translation,
            list_cached_pages,
            get_cache_stats,
            clear_document_cache,
            clear_all_cache,
            clear_snippets_cache,
            clear_layout_cache,
            get_page_layout,
            put_page_layout,
            get_layout_component_status,
            download_layout_components,
            remove_layout_components,
            read_layout_asset,
            translate_mt_texts_cmd,
            save_mt_page_cache,
            cancel_translation,
            translate_page_cmd,
            translate_snippet_cmd,
            test_connection_cmd,
            open_path_in_explorer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SciRead");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_match_python_baseline() {
        let prof = ApiProfile {
            id: "deepseek-chat".to_string(),
            name: "DeepSeek V3".to_string(),
            base_url: "https://api.deepseek.com/v1".to_string(),
            api_key: String::new(),
            model: "deepseek-chat".to_string(),
            supports_vision: false,
            temperature: 0.1,
            max_tokens: 4096,
            timeout: 90,
            max_retries: 2,
            stream: true,
            image_dpi: 150,
            image_max_dim: 1600,
            image_format: "jpeg".to_string(),
            image_quality: 88,
            extra_body: serde_json::json!({}),
        };
        assert_eq!(prof.model_cache_key(), "ad0e6588424f");
        assert_eq!(prompts::build_prompt_hash("text", ""), "16ec6a725291");
        assert_eq!(prompts::build_prompt_hash("vision", ""), "3d5c171c1bfe");

        let sample = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("samples")
            .join("stem_sample.pdf");
        if sample.exists() {
            let (doc_hash, _) = compute_doc_fingerprint(&sample).expect("fingerprint sample");
            assert_eq!(doc_hash, "c8ecdae9931aa9848bff");
        }
    }

    #[test]
    fn strip_thinking_and_fence_works() {
        let raw = "<think>reasoning here</think>\n```markdown\n# 标题\n$$E=mc^2$$\n```";
        assert_eq!(
            translator::strip_thinking_and_wrapper(raw, true),
            "# 标题\n$$E=mc^2$$"
        );
        let partial = "译文开始<think>尚未闭合";
        assert_eq!(translator::strip_thinking_and_wrapper(partial, true), "译文开始");
    }

    #[test]
    fn sqlite_cache_roundtrip_and_stats() {
        let tmp = std::env::temp_dir().join(format!("sciread_test_{}.sqlite3", uuid::Uuid::new_v4()));
        let cache = TranslationCache::open(tmp.clone()).expect("open sqlite");
        let entry = CacheEntry {
            doc_hash: "doc1".to_string(),
            page_index: 0,
            mode: "text".to_string(),
            model_key: "ad0e6588424f".to_string(),
            prompt_hash: "16ec6a725291".to_string(),
            model_name: "deepseek-chat".to_string(),
            markdown_text: "# 测试\n$$\\sigma = E\\varepsilon$$".to_string(),
            source_chars: 120,
            prompt_tokens: 200,
            completion_tokens: 150,
            elapsed_ms: 850,
            created_at: 0.0,
            updated_at: 0.0,
        };
        cache.put(&entry).expect("put entry");
        let got = cache.get("doc1", 0, "text", "ad0e6588424f", "16ec6a725291").expect("get entry");
        assert!(got.markdown_text.contains("测试"));
        assert_eq!(cache.list_cached_pages("doc1"), vec![0]);
        let st = cache.stats();
        assert_eq!(st.entries, 1);
        assert_eq!(st.docs, 1);
        assert_eq!(st.prompt_tokens, 200);
        assert_eq!(st.completion_tokens, 150);
        drop(cache);
        let _ = fs::remove_file(tmp);
    }
}
