BEGIN;

ALTER TABLE public.kf_messages
  ADD COLUMN IF NOT EXISTS reply_address text,
  ADD COLUMN IF NOT EXISTS reply_state text CHECK (reply_state IN ('SENDING','ACCEPTED','FAILED','UNKNOWN')),
  ADD COLUMN IF NOT EXISTS reply_error integer,
  ADD COLUMN IF NOT EXISTS reply_actor_id bigint REFERENCES public.users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.kf_customer_links (
  account_key char(64) NOT NULL REFERENCES kf_sync_state(account_key),
  peer_key char(64) NOT NULL, customer_id bigint NOT NULL REFERENCES customers(id),
  actor_id bigint NOT NULL REFERENCES users(id), PRIMARY KEY(account_key,peer_key)
);
CREATE INDEX IF NOT EXISTS idx_kf_customer_link ON public.kf_customer_links(account_key,customer_id);
ALTER TABLE public.kf_customer_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kf_customer_links FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.socialtask_merge_kf_links() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  UPDATE kf_customer_links SET customer_id=NEW.merged_into_id WHERE customer_id=NEW.id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_customer_kf_links ON customers;
CREATE TRIGGER trg_customer_kf_links AFTER UPDATE OF merged_into_id ON customers FOR EACH ROW
  WHEN (NEW.merged_into_id IS NOT NULL AND OLD.merged_into_id IS DISTINCT FROM NEW.merged_into_id)
  EXECUTE FUNCTION public.socialtask_merge_kf_links();
REVOKE ALL ON FUNCTION public.socialtask_merge_kf_links() FROM PUBLIC,anon,authenticated,service_role;

-- Commit the complete provider page and its cursor together, including recalls and failed-send events.
CREATE OR REPLACE FUNCTION public.socialtask_apply_kf_page(
  account text, lease text, next_cursor text, more boolean, messages jsonb, actor bigint
) RETURNS integer LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  msg jsonb;
  was_recalled boolean;
BEGIN
  PERFORM 1 FROM kf_sync_state WHERE account_key=account AND lease_id=lease FOR UPDATE;
  IF NOT FOUND THEN RETURN -1; END IF;
  FOR msg IN SELECT value FROM jsonb_array_elements(messages) LOOP
    SELECT EXISTS(SELECT 1 FROM kf_messages WHERE account_key=account AND peer_key=msg->>'peer'
      AND recall_target_key=msg->>'key') INTO was_recalled;
    INSERT INTO kf_messages(account_key,peer_key,message_key,origin,message_type,content,message_at,
                            recalled,recall_target_key,reply_address)
    VALUES(account,msg->>'peer',msg->>'key',(msg->>'origin')::integer,upper(msg->>'type'),
           CASE WHEN NOT was_recalled THEN msg->>'content' END,(msg->>'time')::timestamptz,
           was_recalled,msg->>'recallTarget',CASE WHEN NOT was_recalled THEN msg->>'replyAddress' END)
    ON CONFLICT (message_key) DO UPDATE SET reply_address=EXCLUDED.reply_address
       WHERE kf_messages.reply_address IS NULL AND EXCLUDED.reply_address IS NOT NULL AND NOT kf_messages.recalled;
    IF msg->>'recallTarget' IS NOT NULL THEN
      UPDATE kf_messages SET content=NULL,recalled=true,reply_address=NULL
       WHERE account_key=account AND peer_key=msg->>'peer' AND message_key=msg->>'recallTarget';
    END IF;
    IF msg->>'failedTarget' IS NOT NULL THEN
      UPDATE kf_messages SET reply_state='FAILED',reply_error=(msg->>'failType')::integer
       WHERE account_key=account AND peer_key=msg->>'peer' AND message_key=msg->>'failedTarget' AND reply_state IS NOT NULL;
    END IF;
  END LOOP;
  UPDATE kf_sync_state SET cursor_value=next_cursor,has_more=more,last_sync_at=now(),last_error=NULL,
         lease_id=NULL,lease_until=NULL WHERE account_key=account;
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action,after_json)
    VALUES(actor,'kf_sync','0','SYNC_PAGE',jsonb_build_object('processed',jsonb_array_length(messages),'has_more',more));
  RETURN jsonb_array_length(messages);
END $$;

CREATE OR REPLACE FUNCTION public.socialtask_claim_kf_reply(
  account text, peer text, key text, body text, actor bigint
) RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  existing kf_messages%ROWTYPE;
  inbound kf_messages%ROWTYPE;
  claimed_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(account || peer,0));
  SELECT * INTO existing FROM kf_messages WHERE message_key=key AND account_key=account;
  IF FOUND THEN
    IF existing.peer_key IS DISTINCT FROM peer OR existing.content IS DISTINCT FROM body
       OR existing.reply_actor_id IS DISTINCT FROM actor THEN RETURN jsonb_build_object('code','CONFLICT'); END IF;
    RETURN jsonb_build_object('code','REPLAY','id',existing.id);
  END IF;
  SELECT * INTO inbound FROM kf_messages WHERE account_key=account AND peer_key=peer AND origin=3
    AND NOT recalled AND message_at>now()-interval '48 hours' AND message_at<=now() AND reply_address IS NOT NULL
    ORDER BY message_at DESC,id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','NO_WINDOW'); END IF;
  IF (SELECT count(*) FROM kf_messages WHERE account_key=account AND peer_key=peer
        AND reply_state IN ('SENDING','UNKNOWN','ACCEPTED') AND message_at>=inbound.message_at) >= 5 THEN
    RETURN jsonb_build_object('code','LIMIT');
  END IF;
  INSERT INTO kf_messages(account_key,peer_key,message_key,origin,message_type,content,message_at,reply_state,reply_actor_id)
    VALUES(account,peer,key,5,'TEXT',body,now(),'SENDING',actor) RETURNING id INTO claimed_id;
  INSERT INTO audit_logs(actor_user_id,entity,entity_id,action) VALUES(actor,'kf_message',claimed_id::text,'REPLY');
  RETURN jsonb_build_object('code','CLAIMED','id',claimed_id,'address',inbound.reply_address);
END $$;

REVOKE ALL ON FUNCTION public.socialtask_apply_kf_page(text,text,text,boolean,jsonb,bigint),
  public.socialtask_claim_kf_reply(text,text,text,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
