import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('NoFinex market feeds (42/USDT, 42/BTC) are server-side, cached, and normalized', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  assert.ok(config.includes("nofinexApiBase: process.env.NOFINEX_API_BASE || 'https://www.nofinex.com'"));
  assert.ok(server.includes("exchange: 'nofinex'"));
  assert.ok(server.includes("exchangeName: 'NoFinex'"));
  assert.ok(server.includes("tickerId: '42_USDT', currencyId: 710, currencyTradeId: 166, tradeUrl: 'https://www.nofinex.com/market/pair/42-USDT.html'"));
  assert.ok(server.includes("tickerId: '42_BTC', currencyId: 710, currencyTradeId: 30, tradeUrl: 'https://www.nofinex.com/market/pair/42-BTC.html'"));
  assert.ok(server.includes("nofinexPost('/Orders/history.html'"));
  assert.ok(server.includes("trade_add_time: '0'"));
  assert.ok(server.includes('row?.trade_time ?? row?.add_time'));
  assert.ok(server.includes("nofinexPost('/Orders/getOrdersss.html'"));
  assert.ok(server.includes("cached('market:nofinex:' + pair.tickerId"));
  assert.ok(server.includes('marketCapUsdt'));
});

test('AltQuick market feed (BTC_42) is server-side, cached, and normalized', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  assert.ok(config.includes("altquickApiBase: process.env.ALTQUICK_API_BASE || 'https://altquick.com'"));
  assert.ok(server.includes("exchange: 'altquick'"));
  assert.ok(server.includes("exchangeName: 'AltQuick'"));
  assert.ok(server.includes("market: 'BTC_42', tradeUrl: 'https://altquick.com/market/42-coin-bitcoin/'"));
  assert.ok(server.includes("altquickGet('/api/v1/ticker/24hr?market=' + pair.market)"));
  assert.ok(server.includes("altquickGet('/api/v1/trades?market=' + pair.market + '&limit=500')"));
  assert.ok(server.includes("altquickGet('/api/v1/depth?market=' + pair.market + '&limit=100')"));
  assert.ok(server.includes("cached('market:altquick:' + pair.tickerId"));
  assert.ok(server.includes('altquickMarketSummary(feed.pair)'));
});

test('PancakeSwap BSC feeds (42/WBNB, 42/BTCB) are server-side, cached, and normalized via DexScreener', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  assert.ok(config.includes("dexscreenerApiBase: process.env.DEXSCREENER_API_BASE || 'https://api.dexscreener.com'"));
  assert.ok(server.includes("exchange: 'pancakeswap'"));
  assert.ok(server.includes("exchangeName: 'PancakeSwap (BSC)'"));
  assert.ok(server.includes("PANCAKESWAP_BSC_TOKEN = '0x73CF73c2503154dE4Dc12067546AA9357DaDAFF2'"));
  assert.ok(server.includes("tickerId: '42_WBNB', quoteSymbol: 'WBNB'"));
  assert.ok(server.includes("tickerId: '42_BTCB', quoteSymbol: 'BTCB'"));
  assert.ok(server.includes("dexscreenerGet('/latest/dex/tokens/' + PANCAKESWAP_BSC_TOKEN)"));
  assert.ok(server.includes("cached('market:pancakeswap:' + pair.tickerId"));
  assert.ok(server.includes('pancakeswapMarketSummary(feed.pair)'));
});

test('Raydium Solana feed (42/WSOL pool) is server-side, cached, and normalized', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  assert.ok(config.includes("raydiumApiBase: process.env.RAYDIUM_API_BASE || 'https://api-v3.raydium.io'"));
  assert.ok(server.includes("exchange: 'raydium'"));
  assert.ok(server.includes("exchangeName: 'Raydium (Solana)'"));
  assert.ok(server.includes("RAYDIUM_POOL_42_WSOL = 'EeEBBN5WGr8JHPvNdxVUx2yXegh6GYyhyLNMzScRrfxL'"));
  assert.ok(server.includes("tickerId: '42_WSOL', poolId: RAYDIUM_POOL_42_WSOL"));
  assert.ok(server.includes("raydiumGet('/pools/info/ids?ids=' + poolId)"));
  assert.ok(server.includes("cached('market:raydium:' + pair.tickerId"));
  assert.ok(server.includes('raydiumMarketSummary(feed.pair)'));
  assert.ok(server.includes('const mintAIsQuote = String(pool?.mintA?.symbol || \'\').toUpperCase() === String(pair.quote || \'\').toUpperCase();'));
  assert.ok(server.includes('const orient = value => value > 0 ? (mintAIsQuote ? 1 / value : value) : null;'));
  assert.ok(server.includes('const high = orient(marketNumber(month.priceMax));'));
  assert.ok(server.includes('const low = orient(marketNumber(month.priceMin));'));
});

test('NoFinex ticker reports quote-denominated volume next to base volume', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('const quoteVolume = trades.reduce((sum, row) => sum + (row.price ?? 0) * (row.amount ?? 0), 0);'));
  assert.ok(server.includes('quoteVolume: quoteVolume > 0 ? quoteVolume : null'));
  assert.ok(server.includes('const quoteVolumeNative = volumeUsd > 0 && priceUsd > 0 && last > 0 ? (volumeUsd * last) / priceUsd : null;'));
  assert.ok(server.includes('quoteVolume: quoteVolumeNative !== null ? quoteVolumeNative : null,'));
});

test('XBTS feed (42_BTC pair) is server-side, cached, and normalized', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  assert.ok(config.includes("xbtsApiBase: process.env.XBTS_API_BASE || 'https://api.xbts.io'"));
  assert.ok(server.includes("exchange: 'xbts'"));
  assert.ok(server.includes("exchangeName: 'XBTS'"));
  assert.ok(server.includes("apiPair: '42_btc', tradeUrl: 'https://ex.xbts.io/market/XBTSX.42_XBTSX.BTC'"));
  assert.ok(server.includes("xbtsTickerBody(pair)"));
  assert.ok(server.includes("cached('market:xbts:' + pair.tickerId"));
  assert.ok(server.includes('xbtsMarketSummary(feed.pair)'));
});

test('XBTS is disabled by default and cannot poll or serve detail unless enabled', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  const env = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  assert.ok(config.includes("xbtsEnabled: boolEnv('XBTS_ENABLED', false)"));
  assert.ok(env.includes('XBTS_ENABLED=false'));
  const start = server.indexOf('const MARKET_FEEDS');
  const feedBlock = server.slice(start, server.indexOf('];', start));
  assert.ok(feedBlock.includes("...(config.markets.xbtsEnabled ? XBTS_PAIRS.map(pair => ({ exchange: 'xbts', pair })) : [])"));
  assert.ok(server.includes('return pair && config.markets.xbtsEnabled ? xbtsMarketDetail(pair) : null;'));
  for (const signature of [
    'async function xbtsGet(path) {',
    'async function xbtsTickerBody(pair) {',
    'function xbtsWsCall(nodeUrl, apiId, method, params, timeoutMs = 10000) {'
  ]) {
    const functionStart = server.indexOf(signature);
    const functionEnd = server.indexOf('\n}', functionStart);
    assert.ok(functionStart >= 0 && functionEnd > functionStart, signature);
    assert.ok(server.slice(functionStart, functionEnd).includes('if (!config.markets.xbtsEnabled) return'), signature);
  }
});

test('market feeds are ordered NoFinex, AltQuick, XBTS, PancakeSwap (BTCB then WBNB), Raydium', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = server.indexOf('const MARKET_FEEDS');
  const feedBlock = server.slice(start, server.indexOf('];', start));
  const order = ['NOFINEX_PAIRS', 'ALTQUICK_PAIRS', 'XBTS_PAIRS', 'PANCAKESWAP_PAIRS', 'RAYDIUM_PAIRS']
    .map(name => feedBlock.indexOf(name));
  assert.ok(order.every((pos, index) => pos >= 0 && (index === 0 || pos > order[index - 1])));
  const pairsStart = server.indexOf('const PANCAKESWAP_PAIRS');
  const pairsBlock = server.slice(pairsStart, server.indexOf('];', pairsStart));
  assert.ok(pairsBlock.indexOf("quote: 'BTCB'") >= 0 && pairsBlock.indexOf("quote: 'BTCB'") < pairsBlock.indexOf("quote: 'WBNB'"));
});

test('market browser and API routes are exposed', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

  assert.ok(server.includes("'/api/markets'"));
  assert.ok(server.includes("url.pathname.startsWith('/api/market/')"));
  assert.ok(server.includes("url.pathname === '/markets'"));
  assert.ok(server.includes("url.pathname.startsWith('/markets/')"));
  assert.ok(app.includes('async function renderMarkets()'));
  assert.ok(app.includes('async function renderMarketDetail'));
  assert.ok(html.includes('href="/markets"'));
});

test('market values remain explicitly external to 42-coin consensus', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(app.includes('not consensus data'));
  assert.ok(server.includes('42-coin Core UTXO-set total amount × '));
});




test('NoFinex detail route serves order book and trades for both 42 pairs', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(server.includes("url.pathname.startsWith('/api/market/')"));
  assert.ok(server.includes("exchangeId !== 'raydium' && exchangeId !== 'xbts'"));
  assert.ok(server.includes("return sendJson(res, 404, { error: 'Unknown market exchange.' });"));
  assert.ok(server.includes('marketDetailFor(exchangeId, parts[1], parts[2])'));
  assert.ok(server.includes('nofinexMarketDetail(pair)'));
  assert.ok(server.includes('altquickMarketDetail(pair)'));
  assert.ok(app.includes("async function renderMarketDetail(exchange = 'nofinex', base = '42', quote = 'USDT')"));
  assert.ok(app.includes("exchangeId !== 'raydium'"));
  assert.ok(app.includes("exchangeId === 'pancakeswap' ? 'PancakeSwap (BSC)'"));
  assert.ok(app.includes("exchangeId === 'raydium' ? 'Raydium (Solana)'"));
  assert.ok(app.includes("exchangeId === 'xbts' ? 'XBTS'"));
  assert.ok(app.includes("api('/api/market/' + exchangeId + '/' + encodeURIComponent(baseSymbol)"));
  assert.ok(app.includes("renderMarketDetail(parts[1], parts[2] || '42', parts[3] || 'USDT')"));
  assert.ok(app.includes("'API OFFLINE'"));
  assert.ok(app.includes("TRADE ON ' + esc(exchangeName.toUpperCase())"));
});


test('markets page exposes a cross-exchange reference and resilient Gatevia trade labels', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(server.includes("method: 'live exchange price'"));
  assert.ok(server.includes('marketCapUsdt'));
  assert.ok(server.includes('supplyYerb * priceUsdt'));
  assert.ok(app.includes("'AVG 42 USDT'"));
  assert.ok(app.includes("'MARKET CAP'"));
  assert.ok(app.includes("'reference price × Core supply'"));
  assert.ok(app.includes('<span>TIME</span>'));
  assert.equal(app.includes('TIME / ID'), false);
  assert.ok(app.includes("'#' + trade.id"));
  assert.ok(app.includes("'Order book unavailable.'"));
});


test('market detail URLs are served through the Explorer SPA shell', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(server.includes("url.pathname.startsWith('/markets/')"));
  assert.ok(server.includes("url.pathname.startsWith('/api/market/')"));
});


test('NoFinex order book and trades use the public orders/history endpoints', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(server.includes("nofinexPost('/Orders/getOrdersss.html', nofinexOrdersBody(pair, 'buy'))"));
  assert.ok(server.includes("nofinexPost('/Orders/history.html', nofinexHistoryBody(pair))"));
  assert.ok(server.includes('normalizeOrderSide(toLevels(buyBody)'));
  assert.ok(server.includes('normalizeTrades(nofinexRows(tradesBody))'));
});


test('market matrix exposes cached seven-day price sparklines', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(server.includes('MARKET_HISTORY_DAYS = 7'));
  assert.ok(server.includes("persistedMarketHistoryEntries('nofinex-' + pair.tickerId)"));
  assert.ok(server.includes("'Explorer snapshots'"));
  assert.ok(server.includes('history7d: await marketHistoryFor('));
  assert.ok(server.includes('marketSparkPoints'));
  assert.ok(server.includes('sparkPoints'));
  assert.ok(server.includes('sparkObservations'));
  assert.ok(app.includes('function marketSparkline('));
  assert.ok(app.includes('marketSparkline(history, market.quote, market.exchangeName, range)'));
  assert.ok(app.includes("'7d': '7D'"));
  assert.ok(css.includes('.market-sparkline'));
  assert.ok(css.includes('.sparkline-segment'));
});


test('seven-day market history reports coverage before showing a weekly change', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(server.includes('pricedDays'));
  assert.ok(server.includes('observedDays'));
  assert.ok(server.includes('completeWindow'));
  assert.ok(server.includes('const changePct = completeWindow'));
  assert.ok(app.includes("pricedDays + '/' + totalDays + 'D'"));
});


test('market history persists hourly snapshots in a hardened systemd state directory', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  const installer = await readFile(new URL('../scripts/install-fresh-server.sh', import.meta.url), 'utf8');

  assert.ok(server.includes('recordMarketHistorySnapshot'));
  assert.ok(server.includes("'reference-avg-usdt'"));
  assert.ok(server.includes("'Cross-exchange average 42 price in USDT (all feeds)'"));
  assert.ok(!server.includes("'nofinex-42-reference'"));
  assert.ok(server.includes('await recordMarketHistorySnapshot(markets, reference)'));
  assert.ok(server.includes('snapshotMarketHistoryFromFeeds'));
  assert.ok(server.includes('startMarketHistorySnapshots'));
  assert.ok(server.includes('persistedMarketHistoryEntries'));
  assert.ok(server.includes('MARKET_HISTORY_STORE_VERSION'));
  assert.ok(config.includes('MARKETS_HISTORY_FILE'));
  assert.ok(config.includes('MARKETS_HISTORY_SNAPSHOT_MS'));
  assert.ok(config.includes('MARKETS_HISTORY_RETENTION_DAYS'));
  assert.ok(config.includes("fs.mkdirSync(stateDir, { recursive: true, mode: 0o750 })"));
  assert.ok(config.includes("path.join(os.tmpdir(), '42-explorer-market-history.json')"));
  assert.ok(installer.includes('StateDirectory=42-explorer'));
  assert.ok(installer.includes('StateDirectoryMode=0750'));
});

test('market sparklines distinguish observed prices from carried values', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(app.includes('sparkline-segment'));
  assert.ok(app.includes('sparkline-observation'));
  assert.ok(app.includes("sparkObservations + ' OBS'"));
  assert.ok(css.includes('.sparkline-segment.carried'));
  assert.ok(css.includes('stroke-dasharray'));
  assert.ok(css.includes('.sparkline-observation'));
});


test('IPFS preview proxy accepts only bounded raster image responses', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(server.includes("const IPFS_PREVIEW_MAX_BYTES = 64 * 1024 * 1024"));
  assert.ok(server.includes("return 'image/png'"));
  assert.ok(server.includes("return 'image/jpeg'"));
  assert.ok(server.includes("return 'image/gif'"));
  assert.ok(server.includes("return 'image/webp'"));
  assert.ok(server.includes("return 'image/avif'"));
  assert.ok(server.includes("error: 'IPFS content does not contain a supported image preview.'"));
  assert.ok(server.includes('fetchIpfsPreviewResponse'));
  assert.ok(server.includes('config.ipfs.previewGateways'));
});


test('IPFS image preview resolves image files inside UnixFS directory listings', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(server.includes('IPFS_DIRECTORY_MAX_BYTES'));
  assert.ok(server.includes('IPFS_IMAGE_EXTENSIONS'));
  assert.ok(server.includes('ipfsDirectoryImagePath'));
  assert.ok(server.includes('fetchIpfsPreviewResponse'));
  assert.ok(server.includes("upstreamType.includes('text/html')"));
  assert.ok(server.includes("error: 'IPFS content does not contain a supported image preview.'"));
  assert.ok(server.includes("error: 'IPFS content does not contain a supported image preview.'"));
});


test('IPFS directory preview falls back to the gateway TAR representation', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(server.includes('IPFS_DIRECTORY_TAR_MAX_BYTES'));
  assert.ok(server.includes('ipfsTarFirstImage'));
  assert.ok(server.includes('fetchIpfsDirectoryTarImage'));
  assert.ok(server.includes("searchParams.set('format', format)"));
  assert.ok(server.includes("accept: 'application/x-tar,application/octet-stream"));
  assert.ok(server.includes("error: 'IPFS content does not contain a supported image preview.'"));
});


test('IPFS preview retries independent public gateways after rate limits or gateway errors', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  const env = await readFile(new URL('../.env.example', import.meta.url), 'utf8');

  assert.ok(config.includes('IPFS_PREVIEW_GATEWAYS'));
  assert.ok(config.includes('https://ipfs.io,https://ipfs.filebase.io,https://gateway.pinata.cloud'));
  assert.ok(server.includes('for (const gateway of config.ipfs.previewGateways)'));
  assert.ok(server.includes('All IPFS gateways failed; last HTTP'));
  assert.ok(server.includes("'x-ipfs-gateway': new URL(image.gateway).host"));
  assert.ok(env.includes('IPFS_PREVIEW_GATEWAYS=https://ipfs.io,https://ipfs.filebase.io,https://gateway.pinata.cloud'));
});


test('market sparklines use real intraday observations while seven-day coverage builds', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(server.includes('function marketSparkPoints('));
  assert.ok(server.includes('maxPoints = 72'));
  assert.ok(server.includes('windowStart: window.start'));
  assert.ok(server.includes('windowEnd: window.now'));
  assert.ok(app.includes('sparkPoints.length ? sparkPoints : dailyPoints'));
  assert.ok(app.includes('(point.timestamp - windowStart) / (windowEnd - windowStart)'));
  assert.ok(app.includes('BUILDING HISTORY'));
  assert.ok(app.includes('function referencePriceFormatter(low, high)'));
  assert.ok(app.includes('const formatPoint = referencePriceFormatter(low, high);'));
  assert.ok(app.includes('esc(formatPoint(high - ratio * (high - low)))'));
  // Point metadata lives on the dot elements (no separate picker select anymore).
  assert.ok(app.includes('price: formatPoint(point.price) + \' USDT\''));
  assert.ok(app.includes("'\" data-date=\"' + esc(meta.date) + '\" data-price=\"' + esc(meta.price)"));
  assert.ok(!app.includes('class="reference-inspector"'));
});

test('market overview uses larger readable typography without returning to oversized rows', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(app.includes('<div class="market-page">'));
  assert.ok(css.includes('.market-page .telemetry-cell > span'));
  assert.ok(css.includes('font-size: 9px'));
  assert.ok(css.includes('.market-page .market-matrix-row'));
  assert.ok(css.includes('min-height: 56px'));
  assert.ok(css.includes('.market-pair-link'));
  assert.ok(css.includes('font-size: 16px'));
});


test('market matrix pair links use the blue accent', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const pair = css.match(/^\.market-pair-link\s*\{[^}]*\}/m)?.[0] || '';
  assert.ok(pair.includes('color: var(--holo-blue)'));
  assert.ok(!pair.includes('color: var(--text)'));
});

test('market matrix uses equal flexible tracks and aligned spark and trade cells', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const row = css.match(/^\.market-matrix-row\s*\{[^}]*\}/m)?.[0] || '';
  const trade = css.match(/^\.market-trade-link\s*\{[^}]*\}/m)?.[0] || '';
  assert.ok(row.includes('grid-template-columns: repeat(11, minmax(0, 1fr))'));
  assert.ok(!row.includes('justify-content: space-between'));
  assert.ok(css.includes('grid-template-columns: repeat(10, minmax(0, 1fr))'));
  assert.ok(css.includes('grid-template-columns: repeat(6, minmax(0, 1fr))'));
  assert.ok(css.includes('.market-spark-slot { display: block; grid-column: span 2; min-width: 0; }'));
  assert.ok(css.includes(':not(.market-spark-slot)'));
  assert.ok(!css.includes('.market-spark-slot { display: contents; }'));
  assert.ok(css.includes('.market-matrix-row > * { min-width: 0; }'));
  assert.ok(trade.includes('justify-self: start'));
  assert.ok(!trade.includes('justify-self: end'));
});

test('desktop market matrix narrows the sparkline and shares columns through subgrid', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = css.lastIndexOf('@media (min-width: 1101px)');
  const segment = css.slice(start);
  assert.ok(start >= 0);
  assert.ok(segment.includes('grid-template-columns: repeat(8, auto) 160px auto'));
  assert.ok(segment.includes('.market-matrix-row .market-spark-slot'));
  assert.ok(segment.includes('grid-column: auto'));
  assert.ok(segment.includes('width: 160px'));
  assert.ok(segment.includes('grid-template-columns: minmax(0, 1fr) 88px'));
  assert.ok(segment.includes('@supports (grid-template-columns: subgrid)'));
  assert.ok(segment.includes('grid-template-columns: subgrid'));
  assert.ok(segment.includes('grid-column: 1 / -1'));
  assert.ok(segment.includes('column-gap: 8px'));
  assert.ok(segment.includes('justify-content: space-between'));
  assert.ok(css.includes('html[data-layout-theme="new"] .market-matrix-row .market-spark-slot { grid-column: 1 / -1; }'));
});

test('market matrix wraps a trailing exchange suffix onto a new line', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function marketExchangeNameHtml');
  const end = app.indexOf('function marketValuationCell', start);
  const vm = await import('node:vm');
  const context = vm.createContext({ esc: value => String(value) });
  vm.runInContext(app.slice(start, end), context);
  assert.equal(context.marketExchangeNameHtml('PancakeSwap (BSC)'), 'PancakeSwap<br>(BSC)');
  assert.equal(context.marketExchangeNameHtml('Raydium (Solana)'), 'Raydium<br>(Solana)');
  assert.equal(context.marketExchangeNameHtml('AltQuick'), 'AltQuick');
  assert.ok(app.includes('marketExchangeNameHtml(market.exchangeName)'));
});

test('market matrix exchange name is plain text while pair and trade links remain', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('async function renderMarkets()');
  const end = app.indexOf('function bindMarketSparklines', start);
  const segment = app.slice(start, end);
  assert.ok(segment.includes('<span class="market-exchange">'));
  assert.ok(!segment.includes('<a class="market-exchange'));
  assert.ok(segment.includes('<a class="market-pair-link"'));
  assert.ok(segment.includes('<a class="market-trade-link"'));
});

test('navigation is consolidated in the primary header', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('aria-label="Primary navigation"'));
  assert.ok(!html.includes('class="mast-subtitle mast-nav"'));
  for (const section of ['blocks', 'transactions', 'richlist', 'markets', 'node-map']) {
    assert.ok(html.includes('href="/' + section + '"'));
  }
  // Addresses lookup still works via direct links, but is no longer a header tab.
  assert.ok(!html.includes('href="/addresses"'));
  assert.ok(!html.includes('href="/assets"'));
  assert.ok(!html.includes('href="/smartnodes"'));
});

test('recent transaction index is decoded directly from recent blocks', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(server.includes('async function recentTransactions('));
  assert.ok(server.includes('const blocks = await getBlocksVerbose2(hashes);'));
  assert.ok(server.includes("url.pathname === '/api/transactions'"));
  assert.ok(server.includes("url.pathname === '/transactions'"));
  assert.ok(app.includes('async function renderTransactions()'));
  assert.ok(app.includes("api('/api/transactions?limit=200&blocks=100')"));
  assert.ok(app.includes("parts[0] === 'transactions'"));
});

test('blocks and address index routes are served through the Explorer shell', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(server.includes("url.pathname === '/blocks'"));
  assert.ok(server.includes("url.pathname === '/addresses'"));
  assert.ok(app.includes("parts[0] === 'blocks'"));
  assert.ok(app.includes("parts[0] === 'addresses'"));
  assert.ok(app.includes('async function renderAddresses()'));
  assert.ok(app.includes("result.type !== 'address'"));
});


test('NoFinex lists both 42 pairs and degrades to a trade link when the API is offline', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(server.includes("exchange: 'nofinex'"));
  assert.ok(server.includes("pair: pair.base + '/' + pair.quote"));
  assert.ok(server.includes("tradeUrl: 'https://www.nofinex.com/market/pair/42-USDT.html'"));
  assert.ok(server.includes("tradeUrl: 'https://www.nofinex.com/market/pair/42-BTC.html'"));
  assert.ok(server.includes("available: false"));
  assert.ok(server.includes("status: 'external-live-market'"));
  assert.ok(server.includes('marketListingFor(MARKET_FEEDS[index])'));
  assert.ok(app.includes("'TRADE LINK'"));
});


test('every listed exchange exposes an explicit external trade link', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(app.includes('class="market-trade-link"'));
  assert.ok(app.includes("' + esc(market.tradeUrl) + '"));
  assert.ok(app.includes('target="_blank" rel="noopener noreferrer">TRADE ↗</a>'));
  assert.ok(server.includes("tradeUrl: 'https://www.nofinex.com/market/pair/42-USDT.html'"));
  assert.ok(server.includes("tradeUrl: 'https://www.nofinex.com/market/pair/42-BTC.html'"));
});


test('New transaction index uses larger readable typography', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(css.includes('New layout — transaction index readability'));
  assert.ok(css.includes('html[data-layout-theme="new"] .transactions-page .recent-tx-id'));
  assert.ok(css.includes('font-size: 12px'));
  assert.ok(css.includes('html[data-layout-theme="new"] .transactions-page .recent-tx-row b'));
  assert.ok(css.includes('font-size: 13px'));
  assert.ok(css.includes('html[data-layout-theme="new"] .transactions-page .telemetry-cell > span'));
  assert.ok(css.includes('font-size: 10px'));
  assert.ok(css.includes('min-height: 58px'));
});

test('NoFinex is the only configured exchange and its API base is configurable', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  const env = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  for (const gone of ['nestex', 'gatevia', 'spotex', 'neoxex', 'filodex', 'finexbox']) {
    assert.ok(!server.toLowerCase().includes(gone), gone + ' still referenced in server.js');
  }
  assert.ok(config.includes('NOFINEX_API_BASE'));
  assert.ok(env.includes('NOFINEX_API_BASE=https://www.nofinex.com'));
  assert.ok(server.includes("market: '/api/v1/market/nofinex/42/USDT'"));
});

test('market reference marketcap uses the Core UTXO-set supply', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('async function coreSupplyYerb()'));
  assert.ok(server.includes("cached('core-supply-yerb', 60000, () => supplyData())"));
  assert.ok(server.includes('valuation: { ...(market.valuation || {}), supplyYerb }'));
});

test('reference average converts BTC-quoted pairs through the BTC/USDT rate and tooltips use the real quote', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(config.includes("coingeckoApiBase: process.env.COINGECKO_API_BASE || 'https://api.coingecko.com/api/v3'"));
  assert.ok(server.includes("const BTC_QUOTED = new Set(['BTC', 'BTCB']);"));
  assert.ok(server.includes("marketReferenceSummary(marketRows, rates)"));
  assert.ok(server.includes("const priceUsdt = last * rate;"));
  assert.ok(server.includes('function impliedBtcUsdt(markets)'));
  assert.ok(server.includes('async function resolveBtcUsdtWithSource(markets)'));
  assert.ok(server.includes("if (coingecko) return { rate: coingecko, source: 'coingecko' };"));
  assert.ok(server.includes("if (dexscreener) return { rate: dexscreener, source: 'dexscreener' };"));
  assert.ok(server.includes("return implied ? { rate: implied, source: 'implied' } : { rate: null, source: null };"));
  assert.ok(server.includes('return (await resolveBtcUsdtWithSource(markets)).rate;'));
  assert.ok(server.includes('usdtPrice / price'));
  assert.ok(app.includes("' ' + esc(quote) + ' / 42</span>'"));
  assert.ok(app.includes("quote !== 'USDT'"));
});

test('BTC/USDT rate falls back to DexScreener search before the implied 42-pair rate and tooltips name the source', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(server.includes('async function dexscreenerBtcUsdt()'));
  assert.ok(server.includes("dexscreenerTopPairUsdt('BTC/USDT', new Set(['BTC', 'BTCB', 'WBTC']), 'market:btc-usdt-dexscreener')"));
  assert.ok(server.includes("'/latest/dex/search?q=' + encodeURIComponent(searchQuery)"));
  assert.ok(server.includes('cached(cacheKey, 60000'));
  assert.ok(server.includes("new Set(['USDT', 'USDC'])"));
  assert.ok(server.includes('marketReferenceSummary(rows, await resolveQuoteRates(summaries))'));
  assert.ok(server.includes('bnbUsdtSource: rates.bnbUsdtSource || null,'));
  assert.ok(server.includes('ticker.quoteUsdtSource = quoteRateSource;'));
  assert.ok(app.includes("const BTC_RATE_SOURCES = { coingecko: 'CoinGecko', dexscreener: 'DexScreener', implied: 'derived from 42 pairs' };"));
  assert.ok(app.includes("' (' + esc(via) + ')' : '')"));
  assert.ok(app.includes("' USDT (via ' + esc(BTC_RATE_SOURCES[source] || source)"));
});

test('reference exposes cross-exchange 24h low/high in USDT across all converted sources', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(server.includes('highUsdt: highNative > 0 ? highNative * rate : priceUsdt,'));
  assert.ok(server.includes('lowUsdt: lowNative > 0 ? lowNative * rate : priceUsdt'));
  assert.ok(server.includes('const high24hUsdt = highs24h.length ? Math.max(...highs24h) : highUsdt;'));
  assert.ok(server.includes('const low24hUsdt = lows24h.length ? Math.min(...lows24h) : lowUsdt;'));
  assert.ok(server.includes('high24hUsdt,\n    low24hUsdt,') || server.includes('low24hUsdt,\n    high24hUsdt,'));
  assert.ok(app.includes("{ label: 'LOW 24H', value: marketPrice(reference.low24hUsdt ?? reference.lowUsdt), note: 'cross-exchange' },"));
  assert.ok(app.includes("{ label: 'HIGH 24H', value: marketPrice(reference.high24hUsdt ?? reference.highUsdt), note: 'cross-exchange' },"));
});

test('WBNB quotes convert through the BNB/USDT rate, not the BTC rate', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(server.includes("const BNB_QUOTED = new Set(['BNB', 'WBNB']);"));
  assert.ok(server.includes('async function dexscreenerBnbUsdt()'));
  assert.ok(server.includes("dexscreenerTopPairUsdt('BNB/USDT', new Set(['BNB', 'WBNB']), 'market:bnb-usdt-dexscreener')"));
  assert.ok(server.includes('async function resolveQuoteRates(markets)'));
  assert.ok(server.includes('function quoteUsdtRate(quote, rates)'));
  assert.ok(server.includes("if (BNB_QUOTED.has(normalized)) return { rate: rates?.bnbUsdt || null, source: rates?.bnbUsdtSource || null };"));
  assert.ok(server.includes("conversion: quote === 'USDT' ? 'direct' : BTC_QUOTED.has(quote) ? 'btc' : BNB_QUOTED.has(quote) ? 'bnb' : 'sol',"));
  assert.ok(app.includes("quoteRateLine('BTC/USDT rate', reference.btcUsdt, reference.btcUsdtSource)"));
  assert.ok(app.includes("quoteRateLine('BNB/USDT rate', reference.bnbUsdt, reference.bnbUsdtSource)"));
  assert.ok(server.includes("const SOL_QUOTED = new Set(['SOL', 'WSOL']);"));
  assert.ok(server.includes("dexscreenerTopPairUsdt('SOL/USDT', new Set(['SOL', 'WSOL']), 'market:sol-usdt-dexscreener')"));
  assert.ok(server.includes("if (SOL_QUOTED.has(normalized)) return { rate: rates?.solUsdt || null, source: rates?.solUsdtSource || null };"));
  assert.ok(server.includes("BNB_QUOTED.has(quote) ? 'bnb' : 'sol'"));
  assert.ok(server.includes('solUsdtSource: rates.solUsdtSource || null,'));
  assert.ok(app.includes("quoteRateLine('SOL/USDT rate', reference.solUsdt, reference.solUsdtSource)"));
  assert.ok(app.includes("'<span><small>MARKET CAP</small>'"));
  assert.ok(!app.includes('<small>VALUATION</small>'));
  assert.ok(app.includes('ticker.quoteUsdtSource'));
});

test('NoFinex failures are logged at most once per five minutes per pair', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('const nofinexFailureLog = new Map();'));
  assert.ok(server.includes('now - lastLogged > 300000'));
});

test('markets page shows only online exchanges and offline feeds are rechecked every 5 minutes', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(app.includes("allMarkets.filter(market => market.available !== false)"));
  assert.ok(app.includes('rechecked every 5 min'));
  assert.ok(server.includes('const OFFLINE_FEED_CACHE_MS = 300000;'));
  assert.ok(server.includes('marketSummaryForCached(feed)'));
});


test('market history snapshots are stored per trading pair key (exchange-tickerId), matching readers', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes("baseExchange + '-' + String(market.tickerId || market.pair)"));
  assert.ok(server.includes("function marketStoreKey(market)"));
});


test('XBTS ticker tries public.xbts.io first, legacy api.xbts.io fallback, 8h cache', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes("'https://public.xbts.io/ticker/' + pair.apiPair"));
  assert.ok(server.includes("cached('market:xbts:' + pair.tickerId, 28800000,"));
});


test('/api/market/<exchange>/<base>/<quote> detail is enriched and exposes supported history ranges', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('function enrichMarketRow(market, reference, rates)'));
  assert.ok(server.includes('marketRows.map(market => enrichMarketRow(market, reference, rates))'));
  assert.ok(server.includes('const history7d = await marketHistoryFor(detail, detail.ticker?.last);'));
  assert.ok(server.includes('const DETAIL_CHART_EXCHANGES = new Set([\'altquick\', \'nofinex\', \'pancakeswap\', \'raydium\', \'xbts\']);'));
  assert.ok(server.includes('DETAIL_CHART_EXCHANGES.has(exchangeId)'));
  assert.ok(server.includes('await marketHistoryRanges(enriched)'));
});


test('PancakeSwap detail loads recent trades from BSC Swap logs via public RPC', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const config = await readFile(new URL('../src/config.js', import.meta.url), 'utf8');
  assert.ok(config.includes("bscRpcBase: process.env.BSC_RPC_BASE || 'https://bsc.publicnode.com'"));
  assert.ok(server.includes('pancakeswapTradesFromLogs'));
  assert.ok(server.includes("topics: [PANCAKE_SWAP_TOPIC]"));
  assert.ok(server.includes('return { ...summary, ticker, orderbook: null, trades, tradesStatus };'));
});


test('XBTS detail loads trade stream via BitShares websocket get_trade_history (best-effort)', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('get_trade_history'));
  assert.ok(server.includes('lookup_asset_symbols'));
  assert.ok(server.includes("xbtsGet('/api/history/market/' + pair.apiPair + '/24/hours')"));
  assert.ok(server.includes('await xbtsTradesViaWs(pair)'));
});
