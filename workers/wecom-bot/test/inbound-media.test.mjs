import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import test from 'node:test';
import { createInboundMedia } from '../inbound-media.mjs';

const host = 'media.example.test', key = Buffer.alloc(32, 7);
const source = { url: 'https://' + host + '/file?ticket=fixture', aeskey: key.toString('base64') };
const media = (opts = {}) => createInboundMedia({ config: host, bridge: assert.fail, log: assert.fail, ...opts });
function encrypt(bytes) {
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const pad = 32 - bytes.length % 32;
  return Buffer.concat([cipher.update(Buffer.concat([bytes, Buffer.alloc(pad, pad)])), cipher.final()]);
}

test('media is opt-in and only the first three provider image entries are eligible', () => {
  assert.equal(createInboundMedia({}), null);
  const collector = media();
  for (const config of ['localhost', '127.0.0.1', '::1', '*.example.test', 'sub.localhost', 'media.example.test:443']) {
    assert.throws(() => media({ config }), /Invalid/);
  }
  for (const url of ['http://' + host, 'https://sub.' + host, 'https://user@' + host, 'https://' + host + ':443/file']) {
    assert.deepEqual(collector.sources({ msgtype: 'file', file: { ...source, url } }), []);
  }
  const provider = { msgtype: 'image', image: source };
  assert.deepEqual(collector.sources({ msgtype: 'text', text: { content: source.url }, quote: provider }), []);
  assert.deepEqual(collector.sources({ msgtype: 'voice', voice: source }), []);
  assert.deepEqual(collector.sources({ msgtype: 'mixed', mixed: { msg_item: [
    { msgtype: 'text', text: { content: source.url } }, provider, provider, provider, provider,
  ] } }).map(item => item.index), [0, 1, 2]);
  for (const type of ['image', 'video', 'file']) {
    const [item] = collector.sources({ msgtype: type, [type]: source });
    assert.equal(item.type, type);
    assert.equal(item.index, 0);
  }
});

test('streamed ciphertext and plaintext sizes are independently limited, redirects are rejected', async () => {
  const limit = 4 * 1024 * 1024;
  const calls = [], logs = [];
  let nextResponse;
  const collector = media({
    fetchImpl: async (url, options) => {
      assert.equal(url, source.url);
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.ok(options.signal instanceof AbortSignal);
      assert.deepEqual(options.headers, { 'Accept-Encoding': 'identity' });
      return nextResponse;
    },
    bridge: async (endpoint, payload) => { calls.push([endpoint, payload]); },
    log: code => logs.push(code),
  });
  const candidates = collector.sources({ msgtype: 'image', image: source });
  const expected = Buffer.alloc(limit, 1);
  nextResponse = new Response(encrypt(expected));
  await collector.retain('id', candidates);
  assert.equal(calls.length, 1);
  const [endpoint, payload] = calls[0];
  assert.equal(endpoint, 'media');
  assert.deepEqual(Object.keys(payload).sort(), ['content_base64', 'event_id', 'index', 'type']);
  assert.equal(Buffer.compare(Buffer.from(payload.content_base64, 'base64'), expected), 0);

  const oversized = new ReadableStream({ start(controller) {
    controller.enqueue(Buffer.alloc(limit)); controller.enqueue(Buffer.alloc(33)); controller.close();
  } });
  for (const body of [
    new Response(encrypt(Buffer.alloc(limit + 1))), new Response(oversized), new Response(null, { status: 302 }),
    new Response(Buffer.alloc(2), { headers: { 'content-length': String(limit + 33) } }), new Response('invalid'),
  ]) {
    nextResponse = body;
    await collector.retain('id', candidates);
  }
  assert.deepEqual(logs, Array(5).fill('media_archive_failed'));
  assert.equal(calls.length, 1);
});

test('lost storage acknowledgement retries the same event slot with the original bytes', async () => {
  let fetches = 0;
  const attempts = [];
  const collector = media({
    fetchImpl: async () => { fetches++; return new Response(encrypt(Buffer.from('fixture'))); },
    bridge: async (op, payload) => {
      attempts.push([op, payload]);
      if (attempts.length === 1) throw new Error('lost response');
    },
  });
  await collector.retain('same-id', collector.sources({ msgtype: 'file', file: source }));
  assert.equal(fetches, 1);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
});

test('busy optional archive is bounded without blocking newly received business messages', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = [], logs = [];
  const collector = media({
    maxPending: 1,
    fetchImpl: async () => { await gate; return new Response(encrypt(Buffer.from('fixture'))); },
    bridge: async (_op, payload) => calls.push(payload.event_id),
    log: name => logs.push(name),
  });
  const candidates = collector.sources({ msgtype: 'file', file: source });
  const first = collector.retain('first', candidates);
  await collector.retain('next-while-busy', candidates);
  assert.deepEqual(calls, []);
  assert.deepEqual(logs, ['media_archive_overloaded']);
  release();
  await first;
  await collector.retain('after-drain', candidates);
  assert.deepEqual(calls, ['first', 'after-drain']);
});
