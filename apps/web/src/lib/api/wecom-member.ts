import { createHash } from "node:crypto";
import { bind } from "./db";
import { appSetting, hasAppSettingsSchema } from "./wecom-app-config";
import { botCorpId, wecomCorpId } from "./wecom-client";

// Composite-row predicates are shared with the atomic database queue and dispatch operations.
export function wecomMemberSql(alias: "p" | "q" | "other" = "p", corp = wecomCorpId()) {
  return `public.socialtask_wecom_member_available(${alias},${bind("?", [corp])})`;
}

export function currentThreadSql(alias: "c" | "wecom_conversations" = "c") {
  const corp = wecomCorpId();
  const allowed = `public.socialtask_wecom_thread_in_scope(${alias},${bind("?", [corp])})`;
  if (corp) {
    const agent = Number(appSetting("WECOM_AGENT_ID"));
    const app = hasAppSettingsSchema() && Number.isSafeInteger(agent) && agent > 0
      ? `(${allowed} AND (${alias}.channel<>'WECOM_APP' OR ${alias}.wecom_agent_id IS NULL OR ${alias}.wecom_agent_id=${agent}))`
      : allowed;
    if (process.env.WECOM_BOT_ENABLED === "true" && !botCorpId()) {
      const bot = bind("?", [process.env.WECOM_BOT_ID?.trim() || null]);
      return `((${app} AND (${alias}.channel<>'WECOM_BOT' OR ${alias}.bot_id IS DISTINCT FROM ${bot})) OR (${alias}.bot_id=${bot} AND public.socialtask_wecom_thread_in_scope(${alias},'')))`;
    }
    return app;
  }
  return `(${allowed} AND ${alias}.bot_id=${bind("?", [(process.env.WECOM_BOT_ID || "").trim() || null])})`;
}

export function botEventKey(bot: string, eventId: string) {
  const corp = wecomCorpId();
  const providerKey = corp ? ["WECOM_BOT", corp, bot, eventId] : ["WECOM_BOT", bot, eventId];
  return createHash("sha256").update(JSON.stringify(providerKey)).digest("hex");
}
