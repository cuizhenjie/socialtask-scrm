// Exercises actual Next HTTP handlers, core business code and migrations, with only disposable identities.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
export async function verifyBotFlow({call,pg,api,post,admin,worker,workerToken,botId,secret,mock}){
  const hdr={"x-wecom-bot-id":botId}, path="/api/internal/wecom-bot/";
  const bridge=(op,body,expected=200)=>call(path+op,{method:"POST",headers:hdr,token:secret,body,expected});
  await call(path+"claim",{method:"POST",headers:hdr,token:admin,body:{},expected:401});
  await call(path+"claim",{method:"POST",headers:{"x-wecom-bot-id":"wrong"},token:secret,body:{},expected:401});
  await bridge("event",{kind:"card_action"},400);
  const actor="bot_manager_qa", user="fixture_worker";
  const manager=await post("people",admin,{personNo:"BOT-M01",name:"Bot Manager Fixture",personType:"support",wecomUserId:actor});
  await post("people/"+manager.id+"/credentials",admin,{username:"bot-manager-fixture",password:"isolated-bot-manager-pass"});
  await pg.query("UPDATE users SET role='manager' WHERE person_id=$1",[manager.id]);
  // Other scenario groups may have intentionally unbound the shared fixture.
  await pg.query("UPDATE people SET wecom_userid=$1,status='ACTIVE',wecom_directory_corp=$3 WHERE id=$2",[user,worker.id,manager.wecom_directory_corp]);
  const single=(id,text)=>({event_id:randomUUID(),kind:"message",chat_type:"single",chat_id:id,actor_id:id,message_type:"text",text});
  const event=(id,text)=>bridge("event",single(id,text));
  const click=(id,card,key)=>bridge("event",{...single(id,""),kind:"card_action",message_type:"event",action_key:key,task_id:card.task_id});
  const name=c=>c.card?.main_title?.title;
  const sessions=(await pg.query("SELECT count(*) AS n FROM sessions")).rows[0].n;
  assert.ok((await event(actor,"帮助")).card);
  assert.match(JSON.stringify(await event("unknown_bot_member","待审核")),/未获授权/);
  await event(user,"帮助");
  const attachment={...single(user,""),message_type:"file",media_types:["file"]};
  assert.equal((await bridge("event",attachment)).accept_media,true);
  const mediaBody={event_id:attachment.event_id,index:0,type:"file",content_base64:Buffer.from("%PDF-1.7 fixture").toString("base64")};
  await bridge("media",mediaBody); await bridge("media",mediaBody);
  await bridge("media",{...mediaBody,content_base64:"YWJj"},409);
  await bridge("media",{...mediaBody,index:3},400);
  const forged={...single("unknown_bot_member",""),media_types:["file"],message_type:"file"};
  assert.ok(!(await bridge("event",forged)).accept_media);
  await bridge("media",{...mediaBody,event_id:forged.event_id},404);
  const mediaRow=(await pg.query("SELECT id FROM wecom_messages WHERE provider_msgid=$1",[attachment.event_id])).rows[0];
  const mediaUrl="wecom/inbox/messages/"+mediaRow.id+"/media?slot=0";
  await api(mediaUrl,{token:workerToken,expected:403});
  assert.equal((await api(mediaUrl,{token:admin,output:"bytes"})).toString(),"%PDF-1.7 fixture");
  await pg.query("UPDATE socialtask_bot_media SET expires_at=now()-interval '1 day' WHERE message_id=$1",[mediaRow.id]);
  await api(mediaUrl,{token:admin,expected:404});
  console.log("PASS bot media: verified sender, immutable slots, private attachment download and expiry");
  const group={...single(user,"@工单助手 报单 隔离验收设备断电"),chat_type:"group",chat_id:"bot_fixture_group"};
  const twins=await Promise.all([bridge("event",group),bridge("event",group)]);
  assert.equal(twins.filter(x=>x.card).length,1);
  const report=(await pg.query("SELECT id,message_type FROM wecom_messages WHERE provider_msgid=$1",[group.event_id])).rows[0];
  assert.equal(report.message_type,"BOT_REPORT");
  const inbox=(await pg.query("SELECT unread_count,person_id FROM wecom_conversations WHERE bot_id=$1 AND peer_userid=$2",[botId,group.chat_id])).rows[0];
  assert.equal(inbox.unread_count,1);assert.equal(inbox.person_id,null);
  assert.match(JSON.stringify(await event(actor,"待派报单")),/隔离验收设备断电/);
  const cmd="派单 #"+report.id+" 001 | 确认电源 | 24小时 | 高";
  const [x,y]=await Promise.all([event(actor,cmd),event(actor,cmd)]);
  assert.ok(x.card && y.card);
  const linked=(await pg.query("SELECT id,version,status FROM tasks WHERE source_message_id=$1",[report.id])).rows;
  assert.equal(linked.length,1,"two concurrent dispatches must create exactly one business object");
  const tid=linked[0].id;
  const before=await event(user,"详情 #"+tid);assert.ok(before.card?.button_list?.length);
  const threadId=(await pg.query("SELECT id FROM wecom_conversations WHERE bot_id=$1 AND peer_userid=$2 AND bot_chat_type='single'",[botId,user])).rows[0].id;
  const historyPath="wecom/inbox/conversations/"+threadId+"/messages";
  const recorded=(await api(historyPath,{token:admin})).find(m=>m.content==="详情 #"+tid);
  assert.equal(recorded.card.title,before.card.main_title.title);
  assert.equal(recorded.card.description,before.card.main_title.desc);
  assert.deepEqual(recorded.card.rows.map(r=>[r.label,r.value]),before.card.horizontal_content_list.map(r=>[r.keyname,r.value]));
  assert.deepEqual(recorded.card.buttons.map(b=>b.text),before.card.button_list.map(b=>b.text));
  assert.doesNotMatch(JSON.stringify(recorded.card),/st:submit:|card_action|action_key|https?:\/\//);
  const groupView=await bridge("event",{...group,event_id:randomUUID(),text:"详情 #"+tid});
  assert.ok(!JSON.stringify(groupView).includes("确认电源"),"no private ticket disclosure in a group");
  assert.match(JSON.stringify(await event(user,"通过 #"+tid)),/管理员/);
  const posted=await event(user,"提交 #"+tid+" 已换电源并通电检测");assert.ok(posted.card);
  let t=(await pg.query("SELECT status,version FROM tasks WHERE id=$1",[tid])).rows[0];
  assert.equal(t.status,"SUBMITTED");
  const latest=await event(actor,"详情 #"+tid);
  const approve=latest.card.button_list.find(v=>v.key.includes(":approve:"));
  assert.ok(approve);
  const stale=before.card.button_list.find(v=>v.key.includes(":submit:"));
  assert.match(JSON.stringify(await click(user,before.card,stale.key)),/版本已变化/);
  // Isolate the queue from preceding scenarios. Only clean disposable fixture rows.
  await pg.query("UPDATE notifications SET state='WORKBENCH' WHERE state='PENDING' AND (task_id IS DISTINCT FROM $1 OR event_type <> 'BOT_REVIEW_REQUEST')",[tid]);
  const reviewNotice=(await bridge("claim",{})).delivery;
  assert.equal(reviewNotice.chat_id,actor);assert.match(reviewNotice.id,/^n:/);assert.ok(reviewNotice.card);
  await bridge("ack",{...reviewNotice,lease_token:randomUUID(),status:"SENT"},409);
  const ack={id:reviewNotice.id,lease_token:reviewNotice.lease_token,status:"SENT"};
  await bridge("ack",ack);await bridge("ack",ack);
  const cardRows=(await pg.query("SELECT m.card_payload,m.delivery_status,c.peer_userid,c.bot_chat_type FROM wecom_messages m JOIN wecom_conversations c ON c.id=m.conversation_id WHERE m.notification_id=$1",[reviewNotice.id.slice(2)])).rows;
  assert.deepEqual(cardRows,[{card_payload:reviewNotice.card,delivery_status:"SENT",peer_userid:actor,bot_chat_type:"single"}],
    "the proactive review card belongs to the actual reviewer's single chat and matches the payload handed to the worker");
  const results=await Promise.all([click(actor,latest.card,approve.key),click(actor,latest.card,approve.key)]);
  assert.equal(results[0].mode,"update");assert.equal(results[0].card.task_id,latest.card.task_id);
  t=(await pg.query("SELECT status,version FROM tasks WHERE id=$1",[tid])).rows[0];assert.equal(t.status,"COMPLETED");
  const after=(await api(historyPath,{token:admin})).find(m=>m.id===recorded.id);
  assert.deepEqual(after.card,recorded.card,"historical replies must retain the original card after task status changes");
  assert.equal(after.linked_tickets[0].status,"COMPLETED");
  assert.equal((await pg.query("SELECT count(*)::int n FROM audit_logs WHERE entity='task' AND entity_id=$1 AND action='APPROVE'",[String(tid)])).rows[0].n,1);
  assert.equal((await pg.query("SELECT count(*) AS n FROM sessions")).rows[0].n,sessions);
  assert.ok((await pg.query("SELECT resolved_at FROM task_sla WHERE task_id=$1",[tid])).rows[0].resolved_at);
  const completion=(await bridge("claim",{})).delivery;assert.equal(completion.chat_id,user);
  await bridge("ack",{id:completion.id,lease_token:completion.lease_token,status:"UNKNOWN"});
  assert.equal((await bridge("claim",{})).delivery,null);
  await bridge("ack",{id:completion.id,lease_token:completion.lease_token,status:"SENT"},409);
  console.log("PASS bot bridge: authentication, group isolation, event replay, concurrent report dispatch, stale card, reviewer notification, concurrent approval, audit/SLA, ack and unknown delivery");
  // A user ID can be reassigned between enqueue and delivery. A fresh inbound message changes
  // the conversation binding, but must never redirect an already queued private reply/attachment.
  const rebound=await post("people",admin,{personNo:"BOT-REBIND",name:"Replacement Fixture",personType:"support"});
  const direct=(await pg.query("SELECT id FROM wecom_conversations WHERE channel='WECOM_BOT' AND bot_chat_type='single' AND peer_userid=$1 AND bot_id=$2",[user,botId])).rows[0];
  const queued=await post("wecom/inbox/conversations/"+direct.id+"/reply",admin,{requestId:randomUUID(),content:"原接收人私信"});
  await pg.query("UPDATE people SET wecom_userid=NULL WHERE id=$1",[worker.id]);
  await pg.query("UPDATE people SET wecom_userid=$1,wecom_directory_corp=$3 WHERE id=$2",[user,rebound.id,manager.wecom_directory_corp]);
  await event(user,"帮助");
  assert.equal((await bridge("claim",{})).delivery,null);
  assert.equal((await pg.query("SELECT delivery_status FROM wecom_messages WHERE id=$1",[queued.id])).rows[0].delivery_status,"FAILED");
  await pg.query("UPDATE people SET wecom_userid=NULL WHERE id=$1",[rebound.id]);
  await pg.query("UPDATE people SET wecom_userid=$1 WHERE id=$2",[user,worker.id]);
  await event(user,"帮助");
  console.log("PASS queued private reply is not redirected after member rebinding and a new inbound message");
  await pg.query("INSERT INTO notifications(event_key,task_id,person_id,event_type,details) VALUES('qa-deactivated-delivery',$1,$2,'TASK_REMINDER','private')",[tid,worker.id]);
  await pg.query("UPDATE users SET active=false WHERE person_id=$1",[worker.id]);
  assert.equal((await bridge("claim",{})).delivery,null);
  assert.equal((await pg.query("SELECT state FROM notifications WHERE event_key='qa-deactivated-delivery'")).rows[0].state,"NOT_CONFIGURED");
  await pg.query("UPDATE users SET active=true WHERE person_id=$1",[worker.id]);
  // Channel routing with both transports live: an app-servable member without a bot single chat
  // must fall back to the application channel, while a bot-servable member stays on the bot.
  if (mock) {
    const nochat=await post("people",admin,{personNo:"BOT-NOCHAT",name:"No Chat Fixture",personType:"support",wecomUserId:"nobot_chat_qa"});
    await post("people/"+nochat.id+"/credentials",admin,{username:"bot-nochat-fixture",password:"isolated-nochat-pass"});
    // Phase 1: only the fallback row exists — the bot must skip it and leave it PENDING.
    await pg.query("INSERT INTO notifications(event_key,person_id,event_type,details) VALUES('qa-fallback-delivery',$1,'TASK_REMINDER','fallback notice')",[nochat.id]);
    assert.equal((await bridge("claim",{})).delivery,null,"bot must not select an app-servable recipient without a bot chat");
    assert.equal((await pg.query("SELECT state FROM notifications WHERE event_key='qa-fallback-delivery'")).rows[0].state,"PENDING","routing gap must stay PENDING for the app channel, not become NOT_CONFIGURED");
    // Keep unrelated earlier-scenario rows out of this tick; assert per recipient, not by totals.
    await pg.query("UPDATE notifications SET state='WORKBENCH' WHERE state='PENDING' AND event_key<>'qa-fallback-delivery'");
    await post("ops/tick",admin,{});
    assert.equal((await pg.query("SELECT state FROM notifications WHERE event_key='qa-fallback-delivery'")).rows[0].state,"SENT","app channel must deliver the no-bot-chat recipient");
    assert.equal(mock.messages.filter(m=>m.touser==="nobot_chat_qa").length,1,"exactly one application send for the fallback recipient");
    // Phase 2: a bot-servable row (no task: assignee re-check must not interfere) stays off the app path.
    await pg.query("INSERT INTO notifications(event_key,person_id,event_type,details) VALUES('qa-bot-routed',$1,'TASK_REMINDER','bot notice')",[manager.id]);
    await post("ops/tick",admin,{});
    assert.equal((await pg.query("SELECT state FROM notifications WHERE event_key='qa-bot-routed'")).rows[0].state,"PENDING","app channel must not steal a bot-servable row");
    assert.ok(!mock.messages.some(m=>m.touser===actor),"app channel must never message the bot-servable recipient");
    const botServed=(await bridge("claim",{})).delivery;
    assert.ok(botServed,"bot must claim the bot-servable row");
    assert.equal(botServed.chat_id,actor,"bot-servable row is claimed for the bot-chat member, not stolen by the app channel");
    await bridge("ack",{id:botServed.id,lease_token:botServed.lease_token,status:"SENT"});
    console.log("PASS bot routing: no-chat member falls back to the application channel, bot-servable member stays on the bot, deactivated member stays NOT_CONFIGURED");
  }
  const {verifyBotWorkbench}=await import("./qa-wecom-bot-workbench.mjs");
  await verifyBotWorkbench({pg,api,post,admin,workerToken,botId,bridge});
}
