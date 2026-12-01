import { randomUUID } from "node:crypto";
import { sha256, type RequestUser, requireAdmin } from "../context";
import { execute, one, optional, str, type Row } from "../db";
import { ApiError } from "../errors";
import { notificationCard } from "./bot-engine-cards";
import { resolveWecomUser } from "./auth";

export const botEnabled = () => process.env.WECOM_BOT_ENABLED === "true";
export const botId = () => (process.env.WECOM_BOT_ID || "").trim();
export const botConfigured = () => botEnabled() && !!botId() && (process.env.WECOM_BOT_BRIDGE_SECRET || "").length >= 32;

type Upload = {filename:string;type:string;bytes:Buffer};
export async function enqueueBotMessage(actor:RequestUser,threadId:number,requestId:string,content:string,upload?:Upload|null):Promise<Row> {
  requireAdmin(actor);
  if (!botConfigured()) throw new ApiError(409,"智能机器人未完成配置");
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requestId)) throw new ApiError(400,"请求编号须为 UUID");
  if (upload && (!["image","file","video","voice"].includes(upload.type.toLowerCase()) || upload.bytes.length>4*1024*1024)) throw new ApiError(400,"机器人附件类型不支持或超过 4 MiB");
  if (!upload && (!content.trim() || Buffer.byteLength(content)>2048)) throw new ApiError(400,"文本须为 1–2048 UTF-8 字节");
  const key=sha256(`BOT_OUT:${actor.id}:${threadId}:${requestId.toLowerCase()}`);
  const type=upload?.type.toUpperCase()||"TEXT", encoded=upload?.bytes.toString("base64")??null;
  const fingerprint=sha256(JSON.stringify([type,content,upload?.filename,encoded?sha256(encoded):null]));
  const receipt=await one("SELECT public.socialtask_bot_queue(?,?,?,?,?,?,?,?,?) AS id",botId(),threadId,actor.id,key,fingerprint,type,content,upload?.filename??null,encoded);
  if (!receipt.id) throw new ApiError(409,"会话或成员绑定已变更，或请求编号已用于其他内容");
  return one("SELECT id,conversation_id,direction,message_type,content,message_at,delivery_status,media_filename,media_bytes FROM wecom_messages WHERE id=?",receipt.id);
}

async function claimMessage(token:string) {
  const row=await optional("SELECT * FROM public.socialtask_bot_claim_message(?,?::uuid)",botId(),token);
  if (!row) return null;
  const head={id:`m:${row.id}`,lease_token:token,chat_id:row.peer};
  return row.encoded ? {...head,attachment:{filename:row.fname,type:String(row.typ).toLowerCase(),content_base64:row.encoded}} : {...head,text:row.body};
}
async function claimNotice(token:string) {
  // Re-evaluate recipient eligibility at dispatch, including the original broadcast snapshot.
  for(let i=0;i<16;i++){
    const n=await optional("UPDATE notifications SET state='SENDING',bot_lease=?::uuid,delivery_bot_id=?,send_attempts=send_attempts+1,attempted_at=now() WHERE id=(SELECT id FROM notifications WHERE state='PENDING' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *",token,botId());
    if(!n)return null;
    const p=await optional("SELECT p.wecom_userid FROM people p JOIN wecom_conversations c ON c.channel='WECOM_BOT' AND c.bot_id=? AND c.bot_chat_type='single' AND c.person_id=p.id AND c.peer_userid=p.wecom_userid WHERE p.status='ACTIVE' AND p.id=? AND NOT EXISTS(SELECT 1 FROM people q WHERE q.status='ACTIVE' AND q.wecom_userid=p.wecom_userid AND q.id<>p.id)",botId(),n.person_id);
    const broadcast=n.event_type==="INTERNAL_BROADCAST";
    const task=n.task_id ? await optional("SELECT t.id,t.version,t.title,t.task_no,t.status,t.type,t.assignee_id,t.due_at,p.name AS assignee_name FROM tasks t JOIN people p ON p.id=t.assignee_id WHERE t.id=?",n.task_id) : null;
    let recipientStillAuthorized = !task || Number(task.assignee_id)===Number(n.person_id);
    if (n.event_type==="BOT_REVIEW_REQUEST") {
      recipientStillAuthorized = !!task && task.status==="SUBMITTED" && !!(await optional(
        "SELECT u.id FROM users u JOIN audit_logs a ON a.actor_user_id=u.id WHERE u.person_id=? AND u.active AND u.role IN ('admin','manager') AND a.entity='task' AND a.entity_id=? AND a.action='CREATE' LIMIT 1",
        n.person_id,String(task.id)));
    }
    if (p && task?.type==="SERVICE_TICKET" && recipientStillAuthorized) {
      try {
        const user=await resolveWecomUser(String(p.wecom_userid));
        recipientStillAuthorized=Number(user.person_id)===Number(n.person_id);
      } catch(error) {
        if (!(error instanceof ApiError) || error.status!==403) throw error;
        recipientStillAuthorized=false;
      }
    }
    if(!p || (broadcast && p.wecom_userid!==n.wecom_target_userid) || !recipientStillAuthorized){
      await execute("UPDATE notifications SET state='NOT_CONFIGURED',bot_lease=NULL,last_error='机器人未建立已绑定成员的单聊，或接收范围已变化' WHERE id=? AND bot_lease=?::uuid",n.id,token);
      continue;
    }
    const head={id:`n:${n.id}`,lease_token:token,chat_id:p.wecom_userid};
    if(task && task.type==="SERVICE_TICKET")return {...head,card:notificationCard(task,"SocialTask 工单通知",String(n.details))};
    return {...head,text:String(n.details || "SocialTask 内部通知")};
  }
  return null;
}

let nextCleanup=0, preferMessages=true;
export async function claimBotDelivery() {
  // Once an external send may have occurred, never recycle a lease into PENDING.
  if (Date.now()>=nextCleanup){
    nextCleanup=Date.now()+60_000;
  await execute("UPDATE wecom_messages m SET delivery_status='UNKNOWN' FROM socialtask_bot_outgoing o WHERE o.message_id=m.id AND m.delivery_status='SENDING' AND o.attempted_at < now()-interval '5 minutes'");
  await execute("UPDATE socialtask_bot_outgoing o SET payload=NULL FROM wecom_messages m WHERE m.id=o.message_id AND o.payload IS NOT NULL AND m.delivery_status IN ('UNKNOWN','FAILED','SENT','REDACTED')");
  await execute("UPDATE notifications SET state='UNKNOWN',last_error='发送结果未知，请人工核对' WHERE state='SENDING' AND attempted_at<now()-interval '5 minutes'");
  }
  const token=randomUUID();
  // Alternate priority to avoid starving replies or reminders when either queue is busy.
  preferMessages=!preferMessages;
  const sources=preferMessages?[claimMessage,claimNotice]:[claimNotice,claimMessage];
  return {delivery:await sources[0](token) ?? await sources[1](token)};
}

export async function ackBotDelivery(raw:Row) {
  const match=typeof raw.id==="string" && /^([nm]):([1-9][0-9]{0,14})$/.exec(raw.id);
  const token=str(raw.lease_token)??"", status=str(raw.status);
  if(!match || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(token) || !status || !["SENT","FAILED","UNKNOWN"].includes(status)) throw new ApiError(400,"投递回执无效");
  const id=Number(match[2]), note=status==="FAILED"?"企微明确拒绝或发送前校验失败":status==="UNKNOWN"?"发送结果未知，请人工核对":null;
  const ok=match[1]==="n" ? await optional("UPDATE notifications SET state=?,last_error=?,sent_at=CASE WHEN ?='SENT' THEN coalesce(sent_at,now()) ELSE NULL END WHERE id=? AND delivery_bot_id=? AND bot_lease=?::uuid AND (state='SENDING' OR state=?) RETURNING id",status,note,status,id,botId(),token,status)
    : await optional("UPDATE wecom_messages m SET delivery_status=? FROM socialtask_bot_outgoing o,wecom_conversations c WHERE m.id=? AND o.message_id=m.id AND c.id=m.conversation_id AND c.bot_id=? AND o.lease=?::uuid AND (m.delivery_status='SENDING' OR m.delivery_status=?) RETURNING m.id",status,id,botId(),token,status);
  if(!ok)throw new ApiError(409,"回执租约或状态不匹配");
  if(match[1]==="m")await execute("UPDATE socialtask_bot_outgoing SET payload=NULL WHERE message_id=? AND lease=?::uuid",id,token);
  return {ok:true};
}
