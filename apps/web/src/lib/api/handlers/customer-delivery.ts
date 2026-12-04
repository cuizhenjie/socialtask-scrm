import { randomUUID } from "node:crypto";
import { requireAdmin } from "../context";
import { execute, json, list, num, optional, type Row } from "../db";
import type { Ctx } from "../dispatch";
import { ApiError } from "../errors";
import { WecomApiRejection, WecomTokenUnavailable, wecomContactConfigured, wecomContactRequest, wecomCorpId } from "../wecom-client";
import { clearUnusedCustomerStop, stopCustomerSend } from "./customer-delivery-stop";

async function stopSending(send: number, state: "FAILED" | "UNKNOWN", reason: string) {
  await execute(
    `WITH changed AS (UPDATE customer_ticket_sends SET state=?,
       stop_state=CASE WHEN stop_state='REQUESTED' AND ?='UNKNOWN' THEN 'UNKNOWN' END,
       stop_error=CASE WHEN stop_state='REQUESTED' AND ?='UNKNOWN' THEN '无企微群发编号，请在企微群发记录中核实并停止' END
       WHERE id=? AND state='SENDING' RETURNING id)
     UPDATE customer_ticket_recipients SET delivery_state=?,detail=? WHERE send_id IN (SELECT id FROM changed) AND delivery_state='QUEUED'`,
    state,state,state,send,state,reason,
  );
}

class EmptyAudience extends Error {}
class RecipientLookupFailed extends Error {}

async function claimRecipients(send: number, claimed: Row) {
  // A cancelled ticket, opt-out or different live identity must never expand the frozen audience.
  await execute(
    `UPDATE customer_ticket_recipients r SET delivery_state='BLOCKED',detail='工单、联系许可或跟进关系已变化'
     WHERE r.send_id=? AND r.delivery_state='QUEUED' AND (r.withdrew_at IS NOT NULL OR NOT EXISTS (
       SELECT FROM tasks t JOIN customers c ON c.id=t.customer_id
         JOIN wecom_external_contacts e ON e.customer_id=c.id JOIN wecom_customer_followers f ON f.customer_id=c.id
         JOIN people p ON p.id=t.assignee_id
       WHERE t.id=r.task_id AND t.status IN ('PENDING','REWORK') AND c.id=r.customer_id AND p.id=r.person_id
         AND c.contact_allowed AND NOT c.do_not_contact AND c.status NOT IN ('REFUSED','MERGED')
         AND length(btrim(coalesce(c.consent_basis,'')))>=4 AND e.corp_id=? AND e.active AND e.external_userid=r.external_userid
         AND f.active AND f.userid=? AND p.wecom_userid=f.userid AND public.socialtask_wecom_member_available(p,e.corp_id)
         AND NOT EXISTS(SELECT FROM people other WHERE other.id<>p.id AND other.wecom_userid=p.wecom_userid
           AND public.socialtask_wecom_member_available(other,e.corp_id))
     ))`,send,claimed.corp_id,claimed.sender_userid,
  );
  return (await list(
    `UPDATE customer_ticket_recipients SET attempt_started=true WHERE send_id=? AND delivery_state='QUEUED'
       AND withdrew_at IS NULL RETURNING id,external_userid`,send,
  )).sort((a,b) => num(a.id)-num(b.id)).map(row => String(row.external_userid));
}

async function submitGroup(send: number) {
  const claimed = await optional(
    `UPDATE customer_ticket_sends s SET state='SENDING',claimed_at=now() FROM customer_ticket_batches b
     WHERE s.batch_id=b.id AND b.corp_id=? AND s.id=? AND s.state='QUEUED' AND (s.poll_after IS NULL OR s.poll_after<=now())
     RETURNING s.sender_userid,b.customer_message,b.corp_id`,wecomCorpId(),send,
  );
  if (!claimed) return;
  let result: Row;
  let targets: string[] = [];
  try {
    // Resolve the credential first. Check live permissions again immediately before each protected request.
    result = await wecomContactRequest("externalcontact/add_msg_template",async () => {
      try { targets = await claimRecipients(send,claimed); }
      catch { throw new RecipientLookupFailed(); }
      if (!targets.length) throw new EmptyAudience();
      return {chat_type:"single",sender:claimed.sender_userid,external_userid:targets,allow_select:false,text:{content:claimed.customer_message}};
    });
  } catch (error) {
    if (error instanceof EmptyAudience) {
      await execute("UPDATE customer_ticket_sends SET state='DONE',stop_state=NULL,stop_after=NULL WHERE id=? AND state='SENDING'",send);
      return;
    }
    if (error instanceof WecomTokenUnavailable || error instanceof RecipientLookupFailed) {
      const cause = error instanceof RecipientLookupFailed ? "收件客户核对失败" :
        error.providerCode === null ? "取凭据失败，请检查网络和凭据" : `取凭据失败，企微错误码 ${error.providerCode}`;
      await execute(
        `WITH unsent AS (UPDATE customer_ticket_sends SET state='QUEUED',claimed_at=NULL,poll_after=now()+interval '2 minutes',
           stop_state=NULL,stop_after=NULL,poll_error=? WHERE id=? AND state='SENDING' RETURNING id)
         UPDATE customer_ticket_recipients SET attempt_started=false,delivery_state=CASE WHEN withdrew_at IS NULL THEN 'QUEUED' ELSE 'BLOCKED' END,
           detail=CASE WHEN withdrew_at IS NOT NULL THEN '客户已撤回联系许可' END WHERE send_id IN (SELECT id FROM unsent) AND delivery_state='QUEUED'`,
        `尚未提交企微，${cause}，2 分钟后重试`,send,
      );
    } else if (error instanceof WecomApiRejection) {
      await stopSending(send,"FAILED",`企微拒绝创建群发（${error.code}）`);
    } else {
      await stopSending(send,"UNKNOWN","企微创建结果待核实，请在群发记录中查证");
    }
    return;
  }
  const failed = result.fail_list ?? [];
  if (!Array.isArray(failed) || failed.some(id => typeof id !== "string") ||
      ((typeof result.msgid !== "string" || !result.msgid.trim()) && !targets.every(id => failed.includes(id)))) {
    await stopSending(send,"UNKNOWN","企微返回了无法核对的群发结果");
    return;
  }
  const allFailed = targets.every(id => failed.includes(id));
  await execute(
    `WITH accepted AS (
       UPDATE customer_ticket_sends SET state=?,provider_msgid=?,poll_after=now(),poll_error=NULL,
         stop_state=CASE WHEN stop_state='UNKNOWN' THEN 'REQUESTED' ELSE stop_state END,stop_after=now(),stop_error=NULL
       WHERE id=? AND state IN ('SENDING','UNKNOWN') AND provider_msgid IS NULL RETURNING id
     ) UPDATE customer_ticket_recipients r SET
       delivery_state=CASE WHEN r.external_userid IN (SELECT value FROM jsonb_array_elements_text(?::jsonb)) THEN 'FAILED' ELSE 'WAITING_MEMBER' END,
       detail=CASE WHEN r.external_userid IN (SELECT value FROM jsonb_array_elements_text(?::jsonb)) THEN '企微未接受此客户' END
     WHERE r.send_id IN (SELECT id FROM accepted) AND r.delivery_state IN ('QUEUED','UNKNOWN')
       AND r.external_userid IN (SELECT value FROM jsonb_array_elements_text(?::jsonb))`,
    allFailed ? "DONE" : "WAITING",result.msgid ?? null,send,json(failed),json(failed),json(targets),
  );
  await stopCustomerSend(send);
}

async function pollReceipt(send: number, force: boolean) {
  const token = randomUUID();
  const claim = await optional(
    `UPDATE customer_ticket_sends s SET poll_after=now()+interval '2 minutes',poll_token=?::uuid FROM customer_ticket_batches b
     WHERE s.batch_id=b.id AND b.corp_id=? AND s.id=? AND s.state='WAITING'
       AND (s.poll_after<=now() OR (? AND s.poll_token IS NULL)) RETURNING s.provider_msgid,s.sender_userid,s.poll_cursor,s.stop_state`,
    token,wecomCorpId(),send,force,
  );
  if (!claim) return;
  let next = "";
  try {
    const result = await wecomContactRequest("externalcontact/get_groupmsg_send_result",{
      msgid:claim.provider_msgid, userid:claim.sender_userid, limit:100, ...(claim.poll_cursor ? {cursor:claim.poll_cursor} : {}),
    });
    next = typeof result.next_cursor === "string" ? result.next_cursor : "";
    if (!Array.isArray(result.send_list) || (next && next === claim.poll_cursor)) throw new Error("invalid receipt page");
    const updates = result.send_list.flatMap((item: unknown) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Row;
      if (row.userid !== claim.sender_userid || typeof row.external_userid !== "string" || typeof row.status !== "number") return [];
      if (![1,2,3].includes(row.status) && !(row.status===0 && claim.stop_state==="ACCEPTED")) return [];
      const seconds = Number(row.send_time);
      const time = Number.isSafeInteger(seconds) && seconds > 0 && seconds < 253402300800 && Number(row.status) === 1
        ? new Date(seconds*1000).toISOString() : null;
      return [{ external_userid:row.external_userid, status:Number(row.status), sent_at:time }];
    });
    await execute(
      `UPDATE customer_ticket_recipients r SET delivery_state=CASE x.status WHEN 0 THEN 'BLOCKED' WHEN 1 THEN 'SENT' ELSE 'FAILED' END,
        detail=CASE x.status WHEN 0 THEN '企微已受理整组停止，该客户回执为未发送' WHEN 2 THEN '已不是成员的客户' WHEN 3 THEN '客户已接收其他群发' END,
        can_redispatch=(x.status=0 AND r.withdrew_at IS NULL),sent_at=x.sent_at
       FROM jsonb_to_recordset(?::jsonb) x(external_userid text,status int,sent_at timestamptz)
       WHERE r.send_id=? AND r.external_userid=x.external_userid AND r.delivery_state='WAITING_MEMBER'
         AND EXISTS(SELECT FROM customer_ticket_sends s WHERE s.id=r.send_id AND s.poll_token=?::uuid)`,
      json(updates),send,token,
    );
  } catch (error) {
    const message = error instanceof WecomApiRejection ? `企微回执查询失败（${error.code}）` : "企微回执尚未取回";
    await execute(
      "UPDATE customer_ticket_sends SET poll_token=NULL,poll_error=?,poll_after=now()+interval '5 minutes',poll_cursor='' WHERE id=? AND poll_token=?::uuid",
      message,send,token,
    );
    return;
  }
  await execute(
    `UPDATE customer_ticket_sends s SET poll_token=NULL,poll_cursor=?,poll_error=NULL,
       state=CASE WHEN EXISTS(SELECT FROM customer_ticket_recipients r WHERE r.send_id=s.id AND r.delivery_state='WAITING_MEMBER') THEN 'WAITING' ELSE 'DONE' END,
       poll_after=CASE WHEN ? THEN now() ELSE now()+interval '5 minutes' END
     WHERE s.id=? AND s.poll_token=?::uuid`,next,Boolean(next),send,token,
  );
  await clearUnusedCustomerStop(send);
}

export async function dispatchCustomerTickets() {
  if (!wecomContactConfigured()) return { configured:false };
  // A dead process may have transmitted the request before losing its response.
  await execute(
    `WITH stale AS (UPDATE customer_ticket_sends SET state='UNKNOWN',
       stop_state=CASE WHEN stop_state='REQUESTED' THEN 'UNKNOWN' END,
       stop_error=CASE WHEN stop_state='REQUESTED' THEN '无企微群发编号，请在企微群发记录中核实并停止' END
       WHERE state='SENDING' AND claimed_at<now()-interval '10 minutes' RETURNING id)
     UPDATE customer_ticket_recipients SET delivery_state='UNKNOWN',detail='发送中断，请在企微群发记录中查证'
     WHERE send_id IN (SELECT id FROM stale) AND delivery_state='QUEUED'`,
  );
  await execute(
    "UPDATE customer_ticket_sends SET stop_state='UNKNOWN',stop_token=NULL,stop_error='停止申请中断，请核对企微群发记录' WHERE stop_state='SENDING' AND stop_after<=now()",
  );
  const due = await list(
    `SELECT s.id,s.state,s.stop_state,s.stop_state='REQUESTED' AND s.stop_after<=now() AS stop_due
     FROM customer_ticket_sends s JOIN customer_ticket_batches b ON b.id=s.batch_id
     WHERE b.corp_id=? AND s.state IN ('QUEUED','WAITING')
       AND (s.poll_after IS NULL OR s.poll_after<=now() OR (s.stop_state='REQUESTED' AND s.stop_after<=now()))
     ORDER BY (s.stop_state='REQUESTED') DESC NULLS LAST,COALESCE(s.poll_after,b.created_at),s.id LIMIT 12`,wecomCorpId(),
  );
  for (const group of due) {
    if (group.state === "QUEUED") await submitGroup(num(group.id));
    else {
      if (group.stop_due) await stopCustomerSend(num(group.id));
      await pollReceipt(num(group.id),false);
    }
  }
  return { checked:due.length };
}

export async function syncCustomerTicketDelivery(ctx: Ctx) {
  requireAdmin(ctx.user!);
  const id = Number(ctx.params.id);
  if (!Number.isSafeInteger(id) || id<1) throw new ApiError(400,"工单编号无效");
  if (!wecomContactConfigured()) throw new ApiError(503,"请先配置企业微信客户联系凭据");
  const group = await optional(
    `SELECT s.id,s.state,s.stop_state FROM customer_ticket_recipients r JOIN customer_ticket_sends s ON s.id=r.send_id
     JOIN customer_ticket_batches b ON b.id=s.batch_id WHERE r.task_id=? AND b.corp_id=?`,id,wecomCorpId(),
  );
  if (!group) throw new ApiError(404,"这张工单没有当前企业的客户投递记录");
  if (group.state === "QUEUED") await submitGroup(num(group.id));
  else if (group.state === "WAITING") {
    if (group.stop_state === "REQUESTED" || ctx.body.retryStop === true) await stopCustomerSend(num(group.id),ctx.body.retryStop === true);
    await pollReceipt(num(group.id),true);
  }
  return { updated:true };
}
