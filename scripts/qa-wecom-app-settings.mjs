// Uses the isolated Next/PostgreSQL harness and loopback provider exclusively.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { fileURLToPath } from "node:url";

export async function verifyWecomAppSettings({ api, pg, admin, workerToken, restart, base, password }) {
  const corp = "wwSettingsFixture", agent = 1000087;
  const firstSecret = "fixture-initial-secret", replacement = "fixture-replaced-secret";
  let tokenChecks = 0, agentChecks = 0;
  const sent = [];
  const provider = createServer(async (req,res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let answer = { errcode: 40013 };
    if (url.pathname === "/cgi-bin/gettoken" && url.searchParams.get("corpid") === corp &&
        [firstSecret, replacement].includes(url.searchParams.get("corpsecret"))) {
      tokenChecks++;
      answer = { errcode: 0, access_token: "test-token-" + (url.searchParams.get("corpsecret") === replacement ? "rotated" : "first") };
    }
    if (url.pathname === "/cgi-bin/agent/get" && url.searchParams.get("agentid") === String(agent) &&
        ["test-token-first","test-token-rotated"].includes(url.searchParams.get("access_token"))) {
      agentChecks++;
      answer = { errcode: 0, name: "fixture-" + url.searchParams.get("access_token") };
    }
    if (url.pathname === "/cgi-bin/message/send" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (body.agentid === agent && body.touser === "fixture_settings_peer" && body.msgtype === "text") {
        sent.push({token:url.searchParams.get("access_token"), text:body.text.content});
        answer = {errcode:0,msgid:"fixture-settings-" + sent.length};
      }
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(answer));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const env = {
    WECOM_CORP_ID: corp, WECOM_AGENT_ID: String(agent), WECOM_AGENT_SECRET: firstSecret,
    WECOM_CALLBACK_ENABLED: "false", WECOM_OAUTH_ENABLED: "false", WECOM_MEDIA_ENABLED: "false",
    SOCIALTASK_CONFIG_KEY: "", APP_PUBLIC_URL: "", QA_WECOM_ORIGIN: "http://127.0.0.1:" + provider.address().port,
    NODE_OPTIONS: "--require " + JSON.stringify(fileURLToPath(new URL("./wecom-transport-preload.cjs", import.meta.url))),
  };
  const read = () => api("settings", {token:admin});
  const write = (body, expected=200, token=admin) => api("settings/wecom-app", {method:"PUT",token,body,expected});
  const diagnose = () => api("wecom/diagnose", {token:admin});
  const data = { enabled:true, mediaEnabled:false, callbackEnabled:false, oauthEnabled:false, corpId:corp, agentId:agent, publicUrl:"" };
  try {
    await restart(env);
    const proxyStatus = (origin, proto) => new Promise((resolve, reject) => {
      const req = request(base+"/api/proxy/settings/wecom-app", {method:"PUT", headers:{
        Cookie:"socialtask_session="+admin, Host:"qa-ingress.invalid", Origin:origin,
        "Content-Type":"application/json", ...(proto ? {"X-Forwarded-Proto":proto} : {}),
      }}, res => { res.resume(); resolve(res.statusCode); });
      req.on("error",reject);
      req.end(JSON.stringify({expectedVersion:-1}));
    });
    assert.equal(await proxyStatus("http://qa-ingress.invalid"),409);
    assert.equal(await proxyStatus("https://qa-ingress.invalid","https"),409);
    assert.equal(await proxyStatus("https://foreign.invalid","https"),403);
    await pg.exec("ALTER TABLE wecom_app_settings RENAME TO qa_unavailable_app_settings");
    try {
      await api("wecom/callback",{method:"POST",body:"<xml/>",expected:503});
      assert.equal((await read()).wecom_app.schemaReady,false);
    } finally {
      await pg.exec("ALTER TABLE qa_unavailable_app_settings RENAME TO wecom_app_settings");
    }
    const fresh = (await read()).wecom_app;
    assert.equal(fresh.version,0);
    assert.equal(fresh.keyReady,false);
    await write({...data,expectedVersion:0},403,workerToken);
    await write({...data,expectedVersion:0,secret:replacement},503);
    const inherited = await write({...data,expectedVersion:0});
    assert.equal(inherited.version,1);
    assert.equal((await diagnose()).agent_name,"fixture-test-token-first");
    const persisted = async () => (await pg.query("SELECT * FROM wecom_app_settings WHERE id=1")).rows[0];
    assert.deepEqual((await persisted()).secret_ciphers,{});
    env.SOCIALTASK_CONFIG_KEY = randomBytes(32).toString("base64");
    await restart(env);
    const person = await api("people", {method:"POST", token:admin, body:{
      personNo:"SETTINGS_TEST",name:"应用配置验收",personType:"support",wecomUserId:"fixture_settings_peer",
    }});
    const thread = (await pg.query("INSERT INTO wecom_conversations(channel,peer_userid,person_id,wecom_corp_id,last_message_at) VALUES('WECOM_APP','fixture_settings_peer',$1,$2,now()) RETURNING id",[person.id,corp])).rows[0].id;
    const reply = async content => {
      const receipt = await api("wecom/inbox/conversations/"+thread+"/reply", {method:"POST",token:admin,body:{content,requestId:randomUUID()}});
      assert.equal(receipt.delivery_status,"ACCEPTED");
    };
    await reply("before rotation");
    assert.deepEqual(sent.at(-1), {token:"test-token-first",text:"before rotation"});
    if (process.env.SOCIALTASK_SETTINGS_UI_QA === "1" || process.env.SOCIALTASK_WECOM_BOT_UI_QA === "1") {
      const browser = spawn(process.env.QA_PYTHON || "python3", ["scripts/qa-wecom-app-settings-ui.py"], {
        stdio:"inherit", env:{...process.env, QA_WEB_URL:base, QA_CONFIRM_DISPOSABLE:"YES",
          QA_ADMIN_USERNAME:"fixture-admin", QA_ADMIN_PASSWORD:password, QA_SETTINGS_SECRET:replacement},
      });
      assert.equal((await once(browser,"exit"))[0],0,"Chromium saves and reloads actual application settings");
    } else {
      await write({...data,expectedVersion:1,secret:replacement,mediaEnabled:true});
    }
    // Same Web process still holds a live pre-rotation access token from the first send.
    await reply("after rotation");
    assert.deepEqual(sent.at(-1), {token:"test-token-rotated",text:"after rotation"});
    const saved = (await read()).wecom_app;
    assert.equal(saved.version,2); assert.equal(saved.secretConfigured,true);
    assert.equal((await api("wecom/config",{token:admin})).media_enabled,true);
    assert.equal((await diagnose()).agent_name,"fixture-test-token-rotated");
    assert.equal(JSON.stringify(await read()).includes(replacement),false);
    assert.equal(JSON.stringify(await persisted()).includes(replacement),false);
    assert.equal(JSON.stringify((await pg.query("SELECT after_json FROM audit_logs WHERE entity='wecom_app_settings'")).rows).includes(replacement),false);
    await write({...data,expectedVersion:1},409);
    await write({...data,expectedVersion:2,callbackEnabled:true},400);
    const oauth = {...data,expectedVersion:2,oauthEnabled:true,publicUrl:"https://settings-fixture.invalid", secret:""};
    await write(oauth);
    assert.equal((await diagnose()).agent_name,"fixture-test-token-rotated");
    const oauthRedirect = await fetch(base+"/api/auth/wecom/start?next=/admin/messages",{redirect:"manual"});
    const location = new URL(oauthRedirect.headers.get("location"));
    assert.equal(location.searchParams.get("appid"),corp);
    assert.equal(location.searchParams.get("agentid"),String(agent));
    assert.equal(location.searchParams.get("redirect_uri"),oauth.publicUrl+"/api/auth/wecom/callback");
    await restart(env);
    assert.equal((await read()).wecom_app.version,3);
    assert.equal((await diagnose()).agent_name,"fixture-test-token-rotated");
    const competing = async enabled => {
      const response = await fetch(base+"/api/v1/settings/wecom-app", {
        method:"PUT", headers: {Authorization:"Bearer "+admin,"Content-Type":"application/json"},
        body:JSON.stringify({...oauth,expectedVersion:3,enabled}),
      });
      return response.status;
    };
    assert.deepEqual((await Promise.all([competing(false),competing(true)])).sort(),[200,409]);
    assert.equal((await read()).wecom_app.version,4);

    await write({...data,expectedVersion:4,agentId:agent+1,secret:replacement},409);
    const otherCorp = "wwSettingsOther";
    await write({...data,expectedVersion:4,corpId:otherCorp,secret:replacement});
    await api("wecom/inbox/conversations/"+thread+"/messages", {token:admin,expected:404});
    await write({...data,expectedVersion:5,agentId:agent+1,secret:replacement},409);
    const restored = await write({...data,expectedVersion:5,secret:replacement});
    assert.equal(restored.version,6);
    const callbackOnlyCorp = "wwCallbackFixture";
    const callbackOnly = { ...data, corpId:callbackOnlyCorp, agentId:0, enabled:false, callbackEnabled:true,
      callbackToken:"fixture-callback-token", aesKey:randomBytes(32).toString("base64").slice(0,43), publicUrl:oauth.publicUrl };
    await write({...callbackOnly, expectedVersion:6});
    async function callback(credentials, userid, agentId, expected) {
      const timestamp = String(Math.floor(Date.now()/1000)), nonce = randomUUID().replaceAll("-","");
      const xml = Buffer.from("<xml><FromUserName>"+userid+"</FromUserName><MsgType>text</MsgType><Content>fixture</Content><MsgId>"+nonce+"</MsgId><AgentID>"+agentId+"</AgentID></xml>");
      const length = Buffer.alloc(4); length.writeUInt32BE(xml.length);
      const plain = Buffer.concat([randomBytes(16),length,xml,Buffer.from(callbackOnlyCorp)]);
      const pad = 32-plain.length%32;
      const key = Buffer.from(credentials.aesKey+"=","base64");
      const cipher = createCipheriv("aes-256-cbc",key,key.subarray(0,16)).setAutoPadding(false);
      const encrypted = Buffer.concat([cipher.update(Buffer.concat([plain,Buffer.alloc(pad,pad)])),cipher.final()]).toString("base64");
      const signature = createHash("sha1").update([timestamp,nonce,credentials.callbackToken,encrypted].sort().join("")).digest("hex");
      const params = new URLSearchParams({timestamp,nonce,msg_signature:signature});
      return api("wecom/callback?"+params,{method:"POST",headers:{"Content-Type":"text/xml"},
        body:"<xml><Encrypt><![CDATA["+encrypted+"]]></Encrypt></xml>",output:"text",expected});
    }
    const legacyOwner = await api("people",{method:"POST",token:admin,body:{
      personNo:"LEGACY_CALLBACK_PEER",name:"旧回调成员",personType:"support",wecomUserId:"callback_peer"}});
    await pg.query("INSERT INTO wecom_conversations(channel,peer_userid,person_id) VALUES('WECOM_APP','callback_peer',$1)",[legacyOwner.id]);
    const rotated = {...callbackOnly,callbackToken:"fixture-new-callback-token",aesKey:randomBytes(32).toString("base64").slice(0,43)};
    await write({...rotated,expectedVersion:7},409);
    assert.equal(await callback(callbackOnly,"callback_peer",100001,200),"success");
    await write({...rotated,expectedVersion:7});
    await callback(rotated,"callback_peer",100002,403);
    await callback(rotated,"different_peer",100002,403);
    assert.equal(await callback(rotated,"different_peer",100001,200),"success");
    const captured = (await pg.query("SELECT DISTINCT wecom_agent_id FROM wecom_conversations WHERE wecom_corp_id=$1",[callbackOnlyCorp])).rows;
    assert.deepEqual(captured,[{wecom_agent_id:100001}]);
    await write({...rotated, expectedVersion:8, enabled:true, agentId:100002, secret:replacement},409);
    await write({...rotated, expectedVersion:8, enabled:true, agentId:100001, secret:replacement});
    await write({...data,expectedVersion:9,secret:replacement});
    await restart({...env,SOCIALTASK_CONFIG_KEY:""});
    assert.equal((await read()).wecom_app.keyReady,false);
    assert.equal((await read()).wecom_app.credentialError,true);
    assert.equal((await api("wecom/config",{token:admin})).outbound_enabled,false);
    assert.equal((await read()).wecom_app.secretConfigured,true);
    assert.ok(tokenChecks>=4 && agentChecks>=4);
    await pg.exec("DELETE FROM wecom_app_settings");
    const bridgeSecret = "private-fixture-bridge-for-standalone-bot-only";
    await restart({...env,WECOM_CORP_ID:"",WECOM_AGENT_ID:"",WECOM_AGENT_SECRET:"",WECOM_BOT_ENABLED:"true",
      WECOM_BOT_BRIDGE_SECRET:bridgeSecret,WECOM_BOT_ID:"fixture-standalone",APP_PUBLIC_URL:"https://original.fixture.invalid"});
    const owner = await api("people",{method:"POST",token:admin,body:{
      personNo:"STANDALONE_USER",name:"独立机器人用户",personType:"support",wecomUserId:"standalone_actor"}});
    await api("people/"+owner.id+"/credentials",{method:"POST",token:admin,body:{username:"standalone-fixture",password}});
    const task = await api("tickets",{method:"POST",token:admin,body:{title:"验证机器人身份",description:"本地验收",
      assigneeId:owner.id,priority:"NORMAL",deadline:new Date(Date.now()+86400000).toISOString()}});
    const bridge = async (op,body) => {
      const res = await fetch(base+"/api/internal/wecom-bot/"+op,{method:"POST",headers:{
        Authorization:"Bearer "+bridgeSecret,"Content-Type":"application/json","X-Wecom-Bot-Id":"fixture-standalone",
      },body:JSON.stringify(body)});
      assert.equal(res.status,200);
      return res.json();
    };
    const event = text => bridge("event",{event_id:randomUUID(),actor_id:"standalone_actor",chat_id:"standalone_actor",
      chat_type:"single",message_type:"text",kind:"message",text});
    await event("使用帮助");
    const inbox = () => api("wecom/inbox/conversations?q=standalone_actor",{token:admin});
    const [oldThread] = await inbox();
    assert.equal(oldThread.person_id,owner.id);
    const queued = await api("wecom/inbox/conversations/"+oldThread.id+"/reply",{method:"POST",token:admin,body:{content:"独立会话回复",requestId:randomUUID()}});
    const dual = {...data,corpId:"wwNewStandaloneApp",publicUrl:oauth.publicUrl,secret:replacement};
    await write({...dual,expectedVersion:0});
    assert.equal((await read()).wecom_app.version,1);
    const card = await event("详情 #"+task.id);
    assert.equal(card.card.card_action.url,oauth.publicUrl+"/m/tasks/"+task.id);
    const history = await inbox();
    assert.deepEqual(history.map(t=>[t.id,t.person_id,t.wecom_corp_id]),[[oldThread.id,owner.id,""]]);
    await pg.exec("UPDATE notifications SET state='NOT_CONFIGURED' WHERE state='PENDING'");
    const {delivery} = await bridge("claim",{});
    assert.equal(delivery.id,"m:"+queued.id);
    await bridge("ack",{id:delivery.id,lease_token:delivery.lease_token,status:"SENT"});
    assert.equal((await api("wecom/inbox/conversations/"+oldThread.id+"/messages",{token:admin})).find(m=>m.id===queued.id).delivery_status,"SENT");
    await write({...dual,expectedVersion:1,publicUrl:"",secret:""});
    const {publicUrl:_omitted, ...withoutUrl} = dual;
    await write({...withoutUrl,expectedVersion:2,secret:"",mediaEnabled:true});
    assert.equal((await read()).wecom_app.publicUrl,"");
    console.log("PASS WeCom settings: admin-only writes, environment fallback, encrypted rotation, version conflicts, phone-thread identity, OAuth, provider credential use and persistence across restart");
  } finally {
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
  }
}
