import AiBot from '@wecom/aibot-node-sdk';
import { createBridge } from './bridge.mjs';
import { createInboundMedia } from './inbound-media.mjs';
import { createWorker } from './worker.mjs';

function log(event) {
  console.info(JSON.stringify({ service: 'wecom-bot', event }));
}

function invalidConfig(field) {
  console.error(JSON.stringify({ service: 'wecom-bot', event: 'invalid_config', field }));
  process.exitCode = 1;
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.length === 1 && args[0] === '--check-config';
  if (args.length && !checkOnly) {
    log('invalid_arguments');
    process.exitCode = 1;
    return;
  }
  if (process.env.WECOM_BOT_ENABLED !== 'true') {
    if (checkOnly) return invalidConfig('WECOM_BOT_ENABLED');
    log('disabled');
    return;
  }
  const botId = process.env.WECOM_BOT_ID?.trim();
  const secret = process.env.WECOM_BOT_SECRET?.trim();
  const bridgeSecret = process.env.WECOM_BOT_BRIDGE_SECRET || '';
  if (!botId) return invalidConfig('WECOM_BOT_ID');
  if (!secret) return invalidConfig('WECOM_BOT_SECRET');
  if (bridgeSecret.length < 32 || !bridgeSecret.trim()) return invalidConfig('WECOM_BOT_BRIDGE_SECRET');

  let bridge;
  try {
    bridge = createBridge({
      baseUrl: process.env.WECOM_BOT_API_BASE_URL || 'http://localhost:3000',
      secret: bridgeSecret,
      botId,
    });
  } catch {
    return invalidConfig('WECOM_BOT_API_BASE_URL');
  }
  let media;
  try {
    media = createInboundMedia({ config: process.env.WECOM_BOT_MEDIA_HOSTS, bridge, log });
  } catch {
    return invalidConfig('WECOM_BOT_MEDIA_HOSTS');
  }
  // Optional enterprise private-deployment endpoint; never take this from a message.
  const override = process.env.WECOM_BOT_WS_URL?.trim();
  if (override) {
    const url = URL.canParse(override) ? new URL(override) : null;
    if (!url || url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash) {
      return invalidConfig('WECOM_BOT_WS_URL');
    }
  }
  if (checkOnly) {
    log('config_ok');
    return;
  }
  // SDK debug and error arguments may contain complete frames, filenames or
  // signed media URLs. Only the lifecycle event names are logged by this worker.
  const silent = () => {};
  const client = new AiBot.WSClient({
    ...(override ? {wsUrl: override} : {}),
    botId, secret, maxReconnectAttempts: -1, maxAuthFailureAttempts: -1,
    logger: { debug: silent, info: silent, warn: silent, error: silent },
  });
  const worker = createWorker({ client, botId, bridge, log, media, heartbeatMs: 25000 });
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
