import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { createTimedCache } from '../src/timed-cache.js';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
const TOKEN = '73cf73c2503154de4dc12067546aa9357dadaff2';
const TOPIC = '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822';

function loadSection(start, end, globals = {}) {
  const startAt = server.indexOf(start);
  const endAt = server.indexOf(end, startAt);
  assert.ok(startAt >= 0 && endAt > startAt, 'missing server section ' + start);
  const context = vm.createContext({ console, ...globals });
  vm.runInContext(server.slice(startAt, endAt), context);
  return context;
}

function word(value) {
  return BigInt(value).toString(16).padStart(64, '0');
}

function swapLog(block, index, id, soldBase = true) {
  const base = 100000000n;
  const quote = 3000000000000000000n;
  const data = soldBase
    ? word(base) + word(0n) + word(0n) + word(quote)
    : word(0n) + word(quote) + word(base) + word(0n);
  return {
    address: '0x85B4ebe2313cf8e2d9088c8E38F0eFec493B7981',
    blockNumber: '0x' + block.toString(16),
    logIndex: '0x' + index.toString(16),
    transactionHash: '0x' + String(id).padStart(8, '0') + '0'.repeat(56),
    topics: [TOPIC, '0x' + word(1n), '0x' + word(2n)],
    data: '0x' + data
  };
}

function match() {
  return {
    pairAddress: '0x85B4ebe2313cf8e2d9088c8E38F0eFec493B7981',
    baseToken: { address: '0x' + TOKEN, decimals: 8 },
    quoteToken: { address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', decimals: 18 }
  };
}

function loaderContext(rpcCall) {
  return loadSection('function bscErrorMessage', 'async function pancakeswapMarketDetail', {
    PANCAKE_SWAP_TOPIC: TOPIC,
    FORTY_TWO_BSC_ADDRESS: TOKEN,
    bscRpcCall: rpcCall
  });
}

test('PancakeSwap pair selection prefers the pinned address and can require it', () => {
  const context = loadSection('function pancakeswapAddressEquals', 'async function pancakeswapMarketSummary');
  context.pairs = [
    { pairAddress: '0xaaa', quoteToken: { symbol: 'WBNB' } },
    { pairAddress: '0xBBB', quoteToken: { symbol: 'WBNB' } }
  ];
  context.pair = { pairAddress: '0xbbb', quoteSymbol: 'WBNB' };
  assert.equal(vm.runInContext('pancakeswapPairMatch(pairs, pair).pairAddress', context), '0xBBB');
  context.pair.pairAddress = '0xmissing';
  assert.equal(vm.runInContext('pancakeswapPairMatch(pairs, pair, false)', context), null);
  assert.equal(vm.runInContext('pancakeswapPairMatch(pairs, pair).pairAddress', context), '0xaaa');
});

test('PancakeSwap log loading splits limited ranges and returns newest swaps first', async () => {
  const logs = [swapLog(2, 0, 1), swapLog(10, 0, 2, false), swapLog(19, 0, 3)];
  const ranges = [];
  const context = loaderContext(async (method, params) => {
    if (method === 'eth_call') return '0x' + '0'.repeat(24) + TOKEN;
    if (method === 'eth_blockNumber') return '0x14';
    if (method === 'eth_getBlockByNumber') return { timestamp: '0x' + (1000 + Number(params[0])).toString(16) };
    if (method === 'eth_getLogs') {
      const query = params[0];
      const from = Number(query.fromBlock);
      const to = Number(query.toBlock);
      ranges.push([from, to]);
      if (to - from + 1 > 5) throw new Error('block range exceeds limit');
      return logs.filter(log => Number(log.blockNumber) >= from && Number(log.blockNumber) <= to);
    }
    throw new Error('unexpected method ' + method);
  });
  context.pair = { tickerId: '42_WBNB' };
  context.match = match();
  const result = await vm.runInContext('pancakeswapTradesFromLogs(pair, match)', context);
  assert.equal(result.partial, false);
  assert.deepEqual(Array.from(result.items, item => item.id), ['0x00000003', '0x00000002', '0x00000001']);
  assert.deepEqual(Array.from(result.items, item => item.side), ['SELL', 'BUY', 'SELL']);
  assert.ok(ranges.some(([from, to]) => to - from + 1 <= 5));
  assert.ok(ranges.some(([from, to]) => to - from + 1 > 5));
});

test('PancakeSwap log loading propagates RPC failure instead of returning an empty history', async () => {
  const context = loaderContext(async method => {
    if (method === 'eth_call') return '0x' + '0'.repeat(24) + TOKEN;
    if (method === 'eth_blockNumber') return '0x14';
    if (method === 'eth_getLogs') throw new Error('fatal RPC failure');
    throw new Error('unexpected method ' + method);
  });
  context.pair = { tickerId: '42_WBNB' };
  context.match = match();
  await assert.rejects(vm.runInContext('pancakeswapTradesFromLogs(pair, match)', context), /fatal RPC failure/);
});

test('PancakeSwap detail caches successful trades and exposes source status', async () => {
  let loads = 0;
  const pairMatch = (pairs, pair, allowQuoteFallback = true) => {
    const pinned = pairs.find(candidate => candidate.pairAddress.toLowerCase() === pair.pairAddress.toLowerCase());
    if (pinned || !allowQuoteFallback) return pinned || null;
    return pairs.find(candidate => candidate.quoteToken?.symbol === pair.quoteSymbol) || null;
  };
  const context = loadSection('async function pancakeswapMarketDetail', 'const RAYDIUM_POOL_42_WSOL', {
    pancakeswapMarketSummary: async () => ({ pairAddress: '0xBBB', ticker: { last: 1 } }),
    pancakeswapBscPairs: async () => [{ pairAddress: '0xBBB', quoteToken: { symbol: 'WBNB' } }],
    pancakeswapPairMatch: pairMatch,
    pancakeswapTradesFromLogs: async () => {
      loads += 1;
      return { page: 1, items: [], partial: false };
    },
    pancakeswapPairMetadata: async pair => ({ pairAddress: pair.pairAddress, quoteToken: { symbol: 'WBNB' } }),
    bscErrorMessage: error => String(error?.message || error),
    cached: createTimedCache(),
    console: { warn() {} }
  });
  context.pair = { tickerId: '42_WBNB', pairAddress: '0xBBB', quoteSymbol: 'WBNB' };
  const first = await vm.runInContext('pancakeswapMarketDetail(pair)', context);
  const second = await vm.runInContext('pancakeswapMarketDetail(pair)', context);
  assert.equal(loads, 1);
  assert.equal(first.tradesStatus.available, true);
  assert.equal(first.tradesStatus.source, 'BSC Swap logs');
  assert.equal(second.tradesStatus.available, true);
});

test('PancakeSwap detail reports RPC errors and does not cache failures', async () => {
  let loads = 0;
  const context = loadSection('async function pancakeswapMarketDetail', 'const RAYDIUM_POOL_42_WSOL', {
    pancakeswapMarketSummary: async () => ({ pairAddress: '0xBBB', ticker: { last: 1 } }),
    pancakeswapBscPairs: async () => [{ pairAddress: '0xBBB', quoteToken: { symbol: 'WBNB' } }],
    pancakeswapPairMatch: (pairs, pair) => pairs.find(candidate => candidate.pairAddress === pair.pairAddress) || null,
    pancakeswapTradesFromLogs: async () => {
      loads += 1;
      throw new Error('RPC offline');
    },
    pancakeswapPairMetadata: async pair => ({ pairAddress: pair.pairAddress, quoteToken: { symbol: 'WBNB' } }),
    bscErrorMessage: error => String(error?.message || error),
    cached: createTimedCache(),
    console: { warn() {} }
  });
  context.pair = { tickerId: '42_WBNB', pairAddress: '0xBBB', quoteSymbol: 'WBNB' };
  const first = await vm.runInContext('pancakeswapMarketDetail(pair)', context);
  const second = await vm.runInContext('pancakeswapMarketDetail(pair)', context);
  assert.equal(loads, 2);
  assert.equal(first.trades, null);
  assert.equal(first.tradesStatus.available, false);
  assert.match(first.tradesStatus.error, /BSC trade stream: RPC offline/);
  assert.equal(second.tradesStatus.available, false);
});

test('PancakeSwap bare limit errors preserve partial results without recursive retries', async () => {
  let logCalls = 0;
  const context = loaderContext(async (method, params) => {
    if (method === 'eth_call') return '0x' + '0'.repeat(24) + TOKEN;
    if (method === 'eth_blockNumber') return '0x7530';
    if (method === 'eth_getLogs') {
      logCalls += 1;
      const from = Number(params[0].fromBlock);
      const to = Number(params[0].toBlock);
      if (to - from + 1 > 15000) throw new Error('block range exceeds limit');
      if (logCalls > 2) throw new Error('limit exceeded');
      return [];
    }
    throw new Error('unexpected method ' + method);
  });
  context.pair = { tickerId: '42_WBNB' };
  context.match = match();
  const result = await vm.runInContext('pancakeswapTradesFromLogs(pair, match)', context);
  assert.equal(logCalls, 3);
  assert.equal(result.partial, true);
  assert.match(result.error, /limit exceeded/);
  assert.doesNotMatch(result.error, /budget exhausted/);
});

test('PancakeSwap rate limits return partial status without recursive retries', async () => {
  let logCalls = 0;
  const context = loaderContext(async method => {
    if (method === 'eth_call') return '0x' + '0'.repeat(24) + TOKEN;
    if (method === 'eth_blockNumber') return '0x14';
    if (method === 'eth_getLogs') {
      logCalls += 1;
      throw new Error('BSC RPC HTTP 403');
    }
    throw new Error('unexpected method ' + method);
  });
  context.pair = { tickerId: '42_WBNB' };
  context.match = match();
  const result = await vm.runInContext('pancakeswapTradesFromLogs(pair, match)', context);
  assert.equal(result.partial, true);
  assert.match(result.error, /403/);
  assert.equal(result.items.length, 0);
  assert.equal(logCalls, 1);
});

test('BSC wide log requests prefer Willow and fall back to the configured RPC', async () => {
  const requests = [];
  const willow = 'https://api.willow.tech/v1/rpc/56/public';
  const configured = 'https://configured.invalid';
  const context = loadSection('const PANCAKE_SWAP_TOPIC', 'function bscErrorKind', {
    config: { markets: { bscRpcBase: configured } },
    AbortSignal,
    fetch: async url => {
      requests.push(url);
      if (url === willow && requests.length === 1) return { ok: false, status: 429 };
      return { ok: true, json: async () => ({ result: [] }) };
    }
  });
  await vm.runInContext('bscRpcCall("eth_getLogs", [], 300000)', context);
  assert.deepEqual(requests, [willow, configured]);
  requests.length = 0;
  await vm.runInContext('bscRpcCall("eth_blockNumber", [])', context);
  assert.deepEqual(requests, [configured]);
});

test('PancakeSwap log loading scans 300000 blocks with the range hint', async () => {
  const ranges = [];
  const spans = [];
  const context = loaderContext(async (method, params, spanBlocks) => {
    if (method === 'eth_call') return '0x' + '0'.repeat(24) + TOKEN;
    if (method === 'eth_blockNumber') return '0x61a80';
    if (method === 'eth_getLogs') {
      ranges.push([Number(params[0].fromBlock), Number(params[0].toBlock)]);
      spans.push(spanBlocks);
      return [];
    }
    throw new Error('unexpected method ' + method);
  });
  context.pair = { tickerId: '42_WBNB' };
  context.match = match();
  const result = await vm.runInContext('pancakeswapTradesFromLogs(pair, match)', context);
  assert.equal(result.partial, false);
  assert.deepEqual(ranges, [[100000, 399999]]);
  assert.deepEqual(spans, [300000]);
});

test('PancakeSwap metadata falls back to the direct pair endpoint', async () => {
  const context = loadSection('function pancakeswapAddressEquals', 'async function pancakeswapMarketSummary', {
    pancakeswapBscPairs: async () => [],
    dexscreenerGet: async () => ({ pairs: [{ pairAddress: '0xBBB', quoteToken: { symbol: 'WBNB' } }] })
  });
  context.pair = { pairAddress: '0xbbb', quoteSymbol: 'WBNB' };
  const result = await vm.runInContext('pancakeswapPairMetadata(pair, false)', context);
  assert.equal(result.pairAddress, '0xBBB');
});

test('BSC error messages keep diagnostics without credentials', () => {
  const context = loadSection('function bscErrorMessage', 'async function bscGetLogs');
  const message = vm.runInContext('bscErrorMessage(new Error("HTTP 403 https://user:pass@example.invalid/rpc?api_key=secret"))', context);
  assert.match(message, /HTTP 403/);
  assert.match(message, /\[rpc-url\]/);
  assert.doesNotMatch(message, /user:pass|secret/);
});

test('market detail labels aggregate and stream sources independently', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('dex swaps · DexScreener · 1 day'));
  assert.ok(app.includes('tradeStreamStatus'));
  assert.ok(app.includes('esc(tradeEmptyMessage)'));
});
