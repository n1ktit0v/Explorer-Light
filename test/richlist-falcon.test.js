import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.FALCON_ENABLED = 'true';
process.env.FALCON_REINTERPRET_P2SH = 'true';

const { refreshRichlist, readRichlist, normalizeWalletRichlist } = await import('../src/richlist.js');
const hash = 'c'.repeat(64);
test('richlist P2SH payloads are shown as falcon addresses when FALCON_REINTERPRET_P2SH is on', async t => {
  const wallet = { total_amount: 42, txouts: 1, addresses: 1,
    richlist: [{ address: '93m5uCYPXxJzgdrHZ5NoHw69gmtP8J8HoU', balance: 42, txouts: 1 }] };
  const normalized = normalizeWalletRichlist(wallet, 557774, hash);
  assert.equal(normalized.items[0].address, 'fE7KkLtznV4i29JnPYMhfLW9tcD8PwmALm');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'richlist-falcon-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'richlist.json');
  const rpc = { call: async method => {
    if (method === 'getblockchaininfo') return { initialblockdownload: false };
    if (method === 'getblockcount') return 557774;
    if (method === 'getblockhash') return hash;
    if (method === 'getrichlist') return wallet;
    throw new Error('Unexpected RPC');
  } };
  await refreshRichlist(rpc, file);
  const data = await readRichlist(file, 1000);
  assert.equal(data.items[0].address, 'fE7KkLtznV4i29JnPYMhfLW9tcD8PwmALm');
  assert.equal(data.items[0].balanceSatoshis, '4200000000');
});
