BEGIN;

-- Published works and customer contact evidence have their own retention lifecycle.
ALTER TABLE works ALTER COLUMN task_id DROP NOT NULL;
ALTER TABLE contact_attempts ALTER COLUMN task_id DROP NOT NULL;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_task_id bigint;

CREATE OR REPLACE FUNCTION public.socialtask_delete_task(
  p_task bigint, p_actor bigint, p_expected_version integer
)
RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  target tasks%ROWTYPE;
  task_round contact_rounds%ROWTYPE;
  round_owner bigint;
BEGIN
  PERFORM 1 FROM users WHERE id = p_actor AND active AND role IN ('admin', 'manager') FOR SHARE;
  IF NOT FOUND THEN RETURN 'FORBIDDEN'; END IF;

  -- Customer merges lock customers before moving tasks and rounds. If a merge finished
  -- during a lock wait, pin the task's new owner before locking the task.
  LOOP
    SELECT c.id INTO round_owner FROM customers c JOIN tasks t ON t.customer_id = c.id
      WHERE t.id = p_task AND t.round_id IS NOT NULL FOR KEY SHARE OF c;
    EXIT WHEN round_owner IS NULL OR EXISTS (SELECT 1 FROM tasks WHERE id = p_task AND customer_id = round_owner);
  END LOOP;

  SELECT * INTO target FROM tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF p_expected_version IS NOT NULL AND p_expected_version <> target.version THEN RETURN 'VERSION'; END IF;

  IF target.round_id IS NOT NULL THEN
    -- Serialize sibling deletions, including tasks brought together by a customer merge.
    SELECT * INTO task_round FROM contact_rounds
      WHERE id = target.round_id
        AND ((round_no = 1 AND target.type IN ('CONTACT_AUTHOR', 'CONTACT_ASSISTANT'))
          OR (round_no = 2 AND target.type = 'FOLLOWUP'))
      FOR UPDATE;
  END IF;

  UPDATE works SET task_id = NULL WHERE task_id = p_task;
  UPDATE contact_attempts SET task_id = NULL WHERE task_id = p_task;

  -- Serialize with both delivery claimers. A claimed delivery can still receive its final receipt.
  PERFORM id FROM notifications WHERE task_id = p_task ORDER BY id FOR UPDATE;
  UPDATE notifications SET deleted_task_id = p_task, task_id = NULL
    WHERE task_id = p_task AND state IN ('SENDING', 'SENT', 'UNKNOWN');
  DELETE FROM notifications WHERE task_id = p_task;

  DELETE FROM ticket_material_assets WHERE task_id = p_task;
  DELETE FROM task_sla WHERE task_id = p_task;
  DELETE FROM task_submissions WHERE task_id = p_task;
  DELETE FROM tasks WHERE id = p_task;

  IF task_round.status = 'ACTIVE' AND NOT EXISTS (SELECT 1 FROM tasks WHERE round_id = task_round.id) THEN
    -- A mistaken first dispatch with no contact history can be issued again.
    IF task_round.round_no = 1
       AND NOT EXISTS (SELECT 1 FROM contact_attempts WHERE round_id = task_round.id)
       AND NOT EXISTS (SELECT 1 FROM contact_rounds WHERE customer_id = task_round.customer_id AND round_no > 1)
       AND NOT EXISTS (SELECT 1 FROM customers WHERE id = task_round.customer_id AND (do_not_contact OR status IN ('RESPONDED', 'REFUSED', 'MERGED'))) THEN
      DELETE FROM contact_rounds WHERE id = task_round.id;
    ELSE
      -- Keep evidence and completed dispatch history out of the scheduler's active queue.
      UPDATE contact_rounds SET status = 'CANCELLED' WHERE id = task_round.id;
      IF task_round.round_no = 2 THEN
        UPDATE customers SET status = 'NO_REPLY'
          WHERE id = task_round.customer_id AND status = 'FOLLOWUP_PENDING';
      END IF;
    END IF;
  END IF;

  INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, before_json)
  VALUES (p_actor, 'task', p_task::text, 'DELETE', jsonb_build_object(
    'task_no', target.task_no, 'type', target.type, 'status', target.status,
    'assignee_id', target.assignee_id, 'version', target.version
  ));
  RETURN 'OK';
END;
$$;

-- Customer merges can move both the contact round and its owner on an existing task.
CREATE OR REPLACE FUNCTION public.socialtask_version_task_customer_change() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tasks_version_customer_change ON public.tasks;
CREATE TRIGGER trg_tasks_version_customer_change BEFORE UPDATE OF customer_id, round_id ON public.tasks
FOR EACH ROW WHEN (OLD.version = NEW.version AND
  (OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.round_id IS DISTINCT FROM NEW.round_id))
EXECUTE FUNCTION public.socialtask_version_task_customer_change();

REVOKE ALL ON FUNCTION public.socialtask_version_task_customer_change() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.socialtask_delete_task(bigint,bigint,integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- A manual first round has two recipients. An automatic second round selects a support
-- recipient after checking the current first round and its latest contact evidence.
CREATE OR REPLACE FUNCTION public.socialtask_dispatch_contact_round(
  p_customer bigint, p_actor bigint, p_source_round bigint, p_due timestamptz, p_max_active integer, p_jobs jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  first_dispatch boolean := p_source_round IS NULL;
  round_number integer := CASE WHEN first_dispatch THEN 1 ELSE 2 END;
  customer customers%ROWTYPE;
  person people%ROWTYPE;
  policy sla_policies%ROWTYPE;
  candidate record;
  sources_eligible boolean;
  recipient bigint;
  support_person bigint;
  job jsonb;
  sla jsonb;
  round_id_new bigint;
  task_id_new bigint;
  task_ids bigint[] := '{}';
BEGIN
  IF first_dispatch THEN
    PERFORM 1 FROM users WHERE id = p_actor AND active AND role IN ('admin', 'manager') FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
    IF jsonb_array_length(p_jobs) IS DISTINCT FROM 2
       OR p_jobs->0->>'type' IS DISTINCT FROM 'CONTACT_AUTHOR'
       OR p_jobs->1->>'type' IS DISTINCT FROM 'CONTACT_ASSISTANT' THEN
      RAISE EXCEPTION 'Invalid first contact task specifications';
    END IF;
  ELSIF p_actor IS NOT NULL OR p_max_active IS NULL OR p_max_active < 1
        OR jsonb_array_length(p_jobs) IS DISTINCT FROM 1 OR p_jobs->0->>'type' IS DISTINCT FROM 'FOLLOWUP' THEN
    RAISE EXCEPTION 'Invalid follow-up task specifications';
  END IF;

  SELECT * INTO customer FROM customers WHERE id = p_customer FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', CASE WHEN first_dispatch THEN 'NOT_FOUND' ELSE 'SKIP' END); END IF;
  IF NOT customer.contact_allowed OR customer.do_not_contact OR length(btrim(coalesce(customer.consent_basis, ''))) < 4
     OR customer.status IN ('REFUSED', 'MERGED') THEN
    RETURN jsonb_build_object('code', CASE WHEN first_dispatch THEN 'CONSENT' ELSE 'SKIP' END);
  END IF;
  IF customer.status = 'RESPONDED' THEN
    RETURN jsonb_build_object('code', CASE WHEN first_dispatch THEN 'RESPONDED' ELSE 'SKIP' END);
  END IF;
  IF EXISTS (SELECT 1 FROM contact_rounds r WHERE r.customer_id = p_customer AND r.round_no = round_number) THEN
    RETURN jsonb_build_object('code', CASE WHEN first_dispatch THEN 'EXISTS' ELSE 'SKIP' END);
  END IF;

  IF NOT first_dispatch THEN
    IF customer.status NOT IN ('NEW', 'NO_REPLY') THEN RETURN jsonb_build_object('code', 'SKIP'); END IF;
    PERFORM 1 FROM contact_rounds r WHERE r.id = p_source_round AND r.customer_id = p_customer
      AND r.round_no = 1 AND r.status = 'ACTIVE' FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('code', 'SKIP'); END IF;

    SELECT count(*) = 2 AND count(DISTINCT t.type) = 2 AND bool_and(t.status = 'COMPLETED'
        AND (t.updated_at AT TIME ZONE 'Asia/Shanghai')::date < (now() AT TIME ZONE 'Asia/Shanghai')::date
        AND t.reply IS NOT DISTINCT FROM 'NO_REPLY')
    INTO sources_eligible
    FROM (
      SELECT source.type, source.status, source.updated_at,
        (SELECT a.reply_status FROM contact_attempts a WHERE a.task_id = source.id AND a.round_id = p_source_round
           ORDER BY a.attempt_no DESC LIMIT 1) AS reply
      FROM tasks source WHERE source.round_id = p_source_round AND source.customer_id = p_customer
        AND source.type IN ('CONTACT_AUTHOR', 'CONTACT_ASSISTANT')
      ORDER BY source.id FOR SHARE OF source
    ) t;
    IF sources_eligible IS NOT TRUE THEN RETURN jsonb_build_object('code', 'SKIP'); END IF;

    FOR candidate IN
      SELECT p.id FROM people p
      CROSS JOIN LATERAL (SELECT count(*) AS active FROM tasks t
        WHERE t.assignee_id = p.id AND t.status IN ('PENDING', 'REWORK')) workload
      WHERE p.person_type = 'support' AND p.group_name = '第三组' AND p.status = 'ACTIVE'
        AND p.wecom_userid IS NOT NULL AND p.wecom_userid <> '' AND workload.active < p_max_active
        AND EXISTS (SELECT 1 FROM social_accounts a WHERE a.person_id = p.id AND a.platform = 'douyin' AND a.status = 'ACTIVE')
      ORDER BY workload.active, p.id FOR UPDATE OF p SKIP LOCKED
    LOOP
      PERFORM 1 FROM social_accounts a WHERE a.person_id = candidate.id AND a.platform = 'douyin' AND a.status = 'ACTIVE'
        ORDER BY a.id LIMIT 1 FOR SHARE;
      IF FOUND AND (SELECT count(*) FROM tasks WHERE assignee_id = candidate.id AND status IN ('PENDING', 'REWORK')) < p_max_active THEN
        support_person := candidate.id;
        EXIT;
      END IF;
    END LOOP;
    IF support_person IS NULL THEN RETURN jsonb_build_object('code', 'NO_STAFF'); END IF;
  END IF;

  FOR job IN SELECT value FROM jsonb_array_elements(p_jobs) LOOP
    IF first_dispatch THEN
      SELECT * INTO person FROM people WHERE id = (job->>'assigneeId')::bigint FOR SHARE;
      IF NOT FOUND THEN RETURN jsonb_build_object('code', 'PERSON_MISSING'); END IF;
      IF job->>'type' = 'CONTACT_AUTHOR' AND (person.status <> 'ACTIVE' OR person.person_type <> 'author') THEN
        RETURN jsonb_build_object('code', 'AUTHOR');
      END IF;
      IF job->>'type' = 'CONTACT_ASSISTANT' AND (person.status <> 'ACTIVE' OR person.person_type <> 'assistant') THEN
        RETURN jsonb_build_object('code', 'ASSISTANT');
      END IF;
    END IF;
    sla := job->'sla';
    SELECT * INTO policy FROM sla_policies s WHERE s.enabled AND s.priority = 'NORMAL' AND s.task_type IN (job->>'type', 'ALL')
      ORDER BY CASE WHEN s.task_type = job->>'type' THEN 0 ELSE 1 END LIMIT 1 FOR SHARE;
    IF NOT FOUND OR policy.id IS DISTINCT FROM (sla->>'policyId')::bigint
       OR policy.updated_at IS DISTINCT FROM (sla->>'policyUpdatedAt')::timestamptz THEN
      RETURN jsonb_build_object('code', 'SLA_CHANGED');
    END IF;
  END LOOP;

  INSERT INTO contact_rounds(customer_id, round_no, round_type, eligibility_date)
    VALUES (p_customer, round_number, CASE WHEN first_dispatch THEN 'FIRST' ELSE 'FOLLOWUP' END, CURRENT_DATE)
    RETURNING id INTO round_id_new;
  FOR job IN SELECT value FROM jsonb_array_elements(p_jobs) LOOP
    recipient := CASE WHEN first_dispatch THEN (job->>'assigneeId')::bigint ELSE support_person END;
    sla := job->'sla';
    INSERT INTO tasks(task_no, title, type, assignee_id, customer_id, round_id, due_at, payload_json,
                      reminder_interval, reminder_max, next_remind_at)
      VALUES (job->>'number', job->>'title', job->>'type', recipient, p_customer, round_id_new, p_due,
          jsonb_build_object('private_message', job->>'message', 'disclose_identity', true),
          CASE WHEN first_dispatch THEN 30 ELSE 60 END, 3,
          CASE WHEN p_due - interval '30 minutes' < now() THEN now() + interval '1 minute' ELSE p_due - interval '30 minutes' END)
      RETURNING id INTO task_id_new;
    task_ids := array_append(task_ids, task_id_new);
    INSERT INTO task_sla(task_id, policy_id, response_due_at, resolution_due_at, calendar_snapshot,
                         response_warning_minutes, resolution_warning_minutes, escalation_minutes)
      VALUES (task_id_new, (sla->>'policyId')::bigint, (sla->>'responseDue')::timestamptz, (sla->>'resolutionDue')::timestamptz,
          sla->'calendar', (sla->>'responseWarning')::integer, (sla->>'resolutionWarning')::integer, sla->>'escalation');
    INSERT INTO notifications(event_key, task_id, person_id, event_type, details)
      VALUES ('TASK:' || task_id_new || ':CREATE', task_id_new, recipient, 'TASK_CREATED', (job->>'number') || '：' || (job->>'title'));
    INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, after_json)
      VALUES (p_actor, 'task', task_id_new::text, 'CREATE', jsonb_build_object('task_no', job->>'number', 'type', job->>'type', 'assignee_id', recipient));
  END LOOP;

  IF first_dispatch THEN
    UPDATE customers SET current_owner_id = (p_jobs->0->>'assigneeId')::bigint WHERE id = p_customer;
    INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, after_json)
      VALUES (p_actor, 'contact_round', round_id_new::text, 'CREATE', jsonb_build_object('author_task', task_ids[1], 'assistant_task', task_ids[2]));
    RETURN jsonb_build_object('code', 'OK', 'id', round_id_new, 'author_task_id', task_ids[1], 'assistant_task_id', task_ids[2]);
  END IF;
  UPDATE customers SET status = 'FOLLOWUP_PENDING', current_owner_id = support_person WHERE id = p_customer;
  INSERT INTO audit_logs(entity, entity_id, action, after_json)
    VALUES ('contact_round', round_id_new::text, 'AUTO_FOLLOWUP', jsonb_build_object('task_id', task_ids[1]));
  RETURN jsonb_build_object('code', 'OK', 'id', round_id_new, 'followup_task_id', task_ids[1]);
END;
$$;

REVOKE ALL ON FUNCTION public.socialtask_dispatch_contact_round(bigint,bigint,bigint,timestamptz,integer,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
