import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Explorer maps a full RPC queue to HTTP 503 RPC_BUSY', async () => {
  const peerMethods = new Set();
  const pendingBlocks = [];
  const core = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      if (payload.method === 'getpeerinfo' || payload.method === 'getinfo') {
        peerMethods.add(payload.method);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: payload.id,
          result: payload.method === 'getpeerinfo' ? [] : {},
          error: null
        }));
        return;
      }
      if (payload.method === 'getblockcount') {
        pendingBlocks.push({ payload, response: res });
        return;
      }
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: payload.id, result: null, error: { code: -32601, message: 'Unexpected method' } }));
    });
  });
  core.listen(0, '127.0.0.1');
  await once(core, 'listening');

  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rpc-busy-http-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      RPC_HOST: '127.0.0.1',
      RPC_PORT: String(core.address().port),
      RPC_USER: 'test',
      RPC_PASSWORD: 'test',
      RPC_TIMEOUT_MS: '1000',
      RPC_QUEUE_TIMEOUT_MS: '1000',
      RPC_MAX_CONCURRENT: '2',
      RPC_MAX_QUEUE: '0',
      MARKETS_ENABLED: 'false',
      NETWORK_MAP_ENABLED: 'false',
      AI_API_ENABLED: 'false',
      ADDRESS_INDEX_API_ENABLED: 'false',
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
  const respondToAll = height => {
    for (const pending of pendingBlocks.splice(0)) {
      if (pending.response.writableEnded) continue;
      pending.response.writeHead(200, { 'content-type': 'application/json' });
      pending.response.end(JSON.stringify({ id: pending.payload.id, result: height, error: null }));
    }
  };
  let firstRequest;
  let secondRequest;

  try {
    await waitFor(() => output.includes('listening on'), 'Server startup timed out');
    await waitFor(() => peerMethods.size === 2, 'Startup peer snapshot did not finish');
    await new Promise(resolve => setImmediate(resolve));

    firstRequest = fetch('http://127.0.0.1:' + port + '/api/health');
    secondRequest = fetch('http://127.0.0.1:' + port + '/api/health');
    await waitFor(() => pendingBlocks.length === 2, 'First RPC requests did not reach Core');
    const busy = await fetch('http://127.0.0.1:' + port + '/api/health');
    assert.equal(busy.status, 503);
    assert.deepEqual(await busy.json(), {
      error: '42-coin RPC queue is full; try again shortly.',
      rpcCode: 'RPC_BUSY'
    });
    assert.equal(pendingBlocks.length, 2);

    respondToAll(123);
    const responses = await Promise.all([firstRequest, secondRequest]);
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, rpc: true, height: 123 });
    }
  } finally {
    respondToAll(0);
    await Promise.allSettled([firstRequest, secondRequest].filter(Boolean));
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    core.closeAllConnections();
    await new Promise(resolve => core.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
