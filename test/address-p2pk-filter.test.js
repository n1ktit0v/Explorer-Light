import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { base58CheckEncode, falconAddressVersion } from '../src/falcon.js';
import { config } from '../src/config.js';

test('address filters preserve P2PK unspent outputs and richlist rank', async () => {
  const pubkey = Buffer.concat([Buffer.from([2]), Buffer.alloc(32, 7)]);
  const payload = crypto.createHash('ripemd160').update(crypto.createHash('sha256').update(pubkey).digest()).digest();
  const address = base58CheckEncode(falconAddressVersion(config.falcon), payload);
  const p2pkScript = '21' + pubkey.toString('hex') + 'ac';
  const scans = [];
  let richlistCalls = 0;
  const fake = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    const method = request.method;
    const params = request.params || [];
    let result;
    let error = null;
    if (method === 'validateaddress') result = { isvalid: true };
    else if (method === 'getaddressbalance') result = { balance: 0, received: 0 };
    else if (method === 'getaddresstxids') result = ['zero', 'nonzero'];
    else if (method === 'getaddressutxos') result = [];
    else if (method === 'getaddressdeltas') result = [
      { address, txid: 'zero', satoshis: 0, height: 1 },
      { address, txid: 'nonzero', satoshis: 1, height: 2 }
    ];
    else if (method === 'getrichlist') {
      richlistCalls += 1;
      result = { total_amount: 42, addresses: 2, txouts: 2, richlist: [
        { address, balance: 2 },
        { address: 'other', balance: 1 }
      ] };
    }
    else if (method === 'getblockcount') result = 2;
    else if (method === 'getblockhash') result = 'hash-' + params[0];
    else if (method === 'getblockheader') result = { time: 1700000000 };
    else if (method === 'getrawtransaction') result = {
      txid: params[0],
      vin: [],
      vout: params[0] === 'zero' ? [{ scriptPubKey: { type: 'pubkey', hex: p2pkScript } }] : [],
      blockhash: 'hash-1',
      confirmations: 1
    };
    else if (method === 'scantxoutset') {
      const objects = params[1] || [];
      scans.push(objects);
      result = { unspents: objects.includes('raw(' + p2pkScript + ')') ? [
        { txid: 'utxo-zero', vout: 0, amount: 0, height: 1, coinbase: false, scriptPubKey: { type: 'pubkey', hex: p2pkScript } },
        { txid: 'utxo', vout: 1, amount: 1, height: 1, coinbase: false, scriptPubKey: { type: 'pubkey', hex: p2pkScript } }
      ] : [] };
    } else if (method === 'getblockchaininfo') result = { initialblockdownload: true, blocks: 2, difficulty: 0 };
    else if (method === 'getnetworkhashps') result = 0;
    else if (method === 'getmininginfo') result = {};
    else if (method === 'getnetworkinfo') result = {};
    else if (method === 'getinfo') result = { moneysupply: 0, blocks: 2 };
    else error = { code: -32601, message: 'Unexpected method ' + method };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: request.id, result, error }));
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'address-p2pk-filter-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), RPC_HOST: '127.0.0.1', RPC_PROTOCOL: 'http',
      RPC_PORT: String(fake.address().port), RPC_USER: 'test', RPC_PASSWORD: 'test',
      ADDRESS_INDEX_API_ENABLED: 'false', ADDRESS_SCAN_ENABLED: 'true', MARKETS_ENABLED: 'false', NETWORK_MAP_ENABLED: 'false',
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
    const get = async (query, target = address) => {
      const response = await fetch('http://127.0.0.1:' + port + '/api/address/' + encodeURIComponent(target) + query);
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return { ...body.history, richlistRank: body.richlistRank, richlistRankAvailable: body.richlistRankAvailable };
    };
    const plain = await get('');
    assert.equal(plain.utxosTotal, 2);
    assert.equal(plain.richlistRank, 1);
    assert.equal(plain.richlistRankAvailable, true);
    const filtered = await get('?hide_zero_tx=1');
    assert.deepEqual(filtered.txids, ['nonzero']);
    assert.equal(filtered.txidsTotal, 1);
    assert.equal(filtered.txidsTotalAll, 2);
    assert.equal(filtered.utxosTotal, 2);
    assert.equal(filtered.utxos[0].txid, 'utxo');
    assert.equal(filtered.richlistRank, 1);
    assert.equal(Object.hasOwn(filtered, 'p2pkTxids'), false);
    const both = await get('?hide_zero_tx=1&hide_zero_utxo=1');
    assert.deepEqual(both.txids, ['nonzero']);
    assert.equal(both.utxosTotal, 1);
    assert.equal(both.utxosTotalAll, 2);
    assert.equal(both.utxos[0].txid, 'utxo');
    assert.equal(both.richlistRank, 1);
    assert.equal(scans.filter(objects => objects.includes('raw(' + p2pkScript + ')')).length, 1);
    const outside = await get('', 'outside');
    assert.equal(outside.richlistRank, null);
    assert.equal(outside.richlistRankAvailable, true);
    assert.equal(richlistCalls, 1);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await new Promise(resolve => fake.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
