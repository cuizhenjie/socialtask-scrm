import { createHash } from "node:crypto";
import { bind } from "./db";
import { wecomCorpId } from "./wecom-client";

// Composite-row predicates are shared with the atomic database queue and dispatch operations.
export function wecomMemberSql(alias: "p" | "q" | "other" = "p") {
  return `public.socialtask_wecom_member_available(${alias},${bind("?", [wecomCorpId()])})`;
}

export function currentThreadSql(alias: "c" | "wecom_conversations" = "c") {
  const corp = wecomCorpId();
  const allowed = `public.socialtask_wecom_thread_in_scope(${alias},${bind("?", [corp])})`;
  if (corp) return allowed;
  return `(${allowed} AND ${alias}.bot_id=${bind("?", [(process.env.WECOM_BOT_ID || "").trim() || null])})`;
}

export function botEventKey(bot: string, eventId: string) {
  const corp = wecomCorpId();
  const providerKey = corp ? ["WECOM_BOT", corp, bot, eventId] : ["WECOM_BOT", bot, eventId];
  return createHash("sha256").update(JSON.stringify(providerKey)).digest("hex");
}
