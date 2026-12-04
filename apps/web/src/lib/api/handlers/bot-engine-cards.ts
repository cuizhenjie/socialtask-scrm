import { appSetting } from "../wecom-app-config";
import { randomUUID } from "node:crypto";
import { isAdmin, type RequestUser } from "../context";
import { object, type Row } from "../db";
import { priorityLabel } from "./sla";

type Button = { text: string; key: string; style?: number };
type Line = { keyname: string; value: string; type?:1; url?:string };
export type BotCard = Record<string, unknown>;
export const states: Record<string,string> = {
  PENDING:"待处理", REWORK:"需返工", SUBMITTED:"待审核", COMPLETED:"已完成", CANCELLED:"已取消", STOPPED:"已终止", PAUSED:"已暂停",
};

function clip(value: unknown, max: number): string {
  const chars = Array.from(String(value ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim());
  return chars.length <= max ? chars.join("") : chars.slice(0, max-1).join("") + "…";
}
export const button = (text: string, key: string, style = 1): Button => ({text:clip(text,10), key, style});
export const row = (key: string, value: unknown): Line => ({keyname:clip(key,10),value:clip(value,52)});
export const homeButton = () => button("使用帮助","st:home");
export function taskKey(op: string, task: Row) { return `st:${op}:${task.id}:${task.version}`; }
export function card(title: string, desc: string, lines: Line[] = [], buttons: Button[] = [homeButton()]): BotCard {
  return {
    card_type:"button_interaction", task_id:"st_"+randomUUID().replaceAll("-",""),
    source:{desc:"SocialTask · 工单助手"}, main_title:{title:clip(title,44),desc:clip(desc,230)},
    ...(lines.length ? {horizontal_content_list:lines.slice(0,6)} : {}), button_list:buttons.slice(0,6),
  };
}
function publicMobileAction(path: string) {
  try {
    const base = new URL(appSetting("APP_PUBLIC_URL") || "");
    if (base.protocol !== "https:" || base.username || base.password) return {};
    return {card_action:{type:1,url:new URL(path, base.origin).href}};
  } catch { return {}; }
}
function mobileAction(taskId: unknown) {
  if (!Number.isSafeInteger(Number(taskId)) || Number(taskId) <= 0) return {};
  return publicMobileAction("/m/tasks/"+taskId);
}
function time(raw: unknown) {
  const date = new Date(String(raw));
  return Number.isFinite(date.getTime()) ? date.toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false,
    year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}) : "";
}
export function helpCard(admin: boolean): BotCard {
  return card("工单助手", "点按钮浏览，或直接发送下列命令。工单编号可用列表中的 #数字。",
    [row("报单","报单 打印机一直卡纸"),row("查看","详情 #12"),row("提交结果","提交 #12 已更换滚轮并测试"),
      ...(admin ? [row("派发","建单 客服编号 | 标题 | 描述 | 24小时 | 高 | 模板@版本"),row("转派","转派 #12 客服编号 需要现场支持"),row("审核","通过 #12 或 退回 #12 请补充处理记录")] : [])],
    [button("我的工单","st:mine:1"),button("我的报单","st:ownreports:1"),...(admin ? [button("待派报单","st:reports:1"),button("待审核","st:queue:1"),button("可派人员","st:people:1"),button("建单格式","st:new")] : [button("报单格式","st:report")])]);
}
export function reportCard() {
  return card("提交报单","发送「报单 问题描述」。请说明现象、影响和期望处理时间。管理员将在消息工作台确认后分派；回执编号用于查找原消息。");
}
export function createGuide() {
  return card("发送建单指令","建单 人员编号 | 标题 | 描述 | 截止时间 | 优先级 | 模板标识@版本",
    [row("示例","建单 KF01 | 打印机卡纸 | 请到前台检修 | 24小时 | 高"),
     row("模板示例","建单 KF01 | 打印机 | 检修 | 24小时 | 高 | printer_repair@2"),
     row("截止时间","24小时、2天，或北京时间 2027-03-10 18:00"),
     row("可选项","省略截止时间、优先级时，默认为24小时、普通；模板为第6段，版本须为已发布版本。")],
    [button("可派人员","st:people:1"), homeButton()]);
}
export function requiresTicketForm(task:Row):boolean {
  const snapshot = object(task.payload_json).template_snapshot as {template?:{fields?:unknown}} | undefined;
  const fields = snapshot?.template?.fields;
  return Array.isArray(fields) && fields.some(f => f?.phase==="RESPONSE" && f?.required===true);
}
export function taskCard(task: Row, actor: RequestUser, notice?: string) {
  const status = String(task.status), owner = Number(task.assignee_id) === actor.personId;
  const admin = isAdmin(actor), service = task.type === "SERVICE_TICKET";
  const buttons: Button[] = [];
  const form = service && requiresTicketForm(task);
  const mobile = mobileAction(task.id);
  if (service && owner && ["PENDING","REWORK"].includes(status)) buttons.push(button(form ? "查看表单说明" : "提交结果",taskKey("submit",task)));
  if (service && admin && status === "SUBMITTED") buttons.push(button("审核通过",taskKey("approve",task)), button("退回补充",taskKey("reject",task),2));
  if (service && admin && ["PENDING","REWORK","PAUSED"].includes(status)) buttons.push(button("转派工单",taskKey("transfer",task)));
  if (service && admin && !["COMPLETED","STOPPED","CANCELLED"].includes(status)) buttons.push(button("取消工单",taskKey("cancel",task),2));
  buttons.push(button("刷新详情",taskKey("view",task)),button("我的工单","st:mine:1"));
  const payload = object(task.payload_json), sla = task.sla as Row | null;
  const last = (task.submissions as Row[] | undefined)?.[0];
  const notes = last ? object(last.payload_json).notes : "";
  const desc = [notice,form && "本单有必填回传字段，请在移动端工单详情中填写。",task.title,payload.description && `说明：${payload.description}`].filter(Boolean).join("\n");
  return {
    ...card(`#${task.id} · ${states[status] ?? status}`, desc,
      [row("工单编号",task.task_no),row("执行人",task.assignee_name),row("优先级",priorityLabel(String(task.priority))),
       row("截止·北京时间",time(task.due_at)),...((form || !service) && mobile.card_action ? [{...row("移动工作台","打开详情，填写表单或上传附件"),type:1 as const,url:mobile.card_action.url}] : []),...(notes ? [row("最近提交",notes)] : []),
       ...(sla?.paused_at ? [row("SLA","已暂停")] : sla?.resolution_due_at ? [row("SLA解决期限",time(sla.resolution_due_at))] : [])],
      buttons), ...mobile,
  };
}
/** Proactive cards never grant permission. The read button resolves the current actor when clicked. */
export function notificationCard(task: Row, title: string, detail?: string): BotCard {
  return {
    ...card(title, [task.title,detail].filter(Boolean).join("\n"), [
      row("任务",`#${task.id} · ${task.task_no ?? ""}`),row("状态",states[String(task.status)] ?? task.status),
      ...(task.due_at ? [row("截止·北京时间",time(task.due_at))] : []),
    ],[button("查看详情",taskKey("view",task))]), ...mobileAction(task.id),
  };
}
export function digestCard(title: string, details: string, admin: boolean): BotCard {
  const buttons = admin
    ? [button("待审核", "st:queue:1"), button("待派报单", "st:reports:1"), button("我的工单", "st:mine:1")]
    : [button("我的工单", "st:mine:1"), button("我的报单", "st:ownreports:1"), homeButton()];
  return {
    ...card(title, details, [], buttons),
    ...publicMobileAction("/m"),
  };
}
