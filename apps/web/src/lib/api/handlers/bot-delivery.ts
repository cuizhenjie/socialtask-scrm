import { deploymentCorpMatches } from "../wecom-app-config";
import { currentThreadSql,wecomMemberSql } from "../wecom-member";
import { appCorpId, withBotIdentity, wecomCorpId } from "../wecom-client";
import { randomUUID } from "node:crypto";
import { sha256, type RequestUser, requireAdmin } from "../context";
import { execute, one, optional, str, type Row } from "../db";
import { ApiError } from "../errors";
import { digestCard, notificationCard } from "./bot-engine-cards";
import { beginNoticeTransport, recoverExpiredNoticeClaims, stageNoticeCard } from "../notice-card";
import { resolveWecomUser } from "./auth";
import { outboundConfigured } from "./wecom";

export const botEnabled = () => process.env.WECOM_BOT_ENABLED === "true" && deploymentCorpMatches();
export const botId = () => (process.env.WECOM_BOT_ID || "").trim();
export const botConfigured = () => botEnabled() && !!botId() && (process.env.WECOM_BOT_BRIDGE_SECRET || "").length >= 32;

// Card delivery is opt-in per task type. Unset or empty keeps the historical
// behaviour (service tickets only); ALL or * enables every task type.
const DEFAULT_CARD_TASK_TYPES = ["SERVICE_TICKET"];
export function botCardTaskTypes(): Set<string> {
  const raw = (process.env.WECOM_BOT_CARD_TASK_TYPES ?? "").trim();
  if (!raw) return new Set(DEFAULT_CARD_TASK_TYPES);
  const types = raw.split(",").map((value) => value.trim().toUpperCase()).filter(Boolean);
  return new Set(types.includes("ALL") || types.includes("*") ? ["ALL"] : types);
}
function cardEnabled(type: unknown): boolean {
  const types = botCardTaskTypes();
  return types.has("ALL") || types.has(String(type ?? "").toUpperCase());
}

/** Record one worker heartbeat so the workbench can tell configured from actually online. */
export async function recordBotHeartbeat(raw: Row) {
  const workerId = str(raw.worker_id) ?? "";
  if (!/^[A-Za-z0-9_.:@-]{1,128}$/.test(workerId)) throw new ApiError(400, "心跳字段无效");
  const connected = raw.connected === true;
  const claimed = raw.claimed === true;
  const error = typeof raw.error === "string"
    ? raw.error.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200)
    : "";
  await execute(
    "INSERT INTO socialtask_bot_worker_status(bot_id,worker_id,connected,last_seen_at,last_claim_at,last_error) VALUES(?,?,?,now(),CASE WHEN ? THEN now() END,?) " +
      "ON CONFLICT(bot_id) DO UPDATE SET worker_id=EXCLUDED.worker_id,connected=EXCLUDED.connected,last_seen_at=now()," +
      "last_claim_at=CASE WHEN ? THEN now() ELSE socialtask_bot_worker_status.last_claim_at END," +
      "last_error=COALESCE(NULLIF(EXCLUDED.last_error,''),socialtask_bot_worker_status.last_error)",
    botId(),
    workerId,
    connected,
    claimed,
    error,
    claimed,
  );
  return { ok: true };
}

// Recipient routing facts, kept apart so the two claimers select complementary rows:
// bot-servable = the member opened a bot single chat; app-servable = the member is active,
// bound to a unique wecom_userid and not deactivated locally.
export const botServableSql = () => withBotIdentity(() => "EXISTS(SELECT 1 FROM people p JOIN wecom_conversations c ON c.channel='WECOM_BOT' AND c.bot_id=? AND c.bot_chat_type='single' AND c.person_id=p.id AND c.peer_userid=p.wecom_userid WHERE p.id=n.person_id AND " + currentThreadSql() + " AND " + wecomMemberSql("p") + ")");
export const appServableSql = () => "EXISTS(SELECT 1 FROM people p WHERE p.id=n.person_id AND " + wecomMemberSql("p", appCorpId()) +
  " AND NOT EXISTS(SELECT 1 FROM people q WHERE " + wecomMemberSql("q", appCorpId()) + " AND q.wecom_userid=p.wecom_userid AND q.id<>p.id)" +
  " AND NOT EXISTS(SELECT 1 FROM users u WHERE u.person_id=p.id AND NOT u.active))";
// With an application fallback the bot only claims what it can deliver or must stop; the
// remaining rows stay PENDING for the application channel.
const NOTICE_CLAIM = "UPDATE notifications SET state='SENDING',wecom_preparing=true,bot_lease=?::uuid,delivery_bot_id=?,send_attempts=send_attempts+1,attempted_at=now() WHERE id=(SELECT id FROM notifications WHERE state='PENDING' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *";
const noticeClaimRouted = () => "UPDATE notifications SET state='SENDING',wecom_preparing=true,bot_lease=?::uuid,delivery_bot_id=?,send_attempts=send_attempts+1,attempted_at=now() WHERE id=(SELECT n.id FROM notifications n WHERE n.state='PENDING' AND ("+botServableSql()+" OR NOT "+appServableSql()+") ORDER BY n.id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *";
const NOT_CONFIGURED = "UPDATE notifications SET state='NOT_CONFIGURED',wecom_preparing=false,bot_lease=NULL,last_error='机器人未建立已绑定成员的单聊，或接收范围已变化' WHERE id=? AND state='SENDING' AND wecom_preparing AND bot_lease=?::uuid";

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
  const receipt=await one("SELECT public.socialtask_bot_queue_scoped(?,?,?,?,?,?,?,?,?,?) AS id",wecomCorpId(),botId(),threadId,actor.id,key,fingerprint,type,content,upload?.filename??null,encoded);
  if (!receipt.id) throw new ApiError(409,"会话或成员绑定已变更，或请求编号已用于其他内容");
  return one("SELECT id,conversation_id,direction,message_type,content,message_at,delivery_status,media_filename,media_bytes FROM wecom_messages WHERE id=?",receipt.id);
}

async function claimMessage(token:string) {
  const row=await optional("SELECT * FROM public.socialtask_bot_claim_message_scoped(?,?,?::uuid)",wecomCorpId(),botId(),token);
  if (!row) return null;
  const head={id:`m:${row.id}`,lease_token:token,chat_id:row.peer};
  return row.encoded ? {...head,attachment:{filename:row.fname,type:String(row.typ).toLowerCase(),content_base64:row.encoded}} : {...head,text:row.body};
}
async function claimNotice(token:string) {
  // Re-evaluate recipient eligibility at dispatch, including the original broadcast snapshot.
  const appReady=outboundConfigured();
  for(let i=0;i<16;i++){
    const n=appReady
      ? await optional(noticeClaimRouted(),token,botId(),botId())
      : await optional(NOTICE_CLAIM,token,botId());
    if(!n)return null;
    // The member row and the bot conversation are read separately: a missing single chat is a
    // routing gap, a stopped member or a broken binding is a deliberate stop.
    const p=await optional("SELECT p.status,p.wecom_userid, " + wecomMemberSql("p") + " AS available," + wecomMemberSql("p", appCorpId()) + " AS app_available,EXISTS(SELECT 1 FROM people q WHERE " + wecomMemberSql("q") + " AND q.wecom_userid=p.wecom_userid AND q.id<>p.id) AS conflicting,EXISTS(SELECT 1 FROM users u WHERE u.person_id=p.id AND NOT u.active) AS deactivated FROM people p WHERE p.id=?",n.person_id);
    const userid=p?str(p.wecom_userid):null;
    const chat=userid?await optional("SELECT c.id FROM wecom_conversations c WHERE c.channel='WECOM_BOT' AND c.bot_id=? AND c.bot_chat_type='single' AND c.person_id=? AND c.peer_userid=? AND " + currentThreadSql(),botId(),n.person_id,userid):null;
    if(!p||!p.available||(n.wecom_target_corp_id!=null&&n.wecom_target_corp_id!==wecomCorpId())||!userid||p.conflicting||p.deactivated){
      await execute(NOT_CONFIGURED,n.id,token);
      continue;
    }
    if(!chat){
      // Routing gap: the member never opened a single chat with this bot. Hand the notice back
      // to the application channel instead of stranding it; without that channel it stays stopped.
      if(appReady && p.app_available){
        await execute(
          "UPDATE notifications SET state=CASE WHEN deleted_task_id IS NULL THEN 'PENDING' ELSE 'CANCELLED' END," +
          "wecom_preparing=false,bot_lease=NULL,delivery_bot_id=NULL,send_attempts=GREATEST(send_attempts-1,0),attempted_at=NULL WHERE id=? AND bot_lease=?::uuid AND state='SENDING'",
          n.id,token,
        );
        continue;
      }
      await execute(NOT_CONFIGURED,n.id,token);
      continue;
    }
    const broadcast=n.event_type==="INTERNAL_BROADCAST";
    const task=n.task_id ? await optional("SELECT t.id,t.version,t.title,t.task_no,t.status,t.type,t.assignee_id,t.due_at,p.name AS assignee_name FROM tasks t JOIN people p ON p.id=t.assignee_id WHERE t.id=?",n.task_id) : null;
    if(n.task_id && !task){
      await execute("UPDATE notifications SET state='CANCELLED',wecom_preparing=false,bot_lease=NULL WHERE id=? AND bot_lease=?::uuid AND state='SENDING'",n.id,token);
      continue;
    }
    let recipientStillAuthorized = !task || Number(task.assignee_id)===Number(n.person_id);
    if (n.event_type==="BOT_REVIEW_REQUEST") {
      recipientStillAuthorized = !!task && task.status==="SUBMITTED" && !!(await optional(
        "SELECT u.id FROM users u JOIN audit_logs a ON a.actor_user_id=u.id WHERE u.person_id=? AND u.active AND u.role IN ('admin','manager') AND a.entity='task' AND a.entity_id=? AND a.action='CREATE' LIMIT 1",
        n.person_id,String(task.id)));
    }
    if (task?.type==="SERVICE_TICKET" && recipientStillAuthorized) {
      try {
        const user=await resolveWecomUser(userid as string);
        recipientStillAuthorized=Number(user.person_id)===Number(n.person_id);
      } catch(error) {
        if (!(error instanceof ApiError) || error.status!==403) throw error;
        recipientStillAuthorized=false;
      }
    }
    if (n.event_type==="DAILY_DIGEST_ADMIN") {
      recipientStillAuthorized = !!(await optional(
        "SELECT 1 FROM users u WHERE u.person_id=? AND u.active=TRUE AND LOWER(u.role) IN ('admin','manager') LIMIT 1",
        n.person_id,
      ));
    }
    if((broadcast && userid!==n.wecom_target_userid) || !recipientStillAuthorized){
      await execute(NOT_CONFIGURED,n.id,token);
      continue;
    }
    const head={id:`n:${n.id}`,lease_token:token,chat_id:userid};
    let card;
    if(n.event_type==="DAILY_DIGEST")card=digestCard("每日待办汇总",String(n.details),false);
    else if(n.event_type==="DAILY_DIGEST_ADMIN")card=digestCard("管理员每日待办汇总",String(n.details),true);
    else if(task && cardEnabled(task.type))card=notificationCard(task,"SocialTask 任务通知",String(n.details));
    if(card && await stageNoticeCard(n,userid,token,card)!=="READY")continue;
    if(!await beginNoticeTransport(n,token))continue;
    return card ? {...head,card} : {...head,text:String(n.details || "SocialTask 内部通知")};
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
  await recoverExpiredNoticeClaims("all");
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
  const ok=match[1]==="n" ? await optional("UPDATE notifications SET state=?,last_error=?,sent_at=CASE WHEN ?='SENT' THEN coalesce(sent_at,now()) ELSE NULL END WHERE id=? AND delivery_bot_id=? AND bot_lease=?::uuid AND NOT wecom_preparing AND (state='SENDING' OR state=?) RETURNING id",status,note,status,id,botId(),token,status)
    : await optional("UPDATE wecom_messages m SET delivery_status=? FROM socialtask_bot_outgoing o,wecom_conversations c WHERE m.id=? AND o.message_id=m.id AND c.id=m.conversation_id AND c.bot_id=? AND o.lease=?::uuid AND (m.delivery_status='SENDING' OR m.delivery_status=?) RETURNING m.id",status,id,botId(),token,status);
  if(!ok)throw new ApiError(409,"回执租约或状态不匹配");
  if(match[1]==="m")await execute("UPDATE socialtask_bot_outgoing SET payload=NULL WHERE message_id=? AND lease=?::uuid",id,token);
  return {ok:true};
}
