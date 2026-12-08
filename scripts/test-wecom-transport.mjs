import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";

const SECRET="fixture-transport-not-a-real-secret";
const TOKEN="wecom-fixture-token";
const AGENT=1000042;
const FRONTEND="https://workbench.fixture.invalid";
export async function startWecomTransport({corp}) {
  const messages=[], errors=[], modes=new Map();
  const uploads = new Map();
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
      assert.equal(url.searchParams.get("access_token"),TOKEN);
      if (url.pathname === "/cgi-bin/media/get") {
        assert.equal(req.method, "GET");
        const bytes = uploads.get(url.searchParams.get("media_id"));
        if (!bytes) return respond(200,{errcode:40007});
        res.writeHead(200,{"Content-Type":"application/octet-stream"});
        return res.end(bytes);
      }
      assert.equal(req.method,"POST");
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      if (url.pathname === "/cgi-bin/media/upload") {
        // Parsed by hand on purpose: undici 6 (Node 22, the production runtime) rejects any part that
        // carries WeCom's documented filelength parameter, so Response.formData() cannot read this body.
        const body=Buffer.concat(chunks);
        const boundary=/boundary="?([^";]+)"?/i.exec(req.headers["content-type"]??"")?.[1];
        assert.ok(boundary,"multipart boundary");
        const head=body.indexOf("\r\n\r\n");
        assert.ok(head>0,"part headers");
        const headers=body.subarray(0,head).toString("utf8").split("\r\n");
        assert.equal(headers[0],`--${boundary}`);
        const declared=/filename="[^"]+"; filelength=(\d+)/.exec(headers.find(line=>line.startsWith("Content-Disposition:"))??"");
        assert.ok(declared,"media part carries filename and filelength");
        assert.ok(headers.some(line=>/^Content-Type: [\w.+-]+\/[\w.+-]+$/.test(line)),"media part Content-Type");
        const tail=Buffer.from(`\r\n--${boundary}--\r\n`);
        assert.ok(body.length>tail.length&&body.subarray(body.length-tail.length).equals(tail),"closing boundary");
        const media=body.subarray(head+4,body.length-tail.length);
        assert.equal(media.length,Number(declared[1]),"filelength equals the uploaded bytes");
        const mediaId = "fixture-media-" + (uploads.size + 1);
        uploads.set(mediaId,Buffer.from(media));
        return respond(200,{errcode:0,media_id:mediaId});
      }
      assert.equal(url.pathname,"/cgi-bin/message/send");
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
    env:{WECOM_ENABLED:"true",WECOM_MEDIA_ENABLED:"true",WECOM_SLA_REMINDERS_ENABLED:"true",WECOM_AGENT_ID:String(AGENT),WECOM_AGENT_SECRET:SECRET,APP_PUBLIC_URL:FRONTEND,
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
    const receipt=forPerson(rows,recipient.id);
    const conversation=(await api("wecom/inbox/conversations?q="+item.touser,{token:admin})).find(thread=>thread.channel==="WECOM_APP");
    const timeline=await api(`wecom/inbox/conversations/${conversation.id}/messages`,{token:admin});
    const bubble=timeline.find(message=>Number(message.notification_task_id)===Number(receipt.id));
    assert.equal(bubble.delivery_status,receipt.state);
    assert.equal(bubble.card.title,item.textcard.title);
    assert.equal(bubble.card.description,item.textcard.description.replaceAll("&lt;","<").replaceAll("&gt;",">").replaceAll("&amp;","&"));
    assert.equal(bubble.card.linkText,item.textcard.btntxt);
    assert.deepEqual(exposed.find(n=>Number(n.id)===Number(receipt.notice_id)).card,bubble.card);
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
  assert.deepEqual((await pg.query("SELECT delivery_status FROM wecom_messages WHERE notification_id=$1 ORDER BY id",[rejectedId])).rows.map(m=>m.delivery_status),["FAILED","SENT"]);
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
  const [thread] = await api("wecom/inbox/conversations?q=fixture_transport_a",{token:admin});
  const folder = `wecom/inbox/conversations/${thread.id}`;
  // Declared and streamed bodies both stop before parsing or claiming a provider send.
  const mediaSendsBefore = mock.messages.length;
  const oversized = Buffer.alloc(5 * 1024 * 1024 + 64 * 1024 + 1);
  const rejectedOptions = {
    token: admin, method: "POST", expected: 413,
    headers: { "Content-Type": "multipart/form-data; boundary=oversized-fixture" },
  };
  const declared = await api(folder + "/reply-media", { ...rejectedOptions, body: new Blob([oversized]) });
  assert.match(declared.error, /上传请求超过/);
  const chunked = new ReadableStream({
    start(controller) {
      controller.enqueue(oversized.subarray(0, 4 * 1024 * 1024));
      controller.enqueue(oversized.subarray(4 * 1024 * 1024));
      controller.close();
    },
  });
  const streamed = await api(folder + "/reply-media", { ...rejectedOptions, body: chunked });
  assert.match(streamed.error, /上传请求超过/);
  assert.equal(mock.messages.length, mediaSendsBefore);
  console.log("PASS WeCom app media: oversized declared and streamed multipart bodies rejected before provider send");

  const samples = [
    ["image","reloaded.png",Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO0C/wAAAABJRU5ErkJggg==","base64")],
    ["voice","reloaded.amr",Buffer.concat([Buffer.from("#!AMR\n"),Buffer.alloc(13 * 5)])],
    ["video","reloaded.mp4",await readFile(new URL("./fixtures/chat-video.mp4",import.meta.url))],
  ];
  for (const [type,name,data] of samples) {
    const form = new FormData();
    form.set("requestId",crypto.randomUUID()); form.set("type",type); form.set("file",new Blob([data]),name);
    const receipt = await api(folder + "/reply-media",{token:admin,method:"POST",body:form});
    assert.equal(receipt.delivery_status,"ACCEPTED");
    const [message] = (await api(folder+"/messages",{token:admin})).filter(row => row.id===receipt.id);
    assert.equal(message.media_available,true);
    assert.ok(!Object.hasOwn(message,"provider_media_id") && !Object.hasOwn(receipt,"provider_media_id"));
    const url = `wecom/inbox/messages/${message.id}/media`;
    await api(url,{expected:401});
    assert.deepEqual(await api(url,{token:admin,output:"bytes"}),data);
    await pg.query("UPDATE wecom_messages SET message_at=now()-interval '4 days' WHERE id=$1",[message.id]);
    await api(url,{token:admin,expected:404});
    await pg.query("UPDATE wecom_messages SET message_at=now() WHERE id=$1",[message.id]);
  }
  assert.deepEqual(mock.errors,[]);
  console.log("PASS WeCom app media: accepted image, voice and video can be reopened with authorization until provider expiry");
}
