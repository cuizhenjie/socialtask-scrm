import { isAdmin, principal, requireAdmin, type RequestUser } from "../context";
import { execute, list, optional, required, type Row } from "../db";
import type { Ctx } from "../dispatch";
import { ApiError, DbConflictError } from "../errors";
import { resolveWecomUser } from "./auth";
import { currentThreadSql } from "../wecom-member";
import { cancelTask, createTicket, getTask, parseDeadline, reviewTask, submitTask, transferTask } from "./task";
import { priorityCode } from "./sla";
import { button, card, createGuide, helpCard, homeButton, reportCard, requiresTicketForm, row, states, taskCard, taskKey, type BotCard } from "./bot-engine-cards";

export { notificationCard } from "./bot-engine-cards";

/** Created by the authenticated SDK bridge, never accepted from a browser or from message text. */
export type BotEvent = {
  event_id: string; kind: "message"|"card_action"; chat_type: "single"|"group"; chat_id: string; actor_id: string;
  message_type: string; text?: string; action_key?: string; task_id?: string; media_types?: string[];
};
export type BotResult = {card: BotCard; taskId?: number; mode:"reply"|"update"};
type Source = {messageId:number; conversationId:number};
type Answer = {card: BotCard; taskId?: number};
type Ref = { id: number; version?: number };
const groupHelp = () => card("群内报单","发送「报单 问题描述」登记给管理员。查看、创建或处理工单，请与工单助手单聊。",[],[button("报单格式","st:report")]);
const validCardId = (v?:string) => !!v && /^[A-Za-z0-9_@-]{1,128}$/.test(v);
const pageOf = (s: string | undefined) => {
  const n = Number(s || 1);
  if (!Number.isSafeInteger(n) || n < 1 || n > 10000) throw new ApiError(400, "页码无效");
  return n;
};
function ctx(user:RequestUser, id?:number, body:Row = {}):Ctx {
  // The shared task handlers need a Ctx, not an employee password, session or synthesized administrator.
  return {request:new Request("http://bot.internal/"), user, token:null, params:id ? {id:String(id)} : {}, query:new URLSearchParams(), body};
}
async function eligiblePerson(id: string) {
  // person_no is the operator-visible, unique identifier; names can be duplicated.
  const p = await optional("SELECT id FROM people WHERE person_no=? AND status='ACTIVE' AND person_type IN ('support','assistant')",id);
  if (!p) throw new ApiError(400, "未找到可派客服或助理，请在「可派人员」中查看人员编号");
  return Number(p.id);
}
function requireService(task:Row) {
  if (task.type !== "SERVICE_TICKET") throw new ApiError(400,"此任务需要专用表单，请在移动工作台处理");
}
async function visibleTask(actor:RequestUser, ref:Ref) {
  let task: Row;
  try { task = await getTask(ctx(actor,ref.id)); }
  catch (e) {
    // An identifier supplied by an employee must not disclose whether a colleague's task exists.
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) throw new ApiError(404,"未找到你有权查看的工单");
    throw e;
  }
  return task;
}
const ticket = (task: Row, actor: RequestUser, notice?: string): Answer =>
  ({card:taskCard(task,actor,notice),taskId:Number(task.id)});
function versionMatches(task: Row, ref: Ref) {
  return ref.version === undefined || Number(task.version) === ref.version;
}
function readRef(raw: string): Ref {
  const match = /^[#＃]?(\d{1,16})(?:[@＠](\d{1,10}))?$/.exec(raw);
  const id = Number(match?.[1]), version = match?.[2] ? Number(match[2]) : undefined;
  if (!Number.isSafeInteger(id) || id < 1 || (version !== undefined && version < 1))
    throw new ApiError(400,"工单编号格式为 #12，版本格式为 #12@3");
  return {id,version};
}
export function botDeadline(raw: string) {
  const span = /^(\d{1,4})\s*(小时|天)$/.exec(raw);
  if (span && Number(span[1]) > 0) {
    const hours = Number(span[1])*(span[2] === "天" ? 24 : 1);
    if (hours > 24*365) throw new ApiError(400,"相对截止时间不能超过一年");
    return new Date(Date.now()+hours*3600000).toISOString();
  }
  const cn = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(raw);
  // 机器人里的截止时间只有相对时长和北京时间两种写法，报错必须说这两种，
  // 不能把内部 API 的 ISO-8601 格式透出给同事。
  if (!cn) throw new ApiError(400, "截止时间格式为 24小时、2天，或北京时间 2027-03-10 18:00");
  try {
    return parseDeadline(`${cn[1]}T${cn[2]}:00+08:00`).toISOString();
  } catch {
    throw new ApiError(400, "北京时间截止时间须晚于当前时间，格式如 2027-03-10 18:00");
  }
}
// 模板引用：模板标识@版本（与 #工单编号@版本 同一记法），版本须为已发布版本。
const TEMPLATE_RE = /^([a-z][a-z0-9_]{0,39})@(\d{1,6})$/;
function templateRef(raw?: string): {templateKey?: string; templateVersion?: number} {
  if (!raw) return {};
  const match = TEMPLATE_RE.exec(raw);
  if (!match) throw new ApiError(400,"模板引用格式为 模板标识@版本，例如 printer_repair@2");
  return {templateKey:match[1], templateVersion:Number(match[2])};
}
async function create(actor: RequestUser, spec: string, source: Source): Promise<Answer> {
  requireAdmin(actor);
  const parts = spec.split(/[|｜]/).map(s=>s.trim());
  return createFromParts(actor,parts,source.messageId);
}
async function createFromParts(actor:RequestUser, parts:string[], sourceMessageId:number):Promise<Answer> {
  if (parts.length < 3 || parts.length > 6 || parts.some(s=>!s)) return {card:createGuide()};
  const [person,title,description,due="24小时",priority="普通",template] = parts;
  // 截止时间先校验：段位写错时（例如多写了一段描述），它是最先暴露错误的字段，
  // 否则会被后面的优先级校验掩盖，报成「优先级须为普通、高或紧急」而指向错误的段落。
  const deadline = botDeadline(due);
  const code = priorityCode(priority);
  if (!code) throw new ApiError(400,"优先级须为普通、高或紧急");
  const reference = templateRef(template);
  const task = await createTicket(ctx(actor,undefined,{
    assigneeId:await eligiblePerson(person), title, description, sourceMessageId, deadline, priority:code,
    ...reference,
  }));
  return ticket(task,actor,"工单已创建并分派。");
}
// Reuse the verified conversation as the source of bot scope (never trust a bot_id from a command).
const reportSql = () => "SELECT m.id,m.content,m.sender_userid,m.bot_actor_user_id,c.bot_chat_type,p.name AS sender_name FROM wecom_messages m JOIN wecom_conversations c ON c.id=m.conversation_id LEFT JOIN users u ON u.id=m.bot_actor_user_id LEFT JOIN people p ON p.id=u.person_id WHERE c.channel='WECOM_BOT' AND " + currentThreadSql() + " AND c.bot_id=(SELECT bot_id FROM wecom_conversations WHERE id=? AND channel='WECOM_BOT') AND m.direction='INBOUND' AND m.message_type='BOT_REPORT' AND m.delivery_status<>'REDACTED' AND m.content IS NOT NULL AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.source_message_id=m.id)";
function reportDetails(text: string, group: boolean) {
  const trimmed = text.trim();
  return (group ? trimmed.replace(/^@\S{1,128}\s+/,"") : trimmed).replace(/^报单[\s：:]*/,"").trim();
}
async function reportById(actor:RequestUser, source:Source, id:number) {
  requireAdmin(actor);
  const report = await optional(reportSql()+" AND m.id=?",source.conversationId,id);
  if (!report) throw new ApiError(404,"报单已分派、已清理或不属于此机器人，请刷新待派报单");
  return report;
}
async function reports(actor:RequestUser, source:Source, page:number): Promise<Answer> {
  requireAdmin(actor);
  const data = await list(reportSql()+" ORDER BY m.id LIMIT 5 OFFSET ?",source.conversationId,(page-1)*4);
  const rows = data.slice(0,4);
  const buttons = rows.map(r=>button("#"+r.id,`st:request:${r.id}`));
  if (page>1) buttons.push(button("上一页",`st:reports:${page-1}`));
  if (data.length>4) buttons.push(button("下一页",`st:reports:${page+1}`));
  if (!buttons.length) buttons.push(homeButton());
  return {card:card("待派报单", rows.length ? `第 ${page} 页 · 点击编号查看并分派。` : "本页没有待分派报单。",
    rows.map(r=>row("#"+r.id,reportDetails(String(r.content),r.bot_chat_type==="group"))),buttons)};
}
async function ownReports(actor:RequestUser, source:Source, page:number):Promise<Answer> {
  // Use the immutable internal actor ID as well as the current bot scope; Web/WeCom account rebindings never transfer a reporter's history.
  const data=await list("SELECT m.id,m.content,c.bot_chat_type,t.status FROM wecom_messages m JOIN wecom_conversations c ON c.id=m.conversation_id LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.bot_actor_user_id=? AND m.message_type='BOT_REPORT' AND m.direction='INBOUND' AND m.delivery_status<>'REDACTED' AND c.channel='WECOM_BOT' AND " + currentThreadSql() + " AND c.bot_id=(SELECT bot_id FROM wecom_conversations WHERE id=? AND channel='WECOM_BOT') ORDER BY m.id DESC LIMIT 5 OFFSET ?",actor.id,source.conversationId,(page-1)*4);
  const buttons=[homeButton()];
  if (page>1) buttons.push(button("上一页",`st:ownreports:${page-1}`));
  if (data.length>4) buttons.push(button("下一页",`st:ownreports:${page+1}`));
  return {card:card("我的报单",data.length ? `第 ${page} 页 · 按报单时间排序。列表编号是报单回执。` : "本页没有报单。",
    data.slice(0,4).map(r=>row("#"+r.id,`${r.status ? states[String(r.status)] || r.status : "待分派"} · ${reportDetails(String(r.content || ""),r.bot_chat_type==="group")}`)),buttons)};
}
async function requestDetail(actor:RequestUser, source:Source, id:number):Promise<Answer> {
  const report = await reportById(actor,source,id);
  return {card:card(`待派报单 #${id}`,reportDetails(String(report.content),report.bot_chat_type==="group"),[
    row("报单人",report.sender_name || report.sender_userid),row("来源",report.bot_chat_type==="group" ? "群聊" : "单聊"),
    row("派单格式",`派单 #${id} 人员编号 | 工单标题 | 24小时 | 普通 | 模板标识@版本`)],
    [button("可派人员","st:people:1"),button("待派报单","st:reports:1")])};
}
async function dispatchReport(actor:RequestUser, source:Source, id:number, spec:string): Promise<Answer> {
  const r = await reportById(actor,source,id);
  if (!spec) return requestDetail(actor,source,id);
  const parts=spec.split(/[|｜]/).map(s=>s.trim());
  if (parts.length<2 || parts.length>5 || parts.some(s=>!s))
    throw new ApiError(400,`请发送：派单 #${id} 人员编号 | 工单标题 | 24小时 | 普通 | 模板标识@版本（模板可选）`);
  // 描述固定取自报单原文，不接受用户自填，因此第 3 段必须是截止时间。
  // 用户若照搬「建单」格式多写一段描述，后续所有段位都会整体错位，这里提前拦下并说清正确格式。
  if (parts.length>=3 && !/^\d{1,4}\s*(小时|天)$/.test(parts[2]) && !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(parts[2]))
    throw new ApiError(400,`派单格式为：派单 #${id} 人员编号 | 工单标题 | 截止时间 | 优先级。描述取自报单原文，不要重复填写；第 3 段请写 24小时、2天或北京时间 2027-03-10 18:00`);
  // A receipt only enters this queue after its reporter was verified. Recheck before redispatch.
  const reporter = await resolveWecomUser(String(r.sender_userid));
  if (Number(reporter.id)!==Number(r.bot_actor_user_id)) throw new ApiError(409,"报单人的账号绑定已变化，请在工作台核实原始记录");
  const description = reportDetails(String(r.content),r.bot_chat_type==="group");
  try { return await createFromParts(actor,[parts[0],parts[1],description,...parts.slice(2)],id); }
  catch (err) {
    if (err instanceof DbConflictError && await optional("SELECT id FROM tasks WHERE source_message_id=? LIMIT 1",id))
      throw new ApiError(409,"这条报单已被分派，请刷新待派报单");
    throw err;
  }
}
type ListMode = "mine"|"queue"|"people";
async function listing(actor:RequestUser, mode:ListMode, page:number):Promise<Answer> {
  if (mode !== "mine") requireAdmin(actor);
  const take = 4, offset = (page-1)*take;
  if (mode === "people") {
    const people = await list("SELECT name,person_no FROM people WHERE status='ACTIVE' AND person_type IN ('support','assistant') ORDER BY person_no LIMIT ? OFFSET ?",take+1,offset);
    const nav = [homeButton(),button("建单格式","st:new")];
    if (page > 1) nav.push(button("上一页",`st:people:${page-1}`));
    if (people.length > take) nav.push(button("下一页",`st:people:${page+1}`));
    return {card:card("可派人员",`第 ${page} 页 · 使用人员编号建单或转派。`,people.slice(0,take).map(p=>row(String(p.name),p.person_no)),nav)};
  }
  const select = "SELECT id,version,title,status FROM tasks WHERE type='SERVICE_TICKET' AND ";
  const data = mode === "mine" ?
    await list(select+"assignee_id=? AND status NOT IN ('CANCELLED','STOPPED','COMPLETED') ORDER BY due_at,id LIMIT ? OFFSET ?",actor.personId,take+1,offset) :
    await list(select+"status='SUBMITTED' ORDER BY updated_at,id LIMIT ? OFFSET ?",take+1,offset);
  const rows = data.slice(0,take);
  const buttons = rows.map(t=>button("#"+t.id,taskKey("view",t)));
  if (page > 1) buttons.push(button("上一页",`st:${mode}:${page-1}`));
  if (data.length > take) buttons.push(button("下一页",`st:${mode}:${page+1}`));
  if (!buttons.length) buttons.push(homeButton());
  return {card:card(mode==="mine" ? "我的工单" : "待我审核",
    rows.length ? `第 ${page} 页 · 点击编号查看详情。` : "本页没有待处理工单。",
    rows.map(t=>row("#"+t.id,`${states[String(t.status)] ?? t.status} · ${t.title}`)),buttons)};
}
type Write = "approve"|"reject"|"submit"|"transfer";
async function change(actor:RequestUser, op:Write, ref:Ref, argument:string, prompt:boolean):Promise<Answer> {
  if (op !== "submit") requireAdmin(actor);
  const task = await visibleTask(actor,ref);
  requireService(task);
  if (op === "submit" && actor.personId !== Number(task.assignee_id)) throw new ApiError(403,"只有当前执行人可以提交处理结果");
  if (!versionMatches(task,ref)) return ticket(task,actor,"工单版本已变化。请核对最新内容后重新操作。");
  if (op === "submit" && requiresTicketForm(task)) return ticket(task,actor,"此单有必填回传字段，请打开移动工作台中的本单填写完整表单。");
  const expectedVersion = Number(task.version);
  const key = `#${task.id}@${expectedVersion}`;
  if (prompt && op !== "approve") {
    const guide = {submit:["提交处理结果",`提交 ${key} 实际处理结果`],reject:["退回工单",`退回 ${key} 具体退回原因`],
      transfer:["转派工单",`转派 ${key} 人员编号 转派原因`]}[op];
    const buttons = [button("返回详情",taskKey("view",task))];
    if (op === "transfer") buttons.push(button("可派人员","st:people:1"));
    return {taskId:ref.id,card:card(guide[0],"请将下面的指令作为新消息发送，替换示例中的备注或人员。编号后的版本可避免误改已更新的工单。",
      [row("指令",guide[1])],buttons)};
  }
  let changed: Row;
  if (op === "transfer") {
    const m = /^(\S+)\s+([\s\S]+)$/.exec(argument);
    if (!m) throw new ApiError(400,`请发送：转派 ${key} 人员编号 转派原因`);
    changed = await transferTask(ctx(actor,ref.id,{assigneeId:await eligiblePerson(m[1]),reason:required(m[2],"转派原因",500),expectedVersion}));
  } else if (op === "submit") {
    changed = await submitTask(ctx(actor,ref.id,{payload:{notes:required(argument,"处理结果",3000)},expectedVersion}));
  } else {
    const reason = op === "reject" ? required(argument,"退回原因",500) : argument.slice(0,500);
    changed = await reviewTask(ctx(actor,ref.id,{decision:op==="approve" ? "APPROVE" : "REJECT",reason,expectedVersion}));
  }
  return ticket(changed,actor,{approve:"审核已通过。",reject:"已退回给执行人补充。",submit:"处理结果已提交，等待审核。",transfer:"已转派给新的执行人。"}[op]);
}
async function cancel(actor:RequestUser, ref:Ref, confirmed:boolean):Promise<Answer> {
  requireAdmin(actor);
  const task=await visibleTask(actor,ref);
  requireService(task);
  if (!versionMatches(task,ref)) return ticket(task,actor,"工单版本已变化，请重新核对。");
  if (["COMPLETED","STOPPED","CANCELLED"].includes(String(task.status))) return ticket(task,actor,"工单已是终态，无法取消。");
  if (!confirmed) return {taskId:ref.id,card:card(`确认取消工单 #${ref.id}？`,String(task.title),[row("取消后","此工单停止流转，执行人将不能提交。")],
    [button("保留工单",taskKey("view",task)),button("确认取消",taskKey("cancel_ok",task),2)])};
  return ticket(await cancelTask(ctx(actor,ref.id,{expectedVersion:Number(task.version)})),actor,"工单已取消。");
}
async function callback(actor:RequestUser, event:BotEvent, source:Source):Promise<Answer> {
  const key = event.action_key || "";
  if (key==="st:home") return {card:helpCard(isAdmin(actor))};
  if (key==="st:report") return {card:reportCard()};
  if (key==="st:new") { requireAdmin(actor); return {card:createGuide()}; }
  const receipt = /^st:request:(\d{1,16})$/.exec(key);
  if (receipt) return requestDetail(actor,source,readRef(receipt[1]).id);
  const own = /^st:ownreports:(\d{1,5})$/.exec(key);
  if (own) return ownReports(actor,source,pageOf(own[1]));
  const toDispatch = /^st:reports:(\d{1,5})$/.exec(key);
  if (toDispatch) return reports(actor,source,pageOf(toDispatch[1]));
  const group = /^st:(mine|people|queue):(\d{1,5})$/.exec(key);
  if (group) return listing(actor,group[1] as ListMode,pageOf(group[2]));
  const item = /^st:(view|approve|reject|transfer|submit|cancel|cancel_ok):(\d{1,16}):(\d{1,10})$/.exec(key);
  if (!item) throw new ApiError(400,"这个按钮来自不兼容的卡片，请重新发送「我的工单」");
  const ref = readRef(item[2]+"@"+item[3]);
  if (item[1] === "view") return ticket(await visibleTask(actor,ref),actor);
  if (!validCardId(event.task_id)) throw new ApiError(400,"卡片标识无效，请打开最新工单详情");
  if (item[1]==="cancel" || item[1]==="cancel_ok") return cancel(actor,ref,item[1]==="cancel_ok");
  return change(actor,item[1] as Write,ref,"",true);
}
const commandOps: Record<string,Write> = {"提交":"submit","通过":"approve","退回":"reject","转派":"transfer"};
async function handle(event:BotEvent, source:Source): Promise<Answer> {
  const group = event.chat_type === "group";
  if (!group && event.actor_id !== event.chat_id) throw new ApiError(403,"会话身份不匹配");
  const text = (event.text||"").trim().replace(group ? /^@\S{1,128}\s+/ : /^$/,"").trim();
  const report = event.kind === "message" && /^报单(?:[\s：:]|$)/.test(text);
  // Never echo employee names, task titles or status into a group. A group ID identifies an audience, not a person.
  if (group && !report) return {card:groupHelp()};
  const actor = principal(await resolveWecomUser(event.actor_id));
  if (report) {
    const details = text.replace(/^报单[\s：:]*/,"").trim();
    if (!details) return {card:group ? groupHelp() : reportCard()};
    required(details,"问题描述",3000);
    const marked = await execute("UPDATE wecom_messages SET message_type='BOT_REPORT',bot_actor_user_id=? WHERE id=? AND conversation_id=? AND direction='INBOUND' AND delivery_status<>'REDACTED'",actor.id,source.messageId,source.conversationId);
    if (marked!==1) throw new ApiError(409,"报单消息已变化，请重新报单");
    // The ingress transaction archived this exact inbound message. The existing inbox-to-ticket flow is the dispatch queue.
    return {card:card("报单已登记",`回执 #${source.messageId}。管理员可从此原消息分派工单。单聊中发送「我的报单」可查看进度。${event.media_types?.length ? "附件按组织配置留存，请用文字说明处理所需信息。" : ""}`,[],
      [group ? button("报单格式","st:report") : button("我的报单","st:ownreports:1")])};
  }
  if (event.kind==="card_action") return callback(actor,event,source);
  if (event.media_types?.length || !["text","mixed","enter_chat"].includes(event.message_type.toLowerCase())) {
    return {card:card("请发送文字指令","附件按组织配置留存并限制访问。报单请发送「报单 问题描述」；工单要求的附件请在移动端工单详情上传。")};
  }
  if (/^(帮助|菜单|工单助手|help|\?)$/i.test(text) || !text) return {card:helpCard(isAdmin(actor))};
  const own=/^我的报单(?:\s+(\d{1,5}))?$/.exec(text);
  if (own) return ownReports(actor,source,pageOf(own[1]));
  const pending=/^待派报单(?:\s+(\d{1,5}))?$/.exec(text);
  if (pending) return reports(actor,source,pageOf(pending[1]));
  const assign=/^派单\s+[#＃]?(\d{1,16})(?:\s+([\s\S]+))?$/.exec(text);
  if (assign) return dispatchReport(actor,source,readRef(assign[1]).id,assign[2]||"");
  const abort=/^取消\s*([#＃]?\d+(?:[@＠]\d+)?)$/.exec(text);
  if (abort) return cancel(actor,readRef(abort[1]),false);
  const menu = /^(我的工单|待审核|可派人员)(?:\s+(\d{1,5}))?$/.exec(text);
  if (menu) return listing(actor,menu[1]==="我的工单" ? "mine" : menu[1]==="待审核" ? "queue" : "people",pageOf(menu[2]));
  const make = /^建单(?:[\s：:]+([\s\S]+))?$/.exec(text);
  if (make) return create(actor,make[1] || "",source);
  const action = /^(详情|查看|提交|通过|退回|转派)\s*([#＃]?\d+(?:[@＠]\d+)?)(?:\s+([\s\S]*))?$/.exec(text);
  if (action) {
    const ref = readRef(action[2]);
    if (action[1]==="详情" || action[1]==="查看") return ticket(await visibleTask(actor,ref),actor);
    return change(actor,commandOps[action[1]],ref,action[3]||"",!action[3]);
  }
  return {card:helpCard(isAdmin(actor))};
}

/** At-most-once dispatch is owned by ingress: only its first, durable event claim may invoke this function. */
export async function runBotEvent(event:BotEvent, source:Source): Promise<BotResult|null> {
  let reply: Answer;
  try { reply = await handle(event,source); }
  catch (err) {
    if (err instanceof ApiError && err.status < 500) reply = {card:card("工单助手提示",err.message==="企业微信身份未获授权" ? "企业微信身份未获授权。请联系管理员，将你的企业成员账号与唯一、在用的人员档案和登录账户绑定。" : err.message)};
    else if (err instanceof DbConflictError) reply = {card:card("工单已更新","请发送「我的工单」或打开最新详情，确认结果后再操作。")};
    else throw err; // Bridge marks ambiguous outcomes for reconciliation; do not repeat a possible mutation.
  }
  const update = event.kind==="card_action" && validCardId(event.task_id);
  if (update) reply.card.task_id = event.task_id;
  return {...reply, mode:update ? "update" : "reply"};
}
