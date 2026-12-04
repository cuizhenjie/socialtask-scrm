#!/usr/bin/env bash
# 本地启动 Next.js standalone 产物，与 Coze 部署保持同一份运行形态。
#
# next start 与 output: standalone 不兼容（Next 会打印警告且行为未定义），
# 所以本地同样走 standalone：node .next/standalone/server.js。
# 环境变量从 apps/web/.env.local 读入进程环境，密钥不经命令行参数。
set -Eeuo pipefail
cd "$(dirname "$0")/../apps/web"

if [ ! -f .env.local ]; then
  echo "缺少 apps/web/.env.local" >&2
  exit 1
fi
if [ ! -f .next/standalone/server.js ]; then
  echo "缺少 .next/standalone/server.js，请先执行 npm --prefix apps/web run build" >&2
  exit 1
fi

set -a; . ./.env.local; set +a
export PORT="${SOCIALTASK_WEB_PORT:-3000}"
export HOSTNAME="127.0.0.1"
exec node .next/standalone/server.js
