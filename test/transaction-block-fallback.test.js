import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createTimedCache } from '../src/timed-cache.js';
import { RpcError } from '../src/rpc.js';

const txid = 'aa'.repeat(32);
const missingTxid = 'cc'.repeat(32);
const unavailableTxid = 'dd'.repeat(32);
const brokenBlockTxid = 'ee'.repeat(32);
const blockHash = 'bb'.repeat(32);
const brokenBlockHash = 'ff'.repeat(32);

test('direct TXID lookup uses external block hashes and reports fallback failures cleanly', async () => {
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
    else if (method === 'getblock' && params[0] === brokenBlockHash) error = { code: -5, message: 'Block not found' };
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
    let body;
    if (requested === unavailableTxid) body = null;
    else if (requested === missingTxid) body = { txid: requested, tx: { txid: requested } };
    else if (requested === brokenBlockTxid) body = { txid: requested, tx: { txid: requested, blockHash: brokenBlockHash } };
    else body = { txid, confirmations: 7, blockcount: 42, tx: { txid, blockHash } };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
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
    assert.match(missing.body.error, /Transaction not found by direct lookup/);
    assert.equal(missing.body.rpcCode, -5);
    const unavailable = await get('', unavailableTxid);
    assert.equal(unavailable.response.status, 503);
    assert.match(unavailable.body.error, /without a working external index/);
    assert.equal(unavailable.body.rpcCode, -5);
    const broken = await get('', brokenBlockTxid);
    assert.equal(broken.response.status, 502);
    assert.match(broken.body.error, /block could not be read/);
    assert.equal(broken.body.rpcCode, -5);
    assert.deepEqual(externalCalls, [
      '/ext/gettx/' + txid,
      '/ext/gettx/' + missingTxid,
      '/ext/gettx/' + unavailableTxid,
      '/ext/gettx/' + brokenBlockTxid
    ]);
    assert.equal(output.includes('RpcError: Transaction not found by direct lookup'), false);
    assert.equal(output.includes('RpcError: Direct transaction lookup is unavailable'), false);
    assert.equal(output.includes('RpcError: The external index returned a block hash'), false);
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

test('known-block lookup uses an extended timeout and never falls back after an RPC timeout', async () => {
  const source = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf("  if (url.pathname.startsWith('/api/tx/')) {");
  const end = source.indexOf("  if (url.pathname.startsWith('/api/qr/'))", start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const context = vm.createContext({
    url: new URL('http://127.0.0.1/api/tx/' + txid + '?block=' + blockHash),
    res: {},
    rpc: {},
    config: { falcon: {} },
    RpcError,
    isHash: value => /^[0-9a-f]{64}$/.test(value),
    callVerbose: async (rpc, method, id, verbosity, timeoutMs) => {
      calls.push({ method, id, verbosity, timeoutMs });
      throw new RpcError('42-coin RPC request timed out after 90000 ms.', { retryOnTimeout: true });
    },
    sendJson: (res, status, body) => ({ status, body }),
    console: { warn: () => {} }
  });
  const handleTransaction = vm.runInContext(
    '(async function handleTransaction() {\n' + source.slice(start, end) + '\n})',
    context
  );
  const result = await handleTransaction();
  assert.equal(result.status, 504);
  assert.match(result.body.error, /RPC timed out/);
  assert.deepEqual(calls, [{ method: 'getblock', id: blockHash, verbosity: 2, timeoutMs: 90000 }]);
});

test('hash search preserves the block hash and falls back to the external block index', async () => {
  const source = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf("  if (url.pathname === '/api/search') {");
  const end = source.indexOf("  return sendJson(res, 404, { error: 'API route not found.' });", start);
  assert.ok(start >= 0 && end > start);
  const runSearch = async (directTx, external) => {
    const context = vm.createContext({
      url: new URL('http://127.0.0.1/api/search?q=' + txid),
      res: {},
      rpc: {},
      RpcError,
      classifySearchInput: () => ({ kind: 'hash', value: txid }),
      isHash: value => /^[0-9a-f]{64}$/.test(value),
      callVerbose: async (rpc, method) => {
        if (method === 'getblock' || !directTx) throw new RpcError('Not found', { code: -5 });
        return directTx;
      },
      externalTransactionForLookup: async () => external,
      externalTransactionBlockHash: value => String(value?.tx?.blockHash || '').toLowerCase(),
      sendJson: (res, status, body) => ({ status, body })
    });
    const search = vm.runInContext('(async function search() {\n' + source.slice(start, end) + '\n})', context);
    return search();
  };

  const direct = await runSearch({ txid, blockhash: blockHash }, null);
  assert.equal(direct.status, 200);
  assert.equal(direct.body.type, 'tx');
  assert.equal(direct.body.block, blockHash);

  const fallback = await runSearch(null, { tx: { txid, blockHash } });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.type, 'tx');
  assert.equal(fallback.body.block, blockHash);

  const app = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes("location.href = '/tx/' + encodeURIComponent(result.target) + (result.block ? '?block=' + encodeURIComponent(result.block) : '');"));
});

test('external lookup retries incomplete responses and caches only valid block hits', async () => {
  const server = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = server.indexOf('function externalTransactionBlockHash');
  const end = server.indexOf('async function externalMovement', start);
  let calls = 0;
  const context = vm.createContext({
    config: { externalAddressIndex: { enabled: true } },
    cached: createTimedCache(),
    isHash: value => /^[0-9a-f]{64}$/.test(value),
    eiquidusFetchJson: async () => {
      calls += 1;
      if (calls === 1) return { tx: { txid } };
      if (calls === 2) return null;
      return { tx: { txid, blockHash } };
    }
  });
  vm.runInContext(server.slice(start, end), context);
  for (const external of [
    { tx: { blockhash: blockHash.toUpperCase() } },
    { tx: { blockHash } },
    { blockhash: blockHash },
    { blockHash }
  ]) {
    assert.equal(context.externalTransactionBlockHash(external), blockHash);
  }
  assert.equal(context.externalTransactionBlockHash(null), '');

  const incomplete = await context.externalTransactionForLookup(txid);
  const unavailable = await context.externalTransactionForLookup(txid);
  const ready = await context.externalTransactionForLookup(txid);
  const cached = await context.externalTransactionForLookup(txid);
  assert.equal(incomplete.tx.txid, txid);
  assert.equal(unavailable, null);
  assert.equal(ready.tx.blockHash, blockHash);
  assert.equal(cached.tx.blockHash, blockHash);
  assert.equal(calls, 3);
});
