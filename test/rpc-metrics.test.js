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
  const rpc = new CoreRpc(rpcOptions(methods => reported.push(methods)));

  try {
    assert.equal(await rpc.call('retry'), 'retry');
    assert.deepEqual(await rpc.batch([{ method: 'one' }, { method: 'two' }]), ['one', 'two']);
    assert.equal(attempts, 3);
    assert.deepEqual(reported, [1, 1, 2]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('CoreRpc metrics exclude requests rejected by the local queue', async () => {
  const originalFetch = globalThis.fetch;
  const reported = [];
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
    queueTimeoutMs: 1000
  }));
  let first;

  try {
    first = rpc.call('first');
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(rpc.call('second'), error => error.code === 'RPC_BUSY');
    assert.deepEqual(reported, [1]);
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
