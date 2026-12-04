BEGIN;

-- Older SENDING rows may already be at WeCom. Only new claims opt into pre-send recovery.
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS wecom_preparing boolean NOT NULL DEFAULT false;

-- Save exactly the card prepared for this delivery attempt in the recipient's conversation.
DROP FUNCTION IF EXISTS public.socialtask_stage_notice_card(bigint,text,text,uuid,jsonb);
CREATE OR REPLACE FUNCTION public.socialtask_stage_notice_card(
  notice_id bigint, corp text, recipient text, lease_token uuid, card jsonb,
  claim_time timestamptz, agent integer, profile_version integer
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  notice notifications;
  thread_id bigint;
  app_thread wecom_conversations;
  kind text;
  heading text;
  message_key text;
BEGIN
  IF lease_token IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('socialtask-wecom-app-profile',0));
    IF agent IS NULL OR agent<1 OR profile_version IS DISTINCT FROM
        coalesce((SELECT version FROM public.wecom_app_settings WHERE id=1),0) THEN RETURN false; END IF;
  END IF;
  SELECT * INTO notice FROM notifications n WHERE n.id=notice_id AND n.state='SENDING' AND n.wecom_preparing
    AND n.attempted_at=claim_time AND n.bot_lease IS NOT DISTINCT FROM lease_token
    AND n.deleted_task_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT FROM people p WHERE p.id=notice.person_id AND p.wecom_userid=recipient
    AND public.socialtask_wecom_member_available(p,corp)) THEN RETURN false; END IF;

  IF lease_token IS NULL THEN
    kind := 'TEXTCARD';
    heading := card->'textcard'->>'title';
    IF heading IS NULL OR corp='' THEN RETURN false; END IF;
    -- Share the callback's lock so an inbound message and first notification open one thread.
    PERFORM pg_advisory_xact_lock(hashtextextended('socialtask-app:' || corp || ':' || recipient,0));
    SELECT c.* INTO app_thread FROM wecom_conversations c WHERE c.channel='WECOM_APP'
      AND c.peer_userid=recipient AND (c.wecom_corp_id=corp OR (c.wecom_corp_id IS NULL AND c.person_id=notice.person_id))
      ORDER BY c.wecom_corp_id NULLS LAST LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO wecom_conversations(channel,wecom_corp_id,wecom_agent_id,peer_userid,person_id)
        VALUES('WECOM_APP',corp,agent,recipient,notice.person_id) RETURNING id INTO thread_id;
    ELSE
      IF (app_thread.person_id IS NOT NULL AND app_thread.person_id<>notice.person_id)
        OR (app_thread.wecom_agent_id IS NOT NULL AND app_thread.wecom_agent_id<>agent) THEN RETURN false; END IF;
      thread_id := app_thread.id;
      UPDATE wecom_conversations SET wecom_corp_id=corp,wecom_agent_id=agent,person_id=notice.person_id WHERE id=thread_id;
    END IF;
  ELSE
    kind := 'TEMPLATE_CARD';
    heading := card->'main_title'->>'title';
    IF heading IS NULL THEN RETURN false; END IF;
    SELECT c.id INTO thread_id FROM wecom_conversations c WHERE c.channel='WECOM_BOT'
      AND c.bot_id=notice.delivery_bot_id AND c.bot_chat_type='single' AND c.peer_userid=recipient
      AND c.person_id=notice.person_id AND public.socialtask_wecom_thread_in_scope(c,corp)
      ORDER BY c.wecom_corp_id NULLS LAST LIMIT 1 FOR UPDATE;
    IF thread_id IS NULL THEN RETURN false; END IF;
  END IF;

  message_key := encode(sha256(convert_to('notice:' || notice.id || ':' || notice.attempted_at || ':' || thread_id,'UTF8')),'hex');
  INSERT INTO wecom_messages(conversation_id,msg_key,direction,message_type,content,message_at,
    delivery_status,notification_id,card_payload)
    VALUES(thread_id,message_key,'OUTBOUND',kind,'[工单助手] ' || heading,notice.attempted_at,
      'SENDING',notice_id,card) ON CONFLICT(msg_key) DO NOTHING;
  UPDATE wecom_conversations SET last_message_at=greatest(last_message_at,notice.attempted_at) WHERE id=thread_id;
  RETURN true;
END; $$;

CREATE OR REPLACE FUNCTION public.socialtask_finish_notice_card() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
BEGIN
  UPDATE wecom_messages SET delivery_status=NEW.state,provider_msgid=NEW.provider_msgid
    WHERE notification_id=NEW.id AND message_at=OLD.attempted_at AND delivery_status='SENDING';
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS socialtask_notice_card_receipt ON notifications;
CREATE TRIGGER socialtask_notice_card_receipt AFTER UPDATE OF state ON notifications FOR EACH ROW
  WHEN (OLD.state='SENDING' AND NEW.state IN ('SENT','FAILED','UNKNOWN','CANCELLED','NOT_CONFIGURED'))
  EXECUTE FUNCTION public.socialtask_finish_notice_card();

REVOKE ALL ON FUNCTION public.socialtask_stage_notice_card(bigint,text,text,uuid,jsonb,timestamptz,integer,integer),
  public.socialtask_finish_notice_card() FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
