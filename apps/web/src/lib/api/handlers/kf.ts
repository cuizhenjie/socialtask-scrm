import { deploymentCorpMatches } from "../wecom-app-config";
import { wecomCorpId } from "../wecom-client";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { execute, list, object, one, optional, type Row } from "../db";
import { listPage } from "../list-page";
import { ApiError } from "../errors";
import { sha256, type RequestUser } from "../context";
import type { Ctx } from "../dispatch";

/** 授权微信客服账号的会话同步、限时人工回复与平台回执。 */

const SPRING_TRUE = ["true", "on", "yes", "1"];
const SPRING_FALSE = ["false", "off", "no", "0"];
const KF_ACCOUNT = /^wk[A-Za-z0-9_-]{1,126}$/;
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
const PEER = /^[a-f0-9]{64}$/;

type KfConfig = {
  enabled: boolean;
  authorized: boolean;
  corpId: string;
  account: string;
  secret: string;
  retentionDays: number;
};

function flag(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = raw.trim().toLowerCase();
  if (SPRING_TRUE.includes(value)) return true;
  if (SPRING_FALSE.includes(value)) return false;
  return fallback;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envText(name: string): string {
  return process.env[name] === undefined ? "" : String(process.env[name]);
}

function config(): KfConfig {
  return {
    enabled: flag("WECOM_KF_ENABLED", false) && deploymentCorpMatches(),
    authorized: flag("WECOM_KF_AUTHORIZED", false),
    corpId: wecomCorpId(),
    account: envText("WECOM_KF_ACCOUNT_ID"),
    secret: envText("WECOM_KF_SECRET"),
    retentionDays: envInt("WECOM_KF_RETENTION_DAYS", 30),
  };
}

export function kfConfigured(): boolean {
  const cfg = config();
  return (
    cfg.enabled &&
    cfg.authorized &&
    cfg.corpId.trim() !== "" &&
    KF_ACCOUNT.test(cfg.account) &&
    cfg.secret.trim() !== "" &&
    cfg.retentionDays >= 1 &&
    cfg.retentionDays <= 90
  );
}

export function kfAccountKey(): string {
  const cfg = config();
  return sha256(`KF_ACCOUNT:${cfg.corpId}:${cfg.account}`);
}

function caller(ctx: Ctx): RequestUser {
  if (!ctx.user) throw new ApiError(401, "请先登录");
  return ctx.user;
}

function rootAdmin(ctx: Ctx): RequestUser {
  const user = caller(ctx);
  if (user.role !== "admin") throw new ApiError(403, "仅系统管理员可访问微信客服数据");
  return user;
}

function ready(ctx: Ctx): RequestUser {
  const user = rootAdmin(ctx);
  if (!kfConfigured()) throw new ApiError(409, "微信客服未启用或未完成授权配置");
  return user;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

/** Java URLEncoder(UTF-8)。 */
function encode(value: string): string {
  return encodeURIComponent(value)
    .replace(/%20/g, "+")
    .replace(/[!'()~]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase());
}

function integer(value: unknown, fallback: number): number {
  return isInt(value) ? value : fallback;
}

// Addresses exist only on recent inbound messages and never leave the server.
function addressKey(useConfigKey: boolean): Buffer {
  const material=useConfigKey ? process.env.SOCIALTASK_CONFIG_KEY : config().secret;
  if (!material) throw new Error("客服回复地址密钥不可用");
  return createHash("sha256").update("socialtask/kf/reply/v1").update(material).digest();
}

function sealAddress(account: string, peer: string, address: string): string {
  const iv = randomBytes(12);
  const stable=Boolean(process.env.SOCIALTASK_CONFIG_KEY);
  const cipher = createCipheriv("aes-256-gcm", addressKey(stable), iv);
  cipher.setAAD(Buffer.from(account + peer));
  const body = Buffer.concat([cipher.update(address, "utf8"), cipher.final()]);
  return (stable?"v2.":"") + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

function openAddress(account: string, peer: string, sealed: string): string {
  const stable=sealed.startsWith("v2.");
  const data = Buffer.from(stable?sealed.slice(3):sealed, "base64");
  const cipher = createDecipheriv("aes-256-gcm", addressKey(stable), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(account + peer));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
}

/* ---------------------------------------------------------------- 分页解析 */

type KfMessage = {
  key: string;
  peer: string | null;
  origin: number;
  type: string;
  content: string;
  time: Date;
  recallTarget: string | null;
  replyAddress: string | null;
  failedTarget: string | null;
  failType: number | null;
};

type KfPage = { cursor: string; hasMore: boolean; messages: KfMessage[] };

function field(node: Record<string, unknown>, name: string, max: number, required: boolean): string {
  const value = node[name];
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    if (required) throw new Error("微信客服响应缺少必要字段");
    return "";
  }
  if (typeof value !== "string" || value.length > max || CONTROL.test(value)) {
    throw new Error("微信客服字段格式无效");
  }
  return value;
}

function parsePage(root: Record<string, unknown>, account: string, accountKey: string, previous: string): KfPage {
  if (!isInt(root.errcode) || root.errcode !== 0) throw new Error("微信客服接口拒绝或响应无效");
  if (!isInt(root.has_more) || root.has_more < 0 || root.has_more > 1) throw new Error("微信客服分页标志无效");
  const hasMore = root.has_more === 1;
  let cursor = field(root, "next_cursor", 1024, false);
  const rawList = root.msg_list;
  if (!Array.isArray(rawList) || rawList.length > 100) throw new Error("微信客服消息页无效");
  if (cursor.trim() === "") {
    if (hasMore || rawList.length > 0) throw new Error("微信客服游标无效");
    cursor = previous;
  }
  if (hasMore && cursor === previous) throw new Error("微信客服游标没有前进");

  const messages: KfMessage[] = [];
  for (const raw of rawList) {
    const item: Record<string, unknown> = isRecord(raw) ? raw : {};
    const id = field(item, "msgid", 512, true);
    const type = field(item, "msgtype", 32, true);
    if (!/^[a-z0-9_]+$/.test(type)) throw new Error("微信客服类型无效");
    const event = type === "event";
    const identity: Record<string, unknown> = event && isRecord(item.event) ? item.event : event ? {} : item;
    if (account !== field(identity, "open_kfid", 128, true)) throw new Error("微信客服账号范围不匹配");
    const external = field(identity, "external_userid", 128, !event);
    const peer = external.trim() === "" ? null : sha256(`KF_PEER:${accountKey}:${external}`);
    if (!isInt(item.send_time)) throw new Error("微信客服时间无效");
    const timestamp = item.send_time;
    if (timestamp <= 0 || timestamp > 4102444800) throw new Error("微信客服时间无效");
    const origin = integer(item.origin, -1);
    if (event ? origin !== 4 : !(origin === 3 || origin === 5)) throw new Error("微信客服消息来源无效");

    let content: string;
    let recall: string | null = null;
    let failedTarget: string | null = null;
    let failType: number | null = null;
    if (event) {
      const kind = field(identity, "event_type", 64, true);
      if (!/^[a-z0-9_]+$/.test(kind)) throw new Error("微信客服事件无效");
      content = `[客服事件] ${kind}`;
      if (kind === "msg_send_fail") {
        if (!peer) throw new Error("发送失败事件缺少会话");
        failedTarget = sha256(`KF_MSG:${accountKey}:${field(identity, "fail_msgid", 512, true)}`);
        failType = integer(identity.fail_type, 0);
      }
      if (kind === "user_recall_msg" || kind === "servicer_recall_msg") {
        if (peer === null) throw new Error("撤回事件缺少会话");
        recall = sha256(`KF_MSG:${accountKey}:${field(identity, "recall_msgid", 512, true)}`);
      }
    } else if (type === "text") {
      const textNode = isRecord(item.text) ? item.text.content : undefined;
      if (typeof textNode !== "string") throw new Error("文本内容无效");
      const text = textNode.replace(/\u0000/g, "");
      const points = Array.from(text);
      content = points.length > 4000 ? points.slice(0, 4000).join("") : text;
    } else {
      content = `[客服 ${type} 消息；本阶段仅保留类型元数据]`;
    }
    messages.push({
      key: sha256(`KF_MSG:${accountKey}:${id}`),
      peer,
      origin,
      type,
      content,
      time: new Date(timestamp * 1000),
      recallTarget: recall, failedTarget, failType,
      replyAddress: origin === 3 && peer && timestamp * 1000 > Date.now() - 48 * 3600_000
        ? sealAddress(accountKey, peer, external) : null,
    });
  }
  return { cursor, hasMore, messages };
}

/* ---------------------------------------------------------------- HTTP 客户端 */

let cachedToken: string | null = null;
let tokenExpiry = 0;

function invalidate(used: string): void {
  if (used === cachedToken) {
    cachedToken = null;
    tokenExpiry = 0;
  }
}

async function accessToken(): Promise<string> {
  const cfg = config();
  if (cachedToken !== null && Date.now() < tokenExpiry) return cachedToken;
  const response = await fetch(
    `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encode(cfg.corpId)}&corpsecret=${encode(cfg.secret)}`,
    { method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000) },
  );
  if (response.status !== 200) throw new Error("微信客服 HTTP 响应异常");
  const node: unknown = JSON.parse(await response.text());
  if (!isRecord(node) || integer(node.errcode, -1) !== 0) throw new Error("微信客服凭证无效");
  const token = node.access_token;
  if (typeof token !== "string" || token.trim() === "") throw new Error("微信客服凭证无效");
  cachedToken = token;
  // expires_in 缺失时按企业微信默认 7200 秒计算，与出站 accessToken 缓存一致，避免缓存立即过期、每次调用都重新取 token。
  tokenExpiry = Date.now() + Math.max(0, integer(node.expires_in, 7200) - 180) * 1000;
  return token;
}

async function boundedText(response: Response, max: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    if (next.value) {
      total += next.value.length;
      if (total > max) {
        await reader.cancel();
        throw new Error("微信客服响应过大");
      }
      chunks.push(next.value);
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

export async function fetchKfPage(cursor: string): Promise<KfPage> {
  const cfg = config();
  if (!kfConfigured()) throw new ApiError(409, "微信客服未启用或未完成独立授权配置");
  if (cursor.length > 1024 || CONTROL.test(cursor)) throw new ApiError(400, "微信客服游标无效");
  try {
    const token = await accessToken();
    const body: Record<string, unknown> = { open_kfid: cfg.account, limit: 100, voice_format: 0 };
    if (cursor.trim() !== "") body.cursor = cursor;
    const response = await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/kf/sync_msg?access_token=${encode(token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json;charset=utf-8" },
        body: JSON.stringify(body),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
      },
    );
    if (response.status !== 200) throw new Error("微信客服 HTTP 响应异常");
    const parsed: unknown = JSON.parse(await boundedText(response, 2 * 1024 * 1024));
    if (!isRecord(parsed)) throw new Error("微信客服响应无效");
    const code = integer(parsed.errcode, -1);
    if (code === 40014 || code === 42001) invalidate(token);
    return parsePage(parsed, cfg.account, kfAccountKey(), cursor);
  } catch {
    throw new ApiError(502, "微信客服同步失败；游标未推进，请核对许可与接口频率限制");
  }
}

/* ---------------------------------------------------------------- 业务 */

export async function kfState(ctx: Ctx): Promise<Record<string, unknown>> {
  rootAdmin(ctx);
  const cfg = config();
  const result: Record<string, unknown> = {
    enabled: cfg.enabled,
    authorized: cfg.authorized,
    configured: kfConfigured(),
    retention_days: cfg.retentionDays,
    mode: "CUSTOMER_SERVICE",
    has_more: false,
  };
  if (kfConfigured()) {
    const row = await optional(
      "SELECT last_attempt_at,last_sync_at,has_more,last_error FROM kf_sync_state WHERE account_key=?",
      kfAccountKey(),
    );
    if (row !== null) Object.assign(result, row);
  }
  return result;
}

export async function kfSync(ctx: Ctx, confirm: boolean): Promise<Record<string, unknown>> {
  const user = ready(ctx);
  if (!confirm) throw new ApiError(400, "须明确确认本次仅同步授权客服账号的会话数据");
  const cfg = config();
  const account = kfAccountKey();
  const lease = randomUUID();
  await execute("INSERT INTO kf_sync_state(account_key) VALUES(?) ON CONFLICT DO NOTHING", account);
  const claim = await optional(
    "UPDATE kf_sync_state SET lease_id=?,lease_until=now()+interval '2 minutes',last_attempt_at=now() " +
    "WHERE account_key=? AND (lease_until IS NULL OR lease_until<=now()) " +
    "AND (last_attempt_at IS NULL OR last_attempt_at<=now()-interval '60 seconds') RETURNING cursor_value",
    lease, account,
  );
  if (!claim) throw new ApiError(429, "正在同步或刚完成拉取，请在一分钟后继续");
  try {
    const page = await fetchKfPage(String(claim.cursor_value ?? ""));
    const earliest = Date.now() - cfg.retentionDays * 86400_000;
    const messages = page.messages.filter(m => m.time.getTime() >= earliest);
    const result = await one("SELECT public.socialtask_apply_kf_page(?,?,?, ?,?::jsonb,?) AS processed",
      account, lease, page.cursor, page.hasMore, JSON.stringify(messages), user.id);
    if (Number(result.processed) < 0) throw new ApiError(409, "同步任务已被接续，请刷新会话");
    return {processed: Number(result.processed), has_more: page.hasMore, mode: "CUSTOMER_SERVICE"};
  } catch (error) {
    await execute(
      "UPDATE kf_sync_state SET last_error='同步失败，游标未推进',lease_id=NULL,lease_until=NULL WHERE account_key=? AND lease_id=?",
      account,
      lease,
    );
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "微信客服同步失败；游标未推进");
  }
}

export async function kfConversations(ctx: Ctx): Promise<Row[]> {
  ready(ctx);
  const id = ctx.query.get("customerId");
  if (id !== null && !/^[1-9][0-9]{0,15}$/.test(id)) throw new ApiError(400, "客户编号无效");
  return list(
    "SELECT m.peer_key,l.customer_id,c.nickname AS customer_name,MAX(m.message_at) AS last_message_at,COUNT(*) AS message_count," +
    "MAX(m.message_at) FILTER (WHERE m.origin=3 AND NOT m.recalled AND m.reply_address IS NOT NULL) AS last_customer_message_at " +
    "FROM kf_messages m LEFT JOIN kf_customer_links l ON l.account_key=m.account_key AND l.peer_key=m.peer_key " +
    "LEFT JOIN customers c ON c.id=l.customer_id WHERE m.account_key=? AND m.peer_key IS NOT NULL " +
    "AND m.message_at>=now()-?*interval '1 day' " + (id === null ? "" : "AND l.customer_id=? ") +
    "GROUP BY m.peer_key,l.customer_id,c.nickname ORDER BY last_message_at DESC,m.peer_key LIMIT ? OFFSET ?",
    kfAccountKey(),config().retentionDays,...(id === null ? [] : [Number(id)]),...listPage(ctx.query),
  );
}

export async function kfMessages(ctx: Ctx): Promise<Row[]> {
  ready(ctx);
  const peer = ctx.params.peer;
  if (peer === undefined || !PEER.test(peer)) throw new ApiError(400, "会话标识无效");
  const before=ctx.query.get("beforeId");
  const size=Number(ctx.query.get("limit")??200);
  if ((before!==null && !/^[1-9][0-9]{0,15}$/.test(before)) || !Number.isSafeInteger(size) || size<1 || size>200) {
    throw new ApiError(400,"消息页码无效");
  }
  const account=kfAccountKey();
  return list(
    "SELECT id,origin,message_type,content,message_at,recalled,CASE WHEN reply_state='SENDING' AND message_at<now()-interval '2 minutes' " +
    "THEN 'UNKNOWN' ELSE reply_state END AS reply_state,reply_error FROM kf_messages WHERE account_key=? AND peer_key=? " +
    "AND message_at>=now()-?*interval '1 day' " +
    (before?"AND (message_at,id)<(SELECT message_at,id FROM kf_messages WHERE account_key=? AND peer_key=? AND id=?) ":"") +
    "ORDER BY message_at DESC,id DESC LIMIT ?",account,peer,config().retentionDays,...(before?[account,peer,Number(before)]:[]),size,
  );
}

export async function kfReply(ctx: Ctx): Promise<Row> {
  const actor = ready(ctx);
  const peer = ctx.params.peer;
  const cfg = config();
  const account = kfAccountKey();
  const requestId = ctx.body.requestId;
  const content = typeof ctx.body.content === "string" ? ctx.body.content.trim() : "";
  if (!PEER.test(peer) || typeof requestId !== "string" ||
      !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(requestId)) {
    throw new ApiError(400, "请指定有效的会话和回复请求编号");
  }
  if (!content || content.includes("\0") || Buffer.byteLength(content, "utf8") > 2048) {
    throw new ApiError(400, "回复正文须在 1 至 2048 个 UTF-8 字节之间");
  }
  const providerId = sha256([account, peer, actor.id, requestId.toLowerCase()].join("/")).slice(0, 32);
  const key = sha256("KF_MSG:" + account + ":" + providerId);
  const claim = object((await one("SELECT public.socialtask_claim_kf_reply(?,?,?,?,?) AS claim",
    account, peer, key, content, actor.id)).claim);
  if (claim.code === "NO_WINDOW") throw new ApiError(409, "请先同步该客户在最近 48 小时内发来的消息");
  if (claim.code === "LIMIT") throw new ApiError(409, "本轮回复已达上限，请等客户再次发来消息");
  if (claim.code === "CONFLICT") throw new ApiError(409, "此请求编号已用于其他回复");
  if (claim.code === "CLAIMED") {
    let state = "FAILED";
    let code: number | null = null;
    try {
      const address = openAddress(account, peer, String(claim.address));
      const token = await accessToken();
      // After a transport failure WeCom may have accepted the message. Keep the original claim.
      state = "UNKNOWN";
      const response = await fetch("https://qyapi.weixin.qq.com/cgi-bin/kf/send_msg?access_token=" + encode(token), {
        method: "POST", headers: {"Content-Type": "application/json"}, cache: "no-store", redirect: "error",
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({touser: address, open_kfid: cfg.account, msgid: providerId, msgtype: "text", text: {content}}),
      });
      if (response.ok) {
        const reply: unknown = JSON.parse(await boundedText(response, 65536));
        if (isRecord(reply) && isInt(reply.errcode)) {
          code = reply.errcode;
          if (code === 40014 || code === 42001) invalidate(token);
          if (code !== 0) state = "FAILED";
          else if (reply.msgid === providerId) state = "ACCEPTED";
        }
      }
    } catch {
      // The state at the failure boundary distinguishes an unsubmitted request from an uncertain send.
    }
    await execute("UPDATE kf_messages SET reply_state=?,reply_error=? WHERE id=? AND reply_state='SENDING'", state, code, claim.id);
  } else if (claim.code !== "REPLAY") throw new ApiError(502, "微信客服回复记录异常");
  return one("SELECT id,CASE WHEN reply_state='SENDING' AND message_at<now()-interval '2 minutes' " +
    "THEN 'UNKNOWN' ELSE reply_state END AS reply_state,reply_error FROM kf_messages WHERE id=?", claim.id);
}

/** Explicit operator confirmation links two identity spaces. A renamed contact cannot change the target. */
export async function linkKfCustomer(ctx: Ctx): Promise<Row> {
  const actor = ready(ctx);
  const peer = ctx.params.peer;
  const target = ctx.body.customerId;
  if (!PEER.test(peer) || (target !== null && (!Number.isSafeInteger(target) || Number(target)<1))) throw new ApiError(400,"请选定客户档案");
  const expected = ctx.body.previousCustomerId;
  if (expected !== null && (!Number.isSafeInteger(expected) || Number(expected)<1)) throw new ApiError(400,"原关联无效");
  const account = kfAccountKey();
  if (target === null) {
    const removed=await execute("DELETE FROM kf_customer_links WHERE account_key=? AND peer_key=? AND customer_id=?",account,peer,expected);
    if (!removed) throw new ApiError(409,"关联已变化，请刷新后重试");
    return {customer_id:null};
  }
  const row = await optional(
    `INSERT INTO kf_customer_links(account_key,peer_key,customer_id,actor_id)
     SELECT ?,?,c.id,? FROM customers c WHERE c.id=? AND c.status<>'MERGED'
       AND EXISTS(SELECT 1 FROM kf_messages WHERE account_key=? AND peer_key=? AND message_at>=now()-?*interval '1 day')
       AND EXISTS(SELECT 1 WHERE ?::bigint IS NULL OR
         EXISTS(SELECT 1 FROM kf_customer_links WHERE account_key=? AND peer_key=? AND customer_id=?))
     ON CONFLICT (account_key,peer_key) DO UPDATE SET customer_id=excluded.customer_id,actor_id=excluded.actor_id
       WHERE kf_customer_links.customer_id=excluded.customer_id OR kf_customer_links.customer_id=?
     RETURNING customer_id`,account,peer,actor.id,target,account,peer,config().retentionDays,expected,account,peer,expected,expected,
  );
  if (!row) throw new ApiError(409,"客户或会话关联已更新，请刷新后重试");
  return row;
}
