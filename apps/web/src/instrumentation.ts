/**
 * Next.js 启动钩子：为单进程宿主（如 Coze）拉起进程内定时任务。
 * 配置了 SOCIALTASK_SCHEDULER_URL 时说明使用外部 sidecar，内置调度自动让位。
 */
export async function register() {
  try {
    // Edge 运行时没有 Node API，直接跳过；next start 下该变量可能为空，按 Node 处理。
    if (process.env.NEXT_RUNTIME && process.env.NEXT_RUNTIME !== "nodejs") return;
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    if (process.env.SCHEDULER_ENABLED === "false") return;
    if (process.env.SCHEDULER_MODE === "external") return;
    if (process.env.SOCIALTASK_SCHEDULER_URL) return;
    const { startInProcessScheduler } = await import("./lib/api/scheduler");
    startInProcessScheduler();
  } catch (error) {
    console.error("[scheduler] failed to start", error instanceof Error ? error.message : error);
  }
}
