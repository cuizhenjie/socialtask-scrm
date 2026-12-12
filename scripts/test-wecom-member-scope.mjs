// Isolated PostgreSQL and provider fixtures exercise corporate identity boundaries through the live handlers.
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const web = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { PGlite } = web("@electric-sql/pglite");
const ts = web("typescript");
web.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);

const key = randomBytes(32);
const corpA = "wwScopeA", corpB = "wwScopeB";
Object.assign(process.env, {
  SUPABASE_URL: "http://scope-fixture.invalid", SUPABASE_SERVICE_ROLE_KEY: "local-fixture-only",
  WECOM_ENABLED: "true", WECOM_CORP_ID: corpA, WECOM_AGENT_ID: "1000", WECOM_AGENT_SECRET: "fixture-app",
  WECOM_CALLBACK_ENABLED: "true", WECOM_CALLBACK_TOKEN: "fixture-callback", WECOM_ENCODING_AES_KEY: key.toString("base64").replace(/=+$/, ""),
  WECOM_BOT_ENABLED: "false", WECOM_BOT_ID: "scope-bot-a", WECOM_BOT_BRIDGE_SECRET: "local-bridge-fixture".repeat(2),
  APP_PUBLIC_URL: "https://scope-fixture.invalid",
});
const db = new PGlite();
const { authenticate, issueSession } = web("./src/lib/api/context.ts");
const { resolveWecomUser, loginWecom } = web("./src/lib/api/handlers/auth.ts");
const { wecomCallbackReceive, wecomMessages, wecomReply } = web("./src/lib/api/handlers/wecom.ts");
const { withWecomApp } = web("./src/lib/api/wecom-app-config.ts");
const { createPerson, updatePerson } = web("./src/lib/api/handlers/people.ts");
const { syncDirectory } = web("./src/lib/api/handlers/wecom-directory.ts");
const { dispatchNotifications, notificationsList, notificationRetry } = web("./src/lib/api/handlers/notification.ts");
const { stageNoticeCard } = web("./src/lib/api/notice-card.ts");
const { previewInternalBroadcast, queueInternalBroadcast } = web("./src/lib/api/handlers/wecom-broadcast.ts");
const { enqueueBotMessage, claimBotDelivery } = web("./src/lib/api/handlers/bot-delivery.ts");
const sql = async (statement, params = []) => (await db.query(statement, params)).rows;
const first = async (statement, params = []) => (await sql(statement, params))[0];
const who = (corp) => { process.env.WECOM_CORP_ID = corp; };
const admin = {id: 1, username: "scope-admin", role: "admin", personId: null};
const ctx = (params = {}, body = {}) => ({
  params, body, user: admin, query: new URLSearchParams(),
  request: new Request("http://scope-fixture.invalid/api/v1/wecom/conversations"),
});
const sent = [];
let sharedListed = true;
let loseStageReply = false;
let stageOutage = false;

globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.hostname === "scope-fixture.invalid") {
    const fn = url.pathname.split("/").at(-1);
    assert.ok(["api_query", "api_exec"].includes(fn));
    const statement=JSON.parse(init.body).p_sql;
    if(stageOutage && (statement.startsWith("SELECT public.socialtask_stage_notice_card(") ||
        statement.startsWith("UPDATE notifications SET state='FAILED',last_error="))){
      return Response.json({code:"fixture-staging-outage"}, {status:503});
    }
    try {
      const result = await db.transaction(async tx => {
        await tx.exec("SET LOCAL ROLE service_role");
        return (await tx.query("SELECT public." + fn + "($1) AS answer", [JSON.parse(init.body).p_sql])).rows[0].answer;
      });
      if(loseStageReply && JSON.parse(init.body).p_sql.startsWith("SELECT public.socialtask_stage_notice_card(")){
        loseStageReply=false;
        return Response.json({code:"fixture-stage-response-lost"}, {status:503});
      }
      return Response.json(result);
    } catch (err) {
      console.error("[local-fixture]", err.code, err.message);
      return Response.json({code: err.code, message: err.message}, {status: 400});
    }
  }
  assert.equal(url.hostname, "qyapi.weixin.qq.com");
  if (url.pathname === "/cgi-bin/gettoken") {
    return Response.json({errcode: 0, access_token: url.searchParams.get("corpid"), expires_in: 7200});
  }
  const token = url.searchParams.get("access_token");
  assert.equal(token, process.env.WECOM_CORP_ID, "tokens must belong to the active corporation");
  if (url.pathname === "/cgi-bin/department/list") return Response.json({errcode: 0, department: [{id: 1, parentid: 0, name: "总部"}]});
  if (url.pathname === "/cgi-bin/user/list") {
    const userlist = [{userid: "inactive", name: "已停用", status: 2}];
    if (token === corpA) userlist.push({userid:"manual", name:"甲企业手工绑定", status:1}, {userid:"recover",name:"待认领成员",status:1}, {userid:"cli",name:"管理员",status:1});
    if (sharedListed || token === corpB) userlist.push({userid: "shared", name: token + " 成员", status: 1});
    return Response.json({errcode: 0, userlist});
  }
  assert.equal(url.pathname, "/cgi-bin/message/send");
  const body = JSON.parse(init.body);
  sent.push({corp: token, userid: body.touser, type: body.msgtype});
  return Response.json({errcode: 0, msgid: "receipt-" + sent.length});
};

async function syncOrg(corp) {
  who(corp);
  let result = await syncDirectory(ctx({scope: "organization"}));
  while (result.status === "RUNNING") result = await syncDirectory(ctx({scope: "organization"}, {runId: result.runId}));
  assert.equal(result.status, "COMPLETE");
}
async function receive(corp, userid, providerId) {
  who(corp);
  const timestamp = String(Math.trunc(Date.now() / 1000));
  const msg = Buffer.from("<xml><FromUserName>" + userid + "</FromUserName><MsgType>text</MsgType><MsgId>" +
    providerId + "</MsgId><Content>申请处理</Content><AgentID>1000</AgentID><CreateTime>" + timestamp + "</CreateTime></xml>");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(msg.length);
  const data = Buffer.concat([randomBytes(16), length, msg, Buffer.from(corp)]);
  const pad = 32 - data.length % 32;
  const cipher = createCipheriv("aes-256-cbc", key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([data, Buffer.alloc(pad, pad)])), cipher.final()]).toString("base64");
  const nonce = randomUUID();
  const signature = createHash("sha1").update([process.env.WECOM_CALLBACK_TOKEN, timestamp, nonce, encrypted].sort().join("")).digest("hex");
  const response = await withWecomApp(() => wecomCallbackReceive({
    query: new URLSearchParams({timestamp, nonce, msg_signature: signature}),
    request: new Request("http://scope-fixture.invalid/callback", {method: "POST", body: "<xml><Encrypt>" + encrypted + "</Encrypt></xml>"}),
  }));
  assert.equal(response.status, 200);
  return first("SELECT id,person_id,unread_count FROM wecom_conversations WHERE channel='WECOM_APP' AND wecom_corp_id=$1 AND peer_userid=$2", [corp,userid]);
}
const notice = (personId, eventKey) => first("INSERT INTO notifications(event_key,person_id,event_type,details) VALUES($1,$2,'SLA_REMINDER','工单提醒') RETURNING id", [eventKey, personId]);
const loginFor = (person, name) => first("INSERT INTO users(username,password_hash,role,person_id) VALUES($1,'fixture','support',$2) RETURNING *", [name, person.id]);
const reply = (thread) => wecomReply(ctx({id: String(thread.id)}, {content: "处理回复", requestId: randomUUID()}));
const botIn = (corp, userid) => first("SELECT * FROM public.socialtask_bot_receive_scoped($1,$2,'single',$3,$3,$4,$4,'TEXT','工单')", [corp, process.env.WECOM_BOT_ID, userid, randomUUID()]);

try {
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  const base = new URL("../supabase/", import.meta.url);
  await db.exec(readFileSync(new URL("bootstrap.sql", base), "utf8"));
  for (const migration of readdirSync(new URL("migrations/", base)).filter(name => name.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(new URL("migrations/" + migration, base), "utf8"));
  }
  await sql("INSERT INTO users(username,password_hash,role) VALUES('scope-admin','fixture','admin')");
  const manual = await createPerson(ctx({}, {personNo:"LOCAL",name:"手工绑定",personType:"support",wecomUserId:"manual"}));
  assert.equal(manual.wecom_directory_corp, corpA);
  const unknown = await first("INSERT INTO people(person_no,name,person_type,wecom_userid) VALUES('UNKNOWN','原企业旧账号','support','shared') RETURNING *");
  const recover = await first("INSERT INTO people(person_no,name,person_type,wecom_userid) VALUES('RESTORE','历史员工','support','recover') RETURNING *");
  const oldUser = await loginFor(recover, "existing-credentials");
  await loginFor(unknown, "unknown-credentials");
  await sql("INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json) VALUES('LEGACY-ORDER','旧工单','SERVICE_TICKET',$1,now(),'{}')",[recover.id]);
  await assert.rejects(resolveWecomUser("shared"), err => err.status === 403);
  await assert.rejects(resolveWecomUser("recover"), err => err.status === 403);
  const orphan = await first("INSERT INTO wecom_conversations(channel,peer_userid) VALUES('WECOM_APP','orphan') RETURNING id");
  const orphanBot = await first("INSERT INTO wecom_conversations(channel,bot_id,bot_chat_type,peer_userid) VALUES('WECOM_BOT',$1,'group','historic-grp') RETURNING id", [process.env.WECOM_BOT_ID]);
  for (const corp of [corpA,corpB]) {
    who(corp);
    for (const thread of [orphan,orphanBot]) await assert.rejects(wecomMessages(ctx({id:String(thread.id)})), err => err.status === 404);
  }
  await syncOrg(corpA);
  await syncOrg(corpB);
  const member = (corp, userid) => first("SELECT * FROM people WHERE wecom_directory_corp=$1 AND wecom_userid=$2", [corp,userid]);
  const a = await member(corpA, "shared"), b = await member(corpB, "shared"), left = await member(corpA, "inactive");
  assert.notEqual(a.id, b.id);
  assert.notEqual(unknown.id, a.id);
  assert.notEqual(unknown.id, b.id);
  assert.equal((await first("SELECT wecom_directory_corp FROM people WHERE id=$1",[unknown.id])).wecom_directory_corp,null);
  who(corpA);
  const scopedRecover = await member(corpA,"recover");
  assert.notEqual(scopedRecover.id, recover.id);
  assert.equal((await updatePerson(ctx({id:String(recover.id)}, {name:"历史员工",wecomUserId:"recover"}))).wecom_directory_corp, null);
  await assert.rejects(resolveWecomUser("recover"), err => err.status === 403);
  const confirm = ctx({id:String(recover.id)}, {confirmWecomCorp:true,corp:corpA,wecomUserId:"recover"});
  await assert.rejects(updatePerson({...confirm,user:{...admin,role:"manager"}}),err => err.status === 403);
  const oldPassword = await issueSession(oldUser,"PASSWORD");
  await updatePerson(confirm);
  assert.equal((await resolveWecomUser("recover")).id, oldUser.id);
  assert.equal((await authenticate(oldPassword.access_token)).personId,recover.id);
  assert.equal((await first("SELECT assignee_id FROM tasks WHERE task_no='LEGACY-ORDER'")).assignee_id, recover.id);
  assert.equal((await first("SELECT person_id FROM wecom_department_members WHERE corp_id=$1 AND person_id=$2",[corpA,recover.id])).person_id,recover.id);
  assert.equal((await first("SELECT status FROM people WHERE id=$1",[scopedRecover.id])).status,"INACTIVE");
  await sql("UPDATE people SET group_name='第二组' WHERE id=$1",[recover.id]);
  const newGroup = await first("SELECT * FROM public.socialtask_bot_receive_scoped($1,$2,'group','historic-grp','shared',$3,$4,'TEXT','新企业群消息')",[corpA,process.env.WECOM_BOT_ID,randomUUID(),randomUUID()]);
  assert.notEqual(newGroup.conversation_id,orphanBot.id);
  await assert.rejects(wecomMessages(ctx({id:String(orphanBot.id)})), err => err.status===404);
  const cli = await member(corpA,"cli");
  await sql("UPDATE people SET group_name='第二组' WHERE id=$1",[cli.id]);
  const cliGrant = (corp,person,preview) => first("SELECT public.socialtask_bind_bot_admin($1,$2,$3,$4,NULL,$5) AS state",[admin.id,person.id,corp,"cli",preview]);
  assert.equal((await cliGrant(corpB,cli,false)).state,"SCOPE");
  assert.equal((await cliGrant("",cli,false)).state,"SCOPE");
  assert.equal((await cliGrant(corpA,cli,true)).state,"READY");
  const temp = mkdtempSync(join(tmpdir(),"socialtask-scope-cli-"));
  const actualArgs = process.argv;
  try {
    const conf = join(temp,"fixture.env");
    writeFileSync(conf,"SUPABASE_URL=http://scope-fixture.invalid\nSUPABASE_SERVICE_ROLE_KEY=fixture\nWECOM_CORP_ID="+corpA+"\n");
    process.argv = [process.execPath,"setup-bot-admin.mjs","bind","--userid","cli","--dry-run","--env-file",conf];
    await import("./setup-bot-admin.mjs");
  } finally {
    process.argv = actualArgs;
    rmSync(temp,{recursive:true,force:true});
  }
  assert.equal((await first("SELECT person_id FROM users WHERE id=$1",[admin.id])).person_id,null);
  assert.equal((await cliGrant(corpA,cli,false)).state,"OK");
  assert.equal((await resolveWecomUser("cli")).id,admin.id);
  const userA = await loginFor(a, "support-a");
  await loginFor(b, "support-b");
  await loginFor(left, "stopped-user");
  await loginFor(manual, "manual-user");

  who(corpA);
  assert.equal((await resolveWecomUser("shared")).person_id, a.id);
  await assert.rejects(resolveWecomUser("inactive"), err => err.status === 403);
  const prior = await loginWecom("shared");
  const pwd = await issueSession(userA, "PASSWORD");
  assert.equal((await authenticate(prior.access_token)).personId, a.id);
  who(corpB);
  assert.equal(await authenticate(prior.access_token), null);
  assert.equal((await resolveWecomUser("shared")).person_id, b.id);
  await assert.rejects(resolveWecomUser("manual"), err => err.status===403);
  await assert.rejects(resolveWecomUser("recover"), err => err.status===403);
  const bSession = await loginWecom("shared");
  assert.equal((await authenticate(bSession.access_token)).personId, b.id);

  const legacyThread = await first("INSERT INTO wecom_conversations(channel,peer_userid,person_id,unread_count) VALUES('WECOM_APP','shared',$1,1) RETURNING id", [a.id]);
  const oldId = "legacy-provider-id", legacyKey = createHash("sha256").update("WECOM_APP:" + oldId).digest("hex");
  await sql("INSERT INTO wecom_messages(conversation_id,msg_key,direction,message_type,provider_msgid,message_at) VALUES($1,$2,'INBOUND','TEXT',$3,now())", [legacyThread.id,legacyKey,oldId]);
  await assert.rejects(wecomMessages(ctx({id: String(legacyThread.id)})), err => err.status === 404);
  const replay = await receive(corpA, "shared", oldId);
  assert.equal(replay.id, legacyThread.id);
  assert.equal(replay.unread_count, 1);
  const [aThread] = await Promise.all([receive(corpA, "shared", "provider-same-id"), receive(corpA, "shared", "provider-same-id")]);
  assert.equal(aThread.person_id, a.id);
  assert.equal(aThread.id, legacyThread.id);
  assert.equal((await receive(corpA, "shared", "provider-same-id")).unread_count, 2);
  const bThread = await receive(corpB, "shared", "provider-same-id");
  assert.equal(bThread.person_id, b.id);
  assert.notEqual(aThread.id, bThread.id);
  assert.equal((await reply(bThread)).delivery_status, "ACCEPTED");
  await assert.rejects(reply(aThread), err => err.status === 404);
  await assert.rejects(wecomMessages(ctx({id: String(aThread.id)})), err => err.status === 404);
  assert.deepEqual(sent.splice(0), [{corp: corpB, userid: "shared", type: "text"}]);
  assert.equal((await receive(corpA, "inactive", "provider-inactive")).person_id, null);
  assert.equal((await reply(aThread)).delivery_status, "ACCEPTED");
  assert.equal((await resolveWecomUser("manual")).person_id, manual.id);
  assert.deepEqual(sent.splice(0), [{corp: corpA, userid: "shared", type: "text"}]);

  const oldManualThread = await first("INSERT INTO wecom_conversations(channel,peer_userid,person_id) VALUES('WECOM_APP','manual',$1) RETURNING id",[a.id]);
  await sql("INSERT INTO wecom_messages(conversation_id,msg_key,direction,message_type,content,message_at) VALUES($1,$2,'INBOUND','TEXT','历史成员来信',now())",
    [oldManualThread.id,randomUUID()]);
  for (const [employee, key] of [[a,"a"], [b,"b"], [left,"left"], [manual,"manual"]]) await notice(employee.id, key);
  await dispatchNotifications();
  assert.deepEqual(await sql("SELECT event_key,state FROM notifications ORDER BY id"), [
    {event_key:"a",state:"SENT"}, {event_key:"b",state:"NOT_CONFIGURED"},
    {event_key:"left",state:"NOT_CONFIGURED"}, {event_key:"manual",state:"SENT"},
  ]);
  assert.deepEqual(sent.splice(0), [{corp:corpA,userid:"shared",type:"textcard"}, {corp:corpA,userid:"manual",type:"textcard"}]);
  assert.deepEqual(await first("SELECT wecom_corp_id,person_id FROM wecom_conversations WHERE id=$1",[oldManualThread.id]),{wecom_corp_id:null,person_id:a.id});
  const manualReceipt=await first("SELECT c.id,c.wecom_agent_id,c.person_id FROM wecom_messages m JOIN wecom_conversations c ON c.id=m.conversation_id JOIN notifications n ON n.id=m.notification_id WHERE n.event_key='manual'");
  assert.notEqual(manualReceipt.id,oldManualThread.id);
  assert.equal(manualReceipt.person_id,manual.id);
  assert.equal(manualReceipt.wecom_agent_id,1000);
  const manualNotice=async()=>(await notificationsList(ctx())).find(n=>n.event_key==="manual");
  assert.ok((await manualNotice()).card);
  who(corpB);
  assert.equal((await manualNotice()).card,null);
  who(corpA);

  const stagedApp=await notice(manual.id,"stage-fault-app");
  loseStageReply=true;
  assert.equal((await dispatchNotifications()).failed_attempts,1);
  assert.equal((await first("SELECT state FROM notifications WHERE id=$1",[stagedApp.id])).state,"FAILED");
  assert.equal((await first("SELECT delivery_status FROM wecom_messages WHERE notification_id=$1",[stagedApp.id])).delivery_status,"FAILED");
  await dispatchNotifications();
  assert.equal(sent.length,0);
  await notificationRetry(ctx({id:String(stagedApp.id)}));
  await dispatchNotifications();
  assert.deepEqual(sent.splice(0),[{corp:corpA,userid:"manual",type:"textcard"}]);
  const recovering=await notice(manual.id,"stage-db-outage");
  stageOutage=true;
  await assert.rejects(dispatchNotifications(),e=>e.status===502);
  stageOutage=false;
  assert.deepEqual(await first("SELECT state,wecom_preparing FROM notifications WHERE id=$1",[recovering.id]),{state:"SENDING",wecom_preparing:true});
  const legacy=await first("INSERT INTO notifications(event_key,person_id,event_type,state,attempted_at) VALUES('old-send',$1,'SLA_REMINDER','SENDING',now()-interval '8 minutes') RETURNING id",[manual.id]);
  await sql("UPDATE notifications SET attempted_at=now()-interval '8 minutes' WHERE id=$1",[recovering.id]);
  await dispatchNotifications();
  assert.equal((await first("SELECT state FROM notifications WHERE id=$1",[recovering.id])).state,"FAILED");
  assert.equal((await first("SELECT state FROM notifications WHERE id=$1",[legacy.id])).state,"UNKNOWN");
  assert.equal(sent.length,0,"expiry does not automatically send");
  await assert.rejects(notificationRetry(ctx({id:String(legacy.id)})),e=>e.status===409);
  await notificationRetry(ctx({id:String(recovering.id)}));
  await dispatchNotifications();
  assert.deepEqual(sent.splice(0),[{corp:corpA,userid:"manual",type:"textcard"}]);

  const validOrigin = process.env.APP_PUBLIC_URL;
  delete process.env.APP_PUBLIC_URL;
  await notice(a.id,"text-only-no-public-origin");
  await dispatchNotifications();
  assert.deepEqual(sent.splice(0), [{corp:corpA,userid:"shared",type:"text"}]);
  process.env.APP_PUBLIC_URL = validOrigin;

  const {id: groupId} = await first("SELECT id FROM people_groups WHERE name='第一组'");
  const preview = await previewInternalBroadcast(ctx({}, {groupId}));
  assert.deepEqual(preview.recipients.map(r => r.id).sort((x,y) => x-y), [manual.id, a.id].sort((x,y) => x-y));
  const queued = await queueInternalBroadcast(ctx({}, {groupId, confirmed: true, selection: preview.selection, requestId: randomUUID(), content:"内部公告"}));
  assert.equal(queued.queued, 2);
  who(corpB);
  await dispatchNotifications();
  assert.equal(sent.length, 0);
  assert.ok((await sql("SELECT state FROM notifications WHERE event_type='INTERNAL_BROADCAST'")).every(r => r.state === "NOT_CONFIGURED"));

  who(corpA);
  process.env.WECOM_BOT_ENABLED = "true";
  const chat = await botIn(corpA, "shared");
  const inactiveChat = await botIn(corpA, "inactive");
  assert.equal((await first("SELECT person_id FROM wecom_conversations WHERE id=$1", [chat.conversation_id])).person_id, a.id);
  assert.equal((await first("SELECT person_id FROM wecom_conversations WHERE id=$1", [inactiveChat.conversation_id])).person_id, null);
  const stagedBot=await first("INSERT INTO notifications(event_key,person_id,event_type,details) VALUES('stage-fault-bot',$1,'DAILY_DIGEST','摘要') RETURNING id",[a.id]);
  loseStageReply=true;
  assert.equal((await claimBotDelivery()).delivery,null);
  assert.equal((await first("SELECT state FROM notifications WHERE id=$1",[stagedBot.id])).state,"FAILED");
  assert.equal((await claimBotDelivery()).delivery,null);
  const freshLease=randomUUID();
  const latestClaim=await first("UPDATE notifications SET attempted_at=now(),state='SENDING',wecom_preparing=true,bot_lease=$1,delivery_bot_id=$2 WHERE id=$3 RETURNING *",
    [freshLease,process.env.WECOM_BOT_ID,stagedBot.id]);
  const exampleCard={card_type:"text_notice",main_title:{title:"测试卡片"}};
  assert.equal(await stageNoticeCard(latestClaim,"shared",randomUUID(),exampleCard),"NOT_CONFIGURED");
  assert.equal(await stageNoticeCard({...latestClaim,attempted_at:"2000-01-01T00:00:00Z"},"shared",freshLease,exampleCard),"NOT_CONFIGURED");
  assert.equal((await first("SELECT state FROM notifications WHERE id=$1",[stagedBot.id])).state,"SENDING","stale attempt cannot change the current claim");
  await sql("UPDATE notifications SET state='CANCELLED' WHERE id=$1",[stagedBot.id]);
  const queuedMessage = await enqueueBotMessage(admin, chat.conversation_id, randomUUID(), "指派工单");
  who(corpB);
  await assert.rejects(enqueueBotMessage(admin, chat.conversation_id, randomUUID(), "跨企业"), err => err.status === 409);
  assert.equal((await claimBotDelivery()).delivery, null);
  assert.equal(await authenticate(prior.access_token), null);
  who(corpA);
  sharedListed = false;
  await syncOrg(corpA);
  assert.equal(await authenticate(prior.access_token), null);
  assert.equal((await authenticate(pwd.access_token)).personId, a.id);
  await assert.rejects(resolveWecomUser("shared"), err => err.status === 403);
  await assert.rejects(reply(aThread), err => err.status === 409);
  assert.equal((await claimBotDelivery()).delivery, null);
  assert.equal((await first("SELECT delivery_status FROM wecom_messages WHERE id=$1", [queuedMessage.id])).delivery_status, "FAILED");
  assert.equal((await receive(corpA, "shared", "after-departure")).person_id, null);
  who(corpB);
  assert.equal((await authenticate(bSession.access_token)).personId, b.id);
  sharedListed = true;
  await syncOrg(corpA);
  assert.equal(await authenticate(prior.access_token), null, "a removed member must reauthenticate after becoming visible again");
  assert.equal((await resolveWecomUser("shared")).person_id, a.id);
  who("");
  const localBot = await first("INSERT INTO people(person_no,name,person_type,wecom_userid) VALUES('BOT-LOCAL','独立机器人账号','support','standalone') RETURNING *");
  await loginFor(localBot,"standalone-account");
  assert.equal((await resolveWecomUser("standalone")).person_id,localBot.id);
  const visible = ctx({id:String(orphanBot.id)});
  assert.deepEqual(await wecomMessages(visible), []);
  visible.request.headers.set("x-socialtask-history-revision", "");
  const snapshot = await wecomMessages(visible);
  assert.deepEqual(snapshot.messages, []);
  assert.match(snapshot.revision, /^[a-f0-9]{64}$/);
  visible.request.headers.set("x-socialtask-history-revision", snapshot.revision);
  assert.equal((await wecomMessages(visible)).messages, null);
  await assert.rejects(wecomMessages(ctx({id:String(orphan.id)})), err => err.status===404);
  who(corpB);
  await assert.rejects(resolveWecomUser("standalone"), err => err.status===403);
  console.log("PASS WeCom two-corp and removed-member auth, sessions, directory, callbacks, conversations, SLA notifications, broadcast and bot dispatch");
} finally {
  await db.close();
}
