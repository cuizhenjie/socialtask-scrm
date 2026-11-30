import type { NextConfig } from "next";
// NOTE: 托管平台按提交号缓存构建产物，发布前确保提交号变化。
const config: NextConfig = {
  // 容器镜像（Dockerfile）使用 standalone 产物；Coze 等只读运行时的托管平台用默认输出 + next start。
  output: process.env.NEXT_STANDALONE === "1" ? "standalone" : undefined,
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
