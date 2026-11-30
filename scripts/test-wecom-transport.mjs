import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import {fileURLToPath} from "node:url";

const SECRET="fixture-transport-not-a-real-secret";
const TOKEN="wecom-fixture-token";
const AGENT=1000042;
const FRONTEND="https://workbench.fixture.invalid";
export async function startWecomTransport({corp}) {
  const messages=[], errors=[], modes=new Map();
  let tokenRequests=0;
  const server=createServer(async(req,res)=>{
    const respond=(code,body)=>{
      res.writeHead(code,{"Content-Type":"application/json"});
      res.end(JSON.stringify(body));
    };
    try {
      const url=new URL(req.url,"http://127.0.0.1");
      if(req.method==="GET" && url.pathname==="/cgi-bin/gettoken") {
        assert.equal(url.searchParams.get("corpid"),corp);
        assert.equal(url.searchParams.get("corpsecret"),SECRET);
        tokenRequests++;
        return respond(200,{errcode:0,access_token:TOKEN,expires_in:7200});
      }
      assert.equal(req.method,"POST");
      assert.equal(url.pathname,"/cgi-bin/message/send");
      assert.equal(url.searchParams.get("access_token"),TOKEN);
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      const payload=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(payload.agentid,AGENT);
      messages.push(payload);
      const mode=modes.get(payload.touser);
      if(mode==="reject") return respond(200,{errcode:0,invaliduser:payload.touser});
      if(mode==="unknown") return respond(502,{errcode:-1});
      return respond(200,{errcode:0,msgid:"wecom-fixture-"+messages.length});
    } catch(e) {
      errors.push(e.message);
      return respond(500,{errcode:-1});
    }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const origin="http://127.0.0.1:"+server.address().port;
  return {
    env:{WECOM_ENABLED:"true",WECOM_SLA_REMINDERS_ENABLED:"true",WECOM_AGENT_ID:String(AGENT),WECOM_AGENT_SECRET:SECRET,APP_PUBLIC_URL:FRONTEND,
      QA_WECOM_ORIGIN:origin,NODE_OPTIONS:"--require "+JSON.stringify(fileURLToPath(new URL("./wecom-transport-preload.cjs",import.meta.url)))},
    messages,errors, setMode:(userid,mode)=>modes.set(userid,mode), get tokenRequests(){return tokenRequests;},
    async close(){server.closeAllConnections();await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));},
  };
}

export async function verifyWecomTransport({pg,api,post,admin,material,mock}) {
  // Earlier scenarios deliberately force deadlines; keep their rows, but move their clocks
  // beyond both warning windows before enabling this fixture's synthetic provider.
  await pg.exec(`
    UPDATE notifications SET state='NOT_CONFIGURED' WHERE state='PENDING';
    UPDATE tasks SET due_at=NOW()+INTERVAL '30 days',next_remind_at=NULL WHERE status IN ('PENDING','REWORK','SUBMITTED');
    UPDATE task_sla SET response_due_at=NOW()+INTERVAL '30 days',resolution_due_at=NOW()+INTERVAL '31 days',
      next_response_escalation_at=NULL,next_resolution_escalation_at=NULL;
  `);
  await post("people/groups",admin,{name:"企微验收分组"});
  const person=async(index,userid)=>post("people",admin,{personNo:"WECOM-TRANSPORT-"+index,name:"企微合成员工 "+index,
    personType:"author",groupName:"企微验收分组",...(userid?{wecomUserId:userid}:{})});
  const [a,b,c,d]=await Promise.all([person(1,"fixture_transport_a"),person(2,"fixture_transport_b"),
    person(3,"fixture_transport_c"),person(4)]);
  mock.setMode("fixture_transport_b","reject");
  mock.setMode("fixture_transport_c","unknown");
  const title="企微验收 <批次> & 卡片";
  const batch=await post("publish-batches",admin,{title,contentId:material.id,assigneeIds:[a.id,b.id,c.id,d.id],
    deadline:new Date(Date.now()+86400000).toISOString()});
  assert.equal(batch.task_count,4);
  const tick=()=>post("ops/tick",admin,{});
  const list=async()=>(await pg.query(`SELECT t.id,t.assignee_id,n.id AS notice_id,n.event_type,n.state,n.send_attempts,n.provider_msgid
    FROM tasks t JOIN notifications n ON n.task_id=t.id WHERE t.batch_id=$1 ORDER BY n.id`,[batch.id])).rows;
  const forPerson=(rows,id)=>rows.find(row=>Number(row.assignee_id)===Number(id)&&row.event_type==="TASK_CREATED");
  const prior=mock.messages.length;
  assert.deepEqual((await tick()).failed,[]);
  let rows=await list();
  assert.equal(rows.length,4);
  const exposed=await api("notifications",{token:admin});
  assert.ok(exposed.length>0&&!exposed.some(row=>Object.hasOwn(row,"wecom_target_userid")),"outbox API hides provider binding snapshots");
  for(const [id,state] of [[a.id,"SENT"],[b.id,"FAILED"],[c.id,"UNKNOWN"],[d.id,"NOT_CONFIGURED"]]) {
    const row=forPerson(rows,id);
    assert.equal(row?.state,state);
    assert.equal(row.send_attempts,1);
    assert.equal(Boolean(row.provider_msgid),state==="SENT");
  }
  const outbound=mock.messages.slice(prior);
  assert.deepEqual(outbound.map(item=>item.touser).sort(),["fixture_transport_a","fixture_transport_b","fixture_transport_c"]);
  for(const item of outbound) {
    const recipient={"fixture_transport_a":a,"fixture_transport_b":b,"fixture_transport_c":c}[item.touser];
    assert.equal(item.msgtype,"textcard");
    assert.equal(item.textcard.url,FRONTEND+"/m/tasks/"+forPerson(rows,recipient.id).id);
    assert.match(item.textcard.description,/&lt;批次&gt; &amp;/);
    assert.equal(item.enable_duplicate_check,1);
    assert.ok(!item.toparty&&!item.totag);
  }
  assert.equal(mock.tokenRequests,1,"reuse fixture provider access token");
  await post(`notifications/${forPerson(rows,c.id).notice_id}/retry`,admin,{},409);
  await tick();
  assert.equal(mock.messages.length,prior+3,"no automatic replay of accepted/rejected/unknown sends");
  mock.setMode("fixture_transport_b","ok");
  const rejectedId=forPerson(rows,b.id).notice_id;
  const retries=await Promise.allSettled([post(`notifications/${rejectedId}/retry`,admin,{}),post(`notifications/${rejectedId}/retry`,admin,{})]);
  assert.equal(retries.filter(item=>item.status==="fulfilled"&&item.value.state==="PENDING").length,1);
  assert.equal(retries.filter(item=>item.status==="rejected"&&item.reason.actual===409).length,1);
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM audit_logs WHERE entity='notification' AND entity_id=$1 AND action='RETRY'",[String(rejectedId)])).rows[0].n,1);
  assert.deepEqual((await tick()).failed,[]);
  rows=await list();
  assert.equal(forPerson(rows,b.id).state,"SENT");
  assert.equal(mock.messages.length,prior+4,"explicit retry only targets rejected recipient");
  console.log("PASS WeCom outbound: batch→individual internal cards, provider acceptance/rejection/unknown states, unbound skip, safe explicit retry");
  const assigned=forPerson(rows,a.id);
  await pg.query("UPDATE tasks SET next_remind_at=NOW()-INTERVAL '1 minute',due_at=NOW()-INTERVAL '1 minute' WHERE id=$1",[assigned.id]);
  await pg.query("UPDATE task_sla SET response_due_at=NOW()+INTERVAL '2 minutes',response_warning_minutes=10 WHERE task_id=$1",[assigned.id]);
  assert.deepEqual((await tick()).failed,[]);
  assert.deepEqual((await tick()).failed,[]);
  rows=await list();
  const reminders=rows.filter(r=>r.id===assigned.id && r.event_type!=="TASK_CREATED");
  for(const event of ["TASK_OVERDUE","TASK_REMINDER"]) {
    const events=reminders.filter(row=>row.event_type===event);
    assert.equal(events.length,1);
    assert.equal(events[0].state,"SENT");
  }
  const sla=reminders.filter(row=>row.event_type==="SLA_RESPONSE_WARNING");
  assert.equal(sla.length,1);
  assert.equal(sla[0].state,"SENT");
  assert.equal(sla[0].send_attempts,1);
  const newCards=mock.messages.slice(prior+4);
  assert.equal(newCards.length,3,"business overdue, business reminder and opt-in SLA warning");
  for(const card of newCards) {
    assert.equal(card.touser,"fixture_transport_a");
    assert.equal(card.msgtype,"textcard");
    assert.equal(card.textcard.url,FRONTEND+"/m/tasks/"+assigned.id);
  }
  assert.ok(newCards.some(item=>item.textcard.description.includes("首次响应 SLA 即将到期")));
  assert.equal(mock.tokenRequests,1);
  assert.deepEqual(mock.errors,[]);
  console.log("PASS WeCom outbound: business deadline cards and opt-in SLA warning card, delivered once across two ticks");
}
