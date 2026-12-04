import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ApiError } from "./errors";

export function masterKey(): Buffer | null {
  const encoded = process.env.SOCIALTASK_CONFIG_KEY ?? "";
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  try {
    const key = Buffer.from(encoded, "base64");
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

export function encryptSecret(clear: string, context: string): string {
  const key = masterKey();
  if (!key) throw new ApiError(503, "配置主密钥未设置");
  try {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const body = Buffer.concat([cipher.update(clear, "utf8"), cipher.final()]);
    return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64");
  } catch {
    throw new ApiError(503, "凭据加密失败");
  }
}

export function decryptSecret(encrypted: string, context: string): string {
  const key = masterKey();
  if (!key) throw new ApiError(503, "配置主密钥未设置");
  try {
    const data = Buffer.from(encrypted, "base64");
    if (data.length < 29) throw new Error("short");
    const nonce = data.subarray(0, 12);
    const tag = data.subarray(data.length - 16);
    const body = data.subarray(12, data.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    throw new ApiError(503, "凭据解密失败，请恢复正确主密钥或显式重新设置凭据");
  }
}
