import { requireAdmin, sha256 } from "../context";
import { list, one, type Row } from "../db";
import type { Ctx } from "../dispatch";
import { ApiError } from "../errors";
import { workUrlKey } from "../work-url";

function admin(ctx: Ctx) {
  if (!ctx.user) throw new ApiError(401, "请先登录");
  return requireAdmin(ctx.user);
}

function positive(value: unknown, label: string): number {
  if ((typeof value !== "string" && typeof value !== "number") || !/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new ApiError(400, label + "格式错误");
  }
  return Number(value);
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || value.includes("\u0000")) {
    throw new ApiError(400, field + "不能为空且最多 " + max + " 字");
  }
  return value.trim();
}

function optionalText(value: unknown, field: string, max: number) {
  return value == null || value === "" ? null : text(value, field, max);
}

function platformName(value: unknown) {
  const platform = text(value, "渠道标识", 32).toLowerCase();
  if (!/^[a-z][a-z0-9_-]*$/.test(platform)) throw new ApiError(400, "渠道标识须为英文字母开头的渠道代码");
  return platform;
}

function archiveUrl(value: unknown) {
  try {
    const url = new URL(text(value, "原始链接", 1500));
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > 1500) throw new Error();
    return url;
  } catch {
    throw new ApiError(400, "原始链接须为有效的 HTTP 或 HTTPS 地址，最长 1500 字");
  }
}

function publishedAt(value: unknown) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/(Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new ApiError(400, "来源发布时间须为带时区的 ISO 时间");
  }
  return new Date(value).toISOString();
}

function recordArray(value: unknown, label: string): Row[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 500 || value.some(row => row === null || typeof row !== "object" || Array.isArray(row))) {
    throw new ApiError(400, label + "须为最多 500 条记录的数组");
  }
  return value;
}

export async function importArchivePage(ctx: Ctx) {
  const actor = admin(ctx);
  if (!ctx.body || Array.isArray(ctx.body) || typeof ctx.body !== "object") throw new ApiError(400, "采集页须为 JSON 对象");
  const platform = platformName(ctx.body.platform);
  const workRows = recordArray(ctx.body.works, "作品");
  const commentRows = recordArray(ctx.body.comments, "评论");
  if ((!workRows.length && !commentRows.length) || workRows.length + commentRows.length > 500) {
    throw new ApiError(400, "每页请提交 1–500 条作品或评论记录");
  }
  const works = workRows.map(row => {
    const url = archiveUrl(row.url);
    return { external_id: text(row.externalWorkId, "来源作品 ID", 160), url: url.href, url_hash: sha256(workUrlKey(platform, url)),
      title: optionalText(row.title, "作品标题", 500), author_name: optionalText(row.authorName, "作品作者", 160),
      author_uid: optionalText(row.authorUid, "作品作者 ID", 160), published_at: publishedAt(row.publishedAt) };
  });
  const comments = commentRows.map(row => ({
    work_id: text(row.externalWorkId, "评论所属作品 ID", 160), external_id: text(row.externalCommentId, "来源评论 ID", 160),
    nickname: text(row.nickname, "评论用户昵称", 160), author_uid: optionalText(row.authorUid, "评论用户 ID", 160),
    content: text(row.content, "评论原文", 10000), category: optionalText(row.category, "分类", 40),
    url: row.url == null || row.url === "" ? null : archiveUrl(row.url).href, published_at: publishedAt(row.publishedAt),
  }));
  const result = await one("SELECT * FROM public.socialtask_import_content_page(?,?,?::jsonb,?::jsonb)",
    actor.id, platform, JSON.stringify(works), JSON.stringify(comments));
  if (result.code === "FORBIDDEN") throw new ApiError(403, "仅管理员可导入");
  if (result.code === "WORK_MISSING") throw new ApiError(409, "请先导入评论所属作品 " + result.source_id);
  if (result.code === "WORK_CONFLICT") throw new ApiError(409, "作品 ID 与已有作品链接冲突，请核对 " + result.source_id);
  if (result.code === "AUTHOR_CONFLICT") throw new ApiError(409, "评论作者 ID 发生冲突，请核对 " + result.source_id);
  if (result.code === "WORK_AUTHOR_CONFLICT") throw new ApiError(409, "作品作者 ID 发生冲突，请核对 " + result.source_id);
  if (result.code !== "OK") throw new Error("Unexpected content import result");
  return { work_count: works.length, comment_count: comments.length };
}

// Nicknames are display data. Source associations and stable platform identities supply candidates.
const candidateSql =
  "SELECT s.customer_id,'linked' AS reason FROM customer_sources s WHERE s.comment_id=c.id AND s.work_id=c.work_id " +
  "UNION ALL SELECT candidate.customer_id,author.reason FROM (VALUES (btrim(c.external_uid),'comment'),(w.source_author_uid,'work')) AS author(uid,reason) " +
  "CROSS JOIN LATERAL (SELECT p.customer_id FROM customer_channel_profiles p WHERE p.external_uid=author.uid AND p.platform=coalesce(w.source_platform,'douyin') " +
  "UNION ALL SELECT i.customer_id FROM customer_identities i WHERE i.platform=coalesce(w.source_platform,'douyin') AND i.identity_kind='UID' " +
  "AND i.identity_hash=encode(sha256(convert_to(author.uid,'UTF8')),'hex')) candidate WHERE author.uid IS NOT NULL";

export async function findCommentCustomers(ctx: Ctx) {
  admin(ctx);
  const id = positive(ctx.params.id, "评论编号");
  await one("SELECT id FROM comments WHERE id=?", id);
  return list("SELECT u.id,u.nickname,u.customer_no,u.do_not_contact,bool_or(m.reason='linked') AS linked," +
    "bool_or(m.reason='comment') AS comment_author,bool_or(m.reason='work') AS work_author " +
    "FROM comments c JOIN works w ON w.id=c.work_id CROSS JOIN LATERAL (" + candidateSql + ") m " +
    "JOIN customers u ON u.id=m.customer_id AND u.status<>'MERGED' WHERE c.id=? GROUP BY u.id ORDER BY bool_or(m.reason='linked') DESC,u.id", id);
}

export async function confirmCommentCustomer(ctx: Ctx) {
  const actor = admin(ctx);
  const commentId = positive(ctx.params.id, "评论编号");
  const customerId = positive(ctx.body.customerId, "客户编号");
  const result = await one("SELECT public.socialtask_link_comment_customer(?,?,?) AS code", actor.id, commentId, customerId);
  if (result.code === "FORBIDDEN") throw new ApiError(403, "仅管理员可关联客户");
  if (result.code === "NO_COMMENT") throw new ApiError(404, "评论不存在");
  if (result.code === "NO_CUSTOMER") throw new ApiError(409, "客户不存在或已经合并，请重新选择");
  if (result.code !== "OK") throw new Error("Unexpected comment association result");
  return { comment_id: commentId, customer_id: customerId };
}

const pendingClaimSql = "FROM work_publish_claims r JOIN tasks t ON t.id=r.task_id JOIN people a ON a.id=r.person_id " +
  "WHERE r.work_id=w.id AND w.task_id IS NULL AND w.author_person_id IS NULL AND r.state='PENDING' " +
  "AND t.status IN ('PENDING','REWORK') AND t.assignee_id=r.person_id AND t.assignee_version=r.assignee_version " +
  "AND r.work_hash=w.url_hash AND r.author_uid=coalesce(w.source_author_uid,'')";

export async function publishClaims(ctx: Ctx) {
  admin(ctx);
  const workId = positive(ctx.params.id, "作品编号");
  return list("SELECT pending.*,w.work_url,w.source_title,w.source_author,w.source_author_uid FROM works w CROSS JOIN LATERAL (SELECT r.id,t.task_no,t.title AS task_title,a.name AS employee," +
    "a.person_no,r.created_at " + pendingClaimSql + ") pending WHERE w.id=? ORDER BY pending.id", workId);
}

export async function reviewPublishClaim(ctx: Ctx) {
  const actor = admin(ctx);
  const decision = ctx.body?.decision;
  if (decision !== "APPROVED" && decision !== "REJECTED") throw new ApiError(400, "请选择确认或驳回");
  const reason = text(ctx.body.reason, "核验依据", 500);
  if (reason.length < 4) throw new ApiError(400, "核验依据至少需要 4 个字");
  const { code } = await one("SELECT public.socialtask_review_publish_claim(?,?,?,?,?) AS code", actor.id,
    positive(ctx.params.id, "作品编号"), positive(ctx.params.claim, "申请编号"), decision, reason);
  if (code === "FORBIDDEN") throw new ApiError(403, "仅管理员可核对归属");
  if (code === "NOT_FOUND") throw new ApiError(404, "归属申请不存在");
  if (code === "OWNER") throw new ApiError(409, "该来源作者已与其他人员绑定");
  if (code === "RESERVED") throw new ApiError(409, "该作品已有其他有效归属确认");
  if (code !== "OK") throw new ApiError(409, "申请、来源或当前执行人已变化，请刷新");
  return { decision };
}

export function searchArchive(ctx: Ctx, kind: "works" | "comments") {
  admin(ctx);
  const works = kind === "works";
  const id = works ? "w.id" : "c.id";
  const conditions: string[] = [];
  const params: unknown[] = [];
  const filter = (clause: string, value: unknown) => { conditions.push(clause); params.push(value); };
  const q = ctx.query.get("q")?.trim();
  if (q) {
    const fields = works ? "w.id,'W'||w.id,w.platform_work_id,w.source_title,w.work_url,p.name,w.source_author,w.source_author_uid" :
      "c.id,c.platform_comment_id,c.external_uid,c.nickname,c.content,c.category,w.platform_work_id,'W'||w.id,w.source_title,w.source_author,w.source_author_uid";
    filter("strpos(lower(concat_ws(' '," + fields + ")),lower(?))>0", text(q, "检索词", 500));
  }
  const platform = ctx.query.get("platform");
  if (platform) filter("coalesce(w.source_platform,'douyin')=?", platformName(platform));
  if (ctx.query.has("workId")) filter("w.id=?", positive(ctx.query.get("workId"), "作品编号"));
  if (works && ctx.query.get("status")) filter("w.verify_status=?", ctx.query.get("status"));
  if (!works && ctx.query.has("commentId")) filter("c.id=?", positive(ctx.query.get("commentId"), "评论编号"));
  if (!works && ctx.query.get("category")) filter("c.category=?", ctx.query.get("category"));
  if (!works && ctx.query.has("customerId")) {
    filter("EXISTS (SELECT 1 FROM (" + candidateSql + ") m JOIN customers u ON u.id=m.customer_id AND u.status<>'MERGED' WHERE u.id=?)",
      positive(ctx.query.get("customerId"), "客户编号"));
  }
  if (ctx.query.has("beforeId")) filter(id + "<?", positive(ctx.query.get("beforeId"), "分页游标"));
  const limit = positive(ctx.query.get("limit") ?? "500", "分页数量");
  if (limit > 500) throw new ApiError(400, "每页最多返回 500 条");
  const source = works
    ? "SELECT w.*,coalesce(w.source_platform,'douyin') AS platform,coalesce(w.source_author,p.name) AS author_name, " +
      "(SELECT count(*) FROM comments c WHERE c.work_id=w.id) AS comment_count," +
      "(SELECT count(*) " + pendingClaimSql + ") AS pending_publish_claims FROM works w LEFT JOIN people p ON p.id=w.author_person_id "
    : "SELECT c.*,w.work_url,w.source_title AS work_title,w.platform_work_id,coalesce(w.source_platform,'douyin') AS platform " +
      "FROM comments c JOIN works w ON w.id=c.work_id ";
  return list(source + (conditions.length ? "WHERE " + conditions.join(" AND ") : "") + " ORDER BY " + id + " DESC LIMIT ?", ...params, limit);
}
