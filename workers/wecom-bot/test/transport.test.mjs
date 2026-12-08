import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { BridgeError, createBridge } from '../bridge.mjs';
import { deliver, normalizeFrame, respond } from '../transport.mjs';
import { createWorker } from '../worker.mjs';

const body = { aibotid: 'bot', msgid: 'event-1', from: { userid: 'staff' }, chattype: 'single' };
const card = { card_type: 'button_interaction', task_id: 'business-card', main_title: { title: '工单' } };
const action = { kind: 'card_action', chat_id: 'group-1', task_id: 'original-card' };
const ok = { errcode: 0 };

test('normalization binds bot, actor, group and unique msgid, and strips raw media credentials', () => {
  const eventBody = {
    ...body, msgtype: 'mixed', chattype: 'group', chatid: 'group-1', response_url: 'private',
    mixed: { msg_item: [
      { msgtype: 'text', text: { content: '我的工单' } },
      { msgtype: 'image', image: { url: 'private-link', aeskey: 'private-key' } },
    ] },
    quote: { text: { content: 'quoted' } },
  };
  assert.deepEqual(normalizeFrame({ body: eventBody }, 'bot'), {
    event_id: 'event-1', kind: 'message', chat_type: 'group', chat_id: 'group-1',
    actor_id: 'staff', message_type: 'mixed', text: '我的工单', media_types: ['image'],
  });
  assert.equal(normalizeFrame({ body: eventBody }, 'different-bot'), null);
  assert.equal(normalizeFrame({ body: { ...eventBody, chatid: '' } }, 'bot'), null);
  assert.equal(normalizeFrame({ body: { ...eventBody, msgid: '' } }, 'bot'), null);
  for (const fields of [{ event_key: 'key', task_id: 'old' }, { template_card_event: { event_key: 'key', task_id: 'old' } }]) {
    const result = normalizeFrame({ body: {
      ...body, msgtype: 'event', event: { eventtype: 'template_card_event', ...fields },
    } }, 'bot');
    assert.equal(result.chat_id, 'staff');
    assert.equal(result.action_key, 'key');
    assert.equal(result.task_id, 'old');
  }
});

test('only callbacks with a nonblank request ID reach the bridge or trigger a reply', async () => {
  const events = [], replies = [], sends = [];
  const sdk = Object.assign(new EventEmitter(), {
    connect() {}, disconnect() {},
    async replyTemplateCard(frame) { replies.push(frame.headers.req_id); return ok; },
    async sendMessage(target) { sends.push(target); return ok; },
  });
  const bridge = async (op, event) => {
    if (op === 'claim') return { delivery: null };
    events.push(event.event_id);
    return { mode: 'reply', card };
  };
  const worker = createWorker({ client: sdk, botId: 'bot', bridge, log() {} });
  worker.start();
  try {
    sdk.emit('authenticated');
    const message = { ...body, msgtype: 'text', text: { content: '我的工单' } };
    for (const headers of [undefined, {}, { req_id: 42 }, { req_id: '' }, { req_id: '  ' }]) {
      sdk.emit('message', { headers, body: message });
    }
    sdk.emit('message', { headers: { req_id: 'valid-callback' }, body: { ...message, msgid: 'valid-message' } });
  } finally {
    await worker.stop();
  }
  assert.deepEqual(events, ['valid-message']);
  assert.deepEqual(replies, ['valid-callback']);
  assert.deepEqual(sends, []);
});

test('only a current callback can update its card and only before the deadline', async () => {
  const updates = [];
  const sends = [];
  const client = {
    async updateTemplateCard(...args) { updates.push(args); return ok; },
    async sendMessage(...args) { sends.push(args); return ok; },
  };
  await respond(client, action, 'r', { mode: 'update', card }, 4499);
  assert.deepEqual(updates, [[{ headers: { req_id: 'r' } }, { ...card, task_id: 'original-card' }]]);
  for (const elapsed of [4500, 5000, 65000]) await respond(client, action, 'r', { mode: 'update', card }, elapsed);
  await respond(client, action, 'r', { mode: 'send', card }, 0);
  await respond(client, { ...action, task_id: undefined }, 'r', { mode: 'update', card }, 0);
  assert.equal(updates.length, 1);
  const ids = sends.map(([dest, msg]) => {
    assert.equal(dest, 'group-1');
    return msg.template_card.task_id;
  });
  assert.equal(new Set(ids).size, 5);
  assert.ok(!ids.includes(action.task_id));
});

test('explicit update refusal falls back to a new card, while a missing ACK never resends it', async () => {
  let sends = 0;
  const client = {
    async updateTemplateCard() { throw { errcode: 40058 }; },
    async sendMessage() { sends++; return ok; },
  };
  await respond(client, action, 'r', { mode: 'update', card }, 0);
  assert.equal(sends, 1);
  client.updateTemplateCard = async () => { throw new Error('lost ACK'); };
  await assert.rejects(respond(client, action, 'r', { mode: 'update', card }, 0), /lost ACK/);
  assert.equal(sends, 1);
});

test('active deliveries classify certainty and validate media prior to upload', async () => {
  const delivery = { chat_id: 'staff', text: '工单已更新' };
  const client = {
    async sendMessage() { throw { errcode: 40001 }; },
  };
  assert.deepEqual(await deliver(client, delivery), { status: 'FAILED', error_code: 'sdk_rejected' });
  client.sendMessage = async () => { throw new Error('lost ACK'); };
  assert.deepEqual(await deliver(client, delivery), { status: 'UNKNOWN', error_code: 'delivery_uncertain' });
  client.sendMessage = async () => ({});
  assert.equal((await deliver(client, delivery)).status, 'UNKNOWN');
  const attachment = { type: 'file', filename: '工单.pdf', content_base64: 'YWJj' };
  for (const bad of [
    { filename: '../工单.pdf' }, { type: 'other' }, { content_base64: 'A===' },
    { content_base64: Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64') },
  ]) {
    assert.deepEqual(await deliver(client, { chat_id: 'staff', attachment: { ...attachment, ...bad } }),
      { status: 'FAILED', error_code: 'invalid_payload' });
  }
  const payload = { chat_id: 'staff', attachment };
  client.uploadMedia = async () => { throw new Error('upload failed'); };
  assert.deepEqual(await deliver(client, payload), { status: 'FAILED', error_code: 'upload_failed' });
  client.uploadMedia = async () => ({ media_id: 'temp' });
  client.sendMediaMessage = async () => { throw new Error('lost ACK'); };
  assert.equal((await deliver(client, payload)).status, 'UNKNOWN');
});

test('lost bridge ACK is retried without another platform send or a concurrent claim', async () => {
  const sdk = Object.assign(new EventEmitter(), {
    connect() {}, disconnect() {},
    async sendMessage() { sends++; return ok; },
  });
  let sends = 0, claims = 0;
  const acks = [];
  const bridge = async (op, payload) => {
    if (op === 'claim') return { delivery: ++claims === 1 ? { id: 'm:1', lease_token: 'l', chat_id: 'u', text: 'ok' } : null };
    acks.push(payload);
    if (acks.length === 1) throw new BridgeError(502);
    return {};
  };
  const worker = createWorker({ client: sdk, botId: 'bot', bridge, log() {} });
  worker.start();
  try {
    await worker.poll();
    assert.equal(claims, 0);
    sdk.emit('authenticated');
    await Promise.all([worker.poll(), worker.poll()]);
    assert.equal(acks.length, 1);
    assert.equal(claims, 1);
    await worker.poll();
    assert.deepEqual(acks, [1, 2].map(() => ({ id: 'm:1', lease_token: 'l', status: 'SENT' })));
    assert.equal(sends, 1);
    sdk.emit('disconnected');
    await worker.poll();
    assert.equal(claims, 2);
  } finally {
    await worker.stop();
  }
});

test('bridge sends paired credentials only to the fixed internal endpoint and caps chunked responses', async () => {
  const bridge = createBridge({ baseUrl: 'http://localhost:3000', botId: 'bot', secret: 'test', fetchImpl: async (url, init) => {
    assert.equal(url.href, 'http://localhost:3000/api/internal/wecom-bot/claim');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer test');
    assert.equal(init.headers['X-Wecom-Bot-Id'], 'bot');
    return new Response(Buffer.alloc(6 * 1024 * 1024 + 1));
  } });
  await assert.rejects(bridge('claim', {}), /exceeds size limit/);
});

test('a full batch gets another polling chance without waiting the normal idle delay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let claims = 0;
  const sent = [], acked = [];
  const sdk = Object.assign(new EventEmitter(), {
    connect() {}, disconnect() {},
    async sendMessage(_target, message) { sent.push(message.markdown.content); return ok; },
  });
  const worker = createWorker({ client: sdk, botId: 'bot', pollMs: 5000, busyPollMs: 1000,
    bridge: async (op, request) => {
      if (op === 'claim') {
        const id = ++claims;
        return { delivery: id <= 11 ? { id: 'm:' + id, lease_token: 'lease', chat_id: 'staff', text: String(id) } : null };
      }
      assert.equal(op, 'ack');
      acked.push(request.id);
      return {};
    },
    log: name => assert.equal(name, 'authenticated'),
  });
  worker.start();
  try {
    sdk.emit('authenticated');
    await worker.poll();
    assert.equal(sent.length, 10);
    t.mock.timers.tick(999);
    assert.equal(claims, 10);
    t.mock.timers.tick(1);
    assert.equal(claims, 11);
    await worker.poll();
    assert.equal(claims, 12);
    assert.deepEqual(sent, Array.from({ length: 11 }, (_, i) => String(i + 1)));
    assert.deepEqual(acked, sent.map(id => 'm:' + id));
    t.mock.timers.tick(4999);
    assert.equal(claims, 12);
  } finally {
    await worker.stop();
  }
});
