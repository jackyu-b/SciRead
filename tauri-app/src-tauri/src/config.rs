use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use uuid::Uuid;

use crate::paths::{get_config_path, get_state_path};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiProfile {
    #[serde(default = "default_id")]
    pub id: String,
    #[serde(default = "default_name")]
    pub name: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub supports_vision: bool,
    #[serde(default = "default_temp")]
    pub temperature: f64,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
    #[serde(default = "default_timeout")]
    pub timeout: u64,
    #[serde(default = "default_retries")]
    pub max_retries: u32,
    #[serde(default = "default_true")]
    pub stream: bool,
    #[serde(default = "default_dpi")]
    pub image_dpi: u32,
    #[serde(default = "default_max_dim")]
    pub image_max_dim: u32,
    #[serde(default = "default_img_fmt")]
    pub image_format: String,
    #[serde(default = "default_img_quality")]
    pub image_quality: u8,
    #[serde(default)]
    pub extra_body: serde_json::Value,
}

fn default_id() -> String {
    Uuid::new_v4().simple().to_string()[..8].to_string()
}
fn default_name() -> String { "未命名模型".to_string() }
fn default_temp() -> f64 { 0.1 }
fn default_max_tokens() -> u32 { 4096 }
fn default_timeout() -> u64 { 90 }
fn default_retries() -> u32 { 2 }
fn default_true() -> bool { true }
fn default_dpi() -> u32 { 150 }
fn default_max_dim() -> u32 { 1600 }
fn default_img_fmt() -> String { "jpeg".to_string() }
fn default_img_quality() -> u8 { 88 }
fn default_mode() -> String { "text".to_string() }
fn default_theme() -> String { "light".to_string() }
fn default_delay() -> u32 { 350 }
fn default_font_size() -> u32 { 15 }
fn default_zoom() -> f64 { 1.25 }
fn default_fit() -> String { "fit_width".to_string() }
fn default_reading_mode() -> String { "continuous".to_string() }
fn default_snippet_engine() -> String { "mt".to_string() }
fn default_mt_provider() -> String { "google".to_string() }
fn default_crop_dpi() -> u32 { 280 }
fn default_layout_enabled() -> bool { true }
fn default_splitter() -> Vec<i32> { vec![640, 640] }

impl ApiProfile {
    /// Exact same cache key formula as Python baseline `ApiProfile.model_cache_key`.
    pub fn model_cache_key(&self) -> String {
        let endpoint = self.base_url.trim().trim_end_matches('/').to_lowercase();
        let model = self.model.trim().to_lowercase();
        let raw = format!("{}@{}", model, endpoint);
        let mut hasher = Sha1::new();
        hasher.update(raw.as_bytes());
        hex::encode(hasher.finalize())[..12].to_string()
    }

    pub fn normalize(&mut self) {
        if self.id.trim().is_empty() {
            self.id = default_id();
        }
        self.base_url = self.base_url.trim().to_string();
        self.model = self.model.trim().to_string();
        self.max_tokens = self.max_tokens.max(256);
        self.timeout = self.timeout.max(10);
        self.max_retries = self.max_retries.min(5);
        self.image_dpi = self.image_dpi.clamp(72, 300);
        self.image_max_dim = self.image_max_dim.clamp(800, 3200);
        self.image_quality = self.image_quality.clamp(50, 100);
        if self.image_format != "png" {
            self.image_format = "jpeg".to_string();
        }
        if !self.extra_body.is_object() {
            self.extra_body = serde_json::json!({});
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Preferences {
    #[serde(default)]
    pub auto_translate: bool,
    #[serde(default = "default_delay")]
    pub auto_translate_delay_ms: u32,
    #[serde(default = "default_mode")]
    pub default_mode: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_font_size")]
    pub translation_font_size: u32,
    #[serde(default = "default_zoom")]
    pub zoom_factor: f64,
    #[serde(default = "default_fit")]
    pub fit_mode: String,
    #[serde(default = "default_reading_mode")]
    pub reading_mode: String,
    #[serde(default = "default_true")]
    pub strip_thinking_tags: bool,
    #[serde(default)]
    pub custom_system_prompt: String,
    #[serde(default = "default_true")]
    pub cache_enabled: bool,
    #[serde(default = "default_snippet_engine")]
    pub snippet_engine: String,
    #[serde(default = "default_mt_provider")]
    pub mt_provider: String,
    #[serde(default)]
    pub snippet_profile_id: String,
    #[serde(default)]
    pub vision_snippet_profile_id: String,
    #[serde(default = "default_crop_dpi")]
    pub crop_dpi: u32,
    #[serde(default = "default_layout_enabled")]
    pub layout_enabled: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            auto_translate: false,
            auto_translate_delay_ms: 350,
            default_mode: "text".to_string(),
            theme: "light".to_string(),
            translation_font_size: 15,
            zoom_factor: 1.25,
            fit_mode: "fit_width".to_string(),
            reading_mode: "continuous".to_string(),
            strip_thinking_tags: true,
            custom_system_prompt: String::new(),
            cache_enabled: true,
            snippet_engine: "mt".to_string(),
            mt_provider: "google".to_string(),
            snippet_profile_id: String::new(),
            vision_snippet_profile_id: String::new(),
            crop_dpi: 280,
            layout_enabled: true,
        }
    }
}

impl Preferences {
    pub fn normalize(&mut self) {
        self.auto_translate_delay_ms = self.auto_translate_delay_ms.clamp(100, 3000);
        if self.default_mode != "vision" {
            self.default_mode = "text".to_string();
        }
        if self.theme != "dark" && self.theme != "sepia" {
            self.theme = "light".to_string();
        }
        self.translation_font_size = self.translation_font_size.clamp(11, 30);
        self.zoom_factor = self.zoom_factor.clamp(0.25, 5.0);
        if !matches!(self.fit_mode.as_str(), "custom" | "fit_width" | "fit_page") {
            self.fit_mode = "fit_width".to_string();
        }
        if self.reading_mode != "single" {
            self.reading_mode = "continuous".to_string();
        }
        if self.snippet_engine != "llm" {
            self.snippet_engine = "mt".to_string();
        }
        if !matches!(self.mt_provider.as_str(), "google" | "bing" | "mymemory") {
            self.mt_provider = "google".to_string();
        }
        self.crop_dpi = self.crop_dpi.clamp(150, 400);
    }
}

pub fn default_profiles() -> Vec<ApiProfile> {
    vec![
        ApiProfile {
            id: "deepseek-chat".to_string(),
            name: "DeepSeek V3 (文本)".to_string(),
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
        },
        ApiProfile {
            id: "openai-gpt4o-mini".to_string(),
            name: "GPT-4o mini (文本/视觉)".to_string(),
            base_url: "https://api.openai.com/v1".to_string(),
            api_key: String::new(),
            model: "gpt-4o-mini".to_string(),
            supports_vision: true,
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
        },
        ApiProfile {
            id: "qwen-vl-plus".to_string(),
            name: "Qwen-VL (视觉/公式)".to_string(),
            base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1".to_string(),
            api_key: String::new(),
            model: "qwen-vl-plus".to_string(),
            supports_vision: true,
            temperature: 0.1,
            max_tokens: 4096,
            timeout: 120,
            max_retries: 2,
            stream: true,
            image_dpi: 160,
            image_max_dim: 1800,
            image_format: "jpeg".to_string(),
            image_quality: 90,
            extra_body: serde_json::json!({ "enable_thinking": false }),
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub active_profile_id: String,
    #[serde(default = "default_profiles")]
    pub profiles: Vec<ApiProfile>,
    #[serde(default)]
    pub preferences: Preferences,
}

impl Default for AppConfig {
    fn default() -> Self {
        let profiles = default_profiles();
        Self {
            active_profile_id: profiles[0].id.clone(),
            profiles,
            preferences: Preferences::default(),
        }
    }
}

impl AppConfig {
    pub fn normalize(&mut self) {
        if self.profiles.is_empty() {
            self.profiles = default_profiles();
        }
        for p in &mut self.profiles {
            p.normalize();
        }
        if !self.active_profile_id.starts_with("__mt__")
            && !self.profiles.iter().any(|p| p.id == self.active_profile_id)
        {
            self.active_profile_id = self.profiles[0].id.clone();
        }
        self.preferences.normalize();
    }

    pub fn get_profile(&self, id: &str) -> Option<&ApiProfile> {
        self.profiles.iter().find(|p| p.id == id)
    }

    pub fn get_active_profile(&self) -> Option<&ApiProfile> {
        self.get_profile(&self.active_profile_id).or_else(|| self.profiles.first())
    }
}

pub fn load_config_from(path: &Path) -> AppConfig {
    if !path.exists() {
        let cfg = AppConfig::default();
        let _ = save_config_to(&cfg, path);
        return cfg;
    }
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return AppConfig::default(),
    };
    let mut cfg: AppConfig = if path.extension().and_then(|e| e.to_str()).unwrap_or("").eq_ignore_ascii_case("json") {
        serde_json::from_str(&text).unwrap_or_default()
    } else {
        serde_yaml::from_str(&text).unwrap_or_default()
    };
    cfg.normalize();
    cfg
}

pub fn load_config() -> AppConfig {
    load_config_from(&get_config_path())
}

pub fn save_config_to(cfg: &AppConfig, path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let mut normalized = cfg.clone();
    normalized.normalize();
    let content = if path.extension().and_then(|e| e.to_str()).unwrap_or("").eq_ignore_ascii_case("json") {
        serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?
    } else {
        serde_yaml::to_string(&normalized).map_err(|e| e.to_string())?
    };
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, content).map_err(|e| format!("写入配置失败: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("保存配置失败: {e}"))?;
    Ok(())
}

pub fn save_config(cfg: &AppConfig) -> Result<String, String> {
    let path = get_config_path();
    save_config_to(cfg, &path)?;
    Ok(path.to_string_lossy().to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DocProgress {
    #[serde(default)]
    pub page: usize,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReaderState {
    #[serde(default)]
    pub window_geometry_b64: String,
    #[serde(default = "default_splitter")]
    pub splitter_sizes: Vec<i32>,
    #[serde(default)]
    pub last_open_file: String,
    #[serde(default)]
    pub recent_files: Vec<String>,
    #[serde(default)]
    pub doc_progress: HashMap<String, DocProgress>,
    #[serde(default)]
    pub toc_visible: bool,
}

impl Default for ReaderState {
    fn default() -> Self {
        Self {
            window_geometry_b64: String::new(),
            splitter_sizes: vec![640, 640],
            last_open_file: String::new(),
            recent_files: Vec::new(),
            doc_progress: HashMap::new(),
            toc_visible: false,
        }
    }
}

pub fn load_state() -> ReaderState {
    let path = get_state_path();
    if !path.exists() {
        return ReaderState::default();
    }
    fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str::<ReaderState>(&t).ok())
        .unwrap_or_default()
}

pub fn save_state(state: &ReaderState) -> Result<(), String> {
    let path = get_state_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建状态目录失败: {e}"))?;
    }
    let content = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, content).map_err(|e| format!("写入状态失败: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("保存状态失败: {e}"))?;
    Ok(())
}
