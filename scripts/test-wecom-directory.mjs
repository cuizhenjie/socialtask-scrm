// Exercise actual directory, CRM handlers and SQL against local fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const web = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { PGlite } = web("@electric-sql/pglite");
const ts = web("typescript");
web.extensions[".ts"] = (mod,file) => mod._compile(ts.transpileModule(readFileSync(file,"utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true },
}).outputText, file);
Object.assign(process.env, {
  SUPABASE_URL:"http://directory-fixture.invalid",SUPABASE_SERVICE_ROLE_KEY:"fixture-key",
  WECOM_ENABLED:"true", WECOM_CORP_ID:"ww-test-directory",WECOM_AGENT_SECRET:"test-agent",WECOM_CONTACT_SECRET:"test-contact",
});
const {syncDirectory,directoryDepartments} = web("./src/lib/api/handlers/wecom-directory.ts");
const {customerList,customerDetail,updateChannelProfile,classifyCustomer,classifySelectedCustomers,mergeCustomer,createCustomer} = web("./src/lib/api/handlers/customer.ts");
const {listPeople,createCredentials} = web("./src/lib/api/handlers/people.ts");
const pg = new PGlite();
const fixture = {revised:false, failure:"", removed:false};
const user = {id:1, role:"admin", personId:null};
const context = (params={},body={},query="",actor=user) => ({params,body,query:new URLSearchParams(query),user:actor});
const sql = async (statement,args=[]) => (await pg.query(statement,args)).rows;
const first = async (statement,args=[]) => (await sql(statement,args))[0];
const contacts = Array.from({length:101},(_,i)=>"u"+i);
const single = (key,userid,name="同名客户") => ({external_contact:{external_userid:key,name,avatar:"https://example.invalid/avatar.png"},follow_info:{userid,remark:"跟进备注"}});
const batches = new Set();
globalThis.fetch = async (input,init) => {
  const url=new URL(input);
  if (url.hostname === "directory-fixture.invalid") {
    const fn=url.pathname.split("/").at(-1);
    assert.ok(["api_exec","api_query"].includes(fn));
    try {
      const result=await first(`SELECT public.${fn}($1) AS result`,[JSON.parse(init.body).p_sql]);
      return Response.json(result.result);
    } catch(e) {
      return Response.json({code:e.code,message:e.message},{status:400});
    }
  }
  assert.equal(url.hostname,"qyapi.weixin.qq.com");
  const endpoint=url.pathname.slice("/cgi-bin/".length);
  if(endpoint==="gettoken") return Response.json({errcode:0,access_token:url.searchParams.get("corpsecret"),expires_in:7200});
  const ext=endpoint.startsWith("externalcontact/");
  assert.equal(url.searchParams.get("access_token"),ext?"test-contact":"test-agent");
  if(endpoint==="department/list") return Response.json({errcode:0,department:[{id:1,parentid:0,name:"总部"},{id:2,parentid:1,name:"客服"}]});
  if(endpoint==="user/list") {
    const dept=url.searchParams.get("department_id");
    const members=dept==="1" ? [{userid:"u0",name:"张一",status:1}] : [{userid:"u0",name:"张一",status:1},{userid:"u1",name:"王二",status:fixture.removed?2:1}];
    return Response.json({errcode:0,userlist:members});
  }
  if(endpoint==="externalcontact/get_follow_user_list") return Response.json({errcode:0,follow_user:contacts});
  assert.equal(endpoint,"externalcontact/batch/get_by_user");
  const {userid_list:users,cursor,limit}=JSON.parse(init.body);
  assert.equal(limit,100);
  assert.ok(users.length<=100);
  batches.add(users.length);
  if(users[0]==="u100") {
    if(fixture.failure==="offline") throw new Error("fixture network loss");
    if(fixture.failure==="license") return Response.json({errcode:0,external_contact_list:[],fail_info:{unlicensed_userid_list:["u100"]}});
    return Response.json({errcode:0,external_contact_list:fixture.revised?[]:[single("c2","u100")]});
  }
  if(!cursor) return Response.json({errcode:0,next_cursor:"token-a",external_contact_list:[single("c1","u0",fixture.revised?"新企微名":"同名客户")]});
  if(cursor==="token-a" && fixture.failure==="loop") return Response.json({errcode:0,next_cursor:"token-b",external_contact_list:[]});
  if(cursor==="token-b" && fixture.failure==="loop") return Response.json({errcode:0,next_cursor:"token-a",external_contact_list:[]});
  return Response.json({errcode:0,next_cursor:"",external_contact_list:fixture.revised?[]:[single("c1","u1")]});
};
const step=(scope,runId)=>syncDirectory(context({scope},runId?{runId}:{}));
async function drive(scope) {
  let state=await step(scope);
  for(let i=0;state.status==="RUNNING";i++) {
    assert.ok(i<20);
    state=await step(scope,state.runId);
  }
  assert.equal(state.status,"COMPLETE");return state;
}
try {
  await pg.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  for(const file of ["bootstrap.sql","migrations/20261130_wecom_broadcast.sql","migrations/20261201_wecom_bot.sql","migrations/20261203_p0_identity_transactions.sql","migrations/20261204_wecom_directory.sql","migrations/20261204_wecom_directory.sql"]) {
    await pg.exec(readFileSync(fileURLToPath(new URL("../supabase/"+file,import.meta.url)),"utf8"));
  }
  await pg.exec("INSERT INTO users(username,password_hash,role) VALUES('admin','unused','admin'); INSERT INTO people(person_no,name,person_type,wecom_userid,wecom_directory_corp) VALUES('legacy','旧名','author','u0','ww-test-directory');");
  await assert.rejects(syncDirectory(context({scope:"organization"},{},{},{role:"support"})), /仅管理员/);
  await drive("organization");
  assert.equal((await directoryDepartments(context())).length,2);
  assert.equal((await listPeople(context({},{},"departmentId=1"))).length,1);
  assert.equal((await listPeople(context({},{},"departmentId=2"))).length,2);
  assert.equal((await first("SELECT person_type FROM people WHERE person_no='legacy'")).person_type,"author");
  assert.equal((await first("SELECT count(*)::int n FROM users")).n,1);
  const chosen=(await listPeople(context({},{},"departmentId=1")))[0];
  const employee=(await listPeople(context({},{},"personId="+chosen.id)))[0];
  assert.equal(employee.has_active_login,false);
  const provisioned=await Promise.allSettled(["qa-alpha","qa-beta"].map(username=>createCredentials(context({id:String(chosen.id)},{username,password:"fixture-only-long-pass"}))));
  assert.equal(provisioned.filter(r=>r.status==="fulfilled").length,1);
  assert.match(String(provisioned.find(r=>r.status==="rejected").reason),/已有登录账号/);
  assert.equal((await first("SELECT count(*)::int n FROM users WHERE person_id=$1",[chosen.id])).n,1);
  fixture.removed=true;
  await drive("organization");
  assert.equal((await first("SELECT wecom_directory_active FROM people WHERE wecom_userid='u1'")).wecom_directory_active,false);

  // Closing and reopening the admin page resumes the pending run. Concurrent reads commit one version only.
  const initial=await step("customers");
  const parallel=await Promise.all([step("customers",initial.runId), step("customers",initial.runId)]);
  assert.equal(parallel[0].runId,initial.runId);
  const resumed=await drive("customers");
  assert.equal(resumed.runId,initial.runId);
  assert.equal(resumed.result.customer,2);
  assert.equal(resumed.result.follower,3);
  assert.deepEqual([...batches].sort((a,b)=>a-b),[1,100]);
  const c1=Number((await first("SELECT customer_id FROM wecom_external_contacts WHERE external_userid='c1'")).customer_id);
  const c2=Number((await first("SELECT customer_id FROM wecom_external_contacts WHERE external_userid='c2'")).customer_id);
  assert.notEqual(c1,c2);
  const detail=await customerDetail(context(),c1);
  assert.equal(detail.wecom_followers.length,2);
  assert.equal(detail.contact_allowed,false);
  const tag=Number((await first("INSERT INTO customer_tags(name) VALUES('重要') RETURNING id")).id);
  const segment=Number((await first("SELECT id FROM customer_segments WHERE name='重点意向'")).id);
  await classifyCustomer(context({id:String(c1)},{segmentId:segment,tagIds:[String(tag)]}));
  await classifySelectedCustomers(context({},{customerIds:[c1,c2],segmentId:segment,tagIds:[]}));
  const profile={nickname:"公域昵称",externalUid:"channel-user",avatarUrl:"https://example.invalid/avatar.png",profileUrl:"https://www.douyin.com/user/channel-user?from=qa"};
  await updateChannelProfile(context({id:String(c1),platform:"douyin"},profile));
  await assert.rejects(updateChannelProfile(context({id:String(c2),platform:"douyin"},profile)),/已属于其他客户/);
  assert.equal((await customerList(context({},{},"q=channel-user"))).length,1);
  await sql("UPDATE customers SET do_not_contact=true WHERE id=$1",[c1]);
  for(const failure of ["offline","license","loop"]) {
    fixture.failure=failure;
    await assert.rejects(drive("customers"));
    assert.equal((await first("SELECT count(*)::int n FROM wecom_external_contacts WHERE active")).n,2);
    assert.equal((await first("SELECT count(*)::int n FROM wecom_customer_followers WHERE active")).n,3);
    assert.equal((await first("SELECT count(*)::int n FROM wecom_directory_stage")).n,0);
  }
  fixture.failure="";
  const partial=await step("customers");
  process.env.WECOM_CONTACT_SECRET="test-rotated";
  await assert.rejects(step("customers",partial.runId),/企微凭据已变更/);
  process.env.WECOM_CONTACT_SECRET="test-contact";
  fixture.revised=true;
  await drive("customers");
  const refreshed=await customerDetail(context(),c1);
  assert.equal(refreshed.nickname,"新企微名");
  assert.equal(refreshed.do_not_contact,true);
  assert.equal(refreshed.channel_profiles[0].external_uid,"channel-user");
  assert.equal(refreshed.tag_ids[0],tag);
  assert.equal(refreshed.wecom_followers.filter(x=>x.active).length,1);
  assert.equal((await first("SELECT active FROM wecom_external_contacts WHERE customer_id=$1",[c2])).active,false);
  await pg.exec("INSERT INTO customers(customer_no,nickname) SELECT 'local-'||i,'客户 '||i FROM generate_series(1,501) i");
  const last=await customerList(context({},{},"pageSize=500&page=2"));
  assert.equal(last.length,3);
  const target=Number((await first("SELECT id FROM customers WHERE customer_no='local-1'")).id);
  await mergeCustomer(context({id:String(c1)},{targetCustomerId:target,reason:"同一个客户人工确认"}));
  const moved=await customerDetail(context(),target);
  assert.equal(moved.do_not_contact,true);
  assert.equal(moved.wecom_contact.external_userid,"c1");
  assert.equal(moved.channel_profiles[0].nickname,"公域昵称");
  assert.equal(moved.wecom_followers.length,2);
  await drive("customers");
  assert.equal((await first("SELECT customer_id FROM wecom_external_contacts WHERE external_userid='c1'")).customer_id,target);
  const source=await createCustomer(context({},{nickname:"旧昵称",externalUid:"alias-1"}));
  const primary=await createCustomer(context({},{nickname:"当前昵称",externalUid:"alias-2"}));
  const consolidated=await mergeCustomer(context({id:String(source.id)},{targetCustomerId:Number(primary.id),reason:"人工确认同一客户"}));
  assert.equal(consolidated.channel_profiles[0].external_uid,"alias-2");
  assert.equal(consolidated.channel_profile_history[0].external_uid,"alias-1");
  assert.equal(Number(consolidated.channel_profile_history[0].source_customer_id),Number(source.id));
  const aliasMatches=await customerList(context({},{},"q=alias-1"));
  assert.equal(Number(aliasMatches[0].id),Number(primary.id));
  const later=await createCustomer(context({},{nickname:"回流昵称",externalUid:"alias-1"}));
  assert.equal(Number(later.id),Number(primary.id));
  const before=(await first("SELECT count(*)::int n FROM customers")).n;
  await assert.rejects(createCustomer(context({},{nickname:"无效来源",externalUid:"nonexistent-work",sourceWorkId:87654321})),/来源作品或评论不存在/);
  assert.equal((await first("SELECT count(*)::int n FROM customers")).n,before);
  const paired=await Promise.all([1,2].map(()=>createCustomer(context({},{nickname:"并发录入",externalUid:"simultaneous-uid"}))));
  assert.equal(paired[0].id,paired[1].id);
  assert.equal((await first("SELECT count(*)::int n FROM customers")).n,before+1);
  console.log("PASS organization hierarchy, 101 follow users, cursor pagination, resume/concurrency, snapshot rollback, multi-follower, profile, classification, merge, and 503-customer paging");
} finally { await pg.close(); }
