// Run with node scripts/test-atomic-reminder.mjs; real SQL engine, no network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const requireWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { PGlite } = requireWeb("@electric-sql/pglite");
const pg = new PGlite();
const execSql = async (file) => pg.exec(await readFile(new URL("../supabase/" + file, import.meta.url), "utf8"));
try {
  await pg.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role");
  await execSql("bootstrap.sql");
  for (const name of [
    "20261127_next_runtime","20261130_atomic_publish_batch","20261128_attachment_uploads",
    "20261130_wecom_broadcast","20261201_wecom_bot","20261203_p0_identity_transactions",
    "20261208_atomic_reminder_tick","20261208_atomic_reminder_tick",
  ]) await execSql(`migrations/${name}.sql`);
  await pg.exec(`
    INSERT INTO people(id,person_no,name,person_type) VALUES (10000,'ATOMIC-PERSON','测试','support');
    INSERT INTO tasks(id,task_no,title,type,assignee_id,status,due_at,next_remind_at,payload_json,reminder_count,reminder_max)
    VALUES
      (10001,'ATOMIC-1','测试','SERVICE',10000,'PENDING',now()-interval '2 days',now()-interval '1 minute','{}',0,1),
      (10002,'ATOMIC-2','测试','SERVICE',10000,'COMPLETED',now()-interval '2 days',now()-interval '1 minute','{}',0,1),
      (10003,'ATOMIC-3','测试','SERVICE',10000,'REWORK',now()+interval '1 day',now()-interval '1 minute','{}',0,2),
      (10004,'ATOMIC-4','测试','SERVICE',10000,'PENDING',now()-interval '1 day',NULL,'{}',0,1);
  `);
  const tick = async () => (await pg.query("SELECT public.api_query('SELECT * FROM public.socialtask_remind_due()') AS result")).rows[0].result[0];
  await pg.exec(`CREATE FUNCTION fail_reminder_test() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic outbox failure'; END $$;
    CREATE TRIGGER fail_reminder_test BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION fail_reminder_test();`);
  await assert.rejects(tick, /synthetic outbox failure/);
  assert.deepEqual((await pg.query("SELECT count(*)::int n FROM tasks WHERE id>=10001 AND (reminder_count<>0 OR overdue_at IS NOT NULL)")).rows,[{n:0}]);
  assert.deepEqual((await pg.query("SELECT count(*)::int n FROM reminder_history")).rows,[{n:0}]);
  await pg.exec("DROP TRIGGER fail_reminder_test ON notifications");
  assert.deepEqual(await tick(),{reminded:2,new_overdue:2});
  assert.deepEqual(await tick(),{reminded:0,new_overdue:0});
  assert.deepEqual((await pg.query("SELECT task_id::int, event_type,state FROM notifications ORDER BY task_id,event_type")).rows,[
    {task_id:10001,event_type:"ADMIN_ESCALATION",state:"WORKBENCH"},
    {task_id:10001,event_type:"TASK_OVERDUE",state:"PENDING"},
    {task_id:10001,event_type:"TASK_REMINDER",state:"PENDING"},
    {task_id:10003,event_type:"TASK_REMINDER",state:"PENDING"},
    {task_id:10004,event_type:"TASK_OVERDUE",state:"PENDING"},
  ]);
  assert.deepEqual((await pg.query("SELECT task_id::int,reminder_no FROM reminder_history ORDER BY task_id")).rows,[
    {task_id:10001,reminder_no:1},{task_id:10003,reminder_no:1},
  ]);
  assert.deepEqual((await pg.query("SELECT id::int,next_remind_at IS NULL AS at_limit FROM tasks WHERE id IN (10001,10003) ORDER BY id")).rows,[
    {id:10001,at_limit:true},{id:10003,at_limit:false},
  ]);
  await pg.exec(`INSERT INTO tasks(task_no,title,type,assignee_id,due_at,next_remind_at,payload_json)
    SELECT 'ATOMIC-Q-'||i,'测试','SERVICE',10000,now()-interval '1 hour',now()-interval '1 minute','{}' FROM generate_series(1,101) i`);
  assert.deepEqual(await tick(),{reminded:100,new_overdue:100});
  assert.deepEqual(await tick(),{reminded:1,new_overdue:1});
  await pg.exec(`
    INSERT INTO task_sla(task_id,policy_id,response_due_at,resolution_due_at,response_warning_minutes,resolution_warning_minutes,escalation_minutes)
    SELECT t.id,p.id, now() + CASE WHEN t.id=10003 THEN interval '10 minute' ELSE interval '-2 hour' END,
           now() + interval '3 day', 30,60,CASE WHEN t.id=10001 THEN '5,10' ELSE '' END
    FROM tasks t CROSS JOIN sla_policies p WHERE p.task_type='ALL' AND p.priority='NORMAL'
      AND t.id IN (10001,10002,10003,10004);
    UPDATE task_sla SET paused_at=now() WHERE task_id=10004;
    CREATE TRIGGER fail_reminder_test BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION fail_reminder_test();
  `);
  const sla = async (deliver) => (await pg.query(
    "SELECT public.api_query('SELECT * FROM public.socialtask_sla_tick('||$1::boolean||')') AS result", [deliver]
  )).rows[0].result[0];
  await assert.rejects(sla(false), /synthetic outbox failure/);
  assert.deepEqual((await pg.query("SELECT count(*)::int n FROM task_sla WHERE response_breached_at IS NOT NULL OR response_warned_at IS NOT NULL")).rows,[{n:0}]);
  await pg.exec("DROP TRIGGER fail_reminder_test ON notifications");
  assert.deepEqual(await sla(false),{response_breaches:1,resolution_breaches:0,warnings:1,escalations:1});
  assert.deepEqual(await sla(false),{response_breaches:0,resolution_breaches:0,warnings:0,escalations:1});
  assert.deepEqual(await sla(false),{response_breaches:0,resolution_breaches:0,warnings:0,escalations:0});
  await pg.exec("UPDATE task_sla SET paused_at=NULL, resolution_due_at=now()+interval '10 minute' WHERE task_id=10004");
  assert.deepEqual(await sla(true),{response_breaches:1,resolution_breaches:0,warnings:1,escalations:0});
  assert.deepEqual((await pg.query("SELECT task_id::int,person_id::int,event_type,state FROM notifications WHERE event_type LIKE 'SLA_%' ORDER BY task_id,event_type")).rows,[
    {task_id:10001,person_id:null,event_type:"SLA_RESPONSE_BREACH",state:"WORKBENCH"},
    {task_id:10001,person_id:null,event_type:"SLA_RESPONSE_ESCALATION",state:"WORKBENCH"},
    {task_id:10001,person_id:null,event_type:"SLA_RESPONSE_ESCALATION",state:"WORKBENCH"},
    {task_id:10003,person_id:null,event_type:"SLA_RESPONSE_WARNING",state:"WORKBENCH"},
    {task_id:10004,person_id:10000,event_type:"SLA_RESOLUTION_WARNING",state:"PENDING"},
    {task_id:10004,person_id:10000,event_type:"SLA_RESPONSE_BREACH",state:"PENDING"},
  ]);
  await pg.exec(`
    INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json)
    SELECT 'ATOMIC-SLA-Q-'||i,'测试','SERVICE',10000,now()+interval '1 day','{}' FROM generate_series(1,201) i;
    INSERT INTO task_sla(task_id,policy_id,response_due_at,resolution_due_at,response_warning_minutes,resolution_warning_minutes,escalation_minutes)
    SELECT t.id,p.id,now()-interval '1 minute',now()+interval '3 days',30,60,''
    FROM tasks t CROSS JOIN sla_policies p WHERE p.task_type='ALL' AND p.priority='NORMAL' AND t.task_no LIKE 'ATOMIC-SLA-Q-%';
  `);
  assert.deepEqual(await sla(false),{response_breaches:200,resolution_breaches:0,warnings:0,escalations:0});
  assert.deepEqual(await sla(false),{response_breaches:1,resolution_breaches:0,warnings:0,escalations:0});
  assert.deepEqual(await sla(false),{response_breaches:0,resolution_breaches:0,warnings:0,escalations:0});
  await pg.exec("SET ROLE service_role");
  await assert.rejects(pg.query("SELECT public.socialtask_remind_due()"), /permission denied/);
  assert.deepEqual(await tick(),{reminded:0,new_overdue:0});
  await assert.rejects(pg.query("SELECT public.socialtask_sla_tick(false)"), /permission denied/);
  console.log("Atomic reminder/SLA: bounded batches, pause, escalation, replay, permissions and outbox rollback passed");
} finally {
  await pg.close();
}
