BEGIN;

-- Source works have their own identity even when no employee has submitted a task.
ALTER TABLE works ALTER COLUMN task_id DROP NOT NULL, ALTER COLUMN author_person_id DROP NOT NULL;
ALTER TABLE works ADD COLUMN IF NOT EXISTS source_platform varchar(32),
  ADD COLUMN IF NOT EXISTS source_title varchar(500),
  ADD COLUMN IF NOT EXISTS source_author varchar(160),
  ADD COLUMN IF NOT EXISTS source_author_uid varchar(160),
  ADD COLUMN IF NOT EXISTS published_at timestamptz;

-- A Douyin work can use /video/<id>, /note/<id>, a share path or a modal query on another official host.
-- Numeric platform IDs from an explicitly identified collector also cover opaque short share URLs.
CREATE OR REPLACE FUNCTION public.socialtask_work_native_key(platform text,link text,external_id text)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path=public,pg_temp AS $$
DECLARE
  bare text;
  native text;
  encoded text;
  octet integer;
BEGIN
  IF coalesce(platform,'douyin')<>'douyin' THEN RETURN NULL; END IF;
  bare := split_part(link,'#',1);
  IF bare ~* '^https?://([a-z0-9-]+[.])*(douyin[.]com|iesdouyin[.]com)(:(80|443))?(/|[?]|$)' THEN
    native := (regexp_match(split_part(bare,'?',1),'^https?://[^/]+/(?:share/)?(?:video|note)/([^/]+)/?$','i'))[1];
    IF native IS NULL THEN
      native := (regexp_match(split_part(bare,'?',2),'(?:^|&)(?:modal_id|aweme_id|item_id)=([^&]+)'))[1];
    END IF;
    IF length(native)<=480 THEN
      LOOP
        encoded := substring(native from '%[0-9a-fA-F]{2}');
        EXIT WHEN encoded IS NULL;
        octet := get_byte(decode(right(encoded,2),'hex'),0);
        IF octet NOT BETWEEN 48 AND 57 AND octet NOT BETWEEN 65 AND 90 AND octet NOT BETWEEN 97 AND 122 AND octet NOT IN (45,95) THEN RETURN NULL; END IF;
        native := replace(native,encoded,chr(octet));
      END LOOP;
      IF native ~ '^[a-zA-Z0-9_-]{1,160}$' THEN RETURN native; END IF;
    END IF;
  END IF;
  IF platform='douyin' AND external_id ~ '^[0-9]{1,160}$' THEN RETURN external_id; END IF;
  RETURN NULL;
END;
$$;
ALTER TABLE works ADD COLUMN IF NOT EXISTS native_work_id text GENERATED ALWAYS AS
  (public.socialtask_work_native_key(source_platform,work_url,platform_work_id)) STORED;
-- Preserve any ambiguous historical duplicates and fail closed on attachment instead of merging evidence.
CREATE INDEX IF NOT EXISTS idx_archive_work_native ON works(native_work_id) WHERE native_work_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_works_source ON works(source_platform, platform_work_id)
  WHERE source_platform IS NOT NULL AND platform_work_id IS NOT NULL;

ALTER TABLE comments ADD COLUMN IF NOT EXISTS platform_comment_id varchar(160),
  ADD COLUMN IF NOT EXISTS comment_url varchar(1500),
  ADD COLUMN IF NOT EXISTS published_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS uq_comments_source ON comments(work_id, platform_comment_id);
CREATE INDEX IF NOT EXISTS idx_comment_uid ON comments(external_uid) WHERE external_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_source_comment_customer ON customer_sources(comment_id, customer_id);

CREATE OR REPLACE FUNCTION public.socialtask_import_content_page(
  p_actor bigint, p_platform text, p_works jsonb, p_comments jsonb
) RETURNS TABLE(code text, source_id text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  item record;
  candidate works%ROWTYPE;
  target bigint;
  saved_comment bigint;
  active_source text;
  incoming_native text;
BEGIN
  PERFORM 1 FROM users WHERE id = p_actor AND active AND role IN ('admin','manager') FOR SHARE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'FORBIDDEN'::text, NULL::text; RETURN; END IF;
  -- Serialize overlapping archive pages for a platform, including adoption of a legacy work by URL.
  PERFORM pg_advisory_xact_lock(194063, hashtext(p_platform));
  FOR item IN SELECT * FROM jsonb_to_recordset(p_works) AS r(
    external_id text, url text, url_hash text, title text, author_name text, author_uid text, published_at timestamptz)
  LOOP
    active_source := item.external_id;
    target := NULL;
    incoming_native := public.socialtask_work_native_key(p_platform,item.url,item.external_id);
    IF p_platform='douyin' AND item.external_id ~ '^[0-9]+$' AND incoming_native IS DISTINCT FROM item.external_id THEN
      RAISE EXCEPTION 'WORK_CONFLICT';
    END IF;
    FOR candidate IN SELECT w.* FROM works w WHERE w.url_hash = item.url_hash
      OR (coalesce(w.source_platform,'douyin') = p_platform AND w.platform_work_id = item.external_id)
      OR (incoming_native IS NOT NULL AND w.native_work_id=incoming_native)
      ORDER BY w.id FOR UPDATE
    LOOP
      IF target IS NOT NULL OR coalesce(candidate.source_platform,'douyin') <> p_platform
         OR (candidate.platform_work_id IS NOT NULL AND candidate.platform_work_id <> item.external_id)
         OR (candidate.native_work_id IS NOT NULL AND incoming_native IS NOT NULL AND candidate.native_work_id<>incoming_native) THEN
        RAISE EXCEPTION 'WORK_CONFLICT';
      END IF;
      IF candidate.source_author_uid IS NOT NULL AND item.author_uid IS NOT NULL AND candidate.source_author_uid <> item.author_uid THEN
        RAISE EXCEPTION 'WORK_AUTHOR_CONFLICT';
      END IF;
      IF candidate.author_person_id IS NOT NULL AND item.author_uid IS NOT NULL THEN
        PERFORM 1 FROM social_accounts a WHERE a.platform=p_platform AND a.external_uid=item.author_uid
          AND a.status='ACTIVE' AND a.person_id<>candidate.author_person_id FOR SHARE;
        IF FOUND THEN RAISE EXCEPTION 'WORK_AUTHOR_CONFLICT'; END IF;
      END IF;
      target := candidate.id;
    END LOOP;
    IF target IS NULL THEN
      INSERT INTO works(work_url,url_hash,source_platform,platform_work_id,source_title,source_author,source_author_uid,published_at)
        VALUES(item.url,item.url_hash,p_platform,item.external_id,item.title,item.author_name,item.author_uid,item.published_at);
    ELSE
      UPDATE works SET source_platform=p_platform, platform_work_id=item.external_id,
        source_title=coalesce(item.title,source_title), source_author=coalesce(item.author_name,source_author),
        source_author_uid=coalesce(item.author_uid,source_author_uid), published_at=coalesce(item.published_at,published_at),
        work_url=CASE WHEN author_person_id IS NULL THEN item.url ELSE work_url END,
        url_hash=CASE WHEN author_person_id IS NULL THEN item.url_hash ELSE url_hash END
        WHERE id=target;
    END IF;
  END LOOP;
  FOR item IN SELECT * FROM jsonb_to_recordset(p_comments) AS r(
    work_id text, external_id text, nickname text, author_uid text, content text, category text, url text, published_at timestamptz)
  LOOP
    active_source := item.work_id;
    SELECT id INTO target FROM works WHERE source_platform=p_platform AND platform_work_id=item.work_id;
    IF target IS NULL THEN RAISE EXCEPTION 'WORK_MISSING'; END IF;
    active_source := item.external_id;
    INSERT INTO comments(work_id,platform_comment_id,nickname,external_uid,content,category,comment_url,published_at)
      VALUES(target,item.external_id,item.nickname,item.author_uid,item.content,coalesce(item.category,'其他'),item.url,item.published_at)
      ON CONFLICT(work_id,platform_comment_id) DO UPDATE SET nickname=excluded.nickname,
        external_uid=coalesce(excluded.external_uid,comments.external_uid), content=excluded.content,
        category=coalesce(item.category,comments.category), comment_url=coalesce(excluded.comment_url,comments.comment_url),
        published_at=coalesce(excluded.published_at,comments.published_at)
      WHERE comments.external_uid IS NULL OR excluded.external_uid IS NULL OR comments.external_uid=excluded.external_uid
      RETURNING id INTO saved_comment;
    IF saved_comment IS NULL THEN RAISE EXCEPTION 'AUTHOR_CONFLICT'; END IF;
  END LOOP;
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES
    (p_actor,'content_import',p_platform,'IMPORT_PAGE',
     jsonb_build_object('works',jsonb_array_length(p_works),'comments',jsonb_array_length(p_comments)));
  RETURN QUERY SELECT 'OK'::text, NULL::text;
EXCEPTION WHEN raise_exception THEN
  RETURN QUERY SELECT SQLERRM, active_source;
WHEN unique_violation THEN
  RETURN QUERY SELECT 'WORK_CONFLICT'::text, active_source;
END;
$$;

CREATE OR REPLACE FUNCTION public.socialtask_link_comment_customer(p_actor bigint, p_comment bigint, p_customer bigint)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE work bigint;
BEGIN
  PERFORM 1 FROM users WHERE id=p_actor AND active AND role IN ('admin','manager') FOR SHARE;
  IF NOT FOUND THEN RETURN 'FORBIDDEN'; END IF;
  PERFORM 1 FROM customers WHERE id=p_customer AND status<>'MERGED' FOR SHARE;
  IF NOT FOUND THEN RETURN 'NO_CUSTOMER'; END IF;
  SELECT work_id INTO work FROM comments WHERE id=p_comment FOR SHARE;
  IF NOT FOUND THEN RETURN 'NO_COMMENT'; END IF;
  INSERT INTO customer_sources(customer_id,work_id,comment_id,source_key)
    VALUES(p_customer,work,p_comment,format('W%s-C%s',work,p_comment)) ON CONFLICT(customer_id,source_key) DO NOTHING;
  IF FOUND THEN
    INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
      VALUES(p_actor,'comment',p_comment::text,'LINK_CUSTOMER',jsonb_build_object('customer_id',p_customer,'work_id',work));
  END IF;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.socialtask_import_content_page(bigint,text,jsonb,jsonb),
  public.socialtask_link_comment_customer(bigint,bigint,bigint) FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS work_publish_claims (
  id bigserial PRIMARY KEY, work_id bigint NOT NULL REFERENCES works(id), task_id bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  person_id bigint NOT NULL REFERENCES people(id), assignee_version integer NOT NULL,
  work_hash char(64) NOT NULL, author_uid text NOT NULL, state text NOT NULL DEFAULT 'PENDING'
    CHECK(state IN ('PENDING','APPROVED','REJECTED','USED')),
  requested_by bigint NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by bigint REFERENCES users(id), reviewed_at timestamptz, reason text,
  UNIQUE(work_id, task_id, person_id, assignee_version, work_hash, author_uid)
);
ALTER TABLE work_publish_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE work_publish_claims FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE work_publish_claims_id_seq FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.socialtask_review_publish_claim(
  p_actor bigint,p_work bigint,p_claim bigint,p_decision text,p_reason text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  request work_publish_claims%ROWTYPE;
  job tasks%ROWTYPE;
  item works%ROWTYPE;
  known_owner bigint;
BEGIN
  PERFORM 1 FROM users WHERE id=p_actor AND active AND role IN ('admin','manager') FOR SHARE;
  IF NOT FOUND THEN RETURN 'FORBIDDEN'; END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('APPROVED','REJECTED') OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 4 AND 500 THEN RETURN 'INVALID'; END IF;
  SELECT * INTO request FROM work_publish_claims WHERE id=p_claim AND work_id=p_work;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  SELECT * INTO job FROM tasks WHERE id=request.task_id FOR UPDATE;
  SELECT * INTO item FROM works WHERE id=p_work FOR UPDATE;
  SELECT * INTO request FROM work_publish_claims WHERE id=p_claim FOR UPDATE;
  IF request.id IS NULL OR request.state<>'PENDING' OR job.id IS NULL OR job.type<>'PUBLISH' OR job.status NOT IN ('PENDING','REWORK')
    OR job.assignee_version<>request.assignee_version OR job.assignee_id<>request.person_id
    OR item.task_id IS NOT NULL OR item.author_person_id IS NOT NULL OR item.source_platform IS DISTINCT FROM 'douyin'
    OR item.url_hash<>request.work_hash OR coalesce(item.source_author_uid,'')<>request.author_uid THEN RETURN 'STALE'; END IF;
  IF p_decision='APPROVED' THEN
    LOCK TABLE social_accounts IN SHARE MODE;
    SELECT person_id INTO known_owner FROM social_accounts WHERE platform=item.source_platform AND external_uid=item.source_author_uid AND status='ACTIVE';
    IF known_owner IS NOT NULL AND known_owner<>request.person_id THEN RETURN 'OWNER'; END IF;
    IF EXISTS(SELECT 1 FROM work_publish_claims c JOIN tasks t ON t.id=c.task_id
      WHERE c.work_id=p_work AND c.id<>p_claim AND c.state='APPROVED' AND c.work_hash=item.url_hash AND c.author_uid=request.author_uid
      AND t.assignee_id=c.person_id AND t.assignee_version=c.assignee_version AND t.status IN ('PENDING','REWORK')) THEN RETURN 'RESERVED'; END IF;
  END IF;
  UPDATE work_publish_claims SET state=p_decision,reviewed_by=p_actor,reviewed_at=now(),reason=btrim(p_reason) WHERE id=p_claim;
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(p_actor,'work',p_work::text,'REVIEW_PUBLISH_CLAIM',
    jsonb_build_object('claim_id',p_claim,'task_id',job.id,'requested_by',request.requested_by,'assignee_id',request.person_id,
      'assignee_version',request.assignee_version,'work_url',item.work_url,'work_hash',request.work_hash,'source_author_uid',request.author_uid,
      'decision',p_decision,'reason',btrim(p_reason)));
  RETURN 'OK';
END;
$$;

-- Keep the established submission transitions for every task type. The wrapper prepares an
-- archive association within that same transaction before forwarding the original submission.
DO $$ BEGIN
  IF to_regprocedure('public.socialtask_task_submit_20261203(bigint,bigint,bigint,integer,jsonb,bigint,text,text)') IS NULL THEN
    ALTER FUNCTION public.socialtask_task_submit(bigint,bigint,bigint,integer,jsonb,bigint,text,text) RENAME TO socialtask_task_submit_20261203;
  END IF;
END $$;
CREATE OR REPLACE FUNCTION public.socialtask_task_submit(p_task bigint,p_actor_user bigint,p_actor_person bigint,
  p_expected_version integer,p_payload jsonb,p_attachment bigint,p_work_url text,p_work_hash text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  job tasks%ROWTYPE;
  item works%ROWTYPE;
  prior works%ROWTYPE;
  retained works%ROWTYPE;
  matched works%ROWTYPE;
  incoming_native text;
  legacy_url text;
  legacy_hash text;
  known_owner bigint;
  claim work_publish_claims%ROWTYPE;
  adopted boolean := false;
  result text;
BEGIN
  SELECT * INTO job FROM tasks WHERE id=p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF job.type='PUBLISH' THEN
    IF p_actor_person IS DISTINCT FROM job.assignee_id OR NOT EXISTS(
      SELECT 1 FROM users WHERE id=p_actor_user AND person_id=p_actor_person AND active
    ) THEN RETURN 'FORBIDDEN'; END IF;
    IF job.status NOT IN ('PENDING','REWORK') THEN RETURN 'INVALID_STATE'; END IF;
    IF p_expected_version IS NOT NULL AND p_expected_version<>job.version THEN RETURN 'VERSION'; END IF;
    -- Same lock as imports: the URL cannot appear between checking its owner and binding it.
    PERFORM pg_advisory_xact_lock(194063, hashtext('douyin'));
    incoming_native := public.socialtask_work_native_key('douyin',p_work_url,NULL);
    FOR matched IN SELECT w.* FROM works w WHERE w.url_hash=p_work_hash OR w.native_work_id=incoming_native ORDER BY w.id FOR UPDATE LOOP
      IF item.id IS NOT NULL THEN RETURN 'WORK_IDENTITY_CONFLICT'; END IF;
      item := matched;
    END LOOP;
    -- Older publishers removed the query and trailing slash from every non-root link.
    -- Keep reservations made under that canonicalization when a newer link carries a query.
    legacy_url := rtrim(split_part(split_part(p_work_url,'?',1),'#',1),'/');
    legacy_hash := encode(sha256(convert_to(legacy_url,'UTF8')),'hex');
    IF legacy_hash<>p_work_hash THEN
      SELECT * INTO retained FROM works WHERE url_hash=legacy_hash AND author_person_id IS NOT NULL FOR UPDATE;
      IF retained.id IS NOT NULL AND retained.task_id IS DISTINCT FROM p_task THEN RETURN 'WORK_CONFLICT'; END IF;
      IF retained.id IS NOT NULL AND item.id IS NOT NULL AND retained.id<>item.id THEN RETURN 'WORK_IDENTITY_CONFLICT'; END IF;
      IF item.id IS NULL AND retained.id IS NOT NULL THEN
        item := retained;
        p_work_hash := legacy_hash;
        p_work_url := retained.work_url;
      END IF;
    END IF;
    IF item.id IS NOT NULL THEN
      p_work_hash := item.url_hash;
      p_work_url := item.work_url;
    ELSIF incoming_native IS NULL THEN
      RETURN 'WORK_NEEDS_NATIVE_LINK';
    END IF;
    SELECT * INTO prior FROM works WHERE task_id=p_task FOR UPDATE;
    IF item.task_id=p_task AND item.author_person_id IS DISTINCT FROM p_actor_person THEN RETURN 'WORK_OWNER_CONFLICT'; END IF;
    IF item.task_id=p_task AND item.source_author_uid IS NOT NULL THEN
      PERFORM 1 FROM social_accounts WHERE platform=item.source_platform AND external_uid=item.source_author_uid
        AND status='ACTIVE' AND person_id<>p_actor_person FOR SHARE;
      IF FOUND THEN RETURN 'WORK_OWNER_CONFLICT'; END IF;
    END IF;
    IF item.id IS NOT NULL AND item.task_id IS DISTINCT FROM p_task THEN
      -- Archived internal works keep their author when their task is deleted.
      IF item.task_id IS NOT NULL OR item.author_person_id IS NOT NULL OR item.source_platform IS DISTINCT FROM 'douyin' THEN RETURN 'WORK_CONFLICT'; END IF;
      LOCK TABLE social_accounts IN SHARE MODE;
      SELECT person_id INTO known_owner FROM social_accounts WHERE platform=item.source_platform AND external_uid=item.source_author_uid AND status='ACTIVE';
      IF known_owner IS NOT NULL AND known_owner<>p_actor_person THEN RETURN 'WORK_OWNER_CONFLICT'; END IF;
      IF EXISTS(SELECT 1 FROM work_publish_claims c JOIN tasks t ON t.id=c.task_id
        WHERE c.work_id=item.id AND c.task_id<>p_task AND c.state='APPROVED' AND c.work_hash=item.url_hash
        AND c.author_uid=coalesce(item.source_author_uid,'') AND t.assignee_id=c.person_id
        AND t.assignee_version=c.assignee_version AND t.status IN ('PENDING','REWORK')) THEN RETURN 'WORK_CLAIM_RESERVED'; END IF;
      SELECT * INTO claim FROM work_publish_claims WHERE work_id=item.id AND task_id=p_task AND person_id=p_actor_person
        AND assignee_version=job.assignee_version AND work_hash=item.url_hash AND author_uid=coalesce(item.source_author_uid,'') FOR UPDATE;
      IF claim.state='REJECTED' THEN RETURN 'WORK_OWNER_REJECTED'; END IF;
      IF known_owner IS NULL AND claim.state IS DISTINCT FROM 'APPROVED' THEN
        IF claim.id IS NULL THEN
          INSERT INTO work_publish_claims(work_id,task_id,person_id,assignee_version,work_hash,author_uid,requested_by)
          VALUES(item.id,p_task,p_actor_person,job.assignee_version,item.url_hash,coalesce(item.source_author_uid,''),p_actor_user);
        END IF;
        RETURN 'WORK_OWNER_REVIEW';
      END IF;
      IF prior.id IS NOT NULL THEN UPDATE works SET task_id=NULL WHERE id=prior.id; END IF;
      UPDATE works SET task_id=p_task,author_person_id=p_actor_person WHERE id=item.id;
      UPDATE tasks SET work_id=item.id WHERE id=p_task;
      adopted := true;
    ELSIF item.id IS NULL AND prior.id IS NOT NULL AND (prior.author_person_id IS DISTINCT FROM p_actor_person OR prior.source_platform IS NOT NULL OR EXISTS(SELECT 1 FROM comments WHERE work_id=prior.id)
       OR EXISTS(SELECT 1 FROM customer_sources WHERE work_id=prior.id)) THEN
      -- A different work URL on rework must not move existing comments/evidence to a different post.
      UPDATE works SET task_id=NULL WHERE id=prior.id;
    END IF;
  END IF;
  result := public.socialtask_task_submit_20261203(p_task,p_actor_user,p_actor_person,p_expected_version,p_payload,p_attachment,p_work_url,p_work_hash);
  IF result<>'OK' THEN RAISE SQLSTATE 'ST001' USING MESSAGE=result; END IF;
  IF adopted THEN
    UPDATE work_publish_claims SET state='USED' WHERE id=claim.id AND state='APPROVED';
    INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(p_actor_user,'work',item.id::text,'ADOPT_PUBLISH_WORK',
      jsonb_build_object('task_id',p_task,'assignee_id',p_actor_person,'source_author_uid',item.source_author_uid,
                         'claim_id',claim.id,'basis',CASE WHEN known_owner IS NULL THEN 'ADMIN_REVIEW' ELSE 'ACTIVE_AUTHOR_UID' END));
  END IF;
  RETURN 'OK';
EXCEPTION WHEN SQLSTATE 'ST001' THEN RETURN SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.socialtask_task_submit(bigint,bigint,bigint,integer,jsonb,bigint,text,text),
  public.socialtask_task_submit_20261203(bigint,bigint,bigint,integer,jsonb,bigint,text,text),
  public.socialtask_review_publish_claim(bigint,bigint,bigint,text,text) FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
