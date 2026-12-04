import { AsyncLocalStorage } from "node:async_hooks";
import { appSetting, appSecretUsable } from "./wecom-app-config";
import { createHash } from "node:crypto";
import { ApiError } from "./errors";

const botIdentity = new AsyncLocalStorage<boolean>();
export const botCorpId = () => (process.env.WECOM_CORP_ID ?? "").trim();
export const appCorpId = () => (appSetting("WECOM_CORP_ID") ?? "").trim();
export const wecomCorpId = () => botIdentity.getStore() ? botCorpId() : appCorpId();
export const withBotIdentity = <T>(work: () => T) => botIdentity.run(true, work);
const appSecret = () => (appSetting("WECOM_AGENT_SECRET") ?? "").trim();
const dedicatedContactSecret = () => wecomCorpId() === (process.env.WECOM_CORP_ID ?? "").trim() ? process.env.WECOM_CONTACT_SECRET?.trim() : undefined;
const contactSecret = () => dedicatedContactSecret() || appSecret();
const enabled = () => /^(true|on|yes|1)$/i.test((appSetting("WECOM_ENABLED") ?? "").trim());
export const wecomContactConfigured = () => Boolean(enabled() && wecomCorpId() && (dedicatedContactSecret() || appSecretUsable("WECOM_AGENT_SECRET")));
export const wecomDirectoryConfigured = () => Boolean(enabled() && wecomCorpId() && appSecretUsable("WECOM_AGENT_SECRET"));

// An interrupted run must resume with the same application's visibility.
export function directoryCredentialScope(scope: "organization" | "customers") {
  return createHash("sha256").update(JSON.stringify([wecomCorpId(),scope,scope === "customers" ? contactSecret() : appSecret()])).digest("hex");
}

export class WecomApiRejection extends ApiError {
  constructor(readonly code: number) {
    super(502, `企业微信拒绝请求（错误码 ${code}），请核对应用权限、可信 IP 与成员可见范围`);
  }
}

// The protected API has not accepted a request when obtaining its credential fails.
export class WecomTokenUnavailable extends ApiError {
  readonly providerCode: number | null;

  constructor(error: unknown) {
    const detail = error instanceof ApiError ? error.message : "企业微信凭据请求失败";
    super(error instanceof ApiError ? error.status : 502, detail);
    this.providerCode = error instanceof WecomApiRejection ? error.code : null;
  }
}

type Payload = Record<string, unknown>;
type RequestBody = Payload | (() => Promise<Payload>);
type Credential = "directory" | "contact";
type Token = { corp: string; secret: string; value: string; expires: number };
const tokens = new Map<Credential, Token>();
const host = "https://qyapi.weixin.qq.com/cgi-bin/";

async function request(path: string, query: URLSearchParams, body?: Payload): Promise<Payload> {
  let node: Payload;
  try {
    const response = await fetch(`${host}${path}?${query}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error();
    node = await response.json();
  } catch {
    throw new ApiError(502, "未收到有效的企业微信响应，请检查网络及可信 IP");
  }
  if (!node || !Number.isInteger(node.errcode)) throw new ApiError(502, "企业微信响应缺少有效状态码");
  if (node.errcode !== 0) throw new WecomApiRejection(Number(node.errcode));
  return node;
}

async function acquireToken(corp: string, secret: string): Promise<Token> {
  try {
    const result = await request("gettoken", new URLSearchParams({ corpid: corp, corpsecret: secret }));
    if (typeof result.access_token !== "string" || !result.access_token.trim()) throw new ApiError(502, "企业微信未返回访问凭证");
    const lifetime = Math.max(0, Number(result.expires_in ?? 7200) - 180);
    return { corp, secret, value: result.access_token, expires: Date.now() + lifetime * 1000 };
  } catch (error) {
    throw new WecomTokenUnavailable(error);
  }
}

async function authenticated(kind: Credential, path: string, args: Record<string, string>, body?: RequestBody): Promise<Payload> {
  const corp = wecomCorpId();
  const secret = kind === "contact" ? contactSecret() : appSecret();
  if (!enabled() || !corp || !secret) throw new WecomTokenUnavailable(new ApiError(503, "请配置企业微信 CorpID、应用 Secret 并启用企业微信"));
  let token = tokens.get(kind);
  for (let attempt = 0; ; attempt++) {
    if (!token || token.corp !== corp || token.secret !== secret || token.expires <= Date.now()) {
      token = await acquireToken(corp, secret);
      tokens.set(kind, token);
    }
    const payload = typeof body === "function" ? await body() : body;
    try {
      return await request(path, new URLSearchParams({ ...args, access_token: token.value }), payload);
    } catch (error) {
      if (attempt || !(error instanceof WecomApiRejection) || ![40014, 42001].includes(error.code)) throw error;
      if (tokens.get(kind) === token) tokens.delete(kind);
      token = undefined;
    }
  }
}

export function wecomOrganizationRequest(path: "department/list" | "user/list", args: Record<string, string> = {}) {
  return authenticated("directory", path, args);
}

const contactPaths = new Set([
  "externalcontact/get_follow_user_list", "externalcontact/batch/get_by_user",
  "externalcontact/add_msg_template", "externalcontact/get_groupmsg_send_result", "externalcontact/cancel_groupmsg_send",
]);

export function wecomContactRequest(path: string, body?: RequestBody): Promise<Payload> {
  if (!contactPaths.has(path)) throw new Error("未知企微客户联系接口");
  return authenticated("contact", path, {}, body);
}
