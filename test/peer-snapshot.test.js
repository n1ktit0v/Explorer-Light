import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { createTimedCache } from '../src/timed-cache.js';

test('all peer list consumers share a snapshot until six hours elapse', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = server.indexOf('async function peerSnapshot()');
  const end = server.indexOf('async function loadCurrentPeers()', start);
  let now = 0;
  let calls = 0;
  const context = vm.createContext({
    cachedPeerSnapshot: createTimedCache(1, () => now),
    PEER_REFRESH_MS: 6 * 60 * 60 * 1000,
    serviceHost: address => address.split(':')[0],
    loadCurrentPeers: async () => {
      calls++;
      return [{ address: '1.2.3.4:10' }, { address: '1.2.3.4:20' }, { address: '5.6.7.8:10' }];
    }
  });
  vm.runInContext(server.slice(start, end), context);
  const snapshot = await vm.runInContext('peerSnapshot()', context);
  assert.equal(snapshot.count, 3);
  assert.equal(snapshot.uniqueIpCount, 2);
  assert.equal(snapshot.refreshIntervalSeconds, 21600);
  now = 21599999;
  const items = await vm.runInContext('currentPeers()', context);
  assert.strictEqual(items, snapshot.items);
  assert.equal(calls, 1);
  now++;
  await vm.runInContext('peerSnapshot()', context);
  assert.equal(calls, 2);
});
