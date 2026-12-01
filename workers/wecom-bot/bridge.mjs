const MAX_RESPONSE_BYTES = 6 * 1024 * 1024;

export class BridgeError extends Error {
  constructor(status) {
    super('Bridge request failed');
    this.status = status;
  }
}

export function createBridge({ baseUrl, secret, botId, fetchImpl = fetch }) {
  const base = new URL(baseUrl);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('Invalid WECOM_BOT_API_BASE_URL');
  }
  return async (endpoint, payload) => {
    const url = new URL('/api/internal/wecom-bot/' + endpoint, base);
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + secret,
        'X-Wecom-Bot-Id': botId,
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new BridgeError(response.status);
    }
    // A claim can carry a 4 MiB attachment in base64. Bound chunked responses too.
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) throw new Error('Bridge response exceeds size limit');
      chunks.push(chunk);
    }
    return size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  };
}
