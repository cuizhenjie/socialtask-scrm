import { cp, access } from "node:fs/promises";
import { join } from "node:path";

// Next 的 standalone 产物默认不包含静态资源；托管平台运行时目录只读，无法在启动时复制，
// 因此在构建阶段就把 .next/static 与 public 放进 standalone。
const root = process.cwd();
const standalone = join(root, ".next", "standalone");

await cp(join(root, ".next", "static"), join(standalone, ".next", "static"), { recursive: true });

try {
  await access(join(root, "public"));
  await cp(join(root, "public"), join(standalone, "public"), { recursive: true });
} catch {
  // 没有 public 目录时跳过
}

console.log("[standalone] static assets copied");
