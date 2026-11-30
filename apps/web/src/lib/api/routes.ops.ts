import type { Route } from "./dispatch";
import { requireAdmin } from "./context";
import { opsTick } from "./handlers/ops";

export const routes: Route[] = [
  { method: "POST", path: "ops/tick", handler: (ctx) => opsTick(ctx) },
  {
    method: "GET",
    path: "ops/status",
    handler: (ctx) => {
      requireAdmin(ctx.user!);
      return {
        scheduler_started: globalThis.__socialtaskSchedulerStarted === true,
        interval_seconds: Number(process.env.SCHEDULER_INTERVAL_SECONDS || 60),
        mode: process.env.SOCIALTASK_SCHEDULER_URL ? "external" : "in_process",
      };
    },
  },
];
