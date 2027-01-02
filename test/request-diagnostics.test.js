import assert from 'node:assert/strict';
import test from 'node:test';
import { RequestDiagnostics, requestNetwork } from '../src/request-diagnostics.js';

test('request networks use IPv4 24 and IPv6 64 prefixes', () => {
  assert.equal(requestNetwork('192.177.105.107'), '192.177.105.0/24');
  assert.equal(requestNetwork('::ffff:192.177.105.107'), '192.177.105.0/24');
  assert.equal(requestNetwork('2a01:4f9:c015:f820::1'), '2a01:4f9:c015:f820::/64');
  assert.equal(requestNetwork('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(requestNetwork('::1'), '::/64');
  assert.equal(requestNetwork('::192.0.2.1'), '::/64');
  assert.equal(requestNetwork('not-an-ip'), 'unknown');
  assert.equal(requestNetwork(''), 'unknown');
});

test('diagnostics summarize top user agents and networks then reset', () => {
  let now = 1000;
  const diagnostics = new RequestDiagnostics({ windowMs: 1000, maxKeys: 10, top: 2, now: () => now });
  diagnostics.record({ ip: '192.177.105.107', userAgent: 'Chrome/145' });
  diagnostics.record({ ip: '192.177.105.122', userAgent: 'Chrome/145' });
  diagnostics.record({ ip: '192.177.122.101', userAgent: 'Chrome/145' });
  diagnostics.record({ ip: '201.25.175.111', userAgent: 'crypto-analytics/0.1' });
  diagnostics.record({ ip: '201.25.175.121', userAgent: 'crypto-analytics/0.1' });

  const summary = diagnostics.takeSummary();
  assert.equal(summary.total, 5);
  assert.equal(summary.droppedRequests, 0);
  assert.equal(summary.windowStart, new Date(1000).toISOString());
  assert.equal(summary.windowEnd, new Date(1000).toISOString());
  assert.deepEqual(summary.topUserAgents, [
    { key: 'Chrome/145', count: 3 },
    { key: 'crypto-analytics/0.1', count: 2 }
  ]);
  assert.deepEqual(summary.topNetworks, [
    { key: '192.177.105.0/24', count: 2 },
    { key: '201.25.175.0/24', count: 2 }
  ]);
  assert.equal(diagnostics.takeSummary().total, 0);

  now = 1001;
  diagnostics.record({ ip: '198.51.100.1', userAgent: 'old-window' });
  now = 2001;
  diagnostics.record({ ip: '203.0.113.1', userAgent: 'new-window' });
  const rolled = diagnostics.takeSummary();
  assert.equal(rolled.total, 1);
  assert.equal(rolled.windowStart, new Date(2001).toISOString());
  assert.deepEqual(rolled.topUserAgents, [{ key: 'new-window', count: 1 }]);
});

test('diagnostics bound cardinality and count dropped requests', () => {
  const diagnostics = new RequestDiagnostics({ windowMs: 1000, maxKeys: 1, top: 10, now: () => 0 });
  diagnostics.record({ ip: '192.0.2.1', userAgent: 'first' });
  diagnostics.record({ ip: '198.51.100.1', userAgent: 'second' });
  diagnostics.record({ ip: '198.51.100.1', userAgent: 'second' });
  assert.equal(diagnostics.userAgents.size, 1);
  assert.equal(diagnostics.networks.size, 1);
  const summary = diagnostics.takeSummary();
  assert.equal(summary.total, 3);
  assert.equal(summary.droppedRequests, 2);
  assert.equal(diagnostics.userAgents.size, 0);
  assert.equal(diagnostics.networks.size, 0);
  assert.deepEqual(summary.topUserAgents, [{ key: 'first', count: 1 }]);
  assert.deepEqual(summary.topNetworks, [{ key: '192.0.2.0/24', count: 1 }]);
});

test('diagnostics labels an empty user agent', () => {
  const diagnostics = new RequestDiagnostics({ now: () => 0 });
  diagnostics.record({ ip: '203.0.113.10' });
  assert.deepEqual(diagnostics.takeSummary().topUserAgents, [{ key: '(empty)', count: 1 }]);
});
