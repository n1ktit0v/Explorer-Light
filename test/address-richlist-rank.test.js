import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { base58CheckDecode, base58CheckEncode } from '../src/falcon.js';
import { toDuffs } from '../src/chain-tools.js';
import { normalizeWalletRichlist, validateRichlist } from '../src/richlist.js';

test('address richlist snapshot accepts native Core items without wallet normalization', async () => {
  const server = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const source = server.slice(server.indexOf('async function addressRichlistSnapshot'), server.indexOf('async function addressBalanceFromRichlist'));
  const context = vm.createContext({ cached: (key, ttl, producer) => producer(), normalizeWalletRichlist, validateRichlist });
  vm.runInContext(source, context);
  const native = {
    height: 10,
    bestblock: 'a'.repeat(64),
    addresses: 1,
    txouts: 1,
    totalSatoshis: '4200000000',
    unattributedSatoshis: '0',
    items: [{ rank: 1, address: base58CheckEncode(95, Buffer.alloc(20, 4)), balanceSatoshis: '4200000000' }]
  };
  const rpc = { call: async (method, params) => {
    assert.equal(method, 'getrichlist');
    assert.equal(JSON.stringify(params), '[100]');
    return native;
  } };
  assert.equal(await context.addressRichlistSnapshot(rpc), native);
});

test('merged richlist accepts native Core balances and deduplicates address payloads', async () => {
  const server = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const source = server.slice(server.indexOf('function richlistPayloadKey'), server.indexOf('// Wealth distribution'));
  const context = vm.createContext({ base58CheckDecode, cached: (key, ttl, producer) => producer(), toDuffs });
  vm.runInContext(source, context);
  const target = base58CheckEncode(95, Buffer.alloc(20, 4));
  const targetCoreForm = base58CheckEncode(42, Buffer.alloc(20, 4));
  const other = base58CheckEncode(42, Buffer.alloc(20, 5));
  const external = { items: [{ rank: 4, address: target, balanceSatoshis: '7000000000' }] };
  const rpc = { call: async (method, params) => {
    assert.equal(method, 'getrichlist');
    assert.equal(JSON.stringify(params), '[100]');
    return { items: [
      { rank: 1, address: targetCoreForm, balanceSatoshis: '100000000000' },
      { rank: 2, address: other, balanceSatoshis: '6000000000' }
    ] };
  } };
  const items = await context.mergedRichlistItems(external, rpc);
  assert.deepEqual(JSON.parse(JSON.stringify(items)), [
    { rank: 1, address: target, balanceSatoshis: '7000000000' },
    { rank: 2, address: other, balanceSatoshis: '6000000000' }
  ]);
});

test('address telemetry uses the displayed merged richlist rank for either address encoding', async () => {
  const address = (version, payload) => base58CheckEncode(version, Buffer.alloc(20, payload));
  const externalAddress = payload => address(95, payload);
  const coreAddress = payload => address(42, payload);
  const target = externalAddress(4);
  const targetCoreForm = coreAddress(4);
  const balances = [100, 90, 80, 70];
  const balanceRows = balances.map((balance, index) =>
    '<tr><td class="text-center">' + (index + 1) + '</td><td><a class="breakWord" href="/address/' + externalAddress(index + 1) + '">' + externalAddress(index + 1) + '</a></td><td class="text-center">' + balance + '.<span class="decimal">00000000</span></td></tr>'
  ).join('');
  const richlistHtml = '<html><body><table>' + balanceRows + '</table><table></table><table></table></body></html>';
  const external = http.createServer((req, res) => {
    res.setHeader('content-type', req.url === '/richlist' ? 'text/html' : 'application/json');
    res.end(req.url === '/richlist' ? richlistHtml : JSON.stringify([]));
  });
  external.listen(0, '127.0.0.1');
  await once(external, 'listening');
  const core = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    const method = request.method;
    const params = request.params || [];
    const requestedAddress = params[0]?.addresses?.[0] || params[0];
    let result;
    let error = null;
    if (method === 'validateaddress') result = { isvalid: true };
    else if (method === 'getaddressbalance') result = { balance: 7000000000, received: 7000000000 };
    else if (method === 'getaddresstxids') result = ['tx'];
    else if (method === 'getaddressutxos') result = [{ txid: 'tx', vout: 0, satoshis: 7000000000, height: 1 }];
    else if (method === 'getaddressdeltas') result = [{ address: requestedAddress, txid: 'tx', satoshis: 7000000000, height: 1 }];
    else if (method === 'getrawtransaction') result = { txid: params[0], vin: [], vout: [] };
    else if (method === 'getrichlist') result = { total_amount: 1060, addresses: 2, txouts: 2, richlist: [
      { address: targetCoreForm, balance: 1000 },
      { address: coreAddress(5), balance: 60 }
    ] };
    else if (method === 'getblockcount') result = 10;
    else if (method === 'getblockhash') result = 'a'.repeat(64);
    else if (method === 'getblockheader') result = { time: 1700000000 };
    else if (method === 'getinfo') result = { moneysupply: 1060, blocks: 10 };
    else if (method === 'getblockchaininfo') result = { initialblockdownload: true, blocks: 10, difficulty: 0 };
    else if (method === 'getnetworkhashps') result = 0;
    else if (method === 'getmininginfo' || method === 'getnetworkinfo') result = {};
    else error = { code: -32601, message: 'Unexpected method ' + method };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: request.id, result, error }));
  });
  core.listen(0, '127.0.0.1');
  await once(core, 'listening');
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'address-richlist-rank-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), RPC_HOST: '127.0.0.1', RPC_PROTOCOL: 'http',
      RPC_PORT: String(core.address().port), RPC_USER: 'test', RPC_PASSWORD: 'test',
      ADDRESS_INDEX_API_ENABLED: 'true', ADDRESS_INDEX_API_BASE: 'http://127.0.0.1:' + external.address().port,
      FALCON_ENABLED: 'false', FALCON_REINTERPRET_P2SH: 'false', MARKETS_ENABLED: 'false', NETWORK_MAP_ENABLED: 'false',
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
    const get = async route => {
      const response = await fetch('http://127.0.0.1:' + port + route);
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body;
    };
    const richlist = await get('/api/richlist');
    assert.equal(richlist.items[3].address, target);
    assert.equal(richlist.items[3].rank, 4);
    for (const candidate of [target, targetCoreForm]) {
      const data = await get('/api/address/' + encodeURIComponent(candidate));
      assert.equal(data.richlistRank, 4);
      assert.equal(data.richlistRankAvailable, true);
      assert.equal(data.richlistRankSource, 'merged');
    }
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
