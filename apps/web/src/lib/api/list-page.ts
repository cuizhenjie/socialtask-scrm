import { ApiError } from "./errors";

export function listPage(query: URLSearchParams) {
  const page = Number(query.get("page") ?? 1);
  const size = Number(query.get("pageSize") ?? 500);
  const offset = (page - 1) * size;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(size) || size < 1 || size > 500 || !Number.isSafeInteger(offset)) {
    throw new ApiError(400, "页码或每页数量无效（每页 1 至 500 条）");
  }
  return [size, offset];
}
