#!/usr/bin/env bash
set -Eeuo pipefail
cd apps/web
if [ -f .next/standalone/server.js ]; then
  echo "Starting Next.js standalone server on port 5000..."
  # 静态资源已在构建阶段复制到 standalone 内，运行时目录只读，不能再写盘。
  exec env PORT=5000 HOSTNAME=0.0.0.0 node .next/standalone/server.js
else
  echo "Starting Next.js service on port 5000..."
  exec npm exec -- next start -p 5000 -H 0.0.0.0
fi
