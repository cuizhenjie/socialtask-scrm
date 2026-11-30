const DEFAULT_INTERVAL_SECONDS = 60;
const MIN_INTERVAL_SECONDS = 30;
const MAX_INTERVAL_SECONDS = 3600;

declare global {
  var __socialtaskSchedulerStarted: boolean | undefined;
}

/**
 * 单实例宿主的进程内调度器（Coze 等只有一个 Node 进程的场景）。
 * 外部 sidecar 模式（SOCIALTASK_SCHEDULER_URL）下不会启动，避免重复触发；
 * runOpsTick 本身带数据库租约，多实例并发时也只会有一个真正执行。
 */
export function startInProcessScheduler(): void {
  if (globalThis.__socialtaskSchedulerStarted) return;
  globalThis.__socialtaskSchedulerStarted = true;

  const configured = Number(process.env.SCHEDULER_INTERVAL_SECONDS ?? DEFAULT_INTERVAL_SECONDS);
  const seconds = Number.isFinite(configured)
    ? Math.min(MAX_INTERVAL_SECONDS, Math.max(MIN_INTERVAL_SECONDS, Math.floor(configured)))
    : DEFAULT_INTERVAL_SECONDS;

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // 延迟导入：避免任务模块（含 sharp 等原生依赖）在启动阶段加载失败导致调度整体不启动。
      const { runOpsTick } = await import("./handlers/ops");
      const result = await runOpsTick();
      if (Array.isArray(result.failed) && result.failed.length) {
        console.error("[scheduler] partial failure", result.failed);
      }
    } catch (error) {
      console.error("[scheduler] tick failed", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), seconds * 1000);
  timer.unref();
  const warmup = setTimeout(() => void tick(), 5_000);
  warmup.unref();
  console.info(`[scheduler] in-process tick every ${seconds}s`);
}
