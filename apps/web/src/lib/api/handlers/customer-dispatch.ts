import { requireAdmin, sha256 } from "../context";
import { bool, json, list, num, object, one, optional, required, stamp, type Row } from "../db";
import type { Ctx } from "../dispatch";
import { ApiError } from "../errors";
import { wecomContactConfigured, wecomCorpId } from "../wecom-client";
import { buildInitialSla } from "./sla";
import { prepareTicketSpec, snapshotAssetIds } from "./task";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function customerSelection(body: Row) {
  if (!Array.isArray(body.customerIds) || !body.customerIds.length || body.customerIds.length > 100 ||
      body.customerIds.some(id => typeof id !== "number" || !Number.isSafeInteger(id) || id < 1)) {
    throw new ApiError(400, "每次请选择 1 至 100 位客户");
  }
  const ids = [...new Set<number>(body.customerIds)].sort((a, b) => a - b);
  const comment = body.sourceCommentId ?? null;
  if (comment !== null && (typeof comment !== "number" || !Number.isSafeInteger(comment) || comment < 1 || ids.length !== 1)) {
    throw new ApiError(400, "评论回复工单须关联一条评论和一位客户");
  }
  return { ids, comment };
}

async function audience(ids: number[], comment: number | null) {
  const corp = wecomCorpId();
  const rows = await list(
    `SELECT c.id AS customer_id,c.nickname,c.customer_no,c.contact_allowed,c.consent_basis,c.do_not_contact,c.status,
            e.external_userid,staff.person_id,staff.userid,staff.name AS assignee_name,staff.login_active
     FROM customers c LEFT JOIN wecom_external_contacts e ON e.customer_id=c.id AND e.corp_id=? AND e.active
     LEFT JOIN LATERAL (
       SELECT p.id AS person_id,f.userid,p.name,EXISTS(SELECT FROM users u WHERE u.person_id=p.id AND u.active) AS login_active
       FROM wecom_customer_followers f JOIN people p ON p.wecom_userid=f.userid
       WHERE f.customer_id=c.id AND f.active AND public.socialtask_wecom_member_available(p,e.corp_id)
         AND NOT EXISTS(SELECT FROM people other WHERE other.id<>p.id AND other.wecom_userid=p.wecom_userid
           AND public.socialtask_wecom_member_available(other,e.corp_id))
       ORDER BY login_active DESC,(p.id=c.current_owner_id) DESC NULLS LAST,p.id LIMIT 1
     ) staff ON true WHERE c.id IN (SELECT value::bigint FROM jsonb_array_elements_text(?::jsonb)) ORDER BY c.id`,
    corp, json(ids),
  );
  if (rows.length !== ids.length) throw new ApiError(409, "所选客户已变化，请返回客户列表重新选择");
  const members = rows.map(c => {
    let issue = "";
    if (bool(c.do_not_contact) || c.status === "REFUSED" || c.status === "MERGED") issue = "已拒绝联系或档案已合并";
    else if (!c.external_userid) issue = "缺少当前企业的有效外部联系关系";
    else if (!bool(c.contact_allowed) || String(c.consent_basis ?? "").trim().length < 4) issue = "请在客户档案登记联系许可和依据";
    else if (!c.person_id) issue = "缺少可承接工单的在用跟进成员";
    return { id:num(c.customer_id), name:String(c.nickname), customerNo:String(c.customer_no), assigneeName:c.assignee_name, assigneeId:c.person_id, canSignIn:bool(c.login_active), issue };
  });
  let source: Row | null = null;
  if (comment !== null) {
    source = await optional(
      `SELECT cm.id,cm.nickname,cm.content,cm.platform_comment_id,cm.comment_url,w.id AS work_id,w.work_url,
         (SELECT t.id FROM tasks t WHERE t.customer_id=cs.customer_id AND t.source_comment_id=cm.id
           AND t.status NOT IN ('COMPLETED','STOPPED','CANCELLED') LIMIT 1) AS active_task_id
       FROM comments cm JOIN customer_sources cs ON cs.comment_id=cm.id AND cs.work_id=cm.work_id
         JOIN works w ON w.id=cm.work_id WHERE cm.id=? AND cs.customer_id=?`, comment, ids[0],
    );
    if (!source) throw new ApiError(409, "这条评论尚未关联到所选客户，请先确认客户身份");
  }
  const frozen = rows.map(c => ({
    customer_id:num(c.customer_id), external_userid:c.external_userid, person_id:c.person_id == null ? null : num(c.person_id), userid:c.userid,
  }));
  const selection = sha256(json([corp, frozen, comment, source?.work_id, source?.platform_comment_id, source?.nickname, source?.content, source?.comment_url, source?.work_url]));
  return { members, frozen, source, selection };
}

export async function previewCustomerDispatch(ctx: Ctx) {
  requireAdmin(ctx.user!);
  const {ids,comment} = customerSelection(ctx.body);
  const {members,source,selection} = await audience(ids,comment);
  return { members, source, selection, configured:wecomContactConfigured() };
}

async function batchResult(batch: string, replayed: boolean) {
  const rows = await list(
    "SELECT r.task_id,r.customer_id FROM customer_ticket_recipients r JOIN customer_ticket_sends s ON s.id=r.send_id WHERE s.batch_id=?::uuid ORDER BY r.id",
    batch,
  );
  return { batch_id:batch, replayed, created_count:rows.length, task_ids:rows.filter(r => r.task_id != null).map(r => num(r.task_id)) };
}

export async function createCustomerDispatch(ctx: Ctx) {
  const actor = requireAdmin(ctx.user!);
  const body = ctx.body;
  const {ids,comment} = customerSelection(body);
  if (typeof body.requestId !== "string" || !UUID.test(body.requestId)) throw new ApiError(400, "缺少有效的请求标识");
  if (typeof body.selection !== "string" || !/^[a-f0-9]{64}$/.test(body.selection)) throw new ApiError(400, "请先确认收件客户");
  if (typeof body.customerMessage !== "string") throw new ApiError(400, "请填写客户可见的消息");
  const message = required(body.customerMessage, "客户可见消息", 4000);
  if (Buffer.byteLength(message,"utf8") > 4000) throw new ApiError(400, "客户消息最多 4000 个 UTF-8 字节");
  const values = body.fieldValues && typeof body.fieldValues === "object" ? Object.entries(body.fieldValues).sort(([a],[b])=>a.localeCompare(b)) : body.fieldValues;
  const fingerprint = sha256(json([ids,comment,body.selection,body.title,body.description,body.deadline,body.priority ?? "NORMAL",message,body.templateKey,body.templateVersion,values]));
  const old = await optional("SELECT id,fingerprint FROM customer_ticket_batches WHERE actor_id=? AND request_id=?::uuid", actor.id,body.requestId);
  if (old) {
    if (old.fingerprint !== fingerprint) throw new ApiError(409, "此请求已用于其他工单内容");
    return batchResult(String(old.id), true);
  }
  if (!wecomContactConfigured()) throw new ApiError(503, "请先配置企业微信客户联系凭据并启用企业微信");
  const recipients = await audience(ids,comment);
  if (body.selection !== recipients.selection || recipients.members.some(m => m.issue)) {
    throw new ApiError(409, "客户身份、联系许可或跟进人已变化，请重新核对收件客户");
  }
  const spec = await prepareTicketSpec(body);
  const now = new Date();
  const sla = await buildInitialSla("SERVICE_TICKET", spec.priority, now, spec.slaPolicy);
  const remind = spec.due.getTime() - 30 * 60000;
  const source = recipients.source;
  const expectedSource = source ? { id:source.id, nickname:source.nickname, content:source.content, platform_comment_id:source.platform_comment_id,
    comment_url:source.comment_url, work_id:source.work_id, work_url:source.work_url } : null;
  const fields = { expected_source:expectedSource, title:spec.title, priority:spec.priority, payload:spec.payload, due:stamp(spec.due), started:stamp(now),
    first:stamp(new Date(remind <= now.getTime() ? now.getTime()+60000 : remind)) };
  const created = object((await one(
    "SELECT public.socialtask_customer_ticket_batch(?,?::uuid,?,?,?::jsonb,?::jsonb,?::jsonb,?::jsonb,?,?) AS result",
    actor.id,body.requestId,fingerprint,wecomCorpId(),json(fields),json(sla),
    json(spec.snapshot ? snapshotAssetIds(spec.snapshot.values) : []),json(recipients.frozen),comment,message,
  )).result);
  if (created.code === "FORBIDDEN") throw new ApiError(403,"当前账号无权派单");
  if (created.code === "OPEN_COMMENT") throw new ApiError(409,`这条评论已有不同内容的待处理工单 #${created.task_id}，请先查看已有工单`);
  if (created.code === "SOURCE") throw new ApiError(409,"原评论内容或所属客户已变化，请重新核对");
  if (created.code === "CONFLICT") throw new ApiError(409,"此请求已用于其他工单内容");
  if (!["CREATED","REPLAY","EXISTS"].includes(String(created.code))) throw new ApiError(409,"客户、评论关联或 SLA 策略已变化，请重新核对");
  return batchResult(String(created.batch_id),created.code !== "CREATED");
}
