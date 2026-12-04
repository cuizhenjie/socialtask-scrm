BEGIN;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_comment_id bigint REFERENCES comments(id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_customer_comment_ticket ON tasks(customer_id,source_comment_id)
  WHERE source_comment_id IS NOT NULL AND status NOT IN ('COMPLETED','STOPPED','CANCELLED');

CREATE TABLE IF NOT EXISTS customer_ticket_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  corp_id text NOT NULL,
  actor_id bigint NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  customer_message text NOT NULL CHECK (octet_length(customer_message) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_id,request_id)
);
CREATE TABLE IF NOT EXISTS customer_ticket_sends (
  id bigserial PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES customer_ticket_batches(id),
  sender_userid text NOT NULL,
  state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN ('QUEUED','SENDING','WAITING','DONE','FAILED','UNKNOWN')),
  claimed_at timestamptz,
  provider_msgid text,
  poll_after timestamptz,
  poll_cursor text NOT NULL DEFAULT '',
  poll_token uuid,
  poll_error text,
  UNIQUE (batch_id,sender_userid)
);
CREATE INDEX IF NOT EXISTS idx_customer_ticket_send_queue ON customer_ticket_sends(state,poll_after,id);
CREATE TABLE IF NOT EXISTS customer_ticket_recipients (
  id bigserial PRIMARY KEY,
  send_id bigint NOT NULL REFERENCES customer_ticket_sends(id),
  customer_id bigint NOT NULL REFERENCES customers(id),
  external_userid text NOT NULL,
  person_id bigint NOT NULL REFERENCES people(id),
  task_id bigint UNIQUE REFERENCES tasks(id) ON DELETE SET NULL,
  delivery_state text NOT NULL DEFAULT 'QUEUED'
    CHECK (delivery_state IN ('QUEUED','WAITING_MEMBER','SENT','FAILED','BLOCKED','UNKNOWN')),
  detail text,
  sent_at timestamptz,
  UNIQUE (send_id,customer_id)
);
ALTER TABLE customer_ticket_sends
  ADD COLUMN IF NOT EXISTS retry_of bigint REFERENCES customer_ticket_sends(id),
  ADD COLUMN IF NOT EXISTS stop_state text CHECK (stop_state IN ('REQUESTED','SENDING','ACCEPTED','REJECTED','UNKNOWN')),
  ADD COLUMN IF NOT EXISTS stop_token uuid,
  ADD COLUMN IF NOT EXISTS stop_after timestamptz,
  ADD COLUMN IF NOT EXISTS stop_error text;
ALTER TABLE customer_ticket_sends DROP CONSTRAINT IF EXISTS customer_ticket_sends_batch_id_sender_userid_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_ticket_initial_send ON customer_ticket_sends(batch_id,sender_userid) WHERE retry_of IS NULL;
ALTER TABLE customer_ticket_recipients
  ADD COLUMN IF NOT EXISTS attempt_started boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS withdrew_at timestamptz,
  ADD COLUMN IF NOT EXISTS can_redispatch boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_customer_ticket_recipients_customer ON customer_ticket_recipients(customer_id,send_id);
ALTER TABLE customer_ticket_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_ticket_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_ticket_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON customer_ticket_batches,customer_ticket_sends,customer_ticket_recipients FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE customer_ticket_sends_id_seq,customer_ticket_recipients_id_seq FROM PUBLIC,anon,authenticated,service_role;

-- The external flow can assign the verified following employee regardless of legacy CRM job title.
-- Ordinary internal requests carry no external customer context and retain their existing rules.
CREATE OR REPLACE FUNCTION public.socialtask_create_service_ticket(actor bigint, assignee bigint, source bigint, fields jsonb, sla jsonb, assets jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE tid bigint; report bigint;
BEGIN
 PERFORM 1 FROM users WHERE id=actor AND active AND role IN ('admin','manager') FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM people p WHERE p.id=assignee AND p.status='ACTIVE' AND (
   p.person_type IN ('support','assistant') OR (
     source IS NULL AND public.socialtask_wecom_member_available(p,fields->>'corp')
     AND EXISTS (
       SELECT FROM wecom_customer_followers f JOIN wecom_external_contacts e ON e.customer_id=f.customer_id
       JOIN customers c ON c.id=e.customer_id
       WHERE c.id=(fields->>'external_customer')::bigint AND e.corp_id=fields->>'corp'
         AND e.active AND f.active AND f.userid=p.wecom_userid AND NOT c.do_not_contact AND c.contact_allowed
         AND c.status NOT IN ('REFUSED','MERGED') AND length(btrim(coalesce(c.consent_basis,'')))>=4
     )
   )
 ) FOR SHARE OF p;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM sla_policies s WHERE s.id=(sla->>'policyId')::bigint AND s.enabled AND s.priority=fields->>'priority'
   AND s.task_type IN ('SERVICE_TICKET','ALL') AND s.updated_at=(sla->>'policyUpdatedAt')::timestamptz FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF source IS NOT NULL THEN
   SELECT CASE WHEN c.channel='WECOM_BOT' THEN m.id END INTO report
   FROM wecom_messages m JOIN wecom_conversations c ON c.id=m.conversation_id
   WHERE m.id=source AND m.direction='INBOUND' AND m.delivery_status NOT IN ('REDACTED','PROCESSING')
     AND public.socialtask_wecom_thread_in_scope(c,coalesce(fields->>'corp',''))
     AND (coalesce(fields->>'corp','')<>'' OR c.bot_id=nullif(fields->>'botId',''))
     AND (m.message_type<>'BOT_REPORT' OR EXISTS(
       SELECT FROM people p LEFT JOIN users u ON u.person_id=p.id WHERE p.wecom_userid=m.sender_userid
         AND public.socialtask_wecom_member_available(p,fields->>'corp')
       GROUP BY p.wecom_userid HAVING count(*)=1 AND min(u.id)=m.bot_actor_user_id AND bool_and(u.active)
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

-- Validate the frozen recipient map again while holding the CRM and directory rows.
-- A failed check rolls back this entire function, including tickets already created in the loop.
CREATE OR REPLACE FUNCTION public.socialtask_customer_ticket_batch(
  actor bigint, req uuid, digest text, corp text, fields jsonb, sla jsonb, assets jsonb,
  recipients jsonb, comment_ref bigint, external_text text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  batch uuid;
  stored text;
  recipient record;
  task bigint;
  send bigint;
  source record;
  number_text text;
BEGIN
  PERFORM 1 FROM users WHERE id=actor AND active AND role IN ('admin','manager') FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','FORBIDDEN'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer-ticket:'||actor::text||':'||req::text,0));
  SELECT id,fingerprint INTO batch,stored FROM customer_ticket_batches WHERE actor_id=actor AND request_id=req;
  IF FOUND THEN
    RETURN jsonb_build_object('code',CASE WHEN stored=digest THEN 'REPLAY' ELSE 'CONFLICT' END,'batch_id',batch);
  END IF;
  IF jsonb_typeof(recipients) IS DISTINCT FROM 'array' OR jsonb_array_length(recipients) NOT BETWEEN 1 AND 100
     OR corp IS NULL OR corp='' OR octet_length(external_text) NOT BETWEEN 1 AND 4000 THEN
    RETURN jsonb_build_object('code','INVALID');
  END IF;
  IF comment_ref IS NOT NULL THEN
    IF jsonb_array_length(recipients)<>1 THEN RETURN jsonb_build_object('code','SOURCE'); END IF;
    SELECT c.id,c.content,c.nickname,c.platform_comment_id,c.comment_url,w.id AS work_id,w.work_url INTO source
      FROM comments c JOIN customer_sources cs ON cs.comment_id=c.id AND cs.work_id=c.work_id
      JOIN works w ON w.id=c.work_id
      WHERE c.id=comment_ref AND cs.customer_id=(recipients->0->>'customer_id')::bigint
      FOR UPDATE OF c FOR SHARE OF cs,w;
    IF NOT FOUND THEN RETURN jsonb_build_object('code','SOURCE'); END IF;
    -- Older callers do not provide a preview snapshot. The locked comment/customer
    -- relationship is mandatory for every caller during rolling upgrades.
    IF fields ? 'expected_source' AND to_jsonb(source) IS DISTINCT FROM fields->'expected_source' THEN
      RETURN jsonb_build_object('code','SOURCE');
    END IF;
    SELECT t.id,s.batch_id,b.fingerprint INTO task,batch,stored FROM tasks t JOIN customer_ticket_recipients r ON r.task_id=t.id
      JOIN customer_ticket_sends s ON s.id=r.send_id JOIN customer_ticket_batches b ON b.id=s.batch_id WHERE t.customer_id=(recipients->0->>'customer_id')::bigint
      AND t.source_comment_id=comment_ref AND t.status NOT IN ('COMPLETED','STOPPED','CANCELLED');
    IF FOUND THEN
      RETURN jsonb_build_object('code',CASE WHEN digest=stored THEN 'EXISTS' ELSE 'OPEN_COMMENT' END,
        'batch_id',batch,'task_id',task);
    END IF;
    fields := jsonb_set(fields,'{payload,comment_source}',to_jsonb(source));
  END IF;
  INSERT INTO customer_ticket_batches(corp_id,actor_id,request_id,fingerprint,customer_message)
    VALUES(corp,actor,req,digest,external_text) RETURNING id INTO batch;
  FOR recipient IN SELECT * FROM jsonb_to_recordset(recipients)
    AS chosen(customer_id bigint,external_userid text,person_id bigint,userid text) ORDER BY customer_id
  LOOP
    PERFORM 1 FROM customers c JOIN wecom_external_contacts e ON e.customer_id=c.id
      JOIN wecom_customer_followers f ON f.customer_id=c.id JOIN people p ON p.wecom_userid=f.userid
      WHERE c.id=recipient.customer_id AND c.status NOT IN ('REFUSED','MERGED') AND NOT c.do_not_contact
        AND c.contact_allowed AND length(btrim(coalesce(c.consent_basis,'')))>=4
        AND e.corp_id=corp AND e.external_userid=recipient.external_userid AND e.active
        AND f.userid=recipient.userid AND f.active AND p.id=recipient.person_id AND public.socialtask_wecom_member_available(p,corp)
        AND NOT EXISTS(SELECT FROM people other WHERE other.id<>p.id AND other.wecom_userid=p.wecom_userid
          AND public.socialtask_wecom_member_available(other,corp))
      FOR SHARE OF c,e,f,p;
    IF NOT FOUND THEN RAISE EXCEPTION 'SCOPE'; END IF;
    number_text := 'TKT'||to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYYMMDD')||upper(left(replace(gen_random_uuid()::text,'-',''),12));
    task := public.socialtask_create_service_ticket(actor,recipient.person_id,NULL,fields||jsonb_build_object('number',number_text,'corp',corp,'external_customer',recipient.customer_id),sla,assets);
    IF task IS NULL THEN RAISE EXCEPTION 'SCOPE'; END IF;
    UPDATE tasks SET customer_id=recipient.customer_id,source_comment_id=comment_ref,
      work_id=CASE WHEN comment_ref IS NOT NULL THEN (fields->'payload'->'comment_source'->>'work_id')::bigint END WHERE id=task;
    INSERT INTO customer_ticket_sends(batch_id,sender_userid) VALUES(batch,recipient.userid)
      ON CONFLICT (batch_id,sender_userid) WHERE retry_of IS NULL DO UPDATE SET sender_userid=EXCLUDED.sender_userid RETURNING id INTO send;
    INSERT INTO customer_ticket_recipients(send_id,task_id,customer_id,external_userid,person_id)
      VALUES(send,task,recipient.customer_id,recipient.external_userid,recipient.person_id);
  END LOOP;
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
    VALUES(actor,'customer_ticket_batch',batch::text,'QUEUE',jsonb_build_object('count',jsonb_array_length(recipients),'source_comment_id',comment_ref));
  RETURN jsonb_build_object('code','CREATED','batch_id',batch);
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM='SCOPE' THEN RETURN jsonb_build_object('code','SCOPE'); END IF;
  RAISE;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_customer_ticket_batch(bigint,uuid,text,text,jsonb,jsonb,jsonb,jsonb,bigint,text)
  FROM PUBLIC,anon,authenticated,service_role;

-- All refusal paths, including mobile contact outcomes, stop outbound work in the same transaction.
CREATE OR REPLACE FUNCTION public.socialtask_stop_customer_outreach() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  grp record;
  target record;
  item record;
  why constant text := '客户已撤回联系许可';
BEGIN
  FOR grp IN SELECT s.id,s.state FROM customer_ticket_sends s WHERE EXISTS (
    SELECT FROM customer_ticket_recipients r WHERE r.send_id=s.id AND r.customer_id=NEW.id AND r.withdrew_at IS NULL
  ) ORDER BY s.id FOR UPDATE LOOP
    SELECT * INTO target FROM customer_ticket_recipients WHERE send_id=grp.id AND customer_id=NEW.id FOR UPDATE;
    UPDATE customer_ticket_recipients SET withdrew_at=now(),can_redispatch=false WHERE id=target.id;
    IF target.delivery_state='QUEUED' AND (grp.state='QUEUED' OR (grp.state='SENDING' AND NOT target.attempt_started)) THEN
      UPDATE customer_ticket_recipients SET delivery_state='BLOCKED',detail=why WHERE id=target.id;
    ELSIF target.delivery_state='WAITING_MEMBER' OR (target.delivery_state='QUEUED' AND grp.state='SENDING') THEN
      UPDATE customer_ticket_sends SET stop_state='REQUESTED',stop_after=now() WHERE id=grp.id AND stop_state IS NULL;
    ELSIF target.delivery_state='UNKNOWN' THEN
      UPDATE customer_ticket_sends SET stop_state='UNKNOWN',stop_error='无企微群发编号，请在企微群发记录中核实并停止'
        WHERE id=grp.id AND stop_state IS NULL;
    END IF;
  END LOOP;
  FOR item IN SELECT t.id,t.status,t.assignee_id,t.assignee_version FROM tasks t WHERE t.type='SERVICE_TICKET'
    AND (t.customer_id=NEW.id OR EXISTS (SELECT FROM customer_ticket_recipients r WHERE r.task_id=t.id AND r.customer_id=NEW.id))
    AND t.status NOT IN ('COMPLETED','STOPPED','CANCELLED') ORDER BY t.id FOR UPDATE LOOP
    UPDATE tasks SET status='STOPPED',version=version+1,next_remind_at=NULL WHERE id=item.id;
    UPDATE task_sla SET next_response_escalation_at=NULL,next_resolution_escalation_at=NULL WHERE task_id=item.id;
    UPDATE notifications SET state='CANCELLED',last_error=why WHERE task_id=item.id AND state IN ('PENDING','FAILED','NOT_CONFIGURED');
    INSERT INTO task_transition(task_id,from_status,to_status,action,assignee_version,reason)
      VALUES(item.id,item.status,'STOPPED','CONTACT_REVOKED',item.assignee_version,why);
    INSERT INTO notifications(event_key,task_id,person_id,event_type,details)
      VALUES('TASK:'||item.id||':CONTACT_REVOKED',item.id,item.assignee_id,'TASK_STOPPED',why)
      ON CONFLICT (event_key) DO NOTHING;
  END LOOP;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_stop_customer_outreach() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS socialtask_customer_contact_revoked ON customers;
CREATE TRIGGER socialtask_customer_contact_revoked AFTER UPDATE OF contact_allowed,do_not_contact,status ON customers
  FOR EACH ROW WHEN ((OLD.contact_allowed AND NOT NEW.contact_allowed) OR (NOT OLD.do_not_contact AND NEW.do_not_contact)
    OR (OLD.status NOT IN ('REFUSED','MERGED') AND NEW.status IN ('REFUSED','MERGED')))
  EXECUTE FUNCTION public.socialtask_stop_customer_outreach();

CREATE OR REPLACE FUNCTION public.socialtask_redispatch_customer_ticket(actor bigint,task bigint,corp text) RETURNS bigint
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE prior record; fresh bigint;
BEGIN
  PERFORM 1 FROM users WHERE id=actor AND active AND role IN ('admin','manager') FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT r.id,r.send_id,s.batch_id,s.sender_userid,s.provider_msgid INTO prior FROM customer_ticket_recipients r
    JOIN tasks t ON t.id=r.task_id JOIN customers c ON c.id=r.customer_id JOIN customer_ticket_sends s ON s.id=r.send_id
    JOIN customer_ticket_batches b ON b.id=s.batch_id JOIN wecom_external_contacts e ON e.customer_id=c.id
    JOIN wecom_customer_followers f ON f.customer_id=c.id JOIN people p ON p.id=r.person_id
    WHERE r.task_id=task AND t.customer_id=r.customer_id AND t.assignee_id=r.person_id
      AND t.status IN ('PENDING','REWORK') AND b.corp_id=corp AND c.contact_allowed AND NOT c.do_not_contact
      AND c.status NOT IN ('REFUSED','MERGED') AND length(btrim(coalesce(c.consent_basis,'')))>=4
      AND e.corp_id=corp AND e.external_userid=r.external_userid AND e.active
      AND f.active AND f.userid=s.sender_userid AND p.wecom_userid=f.userid AND public.socialtask_wecom_member_available(p,corp)
      AND NOT EXISTS (SELECT FROM people other WHERE other.id<>p.id AND other.wecom_userid=p.wecom_userid AND public.socialtask_wecom_member_available(other,corp))
      AND r.delivery_state='BLOCKED' AND r.can_redispatch AND r.withdrew_at IS NULL AND s.stop_state='ACCEPTED'
    FOR UPDATE OF c,r FOR SHARE OF p,e,f,t;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO customer_ticket_sends(batch_id,sender_userid,retry_of) VALUES(prior.batch_id,prior.sender_userid,prior.send_id) RETURNING id INTO fresh;
  UPDATE customer_ticket_recipients SET send_id=fresh,delivery_state='QUEUED',detail=NULL,attempt_started=false,can_redispatch=false
    WHERE id=prior.id;
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
    VALUES(actor,'task',task::text,'CUSTOMER_REDISPATCH',jsonb_build_object('previous_send',prior.send_id,'previous_msgid',prior.provider_msgid,
      'send',fresh,'receipt','STOPPED_UNSENT'));
  RETURN task;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_redispatch_customer_ticket(bigint,bigint,text) FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
