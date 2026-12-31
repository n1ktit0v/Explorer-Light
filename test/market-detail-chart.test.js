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

test('Market trade stream renders USD volume and removes trader only for CEX', async () => {
  const { source } = await chartContext();
  const start = source.indexOf('async function renderMarketDetail');
  const end = source.indexOf('async function renderOriginalHome', start);
  const trader = '0x1234567890abcdef1234567890abcdef12345678';
  let market = {
    exchange: 'pancakeswap',
    base: '42',
    quote: 'WBNB',
    exchangeName: 'PancakeSwap (BSC)',
    available: true,
    tradeUrl: 'https://pancakeswap.finance/',
    asOf: 1798385613000,
    ticker: {},
    trades: { items: [
      { side: 'buy', price: 1, amount: 2, total: 2, totalUsdt: 1200, trader, timestamp: 1798385600000 },
      { side: 'sell', price: 2, amount: 1, total: 2, totalUsdt: null, id: 7 }
    ] },
    tradesStatus: { available: true, partial: false },
    valuation: null,
    liquidity: null
  };
  const app = { innerHTML: '' };
  const context = vm.createContext({
    app,
    document: { title: '', getElementById: () => null },
    api: async url => url.startsWith('/api/market/') ? market : null,
    renderLoading() {},
    setRpcState() {},
    marketBaselineFor: () => ({}),
    telemetryChange: () => null,
    exchangeTelemetryChange: () => null,
    telemetryNumber: () => null,
    number: value => String(value ?? '—'),
    marketPrice: value => String(value ?? '—'),
    marketMoney: value => String(value ?? '—'),
    scaleLevel: () => 1,
    marketPercent: value => String(value ?? '—'),
    marketTime: value => String(value ?? '—'),
    timeAgoHtml: epoch => '<span class="age-value-full">' + epoch + '</span><span class="age-value-short">' + epoch + 's</span>',
    withTelemetryTrend: value => String(value ?? ''),
    telemetryRail: () => '',
    ledgerHeader: () => '',
    railHeading: () => '',
    altquickDepthRail: () => '',
    marketDetailPriceChart: () => '',
    marketDetailRangeControls: () => '',
    bindOrderbookAlignment() {},
    bindReferenceChart() {},
    esc: value => String(value ?? '')
  });
  await vm.runInContext(source.slice(start, end) + '\nrenderMarketDetail("pancakeswap", "42", "WBNB")', context);
  assert.ok(app.innerHTML.includes('market-trade-stream-heading"><span>TRADE STREAM</span><h3>Recent trades</h3><small>2 loaded · BSC Swap logs</small>'));
  assert.ok(app.innerHTML.includes('<span>VOL USD</span><span>TRADER</span><span>AGE</span><span>TIME</span>'));
  assert.ok(app.innerHTML.includes('<span class="trade-volume-usd">1200</span><a class="trade-trader"'));
  assert.ok(app.innerHTML.includes('<span class="trade-volume-usd">—</span>'));
  assert.ok(app.innerHTML.indexOf('class="trade-volume-usd"') < app.innerHTML.indexOf('class="trade-trader"'));
  assert.ok(app.innerHTML.includes('<div class="market-trade-table"><div class="market-trade-head">'));
  assert.ok(app.innerHTML.includes('<span class="trade-age"><span class="age-value-full">1798385600</span>'));
  assert.ok(app.innerHTML.includes('<span class="trade-age">—</span><span class="trade-time">#7</span>'));
  assert.ok(app.innerHTML.includes('>' + trader + '</a>'));
  assert.ok(app.innerHTML.indexOf('>' + trader + '</a>') < app.innerHTML.indexOf('<span class="trade-age">'));
  assert.ok(app.innerHTML.indexOf('<span class="trade-age">') < app.innerHTML.indexOf('<span class="trade-time">'));
  assert.equal(app.innerHTML.includes('0x1234…5678'), false);

  market = {
    ...market,
    exchange: 'altquick',
    exchangeName: 'AltQuick',
    quote: 'BTC',
    tradesStatus: null,
    orderbook: {
      bids: [{ price: 1, amount: 2, total: 3, totalUsdt: 150000 }],
      asks: [{ price: 4, amount: 5, total: 20, totalUsdt: 1000000 }]
    }
  };
  await vm.runInContext('renderMarketDetail("altquick", "42", "BTC")', context);
  assert.ok(app.innerHTML.includes('<div class="market-trade-table no-trader">'));
  assert.ok(app.innerHTML.includes('<span>VOL USD</span><span>AGE</span><span>TIME</span>'));
  assert.ok(app.innerHTML.includes('<span class="trade-volume-usd">1200</span>'));
  assert.ok(app.innerHTML.indexOf('class="trade-volume-usd"') < app.innerHTML.indexOf('class="trade-age"'));
  assert.equal(app.innerHTML.includes('TIME / ID'), false);
  assert.equal(app.innerHTML.includes('<span>TRADER</span>'), false);
  assert.equal(app.innerHTML.includes('class="trade-trader"'), false);
  assert.equal(app.innerHTML.includes(trader), false);
  assert.equal((app.innerHTML.match(/class="orderbook-table"/g) || []).length, 2);
  assert.equal((app.innerHTML.match(/class="market-pane ledger-pane"/g) || []).length, 2);
  const sharedOrderbookHead = '<div class="orderbook-head"><span>PRICE</span><span>42</span><span>BTC</span><span>VOL USD</span><span class="order-depth-heading">DEPTH</span></div>';
  assert.equal(app.innerHTML.split(sharedOrderbookHead).length - 1, 2);
  assert.ok(app.innerHTML.includes('<div class="orderbook-row bid"><span>1</span><span>2</span><span>3</span><span class="order-volume-usd">150000</span><i class="order-depth level-1"></i></div>'));
  assert.ok(app.innerHTML.includes('<div class="orderbook-row ask"><span>4</span><span>5</span><span>20</span><span class="order-volume-usd">1000000</span><i class="order-depth level-1"></i></div>'));
});

test('Market trade stream uses larger type and aligned responsive columns', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const heading = css.match(/html body\[data-page="markets"\] \.market-trade-stream \.rail-heading\s*\{[^}]*\}/)?.[0] || '';
  const title = css.match(/html body\[data-page="markets"\] \.market-trade-stream \.rail-heading > h3\s*\{[^}]*\}/)?.[0] || '';
  const meta = css.match(/html body\[data-page="markets"\] \.market-trade-stream \.rail-heading > small\s*\{[^}]*\}/)?.[0] || '';
  const trader = css.match(/html body\[data-page="markets"\] \.market-trade-stream \.market-trade-row \.trade-trader\s*\{[^}]*\}/)?.[0] || '';
  const volume = css.match(/html body\[data-page="markets"\] \.market-trade-stream \.market-trade-row \.trade-volume-usd\s*\{[^}]*\}/)?.[0] || '';
  const columnAlignment = 'html body[data-page="markets"] .market-trade-stream .market-trade-head > *,\nhtml body[data-page="markets"] .market-trade-stream .market-trade-row > * {\n  text-align: center;\n}';
  const buySide = css.match(/\.market-trade-row\.buy \.trade-side\s*\{[^}]*\}/)?.[0] || '';
  assert.ok(css.includes(columnAlignment));
  assert.ok(buySide.includes('color: #00bc8c'));
  assert.equal(buySide.includes('var(--green-hot)'), false);
  assert.ok(heading.includes('width: 100%'));
  assert.ok(heading.includes('grid-template-columns: auto minmax(0, 1fr) auto'));
  assert.ok(title.includes('font-size: 26px'));
  assert.ok(meta.includes('font-size: 14px'));
  assert.ok(css.includes('grid-template-columns: 80px minmax(110px, .8fr) minmax(110px, .8fr)'));
  assert.ok(css.includes('minmax(260px, 1.6fr) minmax(120px, .8fr) minmax(140px, 1fr)'));
  assert.ok(css.includes('minmax(100px, .7fr) minmax(110px, .8fr) minmax(260px, 1.6fr)'));
  assert.ok(css.includes('minmax(80px, .8fr) minmax(80px, .8fr) minmax(80px, .8fr) minmax(160px, 1.4fr)'));
  assert.ok(css.includes('minmax(70px, .8fr) minmax(70px, .8fr) minmax(140px, 1.4fr)'));
  assert.ok(css.includes('minmax(160px, 1.4fr) minmax(64px, 1.2fr) minmax(100px, 1fr)'));
  assert.ok(css.includes('minmax(140px, 1.4fr) minmax(56px, 1fr) minmax(80px, 1fr)'));
  assert.ok(css.includes('grid-template-columns: 80px minmax(110px, .8fr) minmax(110px, .8fr) minmax(100px, .7fr) minmax(110px, .8fr) minmax(120px, .8fr) minmax(140px, 1fr)'));
  assert.ok(css.includes('grid-template-columns: 72px minmax(80px, .8fr) minmax(80px, .8fr) minmax(80px, .8fr) minmax(64px, 1.2fr) minmax(100px, 1fr)'));
  assert.ok(css.includes('grid-template-columns: 56px 80px minmax(70px, .8fr) minmax(70px, .8fr) minmax(56px, 1fr) minmax(80px, 1fr)'));
  assert.ok(css.includes('grid-template-columns: 48px minmax(60px, .8fr) minmax(60px, .8fr) minmax(72px, 1fr)'));
  assert.ok(trader.includes('font-size: 12px'));
  assert.ok(trader.includes('overflow-wrap: anywhere'));
  assert.equal(trader.includes('text-overflow: ellipsis'), false);
  assert.ok(volume.includes('font-size: 12px'));
  assert.ok(volume.includes('white-space: nowrap'));
});

test('mobile trade stream uses one natural row without positional overrides', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = css.indexOf('@media (max-width: 600px) {\n  html body[data-page="markets"] .market-trade-stream .market-trade-head');
  const end = css.indexOf('@media (max-width: 700px)', start);
  const segment = css.slice(start, end);
  const tracks = 'grid-template-columns: 48px minmax(60px, .8fr) minmax(60px, .8fr) minmax(72px, 1fr)';
  assert.ok(start >= 0 && end > start);
  assert.equal(segment.split(tracks).length - 1, 2);
  assert.equal(segment.includes('grid-column:'), false);
  assert.equal(segment.includes('grid-row:'), false);
  for (const child of [4, 6, 7, 8]) {
    assert.ok(segment.includes('.market-trade-head > :nth-child(' + child + ')'));
    assert.ok(segment.includes('.market-trade-row > :nth-child(' + child + ')'));
  }
  assert.ok(segment.includes('.market-trade-head > :nth-child(5),\n  html body[data-page="markets"] .market-trade-stream .market-trade-row > :nth-child(5) {\n    display: block;'));
});

test('desktop trade stream shares content-sized tracks and equalizes every column gap', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const support = css.indexOf('@supports (grid-template-columns: subgrid)');
  const start = css.indexOf('html body[data-page="markets"] .market-trade-table {', support);
  const end = css.indexOf('@media (min-width: 1101px)', start);
  const segment = css.slice(start, end);
  assert.ok(support >= 0 && start > support && end > start);
  assert.ok(segment.includes('grid-template-columns: repeat(8, auto)'));
  assert.ok(segment.includes('.market-trade-table.no-trader'));
  assert.ok(segment.includes('grid-template-columns: repeat(7, auto)'));
  assert.ok(segment.includes('justify-content: space-between'));
  assert.ok(segment.includes('grid-template-columns: subgrid'));
  assert.ok(segment.includes('column-gap: 12px'));
  assert.ok(segment.includes('.market-trade-table > .market-trade-head'));
  assert.ok(segment.includes('.market-trade-stream .market-trade-table > .market-trade-head'));
  assert.ok(segment.includes('.market-trade-table > .market-trade-list'));
  assert.ok(segment.includes('.market-trade-table .market-trade-row'));
  assert.ok(segment.includes('display: contents'));
  assert.ok(segment.includes('grid-column: 1 / -1'));
});

test('order book matches trade stream typography and equalizes column gaps', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const heads = [...css.matchAll(/html body\[data-page="markets"\] \.market-pane \.orderbook-head\s*\{([^}]*)\}/g)].map(match => match[1]);
  const rows = [...css.matchAll(/html body\[data-page="markets"\] \.market-pane \.orderbook-row\s*\{([^}]*)\}/g)].map(match => match[1]);
  assert.ok(heads.some(rule => rule.includes('font-size: 11px')));
  assert.ok(heads.some(rule => rule.includes('font-size: 10px')));
  assert.ok(rows.some(rule => rule.includes('font-size: 13px')));
  assert.ok(rows.some(rule => rule.includes('font-size: 12px')));
  assert.ok(css.includes('html[data-layout-theme="new"] .market-pane.ledger-pane {\n  background: var(--panel-solid);\n}'));
  assert.ok(css.includes('html[data-layout-theme="new"] :is(.ledger-section, .ledger-pane) { padding: 24px; border: 1px solid var(--line); border-radius: 14px; }'));

  const start = css.indexOf('html body[data-page="markets"] .orderbook-table {');
  const end = css.indexOf('@media (min-width: 1101px)', start);
  const segment = css.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(segment.includes('grid-template-columns: repeat(4, auto) minmax(90px, max-content)'));
  assert.ok(segment.includes('justify-content: space-between'));
  assert.ok(segment.includes('grid-template-columns: subgrid'));
  assert.ok(segment.includes('display: contents'));
  assert.ok(segment.includes('column-gap: 12px'));
  assert.ok(segment.includes('.orderbook-table .orderbook-row'));
  assert.ok(segment.includes('.market-pane .orderbook-table > .orderbook-head'));
  assert.ok(segment.includes('grid-template-columns: minmax(90px, max-content) repeat(4, auto)'));
  const bidPrice = css.match(/\.orderbook-row\.bid > span:first-child\s*\{[^}]*\}/)?.[0] || '';
  const bidDepth = css.match(/\.orderbook-row\.bid \.order-depth\s*\{[^}]*\}/)?.[0] || '';
  assert.ok(bidPrice.includes('color: #00bc8c'));
  assert.ok(bidDepth.includes('rgba(0, 188, 140, .35)'));
  assert.ok(bidDepth.includes('#00bc8c'));
  assert.equal(bidPrice.includes('var(--green-hot)'), false);
  assert.equal(bidDepth.includes('var(--green-hot)'), false);
  assert.ok(css.includes('.orderbook-head > .order-depth-heading'));
  assert.ok(css.includes('grid-template-columns: 110px minmax(90px, 1fr) minmax(90px, 1fr) 90px 80px'));
  assert.ok(css.includes('grid-template-columns: 80px 90px minmax(90px, 1fr) minmax(90px, 1fr) 110px'));
  assert.ok(css.includes('grid-template-columns: 90px minmax(80px, 1fr) minmax(76px, 1fr) 76px 64px'));
  assert.ok(css.includes('.market-pane:first-child .orderbook-head,\n  html body[data-page="markets"] .market-pane:first-child .orderbook-row {\n    grid-template-columns: 76px minmax(60px, 1fr) minmax(68px, 1fr) minmax(68px, 1fr);'));
  assert.ok(css.includes('.market-pane:first-child .orderbook-head > :nth-child(1)'));
  assert.ok(css.includes('.market-pane:first-child .orderbook-head > :nth-child(4)'));
  assert.ok(css.includes('.market-pane:first-child .orderbook-head > :nth-child(5)'));

  const alignmentStart = css.indexOf('@media (min-width: 901px) {\n  html body[data-page="markets"] .market-pane:first-child .orderbook-head > *');
  const alignmentEnd = css.indexOf('@media (min-width: 1101px)', alignmentStart);
  const alignment = css.slice(alignmentStart, alignmentEnd);
  assert.ok(alignmentStart >= 0 && alignmentEnd > alignmentStart);
  assert.ok(alignment.includes('.market-pane:first-child .orderbook-head > *'));
  assert.ok(alignment.includes('.market-pane:first-child .orderbook-row > *'));
  assert.equal(alignment.includes(':last-child'), false);
  assert.ok(alignment.includes('text-align: right'));
  assert.ok(alignment.includes('justify-self: end'));
  assert.ok(alignment.includes('.market-pane:first-child > .rail-heading {'));
  assert.ok(alignment.includes('flex-direction: row-reverse'));
  assert.ok(alignment.includes('right: 0'));
  assert.ok(alignment.includes('left: auto'));
  assert.equal(alignment.includes('direction: rtl'), false);
  assert.equal(alignment.includes('.orderbook-row > .order-depth'), false);
});

test('mobile order books share natural columns without buy position overrides', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const stackedStart = css.indexOf('@media (max-width: 900px) {\n  .market-split {');
  const stackedEnd = css.indexOf('  .market-value-rail {', stackedStart);
  const stacked = css.slice(stackedStart, stackedEnd);
  const narrowStart = css.indexOf('@media (max-width: 700px) {', stackedEnd);
  const narrowEnd = css.indexOf('  .market-trade-head,', narrowStart);
  const narrow = css.slice(narrowStart, narrowEnd);
  const smallStart = css.indexOf('@media (max-width: 520px) {', narrowEnd);
  const smallEnd = css.indexOf('  .market-trade-head,', smallStart);
  const small = css.slice(smallStart, smallEnd);
  const sellTracks = 'grid-template-columns: 110px minmax(90px, 1fr) minmax(90px, 1fr) 90px 80px';
  const narrowTracks = 'grid-template-columns: 90px minmax(80px, 1fr) minmax(76px, 1fr) 76px 64px';
  const smallTracks = 'grid-template-columns: 76px minmax(60px, 1fr) minmax(68px, 1fr) minmax(68px, 1fr)';
  assert.ok(stackedStart >= 0 && stackedEnd > stackedStart);
  assert.ok(narrowStart >= 0 && narrowEnd > narrowStart);
  assert.ok(smallStart >= 0 && smallEnd > smallStart);
  assert.ok(stacked.includes(sellTracks));
  assert.equal(narrow.split(narrowTracks).length - 1, 2);
  assert.equal(small.split(smallTracks).length - 1, 2);
  assert.equal(stacked.includes('grid-column:'), false);
  assert.equal(narrow.includes('grid-column:'), false);
  assert.equal(small.includes('grid-column:'), false);
  assert.ok(small.includes('.orderbook-head > .order-depth-heading,\n  .orderbook-row > .order-depth {\n    display: none;'));

  const desktopStart = css.indexOf('@media (min-width: 901px) {\n  html body[data-page="markets"] .market-pane:first-child .orderbook-head > :nth-child(1)');
  const desktopEnd = css.indexOf('@media (max-width: 900px)', desktopStart);
  const desktop = css.slice(desktopStart, desktopEnd);
  assert.ok(desktopStart >= 0 && desktopEnd > desktopStart);
  for (const [child, column] of [['1', '5'], ['2', '4'], ['3', '3'], ['4', '2'], ['5', '1']]) {
    const placement = '.orderbook-head > :nth-child(' + child + '),\n'
      + '  html body[data-page="markets"] .market-pane:first-child .orderbook-row > :nth-child(' + child + ') {\n'
      + '    grid-column: ' + column + ';';
    assert.ok(desktop.includes(placement));
  }
});

test('sell order book reverses mirrored buy tracks and clears them on mobile', async () => {
  const { source } = await chartContext();
  const start = source.indexOf('function bindOrderbookAlignment');
  const end = source.indexOf('async function renderMarketDetail', start);
  const listeners = {};
  const mediaListeners = {};
  const media = {
    matches: true,
    addEventListener: (type, handler) => { mediaListeners[type] = handler; },
    removeEventListener: type => { delete mediaListeners[type]; }
  };
  const style = () => ({
    removeProperty(name) {
      const key = name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      delete this[key];
    }
  });
  const buy = { style: style() };
  const sell = { style: style() };
  const context = vm.createContext({
    app: { querySelectorAll: () => [buy, sell] },
    window: {
      innerWidth: 1920,
      matchMedia: () => media,
      CSS: { supports: () => true },
      addEventListener: (type, handler) => { listeners[type] = handler; },
      removeEventListener: type => { delete listeners[type]; }
    },
    getComputedStyle: () => ({
      gridTemplateColumns: '120px 150px 100px 90px 80px',
      columnGap: '12px',
      justifyContent: 'space-between'
    }),
    disposeOrderbookAlignment: null
  });
  vm.runInContext(source.slice(start, end), context);
  vm.runInContext('bindOrderbookAlignment()', context);
  assert.equal(sell.style.gridTemplateColumns, '80px 90px 100px 150px 120px');
  assert.equal(sell.style.columnGap, '12px');
  assert.equal(sell.style.justifyContent, 'space-between');
  assert.equal(buy.style.gridTemplateColumns, undefined);

  media.matches = false;
  listeners.resize();
  assert.equal(sell.style.gridTemplateColumns, undefined);
  assert.equal(sell.style.columnGap, undefined);
  assert.equal(sell.style.justifyContent, undefined);

  media.matches = true;
  listeners.resize();
  assert.equal(sell.style.gridTemplateColumns, '80px 90px 100px 150px 120px');
  vm.runInContext('disposeOrderbookAlignment?.()', context);
  assert.equal(listeners.resize, undefined);
  assert.equal(mediaListeners.change, undefined);
  assert.equal(sell.style.gridTemplateColumns, undefined);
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
