import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

export async function verifyInternalBroadcast({pg,api,post,admin,workerToken,mock}) {
  const previews="notifications/internal-broadcast/preview", queue="notifications/internal-broadcast";
  const group=await post("people/groups",admin,{name:"内部群发合成分组"});
  const tag=await post("people/tags",admin,{name:"内部群发合成标签"});
  const person=(n,userid,groupName)=>post("people",admin,{personNo:"BR-"+n,name:"群发合成成员 "+n,personType:"support",groupName,
    ...(userid?{wecomUserId:userid}:{})});
  const a=await person(1,"fixture_broadcast_a",group.name);
  const b=await person(2,"fixture_broadcast_b",group.name);
  const c=await person(3,undefined,group.name);
  const d=await person(4,"@all",group.name);
  const e=await person(5,"fixture_broadcast_other","第一组");
  const excluded=await person(6,"fixture_broadcast_no_tag",group.name);
  for(const p of [a,b,c,d,e]) await api(`people/${p.id}/tags`,{method:"PUT",token:admin,body:{tagIds:[tag.id]}});
  const selection={groupId:group.id,tagId:tag.id};
  await post(previews,workerToken,selection,403);
  await post(previews,admin,{},400);
  const preview=await post(previews,admin,selection);
  assert.deepEqual(preview.recipients.map(r=>r.id),[a.id,b.id]);
  const start=mock.messages.length;
  const command={...selection,selection:preview.selection,content:"内部群发隔离验收",confirmed:true,requestId:randomUUID()};
  await post(queue,admin,{...command,confirmed:false},400);
  await post(queue,admin,{...command,selection:"stale"},409);
  await post(queue,admin,{...command,content:"汉".repeat(700)},400);
  const once=await post(queue,admin,command);
  assert.deepEqual(once,{queued:2,replayed:false,requestId:command.requestId});
  assert.deepEqual(await post(queue,admin,command),{...once,replayed:true});
  await post(queue,admin,{...command,content:"不同正文"},409);
  assert.equal(mock.messages.length,start,"queue is not a direct send");
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM audit_logs WHERE entity='wecom_broadcast' AND entity_id LIKE $1",["%:"+command.requestId])).rows[0].n,1);

  // A binding changed after confirmation; the old queued message must not target the new identity.
  await pg.query("UPDATE people SET wecom_userid='fixture_rebound_b' WHERE id=$1",[b.id]);
  assert.deepEqual((await post("ops/tick",admin,{})).failed,[]);
  assert.deepEqual(mock.messages.slice(start).map(m=>[m.touser,m.msgtype,m.text?.content]),[["fixture_broadcast_a","text",command.content]]);
  const outbox=(await api("notifications",{token:admin})).filter(n=>n.event_key?.includes(command.requestId));
  assert.equal(outbox.length,2);
  assert.ok(outbox.every(n=>!("wecom_target_userid" in n)));
  assert.deepEqual(outbox.map(n=>n.state).sort(),["NOT_CONFIGURED","SENT"]);
  await post("ops/tick",admin,{});
  assert.equal(mock.messages.length,start+1);
  assert.ok(!mock.messages.some(m=>["@all","fixture_rebound_b",excluded.wecom_userid,"fixture_broadcast_other"].includes(m.touser)));
  assert.deepEqual(mock.errors,[]);
  console.log("PASS WeCom broadcast: scoped preview, confirm, idempotency, stale/role/byte limits, excludes @all/unbound/out-of-scope, validates binding at send");
  return group;
}
