#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONDA_ENV="${SCIREAD_CONDA_ENV:-/home/jackyu/miniconda3/envs/pdftranslate}"

if [[ ! -x "$CONDA_ENV/bin/python" ]]; then
  echo "未找到 conda 环境: $CONDA_ENV" >&2
  echo "可通过 SCIREAD_CONDA_ENV=/path/to/env 指定。" >&2
  exit 1
fi

export LD_LIBRARY_PATH="$CONDA_ENV/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export PYTHONPATH="$ROOT_DIR/src${PYTHONPATH:+:$PYTHONPATH}"

# WSLg 下 Qt6 原生 Wayland 存在二级菜单脱离、按键失灵、关窗卡死等已知问题；
# 只要 XWayland 与 XCB 库就绪，app.py 会自动切换至 QT_QPA_PLATFORM=xcb。
exec "$CONDA_ENV/bin/python" -m sciread "$@"
