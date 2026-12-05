BEGIN;

-- 服务工单回传媒体归属校验 + 流转记录。
-- 提交回传会把附件挂到工单上，而「本工单执行人」即可下载挂在工单上的附件。
-- 此前附件编号未经校验即写入，执行人可提交他人附件的编号，再凭执行人身份下载该附件。
-- 现在同一事务内逐个校验：附件须存在且未清理；非管理人员还须为本人上传，
-- 或此前已合法挂在本人负责的在办工单上（含派发给本人的内容包素材）。
-- 流转记录同步写入 task_transition，移动端与管理端据此展示退回原因和处理时间线。
CREATE OR REPLACE FUNCTION public.socialtask_ticket_change(
 tid bigint, rev integer, actor bigint, op text, args jsonb, bot_review_notice boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE t tasks; u users; recipient bigint; reason text; payload jsonb; a text; details jsonb; target bigint;
 to_state text;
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
   IF EXISTS (
     SELECT 1 FROM jsonb_array_elements_text(coalesce(args->'assets','[]'::jsonb)) AS v(id)
     LEFT JOIN attachments x ON x.id=CASE WHEN v.id ~ '^[1-9][0-9]{0,17}$' THEN v.id::bigint END
     WHERE x.id IS NULL OR x.purged_at IS NOT NULL OR (u.role NOT IN ('admin','manager') AND x.owner_user_id<>actor AND NOT EXISTS (
       SELECT 1 FROM tasks o
       LEFT JOIN ticket_material_assets m ON m.task_id=o.id AND m.attachment_id=x.id
       LEFT JOIN publish_batches b ON b.id=o.batch_id
       LEFT JOIN content_packages p ON p.id=b.content_id
       WHERE o.assignee_id=u.person_id AND o.status NOT IN ('CANCELLED','STOPPED')
         AND (m.attachment_id IS NOT NULL OR p.asset_ids_json @> to_jsonb(x.id))))
   ) THEN RETURN false; END IF;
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
 to_state:=CASE a WHEN 'SUBMIT' THEN 'SUBMITTED' WHEN 'APPROVE' THEN 'COMPLETED' WHEN 'REJECT' THEN 'REWORK'
   WHEN 'TRANSFER' THEN CASE WHEN t.status='PAUSED' THEN 'PENDING' ELSE t.status END ELSE 'CANCELLED' END;
 -- 审计明细沿用原有键名（from / to），与历史记录一致；流转记录沿用其它流转函数的键名（from_assignee / to_assignee）。
 INSERT INTO task_transition(task_id,from_status,to_status,action,actor_user_id,actor_person_id,assignee_version,reason,metadata_json)
 VALUES(tid,t.status,to_state,a,actor,u.person_id,t.assignee_version,left(coalesce(reason,''),500),
   CASE WHEN a='TRANSFER' THEN (details-'from'-'to')||jsonb_build_object('from_assignee',t.assignee_id,'to_assignee',target) ELSE details END);
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(actor,'task',tid::text,a,details);
 RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_ticket_change(bigint,integer,bigint,text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;

-- 本脚本只堵住之后的提交，不清理此前已被越权挂到工单上的附件链接。
-- 上线后的排查查询与处理步骤见 docs/migration.md 的「附件归属排查」一节。
