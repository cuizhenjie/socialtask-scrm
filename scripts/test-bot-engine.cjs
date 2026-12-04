// Exercises actual handler / PostgreSQL RPC boundaries against disposable PGlite. No external network.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const {createRequire} = require("node:module");
const root = path.resolve(__dirname,".."), web = createRequire(path.join(root,"apps/web/package.json"));
const {PGlite} = web("@electric-sql/pglite"), ts = web("typescript");
require.extensions[".ts"] = (mod,file) => mod._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true,
}}).outputText,file);
Object.assign(process.env, {SUPABASE_URL:"https://isolated.invalid",SUPABASE_SERVICE_ROLE_KEY:"fixture-only",APP_PUBLIC_URL:"https://fixture.invalid",WECOM_CORP_ID:"",WECOM_BOT_ENABLED:"true",WECOM_BOT_ID:"bot-A"});
const {runBotEvent,notificationCard,botDeadline} = require("../apps/web/src/lib/api/handlers/bot-engine.ts");
const {loginWecom} = require("../apps/web/src/lib/api/handlers/auth.ts");
const pg = new PGlite();
const q = async (sql,args=[]) => (await pg.query(sql,args)).rows;
const inv = async(sql,args=[]) => (await q(sql,args))[0];
global.fetch = async (url,req) => {
  assert.match(url,/^https:\/\/isolated\.invalid\/rest\/v1\/rpc\/api_(exec|query)$/);
  const fn = url.split("/").at(-1), sql = JSON.parse(req.body).p_sql;
  try {
    const r = await pg.transaction(async tx => {
      await tx.exec("SET LOCAL ROLE service_role");
      return (await tx.query("SELECT public."+fn+"($1::text) AS data",[sql])).rows[0].data;
    });
    return Response.json(r);
  } catch (err) {
    if (!["23505","23503"].includes(err.code)) console.error("fixture RPC",err.message);
    return Response.json({code:err.code},{status:400});
  }
};
let seq=0;
async function send(actor,text,opts={}) {
  const group = !!opts.group, chat = opts.group || actor, bot=opts.bot || "bot-A", action=opts.action;
  const event = {event_id:"fx-"+(++seq),actor_id:actor,kind:action?"card_action":"message",chat_type:group?"group":"single",
    chat_id:chat,message_type:opts.type || "text", text, ...(action?{action_key:action.key,task_id:opts.cardId || "fixtureCard"}:{})};
  // The real bridge takes its durable event claim before dispatch.
  const claim = await inv("SELECT * FROM public.socialtask_bot_receive($1,$2,$3,$4,$5,$6,$7,$8)",[
    bot,event.chat_type,chat,actor,crypto.createHash("sha256").update(bot+event.event_id).digest("hex"),event.event_id,action?"CARD_ACTION":"TEXT",text]);
  const source = {messageId:Number(claim.message_id),conversationId:Number(claim.conversation_id)};
  return {...await runBotEvent(event,source),...source};
}
function contains(result,re) {assert.match(JSON.stringify(result.card),re);}
function btn(res,text) {const b=res.card.button_list.find(b=>b.text===text);assert.ok(b,"missing button "+text);return b;}
async function user(no,peer,role) {
  const p=await inv("INSERT INTO people(person_no,name,person_type,wecom_userid) VALUES($1,$2,'support',$3) RETURNING id",[no,no,peer]);
  const u=await inv("INSERT INTO users(username,password_hash,person_id,role) VALUES($1,'fixture',$2,$3) RETURNING id",[no,p.id,role]);
  return {person:p.id,id:u.id};
}
(async () => {
  await pg.exec("CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;");
  await pg.exec(fs.readFileSync(path.join(root,"supabase/bootstrap.sql"),"utf8"));
  for (const name of fs.readdirSync(path.join(root,"supabase/migrations")).filter(f=>f.endsWith(".sql")).sort())
    await pg.exec(fs.readFileSync(path.join(root,"supabase/migrations",name),"utf8"));
  const manager=await user("M01","boss","manager"), worker=await user("KF01","worker","support"), other=await user("KF02","other","assistant");
  const num=async(sql,args)=>(await inv(sql,args)).n;
  const before=await num("SELECT count(*)::int n FROM sessions");
  contains(await send("unknown","我的工单"),/身份未获授权/);
  contains(await send("worker","建单 KF02 | secret | test"),/仅管理员/);
  const denied = await send("unknown","报单 unbound example",{group:"group-id"});
  contains(denied,/身份未获授权/);
  assert.notEqual((await inv("SELECT message_type FROM wecom_messages WHERE id=$1",[denied.messageId])).message_type,"BOT_REPORT");
  const groupRead=await send("boss","待审核",{group:"group-id"});
  contains(groupRead,/请与工单助手单聊/);
  const report=await send("worker","@工单助手 报单 前台打印机卡纸",{group:"group-id"});
  contains(report,/报单已登记/);
  assert.equal((await inv("SELECT message_type FROM wecom_messages WHERE id=$1",[report.messageId])).message_type,"BOT_REPORT");
  contains(await send("worker","我的报单"),/待分派.*前台打印机卡纸/);
  assert.doesNotMatch(JSON.stringify((await send("other","我的报单")).card),/打印机/);
  assert.doesNotMatch(JSON.stringify((await send("worker","我的报单",{bot:"bot-B"})).card),/打印机/);
  const otherBot=await send("boss","派单 #"+report.messageId+" KF01 | breaking scope",{bot:"bot-B"});
  contains(otherBot,/不属于此机器人/);
  contains(await send("worker","待派报单"),/仅管理员/);
  const list=await send("boss","待派报单");
  const receipt=await send("boss","",{action:btn(list,"#"+report.messageId)});
  contains(receipt,/前台打印机卡纸/);
  const made=await send("boss","派单 #"+report.messageId+" KF01 | 维修工单 | 24小时 | 高");
  assert.ok(made.taskId,JSON.stringify(made.card)); const id=made.taskId;
  let task = await inv("SELECT * FROM tasks WHERE id=$1",[id]);
  assert.equal(Number(task.source_message_id),report.messageId);assert.equal(task.priority,"HIGH");
  assert.equal(task.payload_json.description,"前台打印机卡纸"); assert.equal(Number(task.assignee_id),Number(worker.person));
  contains(await send("worker","我的报单"),/待处理.*前台打印机卡纸/);
  contains(await send("boss","派单 #"+report.messageId+" KF01 | 重复"),/已分派/);
  assert.equal(await num("SELECT count(*)::int n FROM tasks"),1);
  assert.ok((await q("SELECT * FROM task_sla WHERE task_id=$1",[id])).length);
  contains(await send("other","详情 #"+id),/未找到你有权/);
  assert.equal((await send("boss","我的工单")).card.horizontal_content_list,undefined);
  contains(await send("worker","我的工单"),/维修工单/);
  contains(await send("boss","提交 #"+id+" 冒名处理"),/只有当前执行人/);
  const old=await send("worker","详情 #"+id);
  assert.equal(old.card.card_action.url,"https://fixture.invalid/m/tasks/"+id);
  const guide=await send("worker","",{action:btn(old,"提交结果")});
  contains(guide,new RegExp("#"+id+"@"+task.version));assert.equal(guide.mode,"update");assert.equal(guide.card.task_id,"fixtureCard");
  const transferred=await send("boss","转派 #"+id+" KF02 需要值班客服现场跟进");
  contains(transferred,/已转派/);
  contains(await send("worker","",{action:btn(old,"提交结果")}),/未找到你有权/);
  const version=Number((await inv("SELECT version FROM tasks WHERE id=$1",[id])).version);
  contains(await send("other",`提交 #${id}@${version-1} 旧版本`),/版本已变化/);
  contains(await send("other",`提交 #${id}@${version} 已完成检修`),/已提交/);
  let taskNow=await inv("SELECT * FROM tasks WHERE id=$1",[id]);
  assert.equal(taskNow.status,"SUBMITTED");
  const review=await send("boss","详情 #"+id);
  contains(review,/已完成检修/);contains(await send("boss","待审核"),/维修工单/);
  const rev=await send("boss","退回 #"+id+" 请附上自检记录");contains(rev,/已退回/);
  contains(await send("boss","",{action:btn(review,"审核通过")}),/版本已变化/);
  contains(await send("other","提交 #"+id+" 已通过自检"),/处理结果已提交/);
  const approve=btn(await send("boss","详情 #"+id),"审核通过");
  contains(await send("boss","",{action:approve}),/审核已通过/);
  contains(await send("boss","",{action:approve}),/版本已变化/);
  assert.equal((await inv("SELECT status FROM tasks WHERE id=$1",[id])).status,"COMPLETED");
  contains(await send("worker","我的报单"),/已完成.*前台打印机卡纸/);
  const audit=await q("SELECT actor_user_id,action FROM audit_logs WHERE entity='task' AND entity_id=$1",[String(id)]);
  for (const [action,actor] of [["CREATE",manager],["TRANSFER",manager],["SUBMIT",other],["APPROVE",manager]])
    assert.ok(audit.some(a=>a.action===action && Number(a.actor_user_id)===Number(actor.id)),action+" real owner");
  const created=await send("boss","建单 KF01 | 新工单 | 测试取消");
  assert.equal(Number((await inv("SELECT source_message_id FROM tasks WHERE id=$1",[created.taskId])).source_message_id),created.messageId);
  const concurrency=await send("boss","建单 KF01 | 并发处理 | 执行人竞争提交测试");
  const submits=await Promise.all(["一次处理","第二次处理"].map(note=>send("worker",`提交 #${concurrency.taskId}@1 ${note}`)));
  assert.equal(await num("SELECT count(*)::int n FROM task_submissions WHERE task_id=$1",[concurrency.taskId]),1);
  assert.equal(await num("SELECT count(*)::int n FROM audit_logs WHERE entity='task' AND entity_id=$1 AND action='SUBMIT'",[String(concurrency.taskId)]),1);
  assert.equal(submits.filter(r=>r.card.main_title.desc.includes("处理结果已提交")).length,1);
  const cancel=await send("boss","取消 #"+created.taskId);
  assert.equal((await inv("SELECT status FROM tasks WHERE id=$1",[created.taskId])).status,"PENDING");
  contains(await send("boss","",{action:btn(cancel,"确认取消")}),/工单已取消/);
  assert.equal((await inv("SELECT status FROM tasks WHERE id=$1",[created.taskId])).status,"CANCELLED");
  // Two other inbound events race on the same report. One dispatch, one business audit, no extra task.
  const repeat=await send("worker","报单 并发测试");
  const dupe=await Promise.all([send("boss","派单 #"+repeat.messageId+" KF01 | 并发一"),send("boss","派单 #"+repeat.messageId+" KF02 | 并发二")]);
  assert.equal(dupe.filter(x=>x.taskId).length,1);
  assert.equal(await num("SELECT count(*)::int n FROM tasks WHERE source_message_id=$1",[repeat.messageId]),1);
  // Template-specific required fields are filled on the existing authenticated mobile detail.
  const special=await send("boss","建单 KF01 | 回传测试 | 填完整表单");
  await pg.query("UPDATE tasks SET payload_json=jsonb_set(payload_json,'{template_snapshot}',$2::jsonb) WHERE id=$1", [special.taskId,JSON.stringify({template:{fields:[{key:"feedback",phase:"RESPONSE",kind:"TEXT",required:true}]}})]);
  const form=await send("worker","提交 #"+special.taskId+" 已办");
  contains(form,/必填回传字段/);assert.equal(form.card.card_action.url,"https://fixture.invalid/m/tasks/"+special.taskId);
  assert.equal((await inv("SELECT status FROM tasks WHERE id=$1",[special.taskId])).status,"PENDING");
  // The five-segment form keeps working; the template reference is an optional sixth segment.
  const five=await send("boss","建单 KF01 | 五段建单 | 保持原格式 | 24小时 | 高");
  assert.ok(five.taskId,JSON.stringify(five.card));
  assert.equal((await inv("SELECT priority FROM tasks WHERE id=$1",[five.taskId])).priority,"HIGH");
  assert.equal((await inv("SELECT (payload_json->'template_snapshot' IS NULL)::text AS no_snapshot FROM tasks WHERE id=$1",[five.taskId])).no_snapshot,"true");
  // A priority without an enabled SLA policy must name the priority, not blame the dispatch.
  await pg.query("UPDATE sla_policies SET enabled=false WHERE task_type='ALL' AND priority='URGENT'");
  const noPolicy=await send("boss","建单 KF01 | 缺策略的工单 | 紧急优先级没有启用策略 | 24小时 | 紧急");
  contains(noPolicy,/未配置 SLA 策略：紧急/);
  assert.doesNotMatch(JSON.stringify(noPolicy.card),/报单已派发/);
  assert.equal(await num("SELECT count(*)::int n FROM tasks WHERE title='缺策略的工单'"),0);
  await pg.query("UPDATE sla_policies SET enabled=true WHERE task_type='ALL' AND priority='URGENT'");
  const withPolicy=await send("boss","建单 KF01 | 有策略的工单 | 紧急优先级有启用策略 | 24小时 | 紧急");
  assert.ok(withPolicy.taskId,JSON.stringify(withPolicy.card));
  assert.equal((await inv("SELECT priority FROM tasks WHERE id=$1",[withPolicy.taskId])).priority,"URGENT");
  assert.ok((await q("SELECT * FROM task_sla WHERE task_id=$1",[withPolicy.taskId])).length);
  // The bot may reference a published template; the workbench snapshot machinery does the rest.
  await pg.query("INSERT INTO ticket_templates(template_key,version,schema_json,published_by) VALUES($1,$2,$3::jsonb,$4)",["printer_repair",1,JSON.stringify({
    key:"printer_repair",version:1,title:"报修单",fields:[
      {key:"site",label:"报修地点",phase:"DISPATCH",kind:"TEXT",required:false},
      {key:"feedback",label:"处理反馈",phase:"RESPONSE",kind:"TEXT",required:true}]}),manager.id]);
  const templated=await send("boss","建单 KF01 | 模板工单 | 使用模板创建 | 24小时 | 普通 | printer_repair@1");
  assert.ok(templated.taskId,JSON.stringify(templated.card));
  const stored=await inv("SELECT payload_json FROM tasks WHERE id=$1",[templated.taskId]);
  const snapshot=typeof stored.payload_json==="string"?JSON.parse(stored.payload_json):stored.payload_json;
  assert.equal(snapshot.template_snapshot.template.key,"printer_repair");
  assert.equal(snapshot.template_snapshot.template.version,1);
  const templatedForm=await send("worker","提交 #"+templated.taskId+" 已办");
  contains(templatedForm,/必填回传字段/);
  assert.equal(templatedForm.card.card_action.url,"https://fixture.invalid/m/tasks/"+templated.taskId);
  assert.equal((await inv("SELECT status FROM tasks WHERE id=$1",[templated.taskId])).status,"PENDING");
  contains(await send("boss","建单 KF01 | 模板格式 | 缺少版本 | 24小时 | 普通 | printer_repair"),/模板引用格式为 模板标识@版本/);
  contains(await send("boss","建单 KF01 | 模板版本 | 未发布版本 | 24小时 | 普通 | printer_repair@9"),/模板版本不存在或未发布/);
  assert.equal(await num("SELECT count(*)::int n FROM tasks WHERE title IN ('模板格式','模板版本')"),0);
  // The dispatch queue carries the same template reference as the direct create command.
  const templateReport=await send("worker","报单 报修申请需要上门");
  const dispatched=await send("boss","派单 #"+templateReport.messageId+" KF01 | 报修工单 | 24小时 | 高 | printer_repair@1");
  assert.ok(dispatched.taskId,JSON.stringify(dispatched.card));
  const dispatchedRow=await inv("SELECT payload_json FROM tasks WHERE id=$1",[dispatched.taskId]);
  const dispatchedPayload=typeof dispatchedRow.payload_json==="string"?JSON.parse(dispatchedRow.payload_json):dispatchedRow.payload_json;
  assert.equal(dispatchedPayload.template_snapshot.template.key,"printer_repair");
  taskNow=await inv("SELECT * FROM tasks WHERE id=$1",[id]);
  const notification=notificationCard(taskNow,"审核结果");
  contains(await send("other","",{action:btn({card:notification},"查看详情")}),/已完成/);
  contains(await send("worker","",{action:btn({card:notification},"查看详情")}),/未找到你有权/);
  assert.equal(await num("SELECT count(*)::int n FROM sessions"),before);
  assert.ok((await loginWecom("other")).access_token,"OAuth still issues a session separately");
  await pg.query("UPDATE users SET active=false WHERE id=$1",[other.id]);
  contains(await send("other","我的工单"),/身份未获授权/);
  await pg.query("INSERT INTO users(username,password_hash,person_id,role) VALUES('duplicate','fixture',$1,'admin')",[worker.person]);
  contains(await send("worker","建单 KF02 | 冒充管理员 | 拒绝"),/身份未获授权/);
  const original=await user("SRC","original","creator");
  const beforeRebind=await send("original","报单 原始账号的请求");
  await pg.query("UPDATE people SET wecom_userid=NULL WHERE id=$1",[original.person]);
  await user("NEW","original","creator");
  assert.doesNotMatch(JSON.stringify((await send("original","我的报单")).card),/原始账号的请求/);
  contains(await send("boss","派单 #"+beforeRebind.messageId+" KF01 | 不应派出"),/绑定已变化/);
  assert.ok(new Date(botDeadline("48小时")).getTime()>Date.now()+47*3600000);
  console.log("PASS: bot commands + real DB: scoped group reports, actor ACL, unique dispatch, SLA, audit, transfer, submission, review, stale cards, cancel confirmation, separate OAuth");
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>pg.close());
