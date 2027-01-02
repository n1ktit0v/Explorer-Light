import assert from 'node:assert/strict';
import test from 'node:test';
import { LoadDiagnostics } from '../src/load-diagnostics.js';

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
