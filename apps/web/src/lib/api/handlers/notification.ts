import { wecomCorpId } from "../wecom-client";
import { execute, list, num, one, optional, str, type Row } from "../db";
import { botEnabled, botConfigured, botId, appServableSql, botServableSql } from "./bot-delivery";
import { ApiError } from "../errors";
import { requireAdmin, type RequestUser } from "../context";
import type { Ctx } from "../dispatch";
import { buildTextCard, outboundConfigured, sendText, sendTextCard, WecomRejected } from "./wecom";
import { beginNoticeTransport, recoverExpiredNoticeClaims, stageNoticeCard } from "../notice-card";
import { inboxCardFromPayload } from "../../wecom-inbox-card";
import { currentThreadSql } from "../wecom-member";

/**
 * 通知 Outbox：单条 UPDATE … RETURNING 原子认领后再调用企业微信。
 * 对应 Spring 的 NotificationService 与 OpsController 中通知/审计部分。
 */

function caller(ctx: Ctx): RequestUser {
  if (!ctx.user) throw new ApiError(401, "请先登录");
  return ctx.user;
}

function longParam(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new ApiError(400, "编号格式错误");
  return parsed;
}

async function record(actor: number, entity: string, entityId: number, action: string, after: unknown): Promise<void> {
  await execute(
    "INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(?,?,?,?,CAST(? AS jsonb))",
    actor,
    entity,
    String(entityId),
    action,
    after === null || after === undefined ? null : JSON.stringify(after),
  );
}

export async function notificationsList(ctx: Ctx): Promise<Row[]> {
  requireAdmin(caller(ctx));
  const rows = await list(
    "SELECT n.*,p.name AS recipient_name," +
      "(SELECT m.card_payload FROM wecom_messages m JOIN wecom_conversations c ON c.id=m.conversation_id " +
      "WHERE m.notification_id=n.id AND m.message_at=n.attempted_at AND " + currentThreadSql("c") + " " +
      "AND m.delivery_status<>'REDACTED' ORDER BY m.id DESC LIMIT 1) AS attempted_card " +
      "FROM notifications n LEFT JOIN people p ON p.id=n.person_id ORDER BY n.id DESC LIMIT 300",
  );
  // Provider binding snapshots are internal delivery metadata, not API response data.
  return rows.map(({ wecom_target_userid: _snapshot, wecom_target_corp_id: _corp, bot_lease: _lease, delivery_bot_id: _bot, wecom_preparing: _preparing, attempted_card, ...notice }) =>
    ({ ...notice, card: inboxCardFromPayload(attempted_card) }));
}

export async function notificationRetry(ctx: Ctx): Promise<Row> {
  const actor = requireAdmin(caller(ctx));
  const id = longParam(ctx.params.id);
  const notice = await one("SELECT id,state,deleted_task_id FROM notifications WHERE id=?", id);
  if (notice.deleted_task_id != null) throw new ApiError(409, "来源工单已删除");
  const state = str(notice.state);
  if (state !== "FAILED" && state !== "NOT_CONFIGURED") {
    throw new ApiError(409, "仅发送失败或未配置消息可以重试");
  }
  // The gateway commits reads and writes separately; only one caller may move the observed state.
  const retried = await optional(
    "UPDATE notifications SET state='PENDING',bot_lease=NULL,delivery_bot_id=NULL,send_attempts=0,attempted_at=NULL,last_error=NULL WHERE id=? AND state=? AND deleted_task_id IS NULL RETURNING id,state",
    id,
    state,
  );
  if (!retried) throw new ApiError(409, "通知状态已变化，请刷新后重试");
  await record(actor.id, "notification", id, "RETRY", { previous_state: state });
  return retried;
}

export async function auditLogs(ctx: Ctx): Promise<Row[]> {
  requireAdmin(caller(ctx));
  return list("SELECT a.*,u.username AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.id DESC LIMIT 300");
}

/** 定时任务/运维手动调度入口；不做登录校验，调用方必须已鉴权。 */
export async function dispatchNotifications(): Promise<Record<string, unknown>> {
  // With a configured bot worker the queue is split per recipient: the bot serves members who
  // opened a bot single chat (BOT_SERVABLE), this application path serves the rest that are
  // still deliverable (APP_SERVABLE AND NOT BOT_SERVABLE). Both predicates come from the same
  // exported fragments in bot-delivery.ts, so by construction they are exact complements and
  // one row can never be claimed twice — nor stranded because neither side selects it.
  const routed = botEnabled();
  if (routed && !outboundConfigured()) {
    return {
      processed: 0,
      accepted_by_api: 0,
      failed_attempts: 0,
      wecom_configured: botConfigured(),
      channel: "WECOM_BOT",
    };
  }
  let processed = 0;
  let accepted = 0;
  let failed = 0;
  await recoverExpiredNoticeClaims("app");
  for (let i = 0; i < 40; i++) {
    // 单条语句原子认领：PostgREST 每次调用即一个事务，不能依赖跨请求的行锁。
    const notice: Row | null = routed
      ? await optional(
          "UPDATE notifications SET state='SENDING',wecom_preparing=true,send_attempts=send_attempts+1," +
            "attempted_at=CURRENT_TIMESTAMP WHERE id=(SELECT n.id FROM notifications n WHERE n.state='PENDING' " +
            "AND " + appServableSql() + " AND NOT " + botServableSql() + " " +
            "ORDER BY n.id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *",
          botId(),
        )
      : await optional(
          "UPDATE notifications SET state='SENDING',wecom_preparing=true,send_attempts=send_attempts+1," +
            "attempted_at=CURRENT_TIMESTAMP WHERE id=(SELECT id FROM notifications WHERE state='PENDING' " +
            "ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *",
        );
    if (notice === null) break;
    const broadcast = notice.event_type === "INTERNAL_BROADCAST";
    let userid: string | null = null;
    if (notice.person_id !== null && notice.person_id !== undefined) {
      const person = await optional(
        "SELECT CASE WHEN " + appServableSql() + " THEN p.wecom_userid END AS wecom_userid,p.status,n.deleted_task_id FROM notifications n JOIN people p ON p.id=n.person_id WHERE n.id=?",
        notice.id,
      );
      if (person?.deleted_task_id != null) {
        await execute("UPDATE notifications SET state='CANCELLED',wecom_preparing=false WHERE id=? AND state='SENDING' AND wecom_preparing AND attempted_at=?::timestamptz AND bot_lease IS NULL", notice.id,notice.attempted_at);
        processed++;
        continue;
      }
      const current = str(person?.wecom_userid);
      if ((notice.wecom_target_corp_id == null || notice.wecom_target_corp_id === wecomCorpId()) && (!broadcast || (person?.status === "ACTIVE" && current !== null && current === str(notice.wecom_target_userid)))) {
        userid = current;
      }
    }
    const id = Number(notice.id);
    if (!outboundConfigured() || userid === null || userid.trim() === "") {
      await execute(
        "UPDATE notifications SET state='NOT_CONFIGURED',last_error=?,wecom_preparing=false WHERE id=? AND state='SENDING' AND wecom_preparing AND attempted_at=?::timestamptz AND bot_lease IS NULL",
        broadcast ? "应用发送未启用，或收件人停用、未绑定或企业微信绑定已变化" : "应用发送未启用或人员未绑定企业微信",
        id, notice.attempted_at,
      );
      processed++;
      continue;
    }
    const taskId = notice.task_id === null || notice.task_id === undefined ? null : num(notice.task_id);
    const cardTitle =
      notice.event_type === "DAILY_DIGEST_ADMIN"
        ? "SocialTask 管理员每日待办汇总"
        : notice.event_type === "DAILY_DIGEST"
          ? "SocialTask 每日待办汇总"
          : "SocialTask 任务通知";
    const textcard = broadcast ? null : buildTextCard(cardTitle, str(notice.details), taskId);
    if (textcard) {
      const staged = await stageNoticeCard(notice, userid, null, { msgtype: "textcard", textcard });
      if (staged !== "READY") {
        if (staged === "FAILED") failed++;
        processed++;
        continue;
      }
    }
    if (!await beginNoticeTransport(notice, null)) {
      processed++;
      continue;
    }
    try {
      const providerMsgid = textcard ? await sendTextCard(userid, textcard) : await sendText(userid, str(notice.details));
      await execute(
        "UPDATE notifications SET state='SENT',sent_at=CURRENT_TIMESTAMP,provider_msgid=?,last_error=NULL WHERE id=? AND state='SENDING'",
        providerMsgid,
        id,
      );
      accepted++;
    } catch (error) {
      if (error instanceof WecomRejected) {
        await execute(
          "UPDATE notifications SET state='FAILED',last_error='企业微信明确拒绝请求' WHERE id=? AND state='SENDING'",
          id,
        );
      } else {
        await execute(
          "UPDATE notifications SET state='UNKNOWN',last_error='发送结果未知，请人工核对' WHERE id=? AND state='SENDING'",
          id,
        );
      }
      failed++;
    }
    processed++;
  }
  return {
    processed,
    accepted_by_api: accepted,
    failed_attempts: failed,
    wecom_configured: outboundConfigured(),
    ...(routed ? { channel: "WECOM_APP_FALLBACK" } : {}),
  };
}
