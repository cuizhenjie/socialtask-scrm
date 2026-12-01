-- Apply before upgrading the web service. Internal bot sessions are scoped by bot and chat type.
BEGIN;
ALTER TABLE wecom_conversations ADD COLUMN IF NOT EXISTS bot_id text, ADD COLUMN IF NOT EXISTS bot_chat_type text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_legacy_peer ON wecom_conversations(channel,peer_userid) WHERE channel <> 'WECOM_BOT';
ALTER TABLE wecom_conversations DROP CONSTRAINT IF EXISTS uq_wecom_conversation;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_bot_chat ON wecom_conversations(bot_id,bot_chat_type,peer_userid) WHERE channel='WECOM_BOT';
ALTER TABLE wecom_messages ADD COLUMN IF NOT EXISTS sender_userid text, ADD COLUMN IF NOT EXISTS bot_task_id bigint REFERENCES tasks(id) ON DELETE SET NULL;
ALTER TABLE wecom_messages ADD COLUMN IF NOT EXISTS bot_actor_user_id bigint REFERENCES users(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS bot_media_allowed boolean NOT NULL DEFAULT FALSE;
-- Small inbound originals have one retention owner: deleting the message deletes its bytes in the same transaction.
CREATE TABLE IF NOT EXISTS socialtask_bot_media (
 message_id bigint NOT NULL REFERENCES wecom_messages(id) ON DELETE CASCADE, slot smallint NOT NULL CHECK(slot BETWEEN 0 AND 2),
 filename text NOT NULL, media_bytes int NOT NULL CHECK(media_bytes BETWEEN 1 AND 4194304), digest text NOT NULL,
 payload bytea NOT NULL CHECK(octet_length(payload)=media_bytes),expires_at timestamptz NOT NULL, PRIMARY KEY(message_id,slot)
);
ALTER TABLE socialtask_bot_media ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON socialtask_bot_media FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX IF NOT EXISTS idx_socialtask_bot_media_expiry ON socialtask_bot_media(expires_at);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS bot_lease uuid, ADD COLUMN IF NOT EXISTS delivery_bot_id text;
-- Keep binary payloads and lease capabilities out of the workbench message representation.
CREATE TABLE IF NOT EXISTS socialtask_bot_outgoing (
  message_id bigint PRIMARY KEY REFERENCES wecom_messages(id) ON DELETE CASCADE,
  payload bytea, lease uuid, attempted_at timestamptz
);
ALTER TABLE socialtask_bot_outgoing ADD COLUMN IF NOT EXISTS recipient_person_id bigint REFERENCES people(id) ON DELETE SET NULL;
ALTER TABLE socialtask_bot_outgoing ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON socialtask_bot_outgoing FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX IF NOT EXISTS idx_bot_pending_msg ON wecom_messages(id) WHERE direction='OUTBOUND' AND delivery_status='PENDING';

CREATE OR REPLACE FUNCTION public.socialtask_bot_receive(
 b text, chat_kind text, peer text, sender text, k text, provider text, typ text, body text
) RETURNS TABLE(message_id bigint, conversation_id bigint) LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE p bigint; c bigint; m bigint;
BEGIN
 -- Lock the immutable provider event key before touching unread, latest time or member binding.
 PERFORM pg_advisory_xact_lock(hashtextextended(k,0));
 IF EXISTS(SELECT FROM wecom_messages WHERE msg_key=k) THEN RETURN; END IF;
 IF chat_kind='single' THEN SELECT min(id) INTO p FROM people WHERE status='ACTIVE' AND wecom_userid=sender HAVING count(*)=1; END IF;
 INSERT INTO wecom_conversations(channel,bot_id,bot_chat_type,peer_userid,person_id,unread_count)
 VALUES('WECOM_BOT',b,chat_kind,peer,p,1)
 ON CONFLICT(bot_id,bot_chat_type,peer_userid) WHERE channel='WECOM_BOT' DO UPDATE SET
 person_id=EXCLUDED.person_id,unread_count=wecom_conversations.unread_count+1,last_message_at=now() RETURNING id INTO c;
 INSERT INTO wecom_messages(conversation_id,msg_key,direction,message_type,content,provider_msgid,message_at,sender_userid)
 VALUES(c,k,'INBOUND',typ,body,provider,now(),sender) RETURNING id INTO m;
 RETURN QUERY SELECT m,c;
END; $$;

CREATE OR REPLACE FUNCTION public.socialtask_bot_queue(
 b text, thread bigint, actor bigint, k text, fingerprint text, typ text, body text, fname text, encoded text
) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE c wecom_conversations; old wecom_messages; m bigint;
BEGIN
 SELECT * INTO c FROM wecom_conversations WHERE id=thread AND channel='WECOM_BOT' AND bot_id=b FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO old FROM wecom_messages WHERE msg_key=k;
 IF FOUND THEN IF old.request_fingerprint=fingerprint THEN RETURN old.id; END IF; RETURN NULL; END IF;
 IF c.bot_chat_type='single' AND NOT EXISTS(
   SELECT FROM people WHERE wecom_userid=c.peer_userid AND status='ACTIVE' GROUP BY wecom_userid HAVING count(*)=1 AND min(id)=c.person_id
 ) THEN RETURN NULL; END IF;
 INSERT INTO wecom_messages(conversation_id,msg_key,direction,message_type,content,message_at,delivery_status,request_fingerprint,media_filename,media_bytes)
 VALUES(thread,k,'OUTBOUND',typ,body,now(),'PENDING',fingerprint,fname,octet_length(decode(encoded,'base64'))) RETURNING id INTO m;
 INSERT INTO socialtask_bot_outgoing(message_id,payload,recipient_person_id) VALUES(m,decode(encoded,'base64'),c.person_id);
 UPDATE wecom_conversations SET last_message_at=now() WHERE id=thread;
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(actor,'wecom_message',m::text,'BOT_QUEUE',jsonb_build_object('thread', thread,'type',typ));
 RETURN m;
END; $$;

CREATE OR REPLACE FUNCTION public.socialtask_bot_claim_message(b text, token uuid)
RETURNS TABLE(id bigint,peer text,typ text,body text,fname text,encoded text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE r record;
BEGIN
 FOR r IN SELECT m.id,m.message_type,m.content,m.media_filename,c.bot_chat_type,c.person_id,c.peer_userid,o.recipient_person_id FROM wecom_messages m
   JOIN wecom_conversations c ON c.id=m.conversation_id JOIN socialtask_bot_outgoing o ON o.message_id=m.id
   WHERE c.bot_id=b AND c.channel='WECOM_BOT' AND m.delivery_status='PENDING' ORDER BY m.id LIMIT 20 FOR UPDATE OF m SKIP LOCKED LOOP
   IF r.bot_chat_type='single' AND (r.recipient_person_id IS NULL OR r.person_id IS DISTINCT FROM r.recipient_person_id OR NOT EXISTS(SELECT FROM people WHERE status='ACTIVE' AND wecom_userid=r.peer_userid
      GROUP BY wecom_userid HAVING count(*)=1 AND min(people.id)=r.recipient_person_id)) THEN
     UPDATE wecom_messages m SET delivery_status='FAILED' WHERE m.id=r.id;
     UPDATE socialtask_bot_outgoing SET payload=NULL WHERE message_id=r.id;
     CONTINUE;
   END IF;
   UPDATE wecom_messages m SET delivery_status='SENDING' WHERE m.id=r.id;
   UPDATE socialtask_bot_outgoing SET lease=token,attempted_at=now() WHERE message_id=r.id;
   RETURN QUERY SELECT r.id,r.peer_userid::text,r.message_type::text,r.content,r.media_filename::text,replace(encode(o.payload,'base64'),chr(10),'')
     FROM socialtask_bot_outgoing o WHERE o.message_id=r.id;
   RETURN;
 END LOOP;
END; $$;

REVOKE ALL ON FUNCTION public.socialtask_bot_receive(text,text,text,text,text,text,text,text),
 public.socialtask_bot_queue(text,bigint,bigint,text,text,text,text,text,text),public.socialtask_bot_claim_message(text,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
-- Store the source and reserve a validated bot report on the same INSERT as the ticket.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS bot_report_id bigint REFERENCES wecom_messages(id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_bot_report ON tasks(bot_report_id) WHERE bot_report_id IS NOT NULL;

-- Create ticket, SLA, source, materials, delivery and audit together (also used by the web workbench).
CREATE OR REPLACE FUNCTION public.socialtask_create_service_ticket(actor bigint, assignee bigint, source bigint, fields jsonb, sla jsonb, assets jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE tid bigint; report bigint;
BEGIN
 PERFORM 1 FROM users WHERE id=actor AND active AND role IN ('admin','manager') FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM people WHERE id=assignee AND status='ACTIVE' AND person_type IN ('support','assistant') FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM sla_policies s WHERE s.id=(sla->>'policyId')::bigint AND s.enabled AND s.priority=fields->>'priority'
   AND s.task_type IN ('SERVICE_TICKET','ALL') AND s.updated_at=(sla->>'policyUpdatedAt')::timestamptz FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF source IS NOT NULL THEN
   SELECT CASE WHEN c.channel='WECOM_BOT' THEN m.id END INTO report
   FROM wecom_messages m JOIN wecom_conversations c ON c.id=m.conversation_id
   WHERE m.id=source AND m.direction='INBOUND' AND m.delivery_status NOT IN ('REDACTED','PROCESSING')
     AND (m.message_type<>'BOT_REPORT' OR EXISTS(
       SELECT FROM people p LEFT JOIN users u ON u.person_id=p.id WHERE p.wecom_userid=m.sender_userid
       GROUP BY p.wecom_userid HAVING count(*)=1 AND min(u.id)=m.bot_actor_user_id AND bool_and(u.active AND p.status='ACTIVE')
     )) FOR UPDATE OF m;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json,priority,reminder_interval,reminder_max,next_remind_at,source_message_id,bot_report_id,created_at)
 VALUES(fields->>'number',fields->>'title','SERVICE_TICKET',assignee,(fields->>'due')::timestamptz,fields->'payload',fields->>'priority',30,5,(fields->>'first')::timestamptz,source,report,(fields->>'started')::timestamptz)
 ON CONFLICT(bot_report_id) WHERE bot_report_id IS NOT NULL DO NOTHING RETURNING id INTO tid;
 IF tid IS NULL THEN RETURN NULL; END IF;
 INSERT INTO ticket_material_assets(task_id,attachment_id) SELECT tid,asset::bigint FROM jsonb_array_elements_text(assets) asset ON CONFLICT DO NOTHING;
 INSERT INTO task_sla(task_id,policy_id,response_due_at,resolution_due_at,calendar_snapshot,response_warning_minutes,resolution_warning_minutes,escalation_minutes)
 VALUES(tid,(sla->>'policyId')::bigint,(sla->>'responseDue')::timestamptz,(sla->>'resolutionDue')::timestamptz,sla->'calendar',(sla->>'responseWarning')::integer,(sla->>'resolutionWarning')::integer,sla->>'escalation');
 INSERT INTO notifications(event_key,person_id,task_id,event_type,details) VALUES('TASK:'||tid||':CREATE',assignee,tid,'TASK_CREATED',(fields->>'number')||'：'||(fields->>'title'));
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(actor,'task',tid::text,'CREATE',jsonb_build_object('task_no',fields->>'number','type','SERVICE_TICKET','assignee_id',assignee,'priority',fields->>'priority'));
 RETURN tid;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_create_service_ticket(bigint,bigint,bigint,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- One RPC = one transaction. PostgREST cannot retain SELECT FOR UPDATE locks across HTTP calls.
-- All callers run the shared field/template validation before passing a versioned mutation.
CREATE OR REPLACE FUNCTION public.socialtask_ticket_change(
 tid bigint, rev integer, actor bigint, op text, args jsonb, bot_review_notice boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE t tasks; u users; recipient bigint; reason text; payload jsonb; a text; details jsonb; target bigint;
BEGIN
 SELECT * INTO t FROM tasks WHERE id=tid AND type='SERVICE_TICKET' FOR UPDATE;
 IF NOT FOUND OR t.version<>rev THEN RETURN false; END IF;
 SELECT * INTO u FROM users WHERE id=actor AND active FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF op='SUBMIT' THEN
   IF u.person_id IS DISTINCT FROM t.assignee_id OR t.status NOT IN ('PENDING','REWORK') THEN RETURN false; END IF;
 ELSIF u.role NOT IN ('admin','manager') THEN RETURN false; END IF;
 IF op IN ('SUBMIT','APPROVE','REJECT') THEN
   PERFORM 1 FROM task_sla WHERE task_id=tid FOR UPDATE;
   IF EXISTS(SELECT FROM task_sla WHERE task_id=tid AND paused_at IS NOT NULL) THEN RETURN false; END IF;
 END IF;
 reason:=args->>'reason'; a:=op;
 IF op='SUBMIT' THEN
   payload:=args->'payload';
   INSERT INTO task_submissions(task_id,actor_user_id,revision,payload_json) VALUES(tid,actor,rev,payload);
   INSERT INTO ticket_material_assets(task_id,attachment_id) SELECT tid,asset::bigint FROM jsonb_array_elements_text(args->'assets') asset ON CONFLICT DO NOTHING;
   UPDATE tasks SET status='SUBMITTED',next_remind_at=NULL,version=version+1 WHERE id=tid;
   UPDATE task_sla SET response_breached_at=CASE WHEN first_response_at IS NULL AND now()>response_due_at THEN coalesce(response_breached_at,now()) ELSE response_breached_at END,first_response_at=coalesce(first_response_at,now()),next_response_escalation_at=NULL WHERE task_id=tid;
   IF bot_review_notice THEN
     SELECT x.person_id INTO recipient FROM audit_logs l JOIN users x ON x.id=l.actor_user_id JOIN people p ON p.id=x.person_id
       WHERE l.entity='task' AND l.entity_id=tid::text AND l.action='CREATE' AND x.active AND x.role IN ('admin','manager') AND p.status='ACTIVE' ORDER BY l.id LIMIT 1;
     IF recipient IS NOT NULL THEN
       INSERT INTO notifications(event_key,task_id,person_id,event_type,details) VALUES('BOT:REVIEW:'||tid||':'||rev,tid,recipient,'BOT_REVIEW_REQUEST','执行人已提交处理结果，请审核') ON CONFLICT DO NOTHING;
     END IF;
   END IF;
   details:=jsonb_build_object('revision',rev);
 ELSIF op IN ('APPROVE','REJECT') THEN
   IF t.status<>'SUBMITTED' THEN RETURN false; END IF;
   UPDATE tasks SET status=CASE WHEN op='APPROVE' THEN 'COMPLETED' ELSE 'REWORK' END,next_remind_at=CASE WHEN op='REJECT' THEN now()+interval '1 minute' ELSE NULL END,version=version+1 WHERE id=tid;
   UPDATE task_submissions SET review_status=CASE WHEN op='APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END WHERE id=(SELECT id FROM task_submissions WHERE task_id=tid ORDER BY revision DESC LIMIT 1);
   IF op='APPROVE' THEN UPDATE task_sla SET resolved_at=coalesce(resolved_at,now()),resolution_breached_at=CASE WHEN now()>resolution_due_at THEN coalesce(resolution_breached_at,now()) ELSE resolution_breached_at END,next_resolution_escalation_at=NULL WHERE task_id=tid; END IF;
   INSERT INTO notifications(event_key,task_id,person_id,event_type,details) VALUES('TASK:'||tid||':REVIEW:'||rev,tid,t.assignee_id,CASE WHEN op='APPROVE' THEN 'REVIEW_APPROVED' ELSE 'REVIEW_REWORK' END,CASE WHEN op='APPROVE' THEN '任务审核已通过' ELSE '任务被退回：'||coalesce(reason,'') END) ON CONFLICT DO NOTHING;
   details:=jsonb_build_object('reason',coalesce(reason,''));
 ELSIF op='TRANSFER' THEN
   target:=(args->>'assigneeId')::bigint;
   IF t.status NOT IN ('PENDING','REWORK','PAUSED') OR NOT EXISTS(SELECT FROM people WHERE id=target AND status='ACTIVE' AND person_type IN ('support','assistant')) THEN RETURN false; END IF;
   UPDATE tasks SET assignee_id=target,due_at=(args->>'deadline')::timestamptz,next_remind_at=now()+interval '1 minute',reminder_count=0,status=CASE WHEN status='PAUSED' THEN 'PENDING' ELSE status END,version=version+1 WHERE id=tid;
   INSERT INTO notifications(event_key,task_id,person_id,event_type,details) VALUES('TASK:'||tid||':TRANSFER:'||rev,tid,target,'TASK_TRANSFERRED','任务转派给您') ON CONFLICT DO NOTHING;
   details:=jsonb_build_object('from',t.assignee_id,'to',target,'reason',reason);
 ELSIF op='CANCEL' THEN
   IF t.status IN ('COMPLETED','CANCELLED','STOPPED') THEN RETURN false; END IF;
   UPDATE tasks SET status='CANCELLED',next_remind_at=NULL,version=version+1 WHERE id=tid;
   details:=jsonb_build_object('previous_status',t.status);
 ELSE RETURN false; END IF;
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(actor,'task',tid::text,a,details);
 RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_ticket_change(bigint,integer,bigint,text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
