import { randomUUID } from "node:crypto";
import { requireAdmin } from "../context";
import { execute, list, num, optional } from "../db";
import type { Ctx } from "../dispatch";
import { ApiError } from "../errors";
import { WecomApiRejection, WecomTokenUnavailable, wecomContactConfigured, wecomContactRequest, wecomCorpId } from "../wecom-client";

// Always evaluate this against the send row being read or claimed.
export const needsCustomerStop = `EXISTS (SELECT FROM customer_ticket_recipients target
  WHERE target.send_id=s.id AND target.withdrew_at IS NOT NULL AND target.delivery_state='WAITING_MEMBER')`;

class StopNoLongerNeeded extends Error {}
class StopEligibilityUnavailable extends Error {}

export async function clearUnusedCustomerStop(send: number) {
  await execute(
    `UPDATE customer_ticket_sends s SET stop_state=NULL,stop_after=NULL,stop_error=NULL
     WHERE s.id=? AND s.state IN ('WAITING','DONE','FAILED') AND s.stop_state IN ('REQUESTED','REJECTED')
       AND NOT ${needsCustomerStop}`,send,
  );
}

export async function stopCustomerSend(send: number, retry = false) {
  await clearUnusedCustomerStop(send);
  const token = randomUUID();
  const claim = await optional(
    `UPDATE customer_ticket_sends s SET stop_state='SENDING',stop_after=now()+interval '10 minutes',stop_error=NULL,stop_token=?::uuid
     FROM customer_ticket_batches b,customer_ticket_sends prior WHERE b.id=s.batch_id AND b.corp_id=? AND s.id=? AND prior.id=s.id AND s.provider_msgid IS NOT NULL
       AND s.state='WAITING' AND ${needsCustomerStop}
       AND ((s.stop_state='REQUESTED' AND s.stop_after<=now()) OR (? AND s.stop_state IN ('REJECTED','UNKNOWN')))
     RETURNING s.provider_msgid,prior.stop_state AS previous_state,prior.stop_error AS previous_error`,token,wecomCorpId(),send,retry,
  );
  if (!claim) return;
  try {
    await wecomContactRequest("externalcontact/cancel_groupmsg_send",async () => {
      // A receipt may have arrived while the worker was obtaining or refreshing its credential.
      let eligible;
      try {
        eligible = await optional(`SELECT 1 FROM customer_ticket_sends s WHERE s.id=? AND s.stop_token=?::uuid AND ${needsCustomerStop}`,send,token);
      } catch { throw new StopEligibilityUnavailable(); }
      if (!eligible) throw new StopNoLongerNeeded();
      return { msgid:claim.provider_msgid };
    });
  } catch (error) {
    if (error instanceof StopNoLongerNeeded) {
      const uncertain = claim.previous_state === "UNKNOWN";
      await execute("UPDATE customer_ticket_sends SET stop_state=?,stop_error=?,stop_token=NULL,stop_after=NULL WHERE id=? AND stop_token=?::uuid",
        uncertain ? "UNKNOWN" : null,uncertain ? claim.previous_error : null,send,token);
      return;
    }
    const unsubmitted = error instanceof WecomTokenUnavailable || error instanceof StopEligibilityUnavailable;
    const state = unsubmitted ? (claim.previous_state === "UNKNOWN" ? "UNKNOWN" : "REQUESTED") :
      error instanceof WecomApiRejection ? "REJECTED" : "UNKNOWN";
    const detail = unsubmitted ? "尚未提交停止申请，稍后重试" :
      error instanceof WecomApiRejection ? `企微拒绝停止申请（${error.code}），请核对权限与群发记录` : "停止申请结果待核实，请核对企微群发记录";
    await execute(
      "UPDATE customer_ticket_sends SET stop_state=?,stop_error=?,stop_token=NULL,stop_after=now()+interval '2 minutes' WHERE id=? AND stop_token=?::uuid",
      state,detail,send,token,
    );
    return;
  }
  // Discard any receipt cursor or lease acquired before the provider accepted the stop.
  await execute(
    `UPDATE customer_ticket_sends SET stop_state='ACCEPTED',stop_after=NULL,stop_error=NULL,stop_token=NULL,poll_token=NULL,poll_cursor='',poll_after=now()
     WHERE id=? AND stop_token=?::uuid`,send,token,
  );
}

export async function stopCustomerGroups(customerId: number) {
  if (!wecomContactConfigured()) return;
  const groups = await list(
    `SELECT s.id FROM customer_ticket_sends s JOIN customer_ticket_batches b ON b.id=s.batch_id
     JOIN customer_ticket_recipients r ON r.send_id=s.id WHERE r.customer_id=? AND b.corp_id=?
       AND s.stop_state='REQUESTED' AND s.state='WAITING' ORDER BY s.id LIMIT 4`,customerId,wecomCorpId(),
  );
  await Promise.all(groups.map(group => stopCustomerSend(num(group.id))));
}

export async function redispatchCustomerTicket(ctx: Ctx) {
  const actor = requireAdmin(ctx.user!);
  const task = Number(ctx.params.id);
  if (!Number.isSafeInteger(task) || task<1) throw new ApiError(400,"工单编号无效");
  if (!wecomContactConfigured()) throw new ApiError(503,"请先配置企业微信客户联系凭据");
  const queued = await optional("SELECT public.socialtask_redispatch_customer_ticket(?,?,?) AS id",actor.id,task,wecomCorpId());
  if (!queued?.id) throw new ApiError(409,"当前工单未取得停止后的未发送回执，或客户及工单已不允许重新派送");
  return { queued:true,task_id:task };
}
