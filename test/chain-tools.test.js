import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { decodeBlockTransactions, enrichTransaction, enrichTransactionSpendStatus, recentMovementBlocks, toDuffs, fromDuffs } from '../src/chain-tools.js';
import { NetworkHistory } from '../src/network-history.js';
const cached = (key, ttl, producer) => producer();
test('input resolution calculates exact fees and preserves unavailable inputs', async () => {
  const tx = { vin: [{ txid: 'previous', vout: 0 }], vout: [{ value: 1.00000001 }] };
  const rpc = { call: async () => ({ vout: [{ n: 0, value: 2, scriptPubKey: { address: 'address' } }] }) };
  const result = await enrichTransaction(rpc, tx, cached);
  assert.equal(result.feeYerb, '0.99999999');
  assert.deepEqual(result.inputDetails[0].addresses, ['address']);
  const unavailable = await enrichTransaction({ call: async () => { throw new Error('No index'); } }, tx, cached);
  assert.equal(unavailable.feeYerb, null);
  assert.equal(unavailable.inputDetails[0].available, false);
  assert.equal((await enrichTransaction(rpc, { vin: [{ coinbase: '00' }], vout: [] }, cached)).inputDetails[0].coinbase, true);
  assert.equal(fromDuffs(toDuffs('120000000.12345678')), '120000000.12345678');
});
test('spent output enrichment distinguishes spent, unspent, and unknown outputs', async () => {
  const calls = [];
  const rpc = { call: async (method, params) => {
    calls.push([method, ...params]);
    if (method === 'getspentindex') {
      if (params[1] === 0) return { txid: 'spender', index: 2, height: 123 };
      if (params[1] === 2) throw Object.assign(new Error('unknown'), { code: -1 });
      return null;
    }
    if (method === 'gettxout') return params[1] === 1 || params[1] === 2 ? { confirmations: 10 } : null;
    throw new Error('unexpected ' + method);
  } };
  const tx = { txid: 'source', vout: [{ n: 0 }, { n: 1 }, { n: 2 }, { n: 3 }] };
  const result = await enrichTransactionSpendStatus(rpc, tx);
  assert.equal(result.vout[0].spendStatus, 'spent');
  assert.equal(result.vout[0].spentTxId, 'spender');
  assert.equal(result.vout[0].spentIndex, 2);
  assert.equal(result.vout[0].spentHeight, 123);
  assert.equal(result.vout[1].spendStatus, 'unspent');
  assert.equal(result.vout[2].spendStatus, 'unspent');
  assert.equal(result.vout[3].spendStatus, 'unknown');
  assert.ok(calls.some(call => call[0] === 'getspentindex' && call[1] === 'source' && call[2] === 0));
  assert.ok(calls.some(call => call[0] === 'gettxout' && call[1] === 'source' && call[2] === 1));
  assert.ok(!calls.some(call => call[0] === 'gettxout' && call[2] === 0));
  assert.equal(tx.vout[0].spendStatus, undefined);
});
test('transaction API and UI expose confirmed spend statuses', async () => {
  const server = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.equal(server.match(/withSpendStatus\(enriched\)/g)?.length, 2);
  assert.ok(server.includes('enrichTransactionSpendStatus(rpc, await withSize(tx))'));
  assert.ok(app.includes("row.spendStatus === 'unspent' ? '<span>Unspent</span>'"));
});
test('movement scan excludes coinbase and reports exact output sums', async () => {
  const rpc = { call: async (method, args) => {
    if (method === 'getblockcount') return 2;
    if (method === 'getblockhash') return 'hash' + args[0];
    if (method === 'getblock') return { hash: args[0], height: Number(args[0].slice(4)), time: 1, tx: [
      { txid: 'reward', vin: [{ coinbase: '00' }], vout: [{ value: 50 }] },
      { txid: 'transfer', vin: [{ txid: 'old' }], vout: [{ value: 0.1 }, { value: 0.2 }] }
    ] };
  } };
  const data = await recentMovementBlocks(rpc, 2);
  assert.equal(data.blocksScanned, 2); assert.equal(data.fromHeight, 1);
  assert.equal(data.items.length, 2); assert.equal(data.items[0].outputYerb, '0.30000000');
});
test('network samples persist, deduplicate buckets and prune old observations', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'network-history-'));
  try {
    const file = path.join(directory, 'history.json');
    const store = new NetworkHistory(file);
    await store.record({ time: 1, difficulty: 1, hashrate: 2 });
    await store.record({ time: 2, difficulty: 3, hashrate: 4 });
    assert.equal((await new NetworkHistory(file).read()).length, 1);
    await store.record({ time: 31 * 86400, difficulty: 4, hashrate: 5 });
    assert.equal((await store.read()).length, 1);
    await store.record({ time: NaN, difficulty: 0, hashrate: 0 });
    assert.equal((await store.read()).length, 1);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
test('network samples retain valid optional telemetry and discard invalid optional values', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'network-history-'));
  try {
    const file = path.join(directory, 'history.json');
    const store = new NetworkHistory(file);
    await store.record({ time: 1, difficulty: 1, hashrate: 2, connections: 0, moneySupply: 42, posDifficulty: NaN });
    const rows = await new NetworkHistory(file).read();
    assert.equal(rows[0].connections, 0);
    assert.equal(rows[0].moneySupply, 42);
    assert.equal(rows[0].posDifficulty, undefined);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
test('large indexed transactions resolve inputs without previous transaction calls', async () => {
  const vin = Array.from({ length: 314 }, (_, i) => ({ txid: 'previous' + i, vout: 0, valueSat: 100000000, address: 'sender' }));
  const result = await enrichTransaction({ call: async () => { throw new Error('Unexpected lookup'); } }, { vin, vout: [{ value: 313.99999, spentTxId: 'next', spentIndex: 2 }] }, cached);
  assert.equal(result.inputDetails.length, 314);
  assert.ok(result.inputDetails.every(input => input.available));
  assert.equal(result.feeYerb, '0.00001000');
  assert.equal(result.vout[0].spentTxId, 'next');
});
test('block transactions returned as raw hex strings are decoded into objects', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const tools = await readFile(new URL('../src/chain-tools.js', import.meta.url), 'utf8');

  assert.ok(tools.includes('export async function decodeBlockTransactions(rpc, block)'));
  assert.ok(tools.includes("rpc.call('decoderawtransaction', [entry])"));
  assert.ok(server.includes('block.tx = await decodeBlockTransactions(rpc, block)'));
  assert.ok(server.includes('decodeBlockTransactions(rpc, block);'));

  const rawHex = 'aa'.repeat(120);
  const calls = [];
  const rpc = {
    call: async (method, params) => {
      calls.push(method);
      if (method === 'decoderawtransaction') {
        return { txid: 'bb'.repeat(32), vin: [{ coinbase: 'ff' }], vout: [{ n: 0, value: 42, scriptPubKey: { type: 'pubkeyhash', addresses: ['addr1'] } }] };
      }
      throw new Error('unexpected ' + method);
    }
  };
  const block = { hash: 'cc'.repeat(32), confirmations: 7, time: 123, tx: [rawHex] };
  const decoded = await decodeBlockTransactions(rpc, block);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].txid, 'bb'.repeat(32));
  assert.equal(decoded[0].blockhash, 'cc'.repeat(32));
  assert.equal(decoded[0].confirmations, 7);
  assert.deepEqual(calls, ['decoderawtransaction']);
});
