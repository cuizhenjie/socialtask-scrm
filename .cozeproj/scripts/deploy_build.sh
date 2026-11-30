#!/usr/bin/env bash
set -Eeuo pipefail
cd apps/web
# 部署前清空产物：避免平台在工作区已有 .next 上做增量构建，导致 manifest 与 chunk 不一致。
rm -rf .next
pnpm install
pnpm run build
