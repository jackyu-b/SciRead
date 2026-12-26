"""Qt application entry point with WSL2/WSLg and Windows HiDPI compatibility."""

from __future__ import annotations

import ctypes
import os
import sys
from pathlib import Path

from sciread import APP_NAME

_XCB_REQUIRED_LIBS = (
    "libxkbcommon-x11.so.0",
    "libxcb-cursor.so.0",
    "libxcb-icccm.so.4",
    "libxcb-util.so.1",
    "libxcb-image.so.0",
    "libxcb-keysyms.so.1",
    "libxcb-render-util.so.0",
    "libxcb-shape.so.0",
    "libxcb-xkb.so.1",
)


def _is_wsl() -> bool:
    try:
        rel = Path("/proc/version").read_text(encoding="utf-8", errors="ignore").lower()
        return "microsoft" in rel or "wsl" in rel
    except OSError:
        return False


def _xcb_runtime_ready() -> bool:
    for soname in _XCB_REQUIRED_LIBS:
        try:
            ctypes.CDLL(soname)
        except OSError:
            return False
    return True


def _configure_qt_env() -> None:
    """Configure Qt/Chromium flags for smooth WSL2/WSLg and HiDPI operation."""
    if not sys.platform.startswith("linux"):
        return

    os.environ.setdefault("QT_ENABLE_HIGHDPI_SCALING", "1")
    is_wsl = _is_wsl()

    # On WSLg, Qt6's native Wayland backend has known bugs with Weston RAIL:
    # detached QComboBox/QMenu popups, input grab deadlocks, show_input_panels spam,
    # and unresponsive close buttons. Prefer XWayland (xcb) whenever available.
    if is_wsl and "QT_QPA_PLATFORM" not in os.environ and os.environ.get("DISPLAY"):
        if _xcb_runtime_ready():
            os.environ["QT_QPA_PLATFORM"] = "xcb"
        else:
            sys.stderr.write(
                "[SciRead] 警告：检测到 WSLg 且缺少 Qt XCB 运行库，正在回退至 Wayland（可能出现二级菜单脱离、"
                "按键失灵或无法关闭窗口）。\n"
                "[SciRead] 建议执行以下命令后重启：\n"
                "  sudo apt install -y libxkbcommon-x11-0 libxcb-cursor0 libxcb-icccm4 "
                "libxcb-image0 libxcb-keysyms1 libxcb-render-util0 libxcb-shape0 "
                "libxcb-util1 libxcb-xkb1\n"
            )

    if is_wsl or "QTWEBENGINE_CHROMIUM_FLAGS" not in os.environ:
        existing = os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", "")
        flags = []
        if is_wsl and "--disable-gpu-compositing" not in existing:
            flags.append("--disable-gpu-compositing")
        if "--no-sandbox" not in existing and os.geteuid() == 0:
            flags.append("--no-sandbox")
        if flags:
            os.environ["QTWEBENGINE_CHROMIUM_FLAGS"] = (existing + " " + " ".join(flags)).strip()


def main(argv: list[str] | None = None) -> int:
    _configure_qt_env()

    from PySide6.QtCore import Qt
    from PySide6.QtWidgets import QApplication

    # Must be set before QApplication instantiation when using QtWebEngine
    QApplication.setAttribute(Qt.ApplicationAttribute.AA_ShareOpenGLContexts, True)

    args = list(sys.argv[1:] if argv is None else argv)
    app = QApplication([APP_NAME, *args])
    app.setApplicationName(APP_NAME)
    app.setOrganizationName(APP_NAME)
    # Use Fusion so custom QSS renders consistently across Windows 11 and Linux/WSL2
    # (prevents broken QSpinBox button frames and missing QComboBox arrows in windows11 style).
    app.setStyle("Fusion")

    from sciread.ui.main_window import MainWindow

    initial_pdf = args[0] if args and Path(args[0]).suffix.lower() == ".pdf" else None
    window = MainWindow(initial_pdf=initial_pdf)
    window.show()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
