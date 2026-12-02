-- Worker heartbeat for the WeCom bot bridge. Apply before enabling the settings health view.
BEGIN;
CREATE TABLE IF NOT EXISTS socialtask_bot_worker_status(
 bot_id text PRIMARY KEY,
 worker_id text NOT NULL,
 connected boolean NOT NULL DEFAULT FALSE,
 last_seen_at timestamptz NOT NULL DEFAULT now(),
 last_claim_at timestamptz,
 last_error text
);
ALTER TABLE socialtask_bot_worker_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON socialtask_bot_worker_status FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX IF NOT EXISTS idx_socialtask_bot_worker_seen ON socialtask_bot_worker_status(last_seen_at);
COMMIT;
