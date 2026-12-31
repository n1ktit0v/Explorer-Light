import test from 'node:test';
import assert from 'node:assert/strict';
import { addressActivity, recentAddressHistory } from '../src/address-activity.js';
import { createAiGateway } from '../src/ai.js';

test('address activity uses exact native net amounts, block dates and confirmations', async () => {
  const rpc = { async call(method) {
    if (method === 'getaddressdeltas') return [
      { address: 'a', txid: 'sent', satoshis: -900000000, height: 10 },
      { address: 'a', txid: 'sent', satoshis: 300000000, height: 10 },
      { address: 'a', txid: 'received', satoshis: 1, height: 11 },
      { address: 'other', txid: 'received', satoshis: 999, height: 11 }
    ];
    if (method === 'getblockcount') return 12;
    if (method === 'getblockhash') return 'hash';
    if (method === 'getblockheader') return { time: 123456 };
  } };
  const rows = await addressActivity(rpc, 'a', ['sent', 'received', 'missing'], (key, ttl, producer) => producer());
  assert.equal(rows[0].direction, 'sent');
  assert.equal(rows[0].amountYerb, '6.00000000');
  assert.equal(rows[0].confirmations, 3);
  assert.equal(rows[0].time, 123456);
  assert.equal(rows[1].amountYerb, '0.00000001');
  assert.equal(rows[2].available, false);
});

test('unspent-output pages cover the full index independently of transaction pages', async () => {
  const outputs = Array.from({ length: 67 }, (_, n) => ({ txid: String(n), outputIndex: 0 }));
  const rpc = { async call(method) {
    return { validateaddress: { isvalid: true }, getaddressbalance: { balance: 0, received: 0 },
      getaddresstxids: [], getaddressutxos: outputs, listassetbalancesbyaddress: {} }[method];
  } };
  const gateway = createAiGateway({ rpc });
  const all = [];
  for (const offset of [0, 30, 60]) {
    const { data } = await gateway.invoke('get_address', { address: 'yauGhoF3Gve84SssUBpeKGGtmWR7MYzQ9N', utxo_limit: 30, utxo_offset: offset });
    assert.equal(data.history.utxosTotal, 67);
    assert.equal(data.history.utxoOffset, offset);
    all.push(...data.history.utxos);
  }
  assert.deepEqual(all, [...outputs].reverse());
});
test('empty activity never scans history and recent activity keeps its range', async () => {
  const cache = (key, ttl, producer) => producer();
  assert.deepEqual(await addressActivity({ call() { throw new Error('Unexpected full scan'); } }, 'a', [], cache), []);
  const rpc = { async call(method, params) {
    if (method === 'getaddressdeltas') { assert.deepEqual(params, [{ addresses: ['a'], start: 100, end: 200 }]); return []; }
    if (method === 'getblockcount') return 200;
    throw new Error('Unexpected RPC');
  } };
  assert.deepEqual(await addressActivity(rpc, 'a', ['tx'], cache, { start: 100, end: 200 }), [{ txid: 'tx', available: false }]);
});

test('recent address history reads only 100 blocks and never calls lifetime indexes', async () => {
  let reads = 0;
  const rpc = { async call(method, params) {
    if (method === 'getblockcount') return 2000;
    if (method === 'getblockhash') return String(params[0]);
    if (method === 'getblock') { reads++; return { hash: params[0], height: Number(params[0]), time: 1, tx: [{ txid: 'tx' + params[0], vin: [{ coinbase: '00' }], vout: [{ valueSat: 400000000, scriptPubKey: { addresses: ['a'] } }] }] }; }
    throw new Error('Unexpected index call: ' + method);
  } };
  const result = await recentAddressHistory(rpc, 'a', 40, 40, (key, ttl, producer) => producer());
  assert.equal(reads, 100);
  assert.equal(result.startHeight, 1901);
  assert.equal(result.txidsTotal, 100);
  assert.equal(result.transactions[0].amountYerb, '4.00000000');
  assert.equal(result.transactions[0].height, 1960);
  assert.equal(result.transactions.length, 40);
});

test('address API falls back to a 100-block scan and richlist balance without the Core address index', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(server.includes('const coreEmpty = !history.available'));
  assert.ok(server.includes('if (history.limited || coreEmpty || !history.txidsAvailable) {'));
  assert.ok(server.includes('result.data.history.balance = await addressBalanceFromRichlist(rpc, address);'));
  assert.ok(server.includes("rpcClient.call('getrichlist', [100])"));
  assert.ok(server.includes("fromDuffs(BigInt(row.balanceSatoshis))"));
  assert.ok(app.includes('Core address index is unavailable on this node'));
  assert.ok(app.includes("balance?.source === 'richlist top 100 (UTXO set)' ? 'from richlist'"));
});

test('address API falls back to the external eIquidus index when Core address RPCs are missing', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(config.includes("apiBase: process.env.ADDRESS_INDEX_API_BASE || 'https://eiquidus.42-coin.org'"));
  assert.ok(server.includes("const external = await externalAddressIndex(address, (requestedPage - 1) * 40, 40, hideZeroTx);"));
  assert.ok(server.includes("eiquidusFetchJson('/ext/getaddress/' + encodeURIComponent(candidate))"));
  assert.ok(server.includes("const fetchRows = (rowOffset, rowLimit) => eiquidusFetchJson('/ext/getaddresstxs/' + encodeURIComponent(candidate) + '/' + rowOffset + '/' + rowLimit);"));
  assert.ok(server.includes("source: 'eIquidus address index (eiquidus.42-coin.org)'"));
  assert.ok(server.includes('const coinToDuffs = value => {'));
  assert.ok(server.includes('const externalRows = new Map(txRows.map(row => [row?.txid, row]));'));
  assert.ok(app.includes('Unspent output list is unavailable from the current data sources.'));
  assert.ok(server.includes("cached('ext-txcount:' + candidate, 300000"));
  assert.ok(app.includes('https://eiquidus.42-coin.org/address/'));
  assert.ok(app.includes('Balance and transaction history come from the public eIquidus ('));
  assert.ok(app.includes('Unspent outputs are shown only when supplied by the available data source.'));
  assert.ok(app.includes('class="network-note"'));
});

test('rich list comes from the external eIquidus /richlist page first, local snapshot as fallback', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('async function externalRichlistSnapshot()'));
  assert.ok(server.includes("cached('external-richlist', 300000"));
  assert.ok(server.includes("fetch(base + '/richlist'"));
  assert.ok(server.includes("const secondTable = firstTable === -1 ? -1 : html.indexOf('<table', firstTable + 1);"));
  assert.ok(server.includes('while ((match = rowPattern.exec(slice)) !== null)'));
  assert.ok(server.includes('/<tr><td class="text-center">(\\d+)<\\/td><td><a class="breakWord" href="\\/address\\/([^"]+)">'));
  assert.ok(server.includes("amountSatoshis = String(toDuffs(Number(match[3] + '.' + match[4])));"));
  assert.ok(server.includes('const external = await externalRichlistSnapshot();'));
  assert.ok(server.includes("source: 'external index ' + config.externalAddressIndex.apiBase + ' + Core getrichlist'"));
  assert.ok(server.includes("cached('richlist-rpc-merge', 60000, () => rpc.call('getrichlist', [100]))"));
  assert.ok(server.includes('async function mergedRichlistItems(external, rpc)'));
  assert.ok(server.includes('Array.isArray(local?.items) ? local.items : [];'));
  assert.ok(server.includes('const items = await mergedRichlistItems(external, rpc);'));
  assert.ok(server.includes('function richlistPayloadKey(address) {'));
  assert.ok(server.includes("const balanceSatoshis = typeof row?.balanceSatoshis === 'string'"));
  assert.ok(!server.includes('normalizeWalletRichlist(local, height, bestblock).items)'));
  assert.ok(server.includes("const data = await readRichlist(config.richlist.file, config.richlist.maxAgeMs);"));
});

test('tx lookup tolerates blocks that list transactions as bare txid strings', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(server.includes("block.tx.some((item) => typeof item === 'string' && item === txid)"));
  assert.ok(app.includes("const txid = /^[0-9a-fA-F]{64}$/.test(String(rawTxid || '')) ? rawTxid : null;"));
});

test('public UTXO scans use an isolated RPC client by default', async () => {
  const { readFile } = await import('node:fs/promises');
  const { RpcError } = await import('../src/rpc.js');
  let lightScans = 0;
  let heavyScans = 0;
  const rpc = { async call(method) {
    if (method === 'validateaddress') return { isvalid: true };
    if (method === 'scantxoutset') lightScans++;
    throw new RpcError('Method not found', { code: -32601 });
  } };
  const scanRpc = { async call(method, params, timeoutMs) {
    assert.equal(method, 'scantxoutset');
    assert.equal(timeoutMs, 180000);
    heavyScans++;
    return { unspents: [
      { txid: 'aa'.repeat(32), vout: 0, amount: 1.5, height: 100, coinbase: false, scriptPubKey: {} }
    ] };
  } };
  const gateway = createAiGateway({ rpc, scanRpc });
  const { data } = await gateway.invoke('get_address', { address: '9QEnUA3JnXaFXCAjm6fC2naraT6otg6jmV' });
  assert.equal(lightScans, 0);
  assert.equal(heavyScans, 1);
  assert.equal(data.history.available, true);
  assert.equal(data.history.utxosTotal, 1);
  assert.equal(data.history.balance.balanceYerb, '1.50000000');
  assert.equal(data.history.balance.source, 'unspent outputs (scantxoutset)');

  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(config.includes("enabled: boolEnv('ADDRESS_SCAN_ENABLED', true)"));
  assert.ok(server.includes('const scanRpc = new CoreRpc({'));
  assert.ok(server.includes('const ai = createAiGateway({\n  rpc,\n  scanRpc,\n  cached,'));
  assert.ok(config.includes("maxQueue: intEnv('ADDRESS_SCAN_MAX_QUEUE', 32, 0, 256)"));
  assert.ok(config.includes("queueTimeoutMs: intEnv('ADDRESS_SCAN_QUEUE_TIMEOUT_MS', 180000, 1000, 600000)"));
  assert.ok(config.includes("cacheMs: intEnv('ADDRESS_SCAN_CACHE_MS', 300000, 1000, 86400000)"));
  assert.ok(server.includes('maxConcurrent: 1,\n  maxQueue: config.addressScan.maxQueue,\n  queueTimeoutMs: config.addressScan.queueTimeoutMs'));
  assert.ok(server.includes("cached('address-p2pk-recovery:' + address, config.addressScan.cacheMs"));
  const ai = await readFile(new URL('../src/ai.js', import.meta.url), 'utf8');
  assert.ok(ai.includes("cache('ai:scantxoutset:' + address, config.addressScan.cacheMs"));
  assert.ok(server.includes("const scan = await scanRpc.call('scantxoutset'"));
});

test('public UTXO scans can be disabled without calling either RPC client', async () => {
  const { readFile } = await import('node:fs/promises');
  const { RpcError } = await import('../src/rpc.js');
  let scans = 0;
  const rpc = { async call(method) {
    if (method === 'validateaddress') return { isvalid: true };
    if (method === 'scantxoutset') scans++;
    throw new RpcError('Method not found', { code: -32601 });
  } };
  const scanRpc = { async call(method) {
    if (method === 'scantxoutset') scans++;
    throw new RpcError('Method not found', { code: -32601 });
  } };
  const gateway = createAiGateway({ rpc, scanRpc, addressScanEnabled: false });
  const { data } = await gateway.invoke('get_address', { address: '9QEnUA3JnXaFXCAjm6fC2naraT6otg6jmV' });
  assert.equal(scans, 0);
  assert.equal(data.history.available, false);
  assert.equal(data.history.balance, null);
  assert.equal(data.history.utxosAvailable, false);

  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('if (config.addressScan.enabled && history.utxosAvailable && Array.isArray(recoveryTxids) && recoveryTxids.length) {'));
});

test('wallet-less node falls back to scantxoutset when enabled', async () => {
  const { RpcError } = await import('../src/rpc.js');
  const notFound = () => { throw new RpcError('Method not found', { code: -32601 }); };
  const rpc = { async call(method, params) {
    if (method === 'validateaddress') return { isvalid: true };
    if (method === 'getaddressbalance' || method === 'getaddressutxos') notFound();
    if (method === 'getaddresstxids') return [];
    if (method === 'scantxoutset') {
      assert.deepEqual(params[1], ['addr(9QEnUA3JnXaFXCAjm6fC2naraT6otg6jmV)', 'addr(fab2KJPv34KxrhdEbZe6QBzrnHRZBptyU9)', 'raw(76a914e0a09e80866feacac2567198f312b1bce774b2e488ac)', 'raw(a914e0a09e80866feacac2567198f312b1bce774b2e487)']);
      return { unspents: [
        { txid: 'aa'.repeat(32), vout: 0, amount: 1.5, height: 100, coinbase: false, scriptPubKey: { type: 'pubkeyhash', addresses: ['9QEnUA3JnXaFXCAjm6fC2naraT6otg6jmV'] } },
        { txid: 'bb'.repeat(32), vout: 1, amount: 0.25, height: 200, coinbase: true, scriptPubKey: { type: 'pubkeyhash', addresses: ['9QEnUA3JnXaFXCAjm6fC2naraT6otg6jmV'] } }
      ] };
    }
    throw new Error('unexpected ' + method);
  } };
  const gateway = createAiGateway({ rpc, addressScanEnabled: true });
  const { data } = await gateway.invoke('get_address', { address: '9QEnUA3JnXaFXCAjm6fC2naraT6otg6jmV' });
  assert.equal(data.history.available, true);
  assert.equal(data.history.utxosTotal, 2);
  assert.equal(data.history.utxos.length, 2);
  assert.equal(data.history.balance.balanceDuffs, '175000000');
  assert.equal(data.history.balance.balanceYerb, '1.75000000');
  assert.equal(data.history.balance.source, 'unspent outputs (scantxoutset)');
});

test('external address index also tries the falcon-reinterpreted address form', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('falconAddressFromP2sh(address, config.falcon)'));
  assert.ok(server.includes('candidates.push(falconAddress)'));
  assert.ok(server.includes("eiquidusFetchJson('/ext/getaddress/' + encodeURIComponent(candidate))"));
});

test('address page keeps full precision for tiny balances instead of rounding to 0,000', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('function yerbAuto(value)'));
  assert.ok(app.includes('Math.abs(parsed) < 0.001 ? 8 : 3'));
  assert.ok(app.includes('yerb(balance.balanceYerb, 8)'));
  assert.ok(app.includes('yerb(balance.receivedYerb, 8)'));
  assert.ok(app.includes('yerbAuto(detail.amountYerb)'));
});

test('address landing telemetry shows the real data source and lookup modes', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes("{ label: 'SOURCE', value: 'CORE RPC', note: 'live from node · no local database' }"));
  assert.ok(app.includes("noteHtml: 'fallback: <a href=\"https://eiquidus.42-coin.org/\" target=\"_blank\" rel=\"noopener noreferrer\">eiquidus.42-coin.org</a> index'"));
});

test('emission falls back when getblockstats fails on 42-coin Core builds', async () => {
  const { readFile } = await import('node:fs/promises');
  const ai = await readFile(new URL('../src/ai.js', import.meta.url), 'utf8');
  assert.ok(ai.includes("rpc.call('getblocksubsidy', [height])"));
  assert.ok(ai.includes('getblockstats unavailable'));
  assert.ok(ai.includes("callVerbose(rpc, 'getblock', hash, 2)"));
});

test('API docs drop the wallet-dependent getbalance endpoint', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/info.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('/ext/getbalance/'));
});

test('emission does not request the unsupported txs statistic', async () => {
  const { readFile } = await import('node:fs/promises');
  const ai = await readFile(new URL('../src/ai.js', import.meta.url), 'utf8');
  assert.ok(ai.includes(String.raw`['height', 'blockhash', 'time', 'subsidy', 'txs']`));
  assert.ok(ai.includes(String.raw`code === -8`));
});

test('large movements use the eIquidus getlasttxs index with local scan fallback', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes("/ext/getlasttxs/"));
  assert.ok(server.includes('movement-external:'));
  assert.ok(server.includes('recentMovementBlocks(rpc, 100)'));
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('data.source'));
});
