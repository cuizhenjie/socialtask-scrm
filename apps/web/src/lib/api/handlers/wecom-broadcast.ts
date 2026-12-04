import { wecomMemberSql } from "../wecom-member";
import { withBotIdentity, wecomCorpId } from "../wecom-client";
import {sha256} from "../context";
import {bool,json,list,num,optional,required} from "../db";
import type {Ctx} from "../dispatch";
import {ApiError} from "../errors";
import {botEnabled,botConfigured} from "./bot-delivery";
import {outboundConfigured} from "./wecom";

function operator(ctx:Ctx) {
  if (ctx.user?.role!=="admin") throw new ApiError(403,"仅系统管理员可发送内部群发");
  if (!(botEnabled()?botConfigured():outboundConfigured())) throw new ApiError(409,"企业微信应用出站未启用");
  return ctx.user;
}

function scopeId(value:unknown) {
  if (value===null||value===undefined) return null;
  if (typeof value!=="number"||!Number.isSafeInteger(value)||value<1) throw new ApiError(400,"无效分组或标签");
  return value;
}

async function recipients(ctx:Ctx) {
  const group=scopeId(ctx.body?.groupId),tag=scopeId(ctx.body?.tagId);
  if (group===null&&tag===null) throw new ApiError(400,"须明确选择人员分组或标签");
  const rows=await list(
    "SELECT p.id,p.name,p.wecom_userid AS userid FROM people p WHERE " + wecomMemberSql("p") + " AND p.wecom_userid ~ '^[A-Za-z0-9_.@-]{1,128}$' "
      +"AND (?::bigint IS NULL OR EXISTS(SELECT FROM people_groups g WHERE g.id=? AND g.name=p.group_name)) "
      +"AND (?::bigint IS NULL OR EXISTS(SELECT FROM people_tag_links l WHERE l.person_id=p.id AND l.tag_id=?)) ORDER BY p.id LIMIT 101",
    group,group,tag,tag,
  );
  if (rows.length>100) throw new ApiError(400,"每次最多 100 位，请缩小分组和标签范围");
  const members=rows.map(row=>({id:num(row.id),name:String(row.name),userid:String(row.userid)}));
  if(new Set(members.map(m=>m.userid.toLowerCase())).size!==members.length) throw new ApiError(409,"接收范围存在重复企微绑定，请先核对人员档案");
  return {group,tag,members,selection:sha256(json([wecomCorpId(),group,tag,members.map(({id,userid})=>[id,userid])]))};
}

export function previewInternalBroadcast(ctx:Ctx) {
  return botEnabled() ? withBotIdentity(() => preview(ctx)) : preview(ctx);
}
async function preview(ctx:Ctx) {
  operator(ctx);
  const {members,selection}=await recipients(ctx);
  return {selection,recipients:members.map(({id,name})=>({id,name}))};
}

export function queueInternalBroadcast(ctx:Ctx) {
  return botEnabled() ? withBotIdentity(() => queue(ctx)) : queue(ctx);
}
async function queue(ctx:Ctx) {
  const user=operator(ctx);
  if (ctx.body?.confirmed!==true) throw new ApiError(400,"须先预览并确认接收范围");
  const requestId=ctx.body?.requestId;
  if (typeof requestId!=="string"||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)) throw new ApiError(400,"请求标识无效");
  const content=required(ctx.body.content,"内部消息",800).trim();
  if (!content||Buffer.byteLength(content,"utf8")>2048) throw new ApiError(400,"内部消息须为 1–2048 UTF-8 字节");
  const {group,tag,members,selection}=await recipients(ctx);
  if (!members.length||ctx.body.selection!==selection) throw new ApiError(409,"接收范围为空或已变化，请重新预览");
  const fingerprint=sha256(json([selection,content]));
  const queued=await optional(
    "SELECT * FROM public.socialtask_queue_wecom_broadcast_scoped(?,?,?::uuid,?,?::bigint,?::bigint,?,?::jsonb)",
    wecomCorpId(),user.id,requestId,fingerprint,group,tag,content,json(members.map(({id,userid})=>({id,userid}))),
  );
  if (!queued) throw new ApiError(409,"接收范围或请求内容已变化，请重新预览");
  return {queued:num(queued.queued),replayed:bool(queued.replayed),requestId};
}
