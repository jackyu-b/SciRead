use futures_util::StreamExt;
use serde::Serialize;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::paths::get_user_data_dir;

pub const LAYOUT_DETECTOR_KEY: &str = "pp-doclayout-s@v1";

pub struct LayoutAssetSpec {
    pub name: &'static str,
    pub url: &'static str,
    pub expected_bytes: u64,
}

pub const LAYOUT_ASSETS: &[LayoutAssetSpec] = &[
    LayoutAssetSpec {
        name: "pp-doclayout-s.onnx",
        url: "https://huggingface.co/m92/pp-doclayout-s-onnx/resolve/main/inference.onnx",
        expected_bytes: 4_917_852,
    },
    LayoutAssetSpec {
        name: "ort.wasm.min.mjs",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort.wasm.min.mjs",
        expected_bytes: 46_517,
    },
    LayoutAssetSpec {
        name: "ort-wasm-simd-threaded.mjs",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort-wasm-simd-threaded.mjs",
        expected_bytes: 26_583,
    },
    LayoutAssetSpec {
        name: "ort-wasm-simd-threaded.wasm",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort-wasm-simd-threaded.wasm",
        expected_bytes: 12_666_427,
    },
];

#[derive(Debug, Clone, Serialize)]
pub struct LayoutComponentStatus {
    pub installed: bool,
    pub detector_key: String,
    pub total_bytes: u64,
    pub expected_bytes: u64,
    pub dir: String,
    pub missing_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LayoutDownloadProgress {
    pub file: String,
    pub file_received: u64,
    pub file_total: u64,
    pub overall_received: u64,
    pub overall_total: u64,
}

pub fn get_layout_dir() -> PathBuf {
    get_user_data_dir().join("layout-runtime")
}

pub fn get_status() -> LayoutComponentStatus {
    let dir = get_layout_dir();
    let mut total_bytes = 0u64;
    let mut expected_bytes = 0u64;
    let mut missing_files = Vec::new();
    for spec in LAYOUT_ASSETS {
        expected_bytes += spec.expected_bytes;
        let path = dir.join(spec.name);
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > 1024 {
                total_bytes += meta.len();
                continue;
            }
        }
        missing_files.push(spec.name.to_string());
    }
    LayoutComponentStatus {
        installed: missing_files.is_empty(),
        detector_key: LAYOUT_DETECTOR_KEY.to_string(),
        total_bytes,
        expected_bytes,
        dir: dir.to_string_lossy().to_string(),
        missing_files,
    }
}

pub fn read_asset(name: &str) -> Result<Vec<u8>, String> {
    if !LAYOUT_ASSETS.iter().any(|s| s.name == name) {
        return Err(format!("不允许访问的组件文件: {name}"));
    }
    let path = get_layout_dir().join(name);
    fs::read(&path).map_err(|e| format!("读取版面分析组件失败 ({name}): {e}"))
}

pub fn remove_components() -> Result<(), String> {
    let dir = get_layout_dir();
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("删除版面分析组件失败: {e}"))?;
    }
    Ok(())
}

pub async fn download_components(app: &AppHandle) -> Result<LayoutComponentStatus, String> {
    let dir = get_layout_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建组件目录失败: {e}"))?;

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(180))
        .user_agent("SciRead-Tauri/2.0")
        .build()
        .map_err(|e| format!("创建下载客户端失败: {e}"))?;

    let overall_total: u64 = LAYOUT_ASSETS.iter().map(|s| s.expected_bytes).sum();
    let mut completed_bytes = 0u64;

    for spec in LAYOUT_ASSETS {
        let dest = dir.join(spec.name);
        if let Ok(meta) = fs::metadata(&dest) {
            if meta.len() >= (spec.expected_bytes * 9 / 10) {
                completed_bytes += meta.len();
                let _ = app.emit(
                    "layout-download-progress",
                    LayoutDownloadProgress {
                        file: spec.name.to_string(),
                        file_received: meta.len(),
                        file_total: meta.len(),
                        overall_received: completed_bytes,
                        overall_total,
                    },
                );
                continue;
            }
        }

        let tmp = dir.join(format!("{}.tmp", spec.name));
        let resp = client
            .get(spec.url)
            .send()
            .await
            .map_err(|e| format!("下载 {} 失败: {e}", spec.name))?;
        if !resp.status().is_success() {
            return Err(format!(
                "下载 {} 失败，HTTP 状态 {}",
                spec.name,
                resp.status().as_u16()
            ));
        }

        let file_total = resp.content_length().unwrap_or(spec.expected_bytes);
        let mut out = File::create(&tmp).map_err(|e| format!("创建临时文件失败: {e}"))?;
        let mut stream = resp.bytes_stream();
        let mut received = 0u64;
        let mut last_emit = std::time::Instant::now();

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("下载中断 ({}): {e}", spec.name))?;
            out.write_all(&chunk)
                .map_err(|e| format!("写入 {} 失败: {e}", spec.name))?;
            received += chunk.len() as u64;
            if last_emit.elapsed() >= Duration::from_millis(120) {
                let _ = app.emit(
                    "layout-download-progress",
                    LayoutDownloadProgress {
                        file: spec.name.to_string(),
                        file_received: received,
                        file_total,
                        overall_received: completed_bytes + received,
                        overall_total,
                    },
                );
                last_emit = std::time::Instant::now();
            }
        }
        out.flush()
            .map_err(|e| format!("刷新 {} 失败: {e}", spec.name))?;
        drop(out);
        fs::rename(&tmp, &dest).map_err(|e| format!("保存 {} 失败: {e}", spec.name))?;
        completed_bytes += received;

        let _ = app.emit(
            "layout-download-progress",
            LayoutDownloadProgress {
                file: spec.name.to_string(),
                file_received: received,
                file_total: received,
                overall_received: completed_bytes,
                overall_total: overall_total.max(completed_bytes),
            },
        );
    }

    Ok(get_status())
}
