import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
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
    PEER_REFRESH_MS: 15 * 60 * 1000,
    peerIps: new Set(),
    isLoopbackPeer: () => false,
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
  assert.equal(snapshot.refreshIntervalSeconds, 900);
  assert.deepEqual([...context.peerIps].sort(), ['1.2.3.4', '5.6.7.8']);
  now = 899999;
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


test('remembered offline peers expire exactly after 12 hours', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = server.indexOf('async function mergeRememberedPeers(currentPeers)');
  const end = server.indexOf('async function peerSnapshotWithMemory()', start);
  let now = 1000000000000;
  let stored = [
    { host: '1.2.3.4', address: '1.2.3.4:4242', lastSeen: now - 12 * 60 * 60 * 1000 },
    { host: '5.6.7.8', address: '5.6.7.8:4242', lastSeen: now - 12 * 60 * 60 * 1000 - 1 }
  ];
  const context = vm.createContext({
    PEER_MEMORY_MS: 12 * 60 * 60 * 1000,
    peerMemoryFile: '/mock/network-peers.json',
    loadPeerMemory: async () => stored,
    serviceHost: address => address.split(':')[0],
    Date: { now: () => now },
    fs: {
      mkdir: async () => {},
      writeFile: async (file, data) => { stored = JSON.parse(data); },
      rename: async () => {}
    },
    path: { dirname: () => '/mock' },
    process: { pid: 1 },
    livePeer: { address: '9.8.7.6:4242', inbound: false, version: 130000, subversion: '/42:0.13.0/' }
  });
  vm.runInContext(server.slice(start, end), context);

  const initial = await vm.runInContext('mergeRememberedPeers([livePeer])', context);
  assert.deepEqual(Array.from(initial, peer => peer.address), ['9.8.7.6:4242', '1.2.3.4:4242']);
  assert.equal(initial.find(peer => peer.address === '1.2.3.4:4242').offline, true);
  assert.equal(stored.some(peer => peer.host === '5.6.7.8'), false);

  now++;
  const expired = await vm.runInContext('mergeRememberedPeers([livePeer])', context);
  assert.deepEqual(Array.from(expired, peer => peer.address), ['9.8.7.6:4242']);
  assert.equal(expired.some(peer => peer.offline), false);
});


test('self node host must be public; env EXPLORER_SELF_ADDRESS overrides getinfo ip', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('const selfHost = (envHost && isPublicIp(envHost)) ? envHost : (isPublicIp(info?.ip) ? String(info.ip) : null);'));
});


test('peer snapshot and network map exclude loopback peers including remembered offline rows', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const normalizeStart = server.indexOf('function normalizeRequestIp');
  const normalizeEnd = server.indexOf('function createIpMatcher', normalizeStart);
  const serviceStart = server.indexOf('function serviceHost');
  const serviceEnd = server.indexOf('function isPublicIp', serviceStart);
  const snapshotStart = server.indexOf('async function peerSnapshot()');
  const snapshotEnd = server.indexOf('async function loadCurrentPeers()', snapshotStart);
  const memoryStart = server.indexOf('async function peerSnapshotWithMemory()');
  const mapEnd = snapshotStart;
  const context = vm.createContext({
    isIP,
    cachedPeerSnapshot: createTimedCache(1, () => 0),
    PEER_REFRESH_MS: 15 * 60 * 1000,
    PEER_MEMORY_MS: 12 * 60 * 60 * 1000,
    peerIps: new Set(),
    loadCurrentPeers: async () => [
      { address: '127.0.0.1:4242' },
      { address: '[::1]:4242' },
      { address: '[::ffff:127.0.0.1]:4242' },
      { address: '10.0.0.8:4242' },
      { address: '1.2.3.4:4242' }
    ],
    mergeRememberedPeers: async live => {
      assert.deepEqual(Array.from(live, peer => peer.address), ['10.0.0.8:4242', '1.2.3.4:4242']);
      return [
        ...live,
        { address: '127.0.0.1:4242', offline: true },
        { address: '5.6.7.8:4242', offline: true }
      ];
    },
    mapNodeStatus: () => 'online',
    geolocateIps: async () => new Map(),
    config: { networkMap: { enabled: false, geoCacheMs: 1000 } }
  });
  vm.runInContext(server.slice(normalizeStart, normalizeEnd), context);
  vm.runInContext(server.slice(serviceStart, serviceEnd), context);
  vm.runInContext(server.slice(snapshotStart, snapshotEnd), context);
  vm.runInContext(server.slice(memoryStart, mapEnd), context);

  assert.equal(vm.runInContext("isLoopbackPeer({ host: '127.0.0.1' })", context), true);
  assert.equal(vm.runInContext("isLoopbackPeer({ address: '10.0.0.8:4242' })", context), false);
  const snapshot = await vm.runInContext('peerSnapshot()', context);
  assert.deepEqual(Array.from(snapshot.items, peer => peer.address), ['10.0.0.8:4242', '1.2.3.4:4242']);
  assert.equal(snapshot.count, 2);
  assert.equal(snapshot.uniqueIpCount, 2);
  assert.deepEqual([...context.peerIps].sort(), ['1.2.3.4', '10.0.0.8']);

  const remembered = await vm.runInContext('peerSnapshotWithMemory()', context);
  assert.deepEqual(Array.from(remembered.items, peer => peer.address), ['10.0.0.8:4242', '1.2.3.4:4242', '5.6.7.8:4242']);
  assert.equal(remembered.count, 2);
  assert.equal(remembered.uniqueIpCount, 3);
  assert.equal(remembered.offlineCount, 1);
  assert.equal(remembered.offlineMemoryMs, 12 * 60 * 60 * 1000);
  const liveOnly = await vm.runInContext('currentPeers()', context);
  assert.deepEqual(Array.from(liveOnly, peer => peer.address), ['10.0.0.8:4242', '1.2.3.4:4242']);

  const map = await vm.runInContext('networkMapData()', context);
  assert.deepEqual(Array.from(map.items, peer => peer.service), ['10.0.0.8:4242', '1.2.3.4:4242', '5.6.7.8:4242']);
  assert.equal(map.stats.totalNodes, 3);
  assert.equal(map.stats.offline, 1);
  assert.equal(map.connectionCount, 2);
  assert.equal(map.items.some(peer => peer.ip === '127.0.0.1' || peer.ip === '::1'), false);
});
