import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { createTimedCache } from '../src/timed-cache.js';

test('peer consumers share snapshots while log IPs accumulate without deletions', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = server.indexOf('async function peerSnapshot()');
  const end = server.indexOf('async function loadCurrentPeers()', start);
  let now = 0;
  let calls = 0;
  const context = vm.createContext({
    cachedPeerSnapshot: createTimedCache(1, () => now),
    PEER_REFRESH_MS: 30 * 60 * 1000,
    peerIps: new Set(),
    normalizeRequestIp: value => value,
    serviceHost: address => address.split(':')[0],
    loadCurrentPeers: async () => {
      calls++;
      return calls === 1
        ? [{ address: '1.2.3.4:10' }, { address: '1.2.3.4:20' }, { address: '5.6.7.8:10' }]
        : [{ address: '9.8.7.6:10' }];
    }
  });
  vm.runInContext(server.slice(start, end), context);
  const snapshot = await vm.runInContext('peerSnapshot()', context);
  assert.equal(snapshot.count, 3);
  assert.equal(snapshot.uniqueIpCount, 2);
  assert.equal(snapshot.refreshIntervalSeconds, 1800);
  assert.deepEqual([...context.peerIps].sort(), ['1.2.3.4', '5.6.7.8']);
  now = 1799999;
  const items = await vm.runInContext('currentPeers()', context);
  assert.strictEqual(items, snapshot.items);
  assert.equal(calls, 1);
  now++;
  const refreshed = await vm.runInContext('peerSnapshot()', context);
  assert.equal(calls, 2);
  assert.equal(refreshed.items.length, 1);
  assert.deepEqual([...context.peerIps].sort(), ['1.2.3.4', '5.6.7.8', '9.8.7.6']);
});


test('loadCurrentPeers appends the node itself from getinfo "ip" (env override wins), no localaddresses', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes("rpc.call('getinfo')"));
  assert.ok(server.includes('isPublicIp(info?.ip)'));
  assert.ok(server.includes('EXPLORER_SELF_ADDRESS'));
  assert.ok(server.includes('self: true'));
  assert.ok(!server.slice(server.indexOf('async function loadCurrentPeers'), server.indexOf('async function supplyData')).includes('localaddresses'));
});


test('peer memory is keyed by IP host, so a reconnected node does not duplicate as offline pin', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('const hostOf = (peer) => serviceHost(peer.address) || peer.address;'));
  assert.ok(server.includes('const liveHosts = new Set(currentPeers.map(hostOf));'));
});


test('self node host must be public; env EXPLORER_SELF_ADDRESS overrides getinfo ip', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('const selfHost = (envHost && isPublicIp(envHost)) ? envHost : (isPublicIp(info?.ip) ? String(info.ip) : null);'));
});
