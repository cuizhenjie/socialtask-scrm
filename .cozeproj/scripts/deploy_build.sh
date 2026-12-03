#!/usr/bin/env bash
set -Eeuo pipefail
cd apps/web
# 部署前清空产物：避免平台在工作区已有 .next 上做增量构建，导致 manifest 与 chunk 不一致。
rm -rf .next
# 仓库只提交 package-lock.json，且 package.json 用 npm 的 overrides 把 next 内部的 postcss 固定到 8.5.33
# （next 自身声明的是 8.4.31）。pnpm 不识别 overrides，会装出与门禁（npm ci）不同的依赖树，
# 导致部署产物没有经过同一套构建验证，所以这里优先按锁文件安装。
if [ -f package-lock.json ]; then
  # 构建需要 devDependencies（tailwindcss / typescript / postcss / autoprefixer）。
  # 平台若注入 NODE_ENV=production，npm ci 会跳过它们，所以显式要求安装。
  npm ci --no-audit --no-fund --include=dev
else
  pnpm install
fi
npm run build
