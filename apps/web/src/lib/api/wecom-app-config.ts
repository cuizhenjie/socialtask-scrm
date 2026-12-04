import { AsyncLocalStorage } from "node:async_hooks";
import { object, optional } from "./db";
import { ApiError } from "./errors";
import { decryptSecret, encryptSecret, masterKey } from "./secret-box";
import type { Ctx } from "./dispatch";

const flags = {
  enabled: "WECOM_ENABLED",
  mediaEnabled: "WECOM_MEDIA_ENABLED",
  callbackEnabled: "WECOM_CALLBACK_ENABLED",
  oauthEnabled: "WECOM_OAUTH_ENABLED",
} as const;
const secretFields = {
  secret: "WECOM_AGENT_SECRET",
  callbackToken: "WECOM_CALLBACK_TOKEN",
  aesKey: "WECOM_ENCODING_AES_KEY",
} as const;
type SecretName = typeof secretFields[keyof typeof secretFields];
type Values = Record<string, string>;
type Profile = { version: number; values: Values; ciphers: Values; agents: Record<string, number>; installed: boolean };
const empty: Profile = { version: 0, values: {}, ciphers: {}, agents: {}, installed: true };
const profiles = new AsyncLocalStorage<Profile>();
const current = () => profiles.getStore() ?? empty;
export const appProfileVersion = () => current().version;
export const hasAppSettingsSchema = () => current().installed;
const isOn = (value?: string) => /^(true|on|yes|1)$/i.test(value?.trim() ?? "");

export async function withWecomApp<T>(work: () => Promise<T>): Promise<T> {
  if (profiles.getStore()) return work();
  let row;
  try {
    row = await optional("SELECT version,public_config,secret_ciphers,known_agents FROM public.wecom_app_settings WHERE id=1");
  } catch (error) {
    // Older installations can continue to use deployment credentials before migration.
    if (error instanceof ApiError && error.dbCode === "42P01") {
      return profiles.run({ ...empty, installed: false }, work);
    }
    throw error;
  }
  const profile = row ? { version: Number(row.version), values: object(row.public_config) as Values,
    ciphers: object(row.secret_ciphers) as Values, agents: object(row.known_agents) as Record<string, number>, installed: true } : empty;
  return profiles.run(profile, work);
}

function identity(values: Values) {
  const corp = values.WECOM_CORP_ID ?? process.env.WECOM_CORP_ID ?? "";
  const agent = values.WECOM_AGENT_ID ?? process.env.WECOM_AGENT_ID ?? "";
  return JSON.stringify([corp.trim(), Number(agent) || 0]);
}
function credentialContext(values: Values, field: SecretName) {
  return "socialtask:wecom-app:" + identity(values) + ":" + field;
}
function inheritedSecret(field: SecretName, values: Values) {
  return identity(values) === identity({}) ? process.env[field]?.trim() : undefined;
}

export function appSecretConfigured(field: SecretName, profile = current()): boolean {
  if (profile.ciphers[field]) return true;
  const value = inheritedSecret(field, profile.values);
  return field === "WECOM_ENCODING_AES_KEY" ? /^[A-Za-z0-9+/]{43}$/.test(value ?? "") : Boolean(value);
}

export function deploymentCorpMatches() {
  const pinned = process.env.WECOM_CORP_ID?.trim();
  return !pinned || pinned === (appSetting("WECOM_CORP_ID") ?? "").trim();
}
export function appSecretUsable(field: SecretName) {
  try {
    return appSecretConfigured(field) && Boolean(appSetting(field));
  } catch {
    return false;
  }
}

export function appSetting(name: string): string | undefined {
  const profile = current();
  if (Object.values(secretFields).includes(name as SecretName)) {
    const field = name as SecretName;
    const cipher = profile.ciphers[field];
    return cipher ? decryptSecret(cipher, credentialContext(profile.values, field)) : inheritedSecret(field, profile.values);
  }
  return profile.values[name] ?? process.env[name];
}

export function appProfileView() {
  const profile = current();
  const publicUrl = appSetting("APP_PUBLIC_URL") ?? "";
  return {
    version: profile.version, schemaReady: profile.installed, keyReady: masterKey() !== null,
    corpId: (appSetting("WECOM_CORP_ID") ?? "").trim(), agentId: Number(appSetting("WECOM_AGENT_ID")) || 0,
    publicUrl: httpsOrigin(publicUrl) ? new URL(publicUrl).origin : "",
    enabled: isOn(appSetting(flags.enabled)), mediaEnabled: isOn(appSetting(flags.mediaEnabled)),
    oauthEnabled: isOn(appSetting(flags.oauthEnabled)), callbackEnabled: isOn(appSetting(flags.callbackEnabled)),
    credentialError: Object.values(secretFields).some(field => profile.ciphers[field] && !appSecretUsable(field)),
    secretConfigured: appSecretConfigured(secretFields.secret),
    callbackTokenConfigured: appSecretConfigured(secretFields.callbackToken),
    aesKeyConfigured: appSecretConfigured(secretFields.aesKey),
  };
}

function httpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/";
  } catch {
    return false;
  }
}

export async function saveWecomApp(ctx: Ctx) {
  if (ctx.user?.role !== "admin") throw new ApiError(403, "仅系统管理员可以修改企业微信配置");
  const previous = current();
  if (!previous.installed) throw new ApiError(503, "请先运行企业微信应用配置数据库迁移");
  const input = ctx.body;
  if (!input || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion !== previous.version) {
    throw new ApiError(409, "配置版本已变化，请重新读取后再保存");
  }
  const values: Values = {};
  for (const [key, name] of Object.entries(flags)) {
    if (typeof input[key] !== "boolean") throw new ApiError(400, "请选择要启用的应用功能");
    values[name] = String(input[key]);
  }
  const { enabled, mediaEnabled, callbackEnabled, oauthEnabled } = input;
  const needApp = enabled || mediaEnabled || oauthEnabled;
  if (typeof input.corpId !== "string" || (input.publicUrl !== undefined && typeof input.publicUrl !== "string")) throw new ApiError(400, "企业与地址格式无效");
  const corp = input.corpId.trim(), agent = input.agentId;
  if ((corp && !/^[A-Za-z0-9_-]{1,128}$/.test(corp)) || (!corp && (needApp || callbackEnabled))) throw new ApiError(400, "请填写有效的企业 ID");
  if (typeof agent !== "number" || !Number.isSafeInteger(agent) || agent < 0 || agent > 2147483647 || (!agent && needApp)) throw new ApiError(400, "请填写有效的应用 AgentID");
  values.WECOM_CORP_ID = corp;
  values.WECOM_AGENT_ID = String(agent);
  const old = appProfileView();
  const url = typeof input.publicUrl === "string" ? input.publicUrl.trim() : old.publicUrl;
  if ((url || callbackEnabled || oauthEnabled) && (url.length > 2048 || !httpsOrigin(url))) throw new ApiError(400, "回调与登录需要 HTTPS 公网根地址");
  if (url) values.APP_PUBLIC_URL = new URL(url).origin;
  else if (old.publicUrl || previous.values.APP_PUBLIC_URL !== undefined) values.APP_PUBLIC_URL = "";
  if (old.corpId && corp !== old.corpId && ((process.env.WECOM_CORP_ID?.trim() && isOn(process.env.WECOM_BOT_ENABLED)) || isOn(process.env.WECOM_KF_ENABLED))) {
    throw new ApiError(409, "机器人或微信客服正在使用当前企业，请先在部署环境中完成这些通道的企业切换");
  }
  const agents = { ...previous.agents };
  if (old.corpId && old.agentId > 0) agents[old.corpId] = old.agentId;
  if (corp && agent) agents[corp] = agent;
  const ciphers = identity(values) === identity(previous.values) ? { ...previous.ciphers } : {};
  for (const [key, field] of Object.entries(secretFields)) {
    const value = input[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string" || value.length > 2048 || !/^[!-~]+$/.test(value) ||
        (key === "aesKey" && !/^[A-Za-z0-9+/]{43}$/.test(value))) throw new ApiError(400, key === "aesKey" ? "EncodingAESKey 必须是 43 位 Base64 字符" : "密钥格式无效");
    ciphers[field] = encryptSecret(value, credentialContext(values, field));
  }
  const next = { version: previous.version + 1, values, ciphers, agents, installed: true };
  if (needApp && !appSecretConfigured(secretFields.secret, next)) throw new ApiError(400, "请填写当前应用的 Secret");
  if (callbackEnabled && (!appSecretConfigured(secretFields.callbackToken, next) || !appSecretConfigured(secretFields.aesKey, next))) {
    throw new ApiError(400, "接收消息需要当前应用的回调 Token 和 EncodingAESKey");
  }
  const invalidCipher = profiles.run(next, () =>
    (needApp && !appSecretUsable(secretFields.secret)) ||
    (callbackEnabled && (!appSecretUsable(secretFields.callbackToken) || !appSecretUsable(secretFields.aesKey))));
  if (invalidCipher) throw new ApiError(503, "当前主密钥无法解密所选功能的凭据，请恢复主密钥或重新输入相应凭据");
  const result = await optional(
    "SELECT public.socialtask_save_wecom_app_profile(?,?::jsonb,?::jsonb,?::jsonb,?,?,?) AS version",
    previous.version, JSON.stringify(values), JSON.stringify(ciphers), JSON.stringify(agents), ctx.user.id, old.corpId, old.agentId,
  );
  if (result?.version === -2) throw new ApiError(409, "旧回调会话尚无可核对的 AgentID。请从原应用发送一条消息后再轮换回调密钥");
  if (result?.version === -1) throw new ApiError(409, "当前企业已有其他应用的聊天记录。更换 AgentID 需先迁移会话，当前应用的 Secret 可以直接更新");
  if (!result?.version) throw new ApiError(409, "配置已被其他管理员更新，请重新读取后再保存");
  return profiles.run(next, appProfileView);
}
