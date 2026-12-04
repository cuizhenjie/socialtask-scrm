BEGIN;
-- Complete, corporation-scoped directory snapshots; local CRM fields remain owned by operators.
CREATE TABLE IF NOT EXISTS wecom_directory_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), corp_id text NOT NULL, scope text NOT NULL CHECK(scope IN ('organization','customers')),
 actor_id bigint NOT NULL REFERENCES users(id), status text NOT NULL DEFAULT 'RUNNING',
 version integer NOT NULL DEFAULT 0, source_ids text[] NOT NULL DEFAULT '{}', position integer NOT NULL DEFAULT 0,
 cursor_token text NOT NULL DEFAULT '', result jsonb NOT NULL DEFAULT '{}', error text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE wecom_directory_runs ADD COLUMN IF NOT EXISTS credential_scope text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_sync_running ON wecom_directory_runs(corp_id,scope) WHERE status='RUNNING';
CREATE TABLE IF NOT EXISTS wecom_directory_stage (
 run_id uuid NOT NULL REFERENCES wecom_directory_runs(id) ON DELETE CASCADE,
 kind text NOT NULL, item_key text NOT NULL, peer text NOT NULL DEFAULT '', data jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(run_id,kind,item_key,peer)
);
CREATE TABLE IF NOT EXISTS wecom_departments (
 corp_id text NOT NULL, department_id bigint NOT NULL, parent_id bigint NOT NULL, name text NOT NULL, sort_order bigint NOT NULL,
 PRIMARY KEY(corp_id,department_id)
);
ALTER TABLE people ADD COLUMN IF NOT EXISTS wecom_directory_corp text, ADD COLUMN IF NOT EXISTS wecom_directory_active boolean;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_scoped_member_uid ON people(wecom_directory_corp,wecom_userid) WHERE wecom_directory_corp IS NOT NULL AND wecom_userid IS NOT NULL;
CREATE TABLE IF NOT EXISTS wecom_department_members (
 corp_id text NOT NULL, department_id bigint NOT NULL, person_id bigint NOT NULL REFERENCES people(id),
 PRIMARY KEY(corp_id,department_id,person_id), FOREIGN KEY(corp_id,department_id) REFERENCES wecom_departments ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wecom_member_departments ON wecom_department_members(person_id);
CREATE TABLE IF NOT EXISTS wecom_external_contacts (
 corp_id text NOT NULL, external_userid text NOT NULL, customer_id bigint NOT NULL UNIQUE REFERENCES customers(id),
 name text NOT NULL DEFAULT '', avatar_url text NOT NULL DEFAULT '', company text NOT NULL DEFAULT '',
 active boolean NOT NULL DEFAULT true, PRIMARY KEY(corp_id,external_userid)
);
CREATE TABLE IF NOT EXISTS wecom_customer_followers (
 customer_id bigint NOT NULL REFERENCES wecom_external_contacts(customer_id) ON UPDATE CASCADE,
 userid text NOT NULL, remark text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, PRIMARY KEY(customer_id,userid)
);
CREATE INDEX IF NOT EXISTS idx_wecom_followers_by_member ON wecom_customer_followers(userid,customer_id) WHERE active;
CREATE TABLE IF NOT EXISTS customer_channel_profiles (
 customer_id bigint NOT NULL REFERENCES customers(id), platform varchar(32) NOT NULL, external_uid varchar(160),
 nickname varchar(160), avatar_url text, profile_url text, PRIMARY KEY(customer_id,platform)
);
CREATE TABLE IF NOT EXISTS customer_channel_profile_history (
 id bigserial PRIMARY KEY, customer_id bigint NOT NULL REFERENCES customers(id),
 source_customer_id bigint NOT NULL REFERENCES customers(id), platform varchar(32) NOT NULL,
 external_uid varchar(160), nickname varchar(160), avatar_url text, profile_url text,
 recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_channel_history ON customer_channel_profile_history(customer_id);
ALTER TABLE customer_channel_profile_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON customer_channel_profile_history FROM PUBLIC,anon,authenticated;
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_channel_uid ON customer_channel_profiles(platform,external_uid) WHERE external_uid IS NOT NULL;

ALTER TABLE wecom_directory_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE wecom_directory_stage ENABLE ROW LEVEL SECURITY;
ALTER TABLE wecom_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE wecom_department_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE wecom_external_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE wecom_customer_followers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_channel_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wecom_directory_runs,wecom_directory_stage,wecom_departments,wecom_department_members,wecom_external_contacts,wecom_customer_followers,customer_channel_profiles FROM PUBLIC,anon,authenticated;

-- The existing SQL gateway uses separate HTTP transactions. Stage and advance by version in one database transaction.
CREATE OR REPLACE FUNCTION public.socialtask_directory_page(
 job uuid, expected_version integer, items jsonb, new_sources jsonb, advance integer, next_token text, finished boolean
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
 r wecom_directory_runs%ROWTYPE;
 counts jsonb;
BEGIN
 SELECT * INTO r FROM wecom_directory_runs WHERE id=job FOR UPDATE;
 IF NOT FOUND OR r.status<>'RUNNING' OR r.version<>expected_version THEN RETURN 'STALE'; END IF;
 IF next_token<>'' THEN
   INSERT INTO wecom_directory_stage(run_id,kind,item_key,peer) VALUES(job,'cursor',md5(next_token),r.position::text) ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN RETURN 'CURSOR_LOOP'; END IF;
 END IF;
 INSERT INTO wecom_directory_stage(run_id,kind,item_key,peer,data)
 SELECT DISTINCT ON (j.kind,j.key,j.peer) job,j.kind,j.key,j.peer,j.data
 FROM jsonb_to_recordset(items) j(kind text,key text,peer text,data jsonb)
 ON CONFLICT(run_id,kind,item_key,peer) DO UPDATE SET data=EXCLUDED.data;
 UPDATE wecom_directory_runs SET
  source_ids=CASE WHEN new_sources IS NULL THEN source_ids ELSE ARRAY(SELECT jsonb_array_elements_text(new_sources)) END,
  position=position+advance,cursor_token=next_token,version=version+1,updated_at=now() WHERE id=job;
 IF NOT finished THEN RETURN 'NEXT'; END IF;

 IF r.scope='organization' THEN
   -- Department membership already tied to this local person is evidence of ownership.
   -- A matching UserID in a newly fetched corporation supplies no evidence about a legacy account.
   LOCK TABLE people IN SHARE ROW EXCLUSIVE MODE;
   UPDATE people p SET wecom_directory_corp=r.corp_id WHERE p.wecom_directory_corp IS NULL
     AND EXISTS(SELECT 1 FROM wecom_department_members dm WHERE dm.person_id=p.id AND dm.corp_id=r.corp_id)
     AND NOT EXISTS(SELECT 1 FROM wecom_department_members dm WHERE dm.person_id=p.id AND dm.corp_id<>r.corp_id)
     AND NOT EXISTS(SELECT 1 FROM people other WHERE other.wecom_userid=p.wecom_userid AND other.wecom_directory_corp=r.corp_id);
   IF EXISTS (SELECT s.item_key FROM wecom_directory_stage s JOIN people p ON p.wecom_userid=s.item_key
              WHERE s.run_id=job AND s.kind='member' AND p.wecom_directory_corp=r.corp_id GROUP BY s.item_key
              HAVING count(*)>1) THEN
     RAISE EXCEPTION 'Ambiguous WeCom employee binding' USING ERRCODE='23514';
   END IF;
   DELETE FROM wecom_departments WHERE corp_id=r.corp_id;
   INSERT INTO wecom_departments(corp_id,department_id,parent_id,name,sort_order)
    SELECT r.corp_id,item_key::bigint,(data->>'parent')::bigint,data->>'name',(data->>'order')::bigint
    FROM wecom_directory_stage WHERE run_id=job AND kind='department';
   INSERT INTO people(person_no,name,person_type,wecom_userid,identity_type,wecom_directory_corp,wecom_directory_active)
    SELECT 'WX-'||md5(r.corp_id||':'||s.item_key),s.data->>'name','support',s.item_key,'企业成员',r.corp_id,(s.data->>'active')::boolean
    FROM wecom_directory_stage s WHERE s.run_id=job AND s.kind='member' AND NOT EXISTS (SELECT 1 FROM people p WHERE p.wecom_userid=s.item_key AND p.wecom_directory_corp=r.corp_id);
   UPDATE people p SET name=COALESCE(NULLIF(s.data->>'name',''),p.name),wecom_directory_active=(s.data->>'active')::boolean,wecom_directory_corp=r.corp_id
    FROM wecom_directory_stage s WHERE s.run_id=job AND s.kind='member' AND p.wecom_userid=s.item_key AND p.wecom_directory_corp=r.corp_id;
   UPDATE people p SET wecom_directory_active=false WHERE p.wecom_directory_corp=r.corp_id AND p.wecom_directory_active IS DISTINCT FROM false AND p.wecom_userid IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM wecom_directory_stage s WHERE s.run_id=job AND s.kind='member' AND s.item_key=p.wecom_userid);
   UPDATE sessions ses SET revoked=true FROM users u JOIN people p ON p.id=u.person_id
    WHERE ses.user_id=u.id AND ses.auth_method='WECOM' AND NOT ses.revoked AND p.wecom_directory_corp=r.corp_id AND p.wecom_directory_active IS FALSE;
   INSERT INTO wecom_department_members(corp_id,department_id,person_id)
    SELECT r.corp_id,s.peer::bigint,p.id FROM wecom_directory_stage s JOIN people p ON p.wecom_userid=s.item_key
    WHERE s.run_id=job AND s.kind='membership' AND p.wecom_directory_corp=r.corp_id;
 ELSE
   LOCK TABLE wecom_external_contacts IN SHARE ROW EXCLUSIVE MODE;
   INSERT INTO customers(customer_no,nickname,status,segment_id)
    SELECT 'WX-'||md5(r.corp_id||':'||s.item_key),s.data->>'name','NEW',(SELECT id FROM customer_segments WHERE name='未分组')
    FROM wecom_directory_stage s WHERE s.run_id=job AND s.kind='customer'
    AND NOT EXISTS(SELECT 1 FROM wecom_external_contacts e WHERE e.corp_id=r.corp_id AND e.external_userid=s.item_key);
   -- Refresh a provider-derived display name only while it still matches the previous snapshot.
   UPDATE customers c SET nickname=s.data->>'name' FROM wecom_external_contacts e
    JOIN wecom_directory_stage s ON s.run_id=job AND s.kind='customer' AND s.item_key=e.external_userid
    WHERE e.corp_id=r.corp_id AND c.id=e.customer_id AND c.nickname=e.name AND c.nickname<>s.data->>'name';
   INSERT INTO wecom_external_contacts(corp_id,external_userid,customer_id,name,avatar_url,company)
    SELECT r.corp_id,s.item_key,COALESCE(e.customer_id,c.id),s.data->>'name',s.data->>'avatar',s.data->>'company'
    FROM wecom_directory_stage s LEFT JOIN wecom_external_contacts e ON e.corp_id=r.corp_id AND e.external_userid=s.item_key
    LEFT JOIN customers c ON c.customer_no='WX-'||md5(r.corp_id||':'||s.item_key)
    WHERE s.run_id=job AND s.kind='customer'
    ON CONFLICT(corp_id,external_userid) DO UPDATE SET active=true,name=EXCLUDED.name,avatar_url=EXCLUDED.avatar_url,company=EXCLUDED.company;
   UPDATE wecom_external_contacts e SET active=false WHERE e.corp_id=r.corp_id AND e.active AND NOT EXISTS
    (SELECT 1 FROM wecom_directory_stage s WHERE s.run_id=job AND s.kind='customer' AND s.item_key=e.external_userid);
   INSERT INTO wecom_customer_followers(customer_id,userid,remark)
    SELECT e.customer_id,s.peer,s.data->>'remark' FROM wecom_directory_stage s
    JOIN wecom_external_contacts e ON e.corp_id=r.corp_id AND e.external_userid=s.item_key WHERE s.run_id=job AND s.kind='follower'
    ON CONFLICT(customer_id,userid) DO UPDATE SET active=true,remark=EXCLUDED.remark;
   UPDATE wecom_customer_followers f SET active=false FROM wecom_external_contacts e
    WHERE f.customer_id=e.customer_id AND e.corp_id=r.corp_id AND f.active AND NOT EXISTS
    (SELECT 1 FROM wecom_directory_stage s WHERE s.run_id=job AND s.kind='follower' AND s.item_key=e.external_userid AND s.peer=f.userid);
 END IF;
 SELECT coalesce(jsonb_object_agg(kind,n),'{}') INTO counts FROM (SELECT kind,count(*) n FROM wecom_directory_stage WHERE run_id=job AND kind<>'cursor' GROUP BY kind) totals;
 UPDATE wecom_directory_runs SET status='COMPLETE',result=counts,source_ids='{}',updated_at=now() WHERE id=job;
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(r.actor_id,'wecom_directory',job::text,'SYNC',counts||jsonb_build_object('scope',r.scope));
 DELETE FROM wecom_directory_stage WHERE run_id=job;
 RETURN 'COMPLETE';
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_directory_page(uuid,integer,jsonb,jsonb,integer,text,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- The CRM merge transaction moves the external identity and channel profiles with the customer's history.
CREATE OR REPLACE FUNCTION public.socialtask_merge_customer_channels() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.merged_into_id IS NOT NULL AND OLD.merged_into_id IS DISTINCT FROM NEW.merged_into_id THEN
   IF OLD.do_not_contact OR OLD.status='REFUSED' THEN
     UPDATE customers SET contact_allowed=false,do_not_contact=true,status='REFUSED' WHERE id=NEW.merged_into_id;
   ELSIF NOT OLD.contact_allowed AND EXISTS(SELECT 1 FROM wecom_external_contacts WHERE customer_id=OLD.id) THEN
     UPDATE customers SET contact_allowed=false WHERE id=NEW.merged_into_id;
   END IF;
   -- One current profile per channel. The source values stay searchable as aliases with merge provenance.
   UPDATE customer_channel_profile_history SET customer_id=NEW.merged_into_id WHERE customer_id=NEW.id;
   INSERT INTO customer_channel_profile_history(customer_id,source_customer_id,platform,external_uid,nickname,avatar_url,profile_url)
   SELECT NEW.merged_into_id,NEW.id,s.platform,s.external_uid,s.nickname,s.avatar_url,s.profile_url FROM customer_channel_profiles s
    JOIN customer_channel_profiles t ON t.customer_id=NEW.merged_into_id AND t.platform=s.platform WHERE s.customer_id=NEW.id;
   DELETE FROM customer_channel_profiles s USING customer_channel_profiles t
    WHERE s.customer_id=NEW.id AND t.customer_id=NEW.merged_into_id AND t.platform=s.platform;
   UPDATE wecom_external_contacts SET customer_id=NEW.merged_into_id WHERE customer_id=NEW.id;
   UPDATE customer_channel_profiles SET customer_id=NEW.merged_into_id WHERE customer_id=NEW.id;
 END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_merge_customer_channels ON customers;
CREATE TRIGGER trg_merge_customer_channels BEFORE UPDATE OF merged_into_id ON customers FOR EACH ROW EXECUTE FUNCTION public.socialtask_merge_customer_channels();
REVOKE ALL ON FUNCTION public.socialtask_merge_customer_channels() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.socialtask_save_customer_profile(
 target bigint, channel text, uid text, label text, avatar text, link text, actor bigint
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
 old_profile customer_channel_profiles%ROWTYPE;
 target_status text;
BEGIN
 SELECT status INTO target_status FROM customers WHERE id=target FOR UPDATE;
 IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
 IF target_status='MERGED' THEN RETURN 'MERGED'; END IF;
 SELECT * INTO old_profile FROM customer_channel_profiles WHERE customer_id=target AND platform=channel;
 IF EXISTS (
   SELECT 1 FROM customer_identities i JOIN (VALUES ('UID',uid),('PROFILE',link)) v(kind,val)
    ON i.identity_kind=v.kind AND i.identity_hash=encode(sha256(convert_to(v.val,'UTF8')),'hex')
   WHERE i.platform=channel AND i.customer_id<>target
 ) THEN RETURN 'CONFLICT'; END IF;

 DELETE FROM customer_identities i USING (VALUES ('UID',old_profile.external_uid,uid),('PROFILE',old_profile.profile_url,link)) v(kind,prior,current_val)
  WHERE i.customer_id=target AND i.platform=channel AND i.identity_kind=v.kind AND v.prior IS DISTINCT FROM v.current_val
  AND i.identity_hash=encode(sha256(convert_to(v.prior,'UTF8')),'hex');
 IF coalesce(uid,label,avatar,link) IS NULL THEN
   DELETE FROM customer_channel_profiles WHERE customer_id=target AND platform=channel;
 ELSE
   INSERT INTO customer_channel_profiles(customer_id,platform,external_uid,nickname,avatar_url,profile_url)
   VALUES(target,channel,uid,label,avatar,link) ON CONFLICT(customer_id,platform) DO UPDATE SET
   external_uid=EXCLUDED.external_uid,nickname=EXCLUDED.nickname,avatar_url=EXCLUDED.avatar_url,profile_url=EXCLUDED.profile_url;
   INSERT INTO customer_identities(customer_id,platform,identity_kind,identity_hash,verified,verification_source)
    SELECT target,channel,v.kind,encode(sha256(convert_to(v.val,'UTF8')),'hex'),false,'PENDING_REVIEW'
    FROM (VALUES ('UID',uid),('PROFILE',link)) v(kind,val) WHERE v.val IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM customer_identities i WHERE i.customer_id=target AND i.platform=channel AND i.identity_kind=v.kind
      AND i.identity_hash=encode(sha256(convert_to(v.val,'UTF8')),'hex')
    );
 END IF;
 IF (old_profile.external_uid IS DISTINCT FROM uid OR old_profile.profile_url IS DISTINCT FROM link) THEN
   UPDATE customers SET identity_status=CASE
    WHEN EXISTS (SELECT 1 FROM customer_identities WHERE customer_id=target AND NOT verified) THEN 'PENDING'
    WHEN EXISTS (SELECT 1 FROM customer_identities WHERE customer_id=target AND verified) THEN 'VERIFIED'
    ELSE 'UNVERIFIED' END WHERE id=target AND identity_status<>'CONFLICT';
 END IF;
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(actor,'customer',target::text,'CHANNEL_PROFILE',jsonb_build_object('platform',channel));
 RETURN 'OK';
END; $$;

CREATE OR REPLACE FUNCTION public.socialtask_classify_customers(ids jsonb, segment bigint, tags_json jsonb, replace_tags boolean, actor bigint)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE cust bigint[] := ARRAY(SELECT jsonb_array_elements_text(ids)::bigint);
        tags bigint[] := ARRAY(SELECT jsonb_array_elements_text(tags_json)::bigint);
BEGIN
 PERFORM id FROM customers WHERE id=ANY(cust) ORDER BY id FOR UPDATE;
 IF (SELECT count(*) FROM customers WHERE id=ANY(cust) AND status<>'MERGED')<>cardinality(cust) THEN RETURN 'CUSTOMER'; END IF;
 IF segment IS NOT NULL AND NOT EXISTS(SELECT 1 FROM customer_segments WHERE id=segment AND active) THEN RETURN 'SEGMENT'; END IF;
 IF (SELECT count(*) FROM customer_tags WHERE id=ANY(tags))<>cardinality(tags) THEN RETURN 'TAGS'; END IF;
 IF NOT replace_tags AND EXISTS (
   SELECT 1 FROM (SELECT customer_id,tag_id FROM customer_tag_links WHERE customer_id=ANY(cust)
    UNION SELECT c,t FROM unnest(cust) c CROSS JOIN unnest(tags) t) links GROUP BY customer_id HAVING count(*)>30
 ) THEN RETURN 'TAGS'; END IF;
 IF segment IS NOT NULL THEN UPDATE customers SET segment_id=segment WHERE id=ANY(cust); END IF;
 IF replace_tags THEN DELETE FROM customer_tag_links WHERE customer_id=ANY(cust); END IF;
 INSERT INTO customer_tag_links(customer_id,tag_id) SELECT c,t FROM unnest(cust) c CROSS JOIN unnest(tags) t ON CONFLICT DO NOTHING;
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
  SELECT actor,'customer',c::text,'CLASSIFY',jsonb_build_object('segment_id',segment,'tag_ids',tags_json,'replace_tags',replace_tags) FROM unnest(cust) c;
 RETURN 'OK';
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_save_customer_profile(bigint,text,text,text,text,text,bigint),public.socialtask_classify_customers(jsonb,bigint,jsonb,boolean,bigint) FROM PUBLIC,anon,authenticated,service_role;

-- A member must resolve to one account for WeCom OAuth. Serialize concurrent login provisioning.
CREATE OR REPLACE FUNCTION public.socialtask_provision_member(member_id bigint,login_name text,pass_hash text)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
 p people%ROWTYPE;
 u users%ROWTYPE;
 result_id bigint;
BEGIN
 SELECT * INTO p FROM people WHERE id=member_id FOR UPDATE;
 IF NOT FOUND OR p.status<>'ACTIVE' OR p.wecom_directory_active IS FALSE THEN RETURN -1; END IF;
 IF p.person_type NOT IN ('author','creator','assistant','support') THEN RETURN -2; END IF;
 IF (SELECT count(*) FROM users WHERE person_id=member_id)>1 THEN RETURN -2; END IF;
 SELECT * INTO u FROM users WHERE person_id=member_id FOR UPDATE;
 IF FOUND THEN
   IF u.active OR u.role<>p.person_type THEN RETURN -2; END IF;
   UPDATE sessions SET revoked=true WHERE user_id=u.id;
   UPDATE users SET username=login_name,password_hash=pass_hash,active=true WHERE id=u.id;
   RETURN u.id;
 END IF;
 INSERT INTO users(username,password_hash,role,person_id) VALUES(login_name,pass_hash,p.person_type,member_id) RETURNING id INTO result_id;
 RETURN result_id;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_provision_member(bigint,text,text) FROM PUBLIC,anon,authenticated,service_role;

-- Store the CRM record, legacy identity keys, visible channel data and provenance in one transaction.
CREATE OR REPLACE FUNCTION public.socialtask_record_customer(
 reference text, display_name text, permitted boolean, basis text, uid text, link text, source_work bigint, source_comment bigint, actor bigint
) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
 linked_work bigint;
 target bigint;
 matches integer;
 fingerprint record;
 identity_state text;
BEGIN
 IF source_comment IS NOT NULL THEN
   SELECT work_id INTO linked_work FROM comments WHERE id=source_comment;
   IF NOT FOUND THEN RETURN -1; END IF;
   IF source_work IS NOT NULL AND source_work<>linked_work THEN RETURN -2; END IF;
   source_work:=linked_work;
 END IF;
 IF source_work IS NOT NULL AND NOT EXISTS(SELECT 1 FROM works WHERE id=source_work) THEN RETURN -1; END IF;
 FOR fingerprint IN SELECT kind,val FROM (VALUES ('UID',uid),('PROFILE',link)) v(kind,val) WHERE val IS NOT NULL ORDER BY kind LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended('crm/douyin/'||fingerprint.kind||'/'||fingerprint.val,0));
 END LOOP;
 SELECT count(DISTINCT i.customer_id),min(i.customer_id) INTO matches,target FROM customer_identities i
 JOIN (VALUES ('UID',uid),('PROFILE',link)) v(kind,val)
  ON i.identity_kind=v.kind AND i.identity_hash=encode(sha256(convert_to(v.val,'UTF8')),'hex')
 WHERE i.platform='douyin';
 IF matches>1 THEN RETURN -3; END IF;
 IF target IS NULL THEN
   identity_state:=CASE WHEN uid IS NULL AND link IS NULL THEN 'UNVERIFIED' ELSE 'PENDING' END;
   INSERT INTO customers(customer_no,nickname,status,contact_allowed,consent_basis,identity_status,segment_id)
   VALUES(reference,display_name,'NEW',permitted,basis,identity_state,(SELECT id FROM customer_segments WHERE name='未分组')) RETURNING id INTO target;
   INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
    VALUES(actor,'customer',target::text,'CREATE',jsonb_build_object('identity_status',identity_state,'source_work_id',source_work,'source_comment_id',source_comment));
 ELSE
   PERFORM id FROM customers WHERE id=target AND status<>'MERGED' FOR UPDATE;
   IF NOT FOUND THEN RETURN -4; END IF;
   UPDATE customers SET identity_status='VERIFIED' WHERE id=target AND identity_status NOT IN ('VERIFIED','CONFLICT');
 END IF;
 INSERT INTO customer_identities(customer_id,platform,identity_kind,identity_hash,verified,verification_source,verified_at,verified_by)
 SELECT target,'douyin',v.kind,v.hash,matches>0,CASE WHEN matches>0 THEN 'MATCHED_EXISTING' ELSE 'PENDING_REVIEW' END,
  CASE WHEN matches>0 THEN now() END,CASE WHEN matches>0 THEN actor END
 FROM (VALUES ('UID',encode(sha256(convert_to(uid,'UTF8')),'hex')),('PROFILE',encode(sha256(convert_to(link,'UTF8')),'hex'))) v(kind,hash)
 WHERE v.hash IS NOT NULL AND NOT EXISTS(SELECT 1 FROM customer_identities i WHERE i.customer_id=target AND i.platform='douyin' AND i.identity_kind=v.kind AND i.identity_hash=v.hash);
 IF uid IS NOT NULL OR link IS NOT NULL THEN
   INSERT INTO customer_channel_profiles(customer_id,platform,external_uid,nickname,profile_url)
   VALUES(target,'douyin',uid,display_name,link) ON CONFLICT(customer_id,platform) DO NOTHING;
 END IF;
 IF source_work IS NOT NULL THEN
   INSERT INTO customer_sources(customer_id,work_id,comment_id,source_key)
   VALUES(target,source_work,source_comment,'W'||source_work||'-C'||coalesce(source_comment,0)) ON CONFLICT(customer_id,source_key) DO NOTHING;
 END IF;
 RETURN target;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_record_customer(text,text,boolean,text,text,text,bigint,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS wecom_corp_id text;
ALTER TABLE wecom_conversations ADD COLUMN IF NOT EXISTS wecom_corp_id text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_app_directory_peer ON wecom_conversations(channel,wecom_corp_id,peer_userid) WHERE channel='WECOM_APP';
DROP INDEX IF EXISTS uq_wecom_legacy_peer;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_legacy_unscoped_peer ON wecom_conversations(channel,peer_userid) WHERE channel<>'WECOM_BOT' AND wecom_corp_id IS NULL;

CREATE OR REPLACE FUNCTION public.socialtask_wecom_member_available(member people,corp text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=public,pg_temp AS $$
 SELECT member.status='ACTIVE' AND coalesce(member.wecom_userid,'')<>'' AND lower(member.wecom_userid)<>'@all'
   AND member.wecom_directory_active IS DISTINCT FROM false AND coalesce(member.wecom_directory_corp,'')=corp
$$;
REVOKE ALL ON FUNCTION public.socialtask_wecom_member_available(people,text) FROM PUBLIC,anon,authenticated,service_role;

-- A legacy record without corporate provenance is usable only by a standalone unscoped bot.
CREATE OR REPLACE FUNCTION public.socialtask_wecom_thread_in_scope(c wecom_conversations,corp text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN corp='' THEN c.channel='WECOM_BOT' AND coalesce(c.wecom_corp_id,'')=''
   ELSE c.wecom_corp_id=corp OR (c.wecom_corp_id IS NULL AND c.person_id IS NOT NULL AND EXISTS(
     SELECT FROM people p WHERE p.id=c.person_id AND p.wecom_directory_corp=corp)) END
$$;
REVOKE ALL ON FUNCTION public.socialtask_wecom_thread_in_scope(wecom_conversations,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.socialtask_claim_member_corp(actor bigint, target bigint, corp text, expected_uid text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE old people; remote people; active_state boolean;
BEGIN
 IF nullif(corp,'') IS NULL OR NOT EXISTS(SELECT 1 FROM users WHERE id=actor AND active AND role='admin') THEN RETURN 'DENIED'; END IF;
 LOCK TABLE people IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO old FROM people WHERE id=target AND wecom_userid=expected_uid FOR UPDATE;
 IF NOT FOUND OR old.wecom_directory_corp IS NOT NULL THEN RETURN 'CHANGED'; END IF;
 IF (SELECT count(*) FROM people WHERE wecom_directory_corp=corp AND wecom_userid=expected_uid)>1 THEN RETURN 'CONFLICT'; END IF;
 SELECT * INTO remote FROM people WHERE wecom_directory_corp=corp AND wecom_userid=expected_uid FOR UPDATE;
 IF FOUND THEN
   IF remote.person_no<>'WX-'||md5(corp||':'||expected_uid) OR remote.wecom_directory_active IS NULL
      OR EXISTS(SELECT 1 FROM users WHERE person_id=remote.id) OR EXISTS(SELECT 1 FROM tasks WHERE assignee_id=remote.id) THEN RETURN 'CONFLICT'; END IF;
   active_state:=remote.wecom_directory_active;
   INSERT INTO wecom_department_members(corp_id,department_id,person_id)
    SELECT corp_id,department_id,target FROM wecom_department_members WHERE person_id=remote.id AND corp_id=corp ON CONFLICT DO NOTHING;
   DELETE FROM wecom_department_members WHERE person_id=remote.id AND corp_id=corp;
   UPDATE wecom_conversations SET person_id=target WHERE person_id=remote.id AND wecom_corp_id=corp;
   UPDATE people SET wecom_userid=NULL,wecom_directory_active=false,status='INACTIVE' WHERE id=remote.id;
 ELSIF EXISTS(SELECT 1 FROM wecom_directory_runs WHERE corp_id=corp AND scope='organization' AND status='COMPLETE') THEN
   active_state:=false;
 END IF;
 UPDATE people SET wecom_directory_corp=corp,wecom_directory_active=active_state WHERE id=target;
 UPDATE sessions SET revoked=true WHERE auth_method='WECOM' AND user_id IN(SELECT id FROM users WHERE person_id=target);
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
 VALUES(actor,'person',target::text,'CONFIRM_WECOM_CORP',jsonb_build_object('corp',corp,'verified_userid',expected_uid,'directory_person_id',remote.id));
 RETURN 'OK';
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_claim_member_corp(bigint,bigint,text,text) FROM PUBLIC,anon,authenticated,service_role;
-- Used by the local administrative CLI. Dry run and execution share the same locked eligibility checks.
CREATE OR REPLACE FUNCTION public.socialtask_bind_bot_admin(admin_id bigint,target bigint,corp text,uid text,new_hash text,preview boolean)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE account users; member people;
BEGIN
 LOCK TABLE people IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO account FROM users WHERE id=admin_id AND role='admin' AND active FOR UPDATE;
 IF NOT FOUND THEN RETURN 'ADMIN'; END IF;
 SELECT * INTO member FROM people WHERE id=target FOR UPDATE;
 IF NOT FOUND OR member.status<>'ACTIVE' OR member.wecom_directory_active IS FALSE THEN RETURN 'INACTIVE'; END IF;
 IF account.person_id IS NOT NULL AND account.person_id<>target THEN RETURN 'CONFLICT'; END IF;
 IF EXISTS(SELECT 1 FROM users WHERE person_id=target AND id<>admin_id) THEN RETURN 'CONFLICT'; END IF;
 IF member.wecom_directory_corp IS NOT NULL AND member.wecom_directory_corp<>corp THEN RETURN 'SCOPE'; END IF;
 IF corp<>'' AND member.wecom_directory_corp IS NULL AND member.wecom_userid IS NOT NULL THEN RETURN 'LEGACY'; END IF;
 IF member.wecom_directory_active IS NOT NULL AND member.wecom_userid IS DISTINCT FROM uid THEN RETURN 'SCOPE'; END IF;
 IF EXISTS(SELECT 1 FROM people WHERE id<>target AND wecom_userid=uid AND coalesce(wecom_directory_corp,'')=corp) THEN RETURN 'CONFLICT'; END IF;
 IF corp<>'' AND member.wecom_userid IS DISTINCT FROM uid AND EXISTS(
    SELECT 1 FROM wecom_directory_runs WHERE corp_id=corp AND scope='organization' AND status='COMPLETE') THEN RETURN 'DIRECTORY'; END IF;
 IF preview THEN RETURN 'READY'; END IF;
 IF member.wecom_userid IS DISTINCT FROM uid OR new_hash IS NOT NULL THEN
   UPDATE sessions SET revoked=true WHERE user_id=admin_id AND (auth_method='WECOM' OR new_hash IS NOT NULL);
 END IF;
 UPDATE people SET wecom_userid=uid,wecom_directory_corp=nullif(corp,'') WHERE id=target;
 UPDATE users SET person_id=target,password_hash=coalesce(new_hash,password_hash) WHERE id=admin_id;
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(admin_id,'person',target::text,'BIND_BOT_ADMIN',jsonb_build_object('corp',corp,'userid',uid));
 RETURN 'OK';
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_bind_bot_admin(bigint,bigint,text,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Keep the original thread for a provably identical legacy member. Unknown peers and
-- previously unscoped provider event IDs can only be reused inside that confirmed thread.
CREATE OR REPLACE FUNCTION public.socialtask_receive_app_message(
  corp text, peer text, k text, old_key text, typ text, body text, provider text, media text, occurred timestamptz
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE recipient bigint; thread bigint; message bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('socialtask-app:' || corp || ':' || peer,0));
  IF EXISTS(SELECT 1 FROM wecom_messages WHERE msg_key=k) THEN RETURN false; END IF;
  SELECT min(p.id) INTO recipient FROM people p WHERE p.wecom_userid=peer AND public.socialtask_wecom_member_available(p,corp) HAVING count(*)=1;
  SELECT c.id INTO thread FROM wecom_conversations c WHERE c.channel='WECOM_APP' AND c.wecom_corp_id=corp AND c.peer_userid=peer FOR UPDATE;
  IF thread IS NULL AND recipient IS NOT NULL THEN
    SELECT c.id INTO thread FROM wecom_conversations c WHERE c.channel='WECOM_APP' AND c.wecom_corp_id IS NULL AND c.peer_userid=peer AND c.person_id=recipient FOR UPDATE;
    IF thread IS NOT NULL THEN UPDATE wecom_conversations SET wecom_corp_id=corp WHERE id=thread; END IF;
  END IF;
  IF thread IS NULL THEN
    INSERT INTO wecom_conversations(channel,wecom_corp_id,peer_userid,person_id,last_message_at) VALUES('WECOM_APP',corp,peer,recipient,occurred) RETURNING id INTO thread;
  ELSIF EXISTS(SELECT 1 FROM wecom_messages WHERE msg_key=old_key AND conversation_id=thread) THEN
    RETURN false;
  END IF;
  INSERT INTO wecom_messages(conversation_id,msg_key,direction,message_type,content,provider_msgid,provider_media_id,message_at,sender_userid)
  VALUES(thread,k,'INBOUND',typ,body,provider,media,occurred,peer) ON CONFLICT(msg_key) DO NOTHING RETURNING id INTO message;
  IF message IS NULL THEN RETURN false; END IF;
  UPDATE wecom_conversations SET person_id=recipient,unread_count=unread_count+1,last_message_at=greatest(last_message_at,occurred) WHERE id=thread;
  RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.socialtask_receive_app_message(text,text,text,text,text,text,text,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

DROP INDEX IF EXISTS uq_wecom_bot_chat;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_bot_directory_peer ON wecom_conversations(bot_id,bot_chat_type,peer_userid,wecom_corp_id) WHERE channel='WECOM_BOT';
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_bot_unscoped_peer ON wecom_conversations(bot_id,bot_chat_type,peer_userid) WHERE channel='WECOM_BOT' AND wecom_corp_id IS NULL;

CREATE OR REPLACE FUNCTION public.socialtask_bot_receive_scoped(
 corp text,b text, chat_kind text, peer text, sender text, k text, provider text, typ text, body text
) RETURNS TABLE(message_id bigint, conversation_id bigint) LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE p bigint; c bigint; m bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('bot:' || b || ':' || chat_kind || ':' || peer,0));
 IF EXISTS(SELECT FROM wecom_messages WHERE msg_key=k) THEN RETURN; END IF;
 IF chat_kind='single' THEN SELECT min(person.id) INTO p FROM people person WHERE public.socialtask_wecom_member_available(person,corp) AND person.wecom_userid=sender HAVING count(*)=1; END IF;
 SELECT t.id INTO c FROM wecom_conversations t WHERE t.channel='WECOM_BOT' AND t.bot_id=b AND t.bot_chat_type=chat_kind AND t.peer_userid=peer AND t.wecom_corp_id=corp FOR UPDATE;
 IF c IS NULL THEN
   SELECT t.id INTO c FROM wecom_conversations t WHERE t.channel='WECOM_BOT' AND t.bot_id=b AND t.bot_chat_type=chat_kind AND t.peer_userid=peer
     AND t.wecom_corp_id IS NULL AND public.socialtask_wecom_thread_in_scope(t,corp) FOR UPDATE;
   IF c IS NOT NULL THEN UPDATE wecom_conversations SET wecom_corp_id=corp WHERE id=c; END IF;
 END IF;
 IF c IS NULL THEN
   INSERT INTO wecom_conversations(channel,bot_id,bot_chat_type,peer_userid,person_id,unread_count,wecom_corp_id) VALUES('WECOM_BOT',b,chat_kind,peer,p,0,corp) RETURNING id INTO c;
 ELSIF EXISTS(SELECT 1 FROM wecom_messages msg WHERE msg.conversation_id=c AND msg.direction='INBOUND' AND msg.provider_msgid=provider) THEN RETURN; END IF;
 INSERT INTO wecom_messages(conversation_id,msg_key,direction,message_type,content,provider_msgid,message_at,sender_userid)
 VALUES(c,k,'INBOUND',typ,body,provider,now(),sender) RETURNING id INTO m;
 UPDATE wecom_conversations SET person_id=p,unread_count=unread_count+1,last_message_at=now() WHERE id=c;
 RETURN QUERY SELECT m,c;
END; $$;
CREATE OR REPLACE FUNCTION public.socialtask_bot_receive(
 b text, chat_kind text, peer text, sender text, k text, provider text, typ text, body text
) RETURNS TABLE(message_id bigint,conversation_id bigint) LANGUAGE sql SECURITY INVOKER SET search_path=public,pg_temp AS $$
 SELECT * FROM public.socialtask_bot_receive_scoped('',b,chat_kind,peer,sender,k,provider,typ,body)
$$;
REVOKE ALL ON FUNCTION public.socialtask_bot_receive(text,text,text,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.socialtask_bot_queue_scoped(
 corp text,b text, thread bigint, actor bigint, k text, fingerprint text, typ text, body text, fname text, encoded text
) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE c wecom_conversations; old wecom_messages; m bigint;
BEGIN
 SELECT t.* INTO c FROM wecom_conversations t WHERE t.id=thread AND t.channel='WECOM_BOT' AND t.bot_id=b AND public.socialtask_wecom_thread_in_scope(t,corp) FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO old FROM wecom_messages WHERE msg_key=k;
 IF FOUND THEN IF old.request_fingerprint=fingerprint THEN RETURN old.id; END IF; RETURN NULL; END IF;
 IF c.bot_chat_type='single' AND NOT EXISTS(
   SELECT FROM people p WHERE p.wecom_userid=c.peer_userid AND public.socialtask_wecom_member_available(p,corp) GROUP BY p.wecom_userid HAVING count(*)=1 AND min(p.id)=c.person_id
 ) THEN RETURN NULL; END IF;
 INSERT INTO wecom_messages(conversation_id,msg_key,direction,message_type,content,message_at,delivery_status,request_fingerprint,media_filename,media_bytes)
 VALUES(thread,k,'OUTBOUND',typ,body,now(),'PENDING',fingerprint,fname,octet_length(decode(encoded,'base64'))) RETURNING id INTO m;
 INSERT INTO socialtask_bot_outgoing(message_id,payload,recipient_person_id) VALUES(m,decode(encoded,'base64'),c.person_id);
 UPDATE wecom_conversations SET last_message_at=now() WHERE id=thread;
 INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json) VALUES(actor,'wecom_message',m::text,'BOT_QUEUE',jsonb_build_object('thread', thread,'type',typ));
 RETURN m;
END; $$;

CREATE OR REPLACE FUNCTION public.socialtask_bot_claim_message_scoped(corp text,b text, token uuid)
RETURNS TABLE(id bigint,peer text,typ text,body text,fname text,encoded text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE r record;
BEGIN
 FOR r IN SELECT m.id,m.message_type,m.content,m.media_filename,c.bot_chat_type,c.person_id,c.peer_userid,o.recipient_person_id FROM wecom_messages m
   JOIN wecom_conversations c ON c.id=m.conversation_id JOIN socialtask_bot_outgoing o ON o.message_id=m.id
   WHERE c.bot_id=b AND c.channel='WECOM_BOT' AND public.socialtask_wecom_thread_in_scope(c,corp) AND m.delivery_status='PENDING' ORDER BY m.id LIMIT 20 FOR UPDATE OF m SKIP LOCKED LOOP
   IF r.bot_chat_type='single' AND (r.recipient_person_id IS NULL OR r.person_id IS DISTINCT FROM r.recipient_person_id OR NOT EXISTS(SELECT FROM people p WHERE public.socialtask_wecom_member_available(p,corp) AND p.wecom_userid=r.peer_userid
      GROUP BY p.wecom_userid HAVING count(*)=1 AND min(p.id)=r.recipient_person_id)) THEN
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
REVOKE ALL ON FUNCTION public.socialtask_bot_receive_scoped(text,text,text,text,text,text,text,text,text),
 public.socialtask_bot_queue_scoped(text,text,bigint,bigint,text,text,text,text,text,text),
 public.socialtask_bot_claim_message_scoped(text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS wecom_target_corp_id text;
CREATE OR REPLACE FUNCTION public.socialtask_queue_wecom_broadcast_scoped(
  corp text,  p_actor bigint, p_request uuid, p_fingerprint text, p_group bigint, p_tag bigint,
  p_content text, p_people jsonb
)
RETURNS TABLE(queued integer, replayed boolean)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text := p_actor::text || ':' || p_request::text;
  v_count integer := jsonb_array_length(p_people);
  v_old jsonb;
  v_match integer := 0;
  v_row record;
BEGIN
  IF (p_group IS NULL AND p_tag IS NULL) OR v_count IS NULL OR v_count NOT BETWEEN 1 AND 100
    OR char_length(p_content) NOT BETWEEN 1 AND 800 OR octet_length(p_content)>2048 THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('socialtask-broadcast:' || v_key, 0));
  SELECT a.after_json INTO v_old FROM audit_logs a
    WHERE a.entity='wecom_broadcast' AND a.entity_id=v_key AND a.action='QUEUE' ORDER BY a.id DESC LIMIT 1;
  IF FOUND THEN
    IF v_old->>'fingerprint'=p_fingerprint THEN
      RETURN QUERY SELECT (v_old->>'queued')::integer,true;
    END IF;
    RETURN;
  END IF;

  IF p_group IS NOT NULL THEN
    PERFORM 1 FROM people_groups WHERE id=p_group FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
  END IF;
  FOR v_row IN
    SELECT p.id FROM jsonb_to_recordset(p_people) AS wanted(id bigint, userid text)
    JOIN people p ON p.id=wanted.id
    WHERE public.socialtask_wecom_member_available(p,corp) AND p.wecom_userid=wanted.userid AND lower(p.wecom_userid)<>'@all' AND p.wecom_userid ~ '^[A-Za-z0-9_.@-]{1,128}$'
      AND (p_group IS NULL OR EXISTS(SELECT FROM people_groups g WHERE g.id=p_group AND g.name=p.group_name))
    ORDER BY p.id FOR SHARE OF p
  LOOP
    IF p_tag IS NOT NULL THEN
      PERFORM 1 FROM people_tag_links l WHERE l.person_id=v_row.id AND l.tag_id=p_tag FOR SHARE;
      IF NOT FOUND THEN RETURN; END IF;
    END IF;
    v_match := v_match+1;
  END LOOP;
  IF v_match<>v_count THEN RETURN; END IF;

  INSERT INTO notifications(event_key,person_id,event_type,details,wecom_target_userid,wecom_target_corp_id)
    SELECT 'WECOM:BROADCAST:' || v_key || ':' || w.id,w.id,'INTERNAL_BROADCAST',p_content,w.userid,corp
    FROM jsonb_to_recordset(p_people) AS w(id bigint,userid text);
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
    VALUES(p_actor,'wecom_broadcast',v_key,'QUEUE',
           jsonb_build_object('queued',v_count,'groupId',p_group,'tagId',p_tag,'fingerprint',p_fingerprint));
  RETURN QUERY SELECT v_count,false;
END;
$$;

REVOKE ALL ON FUNCTION public.socialtask_queue_wecom_broadcast_scoped(text,bigint,uuid,text,bigint,bigint,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
