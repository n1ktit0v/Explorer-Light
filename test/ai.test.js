import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AiToolError,
  AI_TOOL_DEFINITIONS,
  createAiGateway
} from '../src/ai.js';

function fakeRpc(handlers) {
  return {
    async call(method, params = []) {
      if (!(method in handlers)) throw new Error('Unexpected RPC method: ' + method);
      const handler = handlers[method];
      return typeof handler === 'function' ? handler(params) : handler;
    },
    async batch(calls) {
      return Promise.all(calls.map((call) => this.call(call.method, call.params || [])));
    }
  };
}

test('publishes the planned read-only AI tool surface', () => {
  const names = AI_TOOL_DEFINITIONS.map((tool) => tool.name);
  assert.deepEqual(names, [
    'get_network_summary',
    'get_recent_blocks',
    'get_block',
    'get_transaction',
    'get_address',
    'get_supply',
    'get_emission',
    'get_market_price'
  ]);
});

test('rejects arbitrary or unknown RPC-style tool names', async () => {
  const gateway = createAiGateway({ rpc: fakeRpc({}) });

  await assert.rejects(
    () => gateway.invoke('sendrawtransaction', {}),
    (error) => error instanceof AiToolError
      && error.code === 'UNKNOWN_TOOL'
      && error.status === 404
  );
});


test('invalid address lookup does not expose wallet metadata or require indexes', async () => {
  const calls = [];
  const gateway = createAiGateway({
    rpc: fakeRpc({
      validateaddress(params) {
        calls.push(['validateaddress', params]);
        return { isvalid: false, ismine: true, account: 'must-not-leak' };
      }
    })
  });

  const response = await gateway.invoke('get_address', { address: 'not-a-valid-address' });
  assert.deepEqual(response.data, {
    address: 'not-a-valid-address',
    isValid: false,
    history: { available: false }
  });
  assert.equal(calls.length, 1);
});

test('manifest explicitly denies signing, broadcasting, wallet, and shell capabilities', () => {
  const gateway = createAiGateway({ rpc: fakeRpc({}) });
  const manifest = gateway.manifest();

  assert.equal(manifest.readOnly, true);
  assert.equal(manifest.endpoints.status, '/api/ai/v1/status');
  assert.equal(manifest.endpoints.tools, '/api/ai/v1/tools');
  assert.equal(manifest.endpoints.query, '/api/ai/v1/query');
  for (const capability of [
    'wallet_access',
    'private_keys',
    'signing',
    'transaction_creation',
    'transaction_broadcast',
    'shell_execution',
    'arbitrary_rpc'
  ]) {
    assert.ok(manifest.prohibitedCapabilities.includes(capability));
  }
});

test('address history pages cover every transaction newest first without overlap', async () => {
  const txids = Array.from({ length: 103 }, (_, index) => String(index));
  const gateway = createAiGateway({ rpc: fakeRpc({
    validateaddress: { isvalid: true },
    getaddressbalance: { balance: 0, received: 0 },
    getaddresstxids: txids,
    getaddressutxos: [],
    listassetbalancesbyaddress: {}
  }) });
  const pages = [];
  for (const offset of [0, 40, 80]) {
    const result = await gateway.invoke('get_address', { address: 'yauGhoF3Gve84SssUBpeKGGtmWR7MYzQ9N', tx_limit: 40, tx_offset: offset });
    assert.equal(result.data.history.txidsTotal, 103);
    assert.equal(result.data.history.txOffset, offset);
    pages.push(...result.data.history.txids);
  }
  assert.deepEqual(pages, [...txids].reverse());
  const last = await gateway.invoke('get_address', { address: 'yauGhoF3Gve84SssUBpeKGGtmWR7MYzQ9N', tx_limit: 40, tx_offset: 400 });
  assert.equal(last.data.history.txOffset, 80);
  await assert.rejects(gateway.invoke('get_address', { address: 'yauGhoF3Gve84SssUBpeKGGtmWR7MYzQ9N', tx_offset: -1 }));
});

test('balance falls back to all unspent outputs when lifetime index lookup fails', async () => {
  const gateway = createAiGateway({ rpc: fakeRpc({
    validateaddress: { isvalid: true },
    getaddressbalance: () => { throw new Error('Timed out'); },
    getaddresstxids: () => { throw new Error('Timed out'); },
    getaddressutxos: [{ satoshis: 100000001 }, { satoshis: 200000002 }],
    listassetbalancesbyaddress: {}
  }) });
  const result = await gateway.invoke('get_address', { address: 'yaDfcdCupB1T5YoVRjYr8fXCvB8U5AuNX8', utxo_limit: 1 });
  assert.equal(result.data.history.balance.balanceYerb, '3.00000003');
  assert.equal(result.data.history.balance.receivedYerb, null);
  assert.equal(result.data.history.utxos.length, 1);
});
test('configured high-volume address guard skips lifetime scans but retains current balance', async () => {
  const address = 'yaDfcdCupB1T5YoVRjYr8fXCvB8U5AuNX8';
  const previous = process.env.ADDRESS_UTXO_ONLY;
  process.env.ADDRESS_UTXO_ONLY = address;
  try {
    const gateway = createAiGateway({ rpc: fakeRpc({ validateaddress: { isvalid: true }, getaddressutxos: [{ satoshis: 400000000 }], }) });
    const result = await gateway.invoke('get_address', { address });
    assert.equal(result.data.history.balance.balanceYerb, '4.00000000');
    assert.equal(result.data.history.txidsAvailable, false);
  } finally {
    if (previous === undefined) delete process.env.ADDRESS_UTXO_ONLY;
    else process.env.ADDRESS_UTXO_ONLY = previous;
  }
});

test('saved lifetime received is exposed without a lifetime RPC lookup', async () => {
  const address = 'yaDfcdCupB1T5YoVRjYr8fXCvB8U5AuNX8';
  const previous = process.env.ADDRESS_UTXO_ONLY;
  process.env.ADDRESS_UTXO_ONLY = address;
  try {
    const gateway = createAiGateway({ rpc: fakeRpc({ validateaddress: { isvalid: true }, getaddressutxos: [{ satoshis: 400000000 }], }),
      lifetimeReceived: async () => ({ receivedDuffs: '746402338289568', receivedYerb: '7464023.38289568', height: 1148912, updatedAt: '2026-10-27T02:00:00Z' }) });
    const { data } = await gateway.invoke('get_address', { address });
    assert.equal(data.history.balance.receivedYerb, '7464023.38289568');
    assert.equal(data.history.balance.balanceYerb, '4.00000000');
    assert.equal(data.history.receivedSnapshot.height, 1148912);
  } finally { if (previous === undefined) delete process.env.ADDRESS_UTXO_ONLY; else process.env.ADDRESS_UTXO_ONLY = previous; }
});
