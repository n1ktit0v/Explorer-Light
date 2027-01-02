import assert from 'node:assert/strict';
import test from 'node:test';
import { CoreRpc } from '../src/rpc.js';

function rpcOptions(onRpcRequest, overrides = {}) {
  return {
    protocol: 'http',
    host: '127.0.0.1',
    port: 1,
    user: 'test',
    password: 'test',
    timeoutMs: 1000,
    onRpcRequest,
    ...overrides
  };
}

test('CoreRpc metrics count actual attempts, retries and batch methods', async () => {
  const originalFetch = globalThis.fetch;
  const reported = [];
  const details = [];
  let attempts = 0;
  globalThis.fetch = async (url, options) => {
    attempts += 1;
    const payload = JSON.parse(options.body);
    if (attempts === 1) throw new TypeError('fetch failed');
    const reply = Array.isArray(payload)
      ? payload.map(item => ({ id: item.id, result: item.method, error: null }))
      : { id: payload.id, result: payload.method, error: null };
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const rpc = new CoreRpc(rpcOptions((methods, info) => {
    reported.push(methods);
    details.push(info);
  }));

  try {
    assert.equal(await rpc.call('retry'), 'retry');
    assert.deepEqual(await rpc.batch([{ method: 'one' }, { method: 'two' }]), ['one', 'two']);
    assert.equal(attempts, 3);
    assert.deepEqual(reported, [1, 1, 2]);
    assert.deepEqual(details.map(info => info.methods), [['retry'], ['retry'], ['one', 'two']]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('CoreRpc metrics exclude requests rejected by the local queue', async () => {
  const originalFetch = globalThis.fetch;
  const reported = [];
  const queueEvents = [];
  let release;
  globalThis.fetch = (url, options) => {
    const payload = JSON.parse(options.body);
    return new Promise(resolve => {
      release = () => resolve(new Response(JSON.stringify({ id: payload.id, result: payload.method, error: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      }));
    });
  };
  const rpc = new CoreRpc(rpcOptions(methods => reported.push(methods), {
    maxConcurrent: 1,
    maxQueue: 0,
    queueTimeoutMs: 1000,
    onRpcQueueEvent: event => queueEvents.push(event)
  }));
  let first;

  try {
    first = rpc.call('first');
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(rpc.call('second'), error => error.code === 'RPC_BUSY');
    assert.deepEqual(reported, [1]);
    const rejected = queueEvents.find(event => event.type === 'rejected');
    assert.equal(rejected.reason, 'full');
    assert.equal(rejected.queued, false);
    release();
    assert.equal(await first, 'first');
    assert.deepEqual(reported, [1]);
  } finally {
    if (release) release();
    if (first) await first.catch(() => {});
    globalThis.fetch = originalFetch;
  }
});

test('CoreRpc metrics cannot break RPC when the callback fails', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ id: payload.id, result: 'ok', error: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const rpc = new CoreRpc(rpcOptions(() => { throw new Error('metrics unavailable'); }));

  try {
    assert.equal(await rpc.call('test'), 'ok');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('CoreRpc reports queue depth and wait time', async () => {
  const originalFetch = globalThis.fetch;
  let now = 0;
  let releaseFirst;
  const events = [];
  globalThis.fetch = (url, options) => {
    const payload = JSON.parse(options.body);
    if (payload.method === 'first') {
      return new Promise(resolve => {
        releaseFirst = () => resolve(new Response(JSON.stringify({ id: payload.id, result: 'first', error: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }));
      });
    }
    return Promise.resolve(new Response(JSON.stringify({ id: payload.id, result: payload.method, error: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    }));
  };
  const rpc = new CoreRpc(rpcOptions(() => {}, {
    maxConcurrent: 1,
    maxQueue: 2,
    queueTimeoutMs: 1000,
    now: () => now,
    onRpcQueueEvent: event => events.push(event)
  }));
  let first;
  let second;

  try {
    first = rpc.call('first');
    await new Promise(resolve => setImmediate(resolve));
    second = rpc.call('second');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rpc.queueDepth, 1);
    now = 25;
    releaseFirst();
    assert.equal(await first, 'first');
    assert.equal(await second, 'second');
    assert.equal(rpc.queueDepth, 0);
    assert.equal(events.find(event => event.type === 'queued').depth, 1);
    assert.equal(events.find(event => event.type === 'acquired' && event.queued).waitMs, 25);
  } finally {
    if (releaseFirst) releaseFirst();
    await Promise.allSettled([first, second].filter(Boolean));
    globalThis.fetch = originalFetch;
  }
});

test('CoreRpc reports queued timeout as a rejected request', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let releaseActive;
  const events = [];
  globalThis.fetch = (url, options) => {
    calls += 1;
    const payload = JSON.parse(options.body);
    if (calls === 1) {
      return new Promise((resolve, reject) => {
        releaseActive = () => resolve(new Response(JSON.stringify({ id: payload.id, result: payload.method, error: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }));
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      });
    }
    return Promise.resolve(new Response(JSON.stringify({ id: payload.id, result: payload.method, error: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    }));
  };
  const rpc = new CoreRpc(rpcOptions(() => {}, {
    maxConcurrent: 1,
    maxQueue: 1,
    queueTimeoutMs: 20,
    onRpcQueueEvent: event => events.push(event)
  }));
  let active;

  try {
    active = rpc.call('active', [], 1000);
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(rpc.call('queued'), error => error.code === 'RPC_BUSY');
    assert.equal(calls, 1);
    const rejected = events.find(event => event.type === 'rejected');
    assert.equal(rejected.reason, 'timeout');
    assert.equal(rejected.queued, true);
    assert.ok(rejected.waitMs >= 0);
  } finally {
    if (releaseActive) releaseActive();
    if (active) await active.catch(() => {});
    globalThis.fetch = originalFetch;
  }
});
