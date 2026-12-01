import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import AiBot from '@wecom/aibot-node-sdk';
import { WebSocketServer } from 'ws';
import { createBridge } from '../bridge.mjs';
import { createInboundMedia } from '../inbound-media.mjs';
import { createWorker } from '../worker.mjs';

async function waitFor(check) {
  for (let i = 0; i < 200; i++) {
    const value = check();
    if (value) return value;
    await delay(10);
  }
  assert.fail('Expected loopback frame or ACK did not arrive');
}

function loopbackClient(server, secret) {
  const silent = () => {};
  return new AiBot.WSClient({ botId: 'test-bot', secret,
    wsUrl: 'ws://127.0.0.1:' + server.address().port,
    logger: { debug: silent, info: silent, warn: silent, error: silent } });
}

function assertSubscription(frame, secret) {
  assert.equal(frame.cmd, 'aibot_subscribe');
  assert.equal(typeof frame.headers?.req_id, 'string');
  assert.ok(frame.headers.req_id.trim());
  assert.equal(frame.body.bot_id, 'test-bot');
  assert.equal(frame.body.secret, secret);
}

test('official SDK exchanges authenticated callback, update and media frames over loopback', async () => {
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(ws, 'listening');
  const wire = [];
  let peer;
  ws.on('connection', socket => {
    peer = socket;
    socket.on('message', raw => {
      const frame = JSON.parse(raw);
      wire.push(frame);
      // The test grants the subscription only after inspecting the handshake.
      if (frame.cmd === 'aibot_subscribe') return;
      const body = {
        aibot_upload_media_init: { upload_id: 'upload' },
        aibot_upload_media_finish: { media_id: 'local-media', type: 'file' },
      }[frame.cmd];
      socket.send(JSON.stringify({ headers: frame.headers, errcode: 0, ...(body && { body }) }));
    });
  });

  const records = [], acks = [], logs = [], deliveries = [], mediaRecords = [], bridgeOps = [];
  const bridgeServer = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer loopback-only' || req.headers['x-wecom-bot-id'] !== 'test-bot') {
      res.writeHead(401).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const op = req.url.split('/').at(-1);
    bridgeOps.push(op);
    let result = {};
    if (op === 'event') {
      records.push(payload);
      result = {
        accept_media: payload.event_id === 'media-accepted',
        mode: payload.kind === 'card_action' ? 'update' : 'reply',
        card: { card_type: 'button_interaction', main_title: { title: '工单' }, button_list: [{ text: '查看', key: 'show' }] },
      };
    } else if (op === 'media') {
      mediaRecords.push(payload);
    } else if (op === 'claim') {
      result = { delivery: deliveries.shift() ?? null };
    } else if (op === 'ack') {
      acks.push(payload);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  });
  bridgeServer.listen(0, '127.0.0.1');
  await once(bridgeServer, 'listening');

  const client = loopbackClient(ws, 'local-fixture');
  const bridge = createBridge({ baseUrl: 'http://127.0.0.1:' + bridgeServer.address().port, botId: 'test-bot', secret: 'loopback-only' });
  let downloaded = 0, completeDownload;
  const download = new Promise(resolve => { completeDownload = resolve; });
  const media = createInboundMedia({ config: 'media.example.test', bridge, log: event => logs.push(event),
    fetchImpl: async () => { downloaded++; return download; } });
  const worker = createWorker({ client, botId: 'test-bot', bridge, media, log: event => logs.push(event) });
  worker.start();
  try {
    const subscription = await waitFor(() => wire[0]);
    assertSubscription(subscription, 'local-fixture');
    await worker.poll();
    assert.deepEqual(bridgeOps, []);
    assert.deepEqual(logs, []);
    peer.send(JSON.stringify({ headers: { req_id: subscription.headers.req_id }, errcode: 0 }));
    await waitFor(() => logs.includes('authenticated'));
    const msg = { msgid: 'in-1', aibotid: 'test-bot', from: { userid: 'staff' }, chattype: 'single',
      msgtype: 'text', text: { content: '我的工单' } };
    peer.send(JSON.stringify({ cmd: 'aibot_msg_callback', headers: { req_id: 'callback-1' }, body: msg }));
    const reply = await waitFor(() => wire.find(frame => frame.cmd === 'aibot_respond_msg'));
    const card = reply.body.template_card;
    assert.equal(reply.headers.req_id, 'callback-1');
    assert.equal(reply.body.msgtype, 'template_card');
    assert.equal(records[0].text, '我的工单');
    peer.send(JSON.stringify({
      cmd: 'aibot_event_callback', headers: { req_id: 'click-1' }, body: {
        ...msg, msgid: 'action-1', msgtype: 'event', event: { eventtype: 'template_card_event',
          template_card_event: { event_key: 'show', task_id: card.task_id } },
      },
    }));
    const update = await waitFor(() => wire.find(frame => frame.cmd === 'aibot_respond_update_msg'));
    assert.equal(update.body.template_card.task_id, card.task_id);
    assert.equal(update.headers.req_id, 'click-1');

    peer.send(JSON.stringify({ cmd: 'aibot_event_callback', headers: { req_id: 'enter-1' },
      body: { msgid: 'welcome', aibotid: 'test-bot', from: { userid: 'staff' }, msgtype: 'event', event: { eventtype: 'enter_chat' } } }));
    const welcome = await waitFor(() => wire.find(frame => frame.cmd === 'aibot_respond_welcome_msg'));
    assert.equal(welcome.headers.req_id, 'enter-1');
    assert.equal(welcome.body.msgtype, 'template_card');
    assert.equal(records.at(-1).message_type, 'enter_chat');

    const key = Buffer.alloc(32, 8);
    for (const id of ['media-denied', 'media-accepted']) {
      const body = { ...msg, msgid: id, msgtype: 'image', image: { url: 'https://media.example.test/private',
        aeskey: key.toString('base64') } };
      peer.send(JSON.stringify({ cmd: 'aibot_msg_callback', headers: { req_id: id }, body }));
      await waitFor(() => wire.some(frame => frame.headers.req_id === id));
      assert.equal(downloaded, id === 'media-accepted' ? 1 : 0);
    }
    // A reply frame arrived while the media response remained pending.
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    completeDownload(new Response(Buffer.concat([cipher.update(Buffer.concat([Buffer.from('hello'), Buffer.alloc(27, 27)])), cipher.final()])));
    await waitFor(() => mediaRecords.length);
    assert.deepEqual(mediaRecords, [{ event_id: 'media-accepted', type: 'image', index: 0, content_base64: 'aGVsbG8=' }]);
    assert.ok(!JSON.stringify(records).includes('media.example.test'));
    assert.ok(!JSON.stringify(records).includes(key.toString('base64')));

    deliveries.push({ id: 'm:1', lease_token: 'lease', chat_id: 'staff',
      attachment: { type: 'file', filename: 'test.pdf', content_base64: Buffer.from('%PDF-test').toString('base64') } });
    await worker.poll();
    const sent = wire.find(frame => frame.cmd === 'aibot_send_msg');
    assert.deepEqual(sent.body, { chatid: 'staff', msgtype: 'file', file: { media_id: 'local-media' } });
    assert.deepEqual(acks, [{ id: 'm:1', lease_token: 'lease', status: 'SENT' }]);
    assert.ok(wire.some(frame => frame.cmd === 'aibot_upload_media_chunk'));
    assert.deepEqual(logs, ['authenticated']);
  } finally {
    completeDownload(new Response(null, { status: 403 }));
    await worker.stop();
    for (const socket of ws.clients) socket.terminate();
    await Promise.all([new Promise(resolve => ws.close(resolve)), new Promise(resolve => bridgeServer.close(resolve))]);
  }
});

test('a refused subscription keeps inbound callbacks and outbox polling off the bridge', async () => {
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(ws, 'listening');
  const wire = [], bridgeOps = [], logs = [];
  let peer;
  ws.on('connection', socket => {
    peer = socket;
    socket.on('message', raw => wire.push(JSON.parse(raw)));
  });
  const worker = createWorker({
    client: loopbackClient(ws, 'wrong-local-fixture'),
    botId: 'test-bot',
    bridge: async op => { bridgeOps.push(op); return {}; },
    log: event => logs.push(event),
  });
  worker.start();
  try {
    const subscription = await waitFor(() => wire[0]);
    assertSubscription(subscription, 'wrong-local-fixture');
    peer.send(JSON.stringify({ cmd: 'aibot_msg_callback', headers: { req_id: 'early' },
      body: { msgid: 'early-1', aibotid: 'test-bot', from: { userid: 'staff' },
        chattype: 'single', msgtype: 'text', text: { content: '我的工单' } } }));
    peer.send(JSON.stringify({ headers: { req_id: subscription.headers.req_id },
      errcode: 40001, errmsg: 'fixture credentials rejected' }));
    await waitFor(() => logs.includes('sdk_error'));
    await worker.poll();
    assert.ok(!logs.includes('authenticated'));
    assert.deepEqual(bridgeOps, []);
    assert.deepEqual(wire.map(frame => frame.cmd), ['aibot_subscribe']);
  } finally {
    await worker.stop();
    for (const socket of ws.clients) socket.terminate();
    await new Promise(resolve => ws.close(resolve));
  }
});
