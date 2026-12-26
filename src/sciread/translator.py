"""OpenAI-compatible stateless single-page translation client."""

from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

import openai
from openai import OpenAI

from sciread.config import ApiProfile
from sciread.prompts import get_mode_instruction, get_system_prompt

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>\s*", re.DOTALL | re.IGNORECASE)
_CODE_FENCE_WRAP_RE = re.compile(r"^\s*```(?:markdown|md)?\s*\n(.*?)\n```\s*$", re.DOTALL | re.IGNORECASE)


class TranslationError(Exception):
    """Structured translation error with user-friendly Chinese message."""

    def __init__(self, message: str, *, kind: str = "unknown", retryable: bool = False) -> None:
        super().__init__(message)
        self.message = message
        self.kind = kind  # config, auth, vision_unsupported, rate_limit, timeout, network, cancelled, api, unknown
        self.retryable = retryable


@dataclass
class TranslationResult:
    markdown_text: str
    model_name: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    elapsed_ms: int = 0
    mode: str = "text"


def strip_thinking_and_wrapper(text: str, strip_thinking: bool = True) -> str:
    """Remove `<think>...</think>` blocks and accidental outer ```markdown fences."""
    out = text
    if strip_thinking:
        out = _THINK_BLOCK_RE.sub("", out)
        # Handle incomplete opening <think> tag during streaming
        lower = out.lower()
        open_idx = lower.find("<think>")
        if open_idx != -1 and lower.find("</think>", open_idx) == -1:
            out = out[:open_idx]
    m = _CODE_FENCE_WRAP_RE.match(out)
    if m:
        out = m.group(1)
    return out.strip()


def _is_vision_mismatch_error(err_text: str) -> bool:
    low = err_text.lower()
    keywords = (
        "image_url",
        "does not support image",
        "vision",
        "multimodal",
        "not support media",
        "invalid content type",
        "unknown variant `image_url`",
        "images are not supported",
        "only text",
    )
    return any(k in low for k in keywords)


def _classify_openai_error(exc: Exception, mode: str) -> TranslationError:
    msg = str(exc)
    if isinstance(exc, openai.AuthenticationError):
        return TranslationError(
            "API Key 无效或未授权，请检查模型配置中的 API Key。",
            kind="auth",
            retryable=False,
        )
    if isinstance(exc, openai.PermissionDeniedError):
        return TranslationError(
            f"接口拒绝访问 (403)：{msg[:200]}",
            kind="auth",
            retryable=False,
        )
    if isinstance(exc, openai.NotFoundError):
        return TranslationError(
            f"接口地址或模型 ID 不存在 (404)，请检查 Base URL 与 Model ID：{msg[:200]}",
            kind="config",
            retryable=False,
        )
    if isinstance(exc, openai.RateLimitError):
        return TranslationError(
            "触发接口限流 (429)，已自动重试或请稍后再试。",
            kind="rate_limit",
            retryable=True,
        )
    if isinstance(exc, (openai.APITimeoutError, TimeoutError)):
        return TranslationError(
            "请求超时，请检查网络、代理设置或适当增大超时时间。",
            kind="timeout",
            retryable=True,
        )
    if isinstance(exc, openai.APIConnectionError):
        return TranslationError(
            f"无法连接到 API 服务器，请检查网络或 Base URL：{msg[:200]}",
            kind="network",
            retryable=True,
        )
    if isinstance(exc, openai.BadRequestError):
        if mode == "vision" or _is_vision_mismatch_error(msg):
            if _is_vision_mismatch_error(msg):
                return TranslationError(
                    "当前模型不支持视觉/图像输入，请切换支持视觉输入的模型或改用“文本提取”模式。",
                    kind="vision_unsupported",
                    retryable=False,
                )
        return TranslationError(
            f"请求参数错误 (400)：{msg[:240]}",
            kind="api",
            retryable=False,
        )
    if isinstance(exc, openai.APIStatusError):
        status = getattr(exc, "status_code", 0)
        retryable = status in (408, 429, 500, 502, 503, 504)
        return TranslationError(
            f"API 返回异常状态 ({status})：{msg[:220]}",
            kind="api",
            retryable=retryable,
        )
    return TranslationError(f"翻译请求失败：{msg[:240]}", kind="unknown", retryable=False)


def _build_client(profile: ApiProfile) -> OpenAI:
    base_url = profile.base_url.strip() or None
    api_key = profile.api_key.strip() or "EMPTY"
    return OpenAI(
        api_key=api_key,
        base_url=base_url,
        timeout=float(profile.timeout),
        max_retries=0,  # We manage retries explicitly so cancellation stays responsive
    )


def build_messages(
    mode: str,
    *,
    source_text: str = "",
    image_data_url: str = "",
    custom_system_prompt: str = "",
) -> list[dict[str, Any]]:
    system_text = f"{get_system_prompt(custom_system_prompt)}\n\n{get_mode_instruction(mode)}"
    if mode == "vision":
        return [
            {"role": "system", "content": system_text},
            {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": "请完整识别并翻译这一页科研文献，保留所有章节结构、图表编号和 LaTeX 数学公式：",
                    },
                    {
                        "type": "image_url",
                        "image_url": {"url": image_data_url},
                    },
                ],
            },
        ]
    return [
        {"role": "system", "content": system_text},
        {
            "role": "user",
            "content": f"请忠实完整地将以下科研文献单页内容翻译为中文（保留并规范化 LaTeX 公式）：\n\n{source_text}",
        },
    ]


def translate_page(
    profile: ApiProfile,
    mode: str,
    *,
    source_text: str = "",
    image_data_url: str = "",
    custom_system_prompt: str = "",
    strip_thinking_tags: bool = True,
    cancel_event: threading.Event | None = None,
    on_chunk: Callable[[str], None] | None = None,
) -> TranslationResult:
    """Execute a stateless single-page translation request."""
    if not profile.base_url.strip() or not profile.model.strip():
        raise TranslationError("模型配置不完整，请先在设置中填写 Base URL 与 Model ID。", kind="config")
    if not profile.api_key.strip():
        raise TranslationError("尚未填写 API Key，请点击右上角“设置”配置接口密钥。", kind="config")
    if mode == "vision" and not profile.supports_vision:
        raise TranslationError(
            f"当前模型「{profile.name}」未启用视觉输入支持。请切换支持视觉的模型，或在设置中勾选“支持视觉输入”。",
            kind="vision_unsupported",
        )
    if mode == "text" and not source_text.strip():
        raise TranslationError(
            "当前页面未提取到可用文本（可能是扫描版 PDF），请尝试切换到“视觉识别”模式。",
            kind="config",
        )
    if mode == "vision" and not image_data_url:
        raise TranslationError("未能生成页面图像，无法发起视觉翻译。", kind="unknown")

    messages = build_messages(
        mode,
        source_text=source_text,
        image_data_url=image_data_url,
        custom_system_prompt=custom_system_prompt,
    )

    client = _build_client(profile)
    start_time = time.monotonic()
    last_err: TranslationError | None = None
    attempts = profile.max_retries + 1

    try:
        for attempt in range(attempts):
            if cancel_event and cancel_event.is_set():
                raise TranslationError("翻译已取消。", kind="cancelled")

            kwargs: dict[str, Any] = {
                "model": profile.model,
                "messages": messages,
                "temperature": profile.temperature,
                "max_tokens": profile.max_tokens,
            }
            if profile.extra_body:
                kwargs["extra_body"] = dict(profile.extra_body)

            try:
                raw_text = ""
                prompt_tokens = 0
                completion_tokens = 0

                if profile.stream:
                    kwargs["stream"] = True
                    # Request token usage on final stream chunk if server supports it
                    use_stream_opts = True
                    stream_resp = None
                    try:
                        stream_resp = client.chat.completions.create(
                            **kwargs,
                            stream_options={"include_usage": True},
                        )
                    except openai.BadRequestError as bre:
                        if "stream_options" in str(bre).lower() or "include_usage" in str(bre).lower():
                            use_stream_opts = False
                            stream_resp = client.chat.completions.create(**kwargs)
                        else:
                            raise
                    _ = use_stream_opts

                    parts: list[str] = []
                    last_emit = 0.0
                    try:
                        for chunk in stream_resp:
                            if cancel_event and cancel_event.is_set():
                                raise TranslationError("翻译已取消。", kind="cancelled")
                            if getattr(chunk, "usage", None) is not None:
                                prompt_tokens = int(getattr(chunk.usage, "prompt_tokens", 0) or 0)
                                completion_tokens = int(getattr(chunk.usage, "completion_tokens", 0) or 0)
                            choices = getattr(chunk, "choices", None) or []
                            if not choices:
                                continue
                            delta = getattr(choices[0], "delta", None)
                            content = getattr(delta, "content", None) if delta else None
                            if content:
                                parts.append(content)
                                now = time.monotonic()
                                if on_chunk and (now - last_emit >= 0.075):
                                    partial = strip_thinking_and_wrapper(
                                        "".join(parts), strip_thinking=strip_thinking_tags
                                    )
                                    if partial:
                                        on_chunk(partial)
                                    last_emit = now
                    finally:
                        try:
                            if stream_resp is not None and hasattr(stream_resp, "close"):
                                stream_resp.close()
                        except Exception:
                            pass

                    raw_text = "".join(parts)
                else:
                    resp = client.chat.completions.create(**kwargs)
                    if cancel_event and cancel_event.is_set():
                        raise TranslationError("翻译已取消。", kind="cancelled")
                    choices = getattr(resp, "choices", None) or []
                    if choices and getattr(choices[0], "message", None):
                        raw_text = choices[0].message.content or ""
                    usage = getattr(resp, "usage", None)
                    if usage is not None:
                        prompt_tokens = int(getattr(usage, "prompt_tokens", 0) or 0)
                        completion_tokens = int(getattr(usage, "completion_tokens", 0) or 0)

                final_text = strip_thinking_and_wrapper(raw_text, strip_thinking=strip_thinking_tags)
                if not final_text:
                    raise TranslationError("模型返回了空译文，请重试或检查模型参数。", kind="api", retryable=False)

                elapsed_ms = int((time.monotonic() - start_time) * 1000)
                return TranslationResult(
                    markdown_text=final_text,
                    model_name=profile.model,
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    elapsed_ms=elapsed_ms,
                    mode=mode,
                )

            except TranslationError as te:
                if te.kind == "cancelled":
                    raise
                last_err = te
                if not te.retryable or attempt >= attempts - 1:
                    raise
            except Exception as exc:
                last_err = _classify_openai_error(exc, mode)
                if not last_err.retryable or attempt >= attempts - 1:
                    raise last_err from exc

            # Exponential backoff that wakes promptly on cancel
            backoff = min(6.0, 1.2 * (2**attempt))
            if cancel_event:
                if cancel_event.wait(backoff):
                    raise TranslationError("翻译已取消。", kind="cancelled")
            else:
                time.sleep(backoff)

        raise last_err or TranslationError("翻译请求失败。", kind="unknown")
    finally:
        try:
            client.close()
        except Exception:
            pass


def test_profile_connection(profile: ApiProfile) -> tuple[bool, str]:
    """Quick connectivity test for the Settings dialog."""
    if not profile.base_url.strip() or not profile.model.strip():
        return False, "请先填写 Base URL 和 Model ID。"
    if not profile.api_key.strip():
        return False, "请先填写 API Key。"
    client = _build_client(profile)
    t0 = time.monotonic()
    try:
        kwargs: dict[str, Any] = {
            "model": profile.model,
            "messages": [{"role": "user", "content": "Reply with OK only."}],
            "max_tokens": 16,
            "temperature": 0,
        }
        if profile.extra_body:
            kwargs["extra_body"] = dict(profile.extra_body)
        resp = client.chat.completions.create(**kwargs)
        ms = int((time.monotonic() - t0) * 1000)
        reply = ""
        if resp.choices and resp.choices[0].message:
            reply = (resp.choices[0].message.content or "").strip()
        return True, f"连接成功 ({ms} ms)，模型响应：{reply[:40] or '(空)'}"
    except Exception as exc:
        err = _classify_openai_error(exc, "text")
        return False, err.message
    finally:
        try:
            client.close()
        except Exception:
            pass
