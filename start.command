#!/bin/zsh -l
# 双击启动知行台 · KnoFlow（macOS · uv + Python 3.12 虚拟环境）
cd "$(dirname "$0")" || exit 1

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"

if command -v uv >/dev/null 2>&1; then
  if [ ! -x ".venv/bin/python" ]; then
    echo "正在使用 uv 创建 Python 3.12 虚拟环境 (.venv)..."
    uv venv --python 3.12 .venv || exit 1
  fi
  exec .venv/bin/python server.py --open
else
  echo "未检测到 uv，暂时回退使用系统 python3（建议安装 uv：brew install uv）"
  exec python3 server.py --open
fi
