# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller onedir spec for SciRead portable Windows distribution.

Why onedir over onefile:
- Much faster startup (<2s vs 8-15s unpacking QtWebEngine + PyMuPDF every launch)
- Rock-solid QtWebEngineProcess.exe / locales / resources discovery on Windows
- True portable layout: `config.yaml` and `data/` live beside `SciRead.exe`
"""

from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve()

datas = [
    (str(ROOT / "assets" / "katex"), "assets/katex"),
    (str(ROOT / "config.example.yaml"), "."),
]
# Ensure PyMuPDF data & Markdown extensions are collected cleanly
datas += collect_data_files("pymupdf", includes=["**/*"])

hiddenimports = [
    "markdown.extensions.tables",
    "markdown.extensions.fenced_code",
    "markdown.extensions.sane_lists",
    "PySide6.QtWebEngineWidgets",
    "PySide6.QtWebEngineCore",
    "PySide6.QtNetwork",
    "PySide6.QtPrintSupport",
]
hiddenimports += collect_submodules("markdown.extensions")

a = Analysis(
    [str(ROOT / "src" / "sciread" / "__main__.py")],
    pathex=[str(ROOT / "src")],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "matplotlib",
        "scipy",
        "torch",
        "onnxruntime",
        "pytest",
    ],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="SciRead",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="SciRead",
)
