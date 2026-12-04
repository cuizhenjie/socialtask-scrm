import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

// The caller supplies test-next-runtime's disposable PGlite + Next fixture.
export async function verifyBotWorkbench({pg, api, post, admin, workerToken, botId, bridge}) {
  const get = (path) => api(path, {token: admin});
  const peer = "qa_workbench_chat";
  const person = await post("people",admin,{
    personNo:"QA-BOT-WORKBENCH", name:"工作台合成执行人", personType:"support", wecomUserId:peer,
  });
  const corp = person.wecom_directory_corp;
  assert.ok(corp);
  const app = await pg.query(
    "INSERT INTO wecom_conversations(channel,peer_userid,wecom_corp_id) VALUES('WECOM_APP',$1,$2) RETURNING id", [peer,corp],
  );
  async function inbound(bot, kind, sender, body) {
    const provider = randomUUID();
    const eventKey = createHash("sha256").update(provider).digest("hex");
    return (await pg.query(
      "SELECT * FROM socialtask_bot_receive_scoped($8,$1,$2,$3,$4,$5,$6,'TEXT',$7)",
      [bot,kind,peer,sender,eventKey,provider,body,corp],
    )).rows[0];
  }
  const single = await inbound(botId,"single",peer,"单聊来信");
  const first = await inbound(botId,"group","sender_one","第一位成员的请求");
  const second = await inbound(botId,"group","sender_two","第二位成员的请求");
  const old = await inbound(botId+"-previous","group","sender_one","历史机器人群聊");
  const inbox = "wecom/inbox/conversations";
  const groupPath = inbox+"/"+first.conversation_id;
  const replies = groupPath+"/reply";
  const tickets = groupPath+"/tickets";

  const config = await get("wecom/config");
  assert.equal(config.bot_enabled,true);
  assert.equal(config.bot_configured,true);
  const settings = await get("settings");
  assert.equal(settings.wecom_bot.state,"CONFIGURED");
  assert.equal(settings.wecom_bot.bridge_secret_configured,true);
  assert.equal(typeof settings.wecom_bot.sla_reminders_enabled,"boolean");

  const threads = await get(inbox+"?channel=WECOM_BOT&q="+peer);
  assert.deepEqual(threads.map(t=>Number(t.id)).sort((a,b)=>a-b),
    [first,single,old].map(x=>Number(x.conversation_id)).sort((a,b)=>a-b));
  assert.equal(threads.find(t=>Number(t.id)===Number(first.conversation_id)).current_bot,true);
  assert.equal(threads.find(t=>Number(t.id)===Number(old.conversation_id)).current_bot,false);
  const legacy=await get(inbox+"?channel=WECOM_APP&q="+peer);
  assert.deepEqual(legacy.map(row=>Number(row.id)),[Number(app.rows[0].id)]);
  await api(inbox+"?channel=UNKNOWN",{token:admin,expected:400});
  await api(inbox,{token:workerToken,expected:403});
  const history=await get(groupPath+"/messages");
  assert.deepEqual(history.map(m=>m.sender_userid),["sender_two","sender_one"]);
  assert.deepEqual(history.map(m=>m.content),["第二位成员的请求","第一位成员的请求"]);
  assert.equal(Number((await post(groupPath+"/read",admin,{})).unread_count),0);

  const form={title:"从指定群消息建单",description:"合成测试",assigneeId:Number(person.id),
    priority:"NORMAL",deadline:new Date(Date.now()+86400000).toISOString()};
  await post(tickets,admin,{...form,sourceMessageId:single.message_id},409);
  const task=await post(tickets,admin,{...form,sourceMessageId:first.message_id});
  await post(`people/${person.id}/credentials`,admin,{username:"fixture-workbench-assignee",password:"isolated-workbench-pass"});
  const detail=await bridge("event",{event_id:randomUUID(),kind:"message",chat_type:"single",chat_id:peer,actor_id:peer,
    message_type:"text",text:`详情 #${task.id}`});
  assert.equal(detail.card.main_title.title,`#${task.id} · 待处理`);
  assert.equal(Number(task.source_message_id),Number(first.message_id));
  assert.ok(task.sla?.response_due_at);
  assert.equal(Number((await get(groupPath+"/messages")).find(m=>Number(m.id)===Number(first.message_id)).source_ticket_id),Number(task.id));
  await post(tickets,admin,{...form,sourceMessageId:first.message_id},409);
  assert.deepEqual((await get(tickets)).map(t=>Number(t.id)),[Number(task.id)]);
  const original=Buffer.from("retained fixture bytes");
  const digest=createHash("sha256").update(original).digest("hex");
  await pg.query("INSERT INTO socialtask_bot_media(message_id,slot,filename,media_bytes,digest,payload,expires_at) VALUES ($1,0,'fixture-0.bin',$2,$3,$4,now()+interval '1 hour'),($1,1,'expired.bin',$2,$3,$4,now()-interval '1 minute')",
    [second.message_id,original.length,digest,original]);
  const [{bot_media:files}]=await get(groupPath+"/messages");
  assert.deepEqual(files.map(f=>[Number(f.slot),f.filename,Number(f.media_bytes)]),[[0,"fixture-0.bin",original.length]]);
  const download=`wecom/inbox/messages/${second.message_id}/media`;
  const binary=await api(download+"?slot=0",{token:admin,output:"response"});
  assert.deepEqual(Buffer.from(await binary.arrayBuffer()),original);
  assert.match(binary.headers.get("Content-Disposition"),/^attachment;/);
  await api(download+"?slot=0",{token:workerToken,expected:403});
  await api(download+"?slot=0",{expected:401});
  await api(download+"?slot=1",{token:admin,expected:404});
  await api(download+"?slot=3",{token:admin,expected:400});
  await pg.query("UPDATE wecom_messages SET delivery_status='REDACTED' WHERE id=$1",[second.message_id]);
  await post(tickets,admin,{...form,sourceMessageId:second.message_id},409);
  assert.deepEqual((await get(groupPath+"/messages"))[0].bot_media,[]);
  await api(download+"?slot=0",{token:admin,expected:404});

  await inbound(botId,"group","sender_one","尚待派发的工作台请求");
  // Keep a visible received attachment for the optional browser workflow.
  const attachmentPost=await inbound(botId,"group","sender_two","[文件] 请核对这份附件");
  await pg.query("INSERT INTO socialtask_bot_media(message_id,slot,filename,media_bytes,digest,payload,expires_at) VALUES ($1,0,'fixture-workbench.bin',$2,$3,$4,now()+interval '1 hour')",
    [attachmentPost.message_id,original.length,digest,original]);
  const reply={requestId:randomUUID(),content:"管理员回复整个群聊"};
  await post(replies,workerToken,reply,403);
  const sent=await post(replies,admin,reply);
  assert.equal(sent.delivery_status,"PENDING");
  assert.equal((await post(replies,admin,reply)).id,sent.id);
  await post(replies,admin,{...reply,content:"修改正文"},409);
  await post(inbox+"/"+old.conversation_id+"/reply",admin,reply,409);

  function attachment(type, bytes, requestId=randomUUID()) {
    const data=new FormData();
    data.set("requestId",requestId); data.set("type",type);
    data.set("file",new Blob([bytes]),"fixture.bin");
    return data;
  }
  const mediaPath=groupPath+"/reply-media";
  const bytes=new TextEncoder().encode("fixture bot attachment");
  const media=await api(mediaPath,{method:"POST",token:admin,body:attachment("file",bytes)});
  assert.equal(media.delivery_status,"PENDING");
  assert.equal(Number(media.media_bytes),bytes.length);
  await api(mediaPath,{method:"POST",token:admin,body:attachment("image",bytes),expected:400});
  await api(mediaPath,{method:"POST",token:admin,body:attachment("file",new Uint8Array(4*1024*1024+1)),expected:400});
  const records=await get(groupPath+"/messages");
  for(const row of records) for(const internal of ["payload","lease","bot_lease","request_fingerprint"])
    assert.ok(!(internal in row));
  // Avoid consuming unrelated synthetic events if another scenario drains the same fixture queue.
  await pg.query("UPDATE wecom_messages SET delivery_status='SENT' WHERE id IN ($1,$2)",[sent.id,media.id]);
  await pg.query("UPDATE notifications SET state='SENT' WHERE task_id=$1",[task.id]);
  // The pre-enable reach list must name bound active members without a bot single chat — and
  // must not leak members who already opened one. The BOT-NOCHAT fixture was created upstream
  // in verifyBotFlow, which runs before this module.
  const reach=await api("wecom/bot-reach",{token:admin});
  assert.equal(typeof reach.count==="number" && reach.count>=1,true,"reach list is non-empty in this fixture");
  assert.ok(reach.members.some(m=>m.person_no==="BOT-NOCHAT"&&m.wecom_userid==="nobot_chat_qa"),"no-chat member is listed");
  assert.ok(!reach.members.some(m=>m.wecom_userid===peer),"bot-chat member must not appear in the reach list");
  assert.equal(reach.app_fallback_configured,true,"both channels are live in this fixture");
  await api("wecom/bot-reach",{token:workerToken,expected:403});
  console.log("PASS bot workbench: app/bot and historic conversation isolation, group senders, selected-source ticket + SLA, restricted, expiring originals, and idempotent text/media replies");
  console.log("PASS bot reach: pre-enable list names only un-chatted bound members; admin-only");
}
