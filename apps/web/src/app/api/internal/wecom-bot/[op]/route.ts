import { withWecomApp } from "@/lib/api/wecom-app-config";
import { withBotIdentity, wecomCorpId } from "@/lib/api/wecom-client";
import { createHash, timingSafeEqual } from "node:crypto";
import { ApiError, errorResponse, jsonResponse } from "@/lib/api/errors";
import { execute, optional, type Row } from "@/lib/api/db";
import { botEventKey } from "@/lib/api/wecom-member";
import { permitBotMedia, saveBotMedia } from "@/lib/api/handlers/bot-media";
import { botId, botConfigured, claimBotDelivery, ackBotDelivery, recordBotHeartbeat } from "@/lib/api/handlers/bot-delivery";
import { runBotEvent, type BotEvent } from "@/lib/api/handlers/bot-engine";

export const runtime = "nodejs";
const digest = (s:string) => createHash("sha256").update(s).digest();
async function readBounded(request:Request,max=32*1024):Promise<Row>{
  const reader=request.body?.getReader();
  if(!reader || Number(request.headers.get("content-length"))>max)throw new ApiError(413,"请求为空或过大");
  const chunks:Uint8Array[]=[]; let n=0;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;
      n+=value.byteLength;if(n>max){void reader.cancel().catch(()=>{});throw new ApiError(413,"请求过大");}chunks.push(value);}
  } finally {reader.releaseLock();}
  const obj:unknown=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if(!obj||typeof obj!=="object"||Array.isArray(obj))throw new ApiError(400,"请求格式错误");
  return obj as Row;
}
function field(v:unknown,n:number):v is string{
  return typeof v==="string" && v.length>0 && v.length<=n && !/[\u0000-\u001f\u007f]/.test(v);
}
function validate(raw:Row):BotEvent{
  if (!field(raw.event_id,160) || !field(raw.actor_id,128) || !field(raw.chat_id,128) || [raw.actor_id,raw.chat_id].some(v=>v.toLowerCase()==="@all") ||
    !field(raw.message_type,32) || !["single","group"].includes(String(raw.chat_type)) ||
    (raw.chat_type==="single" && raw.chat_id!==raw.actor_id) || !["message","card_action"].includes(String(raw.kind)) ||
    (raw.text!==undefined && (typeof raw.text!=="string" || raw.text.includes("\0") || raw.text.length>4000)) ||
    (raw.media_types!==undefined && (!Array.isArray(raw.media_types) || raw.media_types.length>20 || !raw.media_types.every(t=>["image","voice","video","file"].includes(String(t))))) ||
    (raw.kind==="card_action" && (!field(raw.action_key,1024) || !field(raw.task_id,128)))) throw new ApiError(400,"机器人事件字段无效");
  return raw as BotEvent;
}
async function onEvent(raw:Row){
  const event=validate(raw),bot=botId(),key=botEventKey(bot,event.event_id);
  const content=event.kind==="card_action" ? "[工单卡片操作]" : event.text || ("[机器人媒体或事件："+event.message_type+"]");
  const row=await optional("SELECT * FROM public.socialtask_bot_receive_scoped(?,?,?,?,?,?,?,?,?)",wecomCorpId(),bot,event.chat_type,event.chat_id,event.actor_id,key,event.event_id,event.kind==="card_action"?"CARD_ACTION":(["text","image","file","mixed","video","voice","enter_chat"].includes(event.message_type)?event.message_type.toUpperCase():"OTHER"),content);
  if(!row)return {}; // Concurrent replay or previously accepted; never repeat a business action.
  const messageId=Number(row.message_id);
  try{
    const result=await runBotEvent(event,{messageId,conversationId:Number(row.conversation_id)});
    const media=event.kind==="message" && await permitBotMedia(messageId,event.actor_id,event.media_types);
    if (result) {
      await execute("UPDATE wecom_messages SET bot_task_id=?,card_payload=?::jsonb WHERE id=? AND delivery_status<>'REDACTED'",
        result.taskId ?? null, JSON.stringify(result.card), messageId);
    }
    return {...(result?{mode:result.mode,card:result.card}:{}),...(media?{accept_media:true}:{})};
  }catch(e){
    const business=e instanceof ApiError && e.status<500;
    // Do not echo SQL, credential errors, payload or upstream infrastructure details into chat.
    const msg=business && event.chat_type==="single"?(e as ApiError).message:"请在工作台核对处理记录后再继续。";
    const card={card_type:"text_notice",...(event.task_id?{task_id:event.task_id}:{}),main_title:{title:business?"操作未执行":"处理结果待核对",desc:msg}};
    await execute("UPDATE wecom_messages SET delivery_status=?,card_payload=?::jsonb WHERE id=? AND delivery_status<>'REDACTED'",
      business?"REJECTED":"UNKNOWN",JSON.stringify(card),messageId);
    return {mode:event.kind==="card_action"?"update":"reply",card};
  }
}
export async function POST(request:Request,{params}:{params:Promise<{op:string}>}){
  if(!botConfigured())return jsonResponse({error:"机器人桥接未启用"},503);
  if(!timingSafeEqual(digest(request.headers.get("authorization")||""),digest("Bearer "+process.env.WECOM_BOT_BRIDGE_SECRET)) || request.headers.get("x-wecom-bot-id")!==botId())return jsonResponse({error:"未授权"},401);
  try{
    return await withWecomApp(() => withBotIdentity(async () => {
      if (!botConfigured()) return jsonResponse({error:"当前企业与机器人部署配置不一致"},503);
      const {op}=await params, raw=await readBounded(request,op==="media"?Math.ceil(4*1024*1024/3)*4+1024:32*1024);
      if(op==="media")return jsonResponse(await saveBotMedia(raw));
      if(op==="event")return jsonResponse(await onEvent(raw));
      if(op==="claim")return jsonResponse(await claimBotDelivery());
      if(op==="ack")return jsonResponse(await ackBotDelivery(raw));
      if(op==="heartbeat")return jsonResponse(await recordBotHeartbeat(raw));
      return jsonResponse({error:"接口不存在"},404);
    }));
  }catch(e){return errorResponse(e);}
}
