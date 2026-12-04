-- P0/P1：客户身份治理、账号唯一绑定、任务原子流转、催办/流转历史、联系证据留存。
-- 需在部署调用新 RPC 的服务端版本前执行。

-- ---------------------------------------------------------------------------
-- 1. 账号唯一绑定（仅启用账号参与唯一约束）
-- ---------------------------------------------------------------------------
UPDATE social_accounts a
SET status = 'CONFLICT'
WHERE a.external_uid IS NOT NULL AND a.external_uid <> '' AND a.status = 'ACTIVE'
  AND EXISTS (
    SELECT 1 FROM social_accounts b
    WHERE b.platform = a.platform AND b.external_uid = a.external_uid
      AND b.status = 'ACTIVE' AND b.id < a.id
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_social_account_active_uid
  ON social_accounts(platform, external_uid)
  WHERE status = 'ACTIVE' AND external_uid IS NOT NULL AND external_uid <> '';

CREATE TABLE IF NOT EXISTS social_account_history (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  person_id BIGINT NOT NULL REFERENCES people(id),
  action VARCHAR(30) NOT NULL,
  before_json JSONB NULL,
  after_json JSONB NULL,
  actor_user_id BIGINT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_social_account_history_account ON social_account_history(account_id, id DESC);
ALTER TABLE social_account_history ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 2. 客户核验、合并与归属
-- ---------------------------------------------------------------------------
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS identity_status VARCHAR(20) NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN IF NOT EXISTS merged_into_id BIGINT NULL REFERENCES customers(id),
  ADD COLUMN IF NOT EXISTS current_owner_id BIGINT NULL REFERENCES people(id);

CREATE INDEX IF NOT EXISTS idx_customer_identity_status ON customers(identity_status);

ALTER TABLE customer_identities
  ADD COLUMN IF NOT EXISTS verification_source VARCHAR(40) NULL,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ(3) NULL,
  ADD COLUMN IF NOT EXISTS verified_by BIGINT NULL REFERENCES users(id);

CREATE TABLE IF NOT EXISTS customer_merges (
  id BIGSERIAL PRIMARY KEY,
  source_customer_id BIGINT NOT NULL REFERENCES customers(id),
  target_customer_id BIGINT NOT NULL REFERENCES customers(id),
  actor_user_id BIGINT NULL REFERENCES users(id),
  reason VARCHAR(500) NOT NULL DEFAULT '',
  snapshot_json JSONB NULL,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_customer_merges_target ON customer_merges(target_customer_id);
ALTER TABLE customer_merges ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 3. 任务：执行人版本、流转历史、催办历史
-- ---------------------------------------------------------------------------
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assignee_version INT NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS task_transition (
  id BIGSERIAL PRIMARY KEY,
  task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  from_status VARCHAR(25) NULL,
  to_status VARCHAR(25) NOT NULL,
  action VARCHAR(40) NOT NULL,
  actor_user_id BIGINT NULL REFERENCES users(id),
  actor_person_id BIGINT NULL REFERENCES people(id),
  assignee_version INT NOT NULL DEFAULT 1,
  reason VARCHAR(500) NULL,
  metadata_json JSONB NULL,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_transition_task ON task_transition(task_id, id);
ALTER TABLE task_transition ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS reminder_history (
  id BIGSERIAL PRIMARY KEY,
  task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  assignee_id BIGINT NOT NULL REFERENCES people(id),
  assignee_version INT NOT NULL DEFAULT 1,
  reminder_no INT NOT NULL,
  event_key VARCHAR(170) NOT NULL UNIQUE,
  channel VARCHAR(30) NOT NULL DEFAULT 'IN_APP',
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_reminder_history_task ON reminder_history(task_id, id);
ALTER TABLE reminder_history ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 4. 联系证据：按次追加，不覆盖历史截图
-- ---------------------------------------------------------------------------
ALTER TABLE contact_attempts DROP CONSTRAINT IF EXISTS contact_attempts_task_id_key;
ALTER TABLE contact_attempts ADD COLUMN IF NOT EXISTS attempt_no INT NOT NULL DEFAULT 1;
ALTER TABLE contact_attempts ADD COLUMN IF NOT EXISTS note VARCHAR(1000) NULL;
UPDATE contact_attempts a
SET attempt_no = numbered.rn
FROM (
  SELECT id, row_number() OVER (PARTITION BY task_id ORDER BY id) AS rn
  FROM contact_attempts
  WHERE task_id IS NOT NULL
) numbered
WHERE a.id = numbered.id AND a.attempt_no <> numbered.rn;
CREATE UNIQUE INDEX IF NOT EXISTS uq_contact_attempt_no ON contact_attempts(task_id, attempt_no);
CREATE INDEX IF NOT EXISTS idx_contact_attempt_round ON contact_attempts(round_id, id);

-- 次日回访资格：轮次类型与可回访日期
ALTER TABLE contact_rounds
  ADD COLUMN IF NOT EXISTS round_type VARCHAR(20) NOT NULL DEFAULT 'FIRST',
  ADD COLUMN IF NOT EXISTS eligibility_date DATE NULL;
UPDATE contact_rounds SET round_type = CASE WHEN round_no = 1 THEN 'FIRST' ELSE 'FOLLOWUP' END WHERE round_type IS NULL OR round_type = '';

-- 作品平台侧 ID，便于后续评论/作品对齐
ALTER TABLE works ADD COLUMN IF NOT EXISTS platform_work_id VARCHAR(160) NULL;
CREATE INDEX IF NOT EXISTS idx_works_platform_work_id ON works(platform_work_id) WHERE platform_work_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. 任务提交：单事务完成状态、提交记录、证据、停止其他联系与审计
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.socialtask_task_submit(
  p_task bigint, p_actor_user bigint, p_actor_person bigint, p_expected_version integer,
  p_payload jsonb, p_attachment bigint, p_work_url text, p_work_hash text
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task tasks%ROWTYPE;
  v_work bigint;
  v_attempt integer;
  v_reply text;
  v_stop record;
  v_note text;
BEGIN
  SELECT * INTO v_task FROM tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF v_task.assignee_id <> p_actor_person THEN RETURN 'FORBIDDEN'; END IF;
  IF v_task.status NOT IN ('PENDING', 'REWORK') THEN RETURN 'INVALID_STATE'; END IF;
  IF p_expected_version IS NOT NULL AND v_task.version <> p_expected_version THEN RETURN 'VERSION'; END IF;

  IF v_task.type = 'PUBLISH' THEN
    IF EXISTS (SELECT 1 FROM works w WHERE w.url_hash = p_work_hash AND w.task_id <> p_task) THEN
      RETURN 'WORK_CONFLICT';
    END IF;
    SELECT id INTO v_work FROM works WHERE task_id = p_task;
    IF v_work IS NULL THEN
      INSERT INTO works(task_id, author_person_id, work_url, url_hash)
      VALUES (p_task, v_task.assignee_id, p_work_url, p_work_hash)
      RETURNING id INTO v_work;
      UPDATE tasks SET work_id = v_work WHERE id = p_task;
    ELSE
      UPDATE works SET work_url = p_work_url, url_hash = p_work_hash, verify_status = 'PENDING' WHERE id = v_work;
    END IF;
  END IF;

  IF v_task.type IN ('CONTACT_AUTHOR', 'CONTACT_ASSISTANT', 'FOLLOWUP') THEN
    v_reply := p_payload->>'reply_status';
    v_note := left(coalesce(p_payload->>'note', ''), 1000);
    IF p_attachment IS NULL OR v_reply IS NULL THEN RETURN 'CONTACT_EVIDENCE_REQUIRED'; END IF;
    SELECT COALESCE(MAX(attempt_no), 0) + 1 INTO v_attempt FROM contact_attempts WHERE task_id = p_task;
    INSERT INTO contact_attempts(round_id, task_id, person_id, reply_status, attachment_id, attempt_no, note)
    VALUES (v_task.round_id, p_task, v_task.assignee_id, v_reply, p_attachment, v_attempt, NULLIF(v_note, ''));
    IF v_reply IN ('REPLIED', 'REFUSED') THEN
      FOR v_stop IN
        SELECT id, assignee_id, assignee_version, status
        FROM tasks
        WHERE customer_id = v_task.customer_id AND id <> p_task
          AND status IN ('PENDING', 'REWORK')
          AND type IN ('CONTACT_AUTHOR', 'CONTACT_ASSISTANT', 'FOLLOWUP')
        ORDER BY id FOR UPDATE
      LOOP
        UPDATE tasks SET status = 'STOPPED', next_remind_at = NULL, version = version + 1 WHERE id = v_stop.id;
        INSERT INTO notifications(event_key, task_id, person_id, event_type, details)
        VALUES ('TASK:' || v_stop.id || ':A' || v_stop.assignee_version || ':STOP', v_stop.id, v_stop.assignee_id,
          'TASK_STOPPED', CASE WHEN v_reply = 'REFUSED' THEN '客户已拒绝联系，禁止继续联系' ELSE '客户已回复，停止重复联系' END)
        ON CONFLICT (event_key) DO NOTHING;
        INSERT INTO task_transition(task_id, from_status, to_status, action, actor_user_id, actor_person_id, assignee_version, reason)
        VALUES (v_stop.id, v_stop.status, 'STOPPED', 'AUTO_STOP', p_actor_user, p_actor_person, v_stop.assignee_version, v_reply);
      END LOOP;
      UPDATE customers
      SET status = CASE WHEN v_reply = 'REFUSED' THEN 'REFUSED' ELSE 'RESPONDED' END,
          do_not_contact = (v_reply = 'REFUSED')
      WHERE id = v_task.customer_id;
      UPDATE contact_rounds
      SET status = CASE WHEN v_reply = 'REFUSED' THEN 'REFUSED' ELSE 'RESPONDED' END
      WHERE customer_id = v_task.customer_id AND status = 'ACTIVE';
      INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, after_json)
      VALUES (p_actor_user, 'customer', v_task.customer_id::text,
        CASE WHEN v_reply = 'REFUSED' THEN 'DO_NOT_CONTACT' ELSE 'RESPONDED' END,
        jsonb_build_object('task_id', p_task, 'reply_status', v_reply));
    END IF;
  END IF;

  INSERT INTO task_submissions(task_id, actor_user_id, revision, payload_json, attachment_id)
  VALUES (p_task, p_actor_user, v_task.version, p_payload, p_attachment);

  UPDATE tasks SET status = 'SUBMITTED', next_remind_at = NULL, version = version + 1 WHERE id = p_task;

  INSERT INTO task_transition(task_id, from_status, to_status, action, actor_user_id, actor_person_id, assignee_version, metadata_json)
  VALUES (p_task, v_task.status, 'SUBMITTED', 'SUBMIT', p_actor_user, p_actor_person, v_task.assignee_version,
    jsonb_build_object('revision', v_task.version));

  INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, before_json, after_json)
  VALUES (p_actor_user, 'task', p_task::text, 'SUBMIT',
    jsonb_build_object('status', v_task.status, 'version', v_task.version),
    jsonb_build_object('status', 'SUBMITTED', 'version', v_task.version + 1));
  RETURN 'OK';
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. 任务审核：单事务完成状态、提交审核结果、作品核验与审计
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.socialtask_task_review(
  p_task bigint, p_actor_user bigint, p_decision text, p_reason text, p_expected_version integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task tasks%ROWTYPE;
  v_status text;
  v_revision integer;
BEGIN
  SELECT * INTO v_task FROM tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF v_task.status <> 'SUBMITTED' THEN RETURN 'INVALID_STATE'; END IF;
  IF p_expected_version IS NOT NULL AND v_task.version <> p_expected_version THEN RETURN 'VERSION'; END IF;
  IF p_decision NOT IN ('APPROVE', 'REJECT') THEN RETURN 'INVALID_DECISION'; END IF;

  v_status := CASE WHEN p_decision = 'APPROVE' THEN 'COMPLETED' ELSE 'REWORK' END;
  UPDATE tasks
  SET status = v_status,
      next_remind_at = CASE WHEN p_decision = 'APPROVE' THEN NULL ELSE CURRENT_TIMESTAMP + INTERVAL '1 minute' END,
      version = version + 1
  WHERE id = p_task;

  SELECT MAX(revision) INTO v_revision FROM task_submissions WHERE task_id = p_task;
  UPDATE task_submissions
  SET review_status = CASE WHEN p_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END
  WHERE task_id = p_task AND revision = v_revision;

  IF v_task.type = 'PUBLISH' THEN
    UPDATE works SET verify_status = CASE WHEN p_decision = 'APPROVE' THEN 'VERIFIED' ELSE 'REJECTED' END
    WHERE task_id = p_task;
  END IF;

  INSERT INTO notifications(event_key, task_id, person_id, event_type, details)
  VALUES ('TASK:' || p_task || ':A' || v_task.assignee_version || ':REVIEW:' || v_task.version, p_task, v_task.assignee_id,
    CASE WHEN p_decision = 'APPROVE' THEN 'REVIEW_APPROVED' ELSE 'REVIEW_REWORK' END,
    CASE WHEN p_decision = 'APPROVE' THEN '任务审核已通过' ELSE '任务被退回：' || coalesce(p_reason, '') END)
  ON CONFLICT (event_key) DO NOTHING;

  INSERT INTO task_transition(task_id, from_status, to_status, action, actor_user_id, assignee_version, reason)
  VALUES (p_task, v_task.status, v_status, p_decision, p_actor_user, v_task.assignee_version, p_reason);

  INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, before_json, after_json)
  VALUES (p_actor_user, 'task', p_task::text, CASE WHEN p_decision = 'APPROVE' THEN 'APPROVE' ELSE 'REJECT' END,
    jsonb_build_object('status', v_task.status, 'version', v_task.version),
    jsonb_build_object('status', v_status, 'version', v_task.version + 1, 'reason', coalesce(p_reason, '')));
  RETURN 'OK';
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. 任务转派：单事务完成执行人版本刷新与催办键隔离
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.socialtask_task_transfer(
  p_task bigint, p_actor_user bigint, p_assignee bigint, p_due timestamptz, p_reason text, p_expected_version integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task tasks%ROWTYPE;
  v_next integer;
BEGIN
  SELECT * INTO v_task FROM tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF v_task.status NOT IN ('PENDING', 'REWORK', 'PAUSED') THEN RETURN 'INVALID_STATE'; END IF;
  IF p_expected_version IS NOT NULL AND v_task.version <> p_expected_version THEN RETURN 'VERSION'; END IF;
  PERFORM 1 FROM people WHERE id = p_assignee AND status = 'ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RETURN 'ASSIGNEE_INVALID'; END IF;

  UPDATE tasks
  SET assignee_id = p_assignee,
      due_at = p_due,
      next_remind_at = CURRENT_TIMESTAMP + INTERVAL '1 minute',
      reminder_count = 0,
      assignee_version = assignee_version + 1,
      status = CASE WHEN status = 'PAUSED' THEN 'PENDING' ELSE status END,
      version = version + 1
  WHERE id = p_task
  RETURNING assignee_version INTO v_next;

  INSERT INTO notifications(event_key, task_id, person_id, event_type, details)
  VALUES ('TASK:' || p_task || ':A' || v_next || ':TRANSFER:' || v_task.version, p_task, p_assignee,
    'TASK_TRANSFERRED', '任务转派给您')
  ON CONFLICT (event_key) DO NOTHING;

  INSERT INTO task_transition(task_id, from_status, to_status, action, actor_user_id, assignee_version, reason, metadata_json)
  VALUES (p_task, v_task.status, CASE WHEN v_task.status = 'PAUSED' THEN 'PENDING' ELSE v_task.status END,
    'TRANSFER', p_actor_user, v_next, p_reason, jsonb_build_object('from_assignee', v_task.assignee_id, 'to_assignee', p_assignee));

  INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, before_json, after_json)
  VALUES (p_actor_user, 'task', p_task::text, 'TRANSFER',
    jsonb_build_object('assignee_id', v_task.assignee_id, 'due_at', v_task.due_at, 'version', v_task.version),
    jsonb_build_object('assignee_id', p_assignee, 'due_at', p_due, 'version', v_task.version + 1, 'reason', coalesce(p_reason, '')));
  RETURN 'OK';
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. 任务取消：单事务完成状态与审计
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.socialtask_task_cancel(
  p_task bigint, p_actor_user bigint, p_expected_version integer, p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task tasks%ROWTYPE;
BEGIN
  SELECT * INTO v_task FROM tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF v_task.status IN ('COMPLETED', 'CANCELLED', 'STOPPED') THEN RETURN 'INVALID_STATE'; END IF;
  IF p_expected_version IS NOT NULL AND v_task.version <> p_expected_version THEN RETURN 'VERSION'; END IF;

  UPDATE tasks SET status = 'CANCELLED', next_remind_at = NULL, version = version + 1 WHERE id = p_task;

  INSERT INTO task_transition(task_id, from_status, to_status, action, actor_user_id, assignee_version, reason)
  VALUES (p_task, v_task.status, 'CANCELLED', 'CANCEL', p_actor_user, v_task.assignee_version, p_reason);

  INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, before_json, after_json)
  VALUES (p_actor_user, 'task', p_task::text, 'CANCEL',
    jsonb_build_object('status', v_task.status, 'version', v_task.version),
    jsonb_build_object('status', 'CANCELLED', 'version', v_task.version + 1, 'reason', coalesce(p_reason, '')));
  RETURN 'OK';
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. 客户合并：单事务迁移来源、轮次、任务、标签与身份
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.socialtask_customer_merge(
  p_source bigint, p_target bigint, p_actor_user bigint, p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_source customers%ROWTYPE;
  v_target customers%ROWTYPE;
BEGIN
  IF p_source = p_target THEN RETURN 'INVALID_TARGET'; END IF;
  SELECT * INTO v_source FROM customers WHERE id = p_source FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  SELECT * INTO v_target FROM customers WHERE id = p_target FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF v_source.status = 'MERGED' THEN RETURN 'ALREADY_MERGED'; END IF;
  IF v_target.status = 'MERGED' THEN RETURN 'INVALID_TARGET'; END IF;

  INSERT INTO customer_sources(customer_id, work_id, comment_id, source_key, created_at)
  SELECT p_target, work_id, comment_id, source_key, created_at FROM customer_sources WHERE customer_id = p_source
  ON CONFLICT (customer_id, source_key) DO NOTHING;
  DELETE FROM customer_sources WHERE customer_id = p_source;

  UPDATE tasks t SET round_id = tr.id
  FROM contact_rounds sr
  JOIN contact_rounds tr ON tr.customer_id = p_target AND tr.round_no = sr.round_no
  WHERE sr.customer_id = p_source AND t.round_id = sr.id;
  UPDATE contact_attempts a SET round_id = tr.id
  FROM contact_rounds sr
  JOIN contact_rounds tr ON tr.customer_id = p_target AND tr.round_no = sr.round_no
  WHERE sr.customer_id = p_source AND a.round_id = sr.id;
  DELETE FROM contact_rounds sr
  WHERE sr.customer_id = p_source
    AND EXISTS (SELECT 1 FROM contact_rounds tr WHERE tr.customer_id = p_target AND tr.round_no = sr.round_no);
  UPDATE contact_rounds SET customer_id = p_target WHERE customer_id = p_source;

  UPDATE tasks SET customer_id = p_target WHERE customer_id = p_source;

  INSERT INTO customer_tag_links(customer_id, tag_id)
  SELECT p_target, tag_id FROM customer_tag_links WHERE customer_id = p_source
  ON CONFLICT (customer_id, tag_id) DO NOTHING;
  DELETE FROM customer_tag_links WHERE customer_id = p_source;

  UPDATE customer_identities SET customer_id = p_target WHERE customer_id = p_source;

  UPDATE customers
  SET status = 'MERGED', merged_into_id = p_target, contact_allowed = FALSE, do_not_contact = TRUE,
      current_owner_id = NULL
  WHERE id = p_source;

  INSERT INTO customer_merges(source_customer_id, target_customer_id, actor_user_id, reason, snapshot_json)
  VALUES (p_source, p_target, p_actor_user, coalesce(p_reason, ''),
    jsonb_build_object('source_no', v_source.customer_no, 'target_no', v_target.customer_no,
      'source_status', v_source.status, 'source_identity_status', v_source.identity_status));

  INSERT INTO audit_logs(actor_user_id, entity, entity_id, action, before_json, after_json)
  VALUES (p_actor_user, 'customer', p_source::text, 'MERGE',
    jsonb_build_object('customer_no', v_source.customer_no, 'status', v_source.status, 'identity_status', v_source.identity_status),
    jsonb_build_object('merged_into', p_target, 'target_no', v_target.customer_no, 'reason', coalesce(p_reason, '')));
  RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.socialtask_task_submit(bigint,bigint,bigint,integer,jsonb,bigint,text,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.socialtask_task_review(bigint,bigint,text,text,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.socialtask_task_transfer(bigint,bigint,bigint,timestamptz,text,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.socialtask_task_cancel(bigint,bigint,integer,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.socialtask_customer_merge(bigint,bigint,bigint,text) FROM PUBLIC, anon, authenticated, service_role;
