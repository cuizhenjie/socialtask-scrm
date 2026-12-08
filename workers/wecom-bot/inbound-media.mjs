import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { BridgeError } from './bridge.mjs';
import AiBot from '@wecom/aibot-node-sdk';

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_ENCRYPTED_BYTES = MAX_BYTES + 32;
const MAX_ITEMS = 3;
const TYPES = new Set(['image', 'file', 'video']);

function parseHosts(config) {
  const hosts = new Set();
  for (const item of config.split(',')) {
    const host = item.trim().toLowerCase();
    if (!host) continue;
    const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
    if (host.length > 253 || !domain.test(host) || isIP(host) || host.endsWith('.localhost') || host.endsWith('.local')) {
      throw new Error('Invalid WECOM_BOT_MEDIA_HOSTS');
    }
    hosts.add(host);
  }
  return hosts;
}

function allowedSource(item, hosts, index) {
  const type = item.msgtype;
  const url = item[type]?.url;
  const key = item[type]?.aeskey;
  if (typeof url !== 'string' || url.length > 8192 || /[\s\\]/.test(url) || typeof key !== 'string' ||
      !/^[A-Za-z0-9+/]{43}=?$/.test(key) || Buffer.from(key, 'base64').length !== 32) return null;
  // Validate the raw authority as well: URL normalizes an explicit :443 away.
  const authority = /^https:\/\/([^/?#]+)/i.exec(url)?.[1]?.toLowerCase();
  if (!hosts.has(authority)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== authority || parsed.hash) return null;
  } catch {
    return null;
  }
  return { index, type, url, key };
}

async function readMedia(source, fetchImpl) {
  // No headers, token, cookies or request body from the bridge are forwarded.
  const response = await fetchImpl(source.url, {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8000),
    headers: { 'Accept-Encoding': 'identity' },
  });
  const encoding = response.headers.get('content-encoding');
  if (response.status !== 200 || response.redirected || (encoding && encoding !== 'identity') ||
      Number(response.headers.get('content-length')) > MAX_ENCRYPTED_BYTES) {
    await response.body?.cancel();
    throw new Error('Unsupported media response');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_ENCRYPTED_BYTES) throw new Error('Media exceeds size limit');
    chunks.push(chunk);
  }
  const bytes = AiBot.decryptFile(Buffer.concat(chunks, size), source.key);
  if (!bytes.length || bytes.length > MAX_BYTES) throw new Error('Media exceeds size limit');
  return bytes;
}

export function createInboundMedia({ config = '', bridge, log, fetchImpl = fetch, maxPending = 24 }) {
  const hosts = parseHosts(config);
  if (!hosts.size) return null;
  // Serialize the memory-intensive download/decrypt/upload step across messages.
  // Waiting jobs retain just three short-lived URL/key pairs each.
  let tail = Promise.resolve();
  let pending = 0;
  async function retainOne(eventId, source) {
    try {
      const bytes = await readMedia(source, fetchImpl);
      const payload = { event_id: eventId, index: source.index, type: source.type,
        content_base64: bytes.toString('base64') };
      try {
        await bridge('media', payload);
      } catch (error) {
        if (error instanceof BridgeError && error.status < 500 && error.status !== 429) throw error;
        // Same event/slot and bytes: the bridge can acknowledge a lost result idempotently.
        await delay(250);
        await bridge('media', payload);
      }
    } catch {
      log('media_archive_failed');
    }
  }
  return {
    sources(body) {
      const candidates = [];
      if (TYPES.has(body.msgtype)) {
        candidates.push(body);
      } else if (body.msgtype === 'mixed' && Array.isArray(body.mixed?.msg_item)) {
        for (const item of body.mixed.msg_item) {
          if (item?.msgtype === 'image') candidates.push(item);
          if (candidates.length === MAX_ITEMS) break;
        }
      }
      return candidates.map((item, index) => allowedSource(item, hosts, index)).filter(Boolean);
    },
    retain(eventId, sources) {
      // Accept or skip the whole optional archive. Do not retain a partial mixed message
      // just because the worker was saturated; the normal event is already recorded.
      if (!sources.length) return Promise.resolve();
      if (pending + sources.length > maxPending) {
        log('media_archive_overloaded');
        return Promise.resolve();
      }
      pending += sources.length;
      const run = async () => {
        try {
          for (const source of sources) await retainOne(eventId, source);
        } finally {
          pending -= sources.length;
        }
      };
      tail = tail.then(run, run);
      return tail;
    },
  };
}
