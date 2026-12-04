#!/usr/bin/env bash
# 启动企微智能机器人长连接 worker。
#
# 密钥来源：Web 侧配置从 apps/web/.env.local 读取（WECOM_BOT_ID、WECOM_BOT_BRIDGE_SECRET），
# worker 专属配置从 workers/wecom-bot/.env 读取（WECOM_BOT_SECRET）。
# 两个文件都不进仓库，密钥不经过命令行参数，也不会出现在进程列表里。
set -Eeuo pipefail
cd "$(dirname "$0")/../workers/wecom-bot"

if [ ! -f ../../apps/web/.env.local ]; then
  echo "缺少 apps/web/.env.local（需要 WECOM_BOT_ID 与 WECOM_BOT_BRIDGE_SECRET）" >&2
  exit 1
fi
if [ ! -f .env ]; then
  echo "缺少 workers/wecom-bot/.env（需要 WECOM_BOT_SECRET）" >&2
  echo '可参考同目录 .env.example 创建' >&2
  exit 1
fi

# 先读 Web 侧配置，再读 worker 侧配置：后者优先，避免两份密钥不一致。
set -a; . ../../apps/web/.env.local; set +a
set -a; . ./.env; set +a

export WECOM_BOT_ENABLED=true
export WECOM_BOT_API_BASE_URL="${WECOM_BOT_API_BASE_URL:-http://127.0.0.1:3000}"

if [ -z "${WECOM_BOT_SECRET:-}" ]; then
  echo "workers/wecom-bot/.env 里还没有填 WECOM_BOT_SECRET" >&2
  exit 1
fi

echo '配置校验（不会连接企微）：'
node index.mjs --check-config
echo '启动 worker（Ctrl+C 停止）：'
exec node index.mjs
