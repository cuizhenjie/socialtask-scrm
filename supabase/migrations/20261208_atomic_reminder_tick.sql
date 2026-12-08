-- Keep task selection, reminder counters, in-app history and the notification outbox
-- in one PostgreSQL transaction. The existing scheduler delivers the outbox separately.
BEGIN;

CREATE OR REPLACE FUNCTION public.socialtask_remind_due()
RETURNS TABLE(reminded integer, new_overdue integer)
LANGUAGE sql
SET search_path = public, pg_temp
AS $$
  WITH due AS MATERIALIZED (
    SELECT t.id,
      t.due_at < now() AND t.overdue_at IS NULL AS mark_overdue,
      coalesce(t.next_remind_at <= now() AND t.reminder_count >= 0 AND t.reminder_count < t.reminder_max, false) AS send_reminder
    FROM tasks t
    WHERE t.status IN ('PENDING','REWORK')
      AND ((t.due_at < now() AND t.overdue_at IS NULL)
           OR (t.next_remind_at <= now() AND t.reminder_count >= 0 AND t.reminder_count < t.reminder_max))
    ORDER BY t.due_at,t.id LIMIT 100 FOR UPDATE OF t SKIP LOCKED
  ), applied AS (
    UPDATE tasks t SET
      overdue_at = CASE WHEN due.mark_overdue THEN now() ELSE t.overdue_at END,
      reminder_count = t.reminder_count + due.send_reminder::integer,
      next_remind_at = CASE
        WHEN NOT due.send_reminder THEN t.next_remind_at
        WHEN t.reminder_count + 1 >= t.reminder_max THEN NULL
        ELSE now() + make_interval(mins => coalesce(nullif(t.reminder_interval,0),60))
      END
    FROM due WHERE t.id=due.id
    RETURNING t.id,t.assignee_id,t.assignee_version,t.reminder_count,t.reminder_max,due.mark_overdue,due.send_reminder
  ), events AS (
    SELECT a.id,a.assignee_id,a.assignee_version,a.reminder_count,a.send_reminder,e.kind,e.state,e.details,
       'TASK:'||a.id||':A'||a.assignee_version||':'||e.suffix AS event_key
    FROM applied a
    CROSS JOIN LATERAL (VALUES
      (a.mark_overdue,'OVERDUE','TASK_OVERDUE','PENDING','任务已超时'),
      (a.send_reminder,'REMIND:'||a.reminder_count,'TASK_REMINDER','PENDING','第'||a.reminder_count||'次催办，请打开任务处理'),
      (a.send_reminder AND a.reminder_count>=a.reminder_max,'LIMIT','ADMIN_ESCALATION','WORKBENCH','任务已达到催办上限，需要管理员人工处理')
    ) e(active,suffix,kind,state,details)
    WHERE e.active
  ), outbox AS (
    INSERT INTO notifications(event_key,task_id,person_id,event_type,details,state)
    SELECT event_key,id,CASE WHEN kind<>'ADMIN_ESCALATION' THEN assignee_id END,kind,details,state FROM events
    ON CONFLICT (event_key) DO NOTHING
  ), history AS (
    INSERT INTO reminder_history(task_id,assignee_id,assignee_version,reminder_no,event_key)
    SELECT id,assignee_id,assignee_version,reminder_count,event_key FROM events WHERE kind='TASK_REMINDER'
    ON CONFLICT (event_key) DO NOTHING
  )
  SELECT count(*) FILTER (WHERE send_reminder)::integer, count(*) FILTER (WHERE mark_overdue)::integer
  FROM applied;
$$;

-- Leave the existing SECURITY DEFINER gateway as the only app-facing entry.
REVOKE ALL ON FUNCTION public.socialtask_remind_due() FROM PUBLIC,anon,authenticated,service_role;
-- Process up to 200 state changes and up to 200 escalations in the same
-- transaction. SKIP LOCKED lets current user actions win rather than waiting.
CREATE OR REPLACE FUNCTION public.socialtask_sla_tick(p_deliver boolean)
RETURNS TABLE(response_breaches integer, resolution_breaches integer, warnings integer, escalations integer)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  candidate record;
  tick_at timestamptz := statement_timestamp();
  steps text[];
  warn_response boolean;
  warn_resolution boolean;
  breach_response boolean;
  breach_resolution boolean;
  escalate_response boolean;
  escalate_resolution boolean;
  recipient bigint;
BEGIN
  response_breaches := 0;
  resolution_breaches := 0;
  warnings := 0;
  escalations := 0;
  FOR candidate IN
    SELECT s.*,t.assignee_id
      FROM task_sla s JOIN tasks t ON t.id=s.task_id
     WHERE s.paused_at IS NULL AND t.status NOT IN ('CANCELLED','STOPPED','COMPLETED')
       AND (
         (s.first_response_at IS NULL AND (
           (s.response_breached_at IS NULL AND s.response_due_at<tick_at) OR
           (s.response_warned_at IS NULL AND s.response_warning_minutes>0 AND s.response_due_at>tick_at
             AND s.response_due_at<=tick_at+make_interval(mins => s.response_warning_minutes))))
         OR
         (s.resolved_at IS NULL AND (
           (s.resolution_breached_at IS NULL AND s.resolution_due_at<tick_at) OR
           (s.resolution_warned_at IS NULL AND s.resolution_warning_minutes>0 AND s.resolution_due_at>tick_at
             AND s.resolution_due_at<=tick_at+make_interval(mins => s.resolution_warning_minutes))))
       )
     ORDER BY t.id LIMIT 200 FOR UPDATE OF t,s SKIP LOCKED
  LOOP
    warn_response := candidate.first_response_at IS NULL AND candidate.response_warned_at IS NULL
      AND candidate.response_warning_minutes>0 AND candidate.response_due_at>tick_at
      AND candidate.response_due_at<=tick_at+make_interval(mins => candidate.response_warning_minutes);
    warn_resolution := candidate.resolved_at IS NULL AND candidate.resolution_warned_at IS NULL
      AND candidate.resolution_warning_minutes>0 AND candidate.resolution_due_at>tick_at
      AND candidate.resolution_due_at<=tick_at+make_interval(mins => candidate.resolution_warning_minutes);
    breach_response := candidate.first_response_at IS NULL AND candidate.response_breached_at IS NULL AND candidate.response_due_at<tick_at;
    breach_resolution := candidate.resolved_at IS NULL AND candidate.resolution_breached_at IS NULL AND candidate.resolution_due_at<tick_at;

    steps := regexp_split_to_array(btrim(candidate.escalation_minutes),'[,[:space:]，]+');
    recipient := CASE WHEN p_deliver THEN candidate.assignee_id END;
    UPDATE task_sla s SET
      response_warned_at=CASE WHEN warn_response THEN tick_at ELSE s.response_warned_at END,
      resolution_warned_at=CASE WHEN warn_resolution THEN tick_at ELSE s.resolution_warned_at END,
      response_breached_at=CASE WHEN breach_response THEN tick_at ELSE s.response_breached_at END,
      resolution_breached_at=CASE WHEN breach_resolution THEN tick_at ELSE s.resolution_breached_at END,
      next_response_escalation_at=CASE WHEN breach_response THEN s.response_due_at+make_interval(mins => nullif(steps[1],'')::integer) ELSE s.next_response_escalation_at END,
      next_resolution_escalation_at=CASE WHEN breach_resolution THEN s.resolution_due_at+make_interval(mins => nullif(steps[1],'')::integer) ELSE s.next_resolution_escalation_at END
    WHERE s.task_id=candidate.task_id;
    INSERT INTO notifications(event_key,task_id,person_id,event_type,state,details)
      SELECT 'TASK:'||candidate.task_id||':SLA:'||e.suffix, candidate.task_id,recipient,e.kind,
             CASE WHEN recipient IS NULL THEN 'WORKBENCH' ELSE 'PENDING' END,e.details
        FROM (VALUES
          (warn_response,'RESPONSE:WARN','SLA_RESPONSE_WARNING','首次响应 SLA 即将到期，请关注执行进度'),
          (warn_resolution,'RESOLUTION:WARN','SLA_RESOLUTION_WARNING','解决 SLA 即将到期，请关注处理进度'),
          (breach_response,'RESPONSE','SLA_RESPONSE_BREACH','工单首次响应超过 SLA，请检查处理人及任务状态'),
          (breach_resolution,'RESOLUTION','SLA_RESOLUTION_BREACH','工单解决时间超过 SLA，请管理员升级或转派')
        ) e(active,suffix,kind,details)
       WHERE e.active ON CONFLICT (event_key) DO NOTHING;
    warnings := warnings + warn_response::integer + warn_resolution::integer;
    response_breaches := response_breaches + breach_response::integer;
    resolution_breaches := resolution_breaches + breach_resolution::integer;
  END LOOP;

  FOR candidate IN
    SELECT s.*
      FROM task_sla s JOIN tasks t ON t.id=s.task_id
     WHERE s.paused_at IS NULL AND t.status NOT IN ('CANCELLED','STOPPED','COMPLETED')
       AND ((s.first_response_at IS NULL AND s.next_response_escalation_at<=tick_at)
         OR (s.resolved_at IS NULL AND s.next_resolution_escalation_at<=tick_at))
     ORDER BY t.id LIMIT 200 FOR UPDATE OF t,s SKIP LOCKED
  LOOP
    escalate_response := candidate.first_response_at IS NULL AND coalesce(candidate.next_response_escalation_at<=tick_at,false);
    escalate_resolution := candidate.resolved_at IS NULL AND coalesce(candidate.next_resolution_escalation_at<=tick_at,false);
    steps := regexp_split_to_array(btrim(candidate.escalation_minutes),'[,[:space:]，]+');
    UPDATE task_sla s SET
      response_escalation_level=s.response_escalation_level+escalate_response::integer,
      resolution_escalation_level=s.resolution_escalation_level+escalate_resolution::integer,
      next_response_escalation_at=CASE WHEN escalate_response THEN s.response_due_at+make_interval(mins => nullif(steps[s.response_escalation_level+2],'')::integer) ELSE s.next_response_escalation_at END,
      next_resolution_escalation_at=CASE WHEN escalate_resolution THEN s.resolution_due_at+make_interval(mins => nullif(steps[s.resolution_escalation_level+2],'')::integer) ELSE s.next_resolution_escalation_at END
    WHERE s.task_id=candidate.task_id;
    INSERT INTO notifications(event_key,task_id,event_type,state,details)
      SELECT 'TASK:'||candidate.task_id||':SLA:'||e.stage||':LEVEL:'||e.level,
             candidate.task_id,'SLA_'||e.stage||'_ESCALATION','WORKBENCH',
             e.label||' SLA 第 '||e.level||' 级升级，请管理人员人工处理'
        FROM (VALUES
          (escalate_response,'RESPONSE','首次响应',candidate.response_escalation_level+1),
          (escalate_resolution,'RESOLUTION','解决',candidate.resolution_escalation_level+1)
        ) e(active,stage,label,level)
       WHERE e.active ON CONFLICT (event_key) DO NOTHING;
    escalations := escalations + escalate_response::integer + escalate_resolution::integer;
  END LOOP;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.socialtask_sla_tick(boolean) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
