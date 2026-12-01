import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const cwd = new URL('../', import.meta.url);
const fixture = {
  ...process.env,
  WECOM_BOT_ENABLED: 'true',
  WECOM_BOT_ID: 'placeholder-id',
  WECOM_BOT_SECRET: 'placeholder-provider-secret',
  WECOM_BOT_BRIDGE_SECRET: 'placeholder-bridge-secret-for-local-checks',
  WECOM_BOT_WS_URL: 'wss://127.0.0.1:1',
  WECOM_BOT_API_BASE_URL: 'http://127.0.0.1:1',
  WECOM_BOT_MEDIA_HOSTS: '',
};

function check(env, flag = '--check-config') {
  return run(process.execPath, ['index.mjs', flag], { cwd, env, timeout: 5000 });
}

test('config check exits before opening provider or bridge connections', async () => {
  let connections = 0;
  const server = createServer(socket => { connections++; socket.destroy(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const host = '127.0.0.1:' + server.address().port;
    const { stdout, stderr } = await check({ ...fixture, WECOM_BOT_WS_URL: 'wss://' + host,
      WECOM_BOT_API_BASE_URL: 'http://' + host });
    assert.deepEqual(JSON.parse(stdout), { service: 'wecom-bot', event: 'config_ok' });
    assert.equal(stderr, '');
    assert.equal(connections, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('config errors name only the offending field and exit nonzero', async () => {
  const invalid = {
    WECOM_BOT_ENABLED: 'false', WECOM_BOT_ID: '', WECOM_BOT_SECRET: ' ',
    WECOM_BOT_BRIDGE_SECRET: 'short', WECOM_BOT_WS_URL: 'ws://127.0.0.1',
    WECOM_BOT_API_BASE_URL: 'invalid-base', WECOM_BOT_MEDIA_HOSTS: '*',
  };
  for (const [field, value] of Object.entries(invalid)) {
    await assert.rejects(check({ ...fixture, [field]: value }), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.deepEqual(JSON.parse(error.stderr), { service: 'wecom-bot', event: 'invalid_config', field });
      return true;
    });
  }
  await assert.rejects(check(fixture, '--check-conf'), error =>
    error.code === 1 && JSON.parse(error.stdout).event === 'invalid_arguments');
});
