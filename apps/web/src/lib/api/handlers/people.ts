import { listPage } from "../list-page";
import { wecomCorpId } from "../wecom-client";
import bcrypt from "bcryptjs";
import { DbConflictError, DbIntegrityError, ApiError } from "../errors";
import { execute, insert, list, one, optional, required, str } from "../db";
import { requireAdmin } from "../context";
import type { Ctx } from "../dispatch";

/** 人员、分组、标签与社交账号档案（对应 Spring 的 PeopleController/PeopleService）。 */

const PERSON_TYPES = ["author", "creator", "assistant", "support"];
const ROLES = ["admin", "manager", "author", "creator", "assistant", "support"];

function pathId(raw: string | undefined): number {
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new ApiError(400, "参数有误");
  return value;
}

function textValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function blank(value: string | null): boolean {
  return value === null || value.trim() === "";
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

function normalizeType(raw: string | null): string {
  if (raw === null) return "";
  const value = raw.trim().toLowerCase();
  switch (value) {
    case "author":
    case "作者":
      return "author";
    case "creator":
    case "素人":
    case "创作者":
    case "合作创作者":
      return "creator";
    case "assistant":
    case "助理":
    case "官方助理":
      return "assistant";
    case "support":
    case "客服":
    case "授权客服":
      return "support";
    default:
      return value;
  }
}

function trustedDouyinHost(host: string): boolean {
  const value = host.toLowerCase();
  return (
    value === "douyin.com" ||
    value.endsWith(".douyin.com") ||
    value === "iesdouyin.com" ||
    value.endsWith(".iesdouyin.com")
  );
}

function canonicalProfileDouyin(input: string): string {
  try {
    const url = new URL(input.trim());
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      !host ||
      !trustedDouyinHost(host) ||
      url.username !== "" ||
      url.password !== "" ||
      url.pathname === "" ||
      url.pathname === "/"
    ) {
      throw new Error("invalid");
    }
    return "https://" + host + url.pathname.replace(/\/+$/, "");
  } catch {
    throw new ApiError(400, "需要人工核验且为 HTTPS 的抖音账号主页");
  }
}

async function checkedWecom(userid: string | null, excluding: number | null): Promise<void> {
  if (blank(userid)) return;
  const value = userid as string;
  if (value.length > 120) throw new ApiError(400, "企业微信 UserID 过长");
  const existing =
    excluding === null
      ? await optional("SELECT id FROM people WHERE wecom_userid=? AND coalesce(wecom_directory_corp,'')=? LIMIT 1", value,wecomCorpId())
      : await optional("SELECT id FROM people WHERE wecom_userid=? AND id<>? AND coalesce(wecom_directory_corp,'')=? LIMIT 1", value,excluding,wecomCorpId());
  if (existing) throw new ApiError(409, "企业微信 UserID 已绑定当前企业的其他人员");
}

// A known corporation with a completed directory snapshot cannot activate an absent manual binding.
const manualDirectoryState = "CASE WHEN nullif(?,'') IS NOT NULL AND EXISTS(SELECT FROM wecom_directory_runs WHERE corp_id=? AND scope='organization' AND status='COMPLETE') THEN false END";

async function insertPerson(personNo: string, name: string, type: string, groupName: string, userid: string | null, identityType: string) {
  const corp = userid ? wecomCorpId() || null : null;
  return insert("INSERT INTO people(person_no,name,person_type,group_name,wecom_userid,identity_type,wecom_directory_corp,wecom_directory_active) " +
    "VALUES(?,?,?,?,?,?,?," + manualDirectoryState + ")", personNo,name,type,groupName,userid,identityType,corp,corp,corp);
}

async function checkedGroup(group: string): Promise<string> {
  const normalized = required(group, "分组", 100);
  const row = await optional("SELECT id FROM people_groups WHERE name=? AND active=TRUE", normalized);
  if (!row) throw new ApiError(400, "分组尚未创建，请先在分组管理中添加");
  return normalized;
}

async function createUser(username: string | null, password: string | null, role: string | null, personId: number): Promise<number> {
  const name = required(username, "用户名", 80);
  if (password === null || password.length < 12 || password.length > 128) {
    throw new ApiError(400, "密码至少 12 位，至多 128 位");
  }
  if (role === null || !ROLES.includes(role)) throw new ApiError(400, "角色不合法");
  const hash = await bcrypt.hash(password, 12);
  const saved = await one("SELECT public.socialtask_provision_member(?,?,?) AS id",personId,name,hash);
  const id = Number(saved.id);
  if (id === -1) throw new ApiError(409, "当前成员已停用或不在企微可见范围");
  if (id === -2) throw new ApiError(409, "该成员已有登录账号或特殊授权记录，不能重复开通");
  return id;
}

export async function listPeople(ctx: Ctx) {
  requireAdmin(ctx.user!);
  let sql =
    "SELECT p.*,CASE WHEN p.wecom_userid IS NOT NULL AND p.wecom_directory_corp IS NULL THEN nullif(?,'') END AS pending_wecom_corp," +
    "?::boolean AS may_confirm_corp,count(*) OVER() AS total_count, EXISTS(SELECT 1 FROM users u WHERE u.person_id=p.id AND u.active) AS has_active_login, (SELECT string_agg(d.name,'、' ORDER BY d.name) FROM wecom_department_members dm JOIN wecom_departments d USING (corp_id,department_id) WHERE dm.corp_id=? AND dm.person_id=p.id) AS department_names, (SELECT STRING_AGG(t.name, ',' ORDER BY t.name) FROM people_tag_links l JOIN tags t ON t.id=l.tag_id WHERE l.person_id=p.id) AS tag_names, (SELECT STRING_AGG(l.tag_id::text, ',' ORDER BY l.tag_id) FROM people_tag_links l WHERE l.person_id=p.id) AS tag_ids FROM people p WHERE (p.wecom_directory_corp IS NULL OR p.wecom_directory_corp=?)";
  const args: unknown[] = [wecomCorpId(),ctx.user!.role==="admin",wecomCorpId(),wecomCorpId()];
  const member = ctx.query.get("personId");
  if (member) {
    if (!/^[1-9][0-9]*$/.test(member) || !Number.isSafeInteger(Number(member))) throw new ApiError(400, "人员编号无效");
    sql += " AND p.id=?";
    args.push(Number(member));
  }
  const dept = ctx.query.get("departmentId");
  if (dept) {
    if (!/^[1-9][0-9]*$/.test(dept) || !Number.isSafeInteger(Number(dept))) throw new ApiError(400, "部门编号无效");
    sql += " AND EXISTS(SELECT 1 FROM wecom_department_members m WHERE m.person_id=p.id AND m.corp_id=? AND m.department_id=?)";
    args.push(wecomCorpId(),Number(dept));
  }
  const q = ctx.query.get("q");
  if (q !== null && q.trim() !== "") {
    sql += " AND (p.name LIKE ? OR p.person_no LIKE ? OR p.wecom_userid LIKE ?)";
    const like = "%" + q.trim() + "%";
    args.push(like, like, like);
  }
  const role = ctx.query.get("role");
  if (role !== null && role.trim() !== "") {
    sql += " AND p.person_type=?";
    args.push(role);
  }
  const group = ctx.query.get("group");
  if (group !== null && group.trim() !== "") {
    sql += " AND p.group_name=?";
    args.push(group);
  }
  const status = ctx.query.get("status");
  if (status !== null && status.trim() !== "") {
    sql += " AND p.status=?";
    args.push(status);
  }
  const tagRaw = ctx.query.get("tagId");
  if (tagRaw !== null && tagRaw.trim() !== "") {
    const tagId = Number(tagRaw);
    if (!Number.isInteger(tagId)) throw new ApiError(400, "参数有误");
    sql += " AND EXISTS(SELECT 1 FROM people_tag_links l WHERE l.person_id=p.id AND l.tag_id=?)";
    args.push(tagId);
  }
  sql += " ORDER BY p.id DESC LIMIT ? OFFSET ?";
  return list(sql, ...args, ...listPage(ctx.query));
}

export async function listGroups(ctx: Ctx) {
  requireAdmin(ctx.user!);
  return list(
    "SELECT g.*, (SELECT COUNT(*) FROM people p WHERE p.group_name=g.name) AS person_count FROM people_groups g ORDER BY g.id",
  );
}

export async function listTags(ctx: Ctx) {
  requireAdmin(ctx.user!);
  return list(
    "SELECT t.*, (SELECT COUNT(*) FROM people_tag_links l WHERE l.tag_id=t.id) AS person_count FROM tags t ORDER BY t.id",
  );
}

export async function createGroup(ctx: Ctx) {
  const user = requireAdmin(ctx.user!);
  const name = required(ctx.body.name, "分组名称", 100);
  if (await optional("SELECT id FROM people_groups WHERE name=?", name)) throw new ApiError(409, "分组名称已存在，请更换名称");
  const description = blank(textValue(ctx.body.description)) ? "" : (textValue(ctx.body.description) as string).trim();
  const id = await insert("INSERT INTO people_groups(name,description) VALUES(?,?)", name, description);
  await record(user.id, "people_group", id, "CREATE", { name });
  return one("SELECT * FROM people_groups WHERE id=?", id);
}

export async function createTag(ctx: Ctx) {
  const user = requireAdmin(ctx.user!);
  const name = required(ctx.body.name, "标签名称", 60);
  if (await optional("SELECT id FROM tags WHERE name=?", name)) throw new ApiError(409, "标签名称已存在，请更换名称");
  const id = await insert("INSERT INTO tags(name) VALUES(?)", name);
  await record(user.id, "tag", id, "CREATE", { name });
  return one("SELECT * FROM tags WHERE id=?", id);
}

export async function setPersonTags(ctx: Ctx) {
  const user = requireAdmin(ctx.user!);
  const personId = pathId(ctx.params.id);
  await one("SELECT id FROM people WHERE id=? FOR UPDATE", personId);

  const raw = ctx.body.tagIds;
  if (raw === null || raw === undefined || !Array.isArray(raw)) {
    throw new ApiError(400, "单人最多 30 个不同标签");
  }
  const values = raw as unknown[];
  const ids = values.map((item) => (item === null || item === undefined ? Number.NaN : Number(item)));
  if (ids.length > 30 || new Set(ids).size !== ids.length) {
    throw new ApiError(400, "单人最多 30 个不同标签");
  }
  for (const tagId of ids) {
    if (!Number.isInteger(tagId)) throw new ApiError(400, "标签编号错误");
    await one("SELECT id FROM tags WHERE id=?", tagId);
  }
  await execute("DELETE FROM people_tag_links WHERE person_id=?", personId);
  for (const tagId of ids) await execute("INSERT INTO people_tag_links(person_id,tag_id) VALUES(?,?)", personId, tagId);
  await record(user.id, "person", personId, "SET_TAGS", { tag_ids: ids });
  return one(
    "SELECT p.*,(SELECT STRING_AGG(t.name, ',' ORDER BY t.name) FROM people_tag_links l JOIN tags t ON t.id=l.tag_id WHERE l.person_id=p.id) AS tag_names FROM people p WHERE p.id=?",
    personId,
  );
}

export async function listAssignees(ctx: Ctx) {
  requireAdmin(ctx.user!);
  return list(
    "SELECT p.id,p.person_no,p.name,p.person_type,p.group_name,p.wecom_userid," +
      "(SELECT STRING_AGG(t.name, ',' ORDER BY t.name) FROM people_tag_links l JOIN tags t ON t.id=l.tag_id WHERE l.person_id=p.id) AS tag_names," +
      "(SELECT STRING_AGG(l.tag_id::text, ',' ORDER BY l.tag_id) FROM people_tag_links l WHERE l.person_id=p.id) AS tag_ids " +
      "FROM people p WHERE p.status='ACTIVE' AND p.wecom_directory_active IS DISTINCT FROM FALSE AND (p.wecom_directory_corp IS NULL OR p.wecom_directory_corp=?) ORDER BY p.person_no",
    wecomCorpId(),
  );
}

export async function createPerson(ctx: Ctx) {
  const actor = requireAdmin(ctx.user!);
  const personNo = required(ctx.body.personNo, "人员编号", 40);
  const name = required(ctx.body.name, "人员名称", 120);
  const wecomRaw = textValue(ctx.body.wecomUserId);
  const wecom = blank(wecomRaw) ? null : (wecomRaw as string).trim();
  await checkedWecom(wecom, null);
  const type = normalizeType(textValue(ctx.body.personType));
  if (!PERSON_TYPES.includes(type)) throw new ApiError(400, "人员类型无效");
  const idTypeRaw = textValue(ctx.body.identityType);
  const idType = blank(idTypeRaw) ? "合作账号" : required(idTypeRaw, "身份类型", 40);
  const groupRaw = textValue(ctx.body.groupName);
  const groupName = await checkedGroup(blank(groupRaw) ? "第一组" : (groupRaw as string));

  const id = await insertPerson(personNo,name,type,groupName,wecom,idType);
  await record(actor.id, "person", id, "CREATE", { person_no: personNo });
  return one("SELECT * FROM people WHERE id=?", id);
}

export async function bulkImportPeople(ctx: Ctx) {
  const actor = requireAdmin(ctx.user!);
  const rawRows = ctx.body.rows;
  if (!Array.isArray(rawRows) || rawRows.length === 0) throw new ApiError(400, "导入名单不能为空");
  if (rawRows.length > 500) throw new ApiError(400, "单次最多导入 500 条人员记录");

  const imported: Record<string, unknown>[] = [];
  const errors: Record<string, unknown>[] = [];
  for (let index = 0; index < rawRows.length; index++) {
    const rowNum = index + 1;
    const rawRow: unknown = rawRows[index];
    const row = rawRow !== null && typeof rawRow === "object" && !Array.isArray(rawRow) ? (rawRow as Record<string, unknown>) : null;
    const rawNo = row === null ? "" : (textValue(row.personNo) ?? "").trim();
    try {
      if (row === null) throw new ApiError(400, "空行");
      const personNo = required(row.personNo, "人员编号", 40);
      const name = required(row.name, "人员名称", 120);
      const type = normalizeType(textValue(row.personType));
      if (!PERSON_TYPES.includes(type)) {
        throw new ApiError(400, "人员类型无效（支持 author/creator/assistant/support 或 作者/素人/官方助理/客服）");
      }
      const groupRaw = textValue(row.groupName);
      const groupName = await checkedGroup(blank(groupRaw) ? "第一组" : (groupRaw as string));
      const wecomRaw = textValue(row.wecomUserId);
      const wecom = blank(wecomRaw) ? null : (wecomRaw as string).trim();
      await checkedWecom(wecom, null);
      const idTypeRaw = textValue(row.identityType);
      const idType = blank(idTypeRaw) ? "合作账号" : required(idTypeRaw, "身份类型", 40);
      const existing = await optional("SELECT id FROM people WHERE person_no=? LIMIT 1", personNo);
      if (existing) throw new ApiError(409, "人员编号已存在，未覆盖历史档案");
      const id = await insertPerson(personNo,name,type,groupName,wecom,idType);
      imported.push({ row: rowNum, id, person_no: personNo, name });
    } catch (error) {
      if (error instanceof ApiError) {
        errors.push({ row: rowNum, person_no: rawNo, error: error.message });
      } else if (error instanceof DbIntegrityError || error instanceof DbConflictError) {
        errors.push({ row: rowNum, person_no: rawNo, error: "人员编号或企业微信 UserID 冲突，未覆盖历史档案" });
      } else {
        throw error;
      }
    }
  }
  await record(actor.id, "person", 0, "BULK_IMPORT", {
    total: rawRows.length,
    imported: imported.length,
    failed: errors.length,
  });
  return {
    total: rawRows.length,
    imported_count: imported.length,
    failed_count: errors.length,
    imported,
    errors,
  };
}

export async function updatePerson(ctx: Ctx) {
  const actor = requireAdmin(ctx.user!);
  const personId = pathId(ctx.params.id);
  const corp = wecomCorpId();
  const previous = await one("SELECT * FROM people WHERE id=? AND (wecom_directory_corp IS NULL OR wecom_directory_corp=?)", personId,corp);
  if (ctx.body.confirmWecomCorp === true) {
    if (actor.role !== "admin") throw new ApiError(403, "仅系统管理员可确认企业归属");
    if (!corp || ctx.body.corp !== corp || !previous.wecom_userid || ctx.body.wecomUserId !== previous.wecom_userid) throw new ApiError(409, "企业或成员标识已变化，请刷新后核对");
    const receipt = await one("SELECT public.socialtask_claim_member_corp(?,?,?,?) AS state", actor.id,personId,corp,previous.wecom_userid);
    if (receipt.state === "CONFLICT") throw new ApiError(409, "当前企业已绑定独立人员或已有登录、工单，请核对两份档案");
    if (receipt.state !== "OK") throw new ApiError(409, "企业归属已变化，请刷新后核对");
    return one("SELECT * FROM people WHERE id=?", personId);
  }
  const bindingChanged = ctx.body.wecomUserId != null && (String(ctx.body.wecomUserId).trim() || null) !== previous.wecom_userid;
  if (bindingChanged && corp && previous.wecom_userid && previous.wecom_directory_corp == null) {
    throw new ApiError(409, "旧企微绑定需要系统管理员先核验企业归属");
  }
  if (bindingChanged && previous.wecom_directory_active != null) {
    throw new ApiError(409, "同步成员的企业微信 UserID 由通讯录维护");
  }
  if (ctx.body.name !== null && ctx.body.name !== undefined) {
    await execute("UPDATE people SET name=? WHERE id=?", required(ctx.body.name, "名称", 120), personId);
  }
  if (ctx.body.status !== null && ctx.body.status !== undefined) {
    const status = String(ctx.body.status);
    if (status !== "ACTIVE" && status !== "INACTIVE") throw new ApiError(400, "状态错误");
    await execute("UPDATE people SET status=? WHERE id=?", status, personId);
    if (status === "INACTIVE") {
      await execute("UPDATE users SET active=FALSE WHERE person_id=?", personId);
      await execute(
        "UPDATE tasks SET status='PAUSED',next_remind_at=NULL,version=version+1 WHERE assignee_id=? AND status IN ('PENDING','REWORK')",
        personId,
      );
      await execute("UPDATE sessions SET revoked=TRUE WHERE user_id IN (SELECT id FROM users WHERE person_id=?)", personId);
    }
  }
  if (ctx.body.groupName !== null && ctx.body.groupName !== undefined) {
    await execute("UPDATE people SET group_name=? WHERE id=?", await checkedGroup(String(ctx.body.groupName)), personId);
  }
  if (bindingChanged) {
    const next = String(ctx.body.wecomUserId).trim() || null;
    await checkedWecom(next, personId);
    const nextCorp = next ? corp || null : null;
    await execute("UPDATE people SET wecom_userid=?,wecom_directory_corp=?,wecom_directory_active=" + manualDirectoryState + " WHERE id=?",
      next,nextCorp,nextCorp,nextCorp,personId);
    await execute("UPDATE sessions SET revoked=TRUE WHERE auth_method='WECOM' AND user_id IN (SELECT id FROM users WHERE person_id=?)", personId);
  }
  await record(actor.id, "person", personId, "UPDATE", { changed: true });
  return one("SELECT * FROM people WHERE id=?", personId);
}

export async function listAccounts(ctx: Ctx) {
  requireAdmin(ctx.user!);
  const personId = pathId(ctx.params.id);
  return list("SELECT * FROM social_accounts WHERE person_id=? ORDER BY id DESC", personId);
}

export async function createAccount(ctx: Ctx) {
  const actor = requireAdmin(ctx.user!);
  const personId = pathId(ctx.params.id);
  await one("SELECT id FROM people WHERE id=?", personId);
  const nickname = required(ctx.body.nickname, "账号昵称", 160);
  required(ctx.body.profileUrl, "主页链接", 600);
  const platformRaw = textValue(ctx.body.platform);
  const platform = platformRaw === null ? "douyin" : platformRaw.trim();
  if (platform !== "douyin") throw new ApiError(400, "首版仅支持抖音账号档案");
  const url = canonicalProfileDouyin(String(ctx.body.profileUrl));
  const externalUid = blank(textValue(ctx.body.externalUid)) ? null : String(ctx.body.externalUid).trim();
  if (externalUid !== null) {
    const bound = await optional(
      "SELECT id,person_id FROM social_accounts WHERE platform=? AND external_uid=? AND status='ACTIVE' LIMIT 1",
      platform,
      externalUid,
    );
    if (bound) throw new ApiError(409, "该平台 UID 已绑定其他启用账号；请先在账号管理中停用原账号或复用同一人员档案");
  }
  const id = await insert(
    "INSERT INTO social_accounts(person_id,platform,nickname,external_uid,profile_url) VALUES(?,?,?,?,?)",
    personId,
    platform,
    nickname,
    externalUid,
    url,
  );
  await execute(
    "INSERT INTO social_account_history(account_id,person_id,action,after_json,actor_user_id) VALUES(?,?,?,CAST(? AS jsonb),?)",
    id,
    personId,
    "BIND",
    JSON.stringify({ platform, nickname, external_uid: externalUid, profile_url: url }),
    actor.id,
  );
  await record(actor.id, "social_account", id, "BIND", { person_id: personId });
  return one("SELECT * FROM social_accounts WHERE id=?", id);
}

/** 账号总览：管理端按人员查看全部绑定账号与状态。 */
export async function listAllAccounts(ctx: Ctx) {
  requireAdmin(ctx.user!);
  return list(
    "SELECT a.*,p.name AS person_name,p.person_no,p.person_type,p.group_name,p.status AS person_status "
      + "FROM social_accounts a JOIN people p ON p.id=a.person_id "
      + "ORDER BY p.id DESC,a.id DESC LIMIT 1000",
  );
}

/** 账号变更（昵称/主页/UID/状态）；变更写入 history，UID 冲突返回 409。 */
export async function updateAccount(ctx: Ctx) {
  const actor = requireAdmin(ctx.user!);
  const accountId = pathId(ctx.params.id);
  const account = await one("SELECT * FROM social_accounts WHERE id=? FOR UPDATE", accountId);
  const before = {
    nickname: account.nickname,
    external_uid: account.external_uid,
    profile_url: account.profile_url,
    status: account.status,
  };
  const next: Record<string, unknown> = { ...before };
  if (ctx.body.nickname !== null && ctx.body.nickname !== undefined) {
    next.nickname = required(ctx.body.nickname, "账号昵称", 160);
  }
  if (ctx.body.profileUrl !== null && ctx.body.profileUrl !== undefined) {
    next.profile_url = canonicalProfileDouyin(String(ctx.body.profileUrl));
  }
  if (ctx.body.externalUid !== null && ctx.body.externalUid !== undefined) {
    const raw = String(ctx.body.externalUid).trim();
    next.external_uid = raw === "" ? null : raw;
  }
  if (ctx.body.status !== null && ctx.body.status !== undefined) {
    const status = String(ctx.body.status);
    if (!["ACTIVE", "INACTIVE", "CONFLICT"].includes(status)) throw new ApiError(400, "账号状态不合法");
    next.status = status;
  }
  if (next.external_uid !== null && next.status === "ACTIVE") {
    const bound = await optional(
      "SELECT id FROM social_accounts WHERE platform=? AND external_uid=? AND status='ACTIVE' AND id<>? LIMIT 1",
      account.platform,
      next.external_uid,
      accountId,
    );
    if (bound) throw new ApiError(409, "该平台 UID 已绑定其他启用账号");
  }
  try {
    await execute(
      "UPDATE social_accounts SET nickname=?,external_uid=?,profile_url=?,status=? WHERE id=?",
      next.nickname,
      next.external_uid,
      next.profile_url,
      next.status,
      accountId,
    );
  } catch (error) {
    if (error instanceof DbConflictError) throw new ApiError(409, "该平台 UID 已绑定其他启用账号");
    throw error;
  }
  const action = next.external_uid !== before.external_uid ? "REBIND" : "UPDATE";
  await execute(
    "INSERT INTO social_account_history(account_id,person_id,action,before_json,after_json,actor_user_id) VALUES(?,?,?,CAST(? AS jsonb),CAST(? AS jsonb),?)",
    accountId,
    account.person_id,
    action,
    JSON.stringify(before),
    JSON.stringify(next),
    actor.id,
  );
  await record(actor.id, "social_account", accountId, action, { before, after: next });
  return one("SELECT * FROM social_accounts WHERE id=?", accountId);
}

export async function listAccountHistory(ctx: Ctx) {
  requireAdmin(ctx.user!);
  const accountId = pathId(ctx.params.id);
  await one("SELECT id FROM social_accounts WHERE id=?", accountId);
  return list(
    "SELECT h.*,u.username AS actor_name FROM social_account_history h LEFT JOIN users u ON u.id=h.actor_user_id WHERE h.account_id=? ORDER BY h.id DESC LIMIT 200",
    accountId,
  );
}

export async function createCredentials(ctx: Ctx) {
  const actor = requireAdmin(ctx.user!);
  const personId = pathId(ctx.params.id);
  const person = await one("SELECT * FROM people WHERE id=?", personId);
  if (str(person.status) !== "ACTIVE") throw new ApiError(409, "不能为停用人员创建账号");
  const type = str(person.person_type);
  const username = textValue(ctx.body.username);
  const id = await createUser(username, textValue(ctx.body.password), type, personId);
  await record(actor.id, "user", id, "PROVISION", { person_id: personId });
  return { id, username, role: type, person_id: personId };
}
