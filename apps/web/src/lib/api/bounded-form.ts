import { ApiError } from "./errors";

export async function boundedForm(request: Request, limit: number) {
  const type = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data(?:;|$)/i.test(type) || !request.body) throw new ApiError(400, "请使用 multipart 上传文件");
  if (Number(request.headers.get("content-length")) > limit + 64 * 1024) throw new ApiError(413, `上传请求超过 ${Math.floor(limit / 1024 / 1024)} MB 文件限制`);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit + 64 * 1024) {
        void reader.cancel().catch(() => undefined);
        throw new ApiError(413, `上传请求超过 ${Math.floor(limit / 1024 / 1024)} MB 文件限制`);
      }
      chunks.push(value);
    }
    return await new Response(Buffer.concat(chunks, length), { headers: { "Content-Type": type } }).formData();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "上传请求不完整或格式错误");
  } finally {
    reader.releaseLock();
  }
}
