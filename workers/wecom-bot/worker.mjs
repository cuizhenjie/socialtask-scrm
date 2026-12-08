import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { BridgeError } from './bridge.mjs';
import { deliver, normalizeFrame, respond } from './transport.mjs';

export function createWorker({ client, botId, bridge, log, media, pollMs = 5000, heartbeatMs = 0, busyPollMs = 1000, now = performance.now.bind(performance) }) {
  let authenticated = false;
  let stopping = false;
  let pollTimer;
  let heartbeatTimer;
  let nextPollMs = pollMs;
  let polling;
  let pendingAck;
  let claimedSinceHeartbeat = false;
  let lastBridgeError = '';
  const workerId = randomUUID();
  const inbound = new Set();

  async function heartbeat() {
    try {
      await bridge('heartbeat', {
        worker_id: workerId,
        connected: authenticated,
        claimed: claimedSinceHeartbeat,
        ...(lastBridgeError ? { error: lastBridgeError } : {}),
      });
      claimedSinceHeartbeat = false;
      lastBridgeError = '';
    } catch {
      log('heartbeat_failed');
    }
  }

  async function submitAck() {
    try {
      await bridge('ack', pendingAck);
      pendingAck = undefined;
    } catch (error) {
      if (error instanceof BridgeError && [404, 409, 410].includes(error.status)) {
        // The server already reconciled this lease. Never send its payload again.
        log('lease_closed');
        pendingAck = undefined;
        return;
      }
      throw error;
    }
  }

  async function pump() {
    if (pendingAck) await submitAck();
    for (let i = 0; i < 10 && authenticated && !stopping; i++) {
      const { delivery } = await bridge('claim', {});
      if (!delivery) return i > 0 ? "drained" : "idle";
      if (!delivery.id || !delivery.lease_token) throw new Error('Invalid lease');
      claimedSinceHeartbeat = true;
      const outcome = authenticated
        ? await deliver(client, delivery)
        : { status: 'FAILED', error_code: 'unavailable_before_send' };
      pendingAck = { id: delivery.id, lease_token: delivery.lease_token, ...outcome };
      await submitAck();
    }
    return "batch";
  }

  function poll() {
    if (!polling && !stopping) {
      clearTimeout(pollTimer);
      polling = pump()
        .then(state => {
          nextPollMs = state === "batch" ? busyPollMs : state === "drained"
            ? pollMs : Math.min(Math.max(nextPollMs, pollMs) * 2, 30000);
        })
        .catch((error) => {
          log('bridge_poll_failed');
          lastBridgeError = error instanceof BridgeError ? 'bridge_' + error.status : 'bridge_request_failed';
          nextPollMs = pendingAck ? pollMs : Math.min(nextPollMs * 2, 30000);
        }).finally(() => {
          polling = undefined;
          if (!stopping && (authenticated || pendingAck)) pollTimer = setTimeout(poll, nextPollMs);
        });
    }
    return polling;
  }

  async function handle(event, requestId, receivedAt, sources) {
    let response;
    // Both attempts carry the same platform msgid. The bridge deduplicates all
    // business changes before returning a card.
    try {
      response = await bridge('event', event);
    } catch (error) {
      if (error instanceof BridgeError && error.status >= 400 && error.status < 500 && error.status !== 429) throw error;
      await delay(250);
      response = await bridge('event', event);
    }
    // Start the time-sensitive reply first. Archival is independent of its ACK.
    const reply = authenticated ? respond(client, event, requestId, response, now() - receivedAt) : undefined;
    const archive = sources?.length && response?.accept_media === true ? media.retain(event.event_id, sources) : undefined;
    const [result] = await Promise.allSettled([reply, archive]);
    if (result.status === 'rejected') throw result.reason;
  }

  function receive(frame) {
    const receivedAt = now();
    if (stopping || !authenticated) return;
    const requestId = frame?.headers?.req_id;
    if (typeof requestId !== 'string' || !requestId.trim()) return;
    const event = normalizeFrame(frame, botId);
    if (!event) return;
    const sources = media?.sources(frame.body);
    const job = handle(event, requestId, receivedAt, sources)
      .catch(() => log('callback_failed'))
      .finally(() => inbound.delete(job));
    inbound.add(job);
  }

  return {
    start() {
      client.on('authenticated', () => {
        authenticated = true;
        log('authenticated');
        void poll();
      });
      client.on('disconnected', () => {
        authenticated = false;
        log('disconnected');
      });
      client.on('event.disconnected_event', () => log('connection_replaced'));
      client.on('error', () => log('sdk_error'));
      client.on('message', receive);
      client.on('event.enter_chat', receive);
      client.on('event.template_card_event', receive);
      if (heartbeatMs > 0) {
        void heartbeat();
        heartbeatTimer = setInterval(() => void heartbeat(), heartbeatMs);
      }
      client.connect();
    },
    poll,
    async stop() {
      stopping = true;
      clearTimeout(pollTimer);
      clearInterval(heartbeatTimer);
      client.off('message', receive);
      client.off('event.enter_chat', receive);
      client.off('event.template_card_event', receive);
      try {
        await Promise.allSettled([...inbound, polling]);
        if (pendingAck) await submitAck();
      } catch {
        // A claimed delivery left unacknowledged is marked UNKNOWN on expiry.
        log('ack_pending_on_shutdown');
      } finally {
        authenticated = false;
        client.disconnect();
      }
    },
  };
}
