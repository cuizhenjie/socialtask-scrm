import { listPage } from "../list-page";
import { wecomCorpId } from "../wecom-client";
import { randomUUID } from "node:crypto";
import { bool, execute, insert, list, num, one, optional, required, str, type Row } from "../db";
import { ApiError } from "../errors";
import { isAdmin, requireAdmin, type RequestUser } from "../context";
import type { Ctx } from "../dispatch";
import { dispatchContactRound, notifyTask } from "./task";
import { stopCustomerGroups } from "./customer-delivery-stop";

function caller(ctx: Ctx): RequestUser {
  if (!ctx.user) throw new ApiError(401, "请先登录");
  return ctx.user;
}

function flag(value: unknown): boolean {
  return value === true;
}

function optionalText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function optionalLong(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new ApiError(400, "参数有误");
  return parsed;
}

function requiredLong(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new ApiError(400, "编号格式错误");
  return parsed;
}

function pathId(value: string): number {
  return requiredLong(value);
}

function trustedDouyinHost(host: string): boolean {
  return (
    host === "douyin.com" ||
    host.endsWith(".douyin.com") ||
    host === "iesdouyin.com" ||
    host.endsWith(".iesdouyin.com")
  );
}

function canonicalProfileDouyin(input: string): string {
  try {
    const url = new URL(input.trim());
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      !trustedDouyinHost(host) ||
      url.username !== "" ||
      url.password !== "" ||
      !url.pathname ||
      url.pathname === "/"
    ) {
      throw new Error("invalid");
    }
    return `https://${host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    throw new ApiError(400, "需要人工核验且为 HTTPS 的抖音账号主页");
  }
}

function businessDate(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}${value("month")}${value("day")}`;
}

function businessNumber(prefix: string): string {
  return prefix + businessDate() + randomUUID().slice(0, 10).replace(/-/g, "").toUpperCase();
}

function futureDeadline(value: unknown): Date {
  const text = typeof value === "string" ? value.trim() : "";
  const time = new Date(text);
  if (!text || Number.isNaN(time.getTime()) || time.getTime() < Date.now() - 30_000) {
    throw new ApiError(400, "截止时间应为未来的 ISO-8601 UTC 时间，例如 2026-11-25T10:00:00Z");
  }
  return time;
}

function requirePermission(allowed: boolean, doNotContact: boolean, basis: string | null): void {
  if (!allowed || doNotContact || basis === null || basis.trim().length < 4) {
    throw new ApiError(400, "客户联系许可不足或已经拒绝联系");
  }
}

async function audit(actorId: number, entity: string, entityId: number, action: string, after: unknown, before: unknown = null): Promise<void> {
  await execute(
    "INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,before_json,after_json) VALUES(?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb))",
    actorId,
    entity,
    String(entityId),
    action,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
  );
}

export async function customerList(ctx: Ctx): Promise<Row[]> {
  requireAdmin(caller(ctx));
  const q = ctx.query.get("q");
  const status = ctx.query.get("status");
  const segmentId = optionalLong(ctx.query.get("segmentId"));
  const tagId = optionalLong(ctx.query.get("tagId"));
  // Select the page first; costly per-customer enrichment must not run over the
  // full matching directory. Keep the exact-count/numbered-page API unchanged.
  let sql = "SELECT c.id,c.segment_id,count(*) OVER() AS total_count,e.external_userid,e.name AS wecom_name,e.active AS wecom_active, "
    + "e.customer_id AS contact_customer_id,e.corp_id AS contact_corp_id "
    + "FROM customers c LEFT JOIN wecom_external_contacts e ON e.customer_id=c.id AND e.corp_id=? WHERE 1=1";
  const args: unknown[] = [wecomCorpId()];
  const source = ctx.query.get("source");
  if (source === "wecom") sql += " AND e.active=TRUE";
  if (source === "archived") sql += " AND e.active=FALSE";
  if (source === "local") sql += " AND e.customer_id IS NULL";
  if (q !== null && q.trim() !== "") {
    sql += " AND (c.customer_no ILIKE ? OR c.nickname ILIKE ? OR e.external_userid ILIKE ? OR e.name ILIKE ?"
      + " OR EXISTS(SELECT 1 FROM customer_channel_profiles cp WHERE cp.customer_id=c.id AND (cp.external_uid ILIKE ? OR cp.nickname ILIKE ?))"
      + " OR EXISTS(SELECT 1 FROM customer_channel_profile_history h WHERE h.customer_id=c.id AND (h.external_uid ILIKE ? OR h.nickname ILIKE ?)))";
    const pattern = `%${q.trim()}%`;
    args.push(pattern,pattern,pattern,pattern,pattern,pattern,pattern,pattern);
  }
  if (status !== null && status.trim() !== "") {
    sql += " AND c.status=?";
    args.push(status);
  }
  if (segmentId !== null) {
    sql += " AND c.segment_id=?";
    args.push(segmentId);
  }
  if (tagId !== null) {
    sql += " AND EXISTS(SELECT 1 FROM customer_tag_links l WHERE l.customer_id=c.id AND l.tag_id=?)";
    args.push(tagId);
  }
  const page = `WITH selected AS MATERIALIZED (${sql} ORDER BY c.id DESC LIMIT ? OFFSET ?)
    SELECT detail.*,
      c.total_count,g.name AS segment_name,c.external_userid,c.wecom_name,c.wecom_active,
      (SELECT COUNT(*) FROM customer_sources s WHERE s.customer_id=c.id) AS source_count,
      (SELECT string_agg(t.name, ',' ORDER BY t.name) FROM customer_tag_links l JOIN customer_tags t ON t.id=l.tag_id WHERE l.customer_id=c.id) AS tag_names,
      (SELECT string_agg(l.tag_id::text, ',' ORDER BY l.tag_id) FROM customer_tag_links l WHERE l.customer_id=c.id) AS tag_ids,
      (SELECT string_agg(coalesce(p.name,f.userid),'、' ORDER BY f.userid)
        FROM wecom_customer_followers f LEFT JOIN people p ON p.wecom_userid=f.userid AND p.wecom_directory_corp=c.contact_corp_id
        WHERE f.customer_id=c.contact_customer_id AND f.active) AS follower_names
    FROM selected c JOIN customers detail ON detail.id=c.id LEFT JOIN customer_segments g ON g.id=c.segment_id ORDER BY c.id DESC`;
  return list(page, ...args, ...listPage(ctx.query));
}

export async function customerSegments(ctx: Ctx): Promise<Row[]> {
  requireAdmin(caller(ctx));
  return list(
    "SELECT s.*,(SELECT COUNT(*) FROM customers c WHERE c.segment_id=s.id) AS customer_count FROM customer_segments s ORDER BY s.id",
  );
}

export async function addSegment(ctx: Ctx): Promise<Row> {
  const user = requireAdmin(caller(ctx));
  const name = required(ctx.body.name, "客户分组", 100);
  const description = optionalText(ctx.body.description);
  const segmentId = await insert(
    "INSERT INTO customer_segments(name,description) VALUES(?,?)",
    name,
    description === null ? "" : description.trim(),
  );
  await audit(user.id, "customer_segment", segmentId, "CREATE", { name });
  return one("SELECT * FROM customer_segments WHERE id=?", segmentId);
}

export async function customerTags(ctx: Ctx): Promise<Row[]> {
  requireAdmin(caller(ctx));
  return list(
    "SELECT t.*,(SELECT COUNT(*) FROM customer_tag_links l WHERE l.tag_id=t.id) AS customer_count FROM customer_tags t ORDER BY t.id",
  );
}

export async function addTag(ctx: Ctx): Promise<Row> {
  const user = requireAdmin(caller(ctx));
  const name = required(ctx.body.name, "客户标签", 60);
  const tagId = await insert("INSERT INTO customer_tags(name) VALUES(?)", name);
  await audit(user.id, "customer_tag", tagId, "CREATE", { name });
  return one("SELECT * FROM customer_tags WHERE id=?", tagId);
}

function positiveIds(raw: unknown, max: number, name: string): number[] {
  const ids = Array.isArray(raw) ? raw.map(value => typeof value === "string" && /^[0-9]+$/.test(value.trim()) ? Number(value) : value) : null;
  if (!ids || ids.length > max || ids.some(value => typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) || new Set(ids).size !== ids.length) {
    throw new ApiError(400, `${name}最多支持 ${max} 个不同的有效编号`);
  }
  return ids;
}

async function classify(ctx: Ctx, customerIds: number[], replaceTags: boolean) {
  const actor = requireAdmin(caller(ctx));
  const segment = optionalLong(ctx.body.segmentId);
  const tags = positiveIds(ctx.body.tagIds, 30, "客户标签");
  if (!customerIds.length || (segment == null && (replaceTags || !tags.length))) throw new ApiError(400, "请选择客户和要设置的分组或标签");
  const row = await one("SELECT public.socialtask_classify_customers(?::jsonb,?,?::jsonb,?,?) AS outcome",
    JSON.stringify(customerIds), segment, JSON.stringify(tags), replaceTags, actor.id);
  if (row.outcome === "CUSTOMER") throw new ApiError(409, "所选客户中有档案已合并或已不存在");
  if (row.outcome !== "OK") throw new ApiError(400, "分组或标签无效，单客最多可有 30 个标签");
}

export async function classifyCustomer(ctx: Ctx): Promise<Row> {
  const customerId = pathId(ctx.params.id);
  await classify(ctx, [customerId], true);
  return customerDetail(ctx, customerId);
}

export async function classifySelectedCustomers(ctx: Ctx) {
  requireAdmin(caller(ctx));
  const customerIds = positiveIds(ctx.body.customerIds, 500, "所选客户");
  await classify(ctx, customerIds, false);
  return { count: customerIds.length };
}

function profileText(value: unknown, max: number) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > max) throw new ApiError(400, "画像字段格式或长度无效");
  return value.trim() || null;
}

function channelUid(value: unknown) {
  return profileText(typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? String(value) : value,160);
}

function profileLink(value: unknown, douyin = false) {
  const input = profileText(value, 2048);
  if (!input) return null;
  if (douyin) return canonicalProfileDouyin(input);
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error();
    return url.href;
  } catch { throw new ApiError(400, "请输入有效的 HTTPS 链接"); }
}

export async function updateChannelProfile(ctx: Ctx) {
  const user = requireAdmin(caller(ctx));
  const customerId = pathId(ctx.params.id);
  const platform = ctx.params.platform;
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(platform)) throw new ApiError(400, "渠道标识格式无效");
  const {externalUid,nickname,avatarUrl,profileUrl} = ctx.body;
  const result = await one("SELECT public.socialtask_save_customer_profile(?,?,?,?,?,?,?) AS outcome", customerId, platform,
    channelUid(externalUid), profileText(nickname,160), profileLink(avatarUrl), profileLink(profileUrl, platform === "douyin"), user.id);
  if (result.outcome === "NOT_FOUND") throw new ApiError(404, "客户不存在");
  if (result.outcome !== "OK") throw new ApiError(409, "客户已合并，或该渠道身份已属于其他客户");
  return customerDetail(ctx, customerId);
}

export async function createCustomer(ctx: Ctx): Promise<Row> {
  const user = requireAdmin(caller(ctx));
  const body = ctx.body;
  const nickname = required(body.nickname, "客户昵称", 160);
  const contactAllowed = flag(body.contactAllowed);
  const consentBasis = profileText(body.consentBasis,500);
  if (contactAllowed) requirePermission(true, false, consentBasis);
  const result = await one("SELECT public.socialtask_record_customer(?,?,?,?,?,?,?,?,?) AS id",
    businessNumber("C"),nickname,contactAllowed,consentBasis,channelUid(body.externalUid),profileLink(body.profileUrl,true),
    optionalLong(body.sourceWorkId),optionalLong(body.sourceCommentId),user.id);
  const customerId = Number(result.id);
  if (customerId === -1) throw new ApiError(404, "来源作品或评论不存在");
  if (customerId === -2) throw new ApiError(409, "原始评论不属于指定作品");
  if (customerId === -3) throw new ApiError(409, "身份信息指向不同客户，请人工核验");
  if (customerId === -4) throw new ApiError(409, "客户档案刚刚合并，请刷新后再试");
  return customerDetail(ctx, customerId);
}

/** 管理员人工核验客户身份；冲突状态必须先合并再核验。 */
export async function verifyCustomer(ctx: Ctx): Promise<Row> {
  const user = requireAdmin(caller(ctx));
  const customerId = pathId(ctx.params.id);
  const target = String(ctx.body.identityStatus ?? "VERIFIED");
  if (!["VERIFIED", "CONFLICT", "PENDING"].includes(target)) throw new ApiError(400, "身份核验状态不合法");
  const customer = await one("SELECT * FROM customers WHERE id=? FOR UPDATE", customerId);
  if (str(customer.status) === "MERGED") throw new ApiError(409, "已合并客户不能单独核验");
  const reason = optionalText(ctx.body.reason);
  if (target === "CONFLICT" && (reason === null || reason.trim().length < 4)) {
    throw new ApiError(400, "标记冲突时必须说明原因");
  }
  // 核验依据会写入审计记录：页面是必填，接口同样要求，避免绕过页面留下没有依据的「已核验」。
  if (target === "VERIFIED" && (reason === null || !reason.trim())) {
    throw new ApiError(400, "核验身份时必须填写核验依据");
  }
  if (target === "VERIFIED") {
    const identity = await optional("SELECT id FROM customer_identities WHERE customer_id=? LIMIT 1", customerId);
    if (!identity) throw new ApiError(400, "客户尚未录入 UID 或主页，无法核验身份");
  }
  await execute("UPDATE customers SET identity_status=? WHERE id=?", target, customerId);
  if (target === "VERIFIED") {
    await execute(
      "UPDATE customer_identities SET verified=TRUE,verification_source='MANUAL',verified_at=CURRENT_TIMESTAMP,verified_by=? WHERE customer_id=?",
      user.id,
      customerId,
    );
  }
  await execute(
    "INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,before_json,after_json) VALUES(?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb))",
    user.id,
    "customer",
    String(customerId),
    "VERIFY_IDENTITY",
    JSON.stringify({ identity_status: customer.identity_status }),
    JSON.stringify({ identity_status: target, reason: reason ?? "" }),
  );
  return customerDetail(ctx, customerId);
}

/** 客户合并：迁移来源、轮次、任务、标签与身份，并保留合并审计。 */
export async function mergeCustomer(ctx: Ctx): Promise<Row> {
  const user = requireAdmin(caller(ctx));
  const sourceId = pathId(ctx.params.id);
  const targetId = requiredLong(ctx.body.targetCustomerId);
  const reason = required(ctx.body.reason, "合并原因", 500);
  // 合并到自己时直接说明；否则带企微联系人的客户会先命中下面的冲突提示，让人误以为是企微身份的问题。
  if (targetId === sourceId) throw new ApiError(400, "合并目标不能是同一个客户");
  // 企微外部联系人每个客户只有一条当前记录（customer_id 唯一）：双方都已有企微身份时合并必然冲突，先说明原因。
  const bothWecom = await optional(
    "SELECT 1 FROM wecom_external_contacts s JOIN wecom_external_contacts t ON t.customer_id=? WHERE s.customer_id=? LIMIT 1",
    targetId,
    sourceId,
  );
  if (bothWecom) {
    throw new ApiError(409, "两个客户都已有企微外部联系人，同一客户只能保留一条企微联系人记录，暂不能直接合并");
  }
  const result = await one(
    "SELECT public.socialtask_customer_merge(?,?,?,?) AS result",
    sourceId,
    targetId,
    user.id,
    reason,
  );
  const code = str(result.result) ?? "";
  if (code === "NOT_FOUND") throw new ApiError(404, "客户不存在");
  if (code === "INVALID_TARGET") throw new ApiError(400, "目标客户不合法");
  if (code === "ALREADY_MERGED") throw new ApiError(409, "该客户已经合并");
  if (code !== "OK") throw new ApiError(409, "客户合并失败，请刷新后重试");
  return customerDetail(ctx, targetId);
}

/** 回访工作台：聚合次日回访轮次、执行人、截止时间与最近一次联系结果。 */
export async function followupList(ctx: Ctx): Promise<Row[]> {
  requireAdmin(caller(ctx));
  const q = ctx.query.get("q");
  const state = ctx.query.get("state");
  let sql =
    "SELECT c.id,c.customer_no,c.nickname,c.status,c.contact_allowed,c.do_not_contact,c.identity_status,"
    + "r.id AS round_id,r.status AS round_status,r.eligibility_date,"
    + "t.id AS task_id,t.task_no,t.status AS task_status,t.assignee_id,p.name AS assignee_name,t.due_at,"
    + "(SELECT COUNT(*) FROM contact_attempts a WHERE a.round_id=r.id AND a.task_id IS NOT DISTINCT FROM t.id) AS attempt_count,"
    + "(SELECT a.reply_status FROM contact_attempts a WHERE a.round_id=r.id AND a.task_id IS NOT DISTINCT FROM t.id ORDER BY a.id DESC LIMIT 1) AS latest_reply "
    + "FROM customers c JOIN contact_rounds r ON r.customer_id=c.id AND r.round_no=2 "
    + "LEFT JOIN tasks t ON t.round_id=r.id AND t.type='FOLLOWUP' LEFT JOIN people p ON p.id=t.assignee_id "
    + "WHERE c.status<>'MERGED'";
  const args: unknown[] = [];
  if (q !== null && q.trim() !== "") {
    sql += " AND (c.customer_no LIKE ? OR c.nickname LIKE ?)";
    const pattern = `%${q.trim()}%`;
    args.push(pattern, pattern);
  }
  if (state !== null && state.trim() !== "") {
    if (state === "PENDING") sql += " AND ((t.id IS NULL AND r.status='ACTIVE') OR t.status IN ('PENDING','REWORK'))";
    else if (state === "SUBMITTED") sql += " AND t.status='SUBMITTED'";
    else if (state === "DONE") sql += " AND t.status='COMPLETED'";
    else if (state === "BLOCKED") sql += " AND (c.do_not_contact=TRUE OR c.status IN ('REFUSED','RESPONDED'))";
    else throw new ApiError(400, "回访筛选值不合法");
  }
  sql += " ORDER BY COALESCE(r.eligibility_date, CURRENT_DATE) ASC,r.id DESC LIMIT 500";
  return list(sql, ...args);
}

export async function customerDetail(ctx: Ctx, customerId: number): Promise<Row> {
  const user = caller(ctx);
  const customer = await one("SELECT * FROM customers WHERE id=?", customerId);
  if (!isAdmin(user)) {
    if (user.personId === null) throw new ApiError(403, "无客户访问权限");
    const assigned = await optional(
      "SELECT id FROM tasks WHERE customer_id=? AND assignee_id=? LIMIT 1",
      customerId,
      user.personId,
    );
    if (!assigned) throw new ApiError(403, "无权访问未分派客户");
  }
  const result: Row = { ...customer, can_manage_kf: user.role === "admin" };
  if (isAdmin(user)) {
    const segment = await optional("SELECT name FROM customer_segments WHERE id=?", customer.segment_id);
    result.segment_name = segment === null ? "未分组" : str(segment.name) ?? "未分组";
    const tags = await list(
      "SELECT t.id,t.name FROM customer_tag_links l JOIN customer_tags t ON t.id=l.tag_id WHERE l.customer_id=? ORDER BY t.name",
      customerId,
    );
    result.tags = tags;
    result.tag_ids = tags.map((tag) => num(tag.id));
    result.channel_profiles = await list("SELECT platform,external_uid,nickname,avatar_url,profile_url FROM customer_channel_profiles WHERE customer_id=? ORDER BY platform", customerId);
    result.channel_profile_history = await list("SELECT source_customer_id,platform,external_uid,nickname,avatar_url,profile_url,recorded_at FROM customer_channel_profile_history WHERE customer_id=? ORDER BY recorded_at DESC,id DESC",customerId);
    result.wecom_contact = await optional("SELECT external_userid,name,avatar_url,company,active FROM wecom_external_contacts WHERE customer_id=? AND corp_id=?", customerId, wecomCorpId());
    result.wecom_followers = result.wecom_contact ? await list(
      "SELECT f.userid,f.remark,f.active,p.id AS person_id,p.name FROM wecom_customer_followers f LEFT JOIN people p ON p.wecom_userid=f.userid AND p.wecom_directory_corp=? WHERE f.customer_id=? ORDER BY f.active DESC,f.userid", wecomCorpId(),customerId) : [];
    result.identities = await list(
      "SELECT id,platform,identity_kind,verified,verification_source,verified_at,created_at FROM customer_identities WHERE customer_id=? ORDER BY id",
      customerId,
    );
    result.owner = customer.current_owner_id === null || customer.current_owner_id === undefined
      ? null
      : await optional("SELECT id,name,person_no FROM people WHERE id=?", customer.current_owner_id);
    result.merged_from = await list(
      "SELECT id,customer_no,nickname,status FROM customers WHERE merged_into_id=? ORDER BY id",
      customerId,
    );
  }
  result.sources = await list(
    "SELECT s.id,s.work_id,s.comment_id,w.work_url FROM customer_sources s JOIN works w ON w.id=s.work_id WHERE s.customer_id=? ORDER BY s.id",
    customerId,
  );
  result.contact_rounds = await list(
    "SELECT id,round_no,round_type,eligibility_date,status,created_at FROM contact_rounds WHERE customer_id=? ORDER BY round_no",
    customerId,
  );
  result.attempts = await list(
    "SELECT a.id,a.task_id,a.round_id,a.person_id,p.name AS person_name,a.reply_status,a.attachment_id,a.attempt_no,a.note,a.created_at "
      + "FROM contact_attempts a JOIN contact_rounds r ON r.id=a.round_id LEFT JOIN people p ON p.id=a.person_id "
      + "WHERE r.customer_id=? ORDER BY a.id DESC LIMIT 100",
    customerId,
  );
  result.timeline = await list(
    "SELECT t.id,t.task_no,t.title,t.type,t.status,t.assignee_id,p.name AS assignee_name,t.created_at,t.updated_at FROM tasks t JOIN people p ON p.id=t.assignee_id WHERE t.customer_id=? ORDER BY t.created_at,t.id",
    customerId,
  );
  return result;
}

export async function customerDetailRoute(ctx: Ctx): Promise<Row> {
  return customerDetail(ctx, pathId(ctx.params.id));
}

export async function customerTimeline(ctx: Ctx): Promise<unknown> {
  const detail = await customerDetail(ctx, pathId(ctx.params.id));
  return detail.timeline;
}

export async function updatePermission(ctx: Ctx): Promise<Row> {
  const user = requireAdmin(caller(ctx));
  const customerId = pathId(ctx.params.id);
  const contactAllowed = flag(ctx.body.contactAllowed);
  const consentBasis = profileText(ctx.body.consentBasis,500);
  const customer = await one("SELECT * FROM customers WHERE id=? FOR UPDATE", customerId);
  if (bool(customer.do_not_contact) && contactAllowed) {
    throw new ApiError(409, "已经拒绝联系的客户禁止直接重新开启外联");
  }
  if (contactAllowed) requirePermission(true, false, consentBasis);
  const changed = await execute("UPDATE customers SET contact_allowed=?,consent_basis=? WHERE id=? AND status<>'MERGED' AND (NOT do_not_contact OR NOT ?)", contactAllowed, consentBasis, customerId,contactAllowed);
  if (!changed) throw new ApiError(409, "客户状态刚刚改变，请刷新档案后重试");
  if (!contactAllowed) await stopCustomerGroups(customerId);
  await audit(user.id, "customer", customerId, "CONTACT_PERMISSION", { allowed: contactAllowed, consent_basis: consentBasis }, {
    contact_allowed: bool(customer.contact_allowed),
    consent_basis: str(customer.consent_basis),
  });
  return customerDetail(ctx, customerId);
}

export async function customerDoNotContact(ctx: Ctx): Promise<Row> {
  const user = requireAdmin(caller(ctx));
  const customerId = pathId(ctx.params.id);
  const reason = required(ctx.body.reason, "停止联系原因", 500);
  const before = await one("SELECT status,contact_allowed,do_not_contact FROM customers WHERE id=? FOR UPDATE", customerId);
  await execute("UPDATE customers SET do_not_contact=TRUE,contact_allowed=FALSE,status='REFUSED' WHERE id=?", customerId);
  await stopCustomerGroups(customerId);
  const stopped = await list(
    "UPDATE tasks SET status='STOPPED',next_remind_at=NULL,version=version+1 " +
      "WHERE customer_id=? AND status IN ('PENDING','REWORK') AND type IN ('CONTACT_AUTHOR','CONTACT_ASSISTANT','FOLLOWUP') RETURNING id,assignee_id",
    customerId,
  );
  for (const task of stopped) {
    const taskId = num(task.id);
    await notifyTask(taskId, num(task.assignee_id), "TASK_STOPPED", "客户拒绝联系，禁止继续联系", `TASK:${taskId}:STOP`);
  }
  await execute("UPDATE contact_rounds SET status='REFUSED' WHERE customer_id=? AND status='ACTIVE'", customerId);
  await audit(user.id, "customer", customerId, "DO_NOT_CONTACT", { reason, stopped: stopped.length }, {
    status: str(before.status),
    contact_allowed: bool(before.contact_allowed),
    do_not_contact: bool(before.do_not_contact),
  });
  return customerDetail(ctx, customerId);
}

export async function firstRound(ctx: Ctx): Promise<Row> {
  const user = requireAdmin(caller(ctx));
  const customerId = pathId(ctx.params.id);
  const body = ctx.body;
  const authorId = requiredLong(body.authorId);
  const assistantId = requiredLong(body.assistantId);
  if (authorId === assistantId) throw new ApiError(400, "作者和官方助理不能是同一执行人");
  const privateMessage = optionalText(body.privateMessage);
  const authorMessage = required(optionalText(body.authorMessage) ?? privateMessage, "作者私信内容", 2000);
  const assistantMessage = required(optionalText(body.assistantMessage) ?? privateMessage, "助理私信内容", 2000);
  const due = futureDeadline(body.deadline);
  const result = await dispatchContactRound({
    customerId, actorId: user.id, due,
    tasks: [
      { type: "CONTACT_AUTHOR", title: "客户首次联系·作者", message: authorMessage, assigneeId: authorId },
      { type: "CONTACT_ASSISTANT", title: "客户首次联系·官方助理", message: assistantMessage, assigneeId: assistantId },
    ],
  });
  switch (result.code) {
    case "OK": return { id: result.id, author_task_id: result.author_task_id, assistant_task_id: result.assistant_task_id, status: "ACTIVE" };
    case "NOT_FOUND": throw new ApiError(404, "客户不存在");
    case "FORBIDDEN": throw new ApiError(403, "仅管理员可操作");
    case "CONSENT": throw new ApiError(400, "客户联系许可不足或已经拒绝联系");
    case "RESPONDED": throw new ApiError(409, "客户已回复，不应重复派发首次外联");
    case "EXISTS": throw new ApiError(409, "首轮联系任务已存在");
    case "PERSON_MISSING": throw new ApiError(404, "执行人员不存在");
    case "AUTHOR": throw new ApiError(409, "作者必须为启用状态");
    case "ASSISTANT": throw new ApiError(409, "助理必须为启用的官方助理");
    default: throw new Error("首次联系派发结果无效");
  }
}
