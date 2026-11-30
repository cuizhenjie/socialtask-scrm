import type { NextConfig } from "next";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = dirname(fileURLToPath(import.meta.url));

// NOTE: 托管平台按提交号缓存构建产物，发布前确保提交号变化。
const config: NextConfig = {
  // 统一产出 standalone，静态资源在构建阶段就复制进去，运行时无需写盘。
  output: "standalone",
  // 固定追踪根为应用目录，避免产物被嵌套到上层目录。
  outputFileTracingRoot: appRoot,
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }
    ] }];
  }
};
export default config;
