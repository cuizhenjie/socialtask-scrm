import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pullArchive } from "./pull-content-archive.mjs";

const json = (response, status, data) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(data));
};

async function server(t, handler) {
  const http = createServer(handler);
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  t.after(() => new Promise(resolve => http.close(resolve)));
  return "http://127.0.0.1:" + http.address().port;
}

async function setting(t) {
  const checkpointDir = await mkdtemp(join(tmpdir(), "socialtask-archive-test-"));
  t.after(() => rm(checkpointDir, { force: true, recursive: true }));
  return { checkpointDir, sourceToken: "fixture-source", accessToken: "fixture-admin", retries: 1, wait: async () => {} };
}

test("全量来源按页导入，失败从断点续跑，重试和两端凭证互相独立", async t => {
  const options = await setting(t);
  const visited = [], batches = [];
  let allowTail = false, firstFailure = true;
  const source = await server(t, (req, res) => {
    assert.equal(req.headers.authorization, "Bearer fixture-source");
    const cursor = new URL(req.url, "http://test").searchParams.get("cursor");
    visited.push(cursor);
    if (firstFailure) { firstFailure = false; return json(res, 503, {}); }
    if (cursor === null) return json(res, 200, { platform: "douyin", works: [{ externalWorkId: "w" }], nextCursor: "https://other.invalid/?p=2" });
    return json(res, 200, { platform: "douyin", comments: Array.from({ length: 502 }, (_, i) => ({ externalCommentId: String(i) })), nextCursor: null });
  });
  const sink = await server(t, async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer fixture-admin");
    assert.equal(req.url, "/api/v1/governance/import");
    let raw = "";
    for await (const part of req) raw += part;
    const page = JSON.parse(raw);
    const n = page.comments.length;
    batches.push(n);
    if (n === 2 && !allowTail) return json(res, 409, { error: "来源冲突" });
    json(res, 200, { work_count: page.works.length, comment_count: n });
  });
  Object.assign(options, { source, apiBase: sink + "/api/v1" });
  await assert.rejects(pullArchive(options), /409/);
  allowTail = true;
  assert.deepEqual(await pullArchive(options), { pages: 2, works: 1, comments: 502, resumedPages: 1 });
  assert.deepEqual(await pullArchive(options), { pages: 2, works: 1, comments: 502, resumedPages: 2 });
  assert.deepEqual(visited, [null,null,"https://other.invalid/?p=2","https://other.invalid/?p=2"]);
  assert.deepEqual(batches, [0,500,2,500,2]);
  await assert.rejects(pullArchive({ ...options, source: source + "/changed" }), /另一数据源/);
});

test("重复游标和 302 中止采集，外部跳转不收到凭证", async t => {
  const options = await setting(t);
  let mode = "cycle", leakedRequests = 0;
  const other = await server(t, (_req, res) => { leakedRequests++; json(res, 200, {}); });
  const source = await server(t, (_req, res) => {
    if (mode === "redirect") { res.writeHead(302, { location: other }); res.end(); }
    else json(res, 200, { platform: "douyin", works: [], comments: [], nextCursor: "same" });
  });
  Object.assign(options, { source, apiBase: other });
  await assert.rejects(pullArchive(options), /重复游标/);
  mode = "redirect";
  await assert.rejects(pullArchive(options), /HTTP 302/);
  assert.equal(leakedRequests, 0);
});

test("空页须有明确的数据数组和末页标记，格式异常可修正后重读", async t => {
  const options = await setting(t);
  let data = { platform: "douyin", records: [{ id: 1 }], nextCursor: null }, calls = 0;
  const source = await server(t, (_req, res) => { calls++; json(res, 200, data); });
  Object.assign(options, { source, apiBase: source + "/api/v1" });
  await assert.rejects(pullArchive(options), /works 或 comments/);
  data = { platform:"douyin", comments:[] };
  await assert.rejects(pullArchive(options), /nextCursor/);
  data.nextCursor = null;
  assert.deepEqual(await pullArchive(options), { pages:1,works:0,comments:0,resumedPages:0 });
  assert.equal(calls,3);
});
