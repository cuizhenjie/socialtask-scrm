-- The Web service resolves this singleton once per operation. Only encrypted
-- overrides are stored for secrets; an omitted override inherits deployment values.
CREATE TABLE IF NOT EXISTS public.wecom_app_settings (
  id integer PRIMARY KEY CHECK (id=1),
  version integer NOT NULL CHECK (version>0),
  public_config jsonb NOT NULL,
  secret_ciphers jsonb NOT NULL,
  known_agents jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by bigint NOT NULL REFERENCES public.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wecom_app_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wecom_app_settings FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.audit_wecom_app_settings() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
  VALUES(NEW.updated_by,'wecom_app_settings','1','UPDATE',jsonb_build_object('version',NEW.version));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.audit_wecom_app_settings() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_wecom_app_settings_audit ON public.wecom_app_settings;
CREATE TRIGGER trg_wecom_app_settings_audit AFTER INSERT OR UPDATE ON public.wecom_app_settings
FOR EACH ROW EXECUTE FUNCTION public.audit_wecom_app_settings();

-- Keep the application identity from authenticated callbacks, including installations
-- that enable callback reception before configuring outbound credentials.
ALTER TABLE public.wecom_conversations ADD COLUMN IF NOT EXISTS wecom_agent_id integer;
CREATE OR REPLACE FUNCTION public.socialtask_receive_configured_app_message(
  corp text, peer text, key text, old_key text, typ text, body text,
  provider text, media text, occurred timestamptz, agent integer, expected_version integer
) RETURNS boolean LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE accepted boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('socialtask-wecom-app-profile',0));
  IF coalesce((SELECT version FROM wecom_app_settings WHERE id=1),0)<>expected_version THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM wecom_conversations c LEFT JOIN people p ON p.id=c.person_id WHERE c.channel='WECOM_APP'
            AND COALESCE(c.wecom_corp_id,p.wecom_directory_corp)=corp AND c.wecom_agent_id IS NOT NULL AND c.wecom_agent_id<>agent) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Callback application identity conflicts with retained conversations';
  END IF;
  accepted := public.socialtask_receive_app_message(corp,peer,key,old_key,typ,body,provider,media,occurred);
  IF accepted AND agent>0 THEN
    UPDATE wecom_conversations c SET wecom_agent_id=agent WHERE c.channel='WECOM_APP'
      AND c.wecom_corp_id=corp AND c.peer_userid=peer AND c.wecom_agent_id IS NULL;
  END IF;
  RETURN accepted;
END;
$$;
REVOKE ALL ON FUNCTION public.socialtask_receive_configured_app_message(text,text,text,text,text,text,text,text,timestamptz,integer,integer)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.socialtask_save_wecom_app_profile(
  expected integer, values_json jsonb, ciphers jsonb, agents jsonb, actor bigint, old_corp text, old_agent integer
) RETURNS integer LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  previous wecom_app_settings; corp text := values_json->>'WECOM_CORP_ID';
  agent integer := (values_json->>'WECOM_AGENT_ID')::integer; known integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('socialtask-wecom-app-profile',0));
  SELECT * INTO previous FROM wecom_app_settings WHERE id=1;
  IF coalesce(previous.version,0)<>expected THEN RETURN 0; END IF;
  IF agent=0 AND corp=old_corp AND coalesce(previous.secret_ciphers,'{}'::jsonb)-'WECOM_AGENT_SECRET' IS DISTINCT FROM ciphers-'WECOM_AGENT_SECRET'
     AND EXISTS(SELECT FROM wecom_conversations c LEFT JOIN people p ON p.id=c.person_id WHERE c.channel='WECOM_APP'
       AND COALESCE(c.wecom_corp_id,p.wecom_directory_corp)=corp AND c.wecom_agent_id IS NULL)
     AND NOT EXISTS(SELECT FROM wecom_conversations c LEFT JOIN people p ON p.id=c.person_id WHERE c.channel='WECOM_APP'
       AND COALESCE(c.wecom_corp_id,p.wecom_directory_corp)=corp AND c.wecom_agent_id IS NOT NULL) THEN
    RETURN -2;
  END IF;
  known := CASE WHEN old_corp=corp AND old_agent>0 THEN old_agent ELSE (previous.known_agents->>corp)::integer END;
  IF (corp,agent) IS DISTINCT FROM (old_corp,old_agent) AND EXISTS(
    SELECT FROM wecom_conversations c LEFT JOIN people p ON p.id=c.person_id
    WHERE c.channel='WECOM_APP' AND coalesce(c.wecom_corp_id,p.wecom_directory_corp)=corp AND (
      (agent>0 AND c.wecom_agent_id IS NOT NULL AND c.wecom_agent_id<>agent)
      OR (c.wecom_agent_id IS NULL AND (known<>agent OR (known IS NULL AND (corp<>old_corp OR (old_agent=0 AND agent>0)))))))
  THEN RETURN -1; END IF;
  INSERT INTO wecom_app_settings(id,version,public_config,secret_ciphers,known_agents,updated_by)
  VALUES(1,expected+1,values_json,ciphers,agents,actor)
  ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version,public_config=EXCLUDED.public_config,
    secret_ciphers=EXCLUDED.secret_ciphers,known_agents=EXCLUDED.known_agents,updated_by=actor,updated_at=now();
  RETURN expected+1;
END;
$$;
REVOKE ALL ON FUNCTION public.socialtask_save_wecom_app_profile(integer,jsonb,jsonb,jsonb,bigint,text,integer)
  FROM PUBLIC,anon,authenticated,service_role;
