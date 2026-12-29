import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const plain = value => JSON.parse(JSON.stringify(value));

async function chartContext() {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function marketDetailChartPoints');
  const end = source.indexOf('async function renderMarketDetail', start);
  const context = vm.createContext({
    esc: value => String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;'),
    railHeading: (eyebrow, title, meta) => '<div>' + eyebrow + ' ' + title + ' ' + meta + '</div>',
    marketPrice: value => Number(value).toString(),
    referencePriceFormatter: () => value => Number(value).toFixed(8),
    Intl,
    Date
  });
  vm.runInContext(source.slice(start, end), context);
  return { context, source };
}

function altquickMarket() {
  return {
    base: '42',
    quote: 'BTC',
    exchangeName: 'AltQuick',
    asOf: 1798385613000,
    ticker: { last: 0.00000123 },
    history7d: {
      windowStart: 1798000000,
      windowEnd: 1798385613,
      source: 'Explorer snapshots',
      sparkPoints: [
        { timestamp: 1798000000, price: 0.000001, observed: true },
        { timestamp: 1798100000, price: 0.0000011, observed: true },
        { timestamp: 1798200000, price: 0.0000009, observed: false }
      ]
    },
    trades: {
      items: [
        { timestamp: 1798300000, price: 0.0000012 },
        { timestamp: 1798380000, price: 0.00000123 },
        { timestamp: 1798380000, price: 0.00000123 }
      ]
    }
  };
}

test('market detail chart uses observed history, recent trades, and the live ticker', async () => {
  const { context } = await chartContext();
  const points = plain(context.marketDetailChartPoints(altquickMarket()));
  assert.equal(points.length, 5);
  assert.deepEqual(points.map(point => point.source), [
    'Explorer snapshots',
    'Explorer snapshots',
    'Recent trade',
    'Recent trade',
    'Live ticker'
  ]);
  assert.equal(points.some(point => point.price === 0.0000009), false);
  assert.equal(points[points.length - 1].timestamp, 1798385613);
  assert.ok(points.every((point, index) => index === 0 || point.timestamp >= points[index - 1].timestamp));
});

test('market detail chart renders a native-quote SVG with area, line, axes, and tooltips', async () => {
  const { context } = await chartContext();
  const html = context.marketDetailPriceChart(altquickMarket());
  assert.ok(html.includes('AltQuick 42/BTC'));
  assert.ok(html.includes('market-price-area'));
  assert.ok(html.includes('market-price-line'));
  assert.ok(html.includes('market-price-grid-vertical'));
  assert.ok(html.includes('data-reference-point='));
  assert.ok(html.includes('data-sources="Recent trade"'));
  assert.ok(html.includes('market-price-last'));
  assert.ok(html.includes('BTC'));
  assert.equal(html.includes('USDT'), false);
});

test('market detail chart distinguishes empty and single-observation history', async () => {
  const { context } = await chartContext();
  const empty = context.marketDetailPriceChart({
    base: '42', quote: 'BTC', exchangeName: 'AltQuick', ticker: {}, history7d: null, trades: null
  });
  assert.ok(empty.includes('Building price history'));

  const single = context.marketDetailPriceChart({
    base: '42',
    quote: 'BTC',
    exchangeName: 'AltQuick',
    asOf: 1798385613000,
    ticker: { last: 0.00000123 },
    history7d: null,
    trades: null
  });
  assert.ok(single.includes('One observation so far'));
  assert.equal(single.includes('<path class="market-price-area"'), false);
  assert.ok(single.includes('data-reference-point='));
});

test('Market detail renders shared range controls and binds chart interactions', async () => {
  const { source } = await chartContext();
  const start = source.indexOf('async function renderMarketDetail');
  const end = source.indexOf('async function renderOriginalHome', start);
  const segment = source.slice(start, end);
  assert.ok(segment.includes("const hasDetailChart = ['altquick', 'nofinex', 'pancakeswap', 'raydium', 'xbts'].includes(market.exchange);"));
  assert.ok(segment.includes('const priceChart = hasDetailChart'));
  assert.equal(segment.includes('referencePriceChart(market.history7d'), false);
  assert.ok(segment.includes('market-price-chart-host'));
  assert.ok(segment.includes('marketDetailRangeControls()'));
  assert.ok(segment.includes('chartHost.innerHTML = marketDetailPriceChart(market, range);'));
  assert.ok(segment.includes('priceChart +'));
  assert.ok(segment.includes('if (chart) bindReferenceChart(chart);'));
  assert.ok(source.includes('data-reference-range="24h"'));
  assert.ok(source.includes('data-reference-range="7d"'));
  assert.ok(source.includes('data-reference-range="30d"'));
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.market-price-line'));
  assert.ok(css.includes('.market-price-area'));
  assert.ok(css.includes('.market-chart-summary'));
});

test('DEX detail uses the same native-pair chart and range data', async () => {
  const { context } = await chartContext();
  const base = altquickMarket();
  const end = base.history7d.windowEnd;
  for (const [exchange, exchangeName, quote] of [
    ['pancakeswap', 'PancakeSwap (BSC)', 'WBNB'],
    ['raydium', 'Raydium (Solana)', 'WSOL'],
    ['xbts', 'XBTS', 'BTC']
  ]) {
    const market = {
      ...base,
      exchange,
      exchangeName,
      quote,
      history7d: { ...base.history7d, quote },
      historyRanges: {
        '30d': { ...base.history7d, quote, windowStart: end - 30 * 86400, windowEnd: end }
      }
    };
    const html = context.marketDetailPriceChart(market, '30d');
    assert.ok(html.includes(exchangeName + ' 42/' + quote));
    assert.ok(html.includes('30D'));
    assert.ok(html.includes('data-reference-point='));
    assert.equal(html.includes('AVG 42 USDT'), false);
  }
});

test('chart range switches use their own windows and never substitute another range', async () => {
  const { context } = await chartContext();
  const market = altquickMarket();
  const end = market.history7d.windowEnd;
  market.historyRanges = {
    '24h': { ...market.history7d, windowStart: end - 86400, windowEnd: end },
    '7d': market.history7d,
    '30d': { ...market.history7d, windowStart: end - 30 * 86400, windowEnd: end }
  };
  const countPoints = html => (html.match(/data-reference-point=/g) || []).length;
  const day = context.marketDetailPriceChart(market, '24h');
  const month = context.marketDetailPriceChart(market, '30d');
  assert.ok(day.includes('24H · 3 observations'));
  assert.equal(countPoints(day), 3);
  assert.ok(month.includes('30D · 5 observations'));
  assert.equal(countPoints(month), 5);

  const missing = context.marketDetailPriceChart({ ...market, historyRanges: {} }, '30d');
  assert.ok(missing.includes('30D · 0 observations'));
  assert.ok(missing.includes('Building price history'));
  assert.equal(countPoints(missing), 0);
});

test('market history ranges merge saved and recent observations for every window', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = server.indexOf('async function marketHistoryRanges');
  const end = server.indexOf('function marketDetailFor', start);
  let requestedKey = null;
  const context = vm.createContext({
    persistedMarketHistoryEntries: async key => {
      requestedKey = key;
      return [{ timestamp: 100, price: 1 }, { timestamp: 200, price: 1.5 }];
    },
    marketStoreKey: market => market.exchange + '-' + market.tickerId,
    referenceHistoryWindow: (entries, hours, now) => ({ entries, hours, now }),
    marketHistory7d: (entries, last, quote, source) => ({ entries, last, quote, source }),
    marketNumber: value => Number(value),
    Date: class extends Date {
      static now() { return 200000; }
    }
  });
  vm.runInContext(server.slice(start, end), context);
  const result = plain(await context.marketHistoryRanges({
    exchange: 'altquick',
    tickerId: '42_BTC',
    quote: 'BTC',
    exchangeName: 'AltQuick',
    ticker: { last: 2 },
    history7d: {
      sparkPoints: [
        { timestamp: 200, price: 2, observed: true },
        { timestamp: 201, price: 99, observed: false }
      ]
    }
  }));
  assert.equal(requestedKey, 'altquick-42_BTC');
  assert.deepEqual(Object.keys(result), ['24h', '7d', '30d']);
  assert.equal(result['24h'].hours, 24);
  assert.equal(result['30d'].hours, 720);
  assert.equal(result['24h'].entries.length, 2);
  assert.equal(result['24h'].entries.find(point => point.timestamp === 200).price, 2);
  assert.equal(result['7d'].last, 2);
  assert.equal(result['7d'].quote, 'BTC');
});
