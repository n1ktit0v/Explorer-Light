import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { CoreRpc } from '../src/rpc.js';

test('CoreRpc bounds concurrent requests and closes idle connections', async () => {
  const sockets = new Set();
  const connectionHeaders = [];
  let active = 0;
  let maxActive = 0;
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    active++;
    maxActive = Math.max(maxActive, active);
    connectionHeaders.push(req.headers.connection);
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      setTimeout(() => {
        const payload = JSON.parse(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: payload.id, result: payload.method, error: null }));
      }, 20);
    });
    res.on('finish', () => { active--; });
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const rpc = new CoreRpc({
    protocol: 'http',
    host: '127.0.0.1',
    port: server.address().port,
    user: 'test',
    password: 'test',
    timeoutMs: 2000,
    maxConcurrent: 2
  });

  try {
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) => rpc.call('test', [index])));
    assert.equal(results.length, 12);
    assert.equal(requests, 12);
    assert.ok(maxActive > 1);
    assert.ok(maxActive <= 2);
    assert.ok(connectionHeaders.every(value => value === 'close'));
    await new Promise(resolve => setTimeout(resolve, 75));
    assert.equal(sockets.size, 0);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('CoreRpc does not retry queued timeouts and releases the slot', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (url, options) => {
    calls++;
    if (calls > 1) {
      const payload = JSON.parse(options.body);
      return Promise.resolve(new Response(JSON.stringify({ id: payload.id, result: 'ok', error: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      }));
    }
    return new Promise((resolve, reject) => {
      if (options.signal.aborted) {
        reject(options.signal.reason);
        return;
      }
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    });
  };

  const rpc = new CoreRpc({
    protocol: 'http',
    host: '127.0.0.1',
    port: 1,
    user: 'test',
    password: 'test',
    timeoutMs: 1000,
    maxConcurrent: 1
  });
  let active;
  try {
    active = rpc.post({ jsonrpc: '1.0', id: 1, method: 'slow', params: [] }, 80);
    const activeRejection = assert.rejects(active, /timed out after 80 ms/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);

    await assert.rejects(rpc.call('queued', [], 10), error => {
      return error.message.includes('timed out after 10 ms') && error.retryOnTimeout === false;
    });
    assert.equal(calls, 1);
    await activeRejection;
    assert.equal(calls, 1);
    assert.equal(await rpc.call('after', [], 100), 'ok');
    assert.equal(calls, 2);
  } finally {
    if (active) await active.catch(() => {});
    globalThis.fetch = originalFetch;
  }
});
