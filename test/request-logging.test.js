import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

test('request IP trusts X-Real-IP only from configured proxies', async () => {
  const source = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf('function normalizeRequestIp');
  const end = source.indexOf('function isAiQueryPath', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    config: { http: { trustedProxyIps: ['127.0.0.1', '::1'] } },
    isIP
  });
  vm.runInContext(source.slice(start, end), context);
  const request = (remoteAddress, realIp) => ({
    socket: { remoteAddress },
    headers: realIp === undefined ? {} : { 'x-real-ip': realIp }
  });

  assert.equal(context.requestClientIp(request('203.0.113.10', '198.51.100.20')), '203.0.113.10');
  assert.equal(context.requestClientIp(request('127.0.0.1', '198.51.100.20')), '198.51.100.20');
  assert.equal(context.requestClientIp(request('::1', '2001:db8::20')), '2001:db8::20');
  assert.equal(context.requestClientIp(request('::ffff:127.0.0.1', '198.51.100.21')), '198.51.100.21');
  assert.equal(context.requestClientIp(request('127.0.0.1', 'not-an-ip')), '127.0.0.1');
  assert.equal(context.requestClientIp(request('::ffff:203.0.113.10')), '203.0.113.10');
  assert.equal(context.requestClientIp(request(undefined, '198.51.100.20')), 'unknown');
});

test('API request and error logs include the client IP and response status', async () => {
  const core = http.createServer((req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('unavailable');
  });
  core.listen(0, '127.0.0.1');
  await once(core, 'listening');
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'request-logging-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      TRUSTED_PROXY_IPS: '127.0.0.1,::1',
      RPC_HOST: '127.0.0.1',
      RPC_PORT: String(core.address().port),
      RPC_USER: 'test',
      RPC_PASSWORD: 'test',
      RPC_TIMEOUT_MS: '1000',
      MARKETS_ENABLED: 'false',
      NETWORK_MAP_ENABLED: 'false',
      AI_API_ENABLED: 'false',
      RICHLIST_FILE: path.join(directory, 'richlist.json'),
      MARKETS_HISTORY_FILE: path.join(directory, 'markets.json'),
      NETWORK_HISTORY_FILE: path.join(directory, 'network.json'),
      ADDRESS_RECEIVED_DIR: directory,
      IPFS_IMAGE_CACHE_DIR: directory
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const waitFor = async (predicate, message) => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (child.exitCode !== null) throw new Error('Server exited: ' + output);
      if (Date.now() >= deadline) throw new Error(message + '\n' + output);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };

  try {
    await waitFor(() => output.includes('listening on'), 'Server startup timed out');
    const proxied = await fetch('http://127.0.0.1:' + port + '/api/request-log-probe', {
      headers: { 'x-real-ip': '203.0.113.24' }
    });
    assert.equal(proxied.status, 404);
    await proxied.text();
    await waitFor(
      () => output.includes('HTTP GET /api/request-log-probe 404 ip=203.0.113.24'),
      'Proxied request log was not written'
    );

    const direct = await fetch('http://127.0.0.1:' + port + '/api/request-log-direct');
    assert.equal(direct.status, 404);
    await direct.text();
    await waitFor(
      () => output.includes('HTTP GET /api/request-log-direct 404 ip=127.0.0.1'),
      'Direct request log was not written'
    );

    const blockHash = 'bb'.repeat(32);
    const failed = await fetch('http://127.0.0.1:' + port + '/api/block/' + blockHash, {
      headers: { 'x-real-ip': '203.0.113.25' }
    });
    assert.equal(failed.status, 502);
    await failed.text();
    await waitFor(
      () => output.includes('HTTP GET /api/block/' + blockHash + ' 502 ip=203.0.113.25'),
      'RPC error log did not include the request IP'
    );
    assert.ok(output.includes('RpcError: 42-coin RPC returned an invalid response (HTTP 503).'));
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await new Promise(resolve => core.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
