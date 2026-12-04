import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

async function provider() {
  const submissions=[];
  const pages=[];
  const cancellations=[];
  const finalStatus=new Map();
  let rejectStop=false;
  let creationGate=null;
  let tokenOffline=false, tokenCalls=0;
  const server=createServer(async (req,res)=>{
    const path=new URL(req.url,"http://127.0.0.1").pathname;
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=chunks.length?JSON.parse(Buffer.concat(chunks)):{};
    const ok=data=>{res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({errcode:0,...data}));};
    if(path.endsWith("/gettoken")) {
      tokenCalls++;
      if(tokenOffline) {res.destroy();return;}
      return ok({access_token:"fixture-customer-token",expires_in:7200});
    }
    if(path.endsWith("/message/send")) return ok({msgid:"internal-fixture"});
    if(path.endsWith("/add_msg_template")) {
      submissions.push(body);
      if(creationGate) {
        const gate=creationGate;creationGate=null;
        gate.arrived.resolve();await gate.resume.promise;
      }
      if(body.external_userid.includes("fixture-uncertain")) {res.destroy();return;}
      return ok({msgid:"fixture-"+submissions.length,fail_list:body.external_userid.filter(x=>x==="fixture-rejected")});
    }
    if(path.endsWith("/cancel_groupmsg_send")) {
      assert.deepEqual(Object.keys(body),["msgid"]);
      cancellations.push(body.msgid);
      if(rejectStop === "lost") {res.destroy();return;}
      if(rejectStop) return ok({errcode:48002});
      return ok({});
    }
    if(path.endsWith("/get_groupmsg_send_result")) {
      pages.push(body);
      const ids=submissions[Number(body.msgid.split("-")[1])-1].external_userid.filter(x=>x!=="fixture-rejected");
      if(ids.some(id=>id.startsWith("fixture-stop-"))) {
        return ok({next_cursor:"",send_list:ids.filter(id=>id!=="fixture-stop-omitted").map(external_userid=>({external_userid,userid:body.userid,
          status:finalStatus.get(external_userid)??(["fixture-stop-sent","fixture-stop-inflight"].includes(external_userid)?1:0),send_time:Math.floor(Date.now()/1000)}))});
      }
      if(!body.cursor) return ok({next_cursor:"fixture-next",send_list:[{external_userid:ids[0],userid:body.userid,status:0}]});
      return ok({next_cursor:"",send_list:ids.map(external_userid=>({external_userid,userid:body.userid,
        status:external_userid==="fixture-frequency"?3:1,send_time:Math.floor(Date.now()/1000)}))});
    }
    res.writeHead(404);res.end();
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  return {submissions,pages,cancellations,setStopRejected:value=>{rejectStop=value;},setFinalStatus:(id,status)=>finalStatus.set(id,status),
    holdCreation:()=>{const arrived=Promise.withResolvers(),resume=Promise.withResolvers();creationGate={arrived,resume};return {seen:arrived.promise,release:resume.resolve};},
    setTokenOffline:value=>{tokenOffline=value;},tokenCalls:()=>tokenCalls,origin:"http://127.0.0.1:"+server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
}

export async function verifyCustomerDispatch({pg,api,post,admin,workerToken,corp,startApp,browserArchive}) {
  const mock=await provider();
  try {
    await startApp("false",{WECOM_ENABLED:"true",WECOM_CORP_ID:corp,WECOM_CONTACT_SECRET:"fixture-customer-contact",
      QA_WECOM_ORIGIN:mock.origin,NODE_OPTIONS:"--require="+fileURLToPath(new URL("./wecom-transport-preload.cjs",import.meta.url))});
    const group=await post("people/groups",admin,{name:"企业客户工单验收"});
    const sender="fixture-ticket-owner";
    const person=await post("people",admin,{personNo:"EXT-CASE",name:"工单跟进人",personType:"author",groupName:group.name,wecomUserId:sender});
    const login={username:"fixture-external-case-owner",password:"disposable-case-owner-password"};
    await post("people/"+person.id+"/credentials",admin,login);
    const member=(await post("auth/login",null,login)).access_token;
    const policy={taskType:"SERVICE_TICKET",priority:"URGENT",name:"客户回复验收 SLA",responseMinutes:17,resolutionMinutes:59,responseWarningMinutes:4,resolutionWarningMinutes:9};
    const policies=await api("sla/policies",{token:admin});
    const old=policies.find(p=>p.task_type===policy.taskType&&p.priority===policy.priority);
    if(old) await api("sla/policies/"+old.id,{method:"PUT",token:admin,body:policy});
    else await post("sla/policies",admin,policy);

    async function customer(key,name="同名客户") {
      const c=await post("customers",admin,{nickname:name,contactAllowed:true,consentBasis:"合成客户业务请求"});
      await pg.query("INSERT INTO wecom_external_contacts(corp_id,external_userid,customer_id) VALUES($1,$2,$3)",[corp,key,c.id]);
      await pg.query("INSERT INTO wecom_customer_followers(customer_id,userid) VALUES($1,$2)",[c.id,sender]);
      return c.id;
    }
    const a=await customer("fixture-good"), b=await customer("fixture-rejected"), c=await customer("fixture-frequency");
    const d=await customer("fixture-optout"), u=await customer("fixture-uncertain");
    const base="tickets/customer-dispatch";
    const template={title:"客户跟进工单",description:"内部备注，不对外公开",customerMessage:"请回复已收到的服务事项。",priority:"URGENT",deadline:new Date(Date.now()+86400000).toISOString()};
    const prepare=async (customerIds,sourceCommentId=null)=>{
      const p=await post(base+"/preview",admin,{customerIds,sourceCommentId});
      return {...template,customerIds,sourceCommentId,selection:p.selection,requestId:randomUUID()};
    };
    await post(base+"/preview",workerToken,{customerIds:[a]},403);
    const command=await prepare([c,a,b,d]);
    await pg.query("UPDATE people SET wecom_directory_corp='ww-another-tenant' WHERE id=$1",[person.id]);
    const wrongCorp=await post(base+"/preview",admin,{customerIds:[a]});
    assert.ok(wrongCorp.members[0].issue); await post(base,admin,command,409);
    await pg.query("UPDATE people SET wecom_directory_corp=$1 WHERE id=$2",[corp,person.id]);
    await post("tickets",admin,{...template,assigneeId:person.id},409);
    const first=await post(base,admin,command);
    const replay=await post(base,admin,command);
    assert.ok(replay.replayed);assert.deepEqual(first.task_ids,replay.task_ids);assert.equal(first.created_count,4);
    await post(base,admin,{...command,customerMessage:"不同内容"},409);
    assert.equal(mock.submissions.length,0);
    await post("customers/"+d+"/do-not-contact",admin,{reason:"验收测试停止联系"});
    const rows=await api("tasks?dispatchBatch="+first.batch_id,{token:admin});
    assert.equal(rows.length,4);
    const task=id=>rows.find(t=>t.customer_id===id).id;
    await pg.query(`INSERT INTO tasks(task_no,title,type,status,assignee_id,customer_id,due_at,payload_json)
      SELECT 'CASE-PAGE-'||n,'批次翻页验收','SERVICE_TICKET','PENDING',$1,$2,now()+interval '1 day','{}'::jsonb
      FROM generate_series(1,502) n`,[person.id,a]);
    const filter="tasks?scope=customers&status=PENDING&q="+encodeURIComponent("批次翻页验收");
    const legacy=await api(filter,{token:admin});
    const p1=await api(filter+"&page=1&pageSize=500",{token:admin});
    const p2=await api(filter+"&page=2&pageSize=500",{token:admin});
    assert.equal(legacy.length,500);assert.equal(p1.length,500);assert.equal(Number(p1[0].total_count),502);
    assert.equal(p2.length,2);assert.equal(Number(p2[0].total_count),502);
    assert.equal(new Set([...p1,...p2].map(t=>t.id)).size,502);assert.ok(p2[0].id<p1.at(-1).id);
    await pg.query("DELETE FROM tasks WHERE task_no LIKE 'CASE-PAGE-%' AND assignee_id=$1 AND customer_id=$2",[person.id,a]);
    const scopedTasks=await api("tasks?scope=customers&status=PENDING",{token:admin});
    assert.ok(scopedTasks.some(t=>t.id===task(a))&&scopedTasks.every(t=>t.customer_id!==null&&t.status==="PENDING"));
    const scopedReport=await api("reports/tickets?scope=customers&status=PENDING",{token:admin});
    const count=(await pg.query("SELECT count(*)::int AS n FROM tasks WHERE customer_id IS NOT NULL AND status='PENDING'")).rows[0].n;
    assert.equal(Number(scopedReport.summary.total),count);
    const detail=()=>api("tasks/"+task(a),{token:admin});
    assert.equal((await detail()).sla.response_warning_minutes,4);
    assert.equal((await detail()).sla.resolution_warning_minutes,9);
    const sync=id=>post("tasks/"+id+"/customer-delivery/sync",admin,{});
    mock.setTokenOffline(true);
    await sync(task(a));
    assert.equal(mock.submissions.length,0,"gettoken failed before any add_msg_template request");
    const blockedCredential=(await detail()).customer_delivery;
    assert.equal(blockedCredential.group_state,"QUEUED");
    assert.equal(blockedCredential.delivery_state,"QUEUED");
    assert.match(blockedCredential.poll_error,/尚未提交企微/);
    const tokenAttempts=mock.tokenCalls();
    await Promise.all([sync(task(a)),post("ops/tick",admin,{})]);
    assert.equal(mock.tokenCalls(),tokenAttempts,"both scheduler and manual submit respect credential backoff");
    mock.setTokenOffline(false);
    await pg.query("UPDATE customer_ticket_sends SET poll_after=now()-interval '1 second' WHERE batch_id=$1",[first.batch_id]);
    await Promise.all([post("ops/tick",admin,{}),sync(task(a))]);
    assert.equal(mock.submissions.length,1);
    assert.deepEqual(mock.submissions[0],{chat_type:"single",sender,external_userid:["fixture-good","fixture-rejected","fixture-frequency"],allow_select:false,text:{content:template.customerMessage}});
    assert.equal((await detail()).customer_delivery.delivery_state,"WAITING_MEMBER");
    assert.equal((await detail()).customer_delivery.poll_error,null);
    assert.equal((await api("tasks/"+task(b),{token:admin})).customer_delivery.delivery_state,"FAILED");
    assert.equal((await api("tasks/"+task(d),{token:admin})).customer_delivery.delivery_state,"BLOCKED");
    assert.equal((await api("tasks/"+task(d),{token:admin})).status,"STOPPED");
    // The first read can already have run concurrently with the submit above. Finish both cursor pages.
    await sync(task(a));await sync(task(a));
    assert.ok(mock.pages.some(p=>p.cursor==="fixture-next"));
    assert.equal((await detail()).customer_delivery.delivery_state,"SENT");
    assert.equal((await detail()).status,"PENDING");
    assert.equal((await api("tasks/"+task(c),{token:admin})).customer_delivery.delivery_state,"FAILED");
    await pg.query("UPDATE task_sla SET response_due_at=now()-interval '1 minute' WHERE task_id=$1",[task(a)]);
    const overdue=await api("tasks?scope=customers&sla=OPEN_BREACHED&page=1&pageSize=500",{token:admin});
    const board=await api("dashboard?scope=customers",{token:admin});
    assert.ok(overdue.some(t=>t.id===task(a)));assert.equal(Number(overdue[0].total_count),Number(board.open_sla_overdue));
    await pg.query("UPDATE task_sla SET response_due_at=now()+interval '2 minutes',resolution_due_at=now()+interval '6 minutes' WHERE task_id=$1",[task(a)]);
    await post("ops/tick",admin,{});
    const warnings=async ()=>(await pg.query("SELECT event_type FROM notifications WHERE task_id=$1 AND event_type LIKE 'SLA%WARNING' ORDER BY event_type",[task(a)])).rows.map(row=>row.event_type);
    assert.deepEqual(await warnings(),["SLA_RESOLUTION_WARNING","SLA_RESPONSE_WARNING"]);
    await post("tasks/"+task(a)+"/submissions",member,{payload:{notes:"已记录客户反馈"}});
    await post("tasks/"+task(a)+"/review",admin,{decision:"APPROVE"});
    await post("ops/tick",admin,{});assert.equal((await warnings()).length,2);
    const report=await api("reports/tickets?priority=URGENT",{token:admin});
    assert.ok(report.by_customer_delivery.some(r=>r.dimension==="SENT"&&Number(r.completed)>=1));
    const undecided=await post(base,admin,await prepare([u]));
    await sync(undecided.task_ids[0]);await sync(undecided.task_ids[0]);await post("ops/tick",admin,{});
    assert.equal(mock.submissions.filter(m=>m.external_userid.includes("fixture-uncertain")).length,1);
    assert.equal((await api("tasks/"+undecided.task_ids[0],{token:admin})).customer_delivery.delivery_state,"UNKNOWN");
    await post("customers/"+u+"/contact-permission",admin,{contactAllowed:false});
    const unknownStop=await api("tasks/"+undecided.task_ids[0],{token:admin});
    assert.equal(unknownStop.status,"STOPPED");assert.equal(unknownStop.customer_delivery.stop_state,"UNKNOWN");
    assert.equal(mock.cancellations.length,0);

    const opt=await customer("fixture-stop-request"),peer=await customer("fixture-stop-peer"),sent=await customer("fixture-stop-sent");
    const omitted=await customer("fixture-stop-omitted");
    const stopBatch=await post(base,admin,await prepare([opt,peer,sent,omitted]));
    const stopRows=await api("tasks?dispatchBatch="+stopBatch.batch_id,{token:admin});
    const stopTask=id=>stopRows.find(t=>t.customer_id===id).id;
    const stopDetail=id=>api("tasks/"+stopTask(id),{token:admin});
    const redispatch=(id,code)=>post("tasks/"+stopTask(id)+"/customer-delivery/redispatch",admin,{},code);
    await sync(stopTask(opt));await sync(stopTask(opt));
    assert.equal((await stopDetail(sent)).customer_delivery.delivery_state,"SENT");
    await pg.query("UPDATE task_sla SET next_resolution_escalation_at=now() WHERE task_id=$1",[stopTask(opt)]);
    mock.setStopRejected(true);
    await post("customers/"+opt+"/do-not-contact",admin,{reason:"客户要求停止已等待确认的群发"});
    const declined=await stopDetail(opt);
    assert.equal(declined.status,"STOPPED");assert.equal(declined.sla.next_resolution_escalation_at,null);
    assert.equal(declined.customer_delivery.stop_state,"REJECTED");assert.match(declined.customer_delivery.stop_error,/48002/);
    assert.equal(declined.customer_delivery.delivery_state,"WAITING_MEMBER");assert.equal((await stopDetail(peer)).customer_delivery.can_redispatch,false);
    assert.equal((await stopDetail(sent)).customer_delivery.delivery_state,"SENT");
    const stoppedId=mock.cancellations.at(-1);
    assert.match(stoppedId,/fixture-\d+/);await sync(stopTask(peer));assert.equal(mock.cancellations.length,1);
    await redispatch(peer,409);mock.setStopRejected(false);
    await post("tasks/"+stopTask(opt)+"/customer-delivery/sync",admin,{retryStop:true});
    assert.deepEqual(mock.cancellations,[stoppedId,stoppedId]);
    const withdrawn=await stopDetail(opt),unsent=await stopDetail(peer),delivered=await stopDetail(sent);
    assert.equal(withdrawn.customer_delivery.stop_state,"ACCEPTED");assert.equal(withdrawn.customer_delivery.delivery_state,"BLOCKED");
    assert.equal(withdrawn.customer_delivery.can_redispatch,false);
    assert.equal(unsent.status,"PENDING");assert.equal(unsent.customer_delivery.delivery_state,"BLOCKED");assert.equal(unsent.customer_delivery.can_redispatch,true);
    assert.equal(delivered.customer_delivery.delivery_state,"SENT");assert.equal(delivered.status,"PENDING");assert.equal(delivered.customer_delivery.can_redispatch,false);
    assert.equal((await stopDetail(omitted)).customer_delivery.delivery_state,"WAITING_MEMBER");await redispatch(omitted,409);
    await redispatch(opt,409);await redispatch(sent,409);await post("ops/tick",admin,{});
    assert.equal(mock.submissions.filter(m=>m.external_userid.includes("fixture-stop-peer")).length,1);
    await redispatch(peer);await redispatch(peer,409);await sync(stopTask(peer));
    const again=await stopDetail(peer);assert.equal(again.id,unsent.id);assert.equal(again.customer_delivery.batch_id,stopBatch.batch_id);
    assert.deepEqual(mock.submissions.at(-1).external_userid,["fixture-stop-peer"]);
    assert.equal((await stopDetail(opt)).customer_delivery.delivery_state,"BLOCKED");assert.equal((await stopDetail(sent)).customer_delivery.delivery_state,"SENT");

    const inflight=await customer("fixture-stop-inflight"),race=await post(base,admin,await prepare([inflight]));
    const gate=mock.holdCreation(), submitting=sync(race.task_ids[0]);
    try {
      await Promise.race([gate.seen,submitting.then(()=>{throw Error("Fixture did not receive group creation");})]);
      await post("customers/"+inflight+"/contact-permission",admin,{contactAllowed:false});
      const pending=await api("tasks/"+race.task_ids[0],{token:admin});
      assert.equal(pending.status,"STOPPED");assert.equal(pending.customer_delivery.stop_state,"REQUESTED");
      assert.equal(mock.cancellations.length,2);
    } finally { gate.release(); }
    await submitting;
    const afterCreate=await api("tasks/"+race.task_ids[0],{token:admin});
    assert.equal(afterCreate.customer_delivery.stop_state,"ACCEPTED");assert.equal(afterCreate.customer_delivery.delivery_state,"WAITING_MEMBER");
    assert.equal(mock.cancellations.length,3);await sync(race.task_ids[0]);
    const confirmed=await api("tasks/"+race.task_ids[0],{token:admin});
    assert.equal(confirmed.status,"STOPPED");assert.equal(confirmed.customer_delivery.delivery_state,"SENT");
    assert.equal(confirmed.customer_delivery.can_redispatch,false);

    // A stale retry must leave the other eligible recipient's pending send intact.
    for (const [label, providerFailure, receipt] of [["sent",true,1],["failed",true,2],["unknown-stop","lost",1]]) {
      const key="fixture-stop-late-"+label;
      const optingOut=await customer(key),remaining=await customer(key+"-peer");
      const pair=await post(base,admin,await prepare([optingOut,remaining]));
      const tickets=await api("tasks?dispatchBatch="+pair.batch_id,{token:admin});
      const stopped=tickets.find(t=>t.customer_id===optingOut).id;
      const other=tickets.find(t=>t.customer_id===remaining).id;
      await sync(stopped);mock.setStopRejected(providerFailure);
      await post("customers/"+optingOut+"/do-not-contact",admin,{reason:"拒联后等待逐客回执"});
      const attempts=mock.cancellations.length;
      assert.equal((await api("tasks/"+stopped,{token:admin})).customer_delivery.stop_needed,true);
      mock.setStopRejected(false);mock.setFinalStatus(key,receipt);
      await sync(stopped);
      const result=(await api("tasks/"+stopped,{token:admin})).customer_delivery;
      assert.equal(result.delivery_state,receipt===1?"SENT":"FAILED");
      assert.equal(result.stop_state,providerFailure===true?null:"UNKNOWN");
      assert.equal(result.stop_needed,false);
      await post("tasks/"+other+"/customer-delivery/sync",admin,{retryStop:true});
      assert.equal(mock.cancellations.length,attempts);
      assert.equal((await api("tasks/"+other,{token:admin})).customer_delivery.delivery_state,"WAITING_MEMBER");
    }

    const rebound=await post(base,admin,await prepare([c]));
    await pg.query("UPDATE people SET wecom_directory_corp='ww-another-tenant' WHERE id=$1",[person.id]);
    const before=mock.submissions.length;await sync(rebound.task_ids[0]);
    assert.equal(mock.submissions.length,before);
    assert.equal((await api("tasks/"+rebound.task_ids[0],{token:admin})).customer_delivery.delivery_state,"BLOCKED");
    await pg.query("UPDATE people SET wecom_directory_corp=$1 WHERE id=$2",[corp,person.id]);

    const link="https://www.example.org/customer-ticket-fixture";
    const work=(await pg.query("INSERT INTO works(author_person_id,work_url,url_hash,verify_status) VALUES($1,$2,$3,'VERIFIED') RETURNING id",[person.id,link,createHash("sha256").update(link).digest("hex")])).rows[0];
    const comment=(await pg.query("INSERT INTO comments(work_id,nickname,content,comment_url,platform_comment_id) VALUES($1,'同名客户','原评论内容仅供内部上下文',$2,'source-comment') RETURNING id",[work.id,link+'?comment=source'])).rows[0];
    await pg.query("INSERT INTO customer_sources(customer_id,work_id,comment_id,source_key) VALUES($1,$2,$3,$4)",[a,work.id,comment.id,"C:"+comment.id]);
    await post(base+"/preview",admin,{customerIds:[b],sourceCommentId:comment.id},409);
    const sourceCmd=await prepare([a],comment.id);
    const sourceTicket=await post(base,admin,sourceCmd);
    const duplicate=await post(base,admin,{...sourceCmd,requestId:randomUUID()});
    assert.deepEqual(duplicate.task_ids,sourceTicket.task_ids);
    await post(base,admin,{...sourceCmd,requestId:randomUUID(),customerMessage:"另一位成员准备的正文"},409);
    const got=await api("tasks/"+sourceTicket.task_ids[0],{token:admin});
    assert.equal(JSON.parse(got.payload_json).comment_source.comment_url,link+"?comment=source");
    assert.equal(got.source_comment_id,comment.id);assert.equal(got.work.id,work.id);
    assert.equal(JSON.parse(got.payload_json).comment_source.content,"原评论内容仅供内部上下文");
    if (process.env.SOCIALTASK_CUSTOMER_UI_QA==="1" || process.env.SOCIALTASK_FULL_UI_QA==="1") {
      await customer("fixture-ui-first","浏览器派单客户甲"); await customer("fixture-ui-second","浏览器派单客户乙");
      const uiOpt=await customer("fixture-stop-ui-target","浏览器撤回许可"),uiPeer=await customer("fixture-stop-ui-peer","浏览器同组客户");
      const uiStop=await post(base,admin,await prepare([uiOpt,uiPeer]));
      const uiStops=await api("tasks?dispatchBatch="+uiStop.batch_id,{token:admin});
      const stoppedTask=uiStops.find(t=>t.customer_id===uiOpt).id,unsentTask=uiStops.find(t=>t.customer_id===uiPeer).id;
      await sync(stoppedTask);await post("customers/"+uiOpt+"/do-not-contact",admin,{reason:"浏览器停止群发验收"});
      await pg.query(`INSERT INTO tasks(task_no,title,type,status,assignee_id,customer_id,due_at,payload_json)
        SELECT 'UI-PAGE-'||n,'浏览器工单翻页验收','SERVICE_TICKET','PENDING',$1,$2,now()+interval '1 day','{}'::jsonb
        FROM generate_series(1,51) n`,[person.id,a]);
      const baseUrl=new URL((await api("health",{output:"response"})).url).origin;
      const browser=spawn("python3",[fileURLToPath(new URL("./qa-customer-dispatch-ui.py",import.meta.url))],{stdio:["pipe","inherit","inherit"]});
      browser.stdin.end(JSON.stringify({baseUrl,admin,member,stoppedTask,unsentTask}));
      assert.equal((await once(browser,"exit"))[0],0,"Browser customer dispatch journey");
      assert.equal(mock.submissions.filter(m=>m.external_userid.includes("fixture-ui-first")).length,1);
      await pg.query("DELETE FROM tasks WHERE task_no LIKE 'UI-PAGE-%' AND assignee_id=$1 AND customer_id=$2",[person.id,a]);
    }
    if (browserArchive) await browserArchive({customerId:a,memberToken:member});
    console.log("PASS customer ticket dispatch: atomic replay, scoped audience, per-customer receipts, credential recovery, ambiguous send, consent withdrawal during group creation and member confirmation, guarded redispatch, SLA, source and review");
  } finally { await mock.close(); }
}
