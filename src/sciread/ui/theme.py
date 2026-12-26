"""Academic light & dark Qt themes designed for comfortable long-session reading."""

from __future__ import annotations

LIGHT_QSS = """
QMainWindow, QDialog {
    background-color: #f4f2ec;
    color: #1f252c;
}
QWidget {
    color: #1f252c;
    font-family: "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif;
    font-size: 13px;
}
QToolBar {
    background-color: #faf9f5;
    border-bottom: 1px solid #dfdace;
    padding: 4px 6px;
    spacing: 5px;
}
QToolBar::separator {
    background-color: #dad4c6;
    width: 1px;
    margin: 5px 6px;
}
QPushButton, QToolButton {
    background-color: #ffffff;
    border: 1px solid #d5cfc1;
    border-radius: 5px;
    padding: 4px 10px;
    min-height: 22px;
}
QPushButton:hover, QToolButton:hover {
    background-color: #f0ede6;
    border-color: #b8b09e;
}
QPushButton:pressed, QToolButton:pressed {
    background-color: #e6e1d6;
}
QPushButton:checked, QToolButton:checked {
    background-color: #e2edf7;
    border-color: #3a72a4;
    color: #1c4c78;
    font-weight: 600;
}
QPushButton:disabled, QToolButton:disabled {
    color: #9ba1a8;
    background-color: #f5f3ee;
    border-color: #e3dfd6;
}
QPushButton#primaryBtn {
    background-color: #2c5e8a;
    border-color: #244f75;
    color: #ffffff;
    font-weight: 600;
}
QPushButton#primaryBtn:hover {
    background-color: #245077;
}
QPushButton#primaryBtn:disabled {
    background-color: #9ab3c9;
    border-color: #9ab3c9;
}
QPushButton#dangerBtn {
    background-color: #b84239;
    border-color: #9e362e;
    color: #ffffff;
}
QPushButton#dangerBtn:hover {
    background-color: #9e362e;
}
QComboBox, QSpinBox, QDoubleSpinBox, QLineEdit, QPlainTextEdit, QTextEdit {
    background-color: #ffffff;
    border: 1px solid #d5cfc1;
    border-radius: 5px;
    padding: 3px 7px;
    selection-background-color: #c7dff5;
}
QComboBox:focus, QSpinBox:focus, QLineEdit:focus, QPlainTextEdit:focus, QTextEdit:focus {
    border-color: #3a72a4;
}
QComboBox::drop-down {
    border: none;
    width: 20px;
}
QSplitter::handle {
    background-color: #dfdace;
}
QSplitter::handle:horizontal {
    width: 4px;
}
QSplitter::handle:hover {
    background-color: #6b9ec9;
}
QStatusBar {
    background-color: #faf9f5;
    border-top: 1px solid #dfdace;
    color: #4f5963;
    font-size: 12px;
}
QStatusBar QLabel {
    color: #4f5963;
    padding: 0 6px;
}
QTreeWidget, QListWidget {
    background-color: #fcfbf8;
    border: 1px solid #dfdace;
    border-radius: 4px;
    outline: none;
}
QTreeWidget::item:selected, QListWidget::item:selected {
    background-color: #dce9f5;
    color: #163e63;
}
QTabWidget::pane {
    border: 1px solid #dfdace;
    background-color: #faf9f5;
    border-radius: 4px;
}
QTabBar::tab {
    background-color: #ebe8df;
    border: 1px solid #dfdace;
    border-bottom: none;
    padding: 6px 14px;
    margin-right: 2px;
    border-top-left-radius: 4px;
    border-top-right-radius: 4px;
}
QTabBar::tab:selected {
    background-color: #faf9f5;
    font-weight: 600;
}
QGroupBox {
    border: 1px solid #dfdace;
    border-radius: 6px;
    margin-top: 10px;
    padding-top: 8px;
    font-weight: 600;
}
QGroupBox::title {
    subcontrol-origin: margin;
    left: 10px;
    padding: 0 4px;
}
QLabel#paneHeader {
    background-color: #f0ede6;
    border-bottom: 1px solid #dfdace;
    color: #49525c;
    font-size: 12px;
    font-weight: 600;
    padding: 4px 10px;
}
QScrollArea#pdfScroll {
    background-color: #e6e3db;
    border: none;
}
"""

DARK_QSS = """
QMainWindow, QDialog {
    background-color: #181b21;
    color: #dce1e8;
}
QWidget {
    color: #dce1e8;
    font-family: "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif;
    font-size: 13px;
}
QToolBar {
    background-color: #20252d;
    border-bottom: 1px solid #303744;
    padding: 4px 6px;
    spacing: 5px;
}
QToolBar::separator {
    background-color: #353d4b;
    width: 1px;
    margin: 5px 6px;
}
QPushButton, QToolButton {
    background-color: #282e38;
    border: 1px solid #3a4252;
    border-radius: 5px;
    padding: 4px 10px;
    min-height: 22px;
    color: #dce1e8;
}
QPushButton:hover, QToolButton:hover {
    background-color: #323946;
    border-color: #505c70;
}
QPushButton:pressed, QToolButton:pressed {
    background-color: #3b4454;
}
QPushButton:checked, QToolButton:checked {
    background-color: #223b54;
    border-color: #5a94c9;
    color: #b7daf9;
    font-weight: 600;
}
QPushButton:disabled, QToolButton:disabled {
    color: #6b7482;
    background-color: #22262e;
    border-color: #2f3540;
}
QPushButton#primaryBtn {
    background-color: #356fa3;
    border-color: #4987bf;
    color: #ffffff;
    font-weight: 600;
}
QPushButton#primaryBtn:hover {
    background-color: #3e7db5;
}
QPushButton#dangerBtn {
    background-color: #a83c34;
    border-color: #c24b42;
    color: #ffffff;
}
QComboBox, QSpinBox, QDoubleSpinBox, QLineEdit, QPlainTextEdit, QTextEdit {
    background-color: #232832;
    border: 1px solid #3a4252;
    border-radius: 5px;
    padding: 3px 7px;
    color: #dce1e8;
    selection-background-color: #2d557a;
}
QComboBox:focus, QSpinBox:focus, QLineEdit:focus, QPlainTextEdit:focus, QTextEdit:focus {
    border-color: #6ea8dc;
}
QSplitter::handle {
    background-color: #2c3340;
}
QSplitter::handle:horizontal {
    width: 4px;
}
QSplitter::handle:hover {
    background-color: #5a94c9;
}
QStatusBar {
    background-color: #20252d;
    border-top: 1px solid #303744;
    color: #9ba5b3;
    font-size: 12px;
}
QStatusBar QLabel {
    color: #9ba5b3;
    padding: 0 6px;
}
QTreeWidget, QListWidget {
    background-color: #1f242c;
    border: 1px solid #303744;
    border-radius: 4px;
    outline: none;
}
QTreeWidget::item:selected, QListWidget::item:selected {
    background-color: #243f5a;
    color: #e4f0fb;
}
QTabWidget::pane {
    border: 1px solid #303744;
    background-color: #20252d;
    border-radius: 4px;
}
QTabBar::tab {
    background-color: #1a1e25;
    border: 1px solid #303744;
    border-bottom: none;
    padding: 6px 14px;
    margin-right: 2px;
    border-top-left-radius: 4px;
    border-top-right-radius: 4px;
}
QTabBar::tab:selected {
    background-color: #20252d;
    font-weight: 600;
}
QGroupBox {
    border: 1px solid #303744;
    border-radius: 6px;
    margin-top: 10px;
    padding-top: 8px;
    font-weight: 600;
}
QGroupBox::title {
    subcontrol-origin: margin;
    left: 10px;
    padding: 0 4px;
}
QLabel#paneHeader {
    background-color: #232832;
    border-bottom: 1px solid #303744;
    color: #a9b3c1;
    font-size: 12px;
    font-weight: 600;
    padding: 4px 10px;
}
QScrollArea#pdfScroll {
    background-color: #14171c;
    border: none;
}
"""


def get_stylesheet(theme: str) -> str:
    return DARK_QSS if theme == "dark" else LIGHT_QSS
