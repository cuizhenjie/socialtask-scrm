import {loginUrl} from "./login-return";
export type RecordRow = Record<string, unknown>;
export class ApiError extends Error { constructor(message:string,public status:number){super(message);} }
const API_PATH_CHARS = /[A-Za-z0-9/_.?&=%:+~-]/;
function safeApiPath(path:string):string {
  // 路径只允许路由安全字符；控制字符、空格或上级目录穿越在发请求前拒绝。
  const clean=path.split("").filter(c=>API_PATH_CHARS.test(c)).join("");
  const route=clean.split("?",1)[0];
  if(clean!==path || route.split("/").includes("..")) throw new Error("非法请求路径");
  return clean.replace(/^\/+/,"");
}
export async function api<T=RecordRow>(path:string,init:RequestInit = {}):Promise<T> {
  const headers = new Headers(init.headers);
  if(!(init.body instanceof FormData) && init.body && !headers.has("Content-Type")) headers.set("Content-Type","application/json");
  const result = await fetch(`/api/proxy/${safeApiPath(path)}`, {...init,headers,cache:"no-store"});
  if(!result.ok) {
    let message=`请求失败（${result.status}）`;
    try { const body=await result.json();message=body.error || body.detail || message;}catch{}
    if(result.status===401 && typeof window!=="undefined") window.location.href=loginUrl(window.location.pathname);
    throw new ApiError(message,result.status);
  }
  if(result.status===204) return {} as T;
  return await result.json() as T;
}
export function jsonPost<T>(path:string,data:unknown){return api<T>(path,{method:"POST",body:JSON.stringify(data)});}
export function jsonPatch<T>(path:string,data:unknown){return api<T>(path,{method:"PATCH",body:JSON.stringify(data)});}
export function formatDate(value:unknown) {
  if(!value) return "—";
  if(typeof value==="number"){
    const numericDate=new Date(value);
    return isNaN(numericDate.getTime())?String(value):numericDate.toLocaleString("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",timeZone:"Asia/Shanghai"});
  }
  let str=String(value);
  // JDBC Timestamp may be JSON epoch milliseconds; DATETIME strings without a zone are UTC on the API.
  if(/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d+)?$/.test(str)) str+="Z";
  const date=new Date(str);
  return isNaN(date.getTime())?str:date.toLocaleString("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",timeZone:"Asia/Shanghai"});
}
export const stateMap:Record<string,string>={PENDING:"待处理",REWORK:"需返工",PAUSED:"已暂停",SUBMITTED:"待审核",COMPLETED:"已完成",STOPPED:"已终止",CANCELLED:"已取消",ACTIVE:"正常",INACTIVE:"停用",APPROVED:"审核通过",DRAFT:"草稿",REJECTED:"已驳回",NEW:"新线索",RESPONDED:"已回复",FOLLOWUP_PENDING:"待回访",REFUSED:"拒绝联系",VERIFIED:"已核验",UNVERIFIED:"未核验",PENDING_REVIEW:"待核验",MANUAL:"人工核验",MATCHED_EXISTING:"命中既有身份",CONFLICT:"冲突待处理",MERGED:"已合并",REPLIED:"已回复",NO_REPLY:"未回复",YES:"可以继续",NO:"不再继续",HIGH_INTENT:"高意向",MEDIUM:"中等意向",LOW:"低意向",FIRST:"首轮联系",FOLLOWUP:"次日回访",BIND:"绑定账号",REBIND:"更换账号",NOT_CONFIGURED:"未配置",SENT:"平台已接受（非已读）",FAILED:"发送失败",RETRY:"重试中",SENDING:"发送中",UNKNOWN:"发送结果未知（勿重复发送）",ACCEPTED:"平台已接受（非已读）",REDACTED:"正文已清理",BREACHED:"SLA 违约",AT_RISK:"SLA 临期",ON_TRACK:"SLA 正常",MET:"已关闭",CLOCK_PAUSED:"SLA 已暂停",URGENT:"紧急",HIGH:"高优先级",NORMAL:"普通优先级",SERVICE_TICKET:"服务工单",TASK_CREATED:"任务创建",TASK_STOPPED:"任务停止",TASK_OVERDUE:"任务超时",TASK_REMINDER:"任务催办",TASK_TRANSFERRED:"任务转派",BOT_REVIEW_REQUEST:"机器人审核提醒",REVIEW_APPROVED:"工单审核通过",REVIEW_REWORK:"工单被退回，需返工",INTERNAL_BROADCAST:"内部群发",SLA_RESPONSE_WARNING:"SLA 首响临期",SLA_RESOLUTION_WARNING:"SLA 解决临期",SLA_RESPONSE_BREACH:"SLA 首响超时",SLA_RESOLUTION_BREACH:"SLA 解决超时"};
export const typeMap:Record<string,string>={PUBLISH:"作品发布",OFFICIAL_COMMENT:"官方评论",CONTACT_AUTHOR:"作者私信",CONTACT_ASSISTANT:"助理私信",FOLLOWUP:"次日回访",SERVICE_TICKET:"服务工单",ALL:"所有工单",author:"作者",creator:"素人",assistant:"官方助理",support:"授权客服"};
export const display=(name:unknown,map=stateMap)=>map[String(name)] || String(name ?? "—");
export const dateFuture=(hours=12)=>new Date(Date.now()+hours*3600000).toISOString().replace(/\.\d{3}Z$/,"Z");

export function dateInputFuture(hours=12){
  const d=new Date(Date.now()+hours*3600000);
  const pad=(n:number)=>String(n).padStart(2,"0");
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
