BEGIN;

ALTER TABLE public.wecom_messages
  ADD COLUMN IF NOT EXISTS card_payload jsonb,
  ADD COLUMN IF NOT EXISTS notification_id bigint REFERENCES public.notifications(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_wecom_messages_notification
  ON public.wecom_messages(notification_id, id DESC) WHERE notification_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_source_message
  ON public.tasks(source_message_id) WHERE source_message_id IS NOT NULL;

COMMIT;
