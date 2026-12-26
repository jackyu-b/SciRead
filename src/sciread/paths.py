"""Resource, config, and cache path resolution (source & PyInstaller portable aware)."""

from __future__ import annotations

import os
import sys
from pathlib import Path


def is_frozen() -> bool:
    """Return True when running from a PyInstaller bundle."""
    return bool(getattr(sys, "frozen", False))


def get_app_dir() -> Path:
    """Directory of the executable (frozen) or repository root (source)."""
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[2]


def get_resource_dir() -> Path:
    """Directory containing bundled read-only resources such as `assets/katex`."""
    if is_frozen():
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            candidate = Path(meipass)
            if (candidate / "assets").exists():
                return candidate
        return get_app_dir()
    return Path(__file__).resolve().parents[2]


def get_katex_dir() -> Path:
    """Return the local KaTeX assets directory."""
    return get_resource_dir() / "assets" / "katex"


def _is_writable_dir(path: Path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".sciread_write_test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return True
    except OSError:
        return False


def get_user_data_dir() -> Path:
    """Return writable directory for config, cache DB, and reading state.

    In frozen/portable Windows builds, if a `data/` directory next to the EXE
    (or an existing `config.yaml` next to the EXE) is writable, store everything
    portably beside the application. Otherwise fall back to the OS user dir.
    """
    override = os.environ.get("SCIREAD_DATA_DIR")
    if override:
        p = Path(override).expanduser().resolve()
        p.mkdir(parents=True, exist_ok=True)
        return p

    app_dir = get_app_dir()
    if is_frozen():
        portable_data = app_dir / "data"
        if (portable_data.exists() or (app_dir / "config.yaml").exists() or (app_dir / "portable.flag").exists()):
            if _is_writable_dir(portable_data):
                return portable_data
        # Default to portable data folder if EXE dir is writable (e.g. extracted zip on Desktop/D:)
        if _is_writable_dir(portable_data):
            return portable_data

    # Standard OS config/data dir
    if sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
        p = base / "SciRead"
    elif sys.platform == "darwin":
        p = Path.home() / "Library" / "Application Support" / "SciRead"
    else:
        xdg = os.environ.get("XDG_CONFIG_HOME")
        base = Path(xdg) if xdg else Path.home() / ".config"
        p = base / "sciread"

    p.mkdir(parents=True, exist_ok=True)
    return p


def get_config_path() -> Path:
    """Return the active YAML configuration file path."""
    override = os.environ.get("SCIREAD_CONFIG")
    if override:
        return Path(override).expanduser().resolve()
    app_cfg = get_app_dir() / "config.yaml"
    if app_cfg.exists():
        return app_cfg
    return get_user_data_dir() / "config.yaml"


def get_cache_db_path() -> Path:
    """Return SQLite translation cache database path."""
    return get_user_data_dir() / "translations.sqlite3"


def get_state_path() -> Path:
    """Return reading progress & UI state JSON path."""
    return get_user_data_dir() / "state.json"
