#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 22.5 或更高版本。"
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[班镜] 首次运行，正在安装生产依赖..."
  npm install --omit=dev --no-audit --no-fund
fi

echo "[班镜] 初始化 SQLite 数据库..."
node server/db/init.js

PORT="${PORT:-3210}"
echo "[班镜] 启动服务：http://${HOST:-127.0.0.1}:${PORT}"
exec node server/index.js
