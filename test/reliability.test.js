import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { createTimedCache } from '../src/timed-cache.js';
import { RpcError, CoreRpc } from '../src/rpc.js';
test('RPC errors preserve Core codes even with HTTP 500', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => new Response(JSON.stringify({ id: JSON.parse(options.body).id, error: { code: -5, message: 'No such transaction' }, result: null }), { status: 500 });
  try {
    const rpc = new CoreRpc({ protocol: 'http', host: 'localhost', port: 1, user: 'test', password: 'test', timeoutMs: 1000 });
    await assert.rejects(rpc.call('getrawtransaction'), error => error.code === -5 && error.method === 'getrawtransaction' && error.message === 'No such transaction');
    globalThis.fetch = async () => new Response('not JSON', { status: 503 });
    await assert.rejects(rpc.call('getblockcount'), /invalid response/);
  } finally { globalThis.fetch = original; }
});
test('RPC cache is bounded, deduplicates, expires and recovers from failure', async () => {
  let time = 0, calls = 0;
  const cache = createTimedCache(2, () => time);
  const producer = () => ++calls;
  const a = cache('a', 10, producer);
  assert.equal(a, cache('a', 10, producer));
  assert.equal(await a, 1);
  await cache('b', 10, producer); await cache('c', 10, producer);
  assert.equal(await cache('a', 10, producer), 4);
  time = 11;
  assert.equal(await cache('a', 10, producer), 5);
  await assert.rejects(cache('failed', 10, () => { throw new Error('offline'); }));
  assert.equal(await cache('failed', 10, () => 'recovered'), 'recovered');
});
test('callVerbose retries with the alternate verbosity type on wallet type mismatch', async () => {
  const { callVerbose } = await import('../src/rpc.js');
  const seen = [];
  const strict = { call: async (method, params) => {
    seen.push(params[1]);
    if (typeof params[1] === 'number') throw new RpcError('value is type int, expected bool', { code: -3, method });
    return { ok: true, verbosity: params[1] };
  } };
  assert.deepEqual(await callVerbose(strict, 'getblock', 'hash', 2), { ok: true, verbosity: true });
  assert.deepEqual(seen, [2, true]);
  const legacy = { call: async (method, params) => {
    if (typeof params[1] === 'boolean') throw new RpcError('value is type bool, expected int', { code: -3, method });
    return { ok: true, verbosity: params[1] };
  } };
  assert.deepEqual(await callVerbose(legacy, 'getrawtransaction', 'txid', true), { ok: true, verbosity: 1 });
  const failing = { call: async () => { throw new RpcError('boom', { code: -8 }); } };
  await assert.rejects(callVerbose(failing, 'getblock', 'hash', 1), /boom/);
});
test('batchVerbose retries a failed batch with flipped verbosity types', async () => {
  const { batchVerbose } = await import('../src/rpc.js');
  const calls = [{ method: 'getblockhash', params: [1] }, { method: 'getblock', params: ['h', 1] }];
  const seen = [];
  const strict = { batch: async (entries) => {
    seen.push(entries.map(e => e.params?.[1]));
    if (entries.some(e => e.method === 'getblock' && typeof e.params[1] === 'number')) throw new RpcError('value is type int, expected bool', { code: -1, method: 'getblock' });
    return entries.map(e => (e.method === 'getblockhash' ? 'h' : { ok: e.params[1] }));
  } };
  const out = await batchVerbose(strict, calls);
  assert.deepEqual(out, ['h', { ok: true }]);
  assert.deepEqual(seen, [[undefined, 1], [undefined, true]]);
});

test('RPC call retries a transient connection failure once', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls += 1;
    if (calls === 1) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ id: JSON.parse(options.body).id, result: 'ok', error: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  try {
    const rpc = new CoreRpc({ protocol: 'http', host: 'localhost', port: 1, user: 'test', password: 'test', timeoutMs: 1000 });
    assert.equal(await rpc.call('getblockcount'), 'ok');
    assert.equal(calls, 2);
  } finally { globalThis.fetch = original; }
});

test('recent transactions use resilient verbose block fetches instead of a block batch', async () => {
  const source = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function recentTransactions');
  const end = source.indexOf('async function handleAi', start);
  const context = vm.createContext({
    rpc: { call: async method => {
      if (method === 'getblockcount') return 2;
      throw new Error('Unexpected RPC method ' + method);
    } },
    batchVerbose: async (rpc, calls) => {
      if (calls.some(call => call.method === 'getblock')) throw new Error('Unexpected block batch');
      return calls.map(call => 'hash-' + call.params[0]);
    },
    getBlocksVerbose2: async hashes => hashes.map(hash => ({
      hash,
      height: Number(hash.split('-')[1]),
      time: 1700000000,
      confirmations: 1,
      flags: 'proof-of-work',
      tx: [{ txid: 'tx-' + hash, vin: [], vout: [] }]
    })),
    decodeBlockTransactions: async (rpc, block) => block.tx
  });
  vm.runInContext(source.slice(start, end), context);
  const result = await context.recentTransactions(50, 2, 0);
  assert.equal(result.blocksScanned, 2);
  assert.deepEqual(Array.from(result.items, item => item.txid), ['tx-hash-2', 'tx-hash-1']);
});
