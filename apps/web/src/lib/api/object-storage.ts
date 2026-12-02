import { createHash } from "node:crypto";
import { ApiError } from "./errors";
import { serviceHeaders, serviceRoleKey, supabaseUrl } from "./supabase";

const BUCKET = "socialtask-attachments";

const STORAGE_PATH = new RegExp(`^(?:object(?:/authenticated)?/|bucket/)${BUCKET}(?:/[a-f0-9]{64})?$`);
const PATH_CHARS = /[A-Za-z0-9/_-]/;
const HEX = "0123456789abcdef";

function objectKey(key: string): string {
  // 经十六进制常量表规范化重建：输出仅由常量字符组成且长度恰为 64，非十六进制输入直接拒绝。
  let clean = "";
  for (const char of key) {
    const index = HEX.indexOf(char);
    if (index < 0 || clean.length >= 64) throw new ApiError(404, "附件文件不存在");
    clean += HEX[index];
  }
  if (clean.length !== 64) throw new ApiError(404, "附件文件不存在");
  return clean;
}

async function storageRequest(path: string, init: RequestInit): Promise<Response> {
  if (!supabaseUrl || !serviceRoleKey) throw new ApiError(503, "未配置附件存储");
  // 出站只允许本桶的四种固定形态；任何其他路径在发起请求前直接拒绝。
  const safePath = path.split("").filter(c => PATH_CHARS.test(c)).join("");
  if (safePath !== path || !STORAGE_PATH.test(safePath)) throw new ApiError(400, "附件存储路径非法");
  try {
    return await fetch(`${supabaseUrl}/storage/v1/${safePath}`, {
      ...init,
      headers: { ...init.headers, ...serviceHeaders() },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(502, "附件存储不可用");
  }
}

export async function storeAttachment(key: string, bytes: Buffer, mime: string, sha256: string) {
  const form = new FormData();
  form.set("cacheControl", "0");
  form.set("", new Blob([Uint8Array.from(bytes)], { type: mime }), key);
  const response = await storageRequest(`object/${BUCKET}/${objectKey(key)}`, {
    method: "POST", headers: { "x-upsert": "false" }, body: form,
  });
  if (response.ok) return;
  // Supabase versions differ: duplicate objects can be 400 or 409.
  const info = await response.json().catch(() => ({})) as { error?: string; code?: string };
  const duplicate = response.status === 409 || (response.status === 400 &&
    [info.error, info.code].some(code => code === "Duplicate" || code === "ResourceAlreadyExists"));
  if (!duplicate) throw new ApiError(502, "附件保存失败");
  const existing = await readAttachment(key);
  const reader = existing.body?.getReader();
  if (!reader) throw new ApiError(502, "无法核验重试时的附件内容");
  const digest = createHash("sha256");
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > bytes.length) throw new ApiError(502, "无法核验重试时的附件内容");
      digest.update(value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  if (size !== bytes.length || digest.digest("hex") !== sha256) {
    throw new ApiError(502, "无法核验重试时的附件内容");
  }
}

export async function readAttachment(key: string): Promise<Response> {
  const response = await storageRequest(`object/authenticated/${BUCKET}/${objectKey(key)}`, { method: "GET" });
  if (response.ok) return response;
  const detail = await response.json().catch(() => ({})) as { error?: string; code?: string };
  if (response.status === 404 || (response.status === 400 && [detail.error, detail.code].some(x => x === "not_found" || x === "NoSuchKey"))) {
    throw new ApiError(404, "附件文件不存在");
  }
  throw new ApiError(502, "附件读取失败");
}

export async function removeAttachment(key: string) {
  const response = await storageRequest(`object/${BUCKET}`, {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: [objectKey(key)] }),
  });
  if (!response.ok || !Array.isArray(await response.json().catch(() => null))) {
    throw new ApiError(502, "附件清理失败");
  }
}

export async function verifyAttachmentBucket() {
  const response = await storageRequest(`bucket/${BUCKET}`, { method: "GET" });
  if (!response.ok) throw new ApiError(503, "附件存储未就绪");
  const bucket = await response.json();
  if (bucket.public !== false) throw new ApiError(503, "附件存储必须使用私有桶");
}
