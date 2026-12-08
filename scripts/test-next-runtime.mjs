// Isolated PostgreSQL engine (PGlite) + synthetic HTTP Data API and Storage, real Next standalone.
// No production URL, credentials or external requests are used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const requireWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { PGlite } = requireWeb("@electric-sql/pglite");
const sharp = requireWeb("sharp");
const pg = new PGlite();
const service = "fixture-service-role";
const cron = "fixture-cron-token-is-not-a-real-secret";
const corp = "ww-qa-only";
const cbToken = process.env.SOCIALTASK_UI_QA === "1" ? "socialtask-qa-callback-only" : "fixture-callback";
const aes = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const password = "isolated-password-01";
const standby = "backup-test-password";
const objects = new Map();
const rpcErrors = [];
let gateway, child, wecomMock, botFallbackMock, appLog = "", brokenStorage = false, failFinish = "", statusReport = 0;
const forward = /^\/rest\/v1\/rpc\/(api_query|api_exec)$/;
const gatewayRequests = [];
const bucket = "socialtask-attachments";
const reply = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};
const start = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
const execSql = async (name) => pg.exec(await readFile(new URL("../supabase/" + name, import.meta.url), "utf8"));

try {
  await pg.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);");
  await execSql("bootstrap.sql");
  await execSql("migrations/20261127_next_runtime.sql");
  await execSql("storage.sql");
  await execSql("migrations/20261130_atomic_publish_batch.sql");
  await execSql("migrations/20261130_atomic_publish_batch.sql");
  await execSql("migrations/20261128_attachment_uploads.sql");
  await execSql("migrations/20261130_wecom_broadcast.sql");
  await execSql("migrations/20261201_wecom_bot.sql");
  await execSql("migrations/20261201_wecom_bot.sql");
  await execSql("migrations/20261202_wecom_bot_worker_status.sql");
  await execSql("migrations/20261202_wecom_bot_worker_status.sql");
  await execSql("migrations/20261203_p0_identity_transactions.sql");
  await execSql("migrations/20261203_p0_identity_transactions.sql"); // safe re-application
  await execSql("migrations/20261204_delete_task.sql");
  await execSql("migrations/20261204_delete_task.sql");
  for (const name of ["20261204_wecom_directory","20261204_content_governance","20261204_wecom_customer_tickets","20261204_kf_replies","20261204_wecom_app_settings"]) {
    await execSql("migrations/"+name+".sql");
    await execSql("migrations/"+name+".sql"); // upgraded and newly initialized workspaces converge
  }
  await execSql("migrations/20261128_attachment_uploads.sql");
  await execSql("migrations/20261204_wecom_inbox_cards.sql");
  await execSql("migrations/20261204_wecom_inbox_cards.sql"); // safe re-application
  await execSql("migrations/20261204_wecom_notice_timeline.sql");
  await execSql("migrations/20261204_wecom_notice_timeline.sql");
  await execSql("migrations/20261127_next_runtime.sql"); // safe re-application
  await execSql("migrations/20261205_ticket_media_ownership.sql");
  await execSql("migrations/20261205_ticket_media_ownership.sql"); // CREATE OR REPLACE, safe re-application
  await execSql("migrations/20261208_atomic_reminder_tick.sql");
  await execSql("migrations/20261208_atomic_reminder_tick.sql"); // safe re-application
  assert.equal((await pg.query("SELECT has_function_privilege('anon','public.api_exec(text)','EXECUTE') AS allowed")).rows[0].allowed, false);
  assert.equal((await pg.query("SELECT has_function_privilege('service_role','public.socialtask_bootstrap_admin(text,text)','EXECUTE') AS allowed")).rows[0].allowed, false);
  for (const role of ["anon","authenticated","service_role"])
    assert.equal((await pg.query("SELECT has_function_privilege($1,'public.socialtask_publish_batch(bigint,bigint,text,timestamptz,timestamptz,timestamptz,integer,integer,text,jsonb,jsonb)','EXECUTE') AS allowed",[role])).rows[0].allowed,false);
  for (const role of ["anon", "authenticated", "service_role"]) {
    for (const signature of [
      "public.socialtask_delete_task(bigint,bigint,integer)",
      "public.socialtask_dispatch_contact_round(bigint,bigint,bigint,timestamptz,integer,jsonb)",
    ]) {
      const privilege = await pg.query("SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed", [role, signature]);
      assert.equal(privilege.rows[0].allowed, false);
    }
  }
  statusReport++;

  gateway = createServer(async (req, res) => {
    gatewayRequests.push(req.url);
    try {
      if (req.headers.apikey !== service || req.headers.authorization !== `Bearer ${service}`) return reply(res, 401, {});
      const { pathname: path } = new URL(req.url, "http://127.0.0.1");
      const rpc = path.match(forward);
      if (rpc && req.method === "POST") {
        const parts = [];
        for await (const part of req) parts.push(part);
        const { p_sql } = JSON.parse(Buffer.concat(parts));
        const fault = p_sql.startsWith("SELECT public.socialtask_finish_upload") ? failFinish : "";
        if (fault) failFinish = "";
        if (fault === "before") return reply(res, 503, {});
        const { rows: [row] } = await pg.transaction(async (tx) => {
          await tx.exec("SET LOCAL ROLE service_role");
          return tx.query(`SELECT public.${rpc[1]}($1::text) AS data`, [p_sql]);
        });
        return reply(res, fault === "after" ? 503 : 200, fault === "after" ? {} : row.data);
      }
      if (brokenStorage) return reply(res, 503, {});
      if (path === `/storage/v1/bucket/${bucket}` && req.method === "GET") {
        return reply(res, 200, (await pg.query("SELECT * FROM storage.buckets")).rows[0]);
      }
      const key = path.split("/").at(-1);
      if (req.method === "POST" && path === `/storage/v1/object/${bucket}/${key}` && /^[a-f0-9]{64}$/.test(key)) {
        if (objects.has(key)) return reply(res, 400, { code: "ResourceAlreadyExists" });
        const incoming = new Request("http://127.0.0.1", { method: "POST", headers: req.headers, body: req, duplex: "half" });
        const data = await incoming.formData();
        assert.equal(req.headers["x-upsert"], "false");
        objects.set(key, Buffer.from(await data.get("").arrayBuffer()));
        return reply(res, 200, { Key: `${bucket}/${key}` });
      }
      if (req.method === "GET" && path === `/storage/v1/object/authenticated/${bucket}/${key}`) {
        if (!objects.has(key)) return reply(res, 400, { error: "not_found" });
        return res.end(objects.get(key));
      }
      if (req.method === "DELETE" && path === `/storage/v1/object/${bucket}`) {
        const parts = [];
        for await (const part of req) parts.push(part);
        const { prefixes } = JSON.parse(Buffer.concat(parts));
        return reply(res, 200, prefixes.filter(k => objects.delete(k)).map(name => ({ name })));
      }
      reply(res, 404, {});
    } catch (e) {
      rpcErrors.push(`${e.code ?? ""} ${e.message}`);
      reply(res, 400, { code: e.code, message: e.message });
    }
  });
  const mockPort = await start(gateway);
  const reserve = createServer();
  const port = await start(reserve);
  await new Promise(resolve => reserve.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  async function startApp(schedulerEnabled, wecomEnv={}) {
    child = spawn(process.execPath, ["server.js"], {
      cwd: fileURLToPath(new URL("../apps/web/.next/standalone/", import.meta.url)),
      env: {
        PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
        HOSTNAME: "127.0.0.1", PORT: String(port),
        SUPABASE_URL: `http://127.0.0.1:${mockPort}`, SUPABASE_SERVICE_ROLE_KEY: service,
        BOOTSTRAP_ADMIN_USERNAME: "fixture-admin", BOOTSTRAP_ADMIN_PASSWORD: password,
        CRON_SECRET: cron, SCHEDULER_ENABLED: schedulerEnabled, WECOM_ENABLED: "false", WECOM_CALLBACK_ENABLED: "true", WECOM_CORP_ID: corp,
        // 本脚本自己扮演外部调度器：默认让内置调度让位，避免它的预热 tick 与显式 cron 抢同一个租约。
        // 需要验证内置调度（Coze 等单进程宿主）的场景通过 wecomEnv 覆盖为空字符串。
        SCHEDULER_MODE: "external",
        ...(process.env.SOCIALTASK_WORKBENCH_QA==="1"?{
          SOCIALTASK_CONFIG_KEY: Buffer.alloc(32,11).toString("base64"),
          SOCIALTASK_LLM_ALLOWED_ORIGINS:"https://models.fixture.invalid",
        }:{}),
        WECOM_CALLBACK_TOKEN: cbToken, WECOM_ENCODING_AES_KEY: aes.toString("base64").replace(/=$/, ""),
        ...wecomEnv,
      },
    });
    child.stdout.on("data", data => { appLog += data; });
    child.stderr.on("data", data => { appLog += data; });
    for (let i = 0; i < 100; i++) {
      if (await fetch(base + "/api/v1/health").then(r => r.ok).catch(() => false)) return;
      await delay(100);
    }
    throw new Error("Next.js did not become live");
  }
  await startApp("true");
  async function call(path, { expected = 200, method = "GET", token, body, headers = {}, output = "json" } = {}) {
    const response = await fetch(base + path, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers,
        ...(body && Object.getPrototypeOf(body) === Object.prototype ? { "Content-Type": "application/json" } : {}) },
      body: body && Object.getPrototypeOf(body) === Object.prototype ? JSON.stringify(body) : body,
      ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    assert.equal(response.status, expected, `${method} ${path}: ${response.status === expected ? "" : await response.clone().text()}`);
    if (output === "response") return response;
    if (output === "text") return response.text();
    if (output === "bytes") return Buffer.from(await response.arrayBuffer());
    return response.json();
  }
  const api = (path, options) => call("/api/v1/" + path, options);
  const post = (path, token, body, expected) => api(path, { token, body, expected, method: "POST" });
  const auth = (username, value = password, expected) => post("auth/login", null, { username, password: value }, expected);

  assert.deepEqual(gatewayRequests, [], "startup liveness must not call Supabase");
  await api("ready");
  assert.deepEqual(gatewayRequests, ["/rest/v1/rpc/api_query", `/storage/v1/bucket/${bucket}`]);
  brokenStorage = true;
  await api("ready", { expected: 503 });
  const afterFailedReady = gatewayRequests.length;
  for (let i = 0; i < 3; i++) assert.equal((await api("health")).ok, true);
  assert.equal(gatewayRequests.length, afterFailedReady, "repeated liveness must not call Supabase");
  brokenStorage = false;
  const [one, two] = await Promise.all([auth("fixture-admin"), auth("fixture-admin")]);
  const admin = one.access_token;
  assert.ok(admin && two.access_token && admin !== two.access_token);
  const callbackSettings = await api("settings", {token: admin});
  assert.deepEqual(callbackSettings.minimum_set.modes, ["自建应用"], "a standalone callback activates the application channel");
  const callbackRequirements = callbackSettings.minimum_set.groups.find(group => group.id === "app").items;
  assert.deepEqual(callbackRequirements.filter(item => item.level === "required").map(item => item.env).sort(),
    ["APP_PUBLIC_URL", "WECOM_CALLBACK_TOKEN", "WECOM_CORP_ID", "WECOM_ENCODING_AES_KEY"]);
  assert.equal(callbackSettings.minimum_set.missing, 1, "callback needs HTTPS, without requiring an application Secret");
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM users")).rows[0].n, 1);
  assert.equal((await pg.query("SELECT public.socialtask_bootstrap_admin($1,$2) AS created", ["unexpected", "ignored"])).rows[0].created, false);
  await auth("fixture-admin", standby, 401);
  const browserSession = await call("/api/auth/login", { method: "POST", body: { username: "fixture-admin", password }, output: "response" });
  assert.match(browserSession.headers.get("set-cookie"), /HttpOnly/i);
  assert.ok(!("access_token" in await browserSession.json()));
  const Cookie = browserSession.headers.get("set-cookie").split(";")[0];
  assert.equal((await call("/api/proxy/me", { headers: { Cookie } })).role, "admin");
  await api("me", { headers: { Cookie }, expected: 401 });
  statusReport++;

  await post("people/groups", admin, { name: "测试组" });
  const worker = await post("people", admin, { personNo: "001", name: "Synthetic Worker", personType: "support", groupName: "测试组", wecomUserId: "fixture_worker" });
  await post(`people/${worker.id}/credentials`, admin, { username: "fixture-worker", password: standby });
  const workerToken = (await auth("fixture-worker", standby)).access_token;
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  async function upload(purpose, bearer, { key, payload = png, name = "fixture.png", expected } = {}) {
    const body = new FormData();
    body.set("purpose", purpose);
    body.set("file", new Blob([payload], { type: "image/png" }), name);
    return api("attachments", { method: "POST", token: bearer, body, expected, headers: key ? { "Idempotency-Key": key } : {} });
  }
  await upload("CONTENT", workerToken, { expected: 403 });
  await upload("CONTENT", admin, { payload: Buffer.alloc(5 * 1024 * 1024 + 1), expected: 413 });
  const fake = Buffer.concat([png.subarray(0, 33), png.subarray(-12)]); // Valid-looking header/footer, no pixels.
  await upload("CONTENT", admin, { payload: fake, expected: 400 });
  assert.equal(objects.size, 0);
  const browserUpload = new FormData();
  browserUpload.set("purpose", "CONTENT");
  browserUpload.set("file", new Blob([png], { type: "image/png" }), "material.png");
  await call("/api/proxy/attachments", {
    method: "POST", body: browserUpload, expected: 403,
    headers: { Cookie, Origin: "http://not-the-workbench.invalid" },
  });
  const file = await call("/api/proxy/attachments", {
    method: "POST", body: browserUpload,
    headers: { Cookie, Origin: base, "Idempotency-Key": "f49b3cd9-f9ef-4c98-a7ca-4be4cb898c0f" },
  });
  await api(`attachments/${file.id}`, { token: workerToken, expected: 403 });
  assert.deepEqual(await api(`attachments/${file.id}`, { token: admin, output: "bytes" }), png);
  const material = await post("content-packages", admin, { title: "验证素材", body: "隔离样例内容", assetIds: [file.id] });
  await post(`content-packages/${material.id}/review`, admin, { decision: "APPROVE" });
  const templateInput = { key: "fixture", expectedVersion: 0, title: "测试模板",
    fields: [
      { key: "material", label: "素材", kind: "MATERIAL_PACKAGE", phase: "DISPATCH", required: true },
      { key: "response", label: "回传", kind: "TEXT", phase: "RESPONSE", required: true, maxLength: 80 },
    ],
  };
  await post("ticket-templates", admin, templateInput);
  statusReport++;

  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = "fixture-nonce";
  const xml = Buffer.from(`<xml><ToUserName>${corp}</ToUserName><FromUserName>fixture_worker</FromUserName><CreateTime>${timestamp}</CreateTime><MsgType>text</MsgType><Content>synthetic inbound</Content><MsgId>900010000003</MsgId></xml>`);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(xml.length);
  const plain = Buffer.concat([Buffer.alloc(16, 42), len, xml, Buffer.from(corp)]);
  const padding = 32 - plain.length % 32;
  const cipher = createCipheriv("aes-256-cbc", aes, aes.subarray(0, 16)).setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(padding, padding)])), cipher.final()]).toString("base64");
  const signature = createHash("sha1").update([cbToken, timestamp, nonce, encrypted].sort().join("")).digest("hex");
  const cb = "wecom/callback?" + new URLSearchParams({ timestamp, nonce, msg_signature: signature });
  for (const _ of [0, 1]) {
    assert.equal(await api(cb, { method: "POST", headers: { "Content-Type": "text/xml" }, body: `<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`, output: "text" }), "success");
  }
  const [conversation] = await api("wecom/inbox/conversations", { token: admin });
  const messages = await api(`wecom/inbox/conversations/${conversation.id}/messages`, { token: admin });
  assert.equal(messages.length, 1);
  const historyPath = `wecom/inbox/conversations/${conversation.id}/messages`;
  const snapshot = (revision = "none", token = admin, expected = 200) =>
    api(historyPath, { token, expected, headers: { "x-socialtask-history-revision": revision } });
  const beforeSnapshot = await snapshot();
  assert.match(beforeSnapshot.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(beforeSnapshot.messages, messages, "legacy array and first conditional snapshot describe identical messages");
  assert.deepEqual(await snapshot(beforeSnapshot.revision), { revision: beforeSnapshot.revision, messages: null }, "unchanged authorized snapshot returns no message rows");
  await snapshot(beforeSnapshot.revision, "invalid-session", 401); // The token must not bypass session validation.
  // Replay protection: a callback whose signature timestamp is outside the freshness window is rejected,
  // and it must not create a new inbox row (a distinct MsgId keeps the msg_key unique constraint from masking the check).
  const staleTimestamp = String(Math.floor(Date.now() / 1000) - 3600);
  const staleXml = Buffer.from(`<xml><ToUserName>${corp}</ToUserName><FromUserName>fixture_worker</FromUserName><CreateTime>${staleTimestamp}</CreateTime><MsgType>text</MsgType><Content>replayed inbound</Content><MsgId>900010000004</MsgId></xml>`);
  const staleLen = Buffer.alloc(4);
  staleLen.writeUInt32BE(staleXml.length);
  const stalePlain = Buffer.concat([Buffer.alloc(16, 42), staleLen, staleXml, Buffer.from(corp)]);
  const stalePadding = 32 - stalePlain.length % 32;
  const staleCipher = createCipheriv("aes-256-cbc", aes, aes.subarray(0, 16)).setAutoPadding(false);
  const staleEncrypted = Buffer.concat([staleCipher.update(Buffer.concat([stalePlain, Buffer.alloc(stalePadding, stalePadding)])), staleCipher.final()]).toString("base64");
  const staleSignature = createHash("sha1").update([cbToken, staleTimestamp, nonce, staleEncrypted].sort().join("")).digest("hex");
  const staleCb = "wecom/callback?" + new URLSearchParams({ timestamp: staleTimestamp, nonce, msg_signature: staleSignature });
  const staleReply = await api(staleCb, { method: "POST", headers: { "Content-Type": "text/xml" }, body: `<xml><Encrypt><![CDATA[${staleEncrypted}]]></Encrypt></xml>`, expected: 403, output: "text" });
  assert.notEqual(staleReply, "success");
  assert.equal(staleReply, "invalid callback");
  assert.equal((await api(`wecom/inbox/conversations/${conversation.id}/messages`, { token: admin })).length, 1, "a stale callback must not create an inbox message");
  // The GET URL-verification path enforces the same freshness window: a fresh timestamp returns the
  // decrypted challenge with 200, a stale one is rejected with 403 `invalid signature` and creates nothing.
  const freshTimestamp = String(Math.floor(Date.now() / 1000));
  const freshEchoText = "fixture-challenge";
  const freshEchoBody = Buffer.from(freshEchoText, "utf8");
  const freshEchoLen = Buffer.alloc(4);
  freshEchoLen.writeUInt32BE(freshEchoBody.length);
  const freshEchoPlain = Buffer.concat([Buffer.alloc(16, 42), freshEchoLen, freshEchoBody, Buffer.from(corp)]);
  const freshEchoPadding = 32 - freshEchoPlain.length % 32;
  const freshEchoCipher = createCipheriv("aes-256-cbc", aes, aes.subarray(0, 16)).setAutoPadding(false);
  const freshEchoEncrypted = Buffer.concat([freshEchoCipher.update(Buffer.concat([freshEchoPlain, Buffer.alloc(freshEchoPadding, freshEchoPadding)])), freshEchoCipher.final()]).toString("base64");
  const freshEchoSignature = createHash("sha1").update([cbToken, freshTimestamp, nonce, freshEchoEncrypted].sort().join("")).digest("hex");
  const freshEchoCb = "wecom/callback?" + new URLSearchParams({ timestamp: freshTimestamp, nonce, msg_signature: freshEchoSignature, echostr: freshEchoEncrypted });
  assert.equal(await api(freshEchoCb, { output: "text" }), freshEchoText);
  const staleEchoSignature = createHash("sha1").update([cbToken, staleTimestamp, nonce, freshEchoEncrypted].sort().join("")).digest("hex");
  const staleEchoCb = "wecom/callback?" + new URLSearchParams({ timestamp: staleTimestamp, nonce, msg_signature: staleEchoSignature, echostr: freshEchoEncrypted });
  assert.equal(await api(staleEchoCb, { expected: 403, output: "text" }), "invalid signature");
  assert.equal((await api(`wecom/inbox/conversations/${conversation.id}/messages`, { token: admin })).length, 1, "a rejected callback verification must not create an inbox message");
  const input = {
    title: "隔离工单", description: "测试纯 Next.js 工单链路", assigneeId: worker.id,
    sourceMessageId: messages[0].id, templateKey: "fixture", templateVersion: 1,
    deadline: new Date(Date.now() + 86_400_000).toISOString(), fieldValues: { material: material.id },
  };
  const ticketPath = `wecom/inbox/conversations/${conversation.id}/tickets`;
  await post(ticketPath, admin, { ...input, priority: "invalid" }, 400);
  assert.equal((await api("tasks", { token: admin })).length, 0);
  const ticket = await post(ticketPath, admin, input);
  const linkedSource = (await api(`wecom/inbox/conversations/${conversation.id}/messages`, { token: admin })).find(m => m.id === input.sourceMessageId);
  assert.equal(linkedSource.linked_tickets[0].id, ticket.id);
  assert.equal(linkedSource.linked_tickets[0].title, input.title);
  assert.equal(linkedSource.card, null);
  assert.deepEqual(await api(`attachments/${file.id}`, { token: workerToken, output: "bytes" }), png);
  await post(`tasks/${ticket.id}/submissions`, workerToken, { payload: { notes: "完成", fieldValues: { response: "已处理" } } });
  assert.equal((await post(`tasks/${ticket.id}/review`, admin, { decision: "APPROVE" })).status, "COMPLETED");
  statusReport++;

  // --- P0/P1 core scenarios: identity, dual first contact, stop, next-day followup ---
  const authorPerson = await post("people", admin, { personNo: "101", name: "Synthetic Author", personType: "author", groupName: "测试组", wecomUserId: "fixture_author" });
  await post(`people/${authorPerson.id}/credentials`, admin, { username: "fixture-author", password: standby });
  const authorToken = (await auth("fixture-author", standby)).access_token;
  const assistantPerson = await post("people", admin, { personNo: "102", name: "Synthetic Assistant", personType: "assistant", groupName: "测试组", wecomUserId: "fixture_assistant" });
  await post(`people/${assistantPerson.id}/credentials`, admin, { username: "fixture-assistant", password: standby });
  const assistantToken = (await auth("fixture-assistant", standby)).access_token;
  const followupStaff = await post("people", admin, { personNo: "103", name: "Synthetic Followup", personType: "support", groupName: "第三组", wecomUserId: "fixture_followup" });
  await post(`people/${followupStaff.id}/accounts`, admin, { nickname: "回访客服号", externalUid: "followup-uid", profileUrl: "https://www.douyin.com/user/followup" });

  // 账号 UID 唯一：另一人员重复绑定同一 UID 必须 409。
  const authorAccount = await post(`people/${authorPerson.id}/accounts`, admin, { nickname: "作者号", externalUid: "author-uid", profileUrl: "https://www.douyin.com/user/author" });
  await post(`people/${assistantPerson.id}/accounts`, admin, { nickname: "重复号", externalUid: "author-uid", profileUrl: "https://www.douyin.com/user/dup" }, 409);
  const history = await api(`accounts/${authorAccount.id}/history`, { token: admin });
  assert.equal(history.length, 1);

  const customerPath = (id) => `customers/${id}`;
  const createCustomer = (extra) => post("customers", admin, { nickname: "匿名客户", contactAllowed: true, consentBasis: "客户主动留言咨询并同意平台私信答复", ...extra });
  const c1 = await createCustomer({ externalUid: "customer-uid-1" });
  const c1Again = await createCustomer({ externalUid: "customer-uid-1" });
  assert.equal(c1Again.id, c1.id, "同 UID 客户必须复用同一档案");
  assert.equal(c1Again.identity_status, "VERIFIED");

  // 客户跨作品：手工准备两个已核验作品与一条评论，再验证 comment → customer 来源打通。
  const workA = await pg.query("INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json) VALUES('PUB-CROSS-A','跨作品 A','PUBLISH',$1,now()+interval '1 day','{}') RETURNING id", [authorPerson.id]);
  const workB = await pg.query("INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json) VALUES('PUB-CROSS-B','跨作品 B','PUBLISH',$1,now()+interval '1 day','{}') RETURNING id", [authorPerson.id]);
  const crossA = await pg.query("INSERT INTO works(task_id,author_person_id,work_url,url_hash,verify_status) VALUES($1,$2,'https://www.douyin.com/video/cross-a',$3,'VERIFIED') RETURNING id", [workA.rows[0].id, authorPerson.id, "a".repeat(63) + "1"]);
  const crossB = await pg.query("INSERT INTO works(task_id,author_person_id,work_url,url_hash,verify_status) VALUES($1,$2,'https://www.douyin.com/video/cross-b',$3,'VERIFIED') RETURNING id", [workB.rows[0].id, authorPerson.id, "b".repeat(63) + "2"]);
  const crossComment = await post(`works/${crossA.rows[0].id}/comments`, admin, { nickname: "匿名客户", content: "想咨询一下" });
  await createCustomer({ externalUid: "customer-uid-1", sourceWorkId: Number(crossB.rows[0].id) });
  await createCustomer({ externalUid: "customer-uid-1", sourceCommentId: crossComment.id });
  const crossDetail = await api(customerPath(c1.id), { token: admin });
  assert.ok(crossDetail.sources.length >= 2, "客户来源应包含评论来源与另一作品来源");
  assert.equal(Number(crossDetail.sources.find((s) => Number(s.comment_id) === crossComment.id).work_id), Number(crossA.rows[0].id), "评论来源应自动推导所属作品");

  const round1 = (customer, expected = 200) => post(`${customerPath(customer.id)}/contact-rounds`, admin, { authorId: authorPerson.id, assistantId: assistantPerson.id, privateMessage: "您好，这里是官方账号，针对您主动咨询的问题为您答复。", deadline: new Date(Date.now() + 86_400_000).toISOString() }, expected);
  const stopRound = await round1(c1);
  const c2 = await createCustomer({ externalUid: "customer-uid-2" });
  const followRound = await round1(c2);

  // 首轮双路联系：作者与助理各一条任务。
  const stopTasks = await api("tasks", { token: admin });
  assert.equal(stopTasks.filter((t) => Number(t.round_id) === Number(stopRound.id)).length, 2);

  async function submitContact(taskId, token, replyStatus) {
    const shot = await upload("PRIVATE_MESSAGE", token);
    return post(`tasks/${taskId}/submissions`, token, { payload: { reply_status: replyStatus, note: "自动化验收", identity_confirmed: true, intent: "LOW", continue_contact: replyStatus === "NO_REPLY" ? "UNKNOWN" : "NO" }, attachmentId: shot.id });
  }
  const stopAuthor = await submitContact(stopRound.author_task_id, authorToken, "REPLIED");
  assert.equal(stopAuthor.status, "SUBMITTED");
  // 审核收口：本阶段只验证「一方回复后另一方任务停止」，不留 SUBMITTED 脏数据给后续的浏览器验收。
  await post(`tasks/${stopRound.author_task_id}/review`, admin, { decision: "APPROVE" });
  const stoppedOther = await api(`tasks/${stopRound.assistant_task_id}`, { token: admin });
  assert.equal(stoppedOther.status, "STOPPED", "任一方回复后其他联系任务必须停止");
  const stoppedCustomer = await api(customerPath(c1.id), { token: admin });
  assert.equal(stoppedCustomer.status, "RESPONDED");
  const stopTransitions = stoppedOther.transitions.map((t) => t.to_status);
  assert.ok(stopTransitions.includes("STOPPED"));

  // 次日回访：两路均未回复、审核通过且首轮完成于昨日，调度器创建回访轮次。
  const followCustomerId = c2.id;
  assert.ok(followCustomerId, "回访客户轮次必须存在");
  await submitContact(followRound.author_task_id, authorToken, "NO_REPLY");
  await submitContact(followRound.assistant_task_id, assistantToken, "NO_REPLY");
  await post(`tasks/${followRound.author_task_id}/review`, admin, { decision: "APPROVE" });
  await post(`tasks/${followRound.assistant_task_id}/review`, admin, { decision: "APPROVE" });
  await pg.exec("ALTER TABLE tasks DISABLE TRIGGER trg_tasks_updated_at");
  await pg.query("UPDATE tasks SET updated_at=CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE round_id=$1", [followRound.id]);
  await pg.exec("ALTER TABLE tasks ENABLE TRIGGER trg_tasks_updated_at");
  const tick = await post("ops/tick", admin, {});
  assert.ok(!tick.failed.includes("followups"), "回访调度不能失败");
  assert.ok(!tick.failed.includes("reminders"), "原子催办调度不能失败");
  assert.ok(!tick.failed.includes("sla"), "原子 SLA 调度不能失败");
  assert.ok(Number(tick.followups.created) >= 1, "应创建次日回访任务");
  const followups = await api("customers/followups", { token: admin });
  const followRow = followups.find((row) => Number(row.id) === Number(followCustomerId));
  assert.ok(followRow && ["PENDING", "REWORK"].includes(String(followRow.task_status)), "回访工作台应显示待回访任务");
  const followDetail = await api(customerPath(c2.id), { token: admin });
  assert.ok(followDetail.attempts.length >= 2, "联系证据应按次留存");
  assert.ok(followDetail.contact_rounds.some((r) => Number(r.round_no) === 2 && r.round_type === "FOLLOWUP"), "应存在次日回访轮次");
  statusReport++;

  await post("ticket-templates", admin, { key: "media", expectedVersion: 0, title: "媒体模板",
    fields: [
      { key: "photo", label: "图片", kind: "IMAGE", phase: "DISPATCH", required: true },
      { key: "proof", label: "回传图片", kind: "IMAGE", phase: "RESPONSE", required: true },
    ],
  });
  const wav = Buffer.concat([
    Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WAVEfmt "),
    Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0]),
    Buffer.from("data"), Buffer.from([0, 0, 0, 0]),
  ]);
  const photo = await upload("TICKET_MEDIA", workerToken);
  const sound = await upload("TICKET_MEDIA", workerToken, { payload: wav, name: "fixture.wav" });
  await upload("TICKET_MEDIA", workerToken, { payload: Buffer.from("plain text"), name: "fixture.txt", expected: 400 });
  assert.deepEqual(await api(`attachments/${photo.id}`, { token: workerToken, output: "bytes" }), png);
  await post(ticketPath, admin, { ...input, templateKey: "media", templateVersion: 1, fieldValues: { photo: sound.id } }, 400);
  const mediaTicket = await post(ticketPath, admin, { ...input, templateKey: "media", templateVersion: 1, fieldValues: { photo: photo.id } });
  const withTwoTickets = (await api(`wecom/inbox/conversations/${conversation.id}/messages`, {token: admin})).find(m => m.id === input.sourceMessageId);
  assert.deepEqual(withTwoTickets.linked_tickets.map(t=>t.id), [ticket.id, mediaTicket.id]);
  assert.deepEqual(await api(`attachments/${photo.id}`, { token: workerToken, output: "bytes" }), png);
  const proof = await upload("TICKET_MEDIA", workerToken);
  await post(`tasks/${mediaTicket.id}/submissions`, workerToken, { payload: { notes: "媒体回传", fieldValues: { proof: proof.id } } });
  assert.deepEqual(await api(`attachments/${proof.id}`, { token: workerToken, output: "bytes" }), png);
  await post(`tasks/${mediaTicket.id}/review`, admin, { decision: "APPROVE" });
  // 越权回传：他人上传的附件编号不得借提交动作挂到工单上；绕过接口直调事务函数同样被拒。
  const foreign = await upload("TICKET_MEDIA", admin);
  await api(`attachments/${foreign.id}`, { token: workerToken, expected: 403 });
  const forgedTicket = await post(ticketPath, admin, { ...input, templateKey: "media", templateVersion: 1, fieldValues: { photo: photo.id } });
  const forgedSubmit = { payload: { notes: "越权回传", fieldValues: { proof: foreign.id } } };
  const forged = await post(`tasks/${forgedTicket.id}/submissions`, workerToken, forgedSubmit, 403);
  assert.match(forged.error, /不属于当前执行人/);
  const forgedActor = (await pg.query("SELECT t.version,u.id AS uid FROM tasks t JOIN users u ON u.person_id=t.assignee_id WHERE t.id=$1", [forgedTicket.id])).rows[0];
  const forgedSql = await pg.query("SELECT public.socialtask_ticket_change($1,$2,$3,'SUBMIT',$4::jsonb,false) AS ok", [forgedTicket.id, forgedActor.version, forgedActor.uid, JSON.stringify({ ...forgedSubmit, assets: [foreign.id] })]);
  assert.equal(forgedSql.rows[0].ok, false, "the transaction function must reject a foreign attachment even when called directly");
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM ticket_material_assets WHERE attachment_id=$1", [foreign.id])).rows[0].n, 0);
  assert.equal((await api(`tasks/${forgedTicket.id}`, { token: workerToken })).status, "PENDING");
  await api(`attachments/${foreign.id}`, { token: workerToken, expected: 403 });
  // 本人上传的附件照常回传；提交、退回、再次提交、通过均写入流转记录，执行人能看到退回原因。
  const ownProof = await upload("TICKET_MEDIA", workerToken);
  await post(`tasks/${forgedTicket.id}/submissions`, workerToken, { payload: { notes: "正常回传", fieldValues: { proof: ownProof.id } } });
  await post(`tasks/${forgedTicket.id}/review`, admin, { decision: "REJECT", reason: "请补充说明" });
  const rejected = await api(`tasks/${forgedTicket.id}`, { token: workerToken });
  assert.equal(rejected.status, "REWORK");
  assert.deepEqual([rejected.last_review.action, rejected.last_review.reason], ["REJECT", "请补充说明"]);
  assert.deepEqual(rejected.transitions.map(t => [t.action, t.from_status, t.to_status, t.reason]), [["SUBMIT", "PENDING", "SUBMITTED", ""], ["REJECT", "SUBMITTED", "REWORK", "请补充说明"]]);
  const reviewer = (await pg.query("SELECT id,person_id FROM users WHERE username='fixture-admin'")).rows[0];
  assert.equal(rejected.transitions[0].actor_person_id, worker.id);
  assert.deepEqual([rejected.transitions[1].actor_user_id, rejected.transitions[1].actor_person_id], [reviewer.id, reviewer.person_id]);
  await post(`tasks/${forgedTicket.id}/submissions`, workerToken, { payload: { notes: "已补充", fieldValues: { proof: ownProof.id } } });
  assert.equal((await post(`tasks/${forgedTicket.id}/review`, admin, { decision: "APPROVE" })).status, "COMPLETED");
  assert.deepEqual((await pg.query("SELECT action||':'||from_status||'>'||to_status AS step FROM task_transition WHERE task_id=$1 ORDER BY id", [forgedTicket.id])).rows.map(r => r.step),
    ["SUBMIT:PENDING>SUBMITTED", "REJECT:SUBMITTED>REWORK", "SUBMIT:REWORK>SUBMITTED", "APPROVE:SUBMITTED>COMPLETED"]);
  const mediaObjects = objects.size;
  statusReport++;

  const privateFile = await upload("PRIVATE_MESSAGE", workerToken);
  await pg.query("UPDATE wecom_messages SET card_payload=$1::jsonb WHERE id=$2", [
    JSON.stringify({card_type:"text_notice",main_title:{title:"保留期测试卡片"}}), input.sourceMessageId,
  ]);
  await pg.query("UPDATE attachments SET retention_until=now()-interval '1 second' WHERE id=$1", [privateFile.id]);
  await pg.query("UPDATE wecom_messages SET message_at=now()-interval '100 days'");
  const beforeRetention = await snapshot();
  const runCron = expected => call("/api/internal/scheduler", { method: "POST", token: cron, expected });
  await call("/api/internal/scheduler", { method: "POST", expected: 401 });
  await pg.query("INSERT INTO socialtask_job_leases VALUES('ops',gen_random_uuid(),now()+interval '5 minutes')");
  assert.equal((await runCron()).reason, "ALREADY_RUNNING");
  await pg.query("UPDATE socialtask_job_leases SET expires_at=now()-interval '1 second'");
  await api(`attachments/${privateFile.id}`, { token: admin, expected: 410 });
  brokenStorage = true;
  assert.deepEqual((await runCron(502)).failed, ["attachments"]);
  assert.equal((await pg.query("SELECT purged_at FROM attachments WHERE id=$1", [privateFile.id])).rows[0].purged_at, null);
  brokenStorage = false;
  const job = await runCron();
  assert.equal(job.attachments.purged, 1);
  assert.equal((await runCron()).attachments.purged, 0);
  await api(`attachments/${privateFile.id}`, { token: admin, expected: 410 });
  assert.equal(objects.size, mediaObjects);
  const [{ delivery_status, content, card_payload }] = (await pg.query("SELECT delivery_status,content,card_payload FROM wecom_messages WHERE id=$1", [input.sourceMessageId])).rows;
  assert.equal(delivery_status, "REDACTED");
  assert.equal(content, null);
  assert.equal(card_payload, null);
  const cleanedSource=(await api(`wecom/inbox/conversations/${conversation.id}/messages`, {token:admin})).find(m=>m.id===input.sourceMessageId);
  assert.equal(cleanedSource.card,null);
  assert.deepEqual(cleanedSource.linked_tickets,[]);
  const afterRetention = await snapshot(beforeRetention.revision);
  assert.notEqual(afterRetention.revision, beforeRetention.revision);
  const cleanedFromSnapshot = afterRetention.messages.find(m => m.id === input.sourceMessageId);
  assert.equal(cleanedFromSnapshot.content, null, "same-ID redaction invalidates a previously authorized snapshot");
  assert.deepEqual(cleanedFromSnapshot.linked_tickets, []);
  assert.deepEqual(await snapshot(afterRetention.revision), { revision: afterRetention.revision, messages: null });
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='RETENTION_PURGE'")).rows[0].n, 1);
  statusReport++;
  const retryKey = "ee92bd15-2e9f-4592-9eac-d1d84c645422";
  const lostKey = "6b9a4073-06b3-4fee-8a33-396c41f04b70";
  const abandonedKey = "b21b4ed6-b71d-4cdd-966d-e16905675761";
  const beforeObjects = objects.size;
  failFinish = "before";
  await upload("CONTENT", admin, { key: retryKey, expected: 502 });
  const first = await upload("CONTENT", admin, { key: retryKey });
  const replay = await upload("CONTENT", admin, { key: retryKey });
  assert.deepEqual(first, replay);
  await upload("CONTENT", admin, { key: retryKey, name: "another.png", expected: 409 });
  const scoped = await upload("PRIVATE_MESSAGE", workerToken, { key: retryKey });
  assert.notEqual(scoped.id, first.id);
  await api(`attachments/${scoped.id}`, { token: workerToken, expected: 403 });
  failFinish = "after";
  await upload("CONTENT", admin, { key: lostKey, expected: 502 });
  const committed = await upload("CONTENT", admin, { key: lostKey });
  assert.deepEqual(await api(`attachments/${committed.id}`, { token: admin, output: "bytes" }), png);
  const auditCount = await pg.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='UPLOAD' AND entity_id=$1", [String(committed.id)]);
  assert.equal(auditCount.rows[0].n, 1);
  failFinish = "before";
  await upload("CONTENT", admin, { key: abandonedKey, expected: 502 });
  assert.equal(objects.size, beforeObjects + 4);
  await pg.query("UPDATE socialtask_attachment_uploads SET expires_at=now()-interval '1 second' WHERE request_id=$1", [abandonedKey]);
  assert.equal((await runCron()).attachments.abandoned, 1);
  assert.equal(objects.size, beforeObjects + 3);
  await upload("CONTENT", admin, { key: abandonedKey, expected: 409 });
  assert.equal((await runCron()).attachments.abandoned, 0);
  statusReport++;
  if (process.env.SOCIALTASK_REMINDERS_QA === "1") {
    // Old expired and fully processed tasks must not consume the actionable page.
    await pg.query(`INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json,reminder_count,reminder_max,overdue_at)
      SELECT 'QA-REMINDER-EXHAUSTED-'||n,'旧已催完','SERVICE_TICKET',$1,NOW()-INTERVAL '2 days','{}',1,1,NOW()-INTERVAL '1 day'
      FROM generate_series(1,100) n`,[worker.id]);
    const [target]=(await pg.query(`INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json,reminder_max,next_remind_at)
      VALUES('QA-REMINDER-TARGET','仍需催办','SERVICE_TICKET',$1,NOW()-INTERVAL '1 hour','{}',1,NOW()-INTERVAL '1 minute')
      RETURNING id`,[worker.id])).rows;
    await runCron();
    await runCron();
    const [seen]=(await pg.query("SELECT reminder_count,overdue_at IS NOT NULL AS overdue FROM tasks WHERE id=$1",[target.id])).rows;
    assert.deepEqual(seen,{reminder_count:1,overdue:true},"The 101st task must not starve");
    const events=(await pg.query("SELECT event_type FROM notifications WHERE task_id=$1 AND event_type IN ('TASK_REMINDER','TASK_OVERDUE') ORDER BY event_type",[target.id])).rows;
    assert.deepEqual(events,[{event_type:"TASK_OVERDUE"},{event_type:"TASK_REMINDER"}],"Both events must appear exactly once");
    console.log("PASS workbench reminders: 100 exhausted tasks do not block task 101, deduplicated over two ticks");
    await pg.query("DELETE FROM notifications WHERE task_id=$1",[target.id]);
    await pg.exec("DELETE FROM tasks WHERE task_no LIKE 'QA-REMINDER-%'");
  }
  if (process.env.SOCIALTASK_WECOM_QA === "1") {
    const {verifyWeComBusiness}=await import("./qa-wecom-business.mjs");
    await verifyWeComBusiness({api,post,auth,admin,workerToken,password,pg,runCron});
    await post("notifications/internal-broadcast/preview",admin,{groupId:1},409);
  }
  const stopped = once(child, "exit");
  child.kill();
  await stopped;
  const beforeUploadQa = gatewayRequests.length;
  await startApp("false");
  await runCron(503); // a valid cron secret cannot re-enable scheduling in upload QA
  assert.equal(gatewayRequests.length, beforeUploadQa, "disabled scheduler must not call Supabase");
  await api("ready");
  const qaFile = await upload("CONTENT", admin);
  assert.deepEqual(await api(`attachments/${qaFile.id}`, { token: admin, output: "bytes" }), png);
  console.log("PASS liveness is independent of Supabase; upload and download work with scheduling disabled");
  console.log(`PASS ${statusReport}/7 Next.js scenarios: schema permissions, bootstrap/readiness, Storage ACL and validation, callback→ticket→review, cron/retention, retry and abandoned upload cleanup, ticket media fields.`);
  if (process.env.SOCIALTASK_UI_QA === "1") {
    const browser = spawn("python3", ["scripts/browser-acceptance.py"], {
      stdio: "inherit",
      env: { ...process.env, QA_WEB_URL: base, QA_CONFIRM_DISPOSABLE: "YES",
        QA_ADMIN_USERNAME: "fixture-admin", QA_ADMIN_PASSWORD: password },
    });
    const [exitCode] = await once(browser, "exit");
    assert.equal(exitCode, 0, "Browser acceptance with isolated Next/DB fixtures");
  }
  if (process.env.SOCIALTASK_WORKBENCH_QA === "1") {
    await pg.exec("ALTER FUNCTION public.socialtask_publish_batch(bigint,bigint,text,timestamptz,timestamptz,timestamptz,integer,integer,text,jsonb,jsonb) RENAME TO qa_hidden_batch");
    try { await api("ready",{expected:503}); await api("health"); }
    finally { await pg.exec("ALTER FUNCTION public.qa_hidden_batch(bigint,bigint,text,timestamptz,timestamptz,timestamptz,integer,integer,text,jsonb,jsonb) RENAME TO socialtask_publish_batch"); }
    await api("ready");
    console.log("PASS readiness rejects missing publish migration without marking the process unhealthy");
    const {workbenchBusinessQa}=await import("./qa-dsh-business.mjs");
    await workbenchBusinessQa({api,post,auth,admin,workerToken,worker,material,password,pg});
    const {managementOpsQa}=await import("./qa-management-ops.mjs");
    await managementOpsQa({api,post,admin,workerToken,pg});
  }
  if (process.env.SOCIALTASK_DSH_QA === "1") {
    const manager=await post("people",admin,{personNo:"DSH-MANAGER-01",name:"Synthetic Manager",personType:"support"});
    await post(`people/${manager.id}/credentials`,admin,{username:"fixture-manager",password:standby});
    await pg.query("UPDATE users SET role='manager' WHERE username=$1",["fixture-manager"]);
    const browser = spawn("python3", ["scripts/qa-dsh-entry.py"], {
      stdio: "inherit",
      env: {...process.env, QA_WEB_URL: base, QA_CONFIRM_DISPOSABLE:"YES",
        QA_ADMIN_USERNAME:"fixture-admin", QA_ADMIN_PASSWORD:password,
        QA_MANAGER_USERNAME:"fixture-manager", QA_MANAGER_PASSWORD:standby,
        QA_WORKER_USERNAME:"fixture-worker", QA_WORKER_PASSWORD:standby},
    });
    const [exitCode] = await once(browser, "exit");
    assert.equal(exitCode, 0, "Official DSH Web entry and browser acceptance");
  }
  if (process.env.SOCIALTASK_FULL_UI_QA === "1") {
    const qaTicket = await post("tickets", admin, {
      title: "待提交验收工单", description: "演示动态回填与附件入口，所有数据为测试样例。",
      assigneeId: worker.id, templateKey: "media", templateVersion: 1,
      priority: "HIGH", deadline: new Date(Date.now() + 86_400_000).toISOString(),
      fieldValues: { photo: photo.id },
    });
    assert.equal(qaTicket.status, "PENDING");
    const browser = spawn("python3", ["scripts/qa-full-ui.py"], {
      stdio: "inherit",
      env: { ...process.env, QA_WEB_URL: base, QA_CONFIRM_DISPOSABLE: "YES",
        QA_ADMIN_USERNAME: "fixture-admin", QA_ADMIN_PASSWORD: password,
        QA_WORKER_USERNAME: "fixture-worker", QA_WORKER_PASSWORD: standby,
        QA_WORKER_TICKET_ID: String(ticket.id), QA_WORKER_PENDING_ID: String(qaTicket.id) },
    });
    const [exitCode] = await once(browser, "exit");
    assert.equal(exitCode, 0, "Full-route browser evidence with isolated Next/DB fixtures");
  }
  if (process.env.SOCIALTASK_WECOM_QA === "1") {
    const {startWecomTransport,verifyWecomTransport}=await import("./test-wecom-transport.mjs");
    wecomMock=await startWecomTransport({corp});
    const stopped=once(child,"exit");
    child.kill();
    await stopped;
    await startApp("false",wecomMock.env);
    await verifyWecomTransport({pg,api,post,admin,material,mock:wecomMock});
    const {verifyInternalBroadcast}=await import("./qa-wecom-broadcast.mjs");
    await verifyInternalBroadcast({pg,api,post,admin,workerToken,mock:wecomMock});
    if (process.env.SOCIALTASK_WECOM_UI_QA==="1") {
      const before=wecomMock.messages.length;
      const browser=spawn("python3",["scripts/qa-wecom-broadcast-ui.py"],{stdio:"inherit",
        env:{...process.env,QA_WEB_URL:base,QA_CONFIRM_DISPOSABLE:"YES",QA_ADMIN_USERNAME:"fixture-admin",QA_ADMIN_PASSWORD:password}});
      assert.equal((await once(browser,"exit"))[0],0,"browser broadcast UI acceptance");
      assert.equal(wecomMock.messages.length,before,"browser queues only, does not directly call the provider");
    }
  }
  if (process.env.SOCIALTASK_BOT_QA==="1") {
    const botId="qa-wecom-bot", secret="isolated-http-bot-bridge-for-fixtures-only";
    const stopped=once(child,"exit"); child.kill(); await stopped;
    // Routing QA needs BOTH channels live: the bot bridge plus the synthetic application
    // provider, so a recipient without a bot single chat can fall back to the app channel.
    const {startWecomTransport}=await import("./test-wecom-transport.mjs");
    botFallbackMock=await startWecomTransport({corp});
    await startApp("false",{...botFallbackMock.env,WECOM_BOT_ENABLED:"true",WECOM_BOT_ID:botId,WECOM_BOT_BRIDGE_SECRET:secret,WECOM_BOT_MEDIA_HOSTS:"imagedownload.fixture.invalid"});
    assert.deepEqual(await call("/api/internal/wecom-bot/heartbeat",{method:"POST",headers:{"x-wecom-bot-id":botId},token:secret,body:{worker_id:"qa-worker",connected:true,claimed:false}}),{ok:true});
    const botHeartbeatSettings=await api("settings",{token:admin});
    assert.equal(botHeartbeatSettings.wecom_bot.worker.state,"ONLINE","heartbeat marks the worker online in settings");
    assert.equal(botHeartbeatSettings.wecom_bot.worker.connected,true);
    assert.equal(botHeartbeatSettings.wecom_bot.worker_secret_in_web,false,"web must not hold the bot secret");
    assert.ok(botHeartbeatSettings.minimum_set.modes.includes("智能机器人"));
    const botRequirements=botHeartbeatSettings.minimum_set.groups.find(g=>g.id==="bot").items;
    assert.equal(botRequirements.find(i=>i.env==="WECOM_BOT_SECRET").configured,null,"worker-only secret is not inspected by web");
    assert.equal(botRequirements.filter(i=>i.level==="required"&&i.configured===false).length,0,"required bot items are configured");
    const {verifyBotFlow}=await import("./qa-wecom-bot-flow.mjs");
    await verifyBotFlow({call,pg,api,post,admin,worker,workerToken,botId,secret,mock:botFallbackMock});
    if(process.env.SOCIALTASK_BOT_WIRE_QA==="1"){
      const {verifyBotWire}=await import("./qa-wecom-bot-wire.mjs");
      await verifyBotWire({base,botId,secret,pg,admin,api,post});
    }
    const digestStopped=once(child,"exit"); child.kill(); await digestStopped;
    await startApp("false",{
      ...botFallbackMock.env,
      WECOM_BOT_ENABLED:"true",
      WECOM_BOT_ID:botId,
      WECOM_BOT_BRIDGE_SECRET:secret,
      WECOM_DAILY_DIGEST_ENABLED:"true",
      WECOM_DAILY_DIGEST_HOUR:"0",
      WECOM_DAILY_DIGEST_WORKDAYS_ONLY:"false",
    });
    const digestSettings=await api("settings",{token:admin});
    assert.equal(digestSettings.wecom_bot.daily_digest_enabled,true);
    assert.equal(digestSettings.wecom_bot.daily_digest_hour,0);
    assert.equal(digestSettings.wecom_bot.daily_digest_workdays_only,false);
    await post("tickets",admin,{
      title:"每日汇总待办验收工单",
      description:"用于触发每日待办汇总卡片",
      assigneeId:worker.id,
      priority:"HIGH",
      deadline:new Date(Date.now()+86_400_000).toISOString(),
    });
    const tick1=await post("ops/tick",admin,{});
    assert.ok(Number(tick1.digest?.enqueued)>0,"first ops tick enqueues daily digest");
    const tick2=await post("ops/tick",admin,{});
    assert.equal(Number(tick2.digest?.enqueued),0,"second ops tick is idempotent within the same Asia/Shanghai day");
    const hdr={"x-wecom-bot-id":botId};
    const claimedDigests=[];
    for(let i=0;i<16;i++){
      const {delivery}=await call("/api/internal/wecom-bot/claim",{method:"POST",headers:hdr,token:secret,body:{}});
      if(!delivery)break;
      claimedDigests.push(delivery);
      await call("/api/internal/wecom-bot/ack",{method:"POST",headers:hdr,token:secret,body:{id:delivery.id,lease_token:delivery.lease_token,status:"SENT"}});
    }
    const digestCardDelivery=claimedDigests.find(d=>d.card?.card_type==="button_interaction"&&String(d.card?.main_title?.title||"").includes("每日待办汇总"));
    assert.ok(digestCardDelivery,"bot bridge claims interactive daily digest card");
    assert.ok(digestCardDelivery.card.button_list?.some(b=>b.key==="st:mine:1"),"digest card includes quick action button");
    await call("/api/internal/wecom-bot/heartbeat",{method:"POST",headers:{"x-wecom-bot-id":botId},token:secret,body:{worker_id:"qa-worker",connected:true,claimed:true}});
    const claimedHeartbeatSettings=await api("settings",{token:admin});
    assert.ok(claimedHeartbeatSettings.wecom_bot.worker.last_claim_at,"heartbeat records the last successful claim");
    assert.equal(claimedHeartbeatSettings.minimum_set.groups.find(g=>g.id==="bot").items.filter(i=>i.level==="required"&&i.configured===false).length,0,"every required bot item is configured");
    console.log("PASS bot daily digest: settings flags, idempotent ops tick, interactive bot digest card claim");
    const beforeBotOnly = once(child, "exit");
    child.kill();
    await beforeBotOnly;
    const botOnlyEnv={
      WECOM_BOT_ENABLED: "true", WECOM_BOT_ID: botId, WECOM_BOT_BRIDGE_SECRET: secret,
      WECOM_ENABLED: "false", WECOM_CALLBACK_ENABLED: "false", WECOM_MEDIA_ENABLED: "false", WECOM_OAUTH_ENABLED: "false",
      WECOM_CORP_ID: "", WECOM_AGENT_ID: "", WECOM_AGENT_SECRET: "", WECOM_CALLBACK_TOKEN: "", WECOM_ENCODING_AES_KEY: "",
    };
    await startApp("false",botOnlyEnv);
    await call("/api/internal/wecom-bot/heartbeat", {method:"POST", headers:hdr, token:secret,
      body:{worker_id:"qa-worker", connected:true, claimed:false}});
    const botOnly = await api("settings", {token: admin});
    assert.deepEqual(botOnly.minimum_set.modes, ["智能机器人"]);
    assert.equal(botOnly.minimum_set.groups.find(group => group.id === "app").active, false);
    assert.ok(botOnly.checks.every(check => check.state === "DISABLED"));
    assert.equal(botOnly.minimum_set.missing, 0, "application credentials are optional for the robot");
    assert.equal(botOnly.wecom_bot.worker.connected, true);
    assert.equal(botOnly.wecom.corp_id_configured || botOnly.wecom.secret_configured || botOnly.wecom.agent_id > 0, false);
    assert.equal(botOnly.wecom_bot.app_fallback_configured, false);
    assert.equal(botOnly.wecom_bot.worker_secret_in_web, false);
    console.log("PASS bot-only settings: no application credentials or application fallback");
    await api(`wecom/inbox/conversations/${conversation.id}/messages`,{token:admin,expected:404});
    if(process.env.SOCIALTASK_WECOM_BOT_UI_QA==="1"){
      // Exercise the existing corporate bot conversations with their CorpID and no application credentials.
      const stoppedUnscopedBot=once(child,"exit");child.kill();await stoppedUnscopedBot;
      await startApp("false",{...botOnlyEnv,WECOM_CORP_ID:corp});
      const browser=spawn(process.env.QA_PYTHON||"python3",["scripts/qa-wecom-bot-ui.py"],{stdio:"inherit",
        env:{...process.env,QA_WEB_URL:base,QA_CONFIRM_DISPOSABLE:"YES",QA_ADMIN_USERNAME:"fixture-admin",QA_ADMIN_PASSWORD:password}});
      assert.equal((await once(browser,"exit"))[0],0,"real browser bot workbench");
    }
    // Deletion checks below use the original tenant and its retained message source.
    const stoppedBotOnly=once(child,"exit");
    child.kill();
    await stoppedBotOnly;
    await startApp("false");
  }
  {
    const get = (path) => api(path, { token: admin });
    const remove = (id, token = admin, expected = 200, version) =>
      api(`tasks/${id}${version === undefined ? "" : "?expectedVersion=" + version}`, { method: "DELETE", token, expected });
    const target = await get(`tasks/${mediaTicket.id}`);
    const receipts = await pg.query(`INSERT INTO notifications(event_key,task_id,person_id,event_type,state)
      SELECT 'QA-DELETE-'||state,$1,$2,'TASK_REMINDER',state FROM unnest(ARRAY['PENDING','SENDING','SENT']) state
      RETURNING id,state`, [target.id, worker.id]);
    const reportPath = "reports/tickets?type=SERVICE_TICKET";
    const reportRpcStart = gatewayRequests.length;
    const report = await get(reportPath);
    assert.equal(gatewayRequests.slice(reportRpcStart).filter(path => path === "/rest/v1/rpc/api_query").length, 3,
      "ticket report must use one aggregate query plus configuration and authentication");
    const before = report.summary;
    assert.equal(report.by_type.length, 1);
    assert.equal(report.by_type[0].dimension, "SERVICE_TICKET");
    assert.equal(Number(report.by_type[0].total), Number(before.total));
    assert.equal(report.by_status.reduce((total, row) => total + Number(row.total), 0), Number(before.total));
    assert.equal(typeof report.crm_funnel.customers_total, "number");
    assert.ok(Array.isArray(report.crm_funnel.by_customer_segment));
    // Shanghai midnight includes the first instant, not the first of the following day.
    const originalCreatedAt = (await pg.query("SELECT created_at FROM tasks WHERE id=$1", [target.id])).rows[0].created_at;
    await pg.query("UPDATE tasks SET created_at='2024-12-30T16:00:00Z' WHERE id=$1", [target.id]);
    try {
      const filtered = await get(reportPath + "&from=2024-12-31&to=2024-12-31");
      assert.equal(Number(filtered.summary.total), 1);
      assert.deepEqual(filtered.daily.map(row => row.day), ["2024-12-31"]);
      const empty = await get(reportPath + "&from=2024-12-30&to=2024-12-30");
      assert.equal(Number(empty.summary.total), 0);
      assert.deepEqual(empty.by_status, []);
    } finally {
      await pg.query("UPDATE tasks SET created_at=$2 WHERE id=$1", [target.id, originalCreatedAt]);
    }
    await api(reportPath, { token: workerToken, expected: 403 });
    await remove(target.id, null, 401);
    await remove(target.id, workerToken, 403);
    await remove(target.id, admin, 400, "invalid");
    await remove(target.id, admin, 409, Number(target.version) - 1);
    assert.equal((await get(`tasks/${target.id}`)).status, "COMPLETED");

    await pg.query("INSERT INTO users(username,password_hash,role) SELECT 'qa-delete-manager',password_hash,'manager' FROM users WHERE username='fixture-admin'");
    const managerToken = (await auth("qa-delete-manager")).access_token;
    assert.deepEqual(await remove(target.id, managerToken, 200, target.version), { deleted: true });
    await remove(target.id, managerToken, 404);
    await api(`tasks/${target.id}`, { token: workerToken, expected: 404 });
    assert.ok(!(await get("tasks?q=" + target.task_no)).some(row => row.id === target.id));
    assert.ok(!(await api("me/tasks", { token: workerToken })).some(row => row.id === target.id));
    const survivingReceipts = await pg.query("SELECT state,task_id,deleted_task_id FROM notifications WHERE event_key LIKE 'QA-DELETE-%' ORDER BY state");
    assert.deepEqual(survivingReceipts.rows.map(row => [row.state, row.task_id, Number(row.deleted_task_id)]), [
      ["SENDING", null, target.id], ["SENT", null, target.id],
    ]);
    const sending = receipts.rows.find(row => row.state === "SENDING");
    await pg.query("UPDATE notifications SET state='FAILED' WHERE id=$1", [sending.id]);
    await post(`notifications/${sending.id}/retry`, admin, {}, 409);
    assert.deepEqual(await api(`attachments/${proof.id}`, { token: admin, output: "bytes" }), png);
    assert.ok((await get(`wecom/inbox/conversations/${conversation.id}/messages`)).some(row => row.id === messages[0].id));
    const after = (await get(reportPath)).summary;
    assert.equal(Number(after.total), Number(before.total) - 1);
    assert.equal(Number(after.completed), Number(before.completed) - 1);
    const deletionAudit = await pg.query("SELECT before_json->>'task_no' AS number FROM audit_logs WHERE entity='task' AND entity_id=$1 AND action='DELETE'", [String(target.id)]);
    assert.deepEqual(deletionAudit.rows, [{ number: target.task_no }]);

    const publishId = workA.rows[0].id;
    const workId = crossA.rows[0].id;
    await remove(publishId);
    assert.ok((await get(`works/${workId}/comments`)).some(row => row.id === crossComment.id));
    assert.ok((await get(`customers/${c1.id}`)).sources.some(row => Number(row.work_id) === Number(workId)));
    const commentTask = await post(`works/${workId}/comment-tasks`, admin, {
      assistantId: assistantPerson.id, commentText: "测试评论任务", deadline: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await remove(commentTask.id);
    const evidence = (await get(`customers/${c1.id}`)).attempts.find(row => Number(row.task_id) === Number(stopRound.author_task_id));
    await remove(stopRound.author_task_id);
    const customer = await get(`customers/${c1.id}`);
    assert.equal(customer.status, "RESPONDED");
    assert.ok(customer.attempts.some(row => row.id === evidence.id && row.attachment_id === evidence.attachment_id));
    assert.equal((await get(`tasks/${stopRound.assistant_task_id}`)).status, "STOPPED");
    await remove(stopRound.assistant_task_id);
    await remove(followRow.task_id);
    assert.ok(!(await get("customers/followups?state=PENDING")).some(row => Number(row.round_id) === Number(followRow.round_id)));
    const mistakenCustomer = await createCustomer({ externalUid: "qa-delete-first-round" });
    await pg.exec("ALTER TABLE tasks ADD CONSTRAINT qa_contact_dispatch_failure CHECK (type <> 'CONTACT_ASSISTANT') NOT VALID");
    try {
      await round1(mistakenCustomer, 409);
      const rolledBack = await get(`customers/${mistakenCustomer.id}`);
      assert.deepEqual(rolledBack.contact_rounds, []);
      assert.deepEqual(rolledBack.timeline, []);
    } finally {
      await pg.exec("ALTER TABLE tasks DROP CONSTRAINT qa_contact_dispatch_failure");
    }
    const mistakenRound = await round1(mistakenCustomer);
    await remove(mistakenRound.author_task_id);
    assert.equal((await get(`tasks/${mistakenRound.assistant_task_id}`)).status, "PENDING");
    await remove(mistakenRound.assistant_task_id);
    const replacement = await round1(mistakenCustomer);
    assert.notEqual(replacement.id, mistakenRound.id);
    const taskPath = `tasks/${replacement.author_task_id}`;
    const original = await get(taskPath);
    await post(taskPath + "/sla/pause", admin, { reason: "等待客户补充信息" });
    await remove(original.id, admin, 409, original.version);
    const paused = await get(taskPath);
    await post(taskPath + "/sla/resume", admin, {});
    await remove(original.id, admin, 409, paused.version);
    const resumed = await get(taskPath);
    const destination = await createCustomer({ externalUid: "qa-delete-merge-destination" });
    await post(`customers/${mistakenCustomer.id}/merge`, admin, { targetCustomerId: destination.id, reason: "测试客户归并" });
    await remove(original.id, admin, 409, resumed.version);
    assert.equal((await get(taskPath)).customer_id, destination.id);
    console.log("PASS task deletion: six types, roles, stale version, audit, notifications, reports, shared media, source messages, works and contact rounds");
  }

  if (process.env.SOCIALTASK_TICKET_TEMPLATES_QA === "1" || process.env.SOCIALTASK_FULL_UI_QA === "1") {
    const browser = spawn(process.env.QA_PYTHON || "python3", ["scripts/qa-ticket-templates.py"], {
      stdio: "inherit",
      env: { ...process.env, QA_WEB_URL: base, QA_CONFIRM_DISPOSABLE: "YES",
        QA_ADMIN_USERNAME: "fixture-admin", QA_ADMIN_PASSWORD: password,
        QA_WORKER_USERNAME: "fixture-worker", QA_WORKER_PASSWORD: standby, QA_WORKER_ID: String(worker.id) },
    });
    const [exitCode] = await once(browser, "exit");
    assert.equal(exitCode, 0, "Ticket template designer and versioned submission in Chromium");
  }

  // Coze 等单进程宿主没有独立调度容器，内置调度是唯一的定时来源。
  // 先用当前实例备好数据，再起一个内置调度实例，确认它在没有任何外部 cron 请求时自己完成一次 tick。
  await pg.query("UPDATE people SET wecom_userid=COALESCE(NULLIF(wecom_userid,''),'qa-inprocess-worker') WHERE id=$1",[worker.id]);
  await post("tickets",admin,{
    title:"内置调度验收工单",
    description:"用于验证单进程宿主的内置调度能自己完成一次 tick",
    assigneeId:worker.id,
    priority:"NORMAL",
    deadline:new Date(Date.now()+86_400_000).toISOString(),
  });
  {
    const inProcessStopped=once(child,"exit"); child.kill(); await inProcessStopped;
    await startApp("true",{
      SCHEDULER_MODE:"",
      WECOM_CALLBACK_ENABLED:"false",
      WECOM_OAUTH_ENABLED:"true",
      WECOM_DAILY_DIGEST_ENABLED:"true",
      WECOM_DAILY_DIGEST_HOUR:"0",
      WECOM_DAILY_DIGEST_WORKDAYS_ONLY:"false",
    });
    const oauthOnly = await api("settings", {token: admin});
    assert.deepEqual(oauthOnly.minimum_set.modes, ["自建应用"], "OAuth can run with application sending disabled");
    const oauthRequirements = oauthOnly.minimum_set.groups.find(group => group.id === "app").items;
    assert.deepEqual(oauthRequirements.filter(item => item.level === "required").map(item => item.env).sort(),
      ["APP_PUBLIC_URL", "WECOM_AGENT_ID", "WECOM_AGENT_SECRET", "WECOM_CORP_ID"]);
    let inProcessDigest=null;
    for(let i=0;i<80&&!inProcessDigest;i++){
      await delay(250);
      inProcessDigest=(await pg.query("SELECT id FROM notifications WHERE event_type='DAILY_DIGEST' LIMIT 1")).rows[0]??null;
    }
    assert.ok(inProcessDigest,"in-process scheduler must complete a tick without any external cron request");
    console.log("PASS in-process scheduler: single-process host runs a tick with no external cron");
  }
  if (process.env.SOCIALTASK_WECOM_QA === "1") {
    async function restartApp(schedulerEnabled, env) {
      const stopped=once(child,"exit");
      child.kill();
      await stopped;
      await startApp(schedulerEnabled,env);
    }
    const {verifyContentGovernance,verifyArchiveBrowser}=await import("./qa-content-governance.mjs");
    await verifyContentGovernance({pg,api,post,admin,workerToken});
    const {verifyKfReplies}=await import("./qa-kf-replies.mjs");
    await verifyKfReplies({pg,api,post,admin,workerToken,corp,restartApp,base,password});
    const {verifyCustomerDispatch}=await import("./qa-customer-dispatch.mjs");
    await verifyCustomerDispatch({pg,post,api,admin,workerToken,worker,corp,startApp:restartApp,
      browserArchive:process.env.SOCIALTASK_ARCHIVE_UI_QA==="1"?(args)=>verifyArchiveBrowser({pg,base,password,api,post,admin,...args}):undefined});
    const board=await api("dashboard?scope=customers",{token:admin});
    const totals=(await pg.query("SELECT status,count(*)::int AS total FROM tasks WHERE customer_id IS NOT NULL GROUP BY status")).rows;
    assert.equal(Number(board.total_tasks),totals.reduce((n,row)=>n+row.total,0));
    for(const {status,total} of totals.filter(r=>["PENDING","REWORK","SUBMITTED","COMPLETED"].includes(r.status))){
      const cards=board.board.filter(r=>r.status===status);
      assert.equal(cards.length,Math.min(total,4));
      assert.ok(cards.every(r=>r.customer_id&&Number(r.column_total)===total));
    }
    console.log("PASS 客户工单看板各列全量计数、卡片样本与数据库一致");

  }
  if (process.env.SOCIALTASK_WECOM_QA === "1" || process.env.SOCIALTASK_SETTINGS_QA === "1") {
    const { verifyWecomAppSettings } = await import("./qa-wecom-app-settings.mjs");
    const restart = async env => {
      const stopped = once(child, "exit"); child.kill(); await stopped;
      await startApp("false", env);
    };
    await verifyWecomAppSettings({ api, pg, admin, workerToken, restart, base, password });
  }

} catch (e) {
  console.error(appLog, rpcErrors);
  throw e;
} finally {
  child?.kill();
  gateway?.closeAllConnections();
  gateway?.close();
  await wecomMock?.close();
  await botFallbackMock?.close();
  await pg.close();
}
