import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const plain = value => JSON.parse(JSON.stringify(value));

async function source(file) {
  return readFile(new URL('../' + file, import.meta.url), 'utf8');
}

async function summariesContext(failAltquick = false) {
  const server = await source('server.js');
  const start = server.indexOf('async function currentMarketSummaries');
  const end = server.indexOf('async function snapshotMarketHistoryFromFeeds', start);
  const snapshotCalls = [];
  const context = vm.createContext({
    MARKET_FEEDS: [
      { exchange: 'altquick', pair: { tickerId: '42_BTC' } },
      { exchange: 'nofinex', pair: { tickerId: '42_USDT' } },
      { exchange: 'pancakeswap', pair: { tickerId: '42_WBNB' } }
    ],
    CEX_EXCHANGES: new Set(['altquick', 'nofinex']),
    marketSummaryForCached: async feed => ({ exchange: feed.exchange, available: true, ticker: { last: 1 } }),
    marketListingFor: feed => ({ exchange: feed.exchange, available: false }),
    cexOrderbookSnapshot: async feed => {
      snapshotCalls.push(feed.exchange);
      if (failAltquick && feed.exchange === 'altquick') throw new Error('order book unavailable');
      return { orderbookDepth: { bands: [{ pct: 2 }] } };
    }
  });
  vm.runInContext(server.slice(start, end), context);
  return { context, snapshotCalls };
}

test('market summaries fetch order books only for requested live CEX rows', async () => {
  const { context, snapshotCalls } = await summariesContext();
  const withoutDetails = await context.currentMarketSummaries(false);
  assert.equal(snapshotCalls.length, 0);
  assert.ok(withoutDetails.every(market => market.orderbookDepth === undefined));

  const withDetails = await context.currentMarketSummaries(true);
  assert.deepEqual(snapshotCalls.sort(), ['altquick', 'nofinex']);
  assert.equal(withDetails[0].orderbookDepth.bands[0].pct, 2);
  assert.equal(withDetails[1].orderbookDepth.bands[0].pct, 2);
  assert.equal(withDetails[2].orderbookDepth, undefined);
});

test('CEX order book failures degrade to null without failing other market rows', async () => {
  const { context } = await summariesContext(true);
  const markets = await context.currentMarketSummaries(true);
  assert.equal(markets[0].orderbookDepth, null);
  assert.equal(markets[1].orderbookDepth.bands[0].pct, 2);
  assert.equal(markets[2].orderbookDepth, undefined);
});

async function conversionContext() {
  const server = await source('server.js');
  const start = server.indexOf('function quoteUsdtRate');
  const end = server.indexOf('async function coreSupplyYerb', start);
  const context = vm.createContext({
    BTC_QUOTED: new Set(['BTC', 'BTCB']),
    BNB_QUOTED: new Set(['BNB', 'WBNB']),
    SOL_QUOTED: new Set(['SOL', 'WSOL']),
    marketNumber: value => {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
  });
  vm.runInContext(server.slice(start, end), context);
  return context;
}

function depthMarket(quote) {
  return {
    quote,
    orderbookDepth: {
      bands: [{
        pct: 2,
        bids: { base: 1, quote: 2, levels: 1 },
        asks: { base: 1, quote: 3, levels: 1 }
      }]
    }
  };
}

test('CEX depth converts BTC quote amounts and native USDT amounts independently', async () => {
  const context = await conversionContext();
  const btc = plain(context.withOrderbookDepthUsdt(depthMarket('BTC'), {
    btcUsdt: 50000,
    btcUsdtSource: 'test'
  }));
  assert.equal(btc.orderbookDepth.quoteUsdt, 50000);
  assert.equal(btc.orderbookDepth.quoteUsdtSource, 'test');
  assert.equal(btc.orderbookDepth.bands[0].bids.usdt, 100000);
  assert.equal(btc.orderbookDepth.bands[0].asks.usdt, 150000);

  const usdt = plain(context.withOrderbookDepthUsdt(depthMarket('USDT'), {}));
  assert.equal(usdt.orderbookDepth.quoteUsdt, 1);
  assert.equal(usdt.orderbookDepth.bands[0].bids.usdt, 2);
  assert.equal(usdt.orderbookDepth.bands[0].asks.usdt, 3);
});

test('CEX depth stays unavailable when its quote rate is missing', async () => {
  const context = await conversionContext();
  const market = depthMarket('BTC');
  const result = context.withOrderbookDepthUsdt(market, {});
  assert.equal(result, market);
  assert.equal(result.orderbookDepth.bands[0].bids.usdt, undefined);
  assert.equal(result.orderbookDepth.bands[0].asks.usdt, undefined);
});

test('quote volume converts CEX and DEX quotes through their own USDT rates', async () => {
  const context = await conversionContext();
  const cases = [
    ['BTC', 2, { btcUsdt: 50000, btcUsdtSource: 'test' }, 100000],
    ['BTCB', 3, { btcUsdt: 50000 }, 150000],
    ['WBNB', 4, { bnbUsdt: 600, bnbUsdtSource: 'test' }, 2400],
    ['WSOL', 5, { solUsdt: 100, solUsdtSource: 'test' }, 500],
    ['USDT', 6, {}, 6]
  ];
  for (const [quote, volume, rates, expected] of cases) {
    const market = { quote, ticker: { quoteVolume: volume } };
    const result = plain(context.withQuoteVolumeUsdt(market, rates));
    assert.equal(result.ticker.quoteVolume, volume);
    assert.equal(result.ticker.quoteVolumeUsdt, expected);
  }
});

test('quote volume does not fabricate values for missing rates or native volume', async () => {
  const context = await conversionContext();
  for (const quote of ['BTC', 'WBNB', 'WSOL']) {
    const market = { quote, ticker: { quoteVolume: 2 } };
    const result = context.withQuoteVolumeUsdt(market, {});
    assert.equal(result, market);
    assert.equal(result.ticker.quoteVolumeUsdt, undefined);
  }
  const missingVolume = { quote: 'BTC', ticker: { quoteVolume: null } };
  assert.equal(context.withQuoteVolumeUsdt(missingVolume, { btcUsdt: 50000 }), missingVolume);
  const zeroVolume = plain(context.withQuoteVolumeUsdt({ quote: 'BTC', ticker: { quoteVolume: 0 } }, { btcUsdt: 50000 }));
  assert.equal(zeroVolume.ticker.quoteVolumeUsdt, 0);
});

test('CEX and DEX trade volumes convert through their own quote rates', async () => {
  const context = await conversionContext();
  const cases = [
    ['altquick', 'BTC', 'btcUsdt', 50000, 2, 100000],
    ['pancakeswap', 'BTCB', 'btcUsdt', 50000, 3, 150000],
    ['pancakeswap', 'WBNB', 'bnbUsdt', 600, 4, 2400],
    ['raydium', 'WSOL', 'solUsdt', 100, 5, 500],
    ['xbts', 'BTC', 'btcUsdt', 50000, 2, 100000]
  ];
  for (const [exchange, quote, rateKey, rate, total, expected] of cases) {
    const market = { exchange, quote, trades: { page: 1, items: [{ total }, { total: 0 }, { total: null }, {}] } };
    const result = plain(context.withTradeVolumeUsdt(market, { [rateKey]: rate, [`${rateKey}Source`]: 'test' }));
    assert.equal(result.trades.quoteUsdt, rate);
    assert.equal(result.trades.quoteUsdtSource, 'test');
    assert.equal(result.trades.items[0].total, total);
    assert.equal(result.trades.items[0].totalUsdt, expected);
    assert.equal(result.trades.items[1].totalUsdt, 0);
    assert.equal(result.trades.items[2].totalUsdt, null);
    assert.equal(result.trades.items[3].totalUsdt, null);
  }
  const usdt = plain(context.withTradeVolumeUsdt({
    exchange: 'nofinex', quote: 'USDT', trades: { items: [{ total: 6 }] }
  }, {}));
  assert.equal(usdt.trades.quoteUsdt, 1);
  assert.equal(usdt.trades.quoteUsdtSource, null);
  assert.equal(usdt.trades.items[0].totalUsdt, 6);
  const server = await source('server.js');
  assert.ok(server.includes('const enriched = withOrderbookVolumeUsdt(withTradeVolumeUsdt(enrichMarketRow({ ...detail, history7d }, reference, rates), rates), rates);'));
});

test('trade volume does not fabricate conversion for missing rates', async () => {
  const context = await conversionContext();
  for (const [exchange, quote] of [
    ['altquick', 'BTC'],
    ['nofinex', 'BTC'],
    ['pancakeswap', 'BTCB'],
    ['pancakeswap', 'WBNB'],
    ['raydium', 'WSOL']
  ]) {
    const market = { exchange, quote, trades: { items: [{ total: 2 }] } };
    assert.equal(context.withTradeVolumeUsdt(market, {}), market);
    assert.equal(market.trades.items[0].totalUsdt, undefined);
  }
});

test('order book volumes convert through quote rates without inventing missing totals', async () => {
  const context = await conversionContext();
  const market = {
    quote: 'BTC',
    orderbook: {
      bids: [{ total: 3 }, { total: 0 }, { total: null }, { total: -1 }, {}],
      asks: [{ total: 20 }]
    }
  };
  const result = plain(context.withOrderbookVolumeUsdt(market, { btcUsdt: 50000, btcUsdtSource: 'test' }));
  assert.equal(result.orderbook.quoteUsdt, 50000);
  assert.equal(result.orderbook.quoteUsdtSource, 'test');
  assert.deepEqual(result.orderbook.bids.map(order => order.totalUsdt), [150000, 0, null, null, null]);
  assert.equal(result.orderbook.asks[0].totalUsdt, 1000000);

  const usdt = plain(context.withOrderbookVolumeUsdt({
    quote: 'USDT', orderbook: { bids: [{ total: 6 }], asks: [] }
  }, {}));
  assert.equal(usdt.orderbook.quoteUsdt, 1);
  assert.equal(usdt.orderbook.quoteUsdtSource, null);
  assert.equal(usdt.orderbook.bids[0].totalUsdt, 6);
});

test('order book volume stays unavailable when its quote rate is missing', async () => {
  const context = await conversionContext();
  for (const quote of ['BTC', 'WBNB', 'WSOL']) {
    const market = { quote, orderbook: { bids: [{ total: 2 }], asks: [{ total: 3 }] } };
    assert.equal(context.withOrderbookVolumeUsdt(market, {}), market);
    assert.equal(market.orderbook.bids[0].totalUsdt, undefined);
  }
  const withoutBook = { quote: 'BTC', ticker: {} };
  assert.equal(context.withOrderbookVolumeUsdt(withoutBook, { btcUsdt: 50000 }), withoutBook);
});

test('market matrix labels CEX depth at two percent and preserves DEX liquidity', async () => {
  const app = await source('public/app.js');
  const server = await source('server.js');
  const start = app.indexOf('async function renderMarkets()');
  const end = app.indexOf('function bindMarketSparklines', start);
  const segment = app.slice(start, end);
  assert.ok(segment.includes("market.exchange === 'altquick' || market.exchange === 'nofinex'"));
  assert.ok(segment.includes('DEPTH ±2%'));
  assert.ok(segment.includes('Number(band.pct) === 2'));
  assert.ok(segment.includes('Number.isFinite(depthBand.bids?.usdt)'));
  assert.ok(segment.includes('Number.isFinite(depthBand.asks?.usdt)'));
  assert.ok(segment.includes("'BID ' + marketMoney(depthBand.bids.usdt) + ' USDT<br>ASK ' + marketMoney(depthBand.asks.usdt) + ' USDT'"));
  assert.ok(!segment.includes("' /<br>ASK '"));
  assert.ok(segment.includes("telemetryInlineValue(marketMoney(ticker.liquidityUsdt) + ' USDT', null)"));
  assert.ok(server.includes('.map(market => withOrderbookDepthUsdt(market, rates))'));
});

test('market matrix uses square brackets throughout the quote volume column', async () => {
  const app = await source('public/app.js');
  const server = await source('server.js');
  const start = app.indexOf('async function renderMarkets()');
  const end = app.indexOf('function bindMarketSparklines', start);
  const segment = app.slice(start, end);
  assert.ok(segment.includes('const quoteVolumeCell = hasQuoteVolumeConversion'));
  assert.ok(segment.includes("['USDT', 'BTC', 'BTCB', 'BNB', 'WBNB', 'SOL', 'WSOL']"));
  assert.ok(segment.includes("quoteLabel + ' [USD]</small>'"));
  assert.ok(segment.includes('ticker.quoteVolumeUsdt'));
  assert.ok(segment.includes('const quoteVolumeValue = hasNativeQuoteVolume'));
  assert.ok(segment.includes("' [' + (hasConvertedQuoteVolume ? marketMoney(ticker.quoteVolumeUsdt) : '—') + ']'"));
  assert.ok(!segment.includes("≈ ' + marketMoney(ticker.quoteVolumeUsdt)"));
  assert.ok(server.includes('.map(market => withQuoteVolumeUsdt(market, rates))'));
});
