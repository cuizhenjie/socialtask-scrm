import AiBot from '@wecom/aibot-node-sdk';
import { createBridge } from './bridge.mjs';
import { createInboundMedia } from './inbound-media.mjs';
import { createWorker } from './worker.mjs';

function log(event) {
  console.info(JSON.stringify({ service: 'wecom-bot', event }));
}

function main() {
  if (process.env.WECOM_BOT_ENABLED !== 'true') {
    log('disabled');
    return;
  }
  const botId = process.env.WECOM_BOT_ID?.trim();
  const secret = process.env.WECOM_BOT_SECRET?.trim();
  const bridgeSecret = process.env.WECOM_BOT_BRIDGE_SECRET || '';
  if (!botId || !secret || bridgeSecret.length < 32) throw new Error('Missing bot configuration');
  const bridge = createBridge({
    baseUrl: process.env.WECOM_BOT_API_BASE_URL || 'http://localhost:3000',
    secret: bridgeSecret,
    botId,
  });
  // SDK debug and error arguments may contain complete frames, filenames or
  // signed media URLs. Only the lifecycle event names are logged by this worker.
  const silent = () => {};
  // Optional enterprise private-deployment endpoint; never take this from a message.
  const override = process.env.WECOM_BOT_WS_URL?.trim();
  if (override) {
    const url = new URL(override);
    if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash) throw new Error('Invalid bot endpoint');
  }
  const client = new AiBot.WSClient({
    ...(override ? {wsUrl: override} : {}),
    botId, secret, maxReconnectAttempts: -1, maxAuthFailureAttempts: -1,
    logger: { debug: silent, info: silent, warn: silent, error: silent },
  });
  const media = createInboundMedia({ config: process.env.WECOM_BOT_MEDIA_HOSTS, bridge, log });
  const worker = createWorker({ client, botId, bridge, log, media });
  let shutdown;
  const stop = () => {
    if (shutdown) return;
    const deadline = setTimeout(() => {
      log('shutdown_deadline');
      client.disconnect();
      process.exit(1);
    }, 35000);
    shutdown = worker.stop().finally(() => clearTimeout(deadline));
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  worker.start();
}

try {
  main();
} catch {
  log('startup_failed');
  process.exitCode = 1;
}
