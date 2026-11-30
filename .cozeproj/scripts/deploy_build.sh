#!/usr/bin/env bash
set -Eeuo pipefail
cd apps/web
pnpm install
pnpm run build
