import crypto from 'node:crypto';
import http from 'node:http';

// Well-known public Azurite local emulator development key (not a cloud credential).
const DEV_ACCOUNT = 'devstoreaccount1';
const DEV_KEY = Buffer.from(
  'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==',
  'base64',
);

export function signAzuriteQueueRequest({ method, pathAndQuery, date, contentLength = '' }) {
  const canonicalResource = `/${DEV_ACCOUNT}/${DEV_ACCOUNT}${pathAndQuery.split('?')[0]}`;
  const stringToSign = [
    method,
    '',
    contentLength ? 'application/xml' : '',
    '',
    `x-ms-date:${date}`,
    'x-ms-version:2021-12-02',
    canonicalResource,
  ].join('\n');
  const signature = crypto
    .createHmac('sha256', DEV_KEY)
    .update(stringToSign)
    .digest('base64');
  return {
    Authorization: `SharedKeyLite ${DEV_ACCOUNT}:${signature}`,
    'x-ms-date': date,
    'x-ms-version': '2021-12-02',
    ...(contentLength ? { 'content-length': String(contentLength) } : {}),
  };
}

export function processQueuePayload(rawBase64) {
  const decoded = Buffer.from(rawBase64, 'base64').toString('utf8');
  const parsed = JSON.parse(decoded);
  if (!parsed || typeof parsed.event !== 'string' || !parsed.event.trim()) {
    throw new Error('Evento de cola inválido');
  }
  return {
    event: parsed.event.trim(),
    processedAt: new Date().toISOString(),
    status: 'PROCESSED',
  };
}

export function createFunctionServer({ queueBaseUrl, queueName = 'chaski-events', fetcher = fetch } = {}) {
  const processed = [];

  async function ensureQueue() {
    if (!queueBaseUrl) return;
    const date = new Date().toUTCString();
    const path = `/${queueName}`;
    const res = await fetcher(`${queueBaseUrl}${path}`, {
      method: 'PUT',
      headers: signAzuriteQueueRequest({ method: 'PUT', pathAndQuery: path, date }),
    });
    if (!res.ok) throw new Error(`Azurite create queue HTTP ${res.status}`);
  }

  async function enqueueMessage(payload) {
    if (!queueBaseUrl) {
      const result = processQueuePayload(Buffer.from(JSON.stringify(payload)).toString('base64'));
      processed.push(result);
      return { mode: 'in-memory', result };
    }
    await ensureQueue();
    const date = new Date().toUTCString();
    const body = `<QueueMessage><MessageText>${Buffer.from(JSON.stringify(payload)).toString('base64')}</MessageText></QueueMessage>`;
    const path = `/${queueName}/messages`;
    const res = await fetcher(`${queueBaseUrl}${path}`, {
      method: 'POST',
      headers: {
        ...signAzuriteQueueRequest({ method: 'POST', pathAndQuery: path, date, contentLength: Buffer.byteLength(body) }),
        'content-type': 'application/xml',
      },
      body,
    });
    if (!res.ok) throw new Error(`Azurite enqueue HTTP ${res.status}`);
    return { mode: 'azurite', queued: true };
  }

  async function pollOnce() {
    if (!queueBaseUrl) return 0;
    await ensureQueue();
    const date = new Date().toUTCString();
    const path = `/${queueName}/messages`;
    const res = await fetcher(`${queueBaseUrl}${path}?numofmessages=1`, {
      method: 'GET',
      headers: signAzuriteQueueRequest({ method: 'GET', pathAndQuery: path, date }),
    });
    if (!res.ok) throw new Error(`Azurite poll HTTP ${res.status}`);
    const xml = await res.text();
    const textMatch = /<MessageText>([^<]+)<\/MessageText>/.exec(xml);
    const idMatch = /<MessageId>([^<]+)<\/MessageId>/.exec(xml);
    const popMatch = /<PopReceipt>([^<]+)<\/PopReceipt>/.exec(xml);
    if (!textMatch || !idMatch || !popMatch) return 0;
    const item = processQueuePayload(textMatch[1]);
    const messageId = idMatch[1];
    const popReceipt = popMatch[1];
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(messageId) || !/^[a-zA-Z0-9+/=_-]{1,128}$/.test(popReceipt)) {
      throw new Error('Identificador o recibo de Azurite inválido');
    }
    const delDate = new Date().toUTCString();
    const delPath = `/${queueName}/messages/${messageId}`;
    const deleteUrl = new URL(`${queueBaseUrl}${delPath}`);
    deleteUrl.searchParams.set('popreceipt', popReceipt);
    const deleted = await fetcher(deleteUrl.toString(), {
      method: 'DELETE',
      headers: signAzuriteQueueRequest({ method: 'DELETE', pathAndQuery: delPath, date: delDate }),
    });
    if (!deleted.ok) throw new Error(`Azurite delete HTTP ${deleted.status}`);
    processed.push(item);
    return 1;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', archetype: 'function', processedCount: processed.length }));
        return;
      }
      if (req.method === 'GET' && req.url === '/api/processed') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: processed }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/enqueue') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const out = await enqueueMessage(body);
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/poll') {
        const count = await pollOnce();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ processed: count, total: processed.length }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });

  return { server, processed, pollOnce, enqueueMessage };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  const port = Number(process.env.PORT ?? 7071);
  const { server, pollOnce } = createFunctionServer({
    queueBaseUrl: process.env.AZURITE_QUEUE_URL,
    queueName: process.env.QUEUE_NAME ?? 'chaski-events',
  });
  setInterval(() => {
    pollOnce().catch(() => undefined);
  }, 2000);
  server.listen(port, '0.0.0.0', () => {
    console.log(JSON.stringify({ message: 'chaski function listening', port }));
  });
}
