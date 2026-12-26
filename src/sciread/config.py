"""Configuration management (multi-profile OpenAI API configs, preferences, reading state)."""

from __future__ import annotations

import hashlib
import json
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import yaml

from sciread.paths import get_config_path, get_state_path


@dataclass
class ApiProfile:
    """Single OpenAI-compatible API profile."""

    id: str = field(default_factory=lambda: uuid.uuid4().hex[:8])
    name: str = "DeepSeek V3 (文本)"
    base_url: str = "https://api.deepseek.com/v1"
    api_key: str = ""
    model: str = "deepseek-chat"
    supports_vision: bool = False
    temperature: float = 0.1
    max_tokens: int = 4096
    timeout: int = 90
    max_retries: int = 2
    stream: bool = True
    image_dpi: int = 150
    image_max_dim: int = 1600
    image_format: str = "jpeg"  # "jpeg" or "png"
    image_quality: int = 88
    extra_body: dict[str, Any] = field(default_factory=dict)

    @property
    def model_cache_key(self) -> str:
        """Stable key separating cache entries across different models/endpoints."""
        endpoint = (self.base_url or "").strip().rstrip("/").lower()
        model = (self.model or "").strip().lower()
        raw = f"{model}@{endpoint}"
        return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]

    @property
    def is_configured(self) -> bool:
        return bool(self.base_url.strip() and self.model.strip() and self.api_key.strip())

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ApiProfile":
        extra = data.get("extra_body")
        if isinstance(extra, str):
            try:
                extra = json.loads(extra) if extra.strip() else {}
            except json.JSONDecodeError:
                extra = {}
        if not isinstance(extra, dict):
            extra = {}

        img_fmt = str(data.get("image_format", "jpeg")).lower()
        if img_fmt not in ("jpeg", "png"):
            img_fmt = "jpeg"

        return cls(
            id=str(data.get("id") or uuid.uuid4().hex[:8]),
            name=str(data.get("name") or "未命名模型"),
            base_url=str(data.get("base_url") or "").strip(),
            api_key=str(data.get("api_key") or ""),
            model=str(data.get("model") or "").strip(),
            supports_vision=bool(data.get("supports_vision", False)),
            temperature=float(data.get("temperature", 0.1)),
            max_tokens=max(256, int(data.get("max_tokens", 4096))),
            timeout=max(10, int(data.get("timeout", 90))),
            max_retries=max(0, min(5, int(data.get("max_retries", 2)))),
            stream=bool(data.get("stream", True)),
            image_dpi=max(72, min(300, int(data.get("image_dpi", 150)))),
            image_max_dim=max(800, min(3200, int(data.get("image_max_dim", 1600)))),
            image_format=img_fmt,
            image_quality=max(50, min(100, int(data.get("image_quality", 88)))),
            extra_body=extra,
        )


@dataclass
class Preferences:
    """Reader and translation preferences."""

    auto_translate: bool = False
    auto_translate_delay_ms: int = 350
    default_mode: str = "text"  # "text" or "vision"
    theme: str = "light"  # "light" or "dark"
    translation_font_size: int = 15
    zoom_factor: float = 1.25
    fit_mode: str = "fit_width"  # "custom", "fit_width", "fit_page"
    strip_thinking_tags: bool = True
    custom_system_prompt: str = ""
    cache_enabled: bool = True

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Preferences":
        mode = str(data.get("default_mode", "text")).lower()
        if mode not in ("text", "vision"):
            mode = "text"
        theme = str(data.get("theme", "light")).lower()
        if theme not in ("light", "dark"):
            theme = "light"
        fit = str(data.get("fit_mode", "fit_width")).lower()
        if fit not in ("custom", "fit_width", "fit_page"):
            fit = "fit_width"
        return cls(
            auto_translate=bool(data.get("auto_translate", False)),
            auto_translate_delay_ms=max(100, min(3000, int(data.get("auto_translate_delay_ms", 350)))),
            default_mode=mode,
            theme=theme,
            translation_font_size=max(11, min(30, int(data.get("translation_font_size", 15)))),
            zoom_factor=max(0.25, min(5.0, float(data.get("zoom_factor", 1.25)))),
            fit_mode=fit,
            strip_thinking_tags=bool(data.get("strip_thinking_tags", True)),
            custom_system_prompt=str(data.get("custom_system_prompt", "")),
            cache_enabled=bool(data.get("cache_enabled", True)),
        )


def default_profiles() -> list[ApiProfile]:
    """Default placeholder profiles so the user can fill in keys directly in GUI."""
    return [
        ApiProfile(
            id="deepseek-chat",
            name="DeepSeek V3 (文本)",
            base_url="https://api.deepseek.com/v1",
            api_key="",
            model="deepseek-chat",
            supports_vision=False,
            temperature=0.1,
            max_tokens=4096,
            timeout=90,
            stream=True,
        ),
        ApiProfile(
            id="openai-gpt4o-mini",
            name="GPT-4o mini (文本/视觉)",
            base_url="https://api.openai.com/v1",
            api_key="",
            model="gpt-4o-mini",
            supports_vision=True,
            temperature=0.1,
            max_tokens=4096,
            timeout=90,
            stream=True,
        ),
        ApiProfile(
            id="qwen-vl-plus",
            name="Qwen-VL (视觉/公式)",
            base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
            api_key="",
            model="qwen-vl-plus",
            supports_vision=True,
            temperature=0.1,
            max_tokens=4096,
            timeout=120,
            stream=True,
            image_dpi=160,
            image_max_dim=1800,
            extra_body={"enable_thinking": False},
        ),
    ]


@dataclass
class AppConfig:
    """Full persisted application configuration."""

    active_profile_id: str = "deepseek-chat"
    profiles: list[ApiProfile] = field(default_factory=default_profiles)
    preferences: Preferences = field(default_factory=Preferences)

    def get_active_profile(self) -> ApiProfile | None:
        if not self.profiles:
            return None
        for p in self.profiles:
            if p.id == self.active_profile_id:
                return p
        self.active_profile_id = self.profiles[0].id
        return self.profiles[0]

    def get_profile(self, profile_id: str) -> ApiProfile | None:
        for p in self.profiles:
            if p.id == profile_id:
                return p
        return None

    def to_dict(self) -> dict[str, Any]:
        return {
            "active_profile_id": self.active_profile_id,
            "profiles": [p.to_dict() for p in self.profiles],
            "preferences": self.preferences.to_dict(),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AppConfig":
        raw_profiles = data.get("profiles") or []
        profiles = [ApiProfile.from_dict(p) for p in raw_profiles if isinstance(p, dict)]
        if not profiles:
            profiles = default_profiles()
        active_id = str(data.get("active_profile_id") or profiles[0].id)
        if not any(p.id == active_id for p in profiles):
            active_id = profiles[0].id
        prefs = Preferences.from_dict(data.get("preferences") or {})
        return cls(active_profile_id=active_id, profiles=profiles, preferences=prefs)


def load_config(path: Path | None = None) -> AppConfig:
    cfg_path = path or get_config_path()
    if not cfg_path.exists():
        cfg = AppConfig()
        save_config(cfg, cfg_path)
        return cfg
    try:
        text = cfg_path.read_text(encoding="utf-8")
        if cfg_path.suffix.lower() == ".json":
            data = json.loads(text)
        else:
            data = yaml.safe_load(text)
        if not isinstance(data, dict):
            return AppConfig()
        return AppConfig.from_dict(data)
    except Exception:
        return AppConfig()


def save_config(cfg: AppConfig, path: Path | None = None) -> Path:
    cfg_path = path or get_config_path()
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = cfg_path.with_suffix(cfg_path.suffix + ".tmp")
    if cfg_path.suffix.lower() == ".json":
        content = json.dumps(cfg.to_dict(), ensure_ascii=False, indent=2)
    else:
        content = yaml.safe_dump(
            cfg.to_dict(),
            allow_unicode=True,
            sort_keys=False,
            default_flow_style=False,
        )
    tmp_path.write_text(content, encoding="utf-8")
    tmp_path.replace(cfg_path)
    return cfg_path


@dataclass
class ReaderState:
    """Persisted window geometry, splitter sizes, recent files, and reading progress."""

    window_geometry_b64: str = ""
    splitter_sizes: list[int] = field(default_factory=lambda: [640, 640])
    last_open_file: str = ""
    recent_files: list[str] = field(default_factory=list)
    doc_progress: dict[str, dict[str, Any]] = field(default_factory=dict)  # doc_hash -> {page, mode, path}
    toc_visible: bool = False

    def record_progress(self, doc_hash: str, page_index: int, file_path: str, mode: str) -> None:
        self.last_open_file = file_path
        if file_path:
            recents = [f for f in self.recent_files if f != file_path]
            recents.insert(0, file_path)
            self.recent_files = recents[:15]
        if doc_hash:
            self.doc_progress[doc_hash] = {
                "page": max(0, int(page_index)),
                "mode": mode,
                "path": file_path,
            }

    def get_saved_page(self, doc_hash: str) -> int:
        entry = self.doc_progress.get(doc_hash)
        if isinstance(entry, dict):
            return max(0, int(entry.get("page", 0)))
        return 0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ReaderState":
        sizes = data.get("splitter_sizes") or [640, 640]
        if not (isinstance(sizes, list) and len(sizes) == 2):
            sizes = [640, 640]
        recents = [str(x) for x in (data.get("recent_files") or []) if x]
        progress = data.get("doc_progress")
        if not isinstance(progress, dict):
            progress = {}
        return cls(
            window_geometry_b64=str(data.get("window_geometry_b64") or ""),
            splitter_sizes=[int(sizes[0]), int(sizes[1])],
            last_open_file=str(data.get("last_open_file") or ""),
            recent_files=recents[:15],
            doc_progress=progress,
            toc_visible=bool(data.get("toc_visible", False)),
        )


def load_state(path: Path | None = None) -> ReaderState:
    state_path = path or get_state_path()
    if not state_path.exists():
        return ReaderState()
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return ReaderState.from_dict(data)
    except Exception:
        pass
    return ReaderState()


def save_state(state: ReaderState, path: Path | None = None) -> Path:
    state_path = path or get_state_path()
    state_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = state_path.with_suffix(".json.tmp")
    tmp_path.write_text(
        json.dumps(state.to_dict(), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    tmp_path.replace(state_path)
    return state_path
