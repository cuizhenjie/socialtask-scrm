import assert from "node:assert/strict";

// All calls use the disposable Next fixture, never a provider or production URL.
export async function workbenchBusinessQa({api,post,auth,admin,workerToken,worker,material,password,pg}) {
  const put=(path,body,expected=200)=>api(path,{method:"PUT",token:admin,body,expected});
  const get=(path,options={})=>api(path,{token:admin,...options});
  const tag=await post("people/tags",admin,{name:"工作台验收标签"});
  await put(`people/${worker.id}/tags`,{tagIds:[tag.id]});
  assert.ok((await get("people/tags")).some(r=>r.id===tag.id));
  assert.ok((await get(`people?tagId=${tag.id}`)).some(r=>r.id===worker.id));
  console.log("PASS workbench People: write tag, assign tag, filter existing people");

  const group=await post("customers/segments",admin,{name:"隔离客户分层"});
  const clientTag=await post("customers/tags",admin,{name:"隔离客户标签"});
  const customer=await post("customers",admin,{nickname:"工作台测试客户",identityVerified:false,contactAllowed:false});
  await put(`customers/${customer.id}/classification`,{segmentId:group.id,tagIds:[clientTag.id]});
  await post(`customers/${customer.id}/contact-permission`,admin,{contactAllowed:true,consentBasis:"隔离验收合成同意"});
  const blocked=await post(`customers/${customer.id}/do-not-contact`,admin,{reason:"隔离测试退订"});
  assert.equal(blocked.contact_allowed,false);
  assert.equal(blocked.do_not_contact,true);
  await post(`customers/${customer.id}/contact-permission`,admin,{contactAllowed:true,consentBasis:"隔离测试重新开启"},409);
  assert.ok(await get(`customers/${customer.id}/timeline`));
  console.log("PASS workbench Customers: create, classification, consent, stop-contact, timeline");

  const author=await post("people",admin,{personNo:"DSH-PUBLISH-01",name:"DSH Synthetic Creator",personType:"creator"});
  await post(`people/${author.id}/credentials`,admin,{username:"fixture-dsh-creator",password});
  const authorToken=(await auth("fixture-dsh-creator",password)).access_token;
  const deadline=new Date(Date.now()+86400000).toISOString();
  const batch=await post("publish-batches",admin,{title:"DSH 隔离发布批次",contentId:material.id,assigneeIds:[author.id],deadline});
  assert.equal(batch.task_count,1);
  assert.ok((await get("publish-batches")).some(r=>r.id===batch.id));
  const publishing=(await api("me/tasks",{token:authorToken})).find(r=>r.title===batch.title);
  assert.ok(publishing);
  await api(`tasks/${publishing.id}`,{token:workerToken,expected:403});
  await post(`tasks/${publishing.id}/submissions`,authorToken,{payload:{work_url:"https://www.douyin.com/video/9000000000000000001"}});
  assert.equal((await post(`tasks/${publishing.id}/review`,admin,{decision:"APPROVE"})).status,"COMPLETED");
  const work=(await get("works")).find(r=>Number(r.task_id)===publishing.id);
  assert.ok(work);
  await post(`works/${work.id}/comments`,admin,{nickname:"合成评论用户",content:"合成评论，不涉及外部调用",category:"GENERAL"});
  assert.ok((await get(`works/${work.id}/comments`)).length);
  assert.ok((await get("comments")).length);
  console.log("PASS workbench Content: approved material, batch, role-bound publishing, work verification, comment entry");

  // Record an invariant failure separately from the passing happy path.
  const rejectedTitle="DSH 应回滚的无效优先级批次";
  await post("publish-batches",admin,{title:rejectedTitle,contentId:material.id,assigneeIds:[author.id],deadline,priority:"INVALID"},400);
  const residues=(await pg.query("SELECT (SELECT count(*)::int FROM publish_batches WHERE title=$1) AS batches,(SELECT count(*)::int FROM tasks WHERE title=$1) AS tasks",[rejectedTitle])).rows[0];
  assert.deepEqual(residues,{batches:0,tasks:0},"Rejected publish batch must not persist batch or task");
  console.log("PASS workbench rejected batch rollback");

  const secondAuthor=await post("people",admin,{personNo:"DSH-PUBLISH-02",name:"DSH Synthetic Creator B",personType:"creator"});
  assert.ok(Number.isSafeInteger(secondAuthor.id));
  const failureTitle="DSH 二人批次事务回滚";
  const groupBatch={title:failureTitle,contentId:material.id,assigneeIds:[author.id,secondAuthor.id],deadline,priority:"HIGH"};
  const counts=async()=> (await pg.query(`
    SELECT (SELECT count(*)::int FROM publish_batches) AS batches,
           (SELECT count(*)::int FROM tasks) AS tasks,
           (SELECT count(*)::int FROM task_sla) AS sla,
           (SELECT count(*)::int FROM notifications) AS notices,
           (SELECT count(*)::int FROM audit_logs) AS audits`)).rows[0];
  const before=await counts();
  await pg.exec(`CREATE FUNCTION public.qa_reject_second_publish() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.title='DSH 二人批次事务回滚' AND NEW.assignee_id=${secondAuthor.id} THEN
        RAISE EXCEPTION 'fixture rejects second task' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER qa_reject_second_publish BEFORE INSERT ON public.tasks
      FOR EACH ROW EXECUTE FUNCTION public.qa_reject_second_publish();`);
  try {
    await post("publish-batches",admin,groupBatch,409);
    assert.deepEqual(await counts(),before,"An error on the second task must roll back all five side effects");
  } finally {
    await pg.exec("DROP TRIGGER qa_reject_second_publish ON public.tasks; DROP FUNCTION public.qa_reject_second_publish()");
  }
  const retry=await post("publish-batches",admin,groupBatch);
  assert.equal(retry.task_count,2);
  const after=await counts();
  assert.deepEqual(after,{batches:before.batches+1,tasks:before.tasks+2,sla:before.sla+2,notices:before.notices+2,audits:before.audits+3});
  const snapshots=(await pg.query("SELECT t.priority,p.priority AS policy_priority FROM tasks t JOIN task_sla s ON s.task_id=t.id JOIN sla_policies p ON p.id=s.policy_id WHERE t.batch_id=$1",[retry.id])).rows;
  assert.deepEqual(snapshots,[{priority:"HIGH",policy_priority:"HIGH"},{priority:"HIGH",policy_priority:"HIGH"}]);
  console.log("PASS workbench publish transaction: second-task failure rolled back batch/tasks/SLA/outbox/audit; retry created exactly two high-priority tasks");



  const policy=await post("sla/policies",admin,{name:"测试紧急服务工单",taskType:"SERVICE_TICKET",priority:"URGENT",responseMinutes:10,resolutionMinutes:30});
  assert.ok((await get("sla/policies")).some(r=>r.id===policy.id));
  const task=await post("tickets",admin,{title:"DSH SLA 验收工单",description:"合成数据 SLA",priority:"URGENT",assigneeId:worker.id,deadline});
  await post(`tasks/${task.id}/sla/pause`,admin,{reason:"隔离验收暂停"});
  await post(`tasks/${task.id}/submissions`,workerToken,{payload:{notes:"暂停时不得提交"}},409);
  await post(`tasks/${task.id}/sla/resume`,admin,{});
  assert.equal((await post(`tasks/${task.id}/submissions`,workerToken,{payload:{notes:"恢复后提交"}})).status,"SUBMITTED");
  assert.ok(await get("reports/tickets"));
  assert.ok((await get("audit-logs")).length);
  console.log("PASS workbench Governance: SLA policy, pause/resume and submit, reports/audit");

  for(const path of ["dashboard","notifications","ticket-templates","settings","settings/llm","wecom/config","kf/state"])
    assert.ok(await get(path),path);
  await get("settings/llm",{token:workerToken,expected:403});
  await post("settings/llm/review",admin,{},400);
  await post("kf/sync",admin,{},409);
  await get("kf/conversations",{expected:409});
  const fakeKey="synthetic-key-not-a-provider-credential";
  const draft={expectedVersion:0,enabled:false,url:"https://models.fixture.invalid/v1",baseUrl:true,model:"synthetic-model",apiKey:fakeKey};
  const saved=await put("settings/llm",draft);
  assert.doesNotMatch(JSON.stringify(saved),new RegExp(fakeKey));
  const snapshot=await get("settings/llm");
  assert.match(JSON.stringify(snapshot),/synthetic-model/);
  assert.doesNotMatch(JSON.stringify(snapshot),new RegExp(fakeKey));
  const cipher=(await pg.query("SELECT key_cipher FROM llm_profile WHERE id=1")).rows[0].key_cipher;
  assert.ok(cipher && !cipher.includes(fakeKey));
  await put("settings/llm",draft,409);
  console.log("PASS workbench integrations: configuration/status/read-only views and confirmation gates; no provider invoked");
}
