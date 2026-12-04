import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { archiveBatches } from "../apps/web/src/lib/archive-batches.mjs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function endpoint(value) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback) || url.username || url.password || url.hash) {
    throw new Error("采集地址与后台地址须使用 HTTPS（本机测试可使用 HTTP），凭证请放在环境变量");
  }
  return url;
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// A checkpoint is immutable once published. Concurrent collectors or a process exiting between
// importing and checkpointing can replay a page without overwriting a newer checkpoint.
async function checkpoint(path, value) {
  const temp = path + "." + randomUUID() + ".tmp";
  await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  try {
    await link(temp, path);
    return value;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return readJson(path);
  } finally {
    await unlink(temp);
  }
}

async function requestJson(url, token, payload, retries, wait) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  if (payload) headers["Content-Type"] = "application/json";
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method: payload ? "POST" : "GET", headers, redirect: "manual", signal: AbortSignal.timeout(30_000),
        body: payload ? JSON.stringify(payload) : undefined,
      });
    } catch (error) {
      if (attempt === retries) throw new Error((payload ? "后台导入" : "采集服务") + "网络请求失败", { cause: error });
      await wait(500 * 2 ** attempt);
      continue;
    }
    if (response.ok) return response.json();
    const status = response.status;
    const retryAfter = Number(response.headers.get("retry-after"));
    if (attempt < retries && (status === 429 || status >= 500)) {
      await response.body?.cancel();
      await wait(Math.min(30_000, Math.max(retryAfter * 1000 || 0, 500 * 2 ** attempt)));
      continue;
    }
    // Only surface our own API's documented error field. URLs and token-bearing redirects stay private.
    const message = payload && status >= 400 ? (await response.json().catch(() => ({}))).error : null;
    throw new Error((payload ? "后台导入" : "采集服务") + "返回 HTTP " + status + (typeof message === "string" ? "，" + message : ""));
  }
}

export async function pullArchive({ source, apiBase, checkpointDir, sourceToken, accessToken, retries = 3, wait = delay }) {
  if (!accessToken || !checkpointDir) throw new Error("请提供 SOCIALTASK_ACCESS_TOKEN 和断点目录");
  const from = endpoint(source);
  if (from.searchParams.has("cursor")) throw new Error("起始地址请省略 cursor 参数，程序会从断点恢复");
  const to = endpoint(apiBase);
  if (to.search) throw new Error("后台 API 根地址不能带查询参数");
  to.pathname = to.pathname.replace(/\/+$/, "") + "/governance/import";
  const dir = resolve(checkpointDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const fingerprint = hash([from.href, to.href]);
  const metadata = await checkpoint(join(dir, "source.json"), { version: 1, fingerprint });
  if (metadata?.version !== 1 || metadata.fingerprint !== fingerprint) throw new Error("断点目录属于另一数据源或后台");

  const seen = new Set();
  const summary = { pages: 0, works: 0, comments: 0, resumedPages: 0 };
  let cursor = null;
  do {
    const key = hash(cursor);
    if (seen.has(key)) throw new Error("采集服务游标循环，请核对源服务的分页");
    seen.add(key);
    const file = join(dir, key + ".json");
    let saved = await readJson(file);
    if (saved) summary.resumedPages++;
    else {
      const url = new URL(from);
      if (cursor !== null) url.searchParams.set("cursor", cursor);
      const page = await requestJson(url, sourceToken, null, retries, wait);
      if (page?.nextCursor !== null && (typeof page?.nextCursor !== "string" || !page.nextCursor.trim())) {
        throw new Error("每个采集页须含 nextCursor，末页应为 null");
      }
      if (page.nextCursor !== null && seen.has(hash(page.nextCursor))) throw new Error("采集服务返回了重复游标");
      const stats = { nextCursor: page.nextCursor, works: 0, comments: 0 };
      for (const batch of archiveBatches(page)) {
        const result = await requestJson(to, accessToken, batch, retries, wait);
        if (result.work_count !== batch.works.length || result.comment_count !== batch.comments.length) {
          throw new Error("后台导入回执与本批数量不符，保留上个断点");
        }
        stats.works += result.work_count;
        stats.comments += result.comment_count;
      }
      saved = await checkpoint(file, stats);
      if (saved?.nextCursor !== stats.nextCursor) throw new Error("同时读取的源快照发生变化，请核对源服务分页");
    }
    if (!saved || !Number.isSafeInteger(saved.works) || !Number.isSafeInteger(saved.comments) ||
      saved.works < 0 || saved.comments < 0 || (saved.nextCursor !== null && (typeof saved.nextCursor !== "string" || !saved.nextCursor))) {
      throw new Error("采集断点格式无效");
    }
    summary.pages++;
    summary.works += saved.works;
    summary.comments += saved.comments;
    cursor = saved.nextCursor;
  } while (cursor !== null);
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { source: { type: "string" }, api: { type: "string" }, checkpoint: { type: "string" } } });
    if (!values.source || !values.api || !values.checkpoint) {
      throw new Error("用法：node scripts/pull-content-archive.mjs --source <采集服务地址> --api <后台 /api/v1 地址> --checkpoint <断点目录>");
    }
    const result = await pullArchive({ source: values.source, apiBase: values.api, checkpointDir: values.checkpoint,
      sourceToken: process.env.SOCIALTASK_SOURCE_TOKEN, accessToken: process.env.SOCIALTASK_ACCESS_TOKEN });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
