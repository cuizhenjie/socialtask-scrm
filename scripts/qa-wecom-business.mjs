import assert from "node:assert/strict";

const idList = (rows) => rows.map(({id}) => Number(id)).sort((a,b) => a-b);
const numberFields = (row, fields) => Object.fromEntries(fields.map(key => [key, Number(row[key])]));

// Only called by test-next-runtime with its disposable HTTP/SQL fixtures.
export async function verifyWeComBusiness({api,post,auth,admin,workerToken,password,pg,runCron}) {
  const get = (url, token=admin, expected=200) => api(url,{token,expected});
  const set = (method,url,body,token=admin,expected=200) => api(url,{method,token,body,expected});
  const query = (path,filters) => path+"?"+new URLSearchParams(filters);
  const mainGroup="企微验收甲组", otherGroup="企微验收乙组";
  const head=await post("people/groups",admin,{name:mainGroup});
  await post("people/groups",admin,{name:otherGroup});
  const label=await post("people/tags",admin,{name:"企微验收标签"});
  const eligible = async (suffix, groupName, personType) => post("people",admin,{
    personNo:"QA-WECOM-BIZ-"+suffix,name:"合成人员 "+suffix, personType,groupName
  });
  const first=await eligible("A",otherGroup,"support");
  const second=await eligible("B",otherGroup,"support");
  const wrongRole=await eligible("C",mainGroup,"creator");
  await set("PATCH",`people/${first.id}`,{groupName:mainGroup});
  await set("PATCH",`people/${second.id}`,{groupName:mainGroup},workerToken,403);
  await set("PUT",`people/${first.id}/tags`,{tagIds:[label.id]});
  await set("PUT",`people/${second.id}/tags`,{tagIds:[label.id]});
  await set("PUT",`people/${first.id}/tags`,{tagIds:[label.id,label.id]},admin,400);
  await set("PUT",`people/${first.id}/tags`,{tagIds:[]},workerToken,403);
  const people = (group) => query("people",{role:"support",group,tagId:String(label.id)});
  assert.deepEqual(idList(await get(people(mainGroup))),[Number(first.id)]);
  assert.deepEqual(idList(await get(people(otherGroup))),[Number(second.id)]);
  assert.equal(Number((await get("people/groups")).find(x=>x.id===head.id).person_count),2);
  assert.equal(Number((await get("people/tags")).find(x=>x.id===label.id).person_count),2);
  console.log("PASS WeCom business: regroup, combined tag/role filter, exact counts, rejected duplicate tags and unauthorized edits");

  const login = async (person,suffix) => {
    const username="fixture-wecom-biz-"+suffix;
    await post(`people/${person.id}/credentials`,admin,{username,password});
    return (await auth(username,password)).access_token;
  };
  const firstToken=await login(first,"first"), secondToken=await login(second,"second");
  const create = (title,person=first) => post("tickets",admin,{
    title,description:"企微验收合成工单",assigneeId:person.id,priority:"HIGH",
    deadline:new Date(Date.now()+3_600_000).toISOString(),
  });
  const loop=await create("验收工单 - 转派复核",second);
  const url=`tasks/${loop.id}`;
  await post(url+"/transfer",secondToken,{assigneeId:first.id,reason:"越权"},403);
  await post(url+"/transfer",admin,{assigneeId:wrongRole.id,reason:"不匹配角色"},409);
  assert.equal((await get(url,secondToken)).assignee_id,second.id);
  assert.equal((await post(url+"/transfer",admin,{assigneeId:first.id,reason:"隔离验收转派"})).assignee_id,first.id);
  await get(url,secondToken,403);
  await post(url+"/submissions",secondToken,{payload:{notes:"旧执行人不可提交"}},403);
  assert.ok(idList(await get("me/tasks",firstToken)).includes(Number(loop.id)));
  assert.ok(!idList(await get("me/tasks",secondToken)).includes(Number(loop.id)));

  const viewerId = (await get("me",firstToken)).id;
  const mobile = (options={},token=firstToken,expected=200) =>
    get(query("me/tasks",{includeSummary:1,viewerId,page:1,pageSize:1,...options}),token,expected);
  await mobile({},secondToken,409);
  const staleHeaders = {"x-socialtask-viewer-id":String((await get("me",secondToken)).id)};
  await api(url,{token:firstToken,headers:staleHeaders,expected:409});
  await api(url+"/submissions",{method:"POST",token:firstToken,headers:staleHeaders,body:{payload:{notes:"其他账号的草稿"}},expected:409});
  await api("attachments?purpose=TICKET_MEDIA",{method:"POST",token:firstToken,headers:staleHeaders,expected:409});
  assert.equal((await get(url,firstToken)).status,"PENDING");
  const beforeSubmit = await mobile();
  assert.match(beforeSubmit.revision,/^[0-9a-f]{32}$/);
  await mobile({status:"INVALID"},firstToken,400);
  assert.equal((await mobile({q:"隔离分组"})).total,0);
  const submit = (t, note) => post(`tasks/${t.id}/submissions`,firstToken,{payload:{notes:note}});
  assert.equal((await submit(loop,"首次提交")).status,"SUBMITTED");
  await post(url+"/transfer",admin,{assigneeId:second.id,reason:"提交态拒绝转派"},409);
  await post(url+"/review",firstToken,{decision:"APPROVE"},403);
  await post(url+"/review",admin,{decision:"REJECT"},400);
  assert.equal((await post(url+"/review",admin,{decision:"REJECT",reason:"合成缺项"})).status,"REWORK");
  const rework = await mobile({status:"PENDING"});
  assert.equal(rework.rows[0].status,"REWORK");
  assert.equal(rework.summary.PENDING,1);
  assert.notEqual(rework.revision,beforeSubmit.revision);
  assert.equal((await submit(loop,"补齐并再次提交")).status,"SUBMITTED");
  assert.equal((await post(url+"/review",admin,{decision:"APPROVE"})).status,"COMPLETED");
  await post(url+"/transfer",admin,{assigneeId:second.id,reason:"终态拒绝转派"},409);
  const audit = (await pg.query("SELECT action FROM audit_logs WHERE entity='task' AND entity_id=$1 ORDER BY id",[String(loop.id)])).rows.map(x=>x.action);
  for(const verb of ["CREATE","TRANSFER","REJECT","APPROVE"]) assert.ok(audit.includes(verb),verb);
  const submissions=(await pg.query("SELECT review_status FROM task_submissions WHERE task_id=$1 ORDER BY revision",[loop.id])).rows.map(x=>x.review_status);
  assert.deepEqual(submissions,["REJECTED","APPROVED"]);
  console.log("PASS WeCom business: transfer RBAC and recipient type, old-owner revocation, reject/rework/resubmit/approve and audit");

  const pending=await create("验收工单 - 待处理");
  const waiting=await create("验收工单 - 待审核");
  const cancelled=await create("验收工单 - 已取消");
  const other=await create("验收工单 - 隔离分组",second);
  assert.equal((await submit(waiting,"待审证据")).status,"SUBMITTED");
  assert.equal((await post(`tasks/${cancelled.id}/cancel`,admin,{})).status,"CANCELLED");

  const page = await mobile({q:"验收工单",page:2});
  assert.equal(page.rows.length,1);
  assert.equal(page.rows[0].id,waiting.id);
  assert.equal(page.total,4);
  assert.deepEqual(page.summary,{PENDING:1,SUBMITTED:1,COMPLETED:1});
  const empty = await mobile({q:"验收工单",status:"COMPLETED",page:2});
  assert.deepEqual(empty.rows,[]);
  assert.equal(empty.total,1);
  assert.deepEqual(empty.summary,page.summary);
  assert.equal(page.revision,(await mobile({q:"验收工单"})).revision);
  assert.equal((await mobile({q:"转派复核",status:"COMPLETED"})).rows[0].id,loop.id);
  assert.equal((await mobile({q:"隔离分组"})).total,0);
  assert.equal((await mobile({q:"%"})).total,0);
  assert.equal((await mobile({q:page.rows[0].task_no.toLowerCase()})).total,1);
  console.log("PASS mobile queue: full search, paging, empty counts, rework, unchanged legacy shape, account switch isolation");

  const reportPath=query("reports/tickets",{group:mainGroup,tagId:String(label.id),type:"SERVICE_TICKET",priority:"HIGH"});
  await get(reportPath,firstToken,403);
  const report=await get(reportPath);
  assert.deepEqual(numberFields(report.summary,["total","pending","awaiting_review","completed","stopped","resolution_sla_met"]),
    {total:4,pending:1,awaiting_review:1,completed:1,stopped:1,resolution_sla_met:1});
  assert.deepEqual(Object.fromEntries(report.by_status.map(row=>[row.dimension,Number(row.total)])),
    {COMPLETED:1,PENDING:1,SUBMITTED:1,CANCELLED:1});
  assert.deepEqual(report.by_group.map(row=>[row.dimension,Number(row.total)]),[[mainGroup,4]]);
  assert.deepEqual(report.by_type.map(row=>[row.dimension,Number(row.total)]),[["SERVICE_TICKET",4]]);
  assert.deepEqual(report.by_priority.map(row=>[row.dimension,Number(row.total)]),[["HIGH",4]]);
  assert.deepEqual(report.by_assignee.map(row=>[Number(row.person_id),Number(row.total)]),[[Number(first.id),4]]);
  assert.equal(report.daily.reduce((n,r)=>n+Number(r.created),0),4);
  const onlyCompleted=await get(reportPath+"&status=COMPLETED");
  assert.equal(Number(onlyCompleted.summary.total),1);
  await get(reportPath+"&from=2030-02-30",admin,400);
  assert.equal(Number((await get(reportPath+"&to=2000-01-01")).summary.total),0);
  console.log("PASS WeCom business: ticket reports reconcile exact totals, dimensions, combined filters and invalid dates");

  // Arrange the elapsed SLA clocks in the isolated DB instead of sleeping or altering a real clock.
  await post(`tasks/${other.id}/sla/pause`,admin,{reason:"隔离暂停对照"});
  await pg.query("UPDATE task_sla SET response_due_at=now()+interval '2 minutes',response_warning_minutes=5 WHERE task_id=$1",[pending.id]);
  await pg.query("UPDATE task_sla SET response_due_at=now()-interval '20 minutes',resolution_due_at=now()-interval '10 minutes' WHERE task_id IN ($1,$2)",[other.id,cancelled.id]);
  const slaEvents=async (id) => (await pg.query(
    "SELECT event_type,state,person_id FROM notifications WHERE task_id=$1 AND event_type LIKE 'SLA_%' ORDER BY event_type",[id]
  )).rows;
  await runCron();
  assert.deepEqual(await slaEvents(pending.id),[{event_type:"SLA_RESPONSE_WARNING",state:"WORKBENCH",person_id:null}]);
  await pg.query("UPDATE task_sla SET response_due_at=now()-interval '4 minutes',resolution_due_at=now()-interval '2 minutes',escalation_minutes='1' WHERE task_id=$1",[pending.id]);
  await runCron();
  await runCron();
  assert.deepEqual(await slaEvents(pending.id),[
    "SLA_RESOLUTION_BREACH","SLA_RESOLUTION_ESCALATION","SLA_RESPONSE_BREACH","SLA_RESPONSE_ESCALATION","SLA_RESPONSE_WARNING"
  ].map(event_type=>({event_type,state:"WORKBENCH",person_id:null})));
  assert.deepEqual(await slaEvents(other.id),[]);
  assert.deepEqual(await slaEvents(cancelled.id),[]);
  const aged=await get(reportPath);
  assert.deepEqual(numberFields(aged.summary,["total","response_breached","resolution_breached"]),{total:4,response_breached:1,resolution_breached:1});
  await post(`tasks/${pending.id}/cancel`,admin,{});
  await post(`tasks/${waiting.id}/cancel`,admin,{});
  await post(`tasks/${other.id}/cancel`,admin,{});
  console.log("PASS WeCom business: SLA warning/breach/escalation exactly once, report reconciliation, no notifications for paused/cancelled controls");
}
