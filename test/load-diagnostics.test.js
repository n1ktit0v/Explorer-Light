import assert from 'node:assert/strict';
import test from 'node:test';
import { LoadDiagnostics, currentRpcSource, normalizeRpcRoute, runWithRpcRoute } from '../src/load-diagnostics.js';

test('load diagnostics measures HTTP and RPC rates in the same interval', () => {
  let now = 1000;
  const diagnostics = new LoadDiagnostics({ now: () => now });
  diagnostics.recordHttp();
  diagnostics.recordHttp();
  diagnostics.recordRpc('main', 1);
  diagnostics.recordRpc('main', 3);
  diagnostics.recordRpc('scan', 2);
  now = 3000;

  const summary = diagnostics.takeSummary();
  assert.equal(summary.elapsedMs, 2000);
  assert.equal(summary.httpTotal, 2);
  assert.equal(summary.httpRps, 1);
  assert.equal(summary.rpcTotal, 3);
  assert.equal(summary.rpcRps, 1.5);
  assert.equal(summary.rpcMethodTotal, 6);
  assert.equal(summary.rpcMethodRps, 3);
  assert.equal(summary.rpcMainTotal, 2);
  assert.equal(summary.rpcMainRps, 1);
  assert.equal(summary.rpcMainMethodTotal, 4);
  assert.equal(summary.rpcMainMethodRps, 2);
  assert.equal(summary.rpcScanTotal, 1);
  assert.equal(summary.rpcScanRps, 0.5);
  assert.equal(summary.rpcScanMethodTotal, 2);
  assert.equal(summary.rpcScanMethodRps, 1);

  const reset = diagnostics.takeSummary();
  assert.equal(reset.windowStart, new Date(3000).toISOString());
  assert.equal(reset.httpTotal, 0);
  assert.equal(reset.rpcTotal, 0);
  assert.equal(reset.rpcMethodTotal, 0);
  assert.equal(reset.httpRps, 0);
  assert.equal(reset.rpcRps, 0);
});

test('load diagnostics retains events until the next summary snapshot', () => {
  let now = 0;
  const diagnostics = new LoadDiagnostics({ now: () => now });
  diagnostics.recordHttp();
  diagnostics.recordRpc('main');
  now = 5000;
  diagnostics.recordHttp();

  const summary = diagnostics.takeSummary();
  assert.equal(summary.elapsedMs, 5000);
  assert.equal(summary.httpTotal, 2);
  assert.equal(summary.httpRps, 0.4);
  assert.equal(summary.rpcTotal, 1);
  assert.equal(summary.rpcRps, 0.2);
  assert.equal(summary.windowStart, new Date(0).toISOString());
  assert.equal(summary.windowEnd, new Date(5000).toISOString());
});

test('load diagnostics rejects unknown RPC clients', () => {
  const diagnostics = new LoadDiagnostics({ now: () => 0 });
  assert.throws(() => diagnostics.recordRpc('unknown'), /Unknown RPC diagnostics client/);
});

test('load diagnostics breaks down RPC by method, source and route', () => {
  let now = 0;
  const diagnostics = new LoadDiagnostics({ now: () => now });
  diagnostics.recordRpc('main', 2, { methods: ['getblock', 'getblock'], source: 'http', route: '/api/block/:id' });
  diagnostics.recordRpc('main', 1, { methods: ['getblockcount'], source: 'background', route: 'internal' });
  diagnostics.recordRpc('scan', 1, { methods: ['scantxoutset'], source: 'http', route: '/api/address/:id' });
  now = 2000;

  const summary = diagnostics.takeSummary();
  const block = summary.rpcBreakdown.find(entry => entry.client === 'main' && entry.method === 'getblock');
  assert.equal(block.source, 'http');
  assert.equal(block.route, '/api/block/:id');
  assert.equal(block.requests, 1);
  assert.equal(block.methods, 2);
  assert.equal(block.requestRps, 0.5);
  assert.equal(block.methodRps, 1);
  const background = summary.rpcBreakdown.find(entry => entry.method === 'getblockcount');
  assert.equal(background.source, 'background');
  assert.equal(background.route, 'internal');
  assert.equal(summary.rpcBreakdownDropped, 0);
  assert.deepEqual(diagnostics.takeSummary().rpcBreakdown, []);
});

test('load diagnostics bounds breakdown cardinality without losing aggregate counters', () => {
  const diagnostics = new LoadDiagnostics({ now: () => 0, maxBreakdownKeys: 1, breakdownTop: 1 });
  diagnostics.recordRpc('main', 1, { methods: ['one'], source: 'http', route: '/one' });
  diagnostics.recordRpc('main', 2, { methods: ['two', 'two'], source: 'http', route: '/two' });

  const summary = diagnostics.takeSummary();
  assert.equal(summary.rpcBreakdown.length, 1);
  assert.equal(summary.rpcBreakdownDropped, 2);
  assert.equal(summary.rpcTotal, 2);
  assert.equal(summary.rpcMethodTotal, 3);
});

test('load diagnostics summarizes scan queue depth, waits and rejections', () => {
  let now = 0;
  const diagnostics = new LoadDiagnostics({ now: () => now });
  diagnostics.recordRpcQueueEvent('scan', { type: 'queued', depth: 1 });
  diagnostics.recordRpcQueueEvent('scan', { type: 'queued', depth: 2 });
  diagnostics.recordRpcQueueEvent('scan', { type: 'acquired', queued: true, waitMs: 25, depth: 1 });
  diagnostics.recordRpcQueueEvent('scan', { type: 'rejected', reason: 'timeout', queued: true, waitMs: 50, depth: 0 });
  diagnostics.recordRpcQueueEvent('scan', { type: 'rejected', reason: 'full', queued: false, waitMs: 0, depth: 0 });
  now = 1000;

  const summary = diagnostics.takeSummary({ scanQueueDepth: 1 });
  assert.equal(summary.rpcScanQueueDepth, 1);
  assert.equal(summary.rpcScanQueueDepthMax, 2);
  assert.equal(summary.rpcScanQueueWaitAvgMs, 37.5);
  assert.equal(summary.rpcScanQueueWaitMaxMs, 50);
  assert.equal(summary.rpcScanQueueWaitSamples, 2);
  assert.equal(summary.rpcScanRejectedTotal, 2);
  assert.equal(summary.rpcScanQueueFullTotal, 1);
  assert.equal(summary.rpcScanQueueTimeoutTotal, 1);
  assert.equal(summary.rpcScanRejectedOtherTotal, 0);
});

test('RPC route context normalizes IDs and isolates concurrent requests', async () => {
  assert.equal(normalizeRpcRoute('/api/address/' + 'a'.repeat(64) + '?full=1'), '/api/address/:id');
  assert.equal(normalizeRpcRoute('/api/v1/status'), '/api/v1/status');
  const read = async (route, expected) => {
    await runWithRpcRoute(route, async () => {
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(currentRpcSource(), { source: 'http', route: expected });
    });
  };
  await Promise.all([
    read('/api/block/' + 'b'.repeat(64), '/api/block/:id'),
    read('/api/v1/status', '/api/v1/status')
  ]);
  assert.deepEqual(currentRpcSource(), { source: 'background', route: 'internal' });
});
