import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { BlockList, isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

test('request IP trusts proxy headers only from verified networks', async () => {
  const source = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf('function normalizeRequestIp');
  const end = source.indexOf('function isAiQueryPath', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    config: { http: {
      trustedProxyIps: ['127.0.0.1', '::1', '10.0.0.0/8'],
      cloudflareCidrs: ['173.245.48.0/20', '2400:cb00::/32']
    } },
    BlockList,
    isIP
  });
  vm.runInContext(source.slice(start, end), context);
  const request = (remoteAddress, realIp, cloudflareIp) => {
    const headers = {};
    if (realIp !== undefined) headers['x-real-ip'] = realIp;
    if (cloudflareIp !== undefined) headers['cf-connecting-ip'] = cloudflareIp;
    return { socket: { remoteAddress }, headers };
  };

  assert.equal(context.requestClientIp(request('203.0.113.10', '198.51.100.20', '192.0.2.20')), '203.0.113.10');
  assert.equal(context.requestClientIp(request('127.0.0.1', '198.51.100.20')), '198.51.100.20');
  assert.equal(context.requestClientIp(request('::1', '2001:db8::20')), '2001:db8::20');
  assert.equal(context.requestClientIp(request('::ffff:127.0.0.1', '198.51.100.21')), '198.51.100.21');
  assert.equal(context.requestClientIp(request('127.0.0.1', 'not-an-ip')), '127.0.0.1');
  assert.equal(context.requestClientIp(request('::ffff:203.0.113.10')), '203.0.113.10');
  assert.equal(context.requestClientIp(request(undefined, '198.51.100.20')), 'unknown');

  assert.equal(context.requestClientIp(request('173.245.48.1', '198.51.100.30', '203.0.113.30')), '203.0.113.30');
  assert.equal(context.requestClientIp(request('::ffff:173.245.48.1', undefined, '203.0.113.31')), '203.0.113.31');
  assert.equal(context.requestClientIp(request('2400:cb00::1', undefined, '2001:db8::30')), '2001:db8::30');
  assert.equal(context.requestClientIp(request('2400:cb01::1', undefined, '2001:db8::31')), '2400:cb01::1');
  assert.equal(context.requestClientIp(request('173.245.48.1', undefined, 'not-an-ip')), '173.245.48.1');
  assert.equal(context.requestClientIp(request('10.20.30.40', '198.51.100.40')), '198.51.100.40');
  assert.equal(context.requestClientIp(request('11.20.30.40', '198.51.100.41')), '11.20.30.40');

  assert.equal(context.ipMatchesCidr('173.245.63.255', '173.245.48.0/20'), true);
  assert.equal(context.ipMatchesCidr('173.245.64.0', '173.245.48.0/20'), false);
  assert.equal(context.ipMatchesCidr('2400:cb00:ffff::1', '2400:cb00::/32'), true);
  assert.equal(context.ipMatchesCidr('2400:cb01::1', '2400:cb00::/32'), false);
  assert.equal(context.ipMatchesCidr('127.0.0.1', '127.0.0.1'), true);
  assert.equal(context.ipMatchesCidr('127.0.0.1', '127.0.0.0/33'), false);
  assert.equal(context.ipMatchesCidr('::1', '::1/128'), true);
  assert.equal(context.ipMatchesCidr('::1', '::/0'), true);
  assert.equal(context.ipMatchesCidr('127.0.0.1', '::/0'), false);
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
      CLOUDFLARE_CIDRS: '127.0.0.0/8',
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

    const cloudflare = await fetch('http://127.0.0.1:' + port + '/api/request-log-cloudflare', {
      headers: { 'cf-connecting-ip': '203.0.113.26', 'x-real-ip': '198.51.100.26' }
    });
    assert.equal(cloudflare.status, 404);
    await cloudflare.text();
    await waitFor(
      () => output.includes('HTTP GET /api/request-log-cloudflare 404 ip=203.0.113.26'),
      'Cloudflare request log was not written'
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
