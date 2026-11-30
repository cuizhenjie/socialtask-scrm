#!/usr/bin/env bash
set -Eeuo pipefail
cd apps/web
if [ -f .next/standalone/server.js ]; then
  echo "Starting Next.js standalone server on port 5000..."
  mkdir -p .next/standalone/.next
  cp -r .next/static .next/standalone/.next/static
  exec env PORT=5000 node .next/standalone/server.js
else
  echo "Starting Next.js service on port 5000..."
  exec pnpm exec next start -p 5000 -H 0.0.0.0
fi
