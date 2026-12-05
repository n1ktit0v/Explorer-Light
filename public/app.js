const app = document.querySelector('#app');
const notice = document.querySelector('#notice');
const rpcState = document.querySelector('#rpc-state');
const searchForm = document.querySelector('#search-form');
const searchInput = document.querySelector('#search-input');

function layoutTheme() {
  return document.documentElement.dataset.layoutTheme === 'original'
    ? 'original'
    : 'new';
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

const pageApiPaths = new Set();
let refreshResponses = null;
let pageGeneration = 0;
let disposeMap = null;
let mapSvgPromise = null;

async function api(path) {
  if (!path.startsWith('/api/search')) pageApiPaths.add(path);
  if (refreshResponses?.has(path)) return refreshResponses.get(path);
  return requestPageData(path);
}

async function requestPageData(path) {
  const response = await fetch(path, { headers: { accept: 'application/json' } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Request failed with HTTP ' + response.status + '.');
  }
  return data;
}

function setRpcState(state, label) {
  if (!rpcState) return;
  rpcState.className = 'rpc-state ' + state;
  rpcState.innerHTML =
    '<span class="rpc-dot" aria-hidden="true"></span>' +
    '<span>' + esc(label) + '</span>';
}

function showNotice(message, kind = 'info') {
  notice.className = 'notice ' + kind;
  notice.textContent = message;
}

function clearNotice() {
  notice.className = 'notice hidden';
  notice.textContent = '';
}

function compactHash(value) {
  if (!value) return '—';
  return value.slice(0, 12) + '…' + value.slice(-10);
}

function number(value, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });
}

function marketPrice(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const numeric = Number(value);
  if (numeric === 0) return '0';
  return numeric.toLocaleString(undefined, {
    minimumFractionDigits: numeric < 0.01 ? 8 : 2,
    maximumFractionDigits: numeric < 0.0001 ? 12 : (numeric < 1 ? 8 : 4)
  });
}

function marketMoney(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const numeric = Number(value);
  return numeric.toLocaleString(undefined, {
    minimumFractionDigits: numeric < 1 ? 4 : 2,
    maximumFractionDigits: numeric < 1 ? 8 : 2
  });
}

function marketPercent(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const numeric = Number(value);
  return (numeric > 0 ? '+' : '') + numeric.toFixed(2) + '%';
}

function marketTime(value) {
  if (!value || !Number.isFinite(Number(value))) return '—';
  const numeric = Number(value);
  const epochMs = numeric > 100000000000 ? numeric : numeric * 1000;
  return new Date(epochMs).toLocaleString();
}

function marketSparkline(history, fallbackQuote = '', exchangeName = '', range = '7d') {
  const rangeLabel = { '24h': '24H', '7d': '7D', '30d': '30D' }[range];
  const sparkPoints = Array.isArray(history?.sparkPoints) ? history.sparkPoints : [];
  const dailyPoints = Array.isArray(history?.points) ? history.points : [];
  const rawPoints = sparkPoints.length ? sparkPoints : dailyPoints;
  const windowStart = Number(history?.windowStart);
  const windowEnd = Number(history?.windowEnd);
  const useTimeScale = Number.isFinite(windowStart)
    && Number.isFinite(windowEnd)
    && windowEnd > windowStart;

  const plotted = rawPoints
    .map((point, index) => ({
      index,
      timestamp: Number(point?.timestamp),
      price: Number(point?.price),
      observed: point?.observed === true,
      conversion: point?.sources?.[0] ? averageSourcePrices(point.sources[0]).conversion : ''
    }))
    .filter((point) => Number.isFinite(point.price) && point.price > 0);

  const quote = history?.quote || fallbackQuote || '';
  const change = Number(history?.changePct);
  const hasChange = history?.changePct !== null
    && history?.changePct !== undefined
    && Number.isFinite(change);
  const pricedDays = Number(history?.pricedDays || 0);
  const observedDays = Number(history?.observedDays || 0);
  const sparkObservations = Number(history?.sparkObservations || plotted.length || 0);
  const totalDays = Number(history?.days || 7);
  const completeWindow = history?.completeWindow === true;
  const changeClass = hasChange
    ? (change > 0 ? 'market-up' : (change < 0 ? 'market-down' : ''))
    : '';

  if (!plotted.length) {
    return '<span class="market-sparkline market-sparkline-empty">' +
      '<small>' + rangeLabel + ' · ' + esc(quote) + '</small>' +
      '<span class="sparkline-placeholder">BUILDING HISTORY</span>' +
      '<em>' + esc((range === '7d' ? pricedDays + '/' + totalDays + 'D · ' : '') + sparkObservations + ' OBS') + '</em>' +
    '</span>';
  }

  const width = 180;
  const height = 32;
  const pad = 2;
  const prices = plotted.map((point) => point.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min;
  const denominator = Math.max(1, rawPoints.length - 1);
  const coords = plotted.map((point) => {
    const timeRatio = useTimeScale && Number.isFinite(point.timestamp)
      ? Math.max(0, Math.min(1, (point.timestamp - windowStart) / (windowEnd - windowStart)))
      : (point.index / denominator);
    const x = pad + (timeRatio * (width - (pad * 2)));
    const y = span === 0
      ? height / 2
      : pad + (((max - point.price) / span) * (height - (pad * 2)));
    return {
      ...point,
      x: x.toFixed(2),
      y: y.toFixed(2)
    };
  });

  const segments = coords.slice(1).map((point, index) => {
    const previous = coords[index];
    const segmentClass = point.observed ? 'observed' : 'carried';
    return '<line class="sparkline-segment ' + segmentClass + '" '
      + 'x1="' + previous.x + '" y1="' + previous.y + '" '
      + 'x2="' + point.x + '" y2="' + point.y + '"></line>';
  }).join('');

  const observations = coords
    .filter(point => point.observed && Number.isFinite(point.timestamp) && Math.abs(point.timestamp) <= 8640000000000)
    .map(point => '<circle class="sparkline-observation" cx="' + point.x + '" cy="' + point.y + '" r="1.7"' +
      ' data-conversion="' + esc(point.conversion || '') + '" data-price="' + esc(marketPrice(point.price) + ' ' + quote) + '"' +
      ' data-date="' + esc(new Date(point.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC') + '"/>')
    .join('');

  const rangeTitle = rangeLabel + ' ' + quote + ' range: '
    + marketPrice(min) + ' to ' + marketPrice(max);
  const coverageLabel = range !== '7d' ? sparkObservations + ' OBS' : (
    hasChange
      ? marketPercent(change)
      : (completeWindow ? '—' : pricedDays + '/' + totalDays + 'D')
  ) + ' · ' + sparkObservations + ' OBS';

  return '<span class="market-sparkline ' + changeClass + '" data-spark-exchange="' + esc(exchangeName) + '">' +
    '<small>' + rangeLabel + ' · ' + esc(quote) + '</small>' +
    '<svg viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="none" role="img" aria-label="' + esc(rangeTitle) + '">' +
      '<title>' + esc(rangeTitle) + '</title>' +
      '<line class="sparkline-guide" x1="0" y1="' + (height / 2) + '" x2="' + width + '" y2="' + (height / 2) + '"></line>' +
      segments +
      observations +
    '</svg>' +
    '<em>' + esc(coverageLabel) + '</em>' +
    '<span class="reference-tooltip sparkline-tooltip" hidden aria-hidden="true"><strong></strong><small></small><span></span></span>' +
  '</span>';
}

function hashRate(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  let numeric = Number(value);
  const units = ['H/s', 'KH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s'];
  let unit = 0;
  while (Math.abs(numeric) >= 1000 && unit < units.length - 1) {
    numeric /= 1000;
    unit += 1;
  }
  return numeric.toLocaleString(undefined, {
    minimumFractionDigits: numeric < 100 ? 2 : 0,
    maximumFractionDigits: numeric < 10 ? 3 : 2
  }) + ' ' + units[unit];
}

function bytes(value) {
  if (!Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KiB';
  return (n / 1024 / 1024).toFixed(1) + ' MiB';
}

function timeAgo(epoch) {
  if (!epoch) return '—';
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - Number(epoch)));
  if (seconds < 60) return seconds + 's ago';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
  return Math.floor(seconds / 86400) + 'd ago';
}

function isoTime(epoch) {
  if (!epoch) return '—';
  return new Date(Number(epoch) * 1000).toLocaleString();
}

function hashLink(type, value, label = null) {
  if (!value) return '—';
  return '<a class="mono" href="/' + type + '/' + encodeURIComponent(value) + '">' +
    esc(label || compactHash(value)) +
    '</a>';
}

function metricCard(index, label, value, foot = '') {
  return '<article class="metric-card" data-index="' + esc(index) + '">' +
    '<span>' + esc(label) + '</span>' +
    '<strong>' + esc(value) + '</strong>' +
    '<small>' + esc(foot) + '</small>' +
    '</article>';
}

function scaleLevel(value, max) {
  const numeric = Number(value || 0);
  const ceiling = Math.max(0, Number(max || 0));
  if (!ceiling || numeric <= 0) return 1;
  return Math.max(1, Math.min(10, Math.ceil((numeric / ceiling) * 10)));
}

function visualFact(label, value, note = '') {
  return '<article class="visual-fact">' +
    '<span>' + esc(label) + '</span>' +
    '<strong>' + esc(value) + '</strong>' +
    (note ? '<small>' + esc(note) + '</small>' : '') +
    '</article>';
}

function recordHero(kicker, title, value, kind, actions = '') {
  return '<section class="detail-hero record-hero">' +
    '<div class="record-hero-copy">' +
      '<div class="detail-kicker">' + esc(kicker) + '</div>' +
      '<h2>' + esc(title) + '</h2>' +
      '<div class="detail-hash">' + esc(value) + '</div>' +
      (actions ? '<div class="detail-actions">' + actions + '</div>' : '') +
    '</div>' +
    '<div class="record-symbol" aria-hidden="true"><span>' + esc(kind) + '</span></div>' +
  '</section>';
}

function addressIdentity(address, label = '42-COIN ADDRESS') {
  return '<section class="address-identity">' +
    '<span>' + esc(label) + '</span>' +
    '<code>' + esc(address) + '</code>' +
    '<a href="/address/' + encodeURIComponent(address) + '">OPEN ADDRESS ↗</a>' +
  '</section>';
}

function telemetryRail(items) {
  return '<section class="telemetry-rail">' + items.map((item) =>
    '<div class="telemetry-cell">' +
      '<span>' + esc(item.label) + '</span>' +
      '<strong>' + (item.renderValue ? item.renderValue() : esc(item.value)) + '</strong>' +
      (item.note ? '<small>' + esc(item.note) + '</small>' : '') +
    '</div>'
  ).join('') + '</section>';
}

function ledgerHeader(kind, title, identity, actions = '', note = '') {
  return '<section class="ledger-header">' +
    '<div class="ledger-kind"><span class="ledger-dot"></span>' + esc(kind) + '</div>' +
    '<div class="ledger-title-row">' +
      '<h2>' + esc(title) + '</h2>' +
      (actions ? '<div class="ledger-actions">' + actions + '</div>' : '') +
    '</div>' +
    '<code class="ledger-identity">' + esc(identity) + '</code>' +
    (note ? '<p class="ledger-note">' + esc(note) + '</p>' : '') +
  '</section>';
}

function railHeading(eyebrow, title, meta = '') {
  return '<div class="rail-heading">' +
    '<div><span>' + esc(eyebrow) + '</span><h3>' + esc(title) + '</h3></div>' +
    (meta ? '<small>' + esc(meta) + '</small>' : '') +
  '</div>';
}

function panelHeading(index, eyebrow, title, meta = '') {
  return '<div class="panel-head">' +
    '<div class="panel-title">' +
      '<span class="panel-index">' + esc(index) + '</span>' +
      '<div><p class="eyebrow">' + esc(eyebrow) + '</p><h2>' + esc(title) + '</h2></div>' +
    '</div>' +
    (meta ? '<span class="panel-meta">' + esc(meta) + '</span>' : '') +
    '</div>';
}

function renderLoading(label) {
  if (refreshResponses) return;
  app.innerHTML =
    '<section class="loading-card">' +
      '<span class="loading-scan" aria-hidden="true"></span>' +
      '<span>' + esc(label) + '</span>' +
    '</section>';
}

function referencePriceChart(history, fourExchangeHistory, range) {
  const label = { "24h": "24-hour", "7d": "7-day", "30d": "30-day" }[range];
  const observed = data => (data?.sparkPoints || [])
    .filter(point => point.observed && Number.isFinite(point.price));
  const mainPoints = observed(history).map(point => ({ ...point, exchangeCount: 5 }));
  const firstMain = mainPoints.length ? Math.min(...mainPoints.map(point => point.timestamp)) : Infinity;
  const earlierPoints = observed(fourExchangeHistory)
    .filter(point => point.timestamp < firstMain)
    .map(point => ({ ...point, exchangeCount: 4 }));
  const series = [{
    name: 'AVG 42 USDT',
    css: 'reference-five',
    points: [...earlierPoints, ...mainPoints].sort((a, b) => a.timestamp - b.timestamp)
  }];
  const title = railHeading('REFERENCE HISTORY', label + ' average 42 price', 'USDT');
  const legend = earlierPoints.length
    ? '<p class="reference-chart-legend">Five exchanges · earlier points use four exchanges; Gatevia converted to USDT</p>'
    : '';
  const prices = series.flatMap(line => line.points.map(point => point.price));
  if (!prices.length) return '<section class="ledger-section">' + title + legend +
    '<p class="ledger-empty">Building history</p></section>';
  const low = Math.min(...prices), high = Math.max(...prices);
  const span = Math.max(1, history.windowEnd - history.windowStart);
  const dateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC', ...(range === '24h' ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}) });
  const axes = [0, .5, 1].map(ratio => {
    const y = 16 + ratio * 130;
    return '<line class="reference-grid" x1="104" x2="740" y1="' + y + '" y2="' + y + '"/>' +
      (high === low && ratio !== .5 ? '' : '<text x="97" y="' + (y + 4) + '" text-anchor="end">' +
        esc(marketPrice(high - ratio * (high - low))) + '</text>');
  }).join('') + [0, .5, 1].map(ratio =>
    '<text x="' + (104 + 636 * ratio) + '" y="169" text-anchor="' + (ratio === 0 ? 'start' : ratio === 1 ? 'end' : 'middle') + '">' +
      esc(dateLabel.format(new Date((history.windowStart + ratio * span) * 1000))) + '</text>').join('');
  const pointKey = (line, point) => line.css + ':' + point.timestamp + ':' + point.price;
  const options = series.flatMap(line => [...line.points].reverse().map(point => {
    const sources = point.sources?.length
      ? point.sources.flatMap(source => {
        const { price, conversion } = averageSourcePrices(source);
        return conversion ? [source.exchangeName + ': ' + price, conversion] : [source.exchangeName + ': ' + price];
      })
      : ['Per-exchange prices unavailable for this point.', 'NestEx, Gatevia, NeoxEX, FiloDex' +
        (point.exchangeCount === 5 ? ', SpotEx' : '')];
    const time = new Date(point.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    return '<option value="' + esc(pointKey(line, point)) + '" data-sources="' + esc(sources.join('\n')) +
      '" data-date="' + esc(time) + '" data-price="' + esc(marketPrice(point.price) + ' USDT') + '">' +
      esc(time + ' · ' + marketPrice(point.price) + ' USDT · ' + point.exchangeCount + ' exchanges') + '</option>';
  })).join('');
  const plotted = [...series].reverse().map(line => {
    const coords = line.points.map(point => ({
      x: 104 + 636 * (point.timestamp - history.windowStart) / span,
      y: high === low ? 81 : 16 + 130 * (high - point.price) / (high - low),
      point
    }));
    const segments = coords.map(({ x, y, point }, i) => {
      const prev = coords[i - 1];
      if (!prev || point.timestamp - prev.point.timestamp > 90000) return '';
      return '<line x1="' + prev.x + '" y1="' + prev.y + '" x2="' + x + '" y2="' + y +
        '" stroke="currentColor" stroke-width="' + (line.css === 'reference-five' ? '2.5' : '1.5') + '"/>';
    }).join('');
    const dots = coords.map(({ x, y, point }) => '<g data-reference-point="' + esc(pointKey(line, point)) + '">' +
      '<circle class="reference-point-hit" cx="' + x + '" cy="' + y + '" r="13" fill="transparent"/>' +
      '<circle class="reference-point-dot" cx="' + x + '" cy="' + y + '" r="3" fill="currentColor"/></g>').join('');
    return '<g class="' + line.css + '">' + segments + dots + '</g>';
  }).join('');
  return '<section class="ledger-section">' + title + legend +
    '<div class="reference-chart-plot" tabindex="0" role="group" aria-label="' + label + ' 42 reference chart. Use Left and Right arrow keys to inspect points.">' +
    '<svg class="reference-price-chart" viewBox="0 0 760 180" role="img" aria-label="42 reference price in USDT">' +
    axes + plotted + '</svg><div class="reference-tooltip" hidden aria-hidden="true"><strong></strong><small></small><span class="reference-tooltip-sources"></span></div></div>' +
    '<div class="reference-inspector"><label>Inspect a price point <select id="reference-point">' +
    '<option value="">Choose a date and price</option>' + options +
    '</select></label><output class="reference-point-announcement" aria-live="polite"></output></div></section>';
}

function marketValuationCell(market, hasLiveData) {
  const { marketCapUsdt, supplyYerb } = market.valuation || {};
  if (marketCapUsdt == null) {
    return '<span><small>VALUATION</small>' + (hasLiveData ? '—' : 'EXTERNAL') + '</span>';
  }
  const ticker = market.ticker || {};
  const formatRate = value => number(value, 16);
  const id = 'valuation-' + esc(market.exchange);
  const priceLines = market.quote === 'DOGE'
    ? '<span>Last price: ' + esc(formatRate(ticker.last)) + ' DOGE / 42</span>' +
      '<span>Conversion: ' + esc(formatRate(ticker.quoteUsdt)) + ' USDT / DOGE</span>' +
      '<span>Converted price: ' + esc(formatRate(ticker.lastUsdt)) + ' USDT / 42</span>'
    : '<span>Last price: ' + esc(formatRate(ticker.last)) + ' USDT / 42</span>';
  return '<span class="market-valuation"><small>VALUATION</small>' +
    '<button type="button" class="market-valuation-trigger" aria-label="' +
    esc(market.exchangeName + ' valuation: ' + marketMoney(marketCapUsdt) + ' USDT') +
    '" aria-describedby="' + id + '">' + esc(marketMoney(marketCapUsdt)) + '</button>' +
    '<span class="reference-tooltip market-valuation-tooltip" id="' + id + '" role="tooltip" hidden>' +
    '<strong>' + esc(market.exchangeName) + ' valuation</strong>' +
    '<span>Core supply: ' + esc(number(supplyYerb, 8)) + ' 42</span>' + priceLines +
    '</span></span>';
}

function averageSourcePrices(source) {
  return {
    price: number(source.priceUsdt, 16) + ' USDT / 42',
    conversion: source.nativeQuote === 'DOGE' && source.quoteUsdt > 0
      ? number(source.nativeLast, 16) + ' DOGE / 42 × ' + number(source.quoteUsdt, 16) + ' USDT / DOGE' + (source.reconstructed ? ' (rate reconstructed)' : '')
      : ''
  };
}

function marketAverageValue(reference) {
  if (!(reference?.priceUsdt > 0)) return '—';
  const value = marketPrice(reference.priceUsdt);
  const rows = (reference.sources || []).map(source => {
    const { price, conversion } = averageSourcePrices(source);
    return '<span>' + esc(source.exchangeName + ': ' + price) +
      (conversion ? '<small>' + esc(conversion) + '</small>' : '') + '</span>';
  }).join('');
  return '<span class="market-valuation market-cap-valuation">' +
    '<button type="button" class="market-valuation-trigger" aria-label="Average 42 price: ' +
    esc(value) + ' USDT" aria-describedby="market-average-tooltip">' +
    esc(value) + '</button>' +
    '<span class="reference-tooltip market-valuation-tooltip" id="market-average-tooltip" role="tooltip" hidden>' +
    '<strong>Prices used in the average</strong>' + rows + '</span></span>';
}

function marketCapValue(reference, showUnit = true) {
  const { marketCapUsdt, priceUsdt, supplyYerb, sources } = reference || {};
  if (marketCapUsdt == null) return '—';
  const value = marketMoney(marketCapUsdt) + (showUnit ? ' USDT' : '');
  const exchanges = (sources || []).map(source => source.exchangeName +
    (source.nativeQuote === 'DOGE' ? ' (converted to USDT)' : '')).join(', ');
  return '<span class="market-valuation market-cap-valuation">' +
    '<button type="button" class="market-valuation-trigger" aria-label="Market cap: ' +
    esc(marketMoney(marketCapUsdt)) + ' USDT" aria-describedby="market-cap-tooltip">' + esc(value) + '</button>' +
    '<span class="reference-tooltip market-valuation-tooltip" id="market-cap-tooltip" role="tooltip" hidden>' +
    '<strong>Market cap estimate</strong>' +
    '<span>Core supply: ' + esc(number(supplyYerb, 8)) + ' 42</span>' +
    '<span>Average price: ' + esc(number(priceUsdt, 16)) + ' USDT / 42</span>' +
    '<span>Exchanges: ' + esc(exchanges) + '</span></span></span>';
}

function bindMarketValuations(root) {
  for (const cell of root.querySelectorAll('.market-valuation')) {
    const button = cell.querySelector('button');
    const tooltip = cell.querySelector('[role="tooltip"]');
    let pinned = false;
    function show() {
      tooltip.hidden = false;
      const anchor = button.getBoundingClientRect();
      const bounds = cell.getBoundingClientRect();
      const width = tooltip.offsetWidth;
      const x = Math.min(anchor.left, document.documentElement.clientWidth - width - 8);
      tooltip.style.left = Math.max(8, x) - bounds.left + 'px';
      tooltip.style.top = (anchor.top >= tooltip.offsetHeight + 8 && anchor.bottom + tooltip.offsetHeight + 8 > window.innerHeight
        ? anchor.top - tooltip.offsetHeight - 6 : anchor.bottom + 6) - bounds.top + 'px';
    }
    cell.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') show(); });
    cell.addEventListener('pointerleave', () => { if (!pinned && !button.matches(':focus-visible')) tooltip.hidden = true; });
    button.addEventListener('focus', () => { if (button.matches(':focus-visible')) show(); });
    button.addEventListener('blur', () => { pinned = false; tooltip.hidden = true; });
    button.addEventListener('click', () => {
      pinned = !pinned;
      if (pinned) show(); else tooltip.hidden = true;
    });
    button.addEventListener('keydown', event => {
      if (event.key === 'Escape') { pinned = false; tooltip.hidden = true; }
    });
  }
}

async function renderMarkets() {
  document.title = 'Markets · 42-coin Explorer';
  renderLoading('Reading live market feeds');

  const data = await api('/api/markets');
  setRpcState('online', 'Core online');

  const reference = data.reference || {};
  const referenceRail = reference.sourceCount
    ? telemetryRail([
        { label: 'AVG 42 USDT', renderValue: () => marketAverageValue(reference), note: reference.method || 'live mean' },
        { label: 'MARKET CAP', renderValue: () => marketCapValue(reference, false), note: 'reference price × Core supply' },
        { label: 'SOURCES', value: number(reference.sourceCount), note: 'live exchanges' },
        { label: 'LOW', value: marketPrice(reference.lowUsdt), note: 'cross-exchange' },
        { label: 'HIGH', value: marketPrice(reference.highUsdt), note: 'cross-exchange' },
        { label: 'RANGE', value: marketPercent(reference.rangePct), note: 'high vs low around mean' }
      ])
    : '';

  const rows = (data.markets || []).map((market) => {
    const ticker = market.ticker || {};
    const hasLiveData = market.available !== false;
    const changeClass = ticker.change24hPct === null || ticker.change24hPct === undefined
      ? ''
      : (Number(ticker.change24hPct) >= 0 ? 'market-up' : 'market-down');
    const detailHref = '/markets/' + encodeURIComponent(market.exchange) + '/' + encodeURIComponent(market.base || '42') + '/' + encodeURIComponent(market.quote || 'USDT');
    const detailExternal = '';
    const quoteLabel = 'VOL ' + esc(market.quote || 'QUOTE');
    const sourceLabel = hasLiveData
      ? 'LIVE API'
      : (market.status === 'external-live-market' ? 'TRADE LINK' : 'API OFFLINE');

    return '<div class="market-matrix-row' + (hasLiveData ? '' : ' external-market') + '">' +
      '<a class="market-exchange market-detail-link" href="' + esc(detailHref) + '"' + detailExternal + '><b>' + esc(market.exchangeName) + '</b><small>' + sourceLabel + '</small></a>' +
      '<a class="market-pair-link" href="' + esc(detailHref) + '"' + detailExternal + '>' + esc(market.pair) + '</a>' +
      '<span><small>LAST ' + esc(market.quote || '') + '</small>' + marketPrice(ticker.last) + '</span>' +
      '<span class="' + changeClass + '"><small>24H</small>' + marketPercent(ticker.change24hPct) + '</span>' +
      '<span><small>VOL 42</small>' + number(ticker.baseVolume, 2) + '</span>' +
      '<span><small>' + quoteLabel + '</small>' + marketMoney(ticker.quoteVolume) + '</span>' +
      marketValuationCell(market, hasLiveData) +
      '<span class="market-spark-slot" data-market-id="' + esc(market.exchange + '-' + (market.tickerId || market.pair || market.exchange)) + '"></span>' +
      '<a class="market-trade-link" href="' + esc(market.tradeUrl) + '" target="_blank" rel="noopener noreferrer">TRADE ↗</a>' +
    '</div>';
  }).join('');

  app.innerHTML =
    '<div class="market-page">' +
      ledgerHeader('MARKET OBSERVATORY', '42-coin markets', number((data.markets || []).length) + ' listed market' + ((data.markets || []).length === 1 ? '' : 's'), '<a href="/">LIVE CHAIN</a>') +
      referenceRail +
      '<div class="reference-range" role="group" aria-label="Reference chart time range">' +
        '<button type="button" data-reference-range="24h" aria-pressed="false">24 hours</button>' +
        '<button type="button" data-reference-range="7d" aria-pressed="true">7 days</button>' +
        '<button type="button" data-reference-range="30d" aria-pressed="false">30 days</button></div>' +
      '<div id="reference-history"></div>' +
      '<section class="ledger-section">' +
        railHeading('MARKET MATRIX', 'Live exchange values', 'exchange data · not consensus data') +
        '<div class="market-matrix">' + (rows || '<div class="ledger-empty">No market feeds are currently available.</div>') + '</div>' +
      '</section>' +
      '<div class="market-disclaimer">Market data is informational and sourced from external exchanges. Blockchain state continues to come directly from 42-coin Core.</div>' +
    '</div>';
  bindMarketValuations(app);
  const referenceHistory = app.querySelector('#reference-history');
  const ranges = { '24h': data.referenceHistory24h, '7d': data.referenceHistory7d, '30d': data.referenceHistory30d };
  const rangeButtons = [...app.querySelectorAll('[data-reference-range]')];
  function setRange(range) {
    for (const button of rangeButtons) button.setAttribute('aria-pressed', String(button.dataset.referenceRange === range));
    referenceHistory.innerHTML = referencePriceChart(ranges[range], range === '7d' ? data.referenceHistoryFour7d : null, range);
    bindReferenceChart(referenceHistory);
    for (const slot of app.querySelectorAll('.market-spark-slot')) {
      const market = data.markets.find(row => (row.exchange + '-' + (row.tickerId || row.pair || row.exchange)) === slot.dataset.marketId);
      const history = range === '7d' ? market.history7d : data.exchangeHistoryRanges?.[market.exchange + '-' + (market.tickerId || market.pair || market.exchange)]?.[range];
      slot.innerHTML = marketSparkline(history, market.quote, market.exchangeName, range);
    }
    bindMarketSparklines(app, range);
  }
  for (const button of rangeButtons) button.addEventListener('click', () => setRange(button.dataset.referenceRange));
  setRange('7d');
}

function bindMarketSparklines(root, range) {
  root.querySelectorAll('[data-spark-exchange]').forEach(spark => {
    const svg = spark.querySelector('svg');
    const tooltip = spark.querySelector('.sparkline-tooltip');
    const points = [...svg.querySelectorAll('[data-price]')];
    if (!points.length) return;
    spark.tabIndex = 0;
    spark.setAttribute('role', 'group');
    spark.setAttribute('aria-label', spark.dataset.sparkExchange +
      ' ' + { '24h': '24-hour', '7d': 'seven-day', '30d': '30-day' }[range] +
      ' price chart. Use Left and Right arrow keys to inspect points.');
    const announcement = document.createElement('span');
    announcement.className = 'reference-point-announcement';
    announcement.setAttribute('role', 'status');
    spark.append(announcement);
    let keyboardIndex = points.length - 1;
    let inspected = null;
    let pinned = null;
    function show(point) {
      inspected?.classList.remove('is-inspected');
      inspected = point;
      if (point) point.classList.add('is-inspected');
      tooltip.hidden = !point;
      if (!point) return;
      tooltip.querySelector('strong').textContent = point.dataset.price;
      tooltip.querySelector('small').textContent = point.dataset.date;
      tooltip.querySelector('span').textContent = spark.dataset.sparkExchange +
        (point.dataset.conversion ? ' · ' + point.dataset.conversion : '');
      const dot = point.getBoundingClientRect();
      const box = spark.getBoundingClientRect();
      const x = dot.left + dot.width / 2;
      const left = x + tooltip.offsetWidth + 8 <= document.documentElement.clientWidth
        ? x + 8 : x - tooltip.offsetWidth - 8;
      tooltip.style.left = Math.max(4, left) - box.left + 'px';
      const top = dot.top >= tooltip.offsetHeight + 12 ? dot.top - tooltip.offsetHeight - 8 : dot.bottom + 8;
      tooltip.style.top = top - box.top + 'px';
    }
    function nearest(event) {
      const box = svg.getBoundingClientRect();
      const { width, height } = svg.viewBox.baseVal;
      let distance = 15;
      let best = null;
      for (const point of points) {
        const x = box.left + Number(point.getAttribute('cx')) * box.width / width;
        const y = box.top + Number(point.getAttribute('cy')) * box.height / height;
        const gap = Math.hypot(event.clientX - x, event.clientY - y);
        if (gap >= distance) continue;
        best = point;
        distance = gap;
      }
      return best;
    }
    function inspectByKeyboard() {
      const point = points[keyboardIndex];
      show(point);
      announcement.textContent = spark.dataset.sparkExchange + ': ' + point.dataset.price + ', ' +
        point.dataset.date + '. Point ' + (keyboardIndex + 1) + ' of ' + points.length + '.';
    }
    spark.addEventListener('focus', inspectByKeyboard);
    spark.addEventListener('blur', () => {
      announcement.textContent = '';
      show(pinned);
    });
    spark.addEventListener('keydown', event => {
      switch (event.key) {
        case 'ArrowLeft': keyboardIndex = Math.max(0, keyboardIndex - 1); break;
        case 'ArrowRight': keyboardIndex = Math.min(points.length - 1, keyboardIndex + 1); break;
        case 'Home': keyboardIndex = 0; break;
        case 'End': keyboardIndex = points.length - 1; break;
        case 'Escape':
          pinned = null;
          show(null);
          announcement.textContent = '';
          return;
        default: return;
      }
      event.preventDefault();
      inspectByKeyboard();
    });
    svg.addEventListener('pointermove', event => {
      if (event.pointerType !== 'touch') show(nearest(event) || pinned);
    });
    svg.addEventListener('pointerleave', () => show(pinned));
    svg.addEventListener('click', event => {
      const point = nearest(event);
      pinned = pinned === point ? null : point;
      show(pinned);
    });
  });
}

function bindReferenceChart(root) {
  const picker = root.querySelector('#reference-point');
  const chart = root.querySelector('.reference-price-chart');
  if (picker && chart) {
    const plot = chart.parentElement;
    const tooltip = plot.querySelector('.reference-tooltip');
    const announcement = root.querySelector('.reference-point-announcement');
    const points = new Map([...chart.querySelectorAll('[data-reference-point]')].map(point => [point.dataset.referencePoint, point]));
    const options = new Map([...picker.options].map(option => [option.value, option]));
    let activePoint;
    function showPoint(key) {
      const point = points.get(key);
      const option = options.get(key);
      activePoint?.classList.remove('is-inspected');
      activePoint = point;
      tooltip.hidden = !point || !option;
      if (tooltip.hidden) return;
      point.classList.add('is-inspected');
      tooltip.querySelector('strong').textContent = option.dataset.price;
      tooltip.querySelector('small').textContent = option.dataset.date;
      tooltip.querySelector('span').textContent = option.dataset.sources;
      const bounds = plot.getBoundingClientRect();
      const dot = point.querySelector('.reference-point-dot').getBoundingClientRect();
      const x = dot.left + dot.width / 2 - bounds.left;
      const y = dot.top + dot.height / 2 - bounds.top;
      const { offsetWidth: width, offsetHeight: height } = tooltip;
      const left = x + 12 + width <= bounds.width ? x + 12 : x - width - 12;
      tooltip.style.left = Math.max(0, Math.min(left, bounds.width - width)) + 'px';
      tooltip.style.top = Math.max(0, Math.min(y - height / 2, bounds.height - height)) + 'px';
    }
    const pointFrom = event => event.target.closest('[data-reference-point]')?.dataset.referencePoint;
    function selectPoint(key) {
      picker.value = key;
      showPoint(key);
      const option = options.get(picker.value);
      announcement.textContent = option?.dataset.sources ? option.textContent + '. Sources: ' + option.dataset.sources : '';
    }
    const orderedKeys = [...points.keys()].sort((a, b) =>
      Number(a.split(':')[1]) - Number(b.split(':')[1]) || a.localeCompare(b));
    plot.addEventListener('focus', () => selectPoint(picker.value || orderedKeys.at(-1)));
    plot.addEventListener('keydown', event => {
      let index = orderedKeys.indexOf(picker.value);
      if (index < 0) index = orderedKeys.length - 1;
      switch (event.key) {
        case 'ArrowLeft': index = Math.max(0, index - 1); break;
        case 'ArrowRight': index = Math.min(orderedKeys.length - 1, index + 1); break;
        case 'Home': index = 0; break;
        case 'End': index = orderedKeys.length - 1; break;
        default: return;
      }
      event.preventDefault();
      selectPoint(orderedKeys[index]);
    });
    chart.addEventListener('pointerover', event => {
      const key = pointFrom(event);
      if (key && event.pointerType !== 'touch') showPoint(key);
    });
    chart.addEventListener('pointerout', event => {
      if (pointFrom(event) && !event.relatedTarget?.closest?.('[data-reference-point]')) showPoint(picker.value);
    });
    chart.addEventListener('pointerleave', () => showPoint(picker.value));
    chart.addEventListener('click', event => {
      const key = pointFrom(event);
      if (key) selectPoint(picker.value === key ? '' : key);
    });
    picker.addEventListener('change', () => selectPoint(picker.value));
    plot.parentElement.addEventListener('keydown', event => {
      if (event.key === 'Escape') selectPoint('');
    });
  }

}

async function renderMarketDetail(exchange = 'nofinex', base = '42', quote = 'USDT') {
  const exchangeId = String(exchange || '').toLowerCase();
  const baseSymbol = String(base || '42').toUpperCase();
  const quoteSymbol = String(quote || 'USDT').toUpperCase();

  if (exchangeId !== 'nofinex' && exchangeId !== 'altquick' && exchangeId !== 'pancakeswap' && exchangeId !== 'raydium' && exchangeId !== 'xbts') {
    throw new Error('Unknown market exchange.');
  }

  const exchangeName = exchangeId === 'altquick' ? 'AltQuick' : exchangeId === 'pancakeswap' ? 'PancakeSwap (BSC)' : exchangeId === 'raydium' ? 'Raydium (Solana)' : exchangeId === 'xbts' ? 'XBTS' : 'NoFinex';
  const pair = baseSymbol + '/' + quoteSymbol;
  document.title = exchangeName + ' ' + pair + ' \u00b7 42-coin Explorer';
  renderLoading('Reading ' + exchangeName + ' ' + pair + ' market');

  const market = await api('/api/market/' + exchangeId + '/' + encodeURIComponent(baseSymbol) + '/' + encodeURIComponent(quoteSymbol));
  setRpcState('online', 'Core online');

  const ticker = market.ticker || {};
  const bids = market.orderbook?.bids || [];
  const asks = market.orderbook?.asks || [];
  const trades = market.trades?.items || [];
  const maxBidTotal = Math.max(0.00000001, ...bids.map((order) => Number(order.total || 0)));
  const maxAskTotal = Math.max(0.00000001, ...asks.map((order) => Number(order.total || 0)));
  const changeClass = ticker.change24hPct === null || ticker.change24hPct === undefined
    ? ''
    : (Number(ticker.change24hPct) >= 0 ? 'market-up' : 'market-down');

  const bidRows = bids.slice(0, 24).map((order) =>
    '<div class="orderbook-row bid">' +
      '<span>' + marketPrice(order.price) + '</span>' +
      '<span>' + number(order.amount, 8) + '</span>' +
      '<span>' + marketMoney(order.total) + '</span>' +
      '<i class="order-depth level-' + scaleLevel(order.total, maxBidTotal) + '"></i>' +
    '</div>'
  ).join('');

  const askRows = asks.slice(0, 24).map((order) =>
    '<div class="orderbook-row ask">' +
      '<span>' + marketPrice(order.price) + '</span>' +
      '<span>' + number(order.amount, 8) + '</span>' +
      '<span>' + marketMoney(order.total) + '</span>' +
      '<i class="order-depth level-' + scaleLevel(order.total, maxAskTotal) + '"></i>' +
    '</div>'
  ).join('');

  const tradeRows = trades.slice(0, 40).map((trade) => {
    const side = String(trade.side || '').toLowerCase();
    const timeOrId = trade.timestamp
      ? marketTime(trade.timestamp)
      : (trade.id === null || trade.id === undefined ? '—' : '#' + trade.id);
    return '<div class="market-trade-row ' + esc(side) + '">' +
      '<span class="trade-side">' + esc(trade.side || '—') + '</span>' +
      '<span>' + marketPrice(trade.price) + '</span>' +
      '<span>' + number(trade.amount, 8) + '</span>' +
      '<span>' + marketMoney(trade.total) + '</span>' +
      '<span>' + esc(timeOrId) + '</span>' +
    '</div>';
  }).join('');

  const liquidity = market.liquidity;
  const liquidityRail = liquidity
    ? '<section class="market-liquidity-rail">' +
        '<span><small>LIQUIDITY</small><b>' + marketMoney(liquidity.totalUsdt) + ' USDT</b></span>' +
        '<span><small>SCORE</small><b>' + number(liquidity.score) + '</b></span>' +
        '<span><small>POOLED 42</small><b>' + number(liquidity.pooledYerb, 8) + '</b></span>' +
        '<span><small>POOLED USDT</small><b>' + marketMoney(liquidity.pooledUsdt) + '</b></span>' +
        '<span><small>POOL GROWTH</small><b>' + marketPercent(liquidity.growthPct) + '</b></span>' +
      '</section>'
    : '';

  const usdtMirror = ticker.lastUsdt === null || ticker.lastUsdt === undefined
    ? ''
    : ' · ≈ ' + marketPrice(ticker.lastUsdt) + ' USDT';
  const valuationNote = market.valuation?.basis || 'USDT conversion unavailable';

  app.innerHTML =
    ledgerHeader(
      'MARKET · ' + exchangeName.toUpperCase(),
      '42 / ' + quote,
      market.available === false ? 'Public exchange API currently unavailable' : 'Live public exchange feed',
      '<a href="/markets">ALL MARKETS</a><a href="' + esc(market.tradeUrl) + '" target="_blank" rel="noopener noreferrer">TRADE ON ' + esc(exchangeName.toUpperCase()) + ' ↗</a>'
    ) +
    telemetryRail([
      { label: 'LAST', value: marketPrice(ticker.last) + ' ' + quote, note: 'last trade' + usdtMirror },
      { label: '24H CHANGE', value: marketPercent(ticker.change24hPct), note: 'rolling 24h' },
      { label: 'BID', value: marketPrice(ticker.bid), note: 'highest bid · ' + quote },
      { label: 'ASK', value: marketPrice(ticker.ask), note: 'lowest ask · ' + quote },
      { label: '24H HIGH', value: marketPrice(ticker.high), note: quote },
      { label: '24H LOW', value: marketPrice(ticker.low), note: quote }
    ]) +
    '<section class="market-value-rail">' +
      '<span><small>24H VOLUME</small><b>' + number(ticker.baseVolume, 8) + ' 42</b><em>' + marketMoney(ticker.quoteVolume) + ' ' + quote + '</em></span>' +
      '<span><small>MARKET CAP EST.</small><b>' + marketMoney(market.valuation?.marketCapUsdt) + ' USDT</b><em>' + esc(valuationNote) + '</em></span>' +
      '<span class="' + changeClass + '"><small>SPREAD</small><b>' + marketPrice(ticker.spread) + ' ' + quote + '</b><em>' + marketPercent(ticker.spreadPct) + '</em></span>' +
      '<span><small>UPDATED</small><b>' + esc(marketTime(market.asOf)) + '</b><em>' + esc(exchangeName) + ' public API</em></span>' +
    '</section>' +
    liquidityRail +
    '<section class="market-split">' +
      '<div class="market-pane">' +
        railHeading('ORDER BOOK', 'Buy orders', number(bids.length) + ' levels loaded') +
        '<div class="orderbook-head"><span>PRICE</span><span>42</span><span>' + quote + '</span><span>DEPTH</span></div>' +
        '<div class="orderbook-list">' + (bidRows || '<div class="ledger-empty">' + 'Order book unavailable.' + '</div>') + '</div>' +
      '</div>' +
      '<div class="market-pane">' +
        railHeading('ORDER BOOK', 'Sell orders', number(asks.length) + ' levels loaded') +
        '<div class="orderbook-head"><span>PRICE</span><span>42</span><span>' + quote + '</span><span>DEPTH</span></div>' +
        '<div class="orderbook-list">' + (askRows || '<div class="ledger-empty">' + 'Order book unavailable.' + '</div>') + '</div>' +
      '</div>' +
    '</section>' +
    '<section class="ledger-section">' +
      railHeading('TRADE STREAM', 'Recent ' + exchangeName + ' trades', number(trades.length) + ' loaded') +
      '<div class="market-trade-head"><span>SIDE</span><span>PRICE</span><span>42</span><span>' + quote + '</span><span>TIME / ID</span></div>' +
      '<div class="market-trade-list">' + (tradeRows || '<div class="ledger-empty">Trade history unavailable.</div>') + '</div>' +
    '</section>' +
    '<div class="market-disclaimer">Exchange prices are external market data, not 42-coin consensus data. ' +
      (market.valuation?.basis ? 'Market-cap estimate: ' + esc(market.valuation.basis) + '.' : 'USDT market-cap conversion is unavailable when the quote conversion feed is unavailable.') +
    '</div>';
}

async function renderOriginalHome() {
  document.title = '42-coin Block Explorer';
  renderLoading('Reading live blockchain state');

  const pageSize = 10;
  const requestedPage = Math.max(
    1,
    Number.parseInt(new URLSearchParams(location.search).get('page') || '1', 10) || 1
  );
  const blockOffset = (requestedPage - 1) * pageSize;

  const [summary, transactions, referenceData] = await Promise.all([
    api('/ext/getsummary'),
    api('/api/transactions?limit=500&blocks=' + pageSize + '&offsetBlocks=' + blockOffset),
    api('/api/market-reference').catch(() => null)
  ]);

  setRpcState('online', 'Core online');

  const reference = referenceData || {};
  const totalBlocks = Math.max(1, Number(transactions?.tip ?? summary.blockcount ?? 0) + 1);
  const totalPages = Math.max(1, Math.ceil(totalBlocks / pageSize));
  const page = Math.min(requestedPage, totalPages);

  const positiveItems = (Array.isArray(transactions?.items) ? transactions.items : [])
    .filter((tx) => Number(tx?.totalOutput || 0) > 0);
  const seenBlocks = new Set();
  const items = positiveItems.filter((tx) => {
    const height = Number(tx?.blockHeight);
    if (!Number.isFinite(height) || seenBlocks.has(height)) return false;
    seenBlocks.add(height);
    return true;
  }).slice(0, pageSize);

  const originalPageHref = (target) => target <= 1 ? '/' : '/?page=' + target;
  const pagination =
    '<nav class="original-pagination" aria-label="Latest transaction block pages">' +
      (page > 1
        ? '<a href="/">Latest</a><a href="' + originalPageHref(page - 1) + '">Newer</a>'
        : '<span class="disabled">Latest</span><span class="disabled">Newer</span>') +
      '<span class="original-page-status">Page ' + number(page) + ' of ' + number(totalPages) + '</span>' +
      (page < totalPages
        ? '<a href="' + originalPageHref(page + 1) + '">Older</a>'
        : '<span class="disabled">Older</span>') +
    '</nav>';

  const lastTimestamp = items[0]?.blockTime || null;
  const lastUpdated = lastTimestamp
    ? new Date(Number(lastTimestamp) * 1000).toLocaleString()
    : new Date().toLocaleString();

  const rows = items.length
    ? items.map((tx) =>
        '<tr>' +
          '<td><a href="/block/' + encodeURIComponent(tx.blockHeight) + '">' + number(tx.blockHeight) + '</a></td>' +
          '<td class="original-tx-hash"><a href="/tx/' + encodeURIComponent(tx.txid) + '?block=' + encodeURIComponent(tx.blockHash) + '">' + esc(tx.txid) + '</a></td>' +
          '<td>' + number(tx.outputs) + '</td>' +
          '<td>' + number(tx.totalOutput, 8) + '</td>' +
          '<td>' + esc(marketTime(tx.blockTime)) + '</td>' +
        '</tr>'
      ).join('')
    : '<tr><td colspan="5">No recent confirmed transactions returned.</td></tr>';

  app.innerHTML =
    '<div class="original-home">' +
      '<section class="original-header-panels" aria-label="Network summary">' +
        '<article class="original-panel-card">' +
          '<small>Network Hashrate</small>' +
          '<strong>' + esc(hashRate(summary.hashrate)) + '</strong>' +
        '</article>' +
        '<article class="original-panel-card">' +
          '<small>Network Difficulty</small>' +
          '<strong>' + number(summary.difficulty, 8) + '</strong>' +
        '</article>' +
        '<article class="original-panel-card original-panel-logo" aria-label="42-coin">' +
          '<img src="/yerbas-logo.png?v=8f08d21881e8eed66110444013d129441e9d799c" alt="42-coin">' +
        '</article>' +
      '</section>' +
      '<section class="original-page-heading">' +
        '<h3>42-coin Block Explorer</h3>' +
        '<div><strong>Last Updated:</strong> <span>' + esc(lastUpdated) + '</span></div>' +
        '<p>A listing of all verified 42-coin transactions</p>' +
      '</section>' +
      '<section class="original-market-strip">' +
        '<span><small>AVG 42 USDT</small><strong>' + marketAverageValue(reference) + '</strong></span>' +
        '<span><small>Market Cap</small><strong>' + marketCapValue(reference) + '</strong></span>' +
        '<span><small>Connections</small><strong>' + number(summary.connections) + '</strong></span>' +
        '<span><small>Block Height</small><strong>' + number(summary.blockcount) + '</strong></span>' +
      '</section>' +
      '<section class="original-card">' +
        '<header><strong>Latest Transactions</strong><a href="/transactions">View all</a></header>' +
        '<div class="original-table-wrap">' +
          '<table class="original-latest-table">' +
            '<thead><tr><th>Block</th><th>Transaction</th><th>Recipients</th><th>Amount (42)</th><th>Timestamp</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>' +
        pagination +
      '</section>' +
    '</div>';
  bindMarketValuations(app);
}


async function renderHome() {
  if (layoutTheme() === 'original' && location.pathname === '/') {
    return renderOriginalHome();
  }

  document.title = '42-coin Explorer';
  renderLoading('Reading live blockchain state');

  const pageSize = 12;
  const requestedPage = Math.max(1, Number.parseInt(new URLSearchParams(location.search).get('page') || '1', 10) || 1);
  const marketPromise = api('/api/market-reference').catch(() => null);
  const status = await api('/api/status');
  const totalBlocks = Math.max(1, Number(status.blocks || 0) + 1);
  const totalPages = Math.max(1, Math.ceil(totalBlocks / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;
  const blocks = await api('/api/blocks?limit=' + pageSize + '&offset=' + offset);
  const market = await marketPromise;

  setRpcState('online', 'Core online');

  const maxTx = Math.max(1, ...blocks.map((block) => Number(block.transactions || 0)));

  const telemetry = telemetryRail([
    { label: 'CHAIN TIP', value: number(status.blocks), note: status.chain || 'mainnet' },
    { label: 'DIFFICULTY', value: number(status.difficulty, 6), note: 'network target' },
    { label: 'CONNECTIONS', value: number(status.network?.connections), note: 'live node sessions' },
    { label: 'MEMPOOL', value: number(status.mempool?.transactions), note: bytes(status.mempool?.bytes) },
    { label: 'AVG 42 USDT', renderValue: () => marketAverageValue(market), note: market?.sourceCount ? number(market.sourceCount) + (market.sourceCount === 1 ? ' exchange · USDT' : ' exchanges · USDT') : 'market unavailable' },
    { label: 'MARKET CAP', renderValue: () => marketCapValue(market, false), note: 'USDT estimate' }
  ]);

  const tape = blocks.map((block, index) => {
    const confirmations = Math.max(0, Number(status.blocks || 0) - Number(block.height || 0) + 1);
    const confirmed = confirmations >= 6;
    const tipClass = page === 1 && index === 0 ? ' is-tip' : '';
    const maturityClass = confirmed ? ' is-confirmed' : ' is-confirming';
    const maturityLabel = confirmed ? 'CONFIRMED' : confirmations + '/6';
    const maturityTitle = confirmed
      ? number(confirmations) + ' confirmations · confirmed'
      : number(confirmations) + ' of 6 confirmations';

    return '<a class="chain-tape-row' + tipClass + maturityClass + '" href="/block/' + block.height + '" title="' + esc(maturityTitle) + '">' +
      '<span class="tape-node" aria-hidden="true">' +
        '<svg class="tape-block-icon" viewBox="0 0 32 32" focusable="false">' +
          '<path class="chain-weave weave-back" d="M16 0C7 4 7 10 12 13"></path>' +
          '<path class="chain-weave weave-back weave-back-bottom" d="M20 19C25 22 25 28 16 32"></path>' +
          '<path class="block-face block-top" d="M16 6 25 11 16 16 7 11Z"></path>' +
          '<path class="block-face block-left" d="M7 11 16 16V26L7 21Z"></path>' +
          '<path class="block-face block-right" d="M25 11 16 16V26l9-5Z"></path>' +
          '<path class="chain-weave weave-front" d="M12 13C15 15 17 17 20 19"></path>' +
          '<path class="chain-core-line" d="M16 0V5.3M16 26.7V32"></path>' +
          '<path class="block-check" d="m11.5 16.5 3 3 6-7"></path>' +
        '</svg>' +
      '</span>' +
      '<span class="tape-height">#' + number(block.height) + '</span>' +
      '<span class="tape-age">' + esc(timeAgo(block.time)) + '<small class="tape-confirmation">' + esc(maturityLabel) + '</small></span>' +
      '<span class="tape-stat"><small>TX</small><b>' + number(block.transactions) + '</b></span>' +
      '<span class="tape-stat"><small>SIZE</small><b>' + bytes(block.size) + '</b></span>' +
      '<code class="tape-hash">' + esc(block.hash) + '</code>' +
      '<span class="tape-open">↗</span>' +
    '</a>';
  }).join('');

  const rhythm = blocks.slice().reverse().map((block) => {
    const txCount = Number(block.transactions || 0);
    return '<i class="rhythm-tick level-' + scaleLevel(txCount, maxTx) + '" title="Block ' +
      esc(block.height) + ' · ' + number(txCount) + ' transaction' + (txCount === 1 ? '' : 's') + '"></i>';
  }).join('');

  const newestHeight = blocks.length ? Number(blocks[0].height) : null;
  const oldestHeight = blocks.length ? Number(blocks[blocks.length - 1].height) : null;
  const rangeLabel = newestHeight === null
    ? 'no blocks on this page'
    : 'heights ' + number(oldestHeight) + '–' + number(newestHeight);

  const blockBase = location.pathname === '/blocks' ? '/blocks' : '/';
  const pageHref = (target) => target <= 1 ? blockBase : blockBase + '?page=' + target;
  const latest = page > 1 ? '<a href="' + blockBase + '">LATEST</a>' : '<span class="disabled">LATEST</span>';
  const newer = page > 1 ? '<a href="' + pageHref(page - 1) + '">← NEWER</a>' : '<span class="disabled">← NEWER</span>';
  const older = page < totalPages ? '<a href="' + pageHref(page + 1) + '">OLDER →</a>' : '<span class="disabled">OLDER →</span>';
  const genesis = page < totalPages ? '<a href="' + pageHref(totalPages) + '">GENESIS</a>' : '<span class="disabled">GENESIS</span>';

  const pagination =
    '<nav class="chain-pagination" aria-label="Chain tape pagination">' +
      latest +
      newer +
      '<span class="chain-page-status">PAGE ' + number(page) + ' / ' + number(totalPages) + '</span>' +
      older +
      genesis +
    '</nav>';

  app.innerHTML =
    telemetry +
    '<section class="observatory-strip">' +
      '<div class="observatory-label"><span>TX / BLOCK</span><strong>Transactions per block</strong></div>' +
      '<div class="rhythm-line" aria-label="Transactions per block on the current chain tape page">' + rhythm + '</div>' +
      '<div class="observatory-source"><span class="live-dot"></span>MAX ' + number(maxTx) + ' TX</div>' +
    '</section>' +
    '<section class="ledger-section">' +
      railHeading('LATEST ACTIVITY', 'Recent blocks', rangeLabel + ' · confirming 1–5 · confirmed 6+') +
      '<div class="chain-tape">' + tape + '</div>' +
      pagination +
    '</section>';
  bindMarketValuations(app);
}


async function renderBlock(identifier) {
  renderLoading('Resolving block and transaction outputs from 42-coin Core');
  const block = await api('/api/block/' + encodeURIComponent(identifier) + '?transactions=1');
  setRpcState('online', 'Core online');
  document.title = 'Block ' + block.height + ' · 42-coin Explorer';

  const transactions = Array.isArray(block.tx) ? block.tx : [];
  const actions = '<a href="/">LIVE CHAIN</a>';

  const txGroups = transactions.length
    ? transactions.map((tx, index) => {
        const txid = typeof tx === 'string' ? tx : tx?.txid;
        const outputs = Array.isArray(tx?.vout) ? tx.vout : [];
        const totalOutput = outputs.reduce((sum, vout) => sum + Number(vout?.value || 0), 0);
        const isCoinbase = Array.isArray(tx?.vin) && tx.vin.some((vin) => Boolean(vin?.coinbase));

        const outputRows = outputs.length
          ? outputs.map((vout) =>
              '<div class="block-output-row">' +
                '<span class="block-output-index">OUT ' + number(vout?.n) + '</span>' +
                '<strong>' + yerb(vout?.value) + ' <small>42</small></strong>' +
                '<div class="block-output-address">' +
                  '<span>DESTINATION</span>' +
                  outputAddresses(vout) +
                '</div>' +
              '</div>'
            ).join('')
          : '<div class="ledger-empty">No decoded outputs returned for this transaction.</div>';

        return '<article class="block-tx-group">' +
          '<div class="block-tx-head">' +
            '<span class="ledger-index">' + String(index + 1).padStart(2, '0') + '</span>' +
            '<span class="block-tx-type">' + (isCoinbase ? 'COINBASE' : 'TRANSACTION') + '</span>' +
            '<a class="block-tx-id mono" href="/tx/' + encodeURIComponent(txid) + '?block=' + encodeURIComponent(block.hash) + '">' +
              esc(txid || 'Unknown transaction') +
            '</a>' +
            '<span class="block-tx-summary"><small>OUTPUTS</small><b>' + number(outputs.length) + '</b></span>' +
            '<span class="block-tx-summary"><small>TOTAL</small><b>' + yerb(totalOutput) + ' 42</b></span>' +
            '<a class="ledger-open" href="/tx/' + encodeURIComponent(txid) + '?block=' + encodeURIComponent(block.hash) + '">OPEN ↗</a>' +
          '</div>' +
          '<div class="block-output-list">' + outputRows + '</div>' +
        '</article>';
      }).join('')
    : '<div class="ledger-empty">No decoded transactions returned.</div>';

  app.innerHTML =
    ledgerHeader('BLOCK', '#' + number(block.height), block.hash, actions, 'Confirmed ledger entry · ' + esc(isoTime(block.time))) +
    telemetryRail([
      { label: 'CONFIRMATIONS', value: number(block.confirmations), note: 'active chain' },
      { label: 'TRANSACTIONS', value: number(transactions.length), note: 'decoded entries' },
      { label: 'SIZE', value: bytes(block.size), note: 'serialized' },
      { label: 'DIFFICULTY', value: number(block.difficulty, 8), note: 'target' }
    ]) +
    '<section class="chain-nav-rail">' +
      (block.previousblockhash
        ? '<a href="/block/' + encodeURIComponent(block.previousblockhash) + '"><span>← PREVIOUS</span><code>' + esc(compactHash(block.previousblockhash)) + '</code></a>'
        : '<span class="disabled"><span>GENESIS</span></span>') +
      '<div><span>CURRENT</span><strong>#' + number(block.height) + '</strong></div>' +
      (block.nextblockhash
        ? '<a href="/block/' + encodeURIComponent(block.nextblockhash) + '"><span>NEXT →</span><code>' + esc(compactHash(block.nextblockhash)) + '</code></a>'
        : '<span class="disabled"><span>CHAIN TIP</span></span>') +
    '</section>' +
    '<section class="ledger-section block-transactions-section">' +
      railHeading('BLOCK CONTENTS', 'Transactions + outputs', number(transactions.length) + ' total') +
      '<div class="block-tx-list">' + txGroups + '</div>' +
    '</section>';
}

function outputAddresses(vout) {
  const script = vout?.scriptPubKey || {};
  const addresses = script.addresses || (script.address ? [script.address] : []);

  if (addresses.length) {
    return addresses.map((address) =>
      '<a class="mono" href="/address/' + encodeURIComponent(address) + '">' + esc(address) + '</a>'
    ).join('<br>');
  }

  return '<span class="muted">' + esc(script.type || 'script') + '</span>';
}

function yerb(value, digits = 8) {
  if (value === null || value === undefined || value === '') return Number(0).toFixed(digits);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return String(value);
  return parsed.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

async function renderTransactions() {
  document.title = 'Transactions · 42-coin Explorer';
  renderLoading('Reading recent confirmed transactions from 42-coin Core');

  const data = await api('/api/transactions?limit=60&blocks=10');
  setRpcState('online', 'Core online');

  const items = Array.isArray(data.items) ? data.items : [];
  const rows = items.length
    ? items.map((tx, index) =>
        '<a class="recent-tx-row" href="/tx/' + encodeURIComponent(tx.txid) + '?block=' + encodeURIComponent(tx.blockHash) + '">' +
          '<span class="ledger-index">' + String(index + 1).padStart(2, '0') + '</span>' +
          '<span class="recent-tx-kind">' + (tx.coinbase ? 'COINBASE' : 'TX') + '</span>' +
          '<code class="recent-tx-id">' + esc(tx.txid) + '</code>' +
          '<span><small>BLOCK</small><b>#' + number(tx.blockHeight) + '</b></span>' +
          '<span><small>AGE</small><b>' + esc(timeAgo(tx.blockTime)) + '</b></span>' +
          '<span><small>IN / OUT</small><b>' + number(tx.inputs) + ' / ' + number(tx.outputs) + '</b></span>' +
          '<span><small>TOTAL OUT</small><b>' + yerb(tx.totalOutput) + '</b></span>' +
          '<span class="ledger-open">↗</span>' +
        '</a>'
      ).join('')
    : '<div class="ledger-empty">No recent confirmed transactions returned.</div>';

  app.innerHTML =
    '<div class="transactions-page">' +
      ledgerHeader(
        'TRANSACTION INDEX',
        'Recent transactions',
        number(items.length) + ' confirmed entries from ' + number(data.blocksScanned) + ' recent blocks',
        '<a href="/blocks">BLOCKS</a><a href="/movement">LARGE MOVEMENTS</a>'
      ) +
      telemetryRail([
        { label: 'LOADED', value: number(items.length), note: 'recent transactions' },
        { label: 'BLOCKS SCANNED', value: number(data.blocksScanned), note: 'decoded directly' },
        { label: 'CHAIN TIP', value: number(data.tip), note: '42-coin Core' },
        { label: 'DATABASE', value: 'NONE', note: 'RPC-only' }
      ]) +
      '<section class="ledger-section">' +
        railHeading('RECENT ACTIVITY', 'Confirmed transactions', 'newest blocks first') +
        '<div class="recent-tx-list">' + rows + '</div>' +
      '</section>' +
    '</div>';
}

const addressLabels = Object.freeze({
  'yYRDT2bovVEJrJ7BbcEXG3FCBwnYdX9Zg7': 'XeggeX (defunct exchange)'
});

function addressLabel(address) {
  return Object.hasOwn(addressLabels, address) ? addressLabels[address] : '';
}

function watchedAddressNote(address) {
  return address === 'yYRDT2bovVEJrJ7BbcEXG3FCBwnYdX9Zg7'
    ? '<small class="address-last-sent">Last sent: checking…</small>' : '';
}

async function updateWatchedAddressNote() {
  const notes = app.querySelectorAll('.address-last-sent');
  if (!notes.length) return;
  try {
    const data = await api('/api/v1/address-watch');
    notes.forEach(note => {
      const sent = data.lastSent;
      if (!sent) { note.textContent = 'No confirmed outgoing 42 found.'; return; }
      const when = new Date(sent.time * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
      note.innerHTML = 'Last sent: <a href="/tx/' + encodeURIComponent(sent.txid) + '">'
        + esc(when) + '</a> (confirmed)';
      note.title = 'Last confirmed spend from this address. Incoming deposits do not change this date. Checked '
        + new Date(data.checkedAt).toISOString();
    });
  } catch {
    notes.forEach(note => { note.textContent = 'Last sent: temporarily unavailable'; });
  }
}

function richlistAmount(value) {
  const units = BigInt(value);
  return (units / 100000000n).toLocaleString('en-US') + '.'
    + (units % 100000000n).toString().padStart(8, '0');
}

function richlistDistribution(items, totalSatoshis) {
  const total = BigInt(totalSatoshis);
  const topTotal = items.reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n);
  if (total < topTotal) throw new Error('Snapshot supply is smaller than the top-100 balance.');
  if (total === 0n) return { total, slices: [] };
  const slices = items.slice(0, 10).map((item) => ({
    label: addressLabel(item.address) || '#' + item.rank + ' · ' + compactHash(item.address),
    balance: BigInt(item.balanceSatoshis)
  }));
  const other = items.slice(10).reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n);
  if (other > 0n) slices.push({ label: 'Other top-100 addresses (ranks 11–' + items.length + ')', balance: other });
  if (total > topTotal) slices.push({ label: 'Remaining supply', balance: total - topTotal });
  return { total, slices: slices.map((slice) => ({ ...slice,
    fraction: Number(slice.balance * 1000000000n / total) / 1000000000,
    percent: (Number((slice.balance * 10000n + total / 2n) / total) / 100).toFixed(2)
  })) };
}

function richlistChart(items, totalSatoshis) {
  const { total, slices } = richlistDistribution(items, totalSatoshis);
  if (!slices.length) return '<p>No positive balances to chart.</p>';
  const colors = ['#75f0ac', '#57d9ec', '#a6a2ff', '#ffc778', '#f58fb2', '#8dcdf5',
    '#cee97b', '#cc9ce7', '#fb9f77', '#8cdac5', '#687d91', '#364851'];
  let angle = -Math.PI / 2;
  const paths = slices.map((slice, index) => {
    const start = angle;
    angle += slice.fraction * Math.PI * 2;
    // Close the final slice exactly to avoid a rounding seam.
    if (index === slices.length - 1) angle = Math.PI * 1.5;
    const title = slice.label + ': ' + slice.percent + '% · ' + richlistAmount(slice.balance) + ' 42';
    const attrs = ' data-richlist-slice="' + index + '" fill="' + colors[index]
      + '" tabindex="0" role="button" aria-pressed="false" aria-label="' + esc(title) + '"';
    if (slices.length === 1) return '<circle cx="120" cy="120" r="110"' + attrs + '><title>' + esc(title) + '</title></circle>';
    const x1 = 120 + 110 * Math.cos(start), y1 = 120 + 110 * Math.sin(start);
    const x2 = 120 + 110 * Math.cos(angle), y2 = 120 + 110 * Math.sin(angle);
    return '<path d="M120 120 L' + x1 + ' ' + y1 + ' A110 110 0 '
      + (angle - start > Math.PI ? 1 : 0) + ' 1 ' + x2 + ' ' + y2 + ' Z"' + attrs + '><title>' + esc(title) + '</title></path>';
  }).join('');
  const legend = slices.map((slice, index) => '<button type="button" data-richlist-slice="' + index
    + '" aria-pressed="false"><svg width="12" height="12" aria-hidden="true"><rect width="12" height="12" fill="'
    + colors[index] + '"/></svg><span>' + esc(slice.label) + '</span><strong>' + slice.percent + '%</strong></button>').join('');
  return '<section class="richlist-distribution" aria-labelledby="richlist-distribution-title">'
    + '<h3 id="richlist-distribution-title">Distribution of total supply</h3>'
    + '<p>Percent of total unspent 42 supply at this snapshot. Ranks 11–100 are grouped; remaining supply completes the pie.</p>'
    + '<div class="richlist-chart-layout"><svg class="richlist-pie" viewBox="0 0 240 240" role="group" aria-label="Total supply distribution">'
    + paths + '</svg><div class="richlist-chart-legend">' + legend + '</div></div>'
    + '<p class="richlist-chart-detail" aria-live="polite">Hover, focus, or tap a slice to see its balance.</p>'
    + '<p>Total supply at snapshot: <strong>' + richlistAmount(total) + ' 42</strong></p></section>';
}

function bindRichlistChart(items, totalSatoshis) {
  const { slices } = richlistDistribution(items, totalSatoshis);
  const chart = app.querySelector('.richlist-distribution');
  if (!chart) return;
  const controls = chart.querySelectorAll('[data-richlist-slice]');
  function select(index) {
    const slice = slices[index];
    if (!slice) return;
    controls.forEach((control) => {
      const selected = Number(control.dataset.richlistSlice) === index;
      control.classList.toggle('is-selected', selected);
      control.setAttribute('aria-pressed', String(selected));
    });
    chart.querySelector('.richlist-pie').classList.add('has-selection');
    chart.querySelector('.richlist-chart-detail').textContent = slice.label + ' · '
      + richlistAmount(slice.balance) + ' 42 · ' + slice.percent + '% of total supply';
  }
  controls.forEach((control) => {
    const activate = () => select(Number(control.dataset.richlistSlice));
    control.addEventListener('pointerenter', activate);
    control.addEventListener('focus', activate);
    control.addEventListener('click', activate);
    control.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); }
    });
  });
}

async function renderRichlist() {
  document.title = 'Rich List · 42-coin Explorer';
  renderLoading('Loading richest addresses');
  const data = await api('/api/v1/richlist');
  setRpcState('online', 'Core online');
  const rows = data.items.map((item) => '<tr><td>' + item.rank + '</td><td><a href="/address/'
    + encodeURIComponent(item.address) + '">' + esc(item.address) + '</a>'
    + (addressLabel(item.address) ? '<br><strong>' + esc(addressLabel(item.address)) + '</strong>' : '') + watchedAddressNote(item.address) + '</td><td>'
    + richlistAmount(item.balanceSatoshis) + '</td></tr>').join('');
  app.innerHTML = '<div class="addresses-page">'
    + ledgerHeader('42 DISTRIBUTION', 'Rich List', 'Top 100 · confirmed unspent 42', '<a href="/addresses">ADDRESS LOOKUP</a>')
    + (data.stale ? '<p class="ledger-warning">This snapshot is older than the configured refresh window.</p>' : '')
    + '<div class="richlist-content"><div class="richlist-scroll"><table class="richlist-table"><thead><tr><th>Rank</th><th>Address</th><th>42 balance</th></tr></thead><tbody>'
    + rows + '</tbody></table></div>' + richlistChart(data.items, data.totalSatoshis) + '</div>'
    + '<section class="ledger-section" aria-label="Snapshot details">'
    + '<p>' + esc(data.policy) + '</p>'
    + '<p>Snapshot block <a href="/block/' + data.height + '">' + number(data.height) + '</a> · Updated '
    + esc(new Date(data.generatedAt).toLocaleString()) + '</p>'
    + '<p>Addresses with a positive balance: ' + number(data.addresses)
    + ' · Native 42 without a single identifiable address: ' + richlistAmount(data.unattributedSatoshis) + '</p>'
    + '</section></div>';
  bindRichlistChart(data.items, data.totalSatoshis);
  void updateWatchedAddressNote();
  if (location.hash === '#activity') document.getElementById('activity')?.scrollIntoView();
}

async function renderAddresses() {
  document.title = 'Addresses · 42-coin Explorer';
  renderLoading('Checking 42-coin Core address indexes');
  const status = await api('/api/status');
  setRpcState('online', 'Core online');

  app.innerHTML =
    '<div class="addresses-page">' +
      ledgerHeader(
        'ADDRESS INDEX',
        'Address lookup',
        'Direct Core-index lookup · no explorer address database',
        '<a href="/blocks">LIVE CHAIN</a>'
      ) +
      telemetryRail([
        { label: 'CHAIN TIP', value: number(status.blocks), note: status.chain || 'mainnet' },
        { label: 'DATABASE', value: 'NONE', note: 'RPC-first' },
        { label: 'LOOKUP', value: 'CORE INDEX', note: 'address history' }
      ]) +
      '<section class="address-lookup-panel">' +
        '<span class="address-lookup-eyebrow">42-COIN ADDRESS</span>' +
        '<h3>Open an address</h3>' +
        '<p>Enter a 42-coin address to view balance, indexed transactions, UTXOs, and asset positions reported by Core.</p>' +
        '<form id="address-lookup-form" class="address-lookup-form">' +
          '<input id="address-lookup-input" autocomplete="off" spellcheck="false" placeholder="42-coin address" aria-label="42-coin address">' +
          '<button type="submit">OPEN ADDRESS ↗</button>' +
        '</form>' +
        '<div id="address-lookup-notice" class="ledger-warning hidden"></div>' +
      '</section>' +
    '</div>';

  const form = document.querySelector('#address-lookup-form');
  const input = document.querySelector('#address-lookup-input');
  const notice = document.querySelector('#address-lookup-notice');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const query = input.value.trim();
    if (!query) {
      notice.textContent = 'Enter a 42-coin address.';
      notice.classList.remove('hidden');
      return;
    }

    notice.classList.add('hidden');
    try {
      const result = await api('/api/search?q=' + encodeURIComponent(query));
      if (result.type !== 'address') {
        notice.textContent = 'That value was not recognized as a 42-coin address.';
        notice.classList.remove('hidden');
        return;
      }
      location.href = '/address/' + encodeURIComponent(result.target);
    } catch (error) {
      notice.textContent = error.message;
      notice.classList.remove('hidden');
    }
  });
}


function copyButton(value, label) {
  return '<button type="button" class="copy-value" data-copy="' + esc(value) + '" aria-label="Copy ' + esc(label) + '">Copy</button>';
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest?.('button[data-copy]');
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.textContent = 'Copied';
  } catch { button.textContent = 'Copy failed'; }
  setTimeout(() => { if (button.isConnected) button.textContent = 'Copy'; }, 2000);
});

function addressPager(address, page, pages, key, otherPage, anchor) {
  const otherKey = key === 'page' ? 'utxo_page' : 'page';
  const base = '/address/' + encodeURIComponent(address);
  const href = target => base + '?' + key + '=' + target + '&' + otherKey + '=' + otherPage + '#' + anchor;
  const link = (target, label, enabled) => enabled ? '<a href="' + href(target) + '">' + label + '</a>' : '<span aria-disabled="true">' + label + '</span>';
  return '<nav class="rail-pagination address-pagination" aria-label="' + (key === 'page' ? 'Transaction' : 'Unspent output') + ' pages">' +
    link(1, 'First', page > 1) + link(page - 1, '← Prev', page > 1) +
    '<form method="get" action="' + base + '#' + anchor + '"><label>Page <input aria-label="' + (key === 'page' ? 'Transaction' : 'Unspent output') + ' page" type="number" name="' + key + '" min="1" max="' + pages + '" value="' + page + '"></label>' +
    '<span> / ' + number(pages) + '</span><input type="hidden" name="' + otherKey + '" value="' + otherPage + '"><button type="submit">Go</button></form>' +
    link(page + 1, 'Next →', page < pages) + link(pages, 'Last', page < pages) + '</nav>';
}

async function renderAddress(address) {
  renderLoading('Reading address index from 42-coin Core');

  const params = new URLSearchParams(location.search);
  const requestedPage = Number(params.get('page') || 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 && requestedPage <= 1000000 ? requestedPage : 1;
  const rawUtxoPage = Number(params.get('utxo_page') || 1);
  const utxoPage = Number.isSafeInteger(rawUtxoPage) && rawUtxoPage > 0 && rawUtxoPage <= 1000000 ? rawUtxoPage : 1;
  const data = await api('/api/address/' + encodeURIComponent(address) + '?page=' + page + '&utxo_page=' + utxoPage);
  setRpcState('online', 'Core online');
  document.title = 'Address ' + data.address + ' · 42-coin Explorer';

  const balance = data.history?.balance;
  const txids = Array.isArray(data.history?.txids) ? data.history.txids : [];
  const totalTransactions = data.history?.txidsTotal ?? null;
  const txOffset = data.history?.txOffset || 0;
  const currentPage = Math.floor(txOffset / 40) + 1;
  const totalPages = Math.max(1, Math.ceil((totalTransactions || 0) / 40));
  const pagination = data.history?.txidsAvailable
    ? addressPager(address, currentPage, totalPages, 'page', utxoPage, 'activity') : '';
  const utxoTotal = data.history?.utxosTotal ?? null;
  const currentUtxoPage = Math.floor((data.history?.utxoOffset || 0) / 30) + 1;
  const utxoPages = Math.max(1, Math.ceil((utxoTotal || 0) / 30));
  const utxoPagination = data.history?.utxosAvailable
    ? addressPager(address, currentUtxoPage, utxoPages, 'utxo_page', currentPage, 'unspent') : '';
  const details = new Map((data.history?.transactions || []).map(row => [row.txid, row]));
  const utxos = Array.isArray(data.history?.utxos) ? data.history.utxos : [];
  const assetBalances = data.assets?.available && data.assets?.balances && typeof data.assets.balances === 'object'
    ? Object.entries(data.assets.balances)
    : [];

  const assetRows = assetBalances.length
    ? assetBalances.map(([name, amount]) =>
        '<a class="ledger-row asset-ledger-row" href="/asset/' + encodeURIComponent(name) + '">' +
          '<span class="asset-inline-type">' + esc(assetType(name)) + '</span>' +
          '<strong>' + esc(name) + '</strong>' +
          '<span class="asset-inline-balance">' + esc(amount) + '</span>' +
          '<span class="ledger-open">↗</span>' +
        '</a>'
      ).join('')
    : '<div class="ledger-empty">' + (data.assets?.available ? 'No indexed asset balances.' : 'Asset balances unavailable.') + '</div>';

  const txRows = txids.length
    ? txids.map((txid, index) => {
      const detail = details.get(txid);
      const info = detail?.available
        ? '<span class="address-tx-facts"><time>' + esc(detail.time ? new Date(detail.time * 1000).toLocaleString() : 'Date unavailable') + '</time>' +
          '<strong>' + esc(detail.direction === 'sent' ? 'Sent' : detail.direction === 'received' ? 'Received' : 'No net change') +
          ' ' + esc(yerb(detail.amountYerb, 3)) + ' 42</strong><span>' + number(detail.confirmations) + ' confirmations</span></span>'
        : '<span class="address-tx-facts">Transaction details unavailable</span>';
      return '<div class="address-activity-row"><a class="ledger-row tx-ledger-row" href="/tx/' + encodeURIComponent(txid) + (detail?.blockHash ? '?block=' + encodeURIComponent(detail.blockHash) : '') + '">' +
        '<span class="ledger-index">' + String(txOffset + index + 1).padStart(2, '0') + '</span>' +
        '<span class="ledger-row-label">TX</span><span class="address-tx-content"><code title="' + esc(txid) + '">' + esc(txid) + '</code>' + info + '</span>' +
        '<span class="ledger-open">↗</span></a>' + copyButton(txid, 'transaction ID') + '</div>';
    }).join('')
    : '<div class="ledger-empty">' + (data.history?.txidsAvailable ? 'No indexed transactions.' : 'Transaction history unavailable.') + '</div>';

  const utxoRows = utxos.length
    ? utxos.map((utxo) =>
        '<a class="ledger-row utxo-ledger-row" href="/tx/' + encodeURIComponent(utxo.txid) + '">' +
          '<span class="ledger-row-label">UTXO</span>' +
          '<strong>' + yerb(Number(utxo.satoshis || 0) / 100000000, 3) + ' 42</strong>' +
          '<span>vout ' + number(utxo.outputIndex) + '</span>' +
          '<span>block ' + number(utxo.height) + '</span>' +
          '<code>' + esc(compactHash(utxo.txid)) + '</code>' +
          '<span class="ledger-open">↗</span>' +
        '</a>'
      ).join('')
    : '<div class="ledger-empty">' + (data.history?.utxosAvailable ? 'No unspent outputs.' : 'Unspent outputs unavailable.') + '</div>';

  const historyNotice = data.history?.limited
    ? '<div class="ledger-warning">Full transaction history is limited to the latest 100 blocks for this high-volume address. Current balance uses confirmed unspent outputs. ' + (data.history?.receivedSnapshot ? 'Lifetime received includes change and is saved through block ' + number(data.history.receivedSnapshot.height) + '.' : 'Lifetime received is being calculated in the background.') + '</div>'
    : balance && data.history?.txidsAvailable && data.history?.utxosAvailable
    ? ''
    : '<div class="ledger-warning">Some address data is unavailable from Core. Unavailable values are not zero balances. Try again shortly.</div>';

  app.innerHTML =
    ledgerHeader('42-COIN ADDRESS', addressLabel(data.address) || 'Address', data.address, '<a href="/">LIVE CHAIN</a><a href="/rewards?address=' + encodeURIComponent(data.address) + '">PAYOUT HISTORY</a>' + copyButton(data.address, 'address')) +
    watchedAddressNote(data.address) +
    '<details class="address-qr"><summary>Show address QR code</summary><img width="200" height="200" loading="lazy" src="/api/qr/' + encodeURIComponent(data.address) + '" alt="QR code for ' + esc(data.address) + '"><p>' + esc(data.address) + '</p></details>' +
    historyNotice +
    '<div class="address-summary">' + telemetryRail([
      { label: 'BALANCE', value: balance?.balanceYerb == null ? 'Unavailable' : yerb(balance.balanceYerb, 3) + ' 42', note: balance?.source === 'unspent outputs' ? 'from confirmed UTXOs' : 'current' },
      { label: 'RECEIVED', value: balance?.receivedYerb == null ? 'Unavailable' : yerb(balance.receivedYerb, 3) + ' 42', note: data.history?.receivedSnapshot ? 'through block ' + number(data.history.receivedSnapshot.height) : 'lifetime' },
      { label: data.history?.limited ? 'RECENT TRANSACTIONS' : 'TRANSACTIONS', value: totalTransactions === null ? '—' : number(totalTransactions), note: data.history?.limited ? 'latest 100 blocks' : 'indexed' },
      { label: 'UTXOS', value: utxoTotal === null ? '—' : number(utxoTotal), note: 'unspent' },
      { label: 'ASSETS', value: data.assets?.available ? number(assetBalances.length) : 'Unavailable', note: 'positions' }
    ]) + '</div>' +
    '<section class="split-ledger">' +
      '<div class="ledger-pane">' +
        railHeading('PORTFOLIO', 'Native assets', data.assets?.available ? number(assetBalances.length) + ' positions' : 'Unavailable') +
        '<div class="ledger-list">' + assetRows + '</div>' +
      '</div>' +
      '<div class="ledger-pane" id="unspent">' +
        railHeading('AVAILABLE VALUE', 'Unspent outputs', utxoTotal === null ? 'Unavailable' : number(utxoTotal) + ' UTXOs') +
        utxoPagination + '<div class="ledger-list">' + utxoRows + '</div>' + utxoPagination +
      '</div>' +
    '</section>' +
    '<section class="ledger-section" id="activity">' +
      railHeading('ACTIVITY', 'Address transactions', totalTransactions === null ? 'History unavailable' : number(totalTransactions) + (data.history?.limited ? ' in blocks ' + number(data.history.startHeight) + '–' + number(data.history.endHeight) : ' indexed') + ' · newest first') +
      '<p class="address-activity-note">Amounts are the net change in this address’s native 42 balance, including change and fees. Dates use your local time.</p>' +
      pagination +
      '<div class="ledger-list">' + txRows + '</div>' +
      pagination +
    '</section>';
  void updateWatchedAddressNote();
  if (['#activity', '#unspent'].includes(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}


function assetType(name) {
  if (name.endsWith('!')) return 'Owner';
  if (name.startsWith('$')) return 'Restricted';
  if (name.startsWith('#')) return 'Qualifier';
  if (name.includes('#')) return 'Unique';
  if (name.includes('/')) return 'Sub-asset';
  return 'Root';
}
function assetAmount(value, units = null) {
  if (value === null || value === undefined || value === '') return '—';
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return String(value);

  const digits = Number.isInteger(Number(units))
    ? Math.min(8, Math.max(0, Number(units)))
    : 8;

  return parsed.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits
  });
}

function assetMetadataLink(asset) {
  const ref = asset?.metadataRef;
  if (!ref?.value) return '<span class="muted">—</span>';

  if (ref.type === 'ipfs') {
    const href = 'https://ipfs.io/ipfs/' + encodeURIComponent(ref.value);
    return '<a class="metadata-link" href="' + href + '" target="_blank" rel="noopener noreferrer">IPFS ↗</a>';
  }

  if (ref.type === 'txid' && /^[0-9a-fA-F]{64}$/.test(ref.value)) {
    return '<a class="metadata-link" href="/tx/' + encodeURIComponent(ref.value) + '">TXID</a>';
  }

  return '<span class="mono">' + esc(ref.value) + '</span>';
}

function assetListHref(params, page) {
  const next = new URLSearchParams();
  const q = (params.get('q') || '').trim();
  const type = params.get('type') || '';
  const metadata = params.get('metadata') || '';
  const reissuable = params.get('reissuable') || '';
  const sort = params.get('sort') || 'name';

  if (q) next.set('q', q);
  if (type) next.set('type', type);
  if (metadata) next.set('metadata', metadata);
  if (reissuable) next.set('reissuable', reissuable);
  if (sort && sort !== 'name') next.set('sort', sort);
  if (page > 1) next.set('page', String(page));

  const query = next.toString();
  return '/assets' + (query ? '?' + query : '');
}

async function renderAssets() {
  renderLoading('Reading 42-coin asset index');

  const params = new URLSearchParams(location.search);
  const query = (params.get('q') || '').trim();
  const type = params.get('type') || '';
  const metadata = params.get('metadata') || '';
  const reissuable = params.get('reissuable') || '';
  const sort = params.get('sort') || 'name';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);

  const request = new URLSearchParams({
    q: query,
    type,
    metadata,
    reissuable,
    sort,
    page: String(page),
    count: '25'
  });

  const data = await api('/api/assets?' + request.toString());
  setRpcState('online', 'Core online');
  document.title = 'Assets · 42-coin Explorer';

  const rows = data.items.length
    ? data.items.map((asset) =>
        '<a class="asset-matrix-row" href="/asset/' + encodeURIComponent(asset.name) + '">' +
          '<span class="asset-inline-type">' + esc(asset.type || assetType(asset.name)) + '</span>' +
          '<strong>' + esc(asset.name) + '</strong>' +
          '<span><small>SUPPLY</small>' + assetAmount(asset.amount, asset.units) + '</span>' +
          '<span><small>HOLDERS</small>' + (asset.holders === null ? '—' : number(asset.holders)) + '</span>' +
          '<span><small>UNITS</small>' + number(asset.units) + '</span>' +
          '<span class="asset-state">' + (asset.metadataRef?.value ? 'META' : '—') + ' / ' + (Number(asset.reissuable) ? 'REISSUE' : 'FIXED') + '</span>' +
          '<span class="ledger-open">↗</span>' +
        '</a>'
      ).join('')
    : '<div class="ledger-empty">No assets matched these filters.</div>';

  const pagination =
    '<div class="rail-pagination">' +
      (data.page > 1 ? '<a href="' + assetListHref(params, data.page - 1) + '">← PREV</a>' : '<span></span>') +
      '<span>PAGE ' + number(data.page) + ' / ' + number(data.totalPages) + '</span>' +
      (data.page < data.totalPages ? '<a href="' + assetListHref(params, data.page + 1) + '">NEXT →</a>' : '<span></span>') +
    '</div>';

  app.innerHTML =
    ledgerHeader('ASSET INDEX', '42-coin assets', number(data.total) + ' matching assets', '<a href="/">LIVE CHAIN</a>') +
    '<section id="asset-summary">' +
      telemetryRail([
        { label: 'INDEX', value: 'LIVE', note: 'assetindex' },
        { label: 'ASSETS', value: number(data.total), note: 'current view' },
        { label: 'HOLDERS', value: '…', note: 'aggregate' },
        { label: 'SOURCE', value: 'CORE', note: 'direct RPC' }
      ]) +
    '</section>' +
    '<form class="rail-filter" action="/assets" method="get" role="search">' +
      '<input name="q" value="' + esc(query) + '" placeholder="Search asset names">' +
      '<select name="type"><option value="">ALL TYPES</option>' +
        ['Root','Sub-asset','Unique','Qualifier','Restricted','Owner'].map((value) =>
          '<option value="' + value + '"' + (type === value ? ' selected' : '') + '>' + value.toUpperCase() + '</option>').join('') +
      '</select>' +
      '<select name="metadata"><option value="">ANY META</option><option value="yes"' + (metadata === 'yes' ? ' selected' : '') + '>HAS META</option><option value="no"' + (metadata === 'no' ? ' selected' : '') + '>NO META</option></select>' +
      '<select name="reissuable"><option value="">ANY SUPPLY</option><option value="yes"' + (reissuable === 'yes' ? ' selected' : '') + '>REISSUABLE</option><option value="no"' + (reissuable === 'no' ? ' selected' : '') + '>FIXED</option></select>' +
      '<select name="sort"><option value="name"' + (sort === 'name' ? ' selected' : '') + '>NAME</option><option value="supply-desc"' + (sort === 'supply-desc' ? ' selected' : '') + '>SUPPLY ↓</option><option value="supply-asc"' + (sort === 'supply-asc' ? ' selected' : '') + '>SUPPLY ↑</option></select>' +
      '<button type="submit">FILTER</button>' +
    '</form>' +
    '<section class="ledger-section">' +
      railHeading('ASSET MATRIX', 'On-chain catalog', number(data.items.length) + ' shown') +
      '<div class="asset-matrix">' + rows + '</div>' +
      pagination +
    '</section>';

  api('/api/assets/stats').then((stats) => {
    const summary = document.querySelector('#asset-summary');
    if (!summary) return;
    summary.innerHTML = telemetryRail([
      { label: 'INDEX', value: stats.ready ? 'LIVE' : 'CHECK', note: 'assetindex' },
      { label: 'ASSETS', value: number(stats.indexedAssets), note: 'whole directory' },
      { label: 'HOLDERS', value: number(stats.indexedHolders), note: 'relationships' },
      { label: 'SOURCE', value: 'CORE', note: 'direct RPC' }
    ]);
  }).catch(() => {});
}


function browserIpfsUrl(cid) {
  let canonical = String(cid || '');
  if (/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(canonical)) {
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let value = 0n;
    for (const char of canonical) value = value * 58n + BigInt(alphabet.indexOf(char));
    const hex = value.toString(16).padStart(68, '0');
    const bytes = [1, 112, ...hex.match(/../g).map(byte => parseInt(byte, 16))];
    const base32 = 'abcdefghijklmnopqrstuvwxyz234567';
    let bits = 0, accumulator = 0, encoded = '';
    for (const byte of bytes) {
      accumulator = (accumulator << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        encoded += base32[(accumulator >>> bits) & 31];
      }
    }
    if (bits) encoded += base32[(accumulator << (5 - bits)) & 31];
    canonical = 'b' + encoded;
  }
  // Subdomain labels cannot exceed 63 characters.
  if (/^b[a-z2-7]{10,62}$/.test(canonical)) {
    return 'https://' + canonical + '.ipfs.inbrowser.link/';
  }
  return 'https://ipfs.io/ipfs/' + encodeURIComponent(canonical);
}

function initializeAssetPreview(url) {
  const image = app.querySelector('.ipfs-image');
  const status = app.querySelector('.ipfs-preview-status');
  const retry = app.querySelector('.ipfs-preview-retry');
  if (!image || !status || !retry) return;
  const load = () => {
    image.hidden = true;
    status.hidden = false;
    status.textContent = 'Loading image from IPFS… Large animations may take longer.';
    retry.hidden = true;
    image.src = url;
  };
  image.addEventListener('load', () => {
    image.hidden = false;
    status.hidden = true;
    retry.hidden = true;
  });
  image.addEventListener('error', () => {
    image.hidden = true;
    status.hidden = false;
    status.textContent = 'Preview unavailable. The gateways could not return a supported image. Try again or open the content in the browser gateway.';
    retry.hidden = false;
  });
  retry.addEventListener('click', load);
  load();
}

async function renderAsset(name) {
  renderLoading('Reading asset data from 42-coin Core');

  const holderPage = Math.max(1, Math.min(1000000, Number(new URLSearchParams(location.search).get('page')) || 1));
  const data = await api('/api/asset/' + encodeURIComponent(name) + '?page=' + holderPage);
  setRpcState('online', 'Core online');
  document.title = data.name + ' · Asset · 42-coin Explorer';

  const metadata = data.metadata || {};
  const holders = data.holders?.items || [];
  const supply = Number(metadata.amount || 0);
  const maxBalance = Math.max(0.00000001, ...holders.map((holder) => Number(holder.balance || 0)));

  const holderRows = holders.length
    ? holders.map((holder, index) => {
        const balance = Number(holder.balance || 0);
        const ownership = supply > 0 ? (balance / supply) * 100 : 0;
        const level = scaleLevel(balance, maxBalance);
        return '<a class="holder-rail-row" href="/address/' + encodeURIComponent(holder.address) + '">' +
          '<span class="ledger-index">' + String(((data.holders.page || 1) - 1) * 100 + index + 1).padStart(2, '0') + '</span>' +
          '<code>' + esc(holder.address) + '</code>' +
          '<strong>' + assetAmount(holder.balance, metadata.units) + '</strong>' +
          '<span>' + ownership.toFixed(2) + '%</span>' +
          '<i class="holder-microbar level-' + level + '"></i>' +
        '</a>';
      }).join('')
    : '<div class="ledger-empty">' + esc(data.holders?.unavailableReason || 'No holder balances returned.') + '</div>';

  const ipfsHash = metadata.ipfs_hash || null;
  const txidHash = metadata.txid_hash || metadata.txid || null;
  const metadataValue = ipfsHash || txidHash || null;
  const metadataType = ipfsHash ? 'IPFS' : (txidHash ? 'TXID' : 'NONE');
  const ipfsUrl = ipfsHash ? browserIpfsUrl(ipfsHash) : null;
  const ipfsPreviewUrl = ipfsHash ? '/api/ipfs-preview/' + encodeURIComponent(ipfsHash) : null;
  const metadataRefHtml = ipfsUrl
    ? '<a class="asset-ipfs-ref" href="' + ipfsUrl + '" target="_blank" rel="noopener noreferrer">' +
        '<code>' + esc(ipfsHash) + '</code><span>OPEN IPFS ↗</span>' +
      '</a>'
    : (txidHash && /^[0-9a-fA-F]{64}$/.test(txidHash)
      ? '<a class="asset-ipfs-ref" href="/tx/' + encodeURIComponent(txidHash) + '">' +
          '<code>' + esc(txidHash) + '</code><span>OPEN TX ↗</span>' +
        '</a>'
      : '<code>' + esc(metadataValue || '—') + '</code>');

  const ipfsPreview = ipfsUrl
    ? '<section class="ipfs-display">' +
        '<div class="ipfs-display-head">' +
          '<div><span>IPFS CONTENT</span><strong>Asset metadata preview</strong></div>' +
          '<a href="' + ipfsUrl + '" target="_blank" rel="noopener noreferrer">OPEN IN BROWSER GATEWAY ↗</a>' +
        '</div>' +
        '<div class="ipfs-frame-shell ipfs-image-shell">' +
          '<p class="ipfs-preview-status" role="status" aria-live="polite">Loading image from IPFS…</p>' +
          '<img class="ipfs-image" hidden alt="' + esc(data.name) + ' IPFS asset content" decoding="async">' +
          '<button class="ipfs-preview-retry" type="button" hidden>Try again</button>' +
        '</div>' +
        '<div class="ipfs-display-foot"><code>' + esc(ipfsHash) + '</code><span>IMAGE PREVIEW · IPFS CONTENT</span></div>' +
      '</section>'
    : '';

  app.innerHTML =
    ledgerHeader('ASSET', data.name, assetType(data.name), '<a href="/assets">ASSET INDEX</a><a href="/">LIVE CHAIN</a>') +
    telemetryRail([
      { label: 'SUPPLY', value: assetAmount(metadata.amount, metadata.units), note: 'issued' },
      { label: 'UNITS', value: number(metadata.units), note: 'precision' },
      { label: 'HOLDERS', value: data.holders?.total === null ? '—' : number(data.holders?.total), note: 'indexed' },
      { label: 'REISSUABLE', value: Number(metadata.reissuable) ? 'YES' : 'NO', note: assetType(data.name) },
      { label: 'METADATA', value: metadataType, note: metadataValue ? compactHash(metadataValue) : 'none' }
    ]) +
    '<section class="asset-facts-rail">' +
      '<div><span>ISSUANCE BLOCK</span><strong>' + (data.issuance?.blockHeight !== null && data.issuance?.blockHeight !== undefined ? number(data.issuance.blockHeight) : '—') + '</strong></div>' +
      '<div><span>VERIFIER</span><code>' + esc(metadata.verifier_string || '—') + '</code></div>' +
      '<div><span>METADATA REF</span>' + metadataRefHtml + (metadataValue ? copyButton(metadataValue, 'metadata reference') : '') + '</div>' +
    '</section>' +
    ipfsPreview +
    '<section class="ledger-section">' +
      railHeading('OWNERSHIP RAIL', 'Asset holders', data.holders?.total === null ? 'availability unknown' : number(data.holders?.total) + ' total') +
      '<p>Core address order · up to 100 holders per page.</p>' +
      '<div class="holder-rail">' + holderRows + '</div>' +
      '<nav class="rail-pagination" aria-label="Asset holder pages">' +
      ((data.holders.page || 1) > 1 ? '<a href="/asset/' + encodeURIComponent(name) + '?page=' + (data.holders.page - 1) + '">← Prev</a>' : '<span></span>') +
      '<span>Page ' + number(data.holders.page || 1) + ' / ' + number(data.holders.totalPages || 1) + '</span>' +
      ((data.holders.page || 1) < data.holders.totalPages ? '<a href="/asset/' + encodeURIComponent(name) + '?page=' + (data.holders.page + 1) + '">Next →</a>' : '<span></span>') + '</nav>' +
    '</section>';
  if (ipfsPreviewUrl) initializeAssetPreview(ipfsPreviewUrl);
}


function shortService(value) {
  return value || '—';
}

function compactMiddle(value, lead = 9, tail = 7) {
  const text = String(value || '');
  if (text.length <= lead + tail + 1) return text;
  return text.slice(0, lead) + '…' + text.slice(-tail);
}

function smartnodeStatusClass(status) {
  if (status === 'ENABLED') return 'status-enabled';
  if (status === 'POSE_BANNED') return 'status-banned';
  return 'status-unknown';
}

function smartnodeListHref(params, page) {
  const next = new URLSearchParams();
  const q = (params.get('q') || '').trim();
  const status = params.get('status') || 'ENABLED';
  const collateral = params.get('collateral') || '';
  const sort = params.get('sort') || 'pay-age-asc';

  if (q) next.set('q', q);
  if (status && status !== 'ENABLED') next.set('status', status);
  if (collateral) next.set('collateral', collateral);
  if (sort && sort !== 'pay-age-asc') next.set('sort', sort);
  if (page > 1) next.set('page', String(page));

  const query = next.toString();
  return '/smartnodes' + (query ? '?' + query : '');
}

function smartnodeSortHref(params, key) {
  const current = params.get('sort') || 'pay-age-asc';
  const nextSort = current === key + '-asc' ? key + '-desc' : key + '-asc';
  const next = new URLSearchParams();

  const q = (params.get('q') || '').trim();
  const status = params.get('status') || 'ENABLED';
  const collateral = params.get('collateral') || '';

  if (q) next.set('q', q);
  if (status && status !== 'ENABLED') next.set('status', status);
  if (collateral) next.set('collateral', collateral);
  next.set('sort', nextSort);

  return '/smartnodes?' + next.toString();
}

function smartnodeSortHeader(label, key, currentSort) {
  const activeAsc = currentSort === key + '-asc';
  const activeDesc = currentSort === key + '-desc';
  const arrow = activeAsc ? '↑' : (activeDesc ? '↓' : '↕');
  const activeClass = activeAsc || activeDesc ? ' active' : '';

  return '<a class="sort-header' + activeClass + '" href="' +
    smartnodeSortHref(new URLSearchParams(location.search), key) +
    '" title="Sort by ' + esc(label) + '">' +
    '<span>' + esc(label) + '</span><span class="sort-arrow" aria-hidden="true">' + arrow + '</span>' +
    '</a>';
}

async function renderSmartnodes() {
  renderLoading('Reading smartnodes from 42-coin Core');

  const params = new URLSearchParams(location.search);
  const request = new URLSearchParams({
    q: (params.get('q') || '').trim(),
    status: params.get('status') || 'ENABLED',
    collateral: params.get('collateral') || '',
    sort: params.get('sort') || 'pay-age-asc',
    page: String(Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1)),
    count: '50'
  });

  const data = await api('/api/smartnodes?' + request.toString());
  setRpcState('online', 'Core online');
  document.title = 'Smartnodes · 42-coin Explorer';

  const collateralOptions = Object.entries(data.collateralCounts || {})
    .filter(([amount]) => amount !== 'unknown')
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([amount, count]) =>
      '<option value="' + esc(amount) + '"' + (request.get('collateral') === amount ? ' selected' : '') +
      '>' + number(amount) + ' 42 (' + number(count) + ')</option>'
    ).join('');

  const enabled = Number(data.network?.enabled || 0);
  const total = Number(data.network?.total || 0);
  const poseBanned = Number(data.network?.poseBanned || 0);

  const collateralRail = Object.entries(data.collateralCounts || {})
    .filter(([amount]) => amount !== 'unknown')
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([amount, count]) =>
      '<span><b>' + number(amount) + '</b><small>42</small><strong>' + number(count) + '</strong></span>'
    ).join('');

  const nodeRows = data.items.length
    ? data.items.map((node) => {
        const payout = node.payoutAddress
          ? '<a class="mono node-payout" title="' + esc(node.payoutAddress) + '" href="/address/' + encodeURIComponent(node.payoutAddress) + '">' + esc(node.payoutAddress) + '</a>'
          : '<span class="muted">—</span>';
        return '<div class="node-stream-row">' +
          '<span class="node-status-dot ' + smartnodeStatusClass(node.status) + '"></span>' +
          '<span class="node-pay-rank">' + (node.paymentAgeRank === null ? '—' : number(node.paymentAgeRank)) + '</span>' +
          '<span class="node-service"><b>' + esc(shortService(node.service)) + '</b><code>' + esc(compactHash(node.proTxHash || node.outpoint)) + '</code></span>' +
          '<span class="node-payout-wrap"><small>42-COIN PAYOUT</small>' + payout + '</span>' +
          '<span class="node-collateral"><b>' + (node.collateralAmount === null ? '—' : number(node.collateralAmount)) + '</b><small>42</small></span>' +
          '<span class="node-paid"><small>LAST PAID</small><b>' + (Number(node.lastPaidBlock) > 0 ? 'BLOCK ' + number(node.lastPaidBlock) : 'NEVER') + '</b></span>' +
          '<span class="node-pose"><small>POSE</small><b>' + number(node.PoSePenalty) + '</b></span>' +
          '<span class="smartnode-status ' + smartnodeStatusClass(node.status) + '">' + esc(node.status) + '</span>' +
        '</div>';
      }).join('')
    : '<div class="ledger-empty">No smartnodes matched these filters.</div>';

  const pageLinks =
    '<div class="rail-pagination">' +
      (data.page > 1 ? '<a href="' + smartnodeListHref(params, data.page - 1) + '">← PREV</a>' : '<span></span>') +
      '<span>PAGE ' + number(data.page) + ' / ' + number(data.totalPages) + '</span>' +
      (data.page < data.totalPages ? '<a href="' + smartnodeListHref(params, data.page + 1) + '">NEXT →</a>' : '<span></span>') +
    '</div>';

  app.innerHTML =
    ledgerHeader('SMARTNODE NETWORK', 'Smartnodes', number(enabled) + ' enabled', '<a href="/node-map?view=smartnodes">NETWORK MAP ↗</a><a href="/rewards">PAYOUT HISTORY</a><a href="/">LIVE CHAIN</a>') +
    telemetryRail([
      { label: 'ENABLED', value: number(enabled), note: total ? ((enabled / total) * 100).toFixed(1) + '%' : '—' },
      { label: 'REGISTERED', value: number(total), note: 'deterministic' },
      { label: 'POSE BANNED', value: number(poseBanned), note: 'current' },
      { label: 'PROTOCOL', value: data.protocolVersion === null ? '—' : number(data.protocolVersion), note: 'local Core' }
    ]) +
    '<section class="collateral-rail"><span class="rail-label">COLLATERAL</span>' + collateralRail + '</section>' +
    '<form class="rail-filter smartnode-rail-filter" action="/smartnodes" method="get">' +
      '<input name="q" value="' + esc(request.get('q')) + '" placeholder="IP, payout address, ProTx…">' +
      '<select name="status"><option value="ENABLED"' + (request.get('status') === 'ENABLED' ? ' selected' : '') + '>ENABLED</option><option value="ALL"' + (request.get('status') === 'ALL' ? ' selected' : '') + '>ALL</option><option value="POSE_BANNED"' + (request.get('status') === 'POSE_BANNED' ? ' selected' : '') + '>POSE BANNED</option></select>' +
      '<select name="collateral"><option value="">ALL COLLATERAL</option>' + collateralOptions + '</select>' +
      '<select name="sort"><option value="pay-age-asc"' + (request.get('sort') === 'pay-age-asc' ? ' selected' : '') + '>PAY AGE ↑</option><option value="pay-age-desc"' + (request.get('sort') === 'pay-age-desc' ? ' selected' : '') + '>PAY AGE ↓</option><option value="collateral-desc"' + (request.get('sort') === 'collateral-desc' ? ' selected' : '') + '>COLLATERAL ↓</option><option value="last-paid-asc"' + (request.get('sort') === 'last-paid-asc' ? ' selected' : '') + '>LAST PAID ↑</option><option value="registered-asc"' + (request.get('sort') === 'registered-asc' ? ' selected' : '') + '>REGISTERED ↑</option></select>' +
      '<button type="submit">FILTER</button>' +
    '</form>' +
    '<section class="ledger-section">' +
      railHeading('NODE STREAM', number(data.total) + ' matching smartnodes', 'pay age · service · payout · collateral · state') +
      '<div class="node-stream-head"><span></span><span>RANK</span><span>SERVICE / PROTX</span><span>42-COIN PAYOUT</span><span>COLLATERAL</span><span>LAST PAID</span><span>POSE</span><span>STATUS</span></div>' +
      '<div class="node-stream">' + nodeRows + '</div>' +
      pageLinks +
    '</section>';
}


function networkMapSeverity(status) {
  const order = {
    'online': 1,
    'slow': 2,
    'penalized': 3,
    'offline': 4,
    'pose-banned': 5
  };
  return order[status] || 0;
}

function networkMapHasGeo(item) {
  return Boolean(
    item?.geo
    && Number.isFinite(Number(item.geo.latitude))
    && item.geo.latitude !== null && item.geo.longitude !== null
    && item.geo.latitude !== '' && item.geo.longitude !== ''
    && Number.isFinite(Number(item.geo.longitude))
    && Math.abs(Number(item.geo.latitude)) <= 90 && Math.abs(Number(item.geo.longitude)) <= 180
  );
}

function networkMapMatchesFilter(item, filter) {
  if (filter === 'reachable') {
    return ['online', 'slow', 'penalized'].includes(item.status);
  }

  if (filter === 'unlocated') return !networkMapHasGeo(item);
  if (['online', 'slow', 'penalized'].includes(filter)) return item.status === filter;
  if (filter === 'offline') return item.status === 'offline';
  if (filter === 'pose-banned') return item.status === 'pose-banned';
  if (filter === 'plotted') return networkMapHasGeo(item);

  if (filter === 'countries') {
    return networkMapHasGeo(item) && Boolean(item.geo.countryCode || item.geo.country);
  }

  return true;
}

function networkMapSearch(items, filter, query, country) {
  const needle = String(query || '').trim().toLowerCase();
  return items.filter(item => networkMapMatchesFilter(item, filter)
    && (!country || String(item.geo?.countryCode || item.geo?.country || '') === country)
    && (!needle || [item.service, item.id, item.payoutAddress, item.geo?.city, item.geo?.region, item.geo?.country, item.geo?.countryCode, item.geo?.isp]
      .some(value => String(value || '').toLowerCase().includes(needle))));
}

function networkMapFilterLabel(filter) {
  const labels = {
    all: 'all nodes',
    countries: 'nodes with country data',
    reachable: 'reachable nodes',
    offline: 'offline nodes',
    'pose-banned': 'PoSe-banned nodes',
    plotted: 'geolocated nodes', unlocated: 'nodes without location data', online: 'online nodes', slow: 'slow nodes', penalized: 'penalized nodes'
  };
  return labels[filter] || labels.all;
}

function networkMapClusters(items) {
  const groups = new Map();

  for (const item of items) {
    if (!networkMapHasGeo(item)) continue;

    const latitude = Number(item.geo.latitude);
    const longitude = Number(item.geo.longitude);
    const key = latitude.toFixed(2) + ',' + longitude.toFixed(2);

    if (!groups.has(key)) {
      groups.set(key, {
        latitude,
        longitude,
        city: item.geo.city || null,
        region: item.geo.region || null,
        country: item.geo.country || item.geo.countryCode || null,
        countryCode: item.geo.countryCode || null,
        isp: item.geo.isp || null,
        nodes: [],
        status: item.status
      });
    }

    const group = groups.get(key);
    group.nodes.push(item);

    if (networkMapSeverity(item.status) > networkMapSeverity(group.status)) {
      group.status = item.status;
    }
  }

  return [...groups.values()];
}

function networkMapPinPosition(latitude, longitude) {
  const left = ((Number(longitude) + 180) / 360) * 100;
  const top = ((90 - Number(latitude)) / 180) * 100;

  return {
    left: Math.max(0, Math.min(100, left)),
    top: Math.max(0, Math.min(100, top))
  };
}

function networkMapLocationLabel(cluster) {
  return [cluster.city, cluster.region, cluster.country]
    .filter(Boolean)
    .filter((value, index, array) => array.indexOf(value) === index)
    .join(', ') || 'Approximate location';
}

function networkMapNodeDetail(node, view) {
  const service = esc(node.service || node.id || 'Unknown node');
  const status = esc(String(node.status || 'unknown').replaceAll('-', ' '));

  if (view === 'peers') {
    return '<div class="map-node-row">' +
      '<div><strong class="mono">' + service + '</strong><span class="map-node-status ' + esc(node.status) + '">' + status + '</span></div>' +
      '<small>' +
        (node.inbound ? 'Inbound' : 'Outbound') +
        (node.subversion ? ' · ' + esc(node.subversion) : '') +
        (Number.isFinite(Number(node.pingTime)) ? ' · ' + Math.round(Number(node.pingTime) * 1000) + ' ms' : '') +
      '</small>' +
    '</div>';
  }

  const payout = node.payoutAddress
    ? '<a href="/address/' + encodeURIComponent(node.payoutAddress) + '">' + esc(compactMiddle(node.payoutAddress, 10, 7)) + '</a>'
    : '—';

  return '<div class="map-node-row">' +
    '<div><strong class="mono">' + service + '</strong><span class="map-node-status ' + esc(node.status) + '">' + status + '</span></div>' +
    '<small>Collateral ' + (node.collateralAmount === null || node.collateralAmount === undefined ? '—' : number(node.collateralAmount) + ' 42') +
      ' · Payout ' + payout + '</small>' +
  '</div>';
}

function networkMapTourStops(clusters) {
  const selected = [];
  for (const cluster of [...clusters].sort((a, b) => b.nodes.length - a.nodes.length)) {
    if (selected.some(other => Math.abs(other.latitude - cluster.latitude) < 15 && Math.abs(other.longitude - cluster.longitude) < 25)) continue;
    selected.push(cluster);
    if (selected.length === 7) break;
  }
  return selected.flatMap(cluster => [cluster, null]);
}

function networkMapTourPose(cluster, width, height, scale = 2.25) {
  const point = networkMapPinPosition(cluster.latitude, cluster.longitude);
  return { scale,
    x: Math.min(0, Math.max(width * (1 - scale), width / 2 - point.left / 100 * width * scale)),
    y: Math.min(0, Math.max(height * (1 - scale), height / 2 - point.top / 100 * height * scale)) };
}

async function renderNetworkMap() {
  renderLoading('Locating 42-coin network nodes');

  const params = new URLSearchParams(location.search);
  const view = params.get('view') === 'smartnodes' ? 'smartnodes' : 'peers';
  const allowedFilters = new Set(['all', 'countries', 'reachable', 'offline', 'pose-banned', 'plotted', 'unlocated', 'online', 'slow', 'penalized']);
  let activeFilter = allowedFilters.has(params.get('filter')) ? params.get('filter') : 'all';

  const [data, mapSvg] = await Promise.all([
    api('/api/network-map?view=' + encodeURIComponent(view)),
    (mapSvgPromise ||= fetch('/world-map.svg?v=20261026-1').then(response => response.ok ? response.text() : '').catch(() => ''))
  ]);

  setRpcState('online', 'Core online');
  document.title = 'Network Map · 42-coin Explorer';

  disposeMap?.();
  disposeMap = null;
  const allItems = Array.isArray(data.items) ? data.items : [];
  let searchQuery = (params.get('q') || '').slice(0, 200);
  let countryFilter = params.get('country') || '';
  let matchingItems = [];
  const countryCounts = new Map();
  for (const item of allItems) {
    const key = item.geo?.countryCode || item.geo?.country;
    if (key) {
      const entry = countryCounts.get(key) || { name: item.geo.country || key, count: 0 };
      entry.count++; countryCounts.set(key, entry);
    }
  }
  if (!countryCounts.has(countryFilter)) countryFilter = '';
  const countryOptions = [...countryCounts].sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([key, value]) =>
    '<option value="' + esc(key) + '"' + (key === countryFilter ? ' selected' : '') + '>' + esc(value.name) + ' (' + value.count + ')</option>').join('');
  const stats = data.stats || {};
  const statDefinitions = [
    ['Total nodes', stats.totalNodes, 'all'],
    ['Countries', stats.countries, 'countries'],
    [view === 'peers' ? 'Peer IPs' : 'Active', stats.reachable, 'reachable'],
    ['Offline', stats.offline, 'offline'],
    ['PoSe banned', stats.poseBanned, 'pose-banned'],
    ['Mapped', stats.plotted, 'plotted'],
    ['No location', allItems.filter(item => !networkMapHasGeo(item)).length, 'unlocated']
  ];

  const statCards = statDefinitions.map(([label, value, filter]) =>
    '<button type="button" class="network-stat' + (activeFilter === filter ? ' active' : '') + '"' +
      ' data-map-filter="' + filter + '" title="Show ' + esc(networkMapFilterLabel(filter)) + '">' +
      '<span>' + esc(label) + '</span><strong>' + number(value) + '</strong>' +
    '</button>'
  ).join('');

  const legend = [
    ['online', 'Online'],
    ['slow', 'Slow'],
    ['penalized', 'Penalized'],
    ['offline', 'Offline'],
    ['pose-banned', 'PoSe banned']
  ].map(([status, label]) =>
    '<button type="button" class="map-legend-item" data-map-filter="' + status + '"><i class="status-' + status + '"></i>' + label + '</button>'
  ).join('');

  app.innerHTML =
    '<section class="detail-hero network-map-hero">' +
      '<div class="detail-kicker">42-coin peer geography / approximate IP locations</div>' +
      '<h2>42-coin Network Map</h2>' +
      '<div class="detail-hash">View currently connected network peers and registered Smartnodes around the world.</div>' +
      '<div class="detail-actions"><a class="text-link" href="/">← Back to live chain</a></div>' +
    '</section>' +

    '<section class="network-map-tabs">' +
      '<a class="' + (view === 'peers' ? 'active' : '') + '" href="/node-map?view=peers">Network Nodes</a>' +
      '<a class="' + (view === 'smartnodes' ? 'active' : '') + '" href="/node-map?view=smartnodes">Smartnodes</a>' +
      '<div class="map-legend">' + legend + '</div>' +
    '</section>' +

    '<section class="network-map-stats">' + statCards + '</section>' +

    '<form class="map-toolbar" id="map-filter-form">' +
      '<label>Find a node<input id="map-search" type="search" maxlength="200" placeholder="IP, city, country, provider or payout…" value="' + esc(searchQuery) + '"></label>' +
      '<label>Country<select id="map-country"><option value="">All countries</option>' + countryOptions + '</select></label>' +
      '<button type="button" id="map-clear">Clear filters</button>' +
      '<a class="map-refresh" href="/node-map?view=' + view + '">Refresh snapshot</a>' +
      '<span class="map-updated">Updated ' + esc(data.generatedAt ? new Date(data.generatedAt).toLocaleString() : 'time unavailable') + (view === 'peers' ? ' · refreshes every 12 hours' : '') + '</span>' +
    '</form>' +
    '<div class="network-map-workspace"><section class="panel network-map-panel">' +
      '<div id="network-map-canvas" class="network-map-canvas" tabindex="0" role="region" aria-label="Interactive node map. Plus and minus zoom; arrow keys pan; zero resets.">' +
        '<div id="network-map-stage" class="network-map-stage">' +
          (mapSvg ? '<div class="network-map-base" aria-hidden="true">' + mapSvg + '</div>' : '<img class="network-map-base" src="https://upload.wikimedia.org/wikipedia/commons/5/51/BlankMap-Equirectangular.svg" alt="" aria-hidden="true">') +
          '<div class="network-map-grid" aria-hidden="true"></div>' +
          '<div id="network-map-pins" class="network-map-pins"></div>' +
        '</div>' +
        '<div class="network-map-controls" aria-label="Map controls">' +
          '<button type="button" data-map-zoom="in" title="Zoom in" aria-label="Zoom in">+</button>' +
          '<button type="button" data-map-zoom="out" title="Zoom out" aria-label="Zoom out">−</button>' +
          '<button type="button" data-map-zoom="reset">Reset view</button>' +
        '</div>' +
        '<div class="network-map-hint">Select a cluster to zoom · drag to explore</div><span id="map-zoom-level" class="map-zoom-level">1.0×</span>' +
        '<div class="map-tour-controls"><button type="button" id="map-tour-toggle" aria-pressed="false">Play tour</button><span id="map-tour-location">World overview</span></div>' +
        '<aside id="network-map-detail" class="network-map-detail hidden"></aside>' +
      '</div>' +
      '<div class="network-map-foot">' +
        '<span>' + esc(data.source) + '</span>' +
        '<span id="network-map-filter-status" role="status" aria-live="polite"></span>' +
        '<span>Node locations are approximate and derived from IP geolocation. Exact operator locations are not exposed.</span>' +
        '<span>Geo: HackMyIP · Map: ' + (mapSvg ? 'Natural Earth · 1:50m · public domain' : 'Wikimedia Commons CC0') + '</span>' +
      '</div>' +
    '</section></div>';
  const canvas = document.querySelector('#network-map-canvas');
  const stage = document.querySelector('#network-map-stage');
  const pinsElement = document.querySelector('#network-map-pins');
  const detail = document.querySelector('#network-map-detail');
  const filterStatus = document.querySelector('#network-map-filter-status');

  let currentClusters = [];
  let mapView = { scale: 1, x: 0, y: 0 };
  let dragState = null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let touring = false;
  let tourVisible = false;
  let tourFrame = null;
  let tourStarted = null;
  let tourIndex = -1;
  let tourFrom = null;
  let tourTo = null;
  let tourStops = [];

  function updateTourButton() {
    const button = document.getElementById('map-tour-toggle');
    button.textContent = touring ? 'Pause tour' : 'Play tour';
    button.setAttribute('aria-pressed', String(touring));
  }
  function pauseTour() {
    touring = false; updateTourButton();
    if (tourFrame !== null) cancelAnimationFrame(tourFrame);
    tourFrame = null; tourStarted = null;
  }
  function startTour() {
    if (!touring || !tourVisible || document.hidden || tourFrame !== null || !canvas.isConnected) return;
    tourFrame = requestAnimationFrame(animateTour);
  }
  function animateTour(now) {
    tourFrame = null;
    if (!canvas.isConnected) { observer.disconnect(); return; }
    if (!touring || !tourVisible || document.hidden) { tourStarted = null; return; }
    if (tourStarted === null) {
      tourStarted = now;
      tourIndex = (tourIndex + 1) % Math.max(1, tourStops.length);
      const stop = tourStops[tourIndex];
      const rect = canvas.getBoundingClientRect();
      tourFrom = { ...mapView };
      tourTo = stop ? networkMapTourPose(stop, rect.width, rect.height) : { scale: 1, x: 0, y: 0 };
      document.getElementById('map-tour-location').textContent = stop
        ? networkMapLocationLabel(stop) + ' · ' + number(stop.nodes.length) + ' nodes'
        : 'World overview';
    }
    const progress = Math.min(1, (now - tourStarted) / 6500);
    const smooth = progress * progress * (3 - 2 * progress);
    mapView = {
      scale: tourFrom.scale + (tourTo.scale - tourFrom.scale) * smooth,
      x: tourFrom.x + (tourTo.x - tourFrom.x) * smooth,
      y: tourFrom.y + (tourTo.y - tourFrom.y) * smooth
    };
    applyMapView();
    if (now - tourStarted >= 10500) tourStarted = null;
    startTour();
  }
  const observer = new IntersectionObserver(entries => {
    tourVisible = entries[0].isIntersecting;
    if (!tourVisible) { if (tourFrame !== null) cancelAnimationFrame(tourFrame); tourFrame = null; tourStarted = null; }
    else startTour();
  }, { threshold: .15 });
  observer.observe(canvas);
  document.getElementById('map-tour-toggle').addEventListener('click', () => {
    if (touring) pauseTour();
    else { touring = true; detail.classList.add('hidden'); updateTourButton(); startTour(); }
  });
  const onMapVisibility = () => { if (canvas.isConnected) startTour(); };
  const onReducedMotion = () => { if (reducedMotion.matches) pauseTour(); };
  document.addEventListener('visibilitychange', onMapVisibility);
  reducedMotion.addEventListener('change', onReducedMotion);


  function clampMapView() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaledWidth = rect.width * mapView.scale;
    const scaledHeight = rect.height * mapView.scale;

    if (mapView.scale <= 1) {
      mapView.x = 0;
      mapView.y = 0;
      return;
    }

    mapView.x = Math.min(0, Math.max(rect.width - scaledWidth, mapView.x));
    mapView.y = Math.min(0, Math.max(rect.height - scaledHeight, mapView.y));
  }

  function applyMapView() {
    if (!stage) return;
    clampMapView();
    canvas.classList.toggle('is-zoomed', mapView.scale > 1);
    canvas.classList.toggle('map-detail-zoom', mapView.scale >= 1.6);
    canvas.classList.toggle('map-close-zoom', mapView.scale >= 2.1);
    document.getElementById('map-zoom-level').textContent = mapView.scale.toFixed(1) + '×';
    stage.style.transform =
      'translate(' + mapView.x.toFixed(2) + 'px,' + mapView.y.toFixed(2) + 'px) scale(' +
      mapView.scale.toFixed(4) + ')';

    if (pinsElement) {
      // The map stage scales geographic positions. Counter-scale the pins so
      // they grow gently with zoom instead of ballooning by the full map scale.
      const screenPinScale = Math.min(1.7, 1 + (mapView.scale - 1) * 0.1);
      const localPinScale = screenPinScale / mapView.scale;
      pinsElement.style.setProperty('--network-pin-scale', localPinScale.toFixed(4));
      pinsElement.style.setProperty('--network-pin-hover-scale', (localPinScale * 1.16).toFixed(4));
      pinsElement.dataset.mapZoom = mapView.scale.toFixed(2);
    }
  }

  function zoomMapAt(clientX, clientY, nextScale) {
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const oldScale = mapView.scale;
    const scale = Math.max(1, Math.min(8, nextScale));

    if (Math.abs(scale - oldScale) < 0.0001) return;

    const cursorX = clientX - rect.left;
    const cursorY = clientY - rect.top;
    const worldX = (cursorX - mapView.x) / oldScale;
    const worldY = (cursorY - mapView.y) / oldScale;

    mapView.scale = scale;
    mapView.x = cursorX - worldX * scale;
    mapView.y = cursorY - worldY * scale;
    applyMapView();
  }

  function zoomMapCentered(factor) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    zoomMapAt(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      mapView.scale * factor
    );
  }

  function resetMapView() {
    mapView = { scale: 1, x: 0, y: 0 };
    detail.classList.add('hidden');
    document.getElementById('map-tour-location').textContent = 'World overview';
    applyMapView();
  }

  function updateFilterUrl() {
    const url = new URL(location.href);
    if (activeFilter === 'all') url.searchParams.delete('filter');
    else url.searchParams.set('filter', activeFilter);
    if (searchQuery) url.searchParams.set('q', searchQuery); else url.searchParams.delete('q');
    if (countryFilter) url.searchParams.set('country', countryFilter); else url.searchParams.delete('country');
    history.replaceState(null, '', url.pathname + (url.searchParams.size ? '?' + url.searchParams.toString() : ''));
  }

  function updateStatButtons() {
    document.querySelectorAll('[data-map-filter]').forEach((button) => {
      button.classList.toggle('active', button.dataset.mapFilter === activeFilter);
      button.setAttribute('aria-pressed', String(button.dataset.mapFilter === activeFilter));
    });
  }

  function openCluster(index) {
    const cluster = typeof index === 'object' ? index : currentClusters[index];
    if (!cluster || !detail) return;

    const location = cluster.unlocated ? 'Location unavailable' : networkMapLocationLabel(cluster);
    const nodes = cluster.nodes.slice(0, 20);

    pauseTour();
    detail.classList.remove('hidden');
    detail.innerHTML =
      '<button class="map-detail-close" type="button" aria-label="Close">×</button>' +
      '<p class="eyebrow">APPROXIMATE LOCATION</p>' +
      '<h3>' + esc(location) + '</h3>' +
      '<div class="map-detail-meta">' +
        number(cluster.nodes.length) + (cluster.nodes.length === 1 ? ' node' : ' nodes') +
        (cluster.isp ? ' · ' + esc(cluster.isp) : '') +
      '</div>' +
      '<div class="map-node-list">' +
        nodes.map((node) => networkMapNodeDetail(node, view)).join('') +
        (cluster.nodes.length > nodes.length
          ? '<div class="map-node-more">+' + number(cluster.nodes.length - nodes.length) + ' more at this approximate location</div>'
          : '') +
      '</div>';

    detail.querySelector('.map-detail-close')?.addEventListener('click', () => {
      detail.classList.add('hidden');
    });
  }

  function renderMapPins() {
    if (!pinsElement) return;

    matchingItems = networkMapSearch(allItems, activeFilter, searchQuery, countryFilter);
    currentClusters = networkMapClusters(matchingItems);
    tourStops = networkMapTourStops(currentClusters);
    tourIndex = -1; tourStarted = null;

    pinsElement.innerHTML = currentClusters.map((cluster, index) => {
      const label = networkMapLocationLabel(cluster);
      const count = cluster.nodes.length;
      const position = networkMapPinPosition(cluster.latitude, cluster.longitude);

      return '<button class="network-pin status-' + esc(cluster.status) + (count > 1 ? ' cluster' : '') + '"' +
        ' type="button" aria-label="' + esc(label + ', ' + count + (count > 1 ? ' nodes. Zoom to cluster or view details' : ' node')) + '" data-map-cluster="' + index + '"' +
        ' data-map-left="' + position.left.toFixed(4) + '"' +
        ' data-map-top="' + position.top.toFixed(4) + '"' +
        ' title="' + esc(label + ' · ' + count + (count === 1 ? ' node' : ' nodes')) + '">' +
        (count > 1 ? '<span>' + number(count) + '</span>' : '') +
      '</button>';
    }).join('');

    const plottedMatching = matchingItems.filter(networkMapHasGeo).length;
    if (filterStatus) {
      filterStatus.textContent =
        'Showing ' + number(plottedMatching) + ' plotted of ' + number(matchingItems.length) +
        ' ' + networkMapFilterLabel(activeFilter);
    }

    pinsElement.querySelectorAll('[data-map-cluster]').forEach((button) => {
      const left = Number(button.dataset.mapLeft);
      const top = Number(button.dataset.mapTop);

      if (Number.isFinite(left) && Number.isFinite(top)) {
        button.style.left = left.toFixed(4) + '%';
        button.style.top = top.toFixed(4) + '%';
      }

      button.addEventListener('click', () => {
        const cluster = currentClusters[Number(button.dataset.mapCluster)];
        if (!cluster) return;
        if (cluster.nodes.length > 1 && mapView.scale < 3.25) {
          pauseTour();
          detail.classList.add('hidden');
          const { width, height } = canvas.getBoundingClientRect();
          mapView = networkMapTourPose(cluster, width, height, 3.25);
          document.getElementById('map-tour-location').textContent = networkMapLocationLabel(cluster);
          applyMapView();
        } else {
          openCluster(cluster);
        }
      });
    });

    if (detail) detail.classList.add('hidden');
  }

  document.getElementById('map-filter-form').addEventListener('submit', event => event.preventDefault());
  document.getElementById('map-search').addEventListener('input', event => {
    pauseTour(); searchQuery = event.target.value.slice(0, 200); updateFilterUrl(); renderMapPins();
  });
  document.getElementById('map-country').addEventListener('change', event => {
    pauseTour(); countryFilter = event.target.value; updateFilterUrl(); renderMapPins();
  });
  document.getElementById('map-clear').addEventListener('click', () => {
    pauseTour(); activeFilter = 'all'; searchQuery = ''; countryFilter = '';
    document.getElementById('map-search').value = ''; document.getElementById('map-country').value = '';
    updateFilterUrl(); updateStatButtons(); renderMapPins(); resetMapView();
  });
  canvas?.addEventListener('keydown', event => {
    if (event.target !== canvas) return;
    pauseTour();
    if (['+', '=', '-', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape'].includes(event.key)) event.preventDefault();
    if (event.key === '+' || event.key === '=') zoomMapCentered(1.35);
    else if (event.key === '-') zoomMapCentered(1 / 1.35);
    else if (event.key === '0') resetMapView();
    else if (event.key === 'Escape') detail.classList.add('hidden');
    else {
      if (event.key === 'ArrowLeft') mapView.x += 60;
      if (event.key === 'ArrowRight') mapView.x -= 60;
      if (event.key === 'ArrowUp') mapView.y += 60;
      if (event.key === 'ArrowDown') mapView.y -= 60;
      applyMapView();
    }
  });

  document.querySelectorAll('[data-map-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      pauseTour();
      activeFilter = allowedFilters.has(button.dataset.mapFilter) ? button.dataset.mapFilter : 'all';
     
      updateFilterUrl();
      updateStatButtons();
      renderMapPins();
    });
  });

  document.querySelectorAll('[data-map-zoom]').forEach((button) => {
    button.addEventListener('click', () => {
      pauseTour();
      const action = button.dataset.mapZoom;
      if (action === 'in') zoomMapCentered(1.35);
      else if (action === 'out') zoomMapCentered(1 / 1.35);
      else resetMapView();
    });
  });

  canvas?.addEventListener('wheel', (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    pauseTour();
    if (event.target.closest('.network-map-detail')) return;
    event.preventDefault();
    zoomMapAt(event.clientX, event.clientY, mapView.scale * (event.deltaY < 0 ? 1.18 : 1 / 1.18));
  }, { passive: false });

  canvas?.addEventListener('dblclick', (event) => {
    if (event.target.closest('.network-pin, .network-map-controls, .network-map-detail, .map-tour-controls')) return;
    event.preventDefault();
    zoomMapAt(event.clientX, event.clientY, mapView.scale * 1.5);
  });

  canvas?.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.map-tour-controls')) return;
    pauseTour();
    if (event.pointerType === 'touch' && mapView.scale <= 1) return;
    if (event.target.closest('.network-pin, .network-map-controls, .network-map-detail, .map-tour-controls')) return;
    dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      mapX: mapView.x,
      mapY: mapView.y
    };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('is-dragging');
  });

  canvas?.addEventListener('pointermove', (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    mapView.x = dragState.mapX + event.clientX - dragState.startX;
    mapView.y = dragState.mapY + event.clientY - dragState.startY;
    applyMapView();
  });

  function finishMapDrag(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    dragState = null;
    canvas?.classList.remove('is-dragging');
  }

  canvas?.addEventListener('pointerup', finishMapDrag);
  canvas?.addEventListener('pointercancel', finishMapDrag);
  window.addEventListener('resize', applyMapView, { passive: true });
  disposeMap = () => {
    observer.disconnect();
    if (tourFrame !== null) cancelAnimationFrame(tourFrame);
    document.removeEventListener('visibilitychange', onMapVisibility);
    reducedMotion.removeEventListener('change', onReducedMotion);
    window.removeEventListener('resize', applyMapView);
  };

  updateStatButtons();
  renderMapPins();
  applyMapView();
  updateTourButton();
  startTour();
}

async function renderTransaction(txid) {
  renderLoading('Resolving transaction from 42-coin Core');

  const knownBlock = new URLSearchParams(location.search).get('block');
  const query = knownBlock ? '?block=' + encodeURIComponent(knownBlock) : '';
  const tx = await api('/api/tx/' + encodeURIComponent(txid) + query);

  setRpcState('online', 'Core online');
  document.title = 'Transaction · 42-coin Explorer';

  const inputCount = Array.isArray(tx.vin) ? tx.vin.length : 0;
  const outputs = Array.isArray(tx.vout) ? tx.vout : [];
  const totalOutput = outputs.reduce((sum, vout) => sum + Number(vout.value || 0), 0);
  const types = { 1: 'Smartnode registration', 2: 'Smartnode service update', 3: 'Smartnode registrar update', 4: 'Smartnode revocation', 5: 'Block reward', 6: 'Quorum commitment', 7: 'Future transaction', 8: 'Asset registration', 9: 'Asset reissue' };
  const isReward = tx.vin?.some(input => input.coinbase);
  const kind = isReward ? 'Block reward' : types[tx.type] || (outputs.some(output => output.scriptPubKey?.asset) ? 'Asset transfer' : '42 transfer');
  const inputs = tx.inputDetails || tx.vin || [];
  const pageSize = 20;
  const pages = { inputs: 0, outputs: 0 };
  function flowRows(side) {
    const rows = side === 'inputs' ? inputs : outputs;
    const start = pages[side] * pageSize;
    const cards = rows.slice(start, start + pageSize).map((row, index) => {
      if (row.coinbase) return '<article class="tx-flow-card"><strong>Newly created coins</strong><p>Block reward and transaction fees</p></article>';
      const incoming = side === 'inputs';
      const asset = row.scriptPubKey?.asset;
      const addresses = incoming ? (row.addresses || []) : (row.scriptPubKey?.addresses || (row.scriptPubKey?.address ? [row.scriptPubKey.address] : []));
      const amount = incoming ? (row.available ? number(row.amountYerb, 8) + ' 42' : 'Amount unavailable') : number(row.value, 8) + ' 42';
      const link = incoming ? '<a href="/tx/' + encodeURIComponent(row.txid) + '#output-' + row.vout + '">← Source · output ' + esc(row.vout) + '</a>' :
        (row.spentTxId ? '<a href="/tx/' + encodeURIComponent(row.spentTxId) + '#input-' + row.spentIndex + '">Follow spend →</a>' : '<span>Spend status unavailable</span>');
      return '<article class="tx-flow-card" id="' + (incoming ? 'input-' + (start + index) : 'output-' + row.n) + '" tabindex="-1"><strong>' + esc(amount) + '</strong><small>' + (incoming ? 'INPUT ' + (start + index) : 'OUTPUT ' + row.n) + '</small>' +
        (asset ? '<p><a href="/asset/' + encodeURIComponent(asset.name) + '">' + esc(asset.name) + '</a> · ' + number(asset.amount, 8) + '</p>' : '') +
        '<div class="tx-flow-address">' + (addresses.length ? addresses.map(address => '<a href="/address/' + encodeURIComponent(address) + '">' + esc(address) + '</a>').join('<br>') : '<span>Script / address unavailable</span>') + '</div><div class="tx-follow">' + link + '</div></article>';
    }).join('');
    return (cards || '<p>No ' + side + ' in this transaction.</p>') + (rows.length > pageSize ? '<nav class="rail-pagination" aria-label="' + side + ' pages"><button data-flow="' + side + '" data-step="-1" ' + (!pages[side] ? 'disabled' : '') + '>Previous</button><span>' + (start + 1) + '–' + Math.min(start + pageSize, rows.length) + ' of ' + rows.length + '</span><button data-flow="' + side + '" data-step="1" ' + (start + pageSize >= rows.length ? 'disabled' : '') + '>Next</button></nav>' : '');
  }

  const actions = '<a href="/">LIVE CHAIN</a>' + copyButton(tx.txid, 'transaction ID') +
    (tx.blockhash ? '<a href="/block/' + encodeURIComponent(tx.blockhash) + '">BLOCK ↗</a>' : '');

  app.innerHTML =
    ledgerHeader(tx.confirmations ? 'CONFIRMED TRANSACTION' : 'MEMPOOL TRANSACTION', 'Transaction', tx.txid, actions) +
    '<div class="tx-overview">' + [
      ['Total output', number(totalOutput, 8) + ' 42'],
      ['Network fee', tx.feeYerb == null ? '—' : number(tx.feeYerb, 8) + ' 42'],
      ['Confirmations', number(tx.confirmations)],
      ['Size', bytes(tx.size)]
    ].map(([label, value]) => '<div><span>' + esc(label) + '</span><strong>' + esc(value) + '</strong></div>').join('') + '</div>' +
    '<div class="tx-context"><span class="tx-type">' + esc(kind) + '</span><span>' + (tx.blocktime || tx.time ? esc(new Date((tx.blocktime || tx.time) * 1000).toLocaleString()) : 'Awaiting confirmation') + '</span></div>' +
    '<section class="tx-flow-grid"><div class="tx-flow-side"><h2>From <small>' + number(inputCount) + ' inputs</small></h2><div id="tx-inputs">' + flowRows('inputs') + '</div></div><span class="tx-flow-arrow" aria-hidden="true">→</span><div class="tx-flow-side"><h2>To <small>' + number(outputs.length) + ' outputs</small></h2><div id="tx-outputs">' + flowRows('outputs') + '</div></div></section>' +
    '<p class="tx-flow-note">Outputs can include coins returned to the sender. Follow the transaction links to trace their movement.</p>' +
    (tx.feeReason ? '<p>' + esc(tx.feeReason) + '</p>' : '') +
    '<details class="raw-ledger"><summary>RAW RPC RESPONSE</summary><pre id="raw-json"></pre></details>';

  app.querySelector('.tx-flow-grid').addEventListener('click', event => {
    const button = event.target.closest('button[data-flow]');
    if (!button) return;
    const side = button.dataset.flow;
    pages[side] += Number(button.dataset.step);
    document.querySelector('#tx-' + side).innerHTML = flowRows(side);
  });
  const target = /^#(input|output)-(\d+)$/.exec(location.hash);
  if (target) {
    const side = target[1] === 'input' ? 'inputs' : 'outputs';
    const rows = side === 'inputs' ? inputs : outputs;
    const index = side === 'inputs' ? Number(target[2]) : rows.findIndex(row => row.n === Number(target[2]));
    if (index >= 0 && index < rows.length) {
      pages[side] = Math.floor(index / pageSize);
      document.querySelector('#tx-' + side).innerHTML = flowRows(side);
      const linkedRow = document.getElementById(target[0].slice(1));
      linkedRow?.focus({ preventScroll: true });
      linkedRow?.scrollIntoView({ block: 'center' });
    }
  }
  document.querySelector('#raw-json').textContent = JSON.stringify(tx, null, 2);
}


function networkTrendChart(items, field, title, format) {
  if (items.length < 2) return '<section class="network-chart"><h3>' + title + '</h3><p>Collecting observations. Charts appear after two samples, approximately five minutes apart. No earlier history is inferred.</p></section>';
  const minTime = items[0].time, maxTime = items.at(-1).time;
  const values = items.map(row => row[field]);
  const minimum = Math.min(...values), maximum = Math.max(...values);
  const segments = []; let current = [];
  items.forEach((row, index) => {
    if (index && row.time - items[index - 1].time > 900) { segments.push(current); current = []; }
    current.push((20 + (row.time - minTime) / Math.max(1, maxTime - minTime) * 760).toFixed(2) + ',' + (160 - (row[field] - minimum) / Math.max(1e-12, maximum - minimum) * 130).toFixed(2));
  });
  segments.push(current);
  return '<section class="network-chart"><h3>' + title + '</h3><p>' + esc(format(minimum)) + ' – ' + esc(format(maximum)) + '</p>' +
    '<svg viewBox="0 0 800 180" role="img" aria-label="' + esc(title) + ' over the selected period"><path d="M20 20V160H780" class="chart-axis"/>' +
    segments.filter(points => points.length > 1).map(points => '<polyline class="network-chart-line" points="' + points.join(' ') + '"/>').join('') + '</svg>' +
    '<div class="chart-range"><span>' + esc(new Date(minTime * 1000).toLocaleString()) + '</span><span>' + esc(new Date(maxTime * 1000).toLocaleString()) + '</span></div></section>';
}

async function renderNetworkHealth() {
  renderLoading('Reading network observations');
  const days = [1,7,30].includes(Number(new URLSearchParams(location.search).get('days'))) ? Number(new URLSearchParams(location.search).get('days')) : 7;
  const [history, snapshot] = await Promise.all([api('/api/network-history?days=' + days), api('/api/v1/network/peers')]);
  const peers = [...new Map(snapshot.items.map(peer => {
    const host = peer.address?.startsWith('[') ? peer.address.slice(0, peer.address.indexOf(']') + 1) : peer.address?.split(':')[0];
    return [host || peer.address, peer];
  })).values()];
  document.title = 'Network health · 42-coin Explorer'; setRpcState('online', 'Core online');
  app.innerHTML = ledgerHeader('NETWORK', 'Network health', 'Observed hashrate, difficulty and current peer connections', '<a href="/node-map">GEOGRAPHIC MAP</a>') +
    '<nav class="rail-pagination"><a href="/network?days=1">24 hours</a><a href="/network?days=7">7 days</a><a href="/network?days=30">30 days</a></nav>' +
    '<p>' + number(history.items.length) + ' observations · sampled every five minutes · gaps remain visible · ' + days + '-day window</p>' +
    '<div class="network-chart-grid">' + networkTrendChart(history.items, 'hashrate', 'Estimated network hashrate', hashRate) + networkTrendChart(history.items, 'difficulty', 'Difficulty', value => number(value, 8)) + '</div>' +
    railHeading('CONNECTION TOOLS', 'Peer snapshot', number(peers.length) + ' distinct IPs · ' + number(snapshot.count) + ' connections') +
    '<p>Updated ' + esc(new Date(snapshot.asOf).toLocaleString()) + ' · refreshes every 12 hours.</p>' +
    '<p>Copy an addnode command for your own node. Inbound peers may use temporary source ports; commands are offered only for outbound peers.</p>' +
    peers.map(peer => '<div class="peer-tools-row"><code>' + esc(peer.address) + '</code><span>' + esc(peer.subversion || 'Unknown version') + ' · protocol ' + number(peer.version) + '</span>' +
      '<span>' + (peer.inbound ? 'Inbound' : 'Outbound') + '</span>' + (!peer.inbound ? copyButton('addnode "' + peer.address + '" onetry', 'addnode command') : '') + '</div>').join('');
}

async function renderMovements() {
  renderLoading('Scanning the latest 100 confirmed blocks');
  const raw = new URLSearchParams(location.search).get('minimum') || '1000';
  const minimum = /^\d{1,12}(?:\.\d{1,8})?$/.test(raw) ? raw : '1000';
  const data = await api('/api/movement?minimum=' + encodeURIComponent(minimum));
  document.title = 'Large movements · 42-coin Explorer'; setRpcState('online', 'Core online');
  app.innerHTML = ledgerHeader('RECENT CHAIN ACTIVITY', 'Large movements', 'Non-coinbase transactions by total native output value', '<a href="/transactions">TRANSACTIONS</a>') +
    '<form class="tool-form" action="/movement"><label>Minimum total output (42)<input name="minimum" value="' + esc(minimum) + '" inputmode="decimal"></label><button>Filter</button></form>' +
    '<p>Scanned blocks ' + number(data.fromHeight) + '–' + number(data.tip) + ' (' + number(data.blocksScanned) + ' blocks). Output totals include change and are not the amount sent to another owner.</p>' +
    (data.items.length ? data.items.map(tx => '<a class="movement-row" href="/tx/' + encodeURIComponent(tx.txid) + '?block=' + encodeURIComponent(tx.blockHash) + '"><code>' + esc(compactHash(tx.txid)) + '</code><strong>' + esc(tx.outputYerb) + ' 42</strong><span>' + esc(isoTime(tx.time)) + '</span><span>Block ' + number(tx.height) + '</span></a>').join('') : '<div class="ledger-empty">No transactions meet this threshold in the scanned block range.</div>');
}

async function renderRewards() {
  const params = new URLSearchParams(location.search);
  const address = (params.get('address') || '').trim();
  const blocks = [100,500,1000,2000].includes(Number(params.get('blocks'))) ? Number(params.get('blocks')) : 1000;
  document.title = 'Smartnode payouts · 42-coin Explorer';
  const form = '<form class="tool-form" action="/rewards"><label>Payout address<input name="address" required maxlength="40" value="' + esc(address) + '" placeholder="42-coin payout address"></label><label>Recent blocks<select name="blocks">' + [100,500,1000,2000].map(count => '<option' + (count === blocks ? ' selected' : '') + '>' + count + '</option>').join('') + '</select></label><button>Check payouts</button></form>';
  app.innerHTML = ledgerHeader('SMARTNODE PAYMENTS', 'Verified recent payouts', 'Scheduled payees checked against confirmed coinbase outputs', '<a href="/smartnodes">SMARTNODES</a>') + form +
    '<p>This is a recent block-window lookup, not lifetime earnings. Only confirmed coinbase outputs to the scheduled Smartnode payee are counted. If mining or other coinbase rewards use the same address, those outputs can also be included.</p><div id="reward-results"></div>';
  if (!address) return;
  const target = document.getElementById('reward-results'); target.textContent = 'Checking scheduled payouts…';
  try {
    const data = await api('/api/rewards/' + encodeURIComponent(address) + '?blocks=' + blocks);
    setRpcState('online', 'Core online');
    target.innerHTML = '<p>Blocks ' + number(data.fromHeight) + '–' + number(data.toHeight) + ' · ' + number(data.items.length) + ' verified payouts · total ' + esc(data.totalYerb) + ' 42' + (data.truncated ? ' · latest 100 matching blocks only' : '') + '</p>' +
      (data.items.length ? data.items.map(row => '<a class="movement-row" href="/tx/' + encodeURIComponent(row.txid) + '?block=' + encodeURIComponent(row.blockHash) + '"><span>Block ' + number(row.height) + '</span><strong>' + esc(row.amountYerb) + ' 42</strong><time>' + esc(isoTime(row.time)) + '</time></a>').join('') : '<div class="ledger-empty">No verified payouts to this address in the selected range.</div>');
  } catch(error) { target.textContent = 'Payout lookup unavailable: ' + error.message; }
}

async function route(background = false) {
  if (!background) { pageGeneration++; pageApiPaths.clear(); }
  const section = location.pathname.split('/')[1];
  const activeSection = ({ block: 'blocks', tx: 'transactions', address: 'addresses', asset: 'assets', rewards: 'smartnodes' })[section] || section;
  document.querySelectorAll('.header-link').forEach(link => {
    const target = new URL(link.href).pathname.split('/')[1];
    if (target === activeSection) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  clearNotice();
  const parts = location.pathname.split('/').filter(Boolean);

  try {
    if (parts[0] === 'blocks') {
      return await renderHome();
    }

    if (parts[0] === 'network') return await renderNetworkHealth();
    if (parts[0] === 'movement') return await renderMovements();
    if (parts[0] === 'rewards') return await renderRewards();

    if (parts[0] === 'transactions') {
      return await renderTransactions();
    }

    if (parts[0] === 'richlist') return await renderRichlist();

    if (parts[0] === 'addresses') {
      return await renderAddresses();
    }

    if (parts[0] === 'block' && parts[1]) {
      return await renderBlock(decodeURIComponent(parts[1]));
    }

    if (parts[0] === 'tx' && parts[1]) {
      return await renderTransaction(decodeURIComponent(parts[1]));
    }

    if (parts[0] === 'address' && parts[1]) {
      return await renderAddress(decodeURIComponent(parts.slice(1).join('/')));
    }

    if (parts[0] === 'assets') {
      return await renderAssets();
    }

    if (parts[0] === 'asset' && parts[1]) {
      return await renderAsset(decodeURIComponent(parts.slice(1).join('/')));
    }

    if (parts[0] === 'smartnodes' || parts[0] === 'masternodes') {
      return await renderSmartnodes();
    }

    if (parts[0] === 'node-map') {
      return await renderNetworkMap();
    }

    if (parts[0] === 'markets' && parts.length >= 2) {
      return await renderMarketDetail(parts[1], parts[2] || '42', parts[3] || 'USDT');
    }

    if (parts[0] === 'markets') {
      return await renderMarkets();
    }

    return await renderHome();
  } catch (error) {
    if (background) throw error;
    setRpcState('offline', 'Core unavailable');
    app.innerHTML =
      '<section class="error-card">' +
        '<p class="eyebrow">RPC connection error</p>' +
        '<h2>Explorer request failed</h2>' +
        '<p>' + esc(error.message) + '</p>' +
        '<a class="button-link" href="/">Retry explorer</a>' +
      '</section>';
  }
}

searchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearNotice();

  const query = searchInput.value.trim();
  if (!query) {
    showNotice('Enter a block height, block hash, transaction ID, 42-coin address, or asset name.', 'error');
    return;
  }

  try {
    const result = await api('/api/search?q=' + encodeURIComponent(query));

    if (result.type === 'block') {
      location.href = '/block/' + encodeURIComponent(result.target);
    } else if (result.type === 'tx') {
      location.href = '/tx/' + encodeURIComponent(result.target);
    } else if (result.type === 'address') {
      location.href = '/address/' + encodeURIComponent(result.target);
    } else if (result.type === 'asset') {
      location.href = '/asset/' + encodeURIComponent(result.target);
    }
  } catch (error) {
    showNotice(error.message, 'error');
  }
});

window.addEventListener('yerbas-layout-theme-change', () => {
  route();
});


const PAGE_REFRESH_MS = 2 * 60 * 1000;
let lastPageRefresh = Date.now();
let refreshingPage = false;

function pageRefreshFields() {
  return [...app.querySelectorAll('input, select, textarea')];
}

function capturePageRefresh() {
  return {
    x: window.scrollX,
    y: window.scrollY,
    range: app.querySelector('[data-reference-range][aria-pressed="true"]')?.dataset.referenceRange,
    fields: pageRefreshFields().map((control, index) => ({
      index, tag: control.tagName, type: control.type,
      value: control.type === 'password' || control.type === 'file' ? '' : control.value,
      checked: control.checked
    })),
    details: [...app.querySelectorAll('details')].map(details => details.open)
  };
}

function restorePageRefresh(saved) {
  if (saved.range) app.querySelector('[data-reference-range="' + saved.range + '"]')?.click();
  const fields = pageRefreshFields();
  for (const field of saved.fields) {
    const control = fields[field.index];
    if (!control || control.tagName !== field.tag || control.type !== field.type) continue;
    if (control.type === 'file' || control.type === 'password') continue;
    if (control.type === 'checkbox' || control.type === 'radio') control.checked = field.checked;
    else if (control.tagName !== 'SELECT' || [...control.options].some(option => option.value === field.value)) {
      control.value = field.value;
    }
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }
  [...app.querySelectorAll('details')].forEach((details, index) => { details.open = Boolean(saved.details[index]); });
  window.scrollTo(saved.x, saved.y);
}

async function refreshExplorerPage() {
  if (refreshingPage || document.hidden || Date.now() - lastPageRefresh < PAGE_REFRESH_MS) return;
  // Let keyboard users finish inspecting controls and map users finish their tour.
  if (app.contains(document.activeElement) || app.querySelector('#map-tour-toggle[aria-pressed="true"]')) return;
  if (!pageApiPaths.size || app.querySelector('.loading-card')) return;
  refreshingPage = true;
  const generation = pageGeneration;
  const url = location.href;
  try {
    // Keep the current page intact while every required response arrives.
    const responses = await Promise.all([...pageApiPaths].map(async path => [path, await requestPageData(path)]));
    if (generation !== pageGeneration || url !== location.href || document.hidden || app.contains(document.activeElement)) return;
    const saved = capturePageRefresh();
    const previousNodes = [...app.childNodes];
    const previousTitle = document.title;
    refreshResponses = new Map(responses);
    try {
      await route(true);
      restorePageRefresh(saved);
    } catch {
      app.replaceChildren(...previousNodes);
      document.title = previousTitle;
      window.scrollTo(saved.x, saved.y);
    } finally {
      refreshResponses = null;
    }
  } catch { /* Keep the last successful page visible during a temporary outage. */ }
  finally {
    lastPageRefresh = Date.now();
    refreshingPage = false;
  }
}

setInterval(refreshExplorerPage, 5000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshExplorerPage();
});

route();
