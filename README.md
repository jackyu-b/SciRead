# SciRead — 科研文献双栏 AI 翻译阅读器

面向英文理工科论文与专业教材的轻量、流畅桌面 PDF 双栏对照 AI 翻译阅读器。

## 核心特性

- **双栏对照阅读**：左侧 PyMuPDF 高清渲染 PDF（支持缩放、适宽/适页、Ctrl+滚轮、滚轮边缘翻页、拖拽框选复制原文及书签目录），右侧 `QWebEngineView` + Markdown + **本地离线 KaTeX 0.19.2** 高质量渲染译文与复杂数学公式，左右宽度可自由拖拽调节，支持浅色/深色主题与译文字号调整。
- **双翻译模式**：
  - **文本提取翻译（默认低成本）**：按阅读顺序智能识别单栏/双栏/混合版面，修复断词断行与连字，提交精炼文本给 AI。
  - **视觉识别翻译**：将当前页渲染为平衡分辨率的 JPEG/PNG（可配置 DPI 与最大边长），直传多模态模型识别复杂公式、扫描教材与特殊排版。
- **理工科专业提示词**：内置面向固体力学、连续介质力学、热力学、流体力学、电磁学、等离子体物理、传热学及数值计算的翻译提示词；保留章节结构、图表编号、物理量/张量/单位与 LaTeX 公式；无法可靠辨认内容会显式标注而非编造。
- **多模型 & OpenAI 兼容接口**：GUI 与 `config.yaml` 双重管理多组配置（名称、Base URL、API Key、Model ID、视觉支持、流式输出、`extra_body` 如 `{"enable_thinking": false}`、温度/超时/重试/图像参数），单页无状态请求控制 Token 消耗，支持限流重试、取消与连接测试。
- **本地 SQLite 缓存与防错页**：按「文档指纹 + 页码 + 模式 + 模型/接口 + 提示词哈希」独立缓存；异步线程渲染与翻译，防重复请求、防快速翻页错页覆盖；断网时仍可流畅阅读 PDF、查看历史缓存并离线渲染公式。
- **阅读进度与窗口状态恢复**：自动记忆窗口布局、分栏比例、主题、字号及每篇 PDF 的阅读页码。

## 快速开始

### 1. WSL2 / Linux（复用 conda 环境）

```bash
# 确保系统中安装 QtWebEngine 所需的 libxkbfile1 及中文字体（Ubuntu/Debian）：
sudo apt install -y libxkbfile1 fonts-noto-cjk

# 启动应用（默认复用 /home/jackyu/miniconda3/envs/pdftranslate）
bash scripts/run_wsl.sh
# 或直接指定 PDF：
bash scripts/run_wsl.sh samples/stem_sample.pdf
```

### 2. 手动运行（Windows / Linux / macOS）

```bash
pip install -r requirements.txt
pip install --no-deps -e .
python -m sciread
```

### 3. API 配置

首次启动会自动生成 `config.yaml`（也可复制 `config.example.yaml` 为 `config.yaml`），或者直接在软件右上角点击 **设置 → 模型与 API 配置** 添加密钥并测试连接。

- 便携式 Windows 版会在程序同目录存在 `portable.flag`、`config.yaml` 或 `data/` 时，将配置、缓存数据库与阅读状态全部保存在程序目录下的 `data/` 中。

## 常用快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+O` | 打开 PDF |
| `←` / `→` / `PageUp` / `PageDown` | 上一页 / 下一页 |
| `Home` / `End` | 首页 / 末页 |
| `Ctrl+G` | 跳转页码 |
| `Ctrl+B` | 显示/隐藏文档目录 |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | 放大 / 缩小 / 适合宽度 |
| `Ctrl+T` / `F5` | 翻译当前页（优先读取缓存） |
| `Ctrl+Shift+T` | 忽略缓存重新翻译当前页 |
| `Ctrl+M` | 切换「文本提取 / 视觉识别」模式 |
| `Esc` | 停止当前翻译请求 |
| `Ctrl+,` | 打开设置 |

## Windows 便携版打包

采用 PyInstaller **onedir** 便携目录（启动速度快、QtWebEngine 资源完整稳定）：

- **GitHub Actions 自动构建**：推送代码或标签 `v*` 后，[build-windows.yml](.github/workflows/build-windows.yml) 会自动在 `windows-latest` 上运行测试并输出 `SciRead-win64-portable.zip`。
- **本地 Windows 构建**：

```powershell
pwsh -File scripts/build_win.ps1
```

## 运行测试

```bash
pytest -v
```
