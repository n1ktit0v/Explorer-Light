import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

test('address scans use a dedicated RPC endpoint and remain isolated from light RPC', async () => {
  const addressA = '9QEnUA3JnXaFXCAjm6fC2naraT6otg6jmV';
  const addressB = 'yaDfcdCupB1T5YoVRjYr8fXCvB8U5AuNX8';
  const peerMethods = new Set();
  const pendingScans = [];
  const mainAuthHeaders = [];
  const scanAuthHeaders = [];
  let scanAttempts = 0;
  let mainScanAttempts = 0;
  const core = http.createServer(async (req, res) => {
    mainAuthHeaders.push(req.headers.authorization);
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    const reply = (result, error = null) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: payload.id, result, error }));
    };
    if (payload.method === 'getpeerinfo' || payload.method === 'getinfo') {
      peerMethods.add(payload.method);
      reply(payload.method === 'getpeerinfo' ? [] : {});
      return;
    }
    if (payload.method === 'validateaddress') return reply({ isvalid: true });
    if (payload.method === 'getaddresstxids') return reply([]);
    if (payload.method === 'getrichlist') return reply({ richlist: [] });
    if (payload.method === 'getblockcount') return reply(200);
    if (payload.method === 'getblockhash') return reply('hash-200');
    if (payload.method === 'scantxoutset') {
      mainScanAttempts++;
      return reply(null, { code: -32601, message: 'Unexpected main RPC scan' });
    }
    reply(null, { code: -32601, message: 'Method not found' });
  });
  const corePort = await listen(core);

  const replica = http.createServer(async (req, res) => {
    scanAuthHeaders.push(req.headers.authorization);
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    const reply = (result, error = null) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: payload.id, result, error }));
    };
    if (payload.method !== 'scantxoutset') return reply(null, { code: -32601, message: 'Unexpected replica RPC method' });
    scanAttempts++;
    pendingScans.push({ payload, response: res });
  });
  const replicaPort = await listen(replica);

  const external = http.createServer((req, res) => {
    if (req.url === '/richlist') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<table><tr><td class="text-center">1</td><td><a class="breakWord" href="/address/dummy">dummy</a></td><td class="text-center">1.<span class="decimal">00000000</span></td></tr></table>');
      return;
    }
    if (req.url.startsWith('/ext/getaddress/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ address: decodeURIComponent(req.url.slice('/ext/getaddress/'.length)), balance: '1.5', received: '1.5' }));
      return;
    }
    if (req.url.startsWith('/ext/getaddresstxs/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[]');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const externalPort = await listen(external);

  const reservation = http.createServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'address-scan-isolation-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      RPC_HOST: '127.0.0.1',
      RPC_PORT: String(corePort),
      RPC_USER: 'main-user',
      RPC_PASSWORD: 'main-password',
      RPC_TIMEOUT_MS: '1000',
      RPC_QUEUE_TIMEOUT_MS: '1000',
      RPC_MAX_CONCURRENT: '4',
      RPC_MAX_QUEUE: '16',
      ADDRESS_SCAN_ENABLED: 'true',
      ADDRESS_SCAN_MAX_QUEUE: '0',
      ADDRESS_SCAN_RPC_PROTOCOL: 'http',
      ADDRESS_SCAN_RPC_HOST: '127.0.0.1',
      ADDRESS_SCAN_RPC_PORT: String(replicaPort),
      ADDRESS_SCAN_RPC_USER: 'scan-user',
      ADDRESS_SCAN_RPC_PASSWORD: 'scan-password',
      ADDRESS_INDEX_API_ENABLED: 'true',
      ADDRESS_INDEX_API_BASE: 'http://127.0.0.1:' + externalPort,
      ADDRESS_INDEX_API_TIMEOUT_MS: '1000',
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
  const releaseScans = unspents => {
    for (const pending of pendingScans.splice(0)) {
      if (pending.response.writableEnded) continue;
      pending.response.writeHead(200, { 'content-type': 'application/json' });
      pending.response.end(JSON.stringify({ id: pending.payload.id, result: { unspents }, error: null }));
    }
  };
  let firstRequest;
  let secondRequest;

  try {
    await waitFor(() => output.includes('listening on'), 'Server startup timed out');
    await waitFor(() => peerMethods.size === 2, 'Startup peer snapshot did not finish');
    await new Promise(resolve => setImmediate(resolve));

    firstRequest = fetch('http://127.0.0.1:' + port + '/api/address/' + addressA);
    await waitFor(() => pendingScans.length === 1, 'First scan did not reach replica Core');

    const health = await fetch('http://127.0.0.1:' + port + '/api/health', { signal: AbortSignal.timeout(3000) });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, rpc: true, height: 200 });

    secondRequest = fetch('http://127.0.0.1:' + port + '/api/address/' + addressB, { signal: AbortSignal.timeout(3000) });
    const second = await secondRequest;
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.equal(secondBody.history.externalIndex, true);
    assert.equal(scanAttempts, 1);
    await waitFor(() => output.includes('scantxoutset fallback failed for ' + addressB), 'Concurrent scan was not rejected');
    assert.ok(output.includes('42-coin RPC queue is full; try again shortly.'));

    releaseScans([{ txid: 'aa'.repeat(32), vout: 0, amount: 1.5, height: 100, coinbase: false, scriptPubKey: {} }]);
    const first = await firstRequest;
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.history.utxosTotal, 1);
    assert.equal(firstBody.history.balance.balanceYerb, '1.50000000');
    assert.equal(firstBody.history.balance.source, 'unspent outputs (scantxoutset)');
    assert.equal(scanAttempts, 1);
    assert.equal(mainScanAttempts, 0);
    assert.ok(mainAuthHeaders.length > 0);
    assert.ok(mainAuthHeaders.every(value => value === 'Basic ' + Buffer.from('main-user:main-password').toString('base64')));
    assert.ok(scanAuthHeaders.length > 0);
    assert.ok(scanAuthHeaders.every(value => value === 'Basic ' + Buffer.from('scan-user:scan-password').toString('base64')));
  } finally {
    releaseScans([]);
    await Promise.allSettled([firstRequest, secondRequest].filter(Boolean));
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await close(core);
    await close(replica);
    await close(external);
    await fs.rm(directory, { recursive: true, force: true });
  }
});
