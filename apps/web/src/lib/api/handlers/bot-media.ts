import {createHash} from "node:crypto";
import {execute,list,one,optional,type Row} from "../db";
import {ApiError} from "../errors";
import {resolveWecomUser} from "./auth";
import {botId} from "./bot-delivery";
import {botEventKey,currentThreadSql} from "../wecom-member";

export function botMediaRetentionDays(): number {
  for (const raw of [process.env.WECOM_BOT_MEDIA_RETENTION_DAYS, process.env.WECOM_RETENTION_DAYS]) {
    if (raw && raw.trim() !== "") {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 1 && n <= 3650) return n;
    }
  }
  return 90;
}

const MAX_BYTES=4*1024*1024;
const enabled=()=>!!process.env.WECOM_BOT_MEDIA_HOSTS?.trim();
const fmt:Record<string,string>={image:"img",video:"mp4",file:"bin"};
// Only the authenticated bridge can request storage. A provider ID, by itself, grants no access.
export async function permitBotMedia(messageId:number,sender:string,types:string[]|undefined){
  if(!enabled() || !types?.some(t=>Object.hasOwn(fmt,t)))return false;
  let user:Row;
  try{user=await resolveWecomUser(sender);}catch(e){if(e instanceof ApiError && e.status===403)return false;throw e;}
  return (await execute("UPDATE wecom_messages SET bot_actor_user_id=coalesce(bot_actor_user_id,?),bot_media_allowed=TRUE WHERE id=? AND (bot_actor_user_id IS NULL OR bot_actor_user_id=?) AND delivery_status<>'REDACTED'",user.id,messageId,user.id))===1;
}
export async function saveBotMedia(raw:Row){
  const index=raw.index,type=String(raw.type),data=raw.content_base64;
  if(!enabled())throw new ApiError(409,"机器人原件留存未启用");
  if(typeof raw.event_id!=="string" || raw.event_id.length>160 || !Number.isInteger(index) || Number(index)<0 || Number(index)>2 || !Object.hasOwn(fmt,type) ||
     typeof data!=="string" || !data.length || data.length>Math.ceil(MAX_BYTES/3)*4)throw new ApiError(400,"原件参数无效");
  const key=botEventKey(botId(),raw.event_id);
  const m=await optional("SELECT m.id,m.sender_userid,m.bot_actor_user_id FROM wecom_messages m JOIN wecom_conversations c ON c.id=m.conversation_id WHERE " + currentThreadSql() + " AND m.msg_key=? AND m.bot_media_allowed AND m.message_at>now()-interval '10 minutes' AND m.direction='INBOUND' AND m.delivery_status<>'REDACTED'",key);
  if(!m)throw new ApiError(404,"原件接收凭据已失效");
  const u=await resolveWecomUser(String(m.sender_userid));
  if(Number(u.id)!==Number(m.bot_actor_user_id))throw new ApiError(403,"成员绑定已变更");
  const bytes=Buffer.from(data,"base64");
  if(!bytes.length || bytes.length>MAX_BYTES || bytes.toString("base64")!==data)throw new ApiError(400,"原件编码或长度无效");
  // No user-controlled filename or browser inline preview. Unknown formats remain binary downloads.
  const ext=bytes.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex"))?"png":
    bytes[0]===255&&bytes[1]===216?"jpg":bytes.subarray(0,5).toString()==="%PDF-"?"pdf":
    bytes.subarray(4,8).toString()==="ftyp"?"mp4":"bin";
  const digest=createHash("sha256").update(bytes).digest("hex");
  // Bot originals keep their own retention: they are inbound media, independent of the
  // application-message retention that also drives wecom_messages redaction in ops.ts.
  const days=botMediaRetentionDays();
  const record=await optional("INSERT INTO socialtask_bot_media(message_id,slot,filename,media_bytes,digest,payload,expires_at) SELECT m.id,?,?,?,?,decode(?,'base64'),now()+?*interval '1 day' FROM wecom_messages m WHERE m.id=? AND m.bot_actor_user_id=? AND m.bot_media_allowed AND m.delivery_status<>'REDACTED' ON CONFLICT(message_id,slot) DO UPDATE SET digest=EXCLUDED.digest WHERE socialtask_bot_media.digest=EXCLUDED.digest RETURNING slot",
    index,`bot-${m.id}-${Number(index)+1}.${ext}`,bytes.length,digest,data,days,m.id,u.id);
  if(!record)throw new ApiError(409,"原件编号已绑定其他内容或原消息已清理");
  return {stored:true,index};
}
export function listBotMedia(threadId:number):Promise<Row[]>{
  return list("SELECT a.message_id,a.slot,a.filename,a.media_bytes FROM socialtask_bot_media a JOIN (SELECT id,delivery_status FROM wecom_messages WHERE conversation_id=? ORDER BY id DESC LIMIT 200) m ON m.id=a.message_id WHERE a.expires_at>now() AND m.delivery_status<>'REDACTED' ORDER BY a.message_id,a.slot",threadId);
}
// Caller authenticates an administrator; fetch only one bounded item.
export async function readBotMedia(messageId:number,slot:number):Promise<Response>{
  const r=await one("SELECT a.filename,encode(a.payload,'base64') AS data FROM socialtask_bot_media a JOIN wecom_messages m ON m.id=a.message_id WHERE m.id=? AND a.slot=? AND a.expires_at>now() AND m.delivery_status<>'REDACTED'",messageId,slot);
  return new Response(Uint8Array.from(Buffer.from(String(r.data),"base64")),{headers:{"Content-Type":"application/octet-stream","Content-Disposition":`attachment; filename="${r.filename}"`,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
