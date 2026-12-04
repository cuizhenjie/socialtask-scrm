import { requireAdmin } from "../context";
import { execute, list, object, one, optional, type Row } from "../db";
import type { Ctx } from "../dispatch";
import { ApiError, DbIntegrityError } from "../errors";
import { directoryCredentialScope, wecomContactConfigured, wecomContactRequest, wecomCorpId, wecomDirectoryConfigured, wecomOrganizationRequest } from "../wecom-client";

type Scope = "organization" | "customers";
type Item = { kind: string; key: string; peer: string; data: Row };
type Page = { items: Item[]; sources?: string[]; advance: number; cursor: string; finished: boolean };

function scopeFrom(ctx: Ctx): Scope {
  requireAdmin(ctx.user!);
  const value = ctx.params.scope;
  if (value !== "organization" && value !== "customers") throw new ApiError(404, "同步范围不存在");
  return value;
}

function shapeError(): never {
  throw new ApiError(502, "企业微信返回的目录数据不完整，已保留上次完整数据");
}
function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.some(row => !row || typeof row !== "object" || Array.isArray(row))) shapeError();
  return value;
}
function id(value: unknown, maximum = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || value !== value.trim()) shapeError();
  return value;
}
function departmentId(value: unknown): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) shapeError();
  return String(value);
}
function text(value: unknown, fallback = "", limit = 500) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : fallback;
}

async function firstPage(scope: Scope): Promise<Page> {
  if (scope === "organization") {
    const response = await wecomOrganizationRequest("department/list");
    const departments = rows(response.department).map(row => {
      const key = departmentId(row.id);
      if (typeof row.parentid !== "number" || !Number.isSafeInteger(row.parentid) || row.parentid < 0) shapeError();
      return { kind: "department", key, peer: "", data: {
        name: text(row.name, "部门 " + key), parent: row.parentid, order: Number.isSafeInteger(row.order) ? row.order : 0,
      } };
    });
    const sources = [...new Set(departments.map(dept => dept.key))];
    return { items: departments, sources, advance: 0, cursor: "", finished: sources.length === 0 };
  }
  const response = await wecomContactRequest("externalcontact/get_follow_user_list");
  if (!Array.isArray(response.follow_user)) shapeError();
  const sources = [...new Set(response.follow_user.map(value => id(value, 120)))];
  return { items: [], sources, advance: 0, cursor: "", finished: sources.length === 0 };
}

async function nextPage(scope: Scope, state: Row): Promise<Page> {
  const sources = JSON.parse(String(state.sources)) as string[];
  if (!Array.isArray(sources) || !sources.length) shapeError();
  const items: Item[] = [];
  let cursor = "";
  if (scope === "organization") {
    const department = sources[0];
    const response = await wecomOrganizationRequest("user/list", { department_id: department });
    for (const member of rows(response.userlist)) {
      const userid = id(member.userid, 120);
      items.push({ kind: "member", key: userid, peer: "", data: { name: text(member.name, userid, 120), active: member.status == null || member.status === 1 } });
      items.push({ kind: "membership", key: userid, peer: department, data: {} });
    }
  } else {
    const response = await wecomContactRequest("externalcontact/batch/get_by_user", {
      userid_list: sources, cursor: String(state.cursor_token), limit: 100,
    });
    if (response.fail_info != null) {
      const failures = Object.values(rows([response.fail_info])[0]);
      if (failures.some(value => value != null && (!Array.isArray(value) || value.length > 0))) throw new ApiError(502, "部分跟进成员未能获取客户资料，请核对客户联系许可");
    }
    for (const entry of rows(response.external_contact_list)) {
      const [contact, follow] = rows([entry.external_contact, entry.follow_info]);
      const key = id(contact.external_userid);
      const userid = id(follow.userid, 120);
      if (!sources.includes(userid)) shapeError();
      items.push({ kind: "customer", key, peer: "", data: {
        name: text(contact.name, key, 160), avatar: text(contact.avatar, "", 2048), company: text(contact.corp_full_name || contact.corp_name),
      } });
      items.push({ kind: "follower", key, peer: userid, data: { remark: text(follow.remark) } });
    }
    if (response.next_cursor != null && typeof response.next_cursor !== "string") shapeError();
    cursor = String(response.next_cursor || "");
  }
  const advance = cursor ? 0 : sources.length;
  return { items, advance, cursor, finished: !cursor && Number(state.position) + advance >= Number(state.total) };
}

const publicFields = "id AS run_id,status,version,position,cardinality(source_ids) AS total,result,error,updated_at";
function view(run: Row | null) {
  return run ? { runId: run.run_id, status: run.status, pages: Number(run.version), processed: Number(run.position),
    total: Number(run.total), result: object(run.result), error: run.error, updatedAt: run.updated_at } : null;
}

export async function directoryStatus(ctx: Ctx) {
  const scope = scopeFrom(ctx);
  return view(await optional("SELECT " + publicFields + " FROM wecom_directory_runs WHERE corp_id=? AND scope=? ORDER BY created_at DESC LIMIT 1", wecomCorpId(), scope));
}

export async function directoryDepartments(ctx: Ctx) {
  requireAdmin(ctx.user!);
  return list("SELECT d.department_id AS id,d.parent_id,d.name,(SELECT count(*) FROM wecom_department_members m WHERE m.corp_id=d.corp_id AND m.department_id=d.department_id) AS member_count FROM wecom_departments d WHERE d.corp_id=? ORDER BY d.sort_order DESC,d.department_id", wecomCorpId());
}

export async function syncDirectory(ctx: Ctx) {
  const scope = scopeFrom(ctx);
  const corp = wecomCorpId();
  const configured = scope === "organization" ? wecomDirectoryConfigured() : wecomContactConfigured();
  if (!configured) throw new ApiError(503, "请先启用企业微信并配置 CorpID 与对应应用 Secret");
  const credentialScope = directoryCredentialScope(scope);
  let runId = ctx.body.runId;
  if (runId == null) {
    const run = await one("INSERT INTO wecom_directory_runs(corp_id,scope,actor_id,credential_scope) VALUES(?,?,?,?) ON CONFLICT(corp_id,scope) WHERE status='RUNNING' DO UPDATE SET scope=EXCLUDED.scope RETURNING id", corp, scope, ctx.user!.id, credentialScope);
    runId = run.id;
  }
  if (typeof runId !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(runId)) throw new ApiError(400, "同步任务编号无效");
  const size = scope === "organization" ? 1 : 100;
  const state = await one("SELECT " + publicFields + ",credential_scope,cursor_token,source_ids[position+1:position+?] AS sources FROM wecom_directory_runs WHERE id=?::uuid AND corp_id=? AND scope=?", size, runId, corp, scope);
  if (state.status !== "RUNNING") return view(state);
  try {
    if (state.credential_scope !== credentialScope) throw new ApiError(409, "企微凭据已变更，请重新开始完整同步");
    const page = Number(state.version) === 0 ? await firstPage(scope) : await nextPage(scope, state);
    const saved = await one("SELECT public.socialtask_directory_page(?::uuid,?,?::jsonb,?::jsonb,?,?,?) AS outcome",
      runId, state.version, JSON.stringify(page.items), page.sources ? JSON.stringify(page.sources) : null,
      page.advance, page.cursor, page.finished);
    if (saved.outcome === "CURSOR_LOOP") throw new ApiError(502, "企业微信返回了重复分页游标，本次同步已中止");
  } catch (error) {
    const reason = error instanceof ApiError ? error : error instanceof DbIntegrityError
      ? new ApiError(409, "存在冲突的企微成员身份，请核对人员绑定后重试") : new ApiError(502, "目录同步未完成，可重新同步");
    const affected = await execute("UPDATE wecom_directory_runs SET status='FAILED',error=?,updated_at=now(),source_ids='{}' WHERE id=?::uuid AND version=? AND status='RUNNING'", reason.message, runId, state.version);
    if (affected) {
      await execute("DELETE FROM wecom_directory_stage WHERE run_id=?::uuid", runId);
      throw reason;
    }
  }
  return view(await one("SELECT " + publicFields + " FROM wecom_directory_runs WHERE id=?::uuid", runId));
}
