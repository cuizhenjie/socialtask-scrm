import { requestId } from "./request-id";
import { api } from "./api";

type Purpose = "CONTENT" | "PRIVATE_MESSAGE" | "TICKET_MEDIA";
const keys = new WeakMap<File, Partial<Record<Purpose, string>>>();
const LIMITS: Record<Purpose, number> = {
  CONTENT: 5 * 1024 * 1024,
  PRIVATE_MESSAGE: 5 * 1024 * 1024,
  TICKET_MEDIA: 50 * 1024 * 1024,
};

export function uploadAttachment(file: File, purpose: Purpose, viewerId?: string) {
  const limit = LIMITS[purpose];
  if (file.size === 0 || file.size > limit) {
    const mb = Math.floor(limit / 1024 / 1024);
    throw new Error(purpose === "TICKET_MEDIA" ? `请选择 ${mb} MB 以内的非空图片/视频/音频文件` : `请选择 ${mb} MB 以内的非空图片`);
  }
  const byPurpose = keys.get(file) ?? {};
  const key = byPurpose[purpose] ?? (byPurpose[purpose] = requestId());
  keys.set(file, byPurpose);
  const body = new FormData();
  body.set("purpose", purpose);
  body.set("file", file);
  const headers = new Headers({ "Idempotency-Key": key });
  if (viewerId !== undefined) headers.set("x-socialtask-viewer-id", viewerId);
  return api<{ id: number }>(`attachments?purpose=${purpose}`, { method: "POST", body, headers });
}
