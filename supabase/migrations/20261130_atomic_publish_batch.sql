-- Install before deploying the app that creates batches through this function.
-- One database statement/transaction for batch, tasks, SLA, outbox and audit.
CREATE OR REPLACE FUNCTION public.socialtask_publish_batch(
  p_actor bigint, p_content bigint, p_title text, p_due timestamptz, p_started timestamptz,
  p_next timestamptz, p_interval integer, p_max integer, p_priority text,
  p_assignees jsonb, p_sla jsonb
)
RETURNS TABLE(id bigint, task_count integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch bigint;
  v_task bigint;
  v_assignee record;
  v_expected integer := jsonb_array_length(p_assignees);
  v_people integer := 0;
BEGIN
  -- Lock mutable references before writing and check again in this transaction.
  PERFORM 1 FROM content_packages c WHERE c.id=p_content AND c.review_status='APPROVED' FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  FOR v_assignee IN
    SELECT person.id
    FROM people person JOIN jsonb_to_recordset(p_assignees) wanted(person_id bigint)
      ON wanted.person_id=person.id
    WHERE person.status='ACTIVE' AND person.person_type IN ('creator','author')
    ORDER BY person.id FOR SHARE OF person
  LOOP
    v_people := v_people + 1;
  END LOOP;
  IF v_expected IS NULL OR v_expected NOT BETWEEN 1 AND 500 OR v_people<>v_expected THEN RETURN; END IF;

  PERFORM 1 FROM sla_policies policy
  WHERE policy.id=(p_sla->>'policyId')::bigint AND policy.enabled
    AND policy.priority=p_priority AND policy.task_type IN ('PUBLISH','ALL')
    AND policy.updated_at=(p_sla->>'policyUpdatedAt')::timestamptz FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO publish_batches(title,content_id,deadline_at,created_by)
  VALUES(p_title,p_content,p_due,p_actor) RETURNING publish_batches.id INTO v_batch;

  FOR v_assignee IN SELECT * FROM jsonb_to_recordset(p_assignees) AS people(person_id bigint,task_no text)
  LOOP
    INSERT INTO tasks(task_no,title,type,priority,assignee_id,batch_id,due_at,payload_json,reminder_interval,reminder_max,next_remind_at,created_at)
    VALUES(v_assignee.task_no,p_title,'PUBLISH',p_priority,v_assignee.person_id,v_batch,p_due,
      jsonb_build_object('content_id',p_content),p_interval,p_max,p_next,p_started)
    RETURNING tasks.id INTO v_task;
    INSERT INTO task_sla(task_id,policy_id,response_due_at,resolution_due_at,calendar_snapshot,response_warning_minutes,resolution_warning_minutes,escalation_minutes)
    VALUES(v_task,(p_sla->>'policyId')::bigint,(p_sla->>'responseDue')::timestamptz,(p_sla->>'resolutionDue')::timestamptz,
      p_sla->'calendar',(p_sla->>'responseWarning')::integer,(p_sla->>'resolutionWarning')::integer,p_sla->>'escalation');
    INSERT INTO notifications(event_key,task_id,person_id,event_type,details)
    VALUES('TASK:'||v_task||':CREATE',v_task,v_assignee.person_id,'TASK_CREATED',v_assignee.task_no||'：'||p_title);
    INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
    VALUES(p_actor,'task',v_task::text,'CREATE',jsonb_build_object('task_no',v_assignee.task_no,'type','PUBLISH',
      'assignee_id',v_assignee.person_id,'priority',p_priority));
  END LOOP;

  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
  VALUES(p_actor,'publish_batch',v_batch::text,'CREATE',jsonb_build_object('count',v_expected));
  RETURN QUERY SELECT v_batch,v_expected;
END;
$$;
-- Only called by the existing service-role api_query gateway, whose definer owns the tables.
REVOKE ALL ON FUNCTION public.socialtask_publish_batch(bigint,bigint,text,timestamptz,timestamptz,timestamptz,integer,integer,text,jsonb,jsonb)
FROM PUBLIC, anon, authenticated, service_role;
