import { execute, one, type Row } from "./db";
import { wecomCorpId } from "./wecom-client";
import { appProfileVersion, appSetting } from "./wecom-app-config";

const preparingClaim = " WHERE id=? AND state='SENDING' AND wecom_preparing AND attempted_at=?::timestamptz " +
  "AND bot_lease IS NOT DISTINCT FROM ?::uuid";

/** Cross the durable send boundary only once for this attempt, immediately before transport. */
export async function beginNoticeTransport(notice: Row, lease: string | null) {
  const changed = await execute("UPDATE notifications SET wecom_preparing=false" + preparingClaim +
    " AND deleted_task_id IS NULL", notice.id, notice.attempted_at, lease);
  return changed === 1;
}

export async function recoverExpiredNoticeClaims(scope: "app" | "all") {
  return execute(
    "UPDATE notifications SET state=CASE WHEN wecom_preparing THEN 'FAILED' ELSE 'UNKNOWN' END," +
    "last_error=CASE WHEN wecom_preparing THEN '未发送：通知准备超时，可重试' ELSE '发送结果未知，请人工核对' END," +
    "wecom_preparing=false WHERE state='SENDING' AND attempted_at < now()-interval '5 minutes'" +
    (scope === "app" ? " AND bot_lease IS NULL" : ""),
  );
}

/** Freeze the outgoing card before handing it to either WeCom transport. */
export async function stageNoticeCard(notice: Row, recipient: string, lease: string | null, card: object) {
  let state: "FAILED" | "NOT_CONFIGURED";
  try {
    const row = await one(
      "SELECT public.socialtask_stage_notice_card(?,?,?,?::uuid,?::jsonb,?::timestamptz,?::integer,?::integer) AS staged",
      notice.id, wecomCorpId(), recipient, lease, JSON.stringify(card), notice.attempted_at,
      lease ? null : Number(appSetting("WECOM_AGENT_ID")), lease ? null : appProfileVersion(),
    );
    if (row.staged === true) return "READY";
    state = "NOT_CONFIGURED";
  } catch {
    // Neither transport has received this payload, even if the staging transaction committed.
    state = "FAILED";
  }
  const error = state === "FAILED" ? "未发送：记录通知卡片失败，可重试" : "未发送：收件人、配置或通知状态已变化";
  await execute(
    "UPDATE notifications SET state=?,last_error=?,bot_lease=NULL,wecom_preparing=false" + preparingClaim,
    state, error, notice.id, notice.attempted_at, lease,
  );
  return state;
}
