import test from 'node:test';
import assert from 'node:assert/strict';
import { createFunctionServer, processQueuePayload, signAzuriteQueueRequest } from '../src/server.mjs';

test('processQueuePayload validates and processes base64 queue messages', () => {
  const encoded = Buffer.from(JSON.stringify({ event: 'order.created' })).toString('base64');
  const result = processQueuePayload(encoded);
  assert.equal(result.event, 'order.created');
  assert.equal(result.status, 'PROCESSED');
  assert.throws(() => processQueuePayload(Buffer.from('{}').toString('base64')));
});

test('signAzuriteQueueRequest generates SharedKeyLite header', () => {
  const headers = signAzuriteQueueRequest({
    method: 'PUT',
    pathAndQuery: '/chaski-events',
    date: 'Wed, 02 Dec 2026 20:00:00 GMT',
  });
  assert.match(headers.Authorization, /^SharedKeyLite devstoreaccount1:[A-Za-z0-9+/=]+$/);
});

test('HTTP trigger responds on /api/health and enqueues/processes messages', async () => {
  const { server } = createFunctionServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    const enq = await fetch(`http://127.0.0.1:${port}/api/enqueue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'demo.ping' }),
    });
    assert.equal(enq.status, 202);
    const list = await (await fetch(`http://127.0.0.1:${port}/api/processed`)).json();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].event, 'demo.ping');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
