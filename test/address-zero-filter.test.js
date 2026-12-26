import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { createAiGateway } from '../src/ai.js';
import { fromDuffs, toDuffs } from '../src/chain-tools.js';
import { filterZeroActivity, filterZeroTxids, filterZeroUtxos, recentAddressHistory } from '../src/address-activity.js';

const address = 'yauGhoF3Gve84SssUBpeKGGtmWR7MYzQ9N';

test('verified-zero helpers preserve unavailable and nonzero values', () => {
  const utxos = [{ txid: 'zero', satoshis: 0 }, { txid: 'nonzero', satoshis: 1 }, { txid: 'missing' }, { txid: 'string', satoshis: '0' }];
  assert.deepEqual(filterZeroUtxos(utxos).map(row => row.txid), ['nonzero', 'missing', 'string']);
  const activity = [
    { txid: 'zero', available: true, amountYerb: '0.00000000' },
    { txid: 'nonzero', available: true, amountYerb: '0.00000001' },
    { txid: 'unavailable', available: false, amountYerb: '0.00000000' },
    { txid: 'missing', available: true }
  ];
  assert.deepEqual(filterZeroActivity(activity).map(row => row.txid), ['nonzero', 'unavailable', 'missing']);
  const txids = ['zero', 'nonzero', 'missing', 'invalid', 'other'];
  const deltas = [
    { address, txid: 'zero', satoshis: 100 },
    { address, txid: 'zero', satoshis: -100 },
    { address, txid: 'nonzero', satoshis: 1 },
    { address, txid: 'invalid', satoshis: null },
    { address: 'other', txid: 'other', satoshis: 0 }
  ];
  assert.deepEqual(filterZeroTxids(txids, deltas, address), ['nonzero', 'missing', 'invalid', 'other']);
});

test('address filters are independent and apply before totals and pagination', async () => {
  const txids = ['zero-old', 'keep-old', 'zero-new', 'keep-new', 'missing-new'];
  const utxos = [
    { txid: 'zero-old', outputIndex: 0, satoshis: 0 },
    { txid: 'keep-old', outputIndex: 0, satoshis: 2 },
    { txid: 'zero-new', outputIndex: 0, satoshis: 0 },
    { txid: 'keep-new', outputIndex: 0, satoshis: 4 },
    { txid: 'missing-new', outputIndex: 0 }
  ];
  let deltaCalls = 0;
  const rpc = { async call(method) {
    if (method === 'validateaddress') return { isvalid: true };
    if (method === 'getaddressbalance') return { balance: '6', received: '6' };
    if (method === 'getaddresstxids') return txids;
    if (method === 'getaddressutxos') return utxos;
    if (method === 'getaddressdeltas') {
      deltaCalls++;
      return [
        { address, txid: 'zero-old', satoshis: 1 },
        { address, txid: 'zero-old', satoshis: -1 },
        { address, txid: 'keep-old', satoshis: 2 },
        { address, txid: 'zero-new', satoshis: 0 },
        { address, txid: 'keep-new', satoshis: -4 }
      ];
    }
    throw new Error('Unexpected RPC: ' + method);
  } };
  const gateway = createAiGateway({ rpc });
  const first = await gateway.invoke('get_address', { address, tx_limit: 2, utxo_limit: 2, hide_zero_tx: true, hide_zero_utxo: true });
  assert.equal(first.data.history.txidsTotal, 3);
  assert.equal(first.data.history.txidsTotalAll, 5);
  assert.equal(first.data.history.utxosTotal, 3);
  assert.equal(first.data.history.utxosTotalAll, 5);
  assert.deepEqual(first.data.history.txids, ['missing-new', 'keep-new']);
  assert.deepEqual(first.data.history.utxos.map(row => row.txid), ['missing-new', 'keep-new']);
  assert.equal(first.data.history.balance.balanceDuffs, '6');
  const last = await gateway.invoke('get_address', { address, tx_limit: 2, tx_offset: 99, utxo_limit: 2, utxo_offset: 99, hide_zero_tx: true, hide_zero_utxo: true });
  assert.equal(last.data.history.txOffset, 2);
  assert.equal(last.data.history.utxoOffset, 2);
  assert.deepEqual(last.data.history.txids, ['keep-old']);
  assert.deepEqual(last.data.history.p2pkTxids, ['zero-old']);
  assert.deepEqual(last.data.history.utxos.map(row => row.txid), ['keep-old']);
  const txOnly = await gateway.invoke('get_address', { address, tx_limit: 10, utxo_limit: 10, hide_zero_tx: true });
  assert.equal(txOnly.data.history.txidsTotal, 3);
  assert.equal(txOnly.data.history.txidsTotalAll, 5);
  assert.equal(txOnly.data.history.utxosTotal, 5);
  assert.equal(Object.hasOwn(txOnly.data.history, 'utxosTotalAll'), false);
  const utxoOnly = await gateway.invoke('get_address', { address, tx_limit: 10, utxo_limit: 10, hide_zero_utxo: true });
  assert.equal(utxoOnly.data.history.txidsTotal, 5);
  assert.equal(Object.hasOwn(utxoOnly.data.history, 'txidsTotalAll'), false);
  assert.equal(utxoOnly.data.history.utxosTotal, 3);
  assert.equal(utxoOnly.data.history.utxosTotalAll, 5);
  assert.equal(deltaCalls, 3);
  await assert.rejects(gateway.invoke('get_address', { address, hide_zero_tx: '1' }), /hide_zero_tx must be a boolean/);
});

test('unavailable delta verification falls back without breaking the unfiltered view', async () => {
  const rpc = { async call(method) {
    if (method === 'validateaddress') return { isvalid: true };
    if (method === 'getaddressbalance') return { balance: '1', received: '1' };
    if (method === 'getaddresstxids') return ['zero'];
    if (method === 'getaddressutxos') return [{ txid: 'utxo', satoshis: 100000000 }];
    if (method === 'getaddressdeltas') throw new Error('Unavailable');
    throw new Error('Unexpected RPC: ' + method);
  } };
  const gateway = createAiGateway({ rpc });
  const filtered = await gateway.invoke('get_address', { address, hide_zero_tx: true });
  assert.equal(filtered.data.history.txidsAvailable, false);
  assert.equal(filtered.data.history.txidsTotal, null);
  assert.deepEqual(filtered.data.history.txids, []);
  assert.equal(filtered.data.history.utxosTotal, 1);
  const unfiltered = await gateway.invoke('get_address', { address });
  assert.equal(unfiltered.data.history.txidsAvailable, true);
  assert.deepEqual(unfiltered.data.history.txids, ['zero']);
});

test('recent history hides verified zeros before slicing and keeps unavailable amounts', async () => {
  const output = valueSat => ({ valueSat, scriptPubKey: { addresses: ['a'] } });
  const block = { hash: 'hash-0', height: 0, time: 1, tx: [
    { txid: 'zero', vin: [{ coinbase: '00' }], vout: [output(0)] },
    { txid: 'nonzero', vin: [{ coinbase: '00' }], vout: [output(5)] },
    { txid: 'unavailable', vin: [{ address: 'other' }], vout: [output(0)] }
  ] };
  const rpc = { async call(method, params) {
    if (method === 'getblockcount') return 0;
    if (method === 'getblockhash') return block.hash;
    if (method === 'getblock') return block;
    throw new Error('Unexpected RPC: ' + method + ' ' + JSON.stringify(params));
  } };
  const cache = (key, ttl, producer) => producer();
  const filtered = await recentAddressHistory(rpc, 'a', 0, 1, cache, true);
  assert.equal(filtered.txidsTotal, 2);
  assert.equal(filtered.txidsTotalAll, 3);
  assert.deepEqual(filtered.txids, ['unavailable']);
  assert.equal(filtered.transactions[0].available, false);
  const second = await recentAddressHistory(rpc, 'a', 1, 1, cache, true);
  assert.deepEqual(second.txids, ['nonzero']);
  const recovery = await recentAddressHistory(rpc, 'a', 2, 1, cache, true);
  assert.deepEqual(recovery.txids, ['nonzero']);
  assert.deepEqual(recovery.p2pkTxids, ['zero']);
  const unfiltered = await recentAddressHistory(rpc, 'a', 0, 10, cache);
  assert.equal(unfiltered.txidsTotal, 3);
  assert.equal(Object.hasOwn(unfiltered, 'txidsTotalAll'), false);
  assert.deepEqual(unfiltered.txids, ['unavailable', 'nonzero', 'zero']);
});

test('external address filtering covers every index page and preserves unavailable amounts', async () => {
  const server = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const source = server.slice(server.indexOf('async function externalAddressIndex'), server.indexOf('async function addressData'));
  const zeroIndexes = new Set([0, 40, 100, 204]);
  const rows = Array.from({ length: 205 }, (_, index) => ({
    txid: 'tx' + index,
    sent: zeroIndexes.has(index) ? (index === 100 ? '2' : '0') : '0',
    received: zeroIndexes.has(index) ? (index === 100 ? '2' : '0') : '1',
    timestamp: 1000 + index
  }));
  rows[41] = { txid: 'tx41', sent: null, received: null, timestamp: 1041 };
  rows[101] = { txid: 'tx101', sent: null, received: '1', timestamp: 1101 };
  const requests = [];
  const context = vm.createContext({
    config: { externalAddressIndex: { enabled: true }, falcon: {} },
    falconAddressFromP2sh: () => null,
    cached: (key, ttl, producer) => producer(),
    localAddressTxDetails: async (address, txids) => txids.map(txid => ({ txid, available: false })),
    eiquidusFetchJson: async path => {
      requests.push(path);
      if (path === '/ext/getaddress/address') return { address: 'address', balance: '6', received: '10' };
      const match = /^\/ext\/getaddresstxs\/address\/(\d+)\/(\d+)$/.exec(path);
      if (match) return rows.slice(Number(match[1]), Number(match[1]) + Number(match[2]));
      return null;
    },
    toDuffs,
    fromDuffs
  });
  await vm.runInContext(source, context);
  const filtered = await context.externalAddressIndex('address', 0, 40, true);
  const expected = rows.filter((row, index) => !zeroIndexes.has(index));
  assert.equal(filtered.txidsTotal, 201);
  assert.equal(filtered.txidsTotalAll, 205);
  assert.equal(filtered.txOffset, 0);
  assert.deepEqual(Array.from(filtered.txids), expected.slice(0, 40).map(row => row.txid));
  assert.deepEqual(Array.from(filtered.p2pkTxids), rows.slice(0, 40).map(row => row.txid));
  assert.equal(filtered.transactions.find(row => row.txid === 'tx41').available, false);
  assert.equal(filtered.transactions.find(row => row.txid === 'tx41').amountYerb, null);
  assert.equal(filtered.balance.balanceYerb, '6.00000000');
  const last = await context.externalAddressIndex('address', 999, 40, true);
  assert.equal(last.txidsTotal, 201);
  assert.equal(last.txOffset, 200);
  assert.deepEqual(Array.from(last.txids), expected.slice(200).map(row => row.txid));
  assert.deepEqual(Array.from(last.p2pkTxids), rows.slice(200).map(row => row.txid));
  const unfiltered = await context.externalAddressIndex('address', 40, 40, false);
  assert.equal(unfiltered.txidsTotal, 205);
  assert.equal(Object.hasOwn(unfiltered, 'txidsTotalAll'), false);
  assert.equal(unfiltered.txOffset, 40);
  assert.deepEqual(Array.from(unfiltered.txids), rows.slice(40, 80).map(row => row.txid));
  assert.equal(unfiltered.transactions.find(row => row.txid === 'tx40').amountYerb, '0.00000000');
  assert.equal(unfiltered.transactions.find(row => row.txid === 'tx41').available, false);
  assert.ok(requests.includes('/ext/getaddresstxs/address/200/100'));
});
