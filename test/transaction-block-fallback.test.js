import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const txid = 'aa'.repeat(32);
const missingTxid = 'cc'.repeat(32);
const blockHash = 'bb'.repeat(32);

test('direct TXID lookup uses external blockhash without txindex and preserves missing errors', async () => {
  const coreCalls = [];
  const externalCalls = [];
  const core = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    const method = request.method;
    const params = request.params || [];
    coreCalls.push({ method, params });
    let result;
    let error = null;
    if (method === 'getrawtransaction') error = { code: -5, message: 'No such transaction' };
    else if (method === 'getblock') result = {
      hash: blockHash,
      confirmations: 7,
      time: 1700000000,
      flags: 'proof-of-stake',
      tx: [{ txid, size: 210, vsize: 210, vin: [{ coinbase: '00' }], vout: [
        { n: 0, value: 42, scriptPubKey: { type: 'pubkeyhash', addresses: ['address'] } }
      ] }]
    };
    else if (method === 'getspentindex') result = null;
    else if (method === 'gettxout') result = { confirmations: 7 };
    else if (method === 'getblockchaininfo') result = { initialblockdownload: true, blocks: 42, difficulty: 0 };
    else if (method === 'getnetworkhashps') result = 0;
    else if (method === 'getmininginfo') result = {};
    else if (method === 'getnetworkinfo') result = {};
    else if (method === 'getinfo') result = { moneysupply: 0, blocks: 42 };
    else error = { code: -32601, message: 'Unexpected method ' + method };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: request.id, result, error }));
  });
  core.listen(0, '127.0.0.1');
  await once(core, 'listening');
  const external = http.createServer((req, res) => {
    externalCalls.push(req.url);
    const requested = decodeURIComponent(req.url.slice('/ext/gettx/'.length));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(requested === missingTxid
      ? { txid: requested, tx: { txid: requested } }
      : { txid, confirmations: 7, blockcount: 42, tx: { txid, blockhash: blockHash } }));
  });
  external.listen(0, '127.0.0.1');
  await once(external, 'listening');
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tx-block-fallback-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), RPC_HOST: '127.0.0.1', RPC_PROTOCOL: 'http',
      RPC_PORT: String(core.address().port), RPC_USER: 'test', RPC_PASSWORD: 'test',
      ADDRESS_INDEX_API_ENABLED: 'true', ADDRESS_INDEX_API_BASE: 'http://127.0.0.1:' + external.address().port,
      ADDRESS_INDEX_API_TIMEOUT_MS: '1000', MARKETS_ENABLED: 'false', NETWORK_MAP_ENABLED: 'false',
      RICHLIST_FILE: path.join(directory, 'richlist.json'), MARKETS_HISTORY_FILE: path.join(directory, 'markets.json'),
      NETWORK_HISTORY_FILE: path.join(directory, 'network.json'), ADDRESS_RECEIVED_DIR: directory,
      IPFS_IMAGE_CACHE_DIR: directory },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server startup timed out: ' + output)), 5000);
      child.stdout.on('data', chunk => {
        if (chunk.toString().includes('listening on')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('exit', code => {
        clearTimeout(timer);
        reject(new Error('Server exited before startup (' + code + '): ' + output));
      });
    });
    const get = async (query, id = txid) => {
      const response = await fetch('http://127.0.0.1:' + port + '/api/tx/' + id + query);
      const body = await response.json();
      return { response, body };
    };
    const known = await get('?block=' + blockHash);
    assert.equal(known.response.status, 200, JSON.stringify(known.body));
    assert.equal(known.body.txid, txid);
    const direct = await get('');
    assert.equal(direct.response.status, 200, JSON.stringify(direct.body));
    assert.equal(direct.body.txid, txid);
    assert.equal(direct.body.blockhash, blockHash);
    assert.equal(direct.body.confirmations, 7);
    assert.equal(direct.body.pos, true);
    assert.equal(direct.body.size, 210);
    assert.equal(direct.body.inputDetails[0].coinbase, true);
    assert.equal(direct.body.vout[0].spendStatus, 'unspent');
    assert.deepEqual(externalCalls, ['/ext/gettx/' + txid]);
    assert.equal(coreCalls.filter(call => call.method === 'getrawtransaction').length, 1);
    assert.ok(coreCalls.filter(call => call.method === 'getblock').length >= 2);
    const missing = await get('', missingTxid);
    assert.equal(missing.response.status, 404);
    assert.match(missing.body.error, /Direct historical TXID lookup needs txindex=1/);
    assert.deepEqual(externalCalls, ['/ext/gettx/' + txid, '/ext/gettx/' + missingTxid]);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await new Promise(resolve => core.close(resolve));
    await new Promise(resolve => external.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
