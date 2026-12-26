use futures_util::StreamExt;
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::config::ApiProfile;
use crate::prompts::{get_mode_instruction, get_system_prompt};

static THINK_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)<think>.*?</think>\s*").expect("valid think regex"));
static CODE_FENCE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?is)^\s*```(?:markdown|md)?\s*\r?\n([\s\S]*?)\r?\n```\s*$")
        .expect("valid fence regex")
});

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranslationResult {
    pub markdown_text: String,
    pub model_name: String,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub elapsed_ms: u64,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TranslationError {
    pub message: String,
    pub kind: String,
    pub retryable: bool,
}

impl TranslationError {
    fn new(message: impl Into<String>, kind: &str, retryable: bool) -> Self {
        Self {
            message: message.into(),
            kind: kind.to_string(),
            retryable,
        }
    }
}

pub fn strip_thinking_and_wrapper(text: &str, strip_thinking: bool) -> String {
    let mut out = text.to_string();
    if strip_thinking {
        out = THINK_RE.replace_all(&out, "").to_string();
        let lower = out.to_lowercase();
        if let Some(open_idx) = lower.find("<think>") {
            if lower[open_idx..].find("</think>").is_none() {
                out.truncate(open_idx);
            }
        }
    }
    if let Some(caps) = CODE_FENCE_RE.captures(&out) {
        if let Some(inner) = caps.get(1) {
            return inner.as_str().trim().to_string();
        }
    }
    out.trim().to_string()
}

fn is_vision_mismatch(err: &str) -> bool {
    let low = err.to_lowercase();
    [
        "image_url",
        "does not support image",
        "vision",
        "multimodal",
        "not support media",
        "invalid content type",
        "unknown variant `image_url`",
        "images are not supported",
        "only text",
    ]
    .iter()
    .any(|k| low.contains(k))
}

fn classify_status(status: u16, body: &str, mode: &str) -> TranslationError {
    let snippet: String = body.chars().take(240).collect();
    match status {
        401 => TranslationError::new(
            "API Key 无效或未授权，请检查模型配置中的 API Key。",
            "auth",
            false,
        ),
        403 => TranslationError::new(format!("接口拒绝访问 (403)：{snippet}"), "auth", false),
        404 => TranslationError::new(
            format!("接口地址或模型 ID 不存在 (404)，请检查 Base URL 与 Model ID：{snippet}"),
            "config",
            false,
        ),
        429 => TranslationError::new(
            "触发接口限流 (429)，已自动重试或请稍后再试。",
            "rate_limit",
            true,
        ),
        400 => {
            if (mode == "vision" || is_vision_mismatch(body)) && is_vision_mismatch(body) {
                TranslationError::new(
                    "当前模型不支持视觉/图像输入，请切换支持视觉输入的模型或改用“文本提取”模式。",
                    "vision_unsupported",
                    false,
                )
            } else {
                TranslationError::new(format!("请求参数错误 (400)：{snippet}"), "api", false)
            }
        }
        s => {
            let retryable = matches!(s, 408 | 429 | 500 | 502 | 503 | 504);
            TranslationError::new(format!("API 返回异常状态 ({s})：{snippet}"), "api", retryable)
        }
    }
}

fn endpoint_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/chat/completions")
    }
}

fn build_messages(
    mode: &str,
    source_text: &str,
    image_data_url: &str,
    custom_system_prompt: &str,
) -> Value {
    let sys = format!(
        "{}\n\n{}",
        get_system_prompt(custom_system_prompt),
        get_mode_instruction(mode)
    );
    if mode == "vision" {
        json!([
            { "role": "system", "content": sys },
            {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": "请完整识别并翻译这一页科研文献，保留所有章节结构、图表编号和 LaTeX 数学公式："
                    },
                    {
                        "type": "image_url",
                        "image_url": { "url": image_data_url }
                    }
                ]
            }
        ])
    } else {
        json!([
            { "role": "system", "content": sys },
            {
                "role": "user",
                "content": format!("请忠实完整地将以下科研文献单页内容翻译为中文（保留并规范化 LaTeX 公式）：\n\n{source_text}")
            }
        ])
    }
}

fn merge_extra_body(payload: &mut Value, extra: &Value) {
    if let (Some(dst), Some(src)) = (payload.as_object_mut(), extra.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
}

fn build_client(timeout_secs: u64) -> Result<Client, TranslationError> {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs.max(10)))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| TranslationError::new(format!("创建 HTTP 客户端失败: {e}"), "network", false))
}

async fn sleep_cancelable(dur: Duration, cancel: &Arc<AtomicBool>) -> bool {
    let step = Duration::from_millis(80);
    let mut elapsed = Duration::ZERO;
    while elapsed < dur {
        if cancel.load(Ordering::Relaxed) {
            return true;
        }
        let next = (dur - elapsed).min(step);
        tokio::time::sleep(next).await;
        elapsed += next;
    }
    cancel.load(Ordering::Relaxed)
}

pub async fn translate_page<F>(
    profile: &ApiProfile,
    mode: &str,
    source_text: &str,
    image_data_url: &str,
    custom_system_prompt: &str,
    strip_thinking_tags: bool,
    cancel: Arc<AtomicBool>,
    mut on_chunk: F,
) -> Result<TranslationResult, TranslationError>
where
    F: FnMut(String),
{
    if profile.base_url.trim().is_empty() || profile.model.trim().is_empty() {
        return Err(TranslationError::new(
            "模型配置不完整，请先在设置中填写 Base URL 与 Model ID。",
            "config",
            false,
        ));
    }
    if profile.api_key.trim().is_empty() {
        return Err(TranslationError::new(
            "尚未填写 API Key，请点击右上角「设置」配置接口密钥。",
            "config",
            false,
        ));
    }
    if mode == "vision" && !profile.supports_vision {
        return Err(TranslationError::new(
            format!(
                "当前模型「{}」未启用视觉输入支持。请切换支持视觉的模型，或在设置中勾选「支持视觉输入」。",
                profile.name
            ),
            "vision_unsupported",
            false,
        ));
    }
    if mode == "text" && source_text.trim().is_empty() {
        return Err(TranslationError::new(
            "当前页面未提取到可用文本（可能是扫描版 PDF），请尝试切换到「视觉识别」模式。",
            "config",
            false,
        ));
    }
    if mode == "vision" && image_data_url.trim().is_empty() {
        return Err(TranslationError::new(
            "未能生成页面图像，无法发起视觉翻译。",
            "unknown",
            false,
        ));
    }

    let client = build_client(profile.timeout)?;
    let url = endpoint_url(&profile.base_url);
    let messages = build_messages(mode, source_text, image_data_url, custom_system_prompt);
    let started = Instant::now();
    let attempts = profile.max_retries + 1;
    let mut last_err: Option<TranslationError> = None;

    for attempt in 0..attempts {
        if cancel.load(Ordering::Relaxed) {
            return Err(TranslationError::new("翻译已取消。", "cancelled", false));
        }

        let res = if profile.stream {
            do_stream_request(
                &client,
                &url,
                profile,
                mode,
                &messages,
                strip_thinking_tags,
                &cancel,
                &mut on_chunk,
            )
            .await
        } else {
            do_non_stream_request(&client, &url, profile, mode, &messages, strip_thinking_tags, &cancel)
                .await
        };

        match res {
            Ok((final_text, prompt_tokens, completion_tokens)) => {
                if final_text.is_empty() {
                    return Err(TranslationError::new(
                        "模型返回了空译文，请重试或检查模型参数。",
                        "api",
                        false,
                    ));
                }
                return Ok(TranslationResult {
                    markdown_text: final_text,
                    model_name: profile.model.clone(),
                    prompt_tokens,
                    completion_tokens,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                    mode: mode.to_string(),
                });
            }
            Err(err) => {
                if err.kind == "cancelled" {
                    return Err(err);
                }
                let retryable = err.retryable;
                last_err = Some(err);
                if !retryable || attempt + 1 >= attempts {
                    break;
                }
            }
        }

        let backoff_ms = (1200.0 * (2_f64.powi(attempt as i32))).min(6000.0) as u64;
        if sleep_cancelable(Duration::from_millis(backoff_ms), &cancel).await {
            return Err(TranslationError::new("翻译已取消。", "cancelled", false));
        }
    }

    Err(last_err.unwrap_or_else(|| TranslationError::new("翻译请求失败。", "unknown", false)))
}

async fn send_with_error_mapping(
    client: &Client,
    url: &str,
    api_key: &str,
    payload: &Value,
    mode: &str,
) -> Result<reqwest::Response, TranslationError> {
    let resp = client
        .post(url)
        .bearer_auth(api_key.trim())
        .header("Content-Type", "application/json")
        .json(payload)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                TranslationError::new("请求超时，请检查网络、代理设置或增大超时时间。", "timeout", true)
            } else {
                TranslationError::new(
                    format!("无法连接到 API 服务器，请检查网络或 Base URL：{e}"),
                    "network",
                    true,
                )
            }
        })?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(classify_status(status, &body, mode));
    }
    Ok(resp)
}

async fn do_non_stream_request(
    client: &Client,
    url: &str,
    profile: &ApiProfile,
    mode: &str,
    messages: &Value,
    strip_thinking: bool,
    cancel: &Arc<AtomicBool>,
) -> Result<(String, u64, u64), TranslationError> {
    let mut payload = json!({
        "model": profile.model,
        "messages": messages,
        "temperature": profile.temperature,
        "max_tokens": profile.max_tokens,
        "stream": false
    });
    merge_extra_body(&mut payload, &profile.extra_body);

    let resp = send_with_error_mapping(client, url, &profile.api_key, &payload, mode).await?;
    if cancel.load(Ordering::Relaxed) {
        return Err(TranslationError::new("翻译已取消。", "cancelled", false));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|e| TranslationError::new(format!("解析响应 JSON 失败：{e}"), "api", false))?;

    let raw = json
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let prompt_tokens = json
        .pointer("/usage/prompt_tokens")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let completion_tokens = json
        .pointer("/usage/completion_tokens")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    Ok((strip_thinking_and_wrapper(raw, strip_thinking), prompt_tokens, completion_tokens))
}

#[allow(clippy::too_many_arguments)]
async fn do_stream_request<F>(
    client: &Client,
    url: &str,
    profile: &ApiProfile,
    mode: &str,
    messages: &Value,
    strip_thinking: bool,
    cancel: &Arc<AtomicBool>,
    on_chunk: &mut F,
) -> Result<(String, u64, u64), TranslationError>
where
    F: FnMut(String),
{
    let mut payload = json!({
        "model": profile.model,
        "messages": messages,
        "temperature": profile.temperature,
        "max_tokens": profile.max_tokens,
        "stream": true,
        "stream_options": { "include_usage": true }
    });
    merge_extra_body(&mut payload, &profile.extra_body);

    let resp = match send_with_error_mapping(client, url, &profile.api_key, &payload, mode).await {
        Ok(r) => r,
        Err(err)
            if err.kind == "api"
                && (err.message.to_lowercase().contains("stream_options")
                    || err.message.to_lowercase().contains("include_usage")) =>
        {
            if let Some(obj) = payload.as_object_mut() {
                obj.remove("stream_options");
            }
            send_with_error_mapping(client, url, &profile.api_key, &payload, mode).await?
        }
        Err(e) => return Err(e),
    };

    let mut stream = resp.bytes_stream();
    let mut buffer = String::new();
    let mut raw_acc = String::new();
    let mut prompt_tokens = 0u64;
    let mut completion_tokens = 0u64;
    let mut last_emit = Instant::now() - Duration::from_millis(100);

    while let Some(item) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            return Err(TranslationError::new("翻译已取消。", "cancelled", false));
        }
        let bytes = item.map_err(|e| {
            TranslationError::new(format!("流式传输中断：{e}"), "network", true)
        })?;
        buffer.push_str(&String::from_utf8_lossy(&bytes));

        while let Some(nl_pos) = buffer.find('\n') {
            let line = buffer[..nl_pos].trim().to_string();
            buffer.drain(..=nl_pos);
            if line.is_empty() || line.starts_with(':') {
                continue;
            }
            let Some(data) = line.strip_prefix("data:").map(|s| s.trim()) else {
                continue;
            };
            if data == "[DONE]" {
                break;
            }
            let Ok(chunk) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if let Some(usage) = chunk.get("usage").and_then(|v| v.as_object()) {
                if let Some(pt) = usage.get("prompt_tokens").and_then(|v| v.as_u64()) {
                    prompt_tokens = pt;
                }
                if let Some(ct) = usage.get("completion_tokens").and_then(|v| v.as_u64()) {
                    completion_tokens = ct;
                }
            }
            if let Some(content) = chunk
                .pointer("/choices/0/delta/content")
                .and_then(|v| v.as_str())
            {
                if !content.is_empty() {
                    raw_acc.push_str(content);
                    if last_emit.elapsed() >= Duration::from_millis(65) {
                        let partial = strip_thinking_and_wrapper(&raw_acc, strip_thinking);
                        if !partial.is_empty() {
                            on_chunk(partial);
                        }
                        last_emit = Instant::now();
                    }
                }
            }
        }
    }

    Ok((
        strip_thinking_and_wrapper(&raw_acc, strip_thinking),
        prompt_tokens,
        completion_tokens,
    ))
}

fn split_chunks_for_mt(text: &str, max_chars: usize) -> Vec<String> {
    if text.chars().count() <= max_chars {
        return vec![text.to_string()];
    }
    let mut chunks = Vec::new();
    let mut cur = String::new();
    for sent in text.split_inclusive(|c| matches!(c, '.' | '!' | '?' | ';' | '\n')) {
        if !cur.is_empty() && cur.chars().count() + sent.chars().count() > max_chars {
            chunks.push(cur.trim().to_string());
            cur.clear();
        }
        if sent.chars().count() > max_chars {
            let mut sub = String::new();
            for word in sent.split_whitespace() {
                if !sub.is_empty() && sub.chars().count() + word.chars().count() + 1 > max_chars {
                    chunks.push(sub.trim().to_string());
                    sub.clear();
                }
                if !sub.is_empty() {
                    sub.push(' ');
                }
                sub.push_str(word);
            }
            if !sub.trim().is_empty() {
                cur.push_str(&sub);
            }
        } else {
            cur.push_str(sent);
        }
    }
    if !cur.trim().is_empty() {
        chunks.push(cur.trim().to_string());
    }
    chunks
}

async fn call_google_mt(
    client: &Client,
    client_tag: &str,
    text: &str,
) -> Result<String, TranslationError> {
    let resp = client
        .get("https://translate.googleapis.com/translate_a/single")
        .query(&[
            ("client", client_tag),
            ("sl", "auto"),
            ("tl", "zh-CN"),
            ("dt", "t"),
            ("q", text),
        ])
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|e| {
            TranslationError::new(format!("Google 机器翻译连接失败：{e}"), "network", true)
        })?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let kind = if code == 429 { "rate_limit" } else { "api" };
        return Err(TranslationError::new(
            format!("Google 翻译返回异常状态 ({code})"),
            kind,
            code == 429 || code >= 500,
        ));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|e| TranslationError::new(format!("解析 Google 翻译响应失败：{e}"), "api", false))?;
    let mut out = String::new();
    if let Some(sentences) = json.get(0).and_then(|v| v.as_array()) {
        for seg in sentences {
            if let Some(s) = seg.get(0).and_then(|v| v.as_str()) {
                out.push_str(s);
            }
        }
    }
    let final_text = out.trim().to_string();
    if final_text.is_empty() {
        return Err(TranslationError::new("Google 翻译未返回内容。", "api", false));
    }
    Ok(final_text)
}

async fn call_mymemory_mt(client: &Client, text: &str) -> Result<String, TranslationError> {
    let chunks = split_chunks_for_mt(text, 450);
    let mut parts = Vec::with_capacity(chunks.len());
    for chunk in chunks {
        let resp = client
            .get("https://api.mymemory.translated.net/get")
            .query(&[("q", chunk.as_str()), ("langpair", "en|zh-CN")])
            .header("User-Agent", "Mozilla/5.0")
            .send()
            .await
            .map_err(|e| {
                TranslationError::new(format!("MyMemory 机器翻译连接失败：{e}"), "network", true)
            })?;
        if !resp.status().is_success() {
            return Err(TranslationError::new(
                format!("MyMemory 接口返回异常 ({})", resp.status().as_u16()),
                "api",
                true,
            ));
        }
        let json: Value = resp
            .json()
            .await
            .map_err(|e| TranslationError::new(format!("解析 MyMemory 响应失败：{e}"), "api", false))?;
        let translated = json
            .pointer("/responseData/translatedText")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if translated.is_empty() {
            return Err(TranslationError::new("MyMemory 未返回译文。", "api", false));
        }
        parts.push(translated);
    }
    Ok(parts.join(""))
}

static BING_IG_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"IG:"([A-F0-9]+)""#).expect("valid bing IG regex"));
static BING_IID_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"data-iid="([^"]+)""#).expect("valid bing IID regex"));
static BING_PARAMS_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)""#)
        .expect("valid bing params regex")
});

async fn call_bing_mt(client: &Client, text: &str) -> Result<String, TranslationError> {
    let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    let page_resp = client
        .get("https://www.bing.com/translator")
        .header("User-Agent", ua)
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|e| TranslationError::new(format!("Bing 翻译连接失败：{e}"), "network", true))?;

    if !page_resp.status().is_success() {
        return Err(TranslationError::new(
            format!("Bing 翻译页面返回异常 ({})", page_resp.status().as_u16()),
            "api",
            true,
        ));
    }
    let final_url = page_resp.url().clone();
    let cookie_header: String = page_resp
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|s| s.split(';').next())
        .collect::<Vec<_>>()
        .join("; ");
    let html = page_resp
        .text()
        .await
        .map_err(|e| TranslationError::new(format!("读取 Bing 页面失败：{e}"), "network", true))?;

    let ig = BING_IG_RE
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .ok_or_else(|| TranslationError::new("未能解析 Bing IG 令牌。", "api", false))?;
    let iid = BING_IID_RE
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .ok_or_else(|| TranslationError::new("未能解析 Bing IID 令牌。", "api", false))?;
    let (key, token) = BING_PARAMS_RE
        .captures(&html)
        .and_then(|c| Some((c.get(1)?.as_str().to_string(), c.get(2)?.as_str().to_string())))
        .ok_or_else(|| TranslationError::new("未能解析 Bing 验证参数。", "api", false))?;

    let host = final_url.host_str().unwrap_or("www.bing.com");
    let post_url = format!("https://{host}/ttranslatev3?isVertical=1&IG={ig}&IID={iid}.1");
    let chunks = split_chunks_for_mt(text, 900);
    let mut parts = Vec::with_capacity(chunks.len());

    for chunk in chunks {
        let mut req = client
            .post(&post_url)
            .header("User-Agent", ua)
            .header("Origin", format!("https://{host}"))
            .header("Referer", final_url.as_str())
            .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
            .form(&[
                ("fromLang", "auto-detect"),
                ("to", "zh-Hans"),
                ("text", chunk.as_str()),
                ("key", key.as_str()),
                ("token", token.as_str()),
            ]);
        if !cookie_header.is_empty() {
            req = req.header("Cookie", &cookie_header);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| TranslationError::new(format!("Bing 翻译请求失败：{e}"), "network", true))?;
        if !resp.status().is_success() {
            return Err(TranslationError::new(
                format!("Bing 翻译返回异常状态 ({})", resp.status().as_u16()),
                "api",
                true,
            ));
        }
        let json: Value = resp
            .json()
            .await
            .map_err(|e| TranslationError::new(format!("解析 Bing 响应失败：{e}"), "api", false))?;
        let translated = json
            .pointer("/0/translations/0/text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if translated.is_empty() {
            return Err(TranslationError::new("Bing 翻译未返回译文。", "api", false));
        }
        parts.push(translated);
    }
    Ok(parts.join("\n"))
}

pub async fn translate_mt(
    provider: &str,
    text: &str,
) -> Result<TranslationResult, TranslationError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(TranslationError::new("未选中可翻译的文本。", "config", false));
    }
    let client = build_client(25)?;
    let started = Instant::now();

    let order: &[&str] = match provider {
        "bing" => &["bing", "google_dict", "google_gtx", "mymemory"],
        "mymemory" => &["mymemory", "bing", "google_dict", "google_gtx"],
        _ => &["google_gtx", "google_dict", "bing", "mymemory"],
    };

    let mut last_err: Option<TranslationError> = None;
    for (idx, engine) in order.iter().enumerate() {
        let res = match *engine {
            "bing" => call_bing_mt(&client, trimmed).await.map(|s| {
                if idx == 0 {
                    (s, "Bing Translator")
                } else {
                    (s, "Bing Translator (自动回退)")
                }
            }),
            "google_gtx" => call_google_mt(&client, "gtx", trimmed).await.map(|s| {
                if idx == 0 {
                    (s, "Google Translate")
                } else {
                    (s, "Google Translate (自动回退)")
                }
            }),
            "google_dict" => call_google_mt(&client, "dict-chrome-ex", trimmed).await.map(|s| {
                if idx == 0 || (provider == "google" && idx == 1) {
                    (s, "Google Translate")
                } else {
                    (s, "Google Translate (自动回退)")
                }
            }),
            _ => call_mymemory_mt(&client, trimmed).await.map(|s| {
                if idx == 0 {
                    (s, "MyMemory MT")
                } else {
                    (s, "MyMemory MT (自动回退)")
                }
            }),
        };

        match res {
            Ok((markdown_text, model_name)) => {
                return Ok(TranslationResult {
                    markdown_text,
                    model_name: model_name.to_string(),
                    prompt_tokens: 0,
                    completion_tokens: 0,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                    mode: "mt".to_string(),
                });
            }
            Err(e) => {
                last_err = Some(e);
            }
        }
    }

    Err(TranslationError::new(
        format!(
            "{}（已自动依次尝试 Google / Bing / MyMemory 均失败，请检查网络或改用 LLM）",
            last_err
                .as_ref()
                .map(|e| e.message.as_str())
                .unwrap_or("机器翻译失败")
        ),
        "rate_limit",
        true,
    ))
}

#[allow(clippy::too_many_arguments)]
pub async fn translate_snippet_llm<F>(
    profile: &ApiProfile,
    kind: &str,
    action: &str,
    source_text: &str,
    image_data_url: &str,
    custom_question: &str,
    strip_thinking_tags: bool,
    cancel: Arc<AtomicBool>,
    mut on_chunk: F,
) -> Result<TranslationResult, TranslationError>
where
    F: FnMut(String),
{
    if profile.base_url.trim().is_empty() || profile.model.trim().is_empty() {
        return Err(TranslationError::new(
            "模型配置不完整，请先在设置中填写 Base URL 与 Model ID。",
            "config",
            false,
        ));
    }
    if profile.api_key.trim().is_empty() {
        return Err(TranslationError::new(
            "尚未填写 API Key，请先在「设置 → 模型与 API」配置密钥。",
            "config",
            false,
        ));
    }
    let is_region = kind == "region";
    if is_region && !profile.supports_vision {
        return Err(TranslationError::new(
            format!(
                "当前选用的视觉模型「{}」未勾选「支持视觉输入」，请在「设置 → 划词与截图」选择支持视觉的模型。",
                profile.name
            ),
            "vision_unsupported",
            false,
        ));
    }
    if is_region && image_data_url.trim().is_empty() {
        return Err(TranslationError::new("未能截取局部高清图像。", "unknown", false));
    }
    if !is_region && source_text.trim().is_empty() {
        return Err(TranslationError::new("未选中有效文本。", "config", false));
    }

    let (sys_prompt, user_prefix) = crate::prompts::build_snippet_prompts(kind, action, custom_question);
    let messages = if is_region {
        json!([
            { "role": "system", "content": sys_prompt },
            {
                "role": "user",
                "content": [
                    { "type": "text", "text": user_prefix },
                    { "type": "image_url", "image_url": { "url": image_data_url } }
                ]
            }
        ])
    } else {
        json!([
            { "role": "system", "content": sys_prompt },
            { "role": "user", "content": format!("{user_prefix}\n\n{source_text}") }
        ])
    };

    let client = build_client(profile.timeout)?;
    let url = endpoint_url(&profile.base_url);
    let started = Instant::now();
    let mode_tag = if is_region { "vision" } else { "text" };

    let res = if profile.stream {
        do_stream_request(
            &client,
            &url,
            profile,
            mode_tag,
            &messages,
            strip_thinking_tags,
            &cancel,
            &mut on_chunk,
        )
        .await
    } else {
        do_non_stream_request(
            &client,
            &url,
            profile,
            mode_tag,
            &messages,
            strip_thinking_tags,
            &cancel,
        )
        .await
    };

    let (final_text, prompt_tokens, completion_tokens) = res?;
    if final_text.is_empty() {
        return Err(TranslationError::new("模型返回了空内容，请重试。", "api", false));
    }
    Ok(TranslationResult {
        markdown_text: final_text,
        model_name: profile.model.clone(),
        prompt_tokens,
        completion_tokens,
        elapsed_ms: started.elapsed().as_millis() as u64,
        mode: format!("{kind}:{action}"),
    })
}

pub async fn test_profile_connection(profile: &ApiProfile) -> (bool, String) {
    if profile.base_url.trim().is_empty() || profile.model.trim().is_empty() {
        return (false, "请先填写 Base URL 和 Model ID。".to_string());
    }
    if profile.api_key.trim().is_empty() {
        return (false, "请先填写 API Key。".to_string());
    }
    let client = match build_client(profile.timeout.min(30)) {
        Ok(c) => c,
        Err(e) => return (false, e.message),
    };
    let url = endpoint_url(&profile.base_url);
    let mut payload = json!({
        "model": profile.model,
        "messages": [{ "role": "user", "content": "Reply with OK only." }],
        "max_tokens": 16,
        "temperature": 0
    });
    merge_extra_body(&mut payload, &profile.extra_body);

    let t0 = Instant::now();
    match send_with_error_mapping(&client, &url, &profile.api_key, &payload, "text").await {
        Ok(resp) => {
            let ms = t0.elapsed().as_millis();
            let json: Value = resp.json().await.unwrap_or_default();
            let reply = json
                .pointer("/choices/0/message/content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let snippet: String = reply.chars().take(40).collect();
            (
                true,
                format!(
                    "连接成功 ({ms} ms)，模型响应：{}",
                    if snippet.is_empty() { "(空)" } else { &snippet }
                ),
            )
        }
        Err(e) => (false, e.message),
    }
}
