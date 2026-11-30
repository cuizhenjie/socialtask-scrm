-- Internal application notices, not group-chat or external customer mass messaging.
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS wecom_target_userid text;

CREATE OR REPLACE FUNCTION public.socialtask_queue_wecom_broadcast(
  p_actor bigint, p_request uuid, p_fingerprint text, p_group bigint, p_tag bigint,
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
    WHERE p.status='ACTIVE' AND p.wecom_userid=wanted.userid AND lower(p.wecom_userid)<>'@all' AND p.wecom_userid ~ '^[A-Za-z0-9_.@-]{1,128}$'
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

  INSERT INTO notifications(event_key,person_id,event_type,details,wecom_target_userid)
    SELECT 'WECOM:BROADCAST:' || v_key || ':' || w.id,w.id,'INTERNAL_BROADCAST',p_content,w.userid
    FROM jsonb_to_recordset(p_people) AS w(id bigint,userid text);
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
    VALUES(p_actor,'wecom_broadcast',v_key,'QUEUE',
           jsonb_build_object('queued',v_count,'groupId',p_group,'tagId',p_tag,'fingerprint',p_fingerprint));
  RETURN QUERY SELECT v_count,false;
END;
$$;

REVOKE ALL ON FUNCTION public.socialtask_queue_wecom_broadcast(bigint,uuid,text,bigint,bigint,text,jsonb)
FROM PUBLIC, anon, authenticated, service_role;
