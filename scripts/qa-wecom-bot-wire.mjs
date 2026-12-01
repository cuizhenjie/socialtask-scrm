// Exercise the production worker, official SDK, real Next bridge and SQL in one
// disposable process tree. All WS peers and HTTP endpoints are on loopback.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { createBridge } from '../workers/wecom-bot/bridge.mjs';
import { createWorker } from '../workers/wecom-bot/worker.mjs';

const requireWorker = createRequire(new URL('../workers/wecom-bot/package.json', import.meta.url));

async function until(check, description) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const result = check();
    if (result) return result;
    await delay(10);
  }
  assert.fail('Timed out awaiting ' + description);
}

export async function verifyBotWire({ base, botId, secret, pg }) {
  assert.equal(new URL(base).hostname, '127.0.0.1', 'wire QA needs a local Next fixture');
  const { WSClient } = requireWorker('@wecom/aibot-node-sdk');
  const { WebSocketServer } = requireWorker('ws');
  const people = (await pg.query(`
    SELECT p.id,p.person_no,p.wecom_userid,p.person_type,u.role
    FROM people p JOIN users u ON u.person_id=p.id
    WHERE p.status='ACTIVE' AND u.active AND p.wecom_userid IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM people p2 WHERE p2.id<>p.id AND p2.wecom_userid=p.wecom_userid)
    ORDER BY p.id
  `)).rows;
  const manager = people.find(p => ['admin', 'manager'].includes(p.role));
  const assignee = people.find(p => ['assistant', 'support'].includes(p.role) && ['assistant', 'support'].includes(p.person_type));
  assert.ok(manager && assignee, 'expected a bound fixture manager and a distinct assignee');

  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(ws, 'listening');
  let peer, authenticated = false;
  const frames = [];
  ws.on('connection', socket => {
    peer = socket;
    socket.on('message', bytes => {
      const frame = JSON.parse(bytes);
      if (frame.cmd !== 'aibot_subscribe') frames.push(frame);
      socket.send(JSON.stringify({ headers: frame.headers, errcode: 0 }));
    });
  });
  const silent = () => {};
  const client = new WSClient({ botId, secret: 'local-simulated-provider',
    wsUrl: 'ws://127.0.0.1:' + ws.address().port, maxReconnectAttempts: 0,
    logger: { debug: silent, info: silent, warn: silent, error: silent } });
  const worker = createWorker({
    client, botId, bridge: createBridge({ baseUrl: base, botId, secret }),
    log: event => { if (event === 'authenticated') authenticated = true; },
  });

  async function callback(user, body, id = randomUUID()) {
    const isClick = body.msgtype === 'event';
    peer.send(JSON.stringify({
      cmd: isClick ? 'aibot_event_callback' : 'aibot_msg_callback', headers: { req_id: id },
      body: { ...body, msgid: id, aibotid: botId, chattype: 'single', from: { userid: user.wecom_userid } },
    }));
    const response = await until(() => frames.find(f => f.headers.req_id === id), 'callback ' + id);
    assert.equal(response.cmd, isClick ? 'aibot_respond_update_msg' : 'aibot_respond_msg');
    assert.ok(response.body.template_card?.main_title?.title, 'expected a WeCom template card');
    return response.body.template_card;
  }
  const text = (user, content, id) => callback(user, { msgtype: 'text', text: { content } }, id);
  try {
    worker.start();
    await until(() => authenticated, 'local SDK authentication');
    const id = randomUUID();
    const created = await text(manager, '建单 ' + assignee.person_no + ' | 环回协议验收 | 修复测试工位电源 | 24小时', id);
    const [task] = (await pg.query(`
      SELECT t.id,t.assignee_id,t.status FROM tasks t JOIN wecom_messages m ON m.id=t.source_message_id
      WHERE m.provider_msgid=$1 AND m.sender_userid=$2
    `, [id, manager.wecom_userid])).rows;
    assert.ok(task, 'created task must reference the precise inbound wire message');
    assert.equal(String(task.assignee_id), String(assignee.id));
    assert.equal(task.status, 'PENDING');
    assert.ok(created.main_title.title.includes('#' + task.id));
    const submission = await text(assignee, '提交 #' + task.id + ' 已检查电源并恢复运行');
    assert.match(submission.main_title.title, /待审核/);
    const detail = await text(manager, '详情 #' + task.id);
    const approve = detail.button_list.find(button => button.key.startsWith('st:approve:'));
    assert.ok(approve, 'manager should receive a clickable review action');
    const updated = await callback(manager, { msgtype: 'event', event: { eventtype: 'template_card_event',
      template_card_event: { event_key: approve.key, task_id: detail.task_id } } });
    assert.equal(updated.task_id, detail.task_id);
    assert.match(updated.main_title.title, /已完成/);
    await worker.poll();
    const [outcome] = (await pg.query(`
      SELECT t.status,s.resolved_at,n.state,
        (SELECT count(*)::int FROM audit_logs a WHERE a.entity='task' AND a.entity_id=t.id::text AND a.action='APPROVE') AS approvals
      FROM tasks t JOIN task_sla s ON s.task_id=t.id
      JOIN notifications n ON n.task_id=t.id AND n.event_type='REVIEW_APPROVED'
      WHERE t.id=$1 AND n.person_id=$2
    `, [task.id, assignee.id])).rows;
    assert.equal(outcome?.status, 'COMPLETED');
    assert.equal(outcome.approvals, 1);
    assert.ok(outcome.resolved_at);
    assert.equal(outcome.state, 'SENT');
    assert.ok(frames.some(f => f.cmd === 'aibot_send_msg' && f.body.chatid === assignee.wecom_userid &&
      f.body.template_card?.main_title?.desc.includes('审核已通过')), 'assignee should receive completion card');
    console.log('PASS bot wire: official SDK ↔ loopback WeCom ↔ Next/PostgreSQL; created, submitted, clicked approval, resolved SLA, proactive completion card and durable ACK');
  } finally {
    await worker.stop();
    for (const socket of ws.clients) socket.terminate();
    await new Promise(resolve => ws.close(resolve));
  }
}
