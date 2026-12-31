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

test('CoreRpc waits in queue without consuming the execution timeout', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    const payload = JSON.parse(options.body);
    if (calls === 1) await new Promise(resolve => setTimeout(resolve, 50));
    return new Response(JSON.stringify({ id: payload.id, result: payload.method, error: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const rpc = new CoreRpc({
    protocol: 'http',
    host: '127.0.0.1',
    port: 1,
    user: 'test',
    password: 'test',
    timeoutMs: 30,
    queueTimeoutMs: 500,
    maxConcurrent: 1
  });

  try {
    const first = rpc.call('first', [], 200);
    await new Promise(resolve => setImmediate(resolve));
    const second = rpc.call('second', [], 30);
    assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('CoreRpc rejects queued timeouts as RPC_BUSY without retrying and releases the slot', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (url, options) => {
    calls++;
    const payload = JSON.parse(options.body);
    if (calls > 1) {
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
    queueTimeoutMs: 40,
    maxConcurrent: 1
  });
  let active;
  try {
    active = rpc.post({ jsonrpc: '1.0', id: 1, method: 'slow', params: [] }, 80);
    const activeRejection = assert.rejects(active, error => {
      return error.message.includes('request timed out after 80 ms') && error.retryOnTimeout === true;
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);

    await assert.rejects(rpc.call('queued', [], 1000), error => {
      return error.code === 'RPC_BUSY'
        && error.httpStatus === 503
        && error.retryOnTimeout === false
        && error.message === '42-coin RPC queue timed out after 40 ms.';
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

test('CoreRpc rejects requests above the bounded queue without calling fetch', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    const payload = JSON.parse(options.body);
    if (calls === 1) await new Promise(resolve => setTimeout(resolve, 40));
    return new Response(JSON.stringify({ id: payload.id, result: payload.method, error: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const rpc = new CoreRpc({
    protocol: 'http',
    host: '127.0.0.1',
    port: 1,
    user: 'test',
    password: 'test',
    timeoutMs: 500,
    queueTimeoutMs: 500,
    maxConcurrent: 1,
    maxQueue: 1
  });
  let first;
  let second;
  try {
    first = rpc.call('first');
    await new Promise(resolve => setImmediate(resolve));
    second = rpc.call('second');
    await new Promise(resolve => setImmediate(resolve));

    await assert.rejects(rpc.call('third'), error => {
      return error.code === 'RPC_BUSY'
        && error.httpStatus === 503
        && error.retryOnTimeout === false
        && error.message === '42-coin RPC queue is full; try again shortly.';
    });
    assert.equal(calls, 1);
    assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
    assert.equal(calls, 2);
  } finally {
    await Promise.allSettled([first, second].filter(Boolean));
    globalThis.fetch = originalFetch;
  }
});
