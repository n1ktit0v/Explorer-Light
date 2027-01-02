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
let clearRichlistPin = null;
let clearMinersPin = null;
let minersView = null;
let clearPeerPin = null;
let disposeRichlistFullscreen = null;
let disposeMapFullscreen = null;
let disposeOrderbookAlignment = null;
let disposeMap = null;
// basemap: <img src="/api/map-svg"> (azimuthal equidistant, north pole)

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

function compactHalf(value) {
  const text = String(value ?? '');
  if (!text) return '—';
  if (text.length <= 24) return text;
  const side = Math.max(1, Math.floor(text.length / 4));
  return text.slice(0, side) + '…' + text.slice(-side);
}

function responsiveIdentity(value) {
  const full = esc(value);
  const short = esc(compactHalf(value));
  return '<span class="identity-value-full">' + full + '</span>' +
    '<span class="identity-value-short" title="' + full + '">' + short + '</span>';
}

const LOCALE_DECIMAL_SEP = (1.5).toLocaleString(undefined).charAt(1);
function trimAmount(text) {
  // Always dot as decimal separator; trim trailing zeros but keep >= 2 fraction digits.
  const dot = text.split(LOCALE_DECIMAL_SEP).join('.');
  const i = dot.indexOf('.');
  if (i < 0) return dot;
  let trimmed = dot.replace(/0+$/, '');
  if (trimmed.endsWith('.')) return trimmed + '00';
  const frac = trimmed.length - i - 1;
  return frac < 2 ? trimmed + '0'.repeat(2 - frac) : trimmed;
}

function number(value, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return trimAmount(Number(value).toLocaleString(undefined, { maximumFractionDigits: digits }));
}

function marketPrice(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const numeric = Number(value);
  if (numeric === 0) return '0';
  return trimAmount(numeric.toLocaleString(undefined, {
    minimumFractionDigits: numeric < 0.01 ? 8 : 2,
    maximumFractionDigits: numeric < 0.0001 ? 12 : (numeric < 1 ? 8 : 4)
  }));
}

function referencePriceFormatter(low, high) {
  const span = Math.abs(Number(high) - Number(low));
  const digits = !Number.isFinite(span) || span === 0 ? 2
    : span < 1e-9 ? 12
    : span < 1e-6 ? 10
    : span < 1e-3 ? 8
    : span < 0.1 ? 6
    : span < 1 ? 5
    : span < 100 ? 4
    : 2;
  return value => Number(value).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function marketMoney(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const numeric = Number(value);
  return trimAmount(numeric.toLocaleString(undefined, {
    minimumFractionDigits: numeric < 1 ? 4 : 2,
    maximumFractionDigits: numeric < 1 ? 8 : 2
  }));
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

function timeAgo(epoch, compact = false) {
  if (!epoch) return '—';
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - Number(epoch)));
  const unit = (n, one, many, short) => n + (compact ? short : (n === 1 ? ' ' + one : ' ' + many));
  if (seconds < 60) return unit(seconds, 'second', 'seconds', 's');
  if (seconds < 3600) return unit(Math.floor(seconds / 60), 'minute', 'minutes', 'm');
  if (seconds < 86400) return unit(Math.floor(seconds / 3600), 'hour', 'hours', 'h');
  const days = Math.floor(seconds / 86400);
  if (days < 30) return unit(days, 'day', 'days', 'd');
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30);
  const restDays = days % 30;
  const parts = [];
  if (years) parts.push(years + (compact ? 'y' : (years === 1 ? ' year' : ' years')));
  if (months) parts.push(months + (compact ? 'mo' : (months === 1 ? ' month' : ' months')));
  if (restDays || !parts.length) parts.push(restDays + (compact ? 'd' : (restDays === 1 ? ' day' : ' days')));
  return parts.join(' ');
}

function timeAgoHtml(epoch) {
  const full = esc(timeAgo(epoch));
  const short = esc(timeAgo(epoch, true));
  return '<span class="age-value-full">' + full + '</span>' +
    '<span class="age-value-short" title="' + full + '">' + short + '</span>';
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

function telemetryNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function telemetryChange(current, baseline) {
  const currentValue = telemetryNumber(current);
  const baselineValue = telemetryNumber(baseline && typeof baseline === 'object' ? baseline.value : baseline);
  if (currentValue === null || baselineValue === null) return null;
  if (currentValue === baselineValue) return 0;
  if (baselineValue === 0) return null;
  const change = ((currentValue - baselineValue) / Math.abs(baselineValue)) * 100;
  return Number.isFinite(change) ? change : null;
}

function moneySupplyChange(current, baseline) {
  const currentValue = telemetryNumber(current);
  const baselineValue = telemetryNumber(baseline && typeof baseline === 'object' ? baseline.value : baseline);
  if (currentValue === null || baselineValue === null) return null;
  return Math.round(currentValue * 100000000) - Math.round(baselineValue * 100000000);
}

function exchangeTelemetryChange(ticker) {
  const change = telemetryNumber(ticker?.change24hPct);
  if (change === null) return null;
  if (change === 0 && telemetryNumber(ticker?.old24h) === null) return null;
  return change;
}

function telemetryIndicator(change, responseScale = 1, unit = '%') {
  const numeric = telemetryNumber(change);
  if (numeric === null) return '';
  const dents = unit === 'Dents';
  const value = dents
    ? (numeric === 0 ? '- ' : numeric > 0 ? '+' : '') + Math.round(numeric).toLocaleString() + ' Dents'
    : (numeric > 0 ? '+' : '') + numeric.toFixed(2) + '%';
  const label = numeric === 0
    ? 'No change over 24 hours'
    : (numeric > 0 ? 'Up ' : 'Down ') + (dents ? Math.abs(Math.round(numeric)).toLocaleString() + ' Dents' : Math.abs(numeric).toFixed(2) + '%') + ' over 24 hours';
  if (numeric === 0) {
    return '<svg class="telemetry-trend telemetry-trend-flat" width="8" height="12" viewBox="0 0 8 12" role="img" aria-label="' + esc(label) + '">' +
      '<title>' + esc(value + ' · 24h') + '</title><circle cx="4" cy="6" r="2.5" fill="currentColor"/></svg>';
  }
  const up = numeric > 0;
  const length = Math.min(72, 10 * (1 + Math.abs(numeric) / 100 * responseScale));
  const width = Math.max(10, Math.round(length * 100) / 100);
  const endX = width - 1;
  const endY = up ? 1 : 11;
  const startY = up ? 11 : 1;
  const wingX = Math.max(1, endX - 5);
  const wingY = up ? endY + 5 : endY - 5;
  const direction = up ? 'up' : 'down';
  return '<svg class="telemetry-trend telemetry-trend-' + direction + '" width="' + width + '" height="12" viewBox="0 0 ' + width + ' 12" role="img" aria-label="' + esc(label) + '">' +
    '<title>' + esc(value + ' · 24h') + '</title>' +
    '<path d="M1 ' + startY + 'L' + endX + ' ' + endY + 'M' + wingX + ' ' + endY + 'H' + endX + 'V' + wingY + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}

function withTelemetryTrend(value, change) {
  return String(value ?? '') + telemetryIndicator(change);
}

function telemetryInlineValue(value, change) {
  return '<span class="telemetry-inline-value">' + withTelemetryTrend(value, change) + '</span>';
}

function marketHistoryKey(market) {
  return String(market?.exchange || 'market') + '-' + String(market?.tickerId || market?.pair || 'unknown');
}

function marketBaselineFor(baselines, market) {
  return baselines?.markets?.[marketHistoryKey(market)] || {};
}

function telemetryRail(items) {
  return '<section class="telemetry-rail">' + items.map((item) => {
    const trend = telemetryIndicator(item.change24hPct, item.trendResponse ?? 1, item.trendUnit ?? '%');
    return '<div class="telemetry-cell">' +
      '<span>' + esc(item.label) + '</span>' +
      '<strong' + (trend ? ' class="has-telemetry-trend"' : '') + '>' + (item.renderValue ? item.renderValue() : esc(item.value)) + trend + '</strong>' +
      (item.noteHtml ? '<small>' + item.noteHtml + '</small>' : item.note ? '<small>' + esc(item.note) + '</small>' : '') +
    '</div>';
  }).join('') + '</section>';
}

function ledgerHeader(kind, title, identity, actions = '', note = '', compactIdentityOnMobile = false, noteHtml = '') {
  return '<section class="ledger-header">' +
    '<div class="ledger-kind"><span class="ledger-dot"></span>' + esc(kind) + '</div>' +
    '<div class="ledger-title-row">' +
      '<h2>' + esc(title) + '</h2>' +
      (actions ? '<div class="ledger-actions">' + actions + '</div>' : '') +
    '</div>' +
    '<code class="ledger-identity">' + (compactIdentityOnMobile ? responsiveIdentity(identity) : esc(identity)) + '</code>' +
    (noteHtml ? '<p class="ledger-note">' + noteHtml + '</p>' : (note ? '<p class="ledger-note">' + esc(note) + '</p>' : '')) +
  '</section>';
}

function railHeading(eyebrow, title, meta = '', actions = '') {
  const metaHtml = meta ? '<small>' + esc(meta) + '</small>' : '';
  return '<div class="rail-heading">' +
    '<div><span>' + esc(eyebrow) + '</span><h3>' + esc(title) + '</h3></div>' +
    (actions ? '<div class="rail-heading-side">' + metaHtml + actions + '</div>' : metaHtml) +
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

function referencePriceChart(history, fourExchangeHistory, range, sourceLabel) {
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
  const formatPoint = referencePriceFormatter(low, high);
  const span = Math.max(1, history.windowEnd - history.windowStart);
  const dateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC', ...(range === '24h' ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}) });
  const axes = [0, .5, 1].map(ratio => {
    const y = 16 + ratio * 130;
    return '<line class="reference-grid" x1="104" x2="740" y1="' + y + '" y2="' + y + '"/>' +
      (high === low && ratio !== .5 ? '' : '<text x="97" y="' + (y + 4) + '" text-anchor="end">' +
        esc(formatPoint(high - ratio * (high - low))) + '</text>');
  }).join('') + [0, .5, 1].map(ratio =>
    '<text x="' + (104 + 636 * ratio) + '" y="169" text-anchor="' + (ratio === 0 ? 'start' : ratio === 1 ? 'end' : 'middle') + '">' +
      esc(dateLabel.format(new Date((history.windowStart + ratio * span) * 1000))) + '</text>').join('');
  const pointKey = (line, point) => line.css + ':' + point.timestamp + ':' + point.price;
  const pointMeta = point => {
    const sources = point.sources?.length
      ? point.sources.flatMap(source => {
        const { price, conversion } = averageSourcePrices(source);
        return conversion ? [source.exchangeName + ': ' + price, conversion] : [source.exchangeName + ': ' + price];
      })
      : (sourceLabel
        ? [sourceLabel + ' snapshot price']
        : ['Per-exchange prices unavailable for this point.', 'NestEx, Gatevia, NeoxEX, FiloDex' +
          (point.exchangeCount === 5 ? ', SpotEx' : '')]);
    const time = new Date(point.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    return {
      sources: sources.join('\n'),
      date: time,
      price: formatPoint(point.price) + ' USDT',
      text: time + ' · ' + formatPoint(point.price) + ' USDT · ' + point.exchangeCount + ' exchanges'
    };
  };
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
    const dots = coords.map(({ x, y, point }) => {
      const meta = pointMeta(point);
      return '<g data-reference-point="' + esc(pointKey(line, point)) + '" data-sources="' + esc(meta.sources) +
        '" data-date="' + esc(meta.date) + '" data-price="' + esc(meta.price) + '" data-text="' + esc(meta.text) + '">' +
        '<circle class="reference-point-hit" cx="' + x + '" cy="' + y + '" r="13" fill="transparent"/>' +
        '<circle class="reference-point-dot" cx="' + x + '" cy="' + y + '" r="3" fill="currentColor"/></g>';
    }).join('');
    return '<g class="' + line.css + '">' + segments + dots + '</g>';
  }).join('');
  return '<section class="ledger-section">' + title + legend +
    '<div class="reference-chart-plot" tabindex="0" role="group" aria-label="' + label + ' 42 reference chart. Use Left and Right arrow keys to inspect points.">' +
    '<svg class="reference-price-chart" viewBox="0 0 760 180" role="img" aria-label="42 reference price in USDT">' +
    axes + plotted + '</svg><div class="reference-tooltip" hidden aria-hidden="true"><strong></strong><small></small><span class="reference-tooltip-sources"></span></div></div>' +
    '<output class="reference-point-announcement" aria-live="polite"></output></section>';
}

const BTC_RATE_SOURCES = { coingecko: 'CoinGecko', dexscreener: 'DexScreener', implied: 'derived from 42 pairs' };

function quoteRateLine(label, rate, source) {
  return rate > 0 && source
    ? '<span>' + esc(label) + ': ' + esc(number(rate, 16)) + ' USDT (via ' + esc(BTC_RATE_SOURCES[source] || source) + ')</span>'
    : '';
}

function marketExchangeNameHtml(value) {
  const name = String(value || '');
  const parts = name.match(/^(.*?)\s*(\([^)]*\))$/);
  return parts ? esc(parts[1]) + '<br>' + esc(parts[2]) : esc(name);
}

function marketValuationCell(market, hasLiveData, change24hPct = null) {
  const { marketCapUsdt, supplyYerb } = market.valuation || {};
  if (marketCapUsdt == null) {
    return '<span><small>MARKET CAP</small>' + (hasLiveData ? '—' : 'EXTERNAL') + '</span>';
  }
  const ticker = market.ticker || {};
  const formatRate = value => number(value, 16);
  const id = 'valuation-' + esc(market.exchange);
  const quote = String(market.quote || 'USDT').toUpperCase();
  let priceLines = '<span>Last price: ' + esc(formatRate(ticker.last)) + ' ' + esc(quote) + ' / 42</span>';
  if (ticker.lastUsdt != null && ticker.quoteUsdt > 0 && quote !== 'USDT') {
    const via = ticker.quoteUsdtSource ? BTC_RATE_SOURCES[ticker.quoteUsdtSource] || ticker.quoteUsdtSource : '';
    priceLines +=
      '<span>Conversion: ' + esc(formatRate(ticker.quoteUsdt)) + ' USDT / ' + esc(quote) + (via ? ' (' + esc(via) + ')' : '') + '</span>' +
      '<span>Converted price: ' + esc(formatRate(ticker.lastUsdt)) + ' USDT / 42</span>';
  }
  return '<span class="market-valuation"><small>MARKET CAP</small>' +
    '<span class="telemetry-inline-value"><button type="button" class="market-valuation-trigger" aria-label="' +
    esc(market.exchangeName + ' market cap: ' + marketMoney(marketCapUsdt) + ' USDT') +
    '" aria-describedby="' + id + '">' + esc(marketMoney(marketCapUsdt)) + '</button>' + telemetryIndicator(change24hPct) + '</span>' +
    '<span class="reference-tooltip market-valuation-tooltip" id="' + id + '" role="tooltip" hidden>' +
    '<strong>' + esc(market.exchangeName) + ' market cap</strong>' +
    '<span>Core supply: ' + esc(number(supplyYerb, 8)) + ' 42</span>' + priceLines +
    '</span></span>';
}

function averageSourcePrices(source) {
  const quote = String(source.nativeQuote || 'USDT').toUpperCase();
  return {
    price: number(source.priceUsdt, 16) + ' USDT / 42',
    conversion: quote !== 'USDT' && source.quoteUsdt > 0
      ? number(source.nativeLast, 16) + ' ' + quote + ' / 42 × ' + number(source.quoteUsdt, 16) + ' USDT / ' + quote + (source.reconstructed ? ' (rate reconstructed)' : '')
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
  const rateLine = quoteRateLine('BTC/USDT rate', reference.btcUsdt, reference.btcUsdtSource) +
    quoteRateLine('BNB/USDT rate', reference.bnbUsdt, reference.bnbUsdtSource) +
    quoteRateLine('SOL/USDT rate', reference.solUsdt, reference.solUsdtSource);
  return '<span class="market-valuation market-cap-valuation">' +
    '<button type="button" class="market-valuation-trigger" aria-label="Average 42 price: ' +
    esc(value) + ' USDT" aria-describedby="market-average-tooltip">' +
    esc(value) + '</button>' +
    '<span class="reference-tooltip market-valuation-tooltip" id="market-average-tooltip" role="tooltip" hidden>' +
    '<strong>Prices used in the average</strong>' + rows + rateLine + '</span></span>';
}

function marketCapValue(reference, showUnit = true) {
  const { marketCapUsdt, priceUsdt, supplyYerb, sources } = reference || {};
  if (marketCapUsdt == null) return '—';
  const value = marketMoney(marketCapUsdt) + (showUnit ? ' USDT' : '');
  const exchanges = (sources || []).map(source => source.exchangeName +
    (source.nativeQuote && String(source.nativeQuote).toUpperCase() !== 'USDT' ? ' (converted to USDT)' : '')).join(', ');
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

  const [data, baselines] = await Promise.all([
    api('/api/markets'),
    api('/api/telemetry-baseline').catch(() => null)
  ]);
  setRpcState('online', 'Core online');

  const reference = data.reference || {};
  const referenceItems = [
    { label: 'AVG 42 USDT', renderValue: () => marketAverageValue(reference), note: reference.method || 'live mean' },
    { label: 'MARKET CAP', renderValue: () => marketCapValue(reference, false), note: 'reference price × Core supply' },
    { label: 'VOL 24H', value: marketMoney(reference.volume24hUsdt) + ' USD', note: 'rolling 24h \u00b7 at avg rate' },
    { label: 'LOW 24H', value: marketPrice(reference.low24hUsdt ?? reference.lowUsdt), note: 'cross-exchange' },
    { label: 'HIGH 24H', value: marketPrice(reference.high24hUsdt ?? reference.highUsdt), note: 'cross-exchange' },
    { label: 'RANGE', value: marketPercent(reference.rangePct), note: 'high vs low around mean' }
  ];
  const referenceChanges = [
    telemetryChange(reference.priceUsdt, baselines?.reference?.priceUsdt),
    telemetryChange(reference.marketCapUsdt, baselines?.reference?.marketCapUsdt),
    telemetryChange(reference.volume24hUsdt, baselines?.reference?.volume24hUsdt),
    telemetryChange(reference.low24hUsdt ?? reference.lowUsdt, baselines?.reference?.low24hUsdt),
    telemetryChange(reference.high24hUsdt ?? reference.highUsdt, baselines?.reference?.high24hUsdt),
    null
  ];
  const referenceRail = reference.sourceCount
    ? telemetryRail(referenceItems.map((item, index) => ({ ...item, change24hPct: referenceChanges[index] })))
    : '';

  const allMarkets = data.markets || [];
  const liveMarkets = allMarkets.filter(market => market.available !== false);
  const offlineCount = allMarkets.length - liveMarkets.length;
  const rows = liveMarkets.map((market) => {
    const ticker = market.ticker || {};
    const hasLiveData = market.available !== false;
    const displayedPriceChange = telemetryNumber(ticker.change24hPct);
    const changeClass = displayedPriceChange === null
      ? ''
      : (displayedPriceChange === 0 ? 'market-flat' : displayedPriceChange > 0 ? 'market-up' : 'market-down');
    const detailHref = '/markets/' + encodeURIComponent(market.exchange) + '/' + encodeURIComponent(market.base || '42') + '/' + encodeURIComponent(market.quote || 'USDT');
    const detailExternal = '';
    const quoteLabel = 'VOL ' + esc(market.quote || 'QUOTE');
    const hasQuoteVolumeConversion = ['USDT', 'BTC', 'BTCB', 'BNB', 'WBNB', 'SOL', 'WSOL'].includes(String(market.quote || '').toUpperCase());
    const hasNativeQuoteVolume = ticker.quoteVolume !== null && ticker.quoteVolume !== undefined && ticker.quoteVolume !== '' && Number.isFinite(Number(ticker.quoteVolume));
    const hasConvertedQuoteVolume = hasNativeQuoteVolume && Number.isFinite(ticker.quoteVolumeUsdt);
    const sourceLabel = hasLiveData
      ? 'LIVE API'
      : (market.status === 'external-live-market' ? 'TRADE LINK' : 'API OFFLINE');
    const isCex = market.exchange === 'altquick' || market.exchange === 'nofinex';
    const depthBands = Array.isArray(market.orderbookDepth?.bands) ? market.orderbookDepth.bands : [];
    const depthBand = isCex ? depthBands.find(band => Number(band.pct) === 2) : null;
    const hasDepthUsdt = depthBand && Number.isFinite(depthBand.bids?.usdt) && Number.isFinite(depthBand.asks?.usdt);
    const depthValue = hasDepthUsdt
      ? 'BID ' + marketMoney(depthBand.bids.usdt) + ' USDT<br>ASK ' + marketMoney(depthBand.asks.usdt) + ' USDT'
      : '—';
    const liquidityCell = isCex
      ? '<span class="market-depth-cell"><small>DEPTH ±2%</small>' + telemetryInlineValue(depthValue, null) + '</span>'
      : '<span><small>LIQUIDITY</small>' + telemetryInlineValue(marketMoney(ticker.liquidityUsdt) + ' USDT', null) + '</span>';
    const quoteVolumeValue = hasNativeQuoteVolume
      ? esc(yerbAuto(ticker.quoteVolume)) + ' [' + (hasConvertedQuoteVolume ? marketMoney(ticker.quoteVolumeUsdt) : '—') + ']'
      : '—';
    const quoteVolumeCell = hasQuoteVolumeConversion
      ? '<span class="market-quote-volume"><small>' + quoteLabel + ' [USD]</small>' + telemetryInlineValue(quoteVolumeValue, null) + '</span>'
      : '<span><small>' + quoteLabel + '</small>' + telemetryInlineValue(yerbAuto(ticker.quoteVolume), null) + '</span>';

    return '<div class="market-matrix-row' + (hasLiveData ? '' : ' external-market') + '">' +
      '<span class="market-exchange"><b>' + marketExchangeNameHtml(market.exchangeName) + '</b><small>' + sourceLabel + '</small></span>' +
      '<a class="market-pair-link" href="' + esc(detailHref) + '"' + detailExternal + '>' + esc(market.pair) + '</a>' +
      '<span><small>LAST ' + esc(market.quote || '') + '</small>' + marketPrice(ticker.last) + '</span>' +
      '<span class="' + changeClass + '"><small>24H</small>' + marketPercent(displayedPriceChange) + '</span>' +
      '<span><small>VOL 42</small>' + telemetryInlineValue(yerbAuto(ticker.baseVolume), null) + '</span>' +
      quoteVolumeCell +
      liquidityCell +
      marketValuationCell(market, hasLiveData) +
      '<span class="market-spark-slot" data-market-id="' + esc(market.exchange + '-' + (market.tickerId || market.pair || market.exchange)) + '"></span>' +
      '<a class="market-trade-link" href="' + esc(market.tradeUrl) + '" target="_blank" rel="noopener noreferrer">TRADE ↗</a>' +
    '</div>';
  }).join('');

  app.innerHTML =
    '<div class="market-page">' +
      ledgerHeader('MARKETS', '42-coin markets', number(allMarkets.length) + ' listed · ' + number(liveMarkets.length) + ' live' + (offlineCount ? ' · ' + number(offlineCount) + ' offline' : '')) +
      referenceRail +
      '<div id="reference-history"></div>' +
      '<div class="reference-range" role="group" aria-label="Reference chart time range">' +
        '<button type="button" data-reference-range="24h" aria-pressed="false">24 hours</button>' +
        '<button type="button" data-reference-range="7d" aria-pressed="true">7 days</button>' +
        '<button type="button" data-reference-range="30d" aria-pressed="false">30 days</button></div>' +
      '<section class="ledger-section">' +
        railHeading('MARKET MATRIX', 'Live exchange values', number(liveMarkets.length) + ' online' + (offlineCount ? ' · ' + number(offlineCount) + ' offline, rechecked every 5 min' : '') + ' · exchange data · not consensus data') +
        '<div class="market-matrix">' + (rows || '<div class="ledger-empty">No market feeds are currently available.</div>') + '</div>' +
      '</section>' +
      '<div class="market-disclaimer">Market data is informational and sourced from external exchanges.</div>' +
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
      const history = data.exchangeHistoryRanges?.[market.exchange + '-' + (market.tickerId || market.pair || market.exchange)]?.[range]
        || (range === '7d' ? market.history7d : null);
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
  const chart = root.querySelector('.reference-price-chart');
  if (chart) {
    const plot = chart.parentElement;
    const tooltip = plot.querySelector('.reference-tooltip');
    const announcement = root.querySelector('.reference-point-announcement');
    const points = new Map([...chart.querySelectorAll('[data-reference-point]')].map(point => [point.dataset.referencePoint, point]));
    let selectedKey = null;
    let activePoint;
    function showPoint(key) {
      const point = points.get(key);
      activePoint?.classList.remove('is-inspected');
      activePoint = point;
      tooltip.hidden = !point;
      if (tooltip.hidden) return;
      point.classList.add('is-inspected');
      tooltip.querySelector('strong').textContent = point.dataset.price;
      tooltip.querySelector('small').textContent = point.dataset.date;
      tooltip.querySelector('span').textContent = point.dataset.sources;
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
      selectedKey = key;
      showPoint(key);
      const point = points.get(selectedKey);
      if (announcement) announcement.textContent = point?.dataset.sources ? point.dataset.text + '. Sources: ' + point.dataset.sources : '';
    }
    const orderedKeys = [...points.keys()].sort((a, b) =>
      Number(a.split(':')[1]) - Number(b.split(':')[1]) || a.localeCompare(b));
    plot.addEventListener('focus', () => selectPoint(selectedKey || orderedKeys.at(-1)));
    plot.addEventListener('keydown', event => {
      let index = orderedKeys.indexOf(selectedKey);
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
      if (pointFrom(event) && !event.relatedTarget?.closest?.('[data-reference-point]')) showPoint(selectedKey);
    });
    chart.addEventListener('pointerleave', () => showPoint(selectedKey));
    chart.addEventListener('click', event => {
      const key = pointFrom(event);
      if (key) selectPoint(selectedKey === key ? '' : key);
    });
    plot.parentElement.addEventListener('keydown', event => {
      if (event.key === 'Escape') selectPoint('');
    });
  }

}

function altquickDepthRail(market) {
  if (market?.exchange !== 'altquick') return '';
  const base = esc(market.base || '42');
  const quote = esc(market.quote || 'BTC');
  const depth = market.orderbookDepth;
  if (!depth) {
    return '<section class="market-liquidity-rail altquick-depth-rail altquick-depth-unavailable">' +
      '<span><small>ORDER BOOK DEPTH</small><b>Unavailable</b><em>Empty or crossed bid/ask snapshot; no value calculated.</em></span>' +
    '</section>';
  }
  const bands = depth.bands.map(band =>
    '<span>' +
      '<small>DEPTH ±' + esc(band.pct) + '%</small>' +
      '<b>BID ' + number(band.bids.base, 8) + ' ' + base + ' · ' + marketPrice(band.bids.quote) + ' ' + quote + '</b>' +
      '<em>ASK ' + number(band.asks.base, 8) + ' ' + base + ' · ' + marketPrice(band.asks.quote) + ' ' + quote + '</em>' +
      '<em>' + number(band.bids.levels) + ' bid / ' + number(band.asks.levels) + ' ask price levels</em>' +
    '</span>'
  ).join('');
  return '<section class="market-liquidity-rail altquick-depth-rail" aria-label="Order book depth around mid">' +
    '<span><small>MID</small><b>' + marketPrice(depth.mid) + ' ' + quote + '</b>' +
      '<em>Best bid ' + marketPrice(depth.bestBid) + ' ' + quote + ' · best ask ' + marketPrice(depth.bestAsk) + ' ' + quote + '</em></span>' +
    '<span><small>SPREAD / MID</small><b>' + number(depth.spreadPct, 2) + '%</b>' +
      '<em>' + marketPrice(depth.spread) + ' ' + quote + ' · best ask - best bid</em></span>' +
    bands +
  '</section>';
}

function marketDetailChartPoints(market, history = market?.history7d, includeRecent = true) {
  const points = [];
  const addPoint = (point, source, observed = true) => {
    if (!observed) return;
    const rawTimestamp = Number(point?.timestamp);
    const timestamp = rawTimestamp > 100000000000 ? rawTimestamp / 1000 : rawTimestamp;
    const price = Number(point?.price);
    if (!Number.isFinite(timestamp) || timestamp <= 0 || timestamp > 8640000000000
      || !Number.isFinite(price) || price <= 0) return;
    points.push({ timestamp: Math.floor(timestamp), price, source });
  };
  const historyPoints = Array.isArray(history?.sparkPoints) && history.sparkPoints.length
    ? history.sparkPoints
    : Array.isArray(history?.points) ? history.points : [];
  for (const point of historyPoints) {
    addPoint(point, history?.source || 'Explorer snapshots', point?.observed === true);
  }
  if (includeRecent) {
    const trades = Array.isArray(market?.trades?.items) ? market.trades.items : [];
    for (const trade of trades) addPoint(trade, 'Recent trade');
    const livePrice = Number(market?.ticker?.last);
    const liveTimestamp = Number(market?.asOf);
    if (market?.available !== false && Number.isFinite(livePrice) && livePrice > 0
      && Number.isFinite(liveTimestamp) && liveTimestamp > 0) {
      addPoint({ timestamp: liveTimestamp, price: livePrice }, 'Live ticker');
    }
  }
  const unique = new Map();
  for (const point of points) {
    const key = point.timestamp + ':' + point.price;
    if (!unique.has(key)) unique.set(key, point);
  }
  return [...unique.values()].sort((a, b) => a.timestamp - b.timestamp);
}

function marketDetailPriceChart(market, range = '7d') {
  const base = String(market?.base || '42');
  const quote = String(market?.quote || 'USDT');
  const pair = base + '/' + quote;
  const exchangeName = String(market?.exchangeName || 'Market');
  const ranges = market?.historyRanges || {};
  const history = ranges[range] || (range === '7d' ? market?.history7d : null);
  const windowStart = Number(history?.windowStart);
  const windowEnd = Number(history?.windowEnd);
  const hasWindow = Number.isFinite(windowStart) && Number.isFinite(windowEnd)
    && windowStart > 0 && windowEnd > windowStart && windowEnd <= 8640000000000;
  const allPoints = marketDetailChartPoints(market, history, hasWindow || range === '7d');
  const points = hasWindow
    ? allPoints.filter(point => point.timestamp >= windowStart && point.timestamp <= windowEnd)
    : allPoints;
  const rangeLabels = { '24h': '24H', '7d': '7D', '30d': '30D' };
  const rangeLabel = hasWindow
    ? (rangeLabels[range] || '7D')
    : (range === '7d' ? 'RECENT' : (rangeLabels[range] || 'RECENT'));
  const heading = railHeading(
    'PRICE HISTORY',
    exchangeName + ' ' + pair,
    rangeLabel + ' · ' + points.length + ' observations · ' + quote
  );
  if (!points.length) {
    return '<section class="ledger-section market-price-history">' + heading +
      '<div class="market-detail-chart" id="market-price-chart">' +
      '<div class="market-chart-empty">Building price history from exchange snapshots and recent trades.</div>' +
      '</div></section>';
  }

  const width = 760;
  const height = 250;
  const left = 92;
  const right = 20;
  const top = 20;
  const bottom = 44;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const baseline = top + plotHeight;
  const domainStart = hasWindow ? windowStart : points[0].timestamp;
  const domainEnd = hasWindow ? windowEnd : points[points.length - 1].timestamp;
  const domainSpan = domainEnd - domainStart;
  const span = Math.max(1, domainSpan);
  const low = Math.min(...points.map(point => point.price));
  const high = Math.max(...points.map(point => point.price));
  const formatPoint = high === low ? value => marketPrice(value) : referencePriceFormatter(low, high);
  const dateLabel = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
    ...(rangeLabel === '24H' || rangeLabel === 'RECENT' ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {})
  });
  const coords = points.map(point => {
    const ratio = domainSpan === 0 ? .5 : Math.max(0, Math.min(1, (point.timestamp - domainStart) / span));
    return {
      ...point,
      x: left + ratio * plotWidth,
      y: high === low ? top + plotHeight / 2 : top + (high - point.price) / (high - low) * plotHeight
    };
  });
  const segments = [];
  let segment = [];
  for (const point of coords) {
    if (segment.length && point.timestamp - segment[segment.length - 1].timestamp > 90000) {
      segments.push(segment);
      segment = [];
    }
    segment.push(point);
  }
  if (segment.length) segments.push(segment);
  const linePath = segments.map(part => part.map((point, index) =>
    (index ? 'L' : 'M') + point.x.toFixed(2) + ' ' + point.y.toFixed(2)).join(' ')).join(' ');
  const areaPath = segments.filter(part => part.length > 1).map(part => {
    const first = part[0];
    const last = part[part.length - 1];
    return 'M ' + first.x.toFixed(2) + ' ' + baseline +
      ' L ' + first.x.toFixed(2) + ' ' + first.y.toFixed(2) +
      part.slice(1).map(point => ' L ' + point.x.toFixed(2) + ' ' + point.y.toFixed(2)).join('') +
      ' L ' + last.x.toFixed(2) + ' ' + baseline + ' Z';
  }).join(' ');
  const yAxes = [0, .5, 1].map(ratio => {
    const y = top + ratio * plotHeight;
    const value = high - ratio * (high - low);
    return '<line class="reference-grid" x1="' + left + '" x2="' + (left + plotWidth) +
      '" y1="' + y.toFixed(2) + '" y2="' + y.toFixed(2) + '"/>' +
      (high === low && ratio !== .5 ? '' : '<text x="' + (left - 10) + '" y="' + (y + 4).toFixed(2) +
        '" text-anchor="end">' + esc(formatPoint(value)) + '</text>');
  }).join('');
  const xAxes = (domainSpan > 0 ? [0, .5, 1] : [.5]).map(ratio => {
    const x = left + ratio * plotWidth;
    const timestamp = domainStart + domainSpan * ratio;
    const anchor = ratio === 0 ? 'start' : ratio === 1 ? 'end' : 'middle';
    return (domainSpan > 0 ? '<line class="reference-grid market-price-grid-vertical" x1="' + x.toFixed(2) +
      '" x2="' + x.toFixed(2) + '" y1="' + top + '" y2="' + baseline + '"/>' : '') +
      '<text x="' + x.toFixed(2) + '" y="' + (height - 14) + '" text-anchor="' + anchor + '">' +
      esc(dateLabel.format(new Date(timestamp * 1000))) + '</text>';
  }).join('');
  const dots = coords.map((point, index) => {
    const key = 'market:' + point.timestamp + ':' + index;
    const priceLabel = formatPoint(point.price) + ' ' + quote;
    const date = new Date(point.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const source = point.source || 'Explorer snapshots';
    const text = date + ' · ' + priceLabel + ' · ' + source;
    return '<g class="market-price-point' + (index === coords.length - 1 ? ' market-price-last' : '') +
      '" data-reference-point="' + esc(key) + '" data-sources="' + esc(source) +
      '" data-date="' + esc(date) + '" data-price="' + esc(priceLabel) + '" data-text="' + esc(text) + '">' +
      '<circle class="reference-point-hit" cx="' + point.x.toFixed(2) + '" cy="' + point.y.toFixed(2) + '" r="10" fill="transparent"/>' +
      '<circle class="reference-point-dot" cx="' + point.x.toFixed(2) + '" cy="' + point.y.toFixed(2) + '" r="2.5" fill="currentColor"/>' +
      '</g>';
  }).join('');
  const summary = '<div class="market-chart-summary">' +
    '<span><small>LOW</small><b>' + esc(formatPoint(low)) + ' ' + esc(quote) + '</b></span>' +
    '<span><small>HIGH</small><b>' + esc(formatPoint(high)) + ' ' + esc(quote) + '</b></span>' +
    '<span><small>LAST OBSERVED</small><b>' + esc(formatPoint(points[points.length - 1].price)) + ' ' + esc(quote) + '</b></span>' +
    '</div>';
  const note = coords.length < 2
    ? '<p class="market-chart-note">One observation so far; the trend line appears as history builds.</p>'
    : '';
  return '<section class="ledger-section market-price-history">' + heading + summary +
    '<div class="market-detail-chart" id="market-price-chart">' +
    '<div class="reference-chart-plot market-price-chart-plot" tabindex="0" role="group" aria-label="' +
      esc(pair + ' price chart. Use Left and Right arrow keys to inspect points.') + '">' +
    '<svg class="reference-price-chart market-price-chart" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="' +
      esc(pair + ' price in ' + quote) + '">' +
    '<title>' + esc(exchangeName + ' ' + pair + ' price history') + '</title>' +
    '<defs><linearGradient id="market-price-area-gradient" x1="0" y1="0" x2="0" y2="1">' +
      '<stop class="market-price-gradient-start" offset="0%"/>' +
      '<stop class="market-price-gradient-end" offset="100%"/>' +
    '</linearGradient></defs>' +
    yAxes + xAxes +
    (areaPath ? '<path class="market-price-area" d="' + areaPath + '"/>' : '') +
    '<path class="market-price-line" d="' + linePath + '"/>' + dots +
    '</svg><div class="reference-tooltip" hidden aria-hidden="true"><strong></strong><small></small><span class="reference-tooltip-sources"></span></div>' +
    '</div><output class="reference-point-announcement" aria-live="polite"></output>' + note + '</div></section>';
}

function marketDetailRangeControls() {
  return '<div class="reference-range market-detail-range" role="group" aria-label="Market chart time range">' +
    '<button type="button" data-reference-range="24h" aria-pressed="false">24 hours</button>' +
    '<button type="button" data-reference-range="7d" aria-pressed="true">7 days</button>' +
    '<button type="button" data-reference-range="30d" aria-pressed="false">30 days</button>' +
    '</div>';
}

function bindOrderbookAlignment() {
  disposeOrderbookAlignment?.();
  if (typeof window === 'undefined') return;
  const tables = app.querySelectorAll('.market-split .orderbook-table');
  if (tables.length !== 2) return;
  const [buy, sell] = tables;
  const media = window.matchMedia?.('(min-width: 1101px)');
  const clearSellColumns = () => {
    sell.style.removeProperty('grid-template-columns');
    sell.style.removeProperty('column-gap');
    sell.style.removeProperty('justify-content');
  };
  const syncColumns = () => {
    const desktop = media ? media.matches : window.innerWidth >= 1101;
    if (!desktop || !window.CSS?.supports?.('grid-template-columns: subgrid')) {
      clearSellColumns();
      return;
    }
    const source = getComputedStyle(buy);
    if (!source.gridTemplateColumns || source.gridTemplateColumns === 'none') {
      clearSellColumns();
      return;
    }
    const sellColumns = source.gridTemplateColumns.split(' ').reverse().join(' ');
    sell.style.gridTemplateColumns = sellColumns;
    sell.style.columnGap = source.columnGap;
    sell.style.justifyContent = source.justifyContent;
  };
  syncColumns();
  window.addEventListener('resize', syncColumns, { passive: true });
  media?.addEventListener('change', syncColumns);
  disposeOrderbookAlignment = () => {
    window.removeEventListener('resize', syncColumns);
    media?.removeEventListener('change', syncColumns);
    clearSellColumns();
    disposeOrderbookAlignment = null;
  };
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

  const [market, baselines] = await Promise.all([
    api('/api/market/' + exchangeId + '/' + encodeURIComponent(baseSymbol) + '/' + encodeURIComponent(quoteSymbol)),
    api('/api/telemetry-baseline').catch(() => null)
  ]);
  setRpcState('online', 'Core online');

  const ticker = market.ticker || {};
  const baseline = marketBaselineFor(baselines, market);
  const ownPriceChange = telemetryChange(ticker.last, baseline.price);
  const priceChange = ownPriceChange ?? exchangeTelemetryChange(ticker);
  const displayedPriceChange = ownPriceChange ?? telemetryNumber(ticker.change24hPct);
  const bidChange = telemetryChange(ticker.bid, baseline.bid);
  const askChange = telemetryChange(ticker.ask, baseline.ask);
  const poolBaseChange = telemetryChange(ticker.poolBase, baseline.poolBase);
  const poolQuoteChange = telemetryChange(ticker.poolQuote, baseline.poolQuote);
  const highChange = telemetryChange(ticker.high, baseline.high);
  const lowChange = telemetryChange(ticker.low, baseline.low);
  const baseVolumeChange = telemetryChange(ticker.baseVolume, baseline.baseVolume);
  const quoteVolumeChange = telemetryChange(ticker.quoteVolume, baseline.quoteVolume);
  const marketCapChange = telemetryChange(market.valuation?.marketCapUsdt, baseline.marketCapUsdt);
  const tradesChange = telemetryChange(ticker.trades24h, baseline.trades24h);
  const spreadChange = telemetryChange(ticker.spread, baseline.spread);
  const spreadPctChange = telemetryChange(ticker.spreadPct, baseline.spreadPct);
  const liquidityTotalChange = telemetryChange(market.liquidity?.totalUsdt, baseline.liquidityTotalUsdt);
  const pooledYerbChange = telemetryChange(market.liquidity?.pooledYerb, baseline.pooledYerb);
  const pooledUsdtChange = telemetryChange(market.liquidity?.pooledUsdt, baseline.pooledUsdt);
  const poolGrowthChange = telemetryChange(market.liquidity?.growthPct, baseline.poolGrowthPct);
  const bids = market.orderbook?.bids || [];
  const asks = market.orderbook?.asks || [];
  const trades = market.trades?.items || [];
  const tradesStatus = market.tradesStatus || null;
  const tradeStreamStatus = tradesStatus
    ? tradesStatus.available === false
      ? 'source unavailable'
      : tradesStatus.partial ? 'partial BSC logs' : 'BSC Swap logs'
    : '';
  const tradeEmptyMessage = tradesStatus
    ? tradesStatus.available === false
      ? 'Trade history unavailable: ' + (tradesStatus.error || 'source error')
      : tradesStatus.partial
        ? 'Trade history is incomplete' + (tradesStatus.error ? ': ' + tradesStatus.error : '; some BSC logs could not be read.')
        : 'No recent swaps returned by BSC logs.'
    : 'Trade history unavailable.';
  const maxBidTotal = Math.max(0.00000001, ...bids.map((order) => Number(order.total || 0)));
  const maxAskTotal = Math.max(0.00000001, ...asks.map((order) => Number(order.total || 0)));
  const changeClass = displayedPriceChange === null
    ? ''
    : (displayedPriceChange === 0 ? 'market-flat' : displayedPriceChange > 0 ? 'market-up' : 'market-down');

  const bidRows = bids.slice(0, 24).map((order) =>
    '<div class="orderbook-row bid">' +
      '<span>' + marketPrice(order.price) + '</span>' +
      '<span>' + number(order.amount, 8) + '</span>' +
      '<span>' + marketMoney(order.total) + '</span>' +
      '<span class="order-volume-usd">' + marketMoney(order.totalUsdt) + '</span>' +
      '<i class="order-depth level-' + scaleLevel(order.total, maxBidTotal) + '"></i>' +
    '</div>'
  ).join('');

  const askRows = asks.slice(0, 24).map((order) =>
    '<div class="orderbook-row ask">' +
      '<span>' + marketPrice(order.price) + '</span>' +
      '<span>' + number(order.amount, 8) + '</span>' +
      '<span>' + marketMoney(order.total) + '</span>' +
      '<span class="order-volume-usd">' + marketMoney(order.totalUsdt) + '</span>' +
      '<i class="order-depth level-' + scaleLevel(order.total, maxAskTotal) + '"></i>' +
    '</div>'
  ).join('');

  const hasTraderColumn = !['altquick', 'nofinex'].includes(market.exchange);
  const tradeRows = [...trades].sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0)).slice(0, 40).map((trade) => {
    const side = String(trade.side || '').toLowerCase();
    const timeOrId = trade.timestamp
      ? marketTime(trade.timestamp)
      : (trade.id === null || trade.id === undefined ? '—' : '#' + trade.id);
    const tradeTimestamp = Number(trade.timestamp);
    const tradeAge = trade.timestamp && Number.isFinite(tradeTimestamp)
      ? timeAgoHtml(tradeTimestamp > 100000000000 ? Math.floor(tradeTimestamp / 1000) : tradeTimestamp)
      : '—';
    const traderCell = trade.trader
      ? '<a class="trade-trader" href="https://bscscan.com/address/' + esc(trade.trader) + '" target="_blank" rel="noopener noreferrer" title="' + esc(trade.trader) + '">' + esc(trade.trader) + '</a>'
      : '<span>—</span>';
    return '<div class="market-trade-row ' + esc(side) + '">' +
      '<span class="trade-side">' + esc(trade.side || '—') + '</span>' +
      '<span>' + marketPrice(trade.price) + '</span>' +
      '<span>' + number(trade.amount, 8) + '</span>' +
      '<span>' + marketMoney(trade.total) + '</span>' +
      '<span class="trade-volume-usd">' + marketMoney(trade.totalUsdt) + '</span>' +
      (hasTraderColumn ? traderCell : '') +
      '<span class="trade-age">' + tradeAge + '</span>' +
      '<span class="trade-time">' + esc(timeOrId) + '</span>' +
    '</div>';
  }).join('');

  const liquidity = market.liquidity;
  const liquidityRail = liquidity
    ? '<section class="market-liquidity-rail">' +
        '<span><small>LIQUIDITY</small><b>' + withTelemetryTrend(marketMoney(liquidity.totalUsdt) + ' USDT', liquidityTotalChange) + '</b></span>' +
        '<span><small>SCORE</small><b>' + number(liquidity.score) + '</b></span>' +
        '<span><small>POOLED 42</small><b>' + withTelemetryTrend(number(liquidity.pooledYerb, 8), pooledYerbChange) + '</b></span>' +
        '<span><small>POOLED USDT</small><b>' + withTelemetryTrend(marketMoney(liquidity.pooledUsdt), pooledUsdtChange) + '</b></span>' +
        '<span><small>POOL GROWTH</small><b>' + withTelemetryTrend(marketPercent(liquidity.growthPct), poolGrowthChange) + '</b></span>' +
      '</section>'
    : '';

  const usdtMirror = ticker.lastUsdt === null || ticker.lastUsdt === undefined
    ? ''
    : ' · ≈ ' + marketPrice(ticker.lastUsdt) + ' USDT';
  const valuationNote = market.valuation?.basis || 'USDT conversion unavailable';
  const isDex = ['pancakeswap', 'raydium'].includes(market.exchange);
  const hasDetailChart = ['altquick', 'nofinex', 'pancakeswap', 'raydium', 'xbts'].includes(market.exchange);
  const priceChart = hasDetailChart
    ? '<div id="market-price-chart-host">' + marketDetailPriceChart(market, '7d') + '</div>' + marketDetailRangeControls()
    : '';

  app.innerHTML =
    ledgerHeader(
      'MARKET · ' + exchangeName.toUpperCase(),
      '42 / ' + quote,
      market.available === false ? 'Public exchange API currently unavailable' : 'Live public exchange feed',
      '<a href="/markets">ALL MARKETS</a><a href="' + esc(market.tradeUrl) + '" target="_blank" rel="noopener noreferrer">TRADE ON ' + esc(exchangeName.toUpperCase()) + ' ↗</a>'
    ) +
    telemetryRail([
      { label: 'LAST', value: marketPrice(ticker.last) + ' ' + quote, change24hPct: priceChange, note: 'last trade' + usdtMirror },
      { label: '24H CHANGE', value: marketPercent(displayedPriceChange), note: 'rolling 24h' },
      (isDex
        ? { label: 'Pooled ' + (market.base || '42'), value: ticker.poolBase != null ? number(ticker.poolBase, 8) : marketPrice(ticker.bid), change24hPct: poolBaseChange, note: 'liquidity pool reserve · ' + (market.base || '42') }
        : { label: 'BID', value: marketPrice(ticker.bid), change24hPct: bidChange, note: 'highest bid · ' + quote }),
      (isDex
        ? { label: 'Pooled ' + quote, value: ticker.poolQuote != null ? number(ticker.poolQuote, 8) : marketPrice(ticker.ask), change24hPct: poolQuoteChange, note: 'liquidity pool reserve · ' + quote }
        : { label: 'ASK', value: marketPrice(ticker.ask), change24hPct: askChange, note: 'lowest ask · ' + quote }),
      { label: '24H HIGH', value: marketPrice(ticker.high), change24hPct: highChange, note: quote },
      { label: '24H LOW', value: marketPrice(ticker.low), change24hPct: lowChange, note: quote }
    ]) +
    '<section class="market-value-rail">' +
      '<span><small>24H VOLUME</small><b>' + withTelemetryTrend(number(ticker.baseVolume, 8) + ' 42', baseVolumeChange) + '</b><em>' + withTelemetryTrend(marketMoney(ticker.quoteVolume) + ' ' + quote, quoteVolumeChange) + '</em></span>' +
      '<span><small>MARKET CAP EST.</small><b>' + withTelemetryTrend(marketMoney(market.valuation?.marketCapUsdt) + ' USDT', marketCapChange) + '</b><em>' + esc(valuationNote) + '</em></span>' +
      (isDex
        ? '<span><small>TRADES 24H</small><b>' + withTelemetryTrend(number(ticker.trades24h), tradesChange) + '</b><em>dex swaps · DexScreener · 1 day</em></span>'
        : '<span class="' + changeClass + '"><small>SPREAD</small><b>' + withTelemetryTrend(marketPrice(ticker.spread) + ' ' + quote, spreadChange) + '</b><em>' + withTelemetryTrend(marketPercent(ticker.spreadPct), spreadPctChange) + '</em></span>') +
      '<span><small>UPDATED</small><b>' + esc(marketTime(market.asOf)) + '</b><em>' + esc(exchangeName) + ' public API</em></span>' +
    '</section>' +
    liquidityRail +
    altquickDepthRail(market) +
    priceChart +
    (isDex ? '' : '<section class="market-split">' +
      '<div class="market-pane ledger-pane">' +
        railHeading('ORDER BOOK', 'Buy orders', number(bids.length) + ' levels loaded') +
        '<div class="orderbook-table">' +
          '<div class="orderbook-head"><span>PRICE</span><span>42</span><span>' + quote + '</span><span>VOL USD</span><span class="order-depth-heading">DEPTH</span></div>' +
          '<div class="orderbook-list">' + (bidRows || '<div class="ledger-empty">' + 'Order book unavailable.' + '</div>') + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="market-pane ledger-pane">' +
        railHeading('ORDER BOOK', 'Sell orders', number(asks.length) + ' levels loaded') +
        '<div class="orderbook-table">' +
          '<div class="orderbook-head"><span>PRICE</span><span>42</span><span>' + quote + '</span><span>VOL USD</span><span class="order-depth-heading">DEPTH</span></div>' +
          '<div class="orderbook-list">' + (askRows || '<div class="ledger-empty">' + 'Order book unavailable.' + '</div>') + '</div>' +
        '</div>' +
      '</div>' +
    '</section>') +
    '<section class="ledger-section market-trade-stream">' +
      '<div class="rail-heading market-trade-stream-heading"><span>TRADE STREAM</span><h3>Recent trades</h3><small>' + esc(number(trades.length) + ' loaded' + (tradeStreamStatus ? ' · ' + tradeStreamStatus : '')) + '</small></div>' +
      '<div class="market-trade-table' + (hasTraderColumn ? '' : ' no-trader') + '">' +
        '<div class="market-trade-head"><span>SIDE</span><span>PRICE</span><span>42</span><span>' + quote + '</span><span>VOL USD</span>' + (hasTraderColumn ? '<span>TRADER</span>' : '') + '<span>AGE</span><span>TIME</span></div>' +
        '<div class="market-trade-list">' + (tradeRows || '<div class="ledger-empty">' + esc(tradeEmptyMessage) + '</div>') + '</div>' +
      '</div>' +
    '</section>' +
    '<div class="market-disclaimer">Exchange prices are external market data, not 42-coin consensus data. ' +
      (market.valuation?.basis ? 'Market-cap estimate: ' + esc(market.valuation.basis) + '.' : 'USDT market-cap conversion is unavailable when the quote conversion feed is unavailable.') +
    '</div>';
  bindOrderbookAlignment();
  const chartHost = document.getElementById('market-price-chart-host');
  if (chartHost) {
    const rangeButtons = [...app.querySelectorAll('.market-detail-range [data-reference-range]')];
    const setRange = range => {
      for (const button of rangeButtons) {
        button.setAttribute('aria-pressed', String(button.dataset.referenceRange === range));
      }
      chartHost.innerHTML = marketDetailPriceChart(market, range);
      bindReferenceChart(chartHost);
    };
    for (const button of rangeButtons) {
      button.addEventListener('click', () => setRange(button.dataset.referenceRange));
    }
    bindReferenceChart(chartHost);
  } else {
    const chart = document.getElementById('market-price-chart');
    if (chart) bindReferenceChart(chart);
  }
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

  const [summary, transactions, referenceData, baselines] = await Promise.all([
    api('/ext/getsummary'),
    api('/api/transactions?limit=500&blocks=' + pageSize + '&offsetBlocks=' + blockOffset),
    api('/api/market-reference').catch(() => null),
    api('/api/telemetry-baseline').catch(() => null)
  ]);

  setRpcState('online', 'Core online');

  const reference = referenceData || {};
  const networkBaseline = baselines?.network || {};
  const referenceBaseline = baselines?.reference || {};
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
          '<strong>' + withTelemetryTrend(esc(hashRate(summary.hashrate)), telemetryChange(summary.hashrate, networkBaseline.hashrate)) + '</strong>' +
        '</article>' +
        '<article class="original-panel-card">' +
          '<small>Network Difficulty</small>' +
          '<strong>' + withTelemetryTrend(number(summary.difficulty, 8), telemetryChange(summary.difficulty, networkBaseline.powDifficulty)) + '</strong>' +
        '</article>' +
        '<article class="original-panel-card original-panel-logo" aria-label="42-coin">' +
          '<img src="/42-coin-logo.png?v=8f08d21881e8eed66110444013d129441e9d799c" alt="42-coin">' +
        '</article>' +
      '</section>' +
      '<section class="original-page-heading">' +
        '<h3>42-coin Block Explorer</h3>' +
        '<div><strong>Last Updated:</strong> <span>' + esc(lastUpdated) + '</span></div>' +
        '<p>A listing of all verified 42-coin transactions</p>' +
      '</section>' +
      '<section class="original-market-strip">' +
        '<span><small>AVG 42 USDT</small><strong>' + withTelemetryTrend(marketAverageValue(reference), telemetryChange(reference.priceUsdt, referenceBaseline.priceUsdt)) + '</strong></span>' +
        '<span><small>Market Cap</small><strong>' + withTelemetryTrend(marketCapValue(reference), telemetryChange(reference.marketCapUsdt, referenceBaseline.marketCapUsdt)) + '</strong></span>' +
        '<span><small>Connections</small><strong>' + withTelemetryTrend(number(summary.connections), telemetryChange(summary.connections, networkBaseline.connections)) + '</strong></span>' +
        '<span><small>Block Height</small><strong>' + withTelemetryTrend(number(summary.blockcount), telemetryChange(summary.blockcount, networkBaseline.blockHeight)) + '</strong></span>' +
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

  const pageSize = 18;
  const requestedPage = Math.max(1, Number.parseInt(new URLSearchParams(location.search).get('page') || '1', 10) || 1);
  const marketPromise = api('/api/market-reference').catch(() => null);
  const baselinePromise = api('/api/telemetry-baseline').catch(() => null);
  const status = await api('/api/status');
  const supplyPromise = api('/api/v1/supply').catch(() => null);
  const miningPromise = api('/api/getmininginfo').catch(() => null);
  const totalBlocks = Math.max(1, Number(status.blocks || 0) + 1);
  const totalPages = Math.max(1, Math.ceil(totalBlocks / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;
  const blocks = await api('/api/blocks?limit=' + pageSize + '&offset=' + offset);
  const market = await marketPromise;
  const supply = await supplyPromise;
  const mining = await miningPromise;
  const baselines = await baselinePromise;
  const powDifficulty = mining?.difficulty?.['proof-of-work'] ?? status.difficulty;
  const posDifficulty = mining?.difficulty?.['proof-of-stake'] ?? null;

  setRpcState('online', 'Core online');

  const maxTx = Math.max(1, ...blocks.map((block) => Number(block.transactions || 0)));

  const telemetry = telemetryRail([
    { label: 'MONEY SUPPLY', value: supply?.totalAmountYerb != null ? yerb(supply.totalAmountYerb, 8) : '—', change24hPct: moneySupplyChange(supply?.totalAmountYerb, baselines?.network?.moneySupply), trendUnit: 'Dents', note: 'getinfo moneysupply' + (supply?.height != null ? ' · #' + number(supply.height) : '') },
    { label: 'POS DIFFICULTY', value: posDifficulty != null ? number(posDifficulty, 8) : '—', change24hPct: telemetryChange(posDifficulty, baselines?.network?.posDifficulty), trendResponse: 0.2, note: 'proof-of-stake target' },
    { label: 'POW DIFFICULTY', value: number(powDifficulty, 8), change24hPct: telemetryChange(powDifficulty, baselines?.network?.powDifficulty), trendResponse: 0.2, note: 'proof-of-work target' },
    { label: 'CONNECTIONS', value: number(status.network?.connections), change24hPct: telemetryChange(status.network?.connections, baselines?.network?.connections), note: 'live node sessions' },
    { label: 'AVG 42 USDT', renderValue: () => marketAverageValue(market), change24hPct: telemetryChange(market?.priceUsdt, baselines?.reference?.priceUsdt), note: market?.sourceCount ? number(market.sourceCount) + (market.sourceCount === 1 ? ' exchange · USDT' : ' exchanges · USDT') : 'market unavailable' },
    { label: 'MARKET CAP', renderValue: () => marketCapValue(market, false), change24hPct: telemetryChange(market?.marketCapUsdt, baselines?.reference?.marketCapUsdt), note: 'USDT estimate' }
  ]);

  const tape = blocks.map((block, index) => {
    const consensus = String(block.flags || '').includes('proof-of-stake') ? 'pos' : 'pow';
    const confirmations = Math.max(0, Number(status.blocks || 0) - Number(block.height || 0) + 1);
    const confirmed = confirmations >= 7;
    const tipClass = page === 1 && index === 0 ? ' is-tip' : '';
    const maturityClass = confirmed ? ' is-confirmed' : ' is-confirming';
    const maturityLabel = confirmed ? 'CONFIRMED' : confirmations + '/7';
    const maturityTitle = confirmed
      ? number(confirmations) + ' confirmations · confirmed'
      : number(confirmations) + ' of 7 confirmations';

    return '<div class="chain-tape-row' + tipClass + maturityClass + '" title="' + esc(maturityTitle) + '">' +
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
      '<a class="tape-height" href="/block/' + block.height + '">#' + number(block.height) + '</a>' +
      '<span class="tape-age">' + esc(timeAgo(block.time)) + '<small class="tape-confirmation">' + esc(maturityLabel) + '</small></span>' +
      '<span class="tape-stat"><small>TX</small><b>' + number(block.transactions) + '</b></span>' +
      '<span class="tape-stat"><small>SIZE</small><b>' + bytes(block.size) + '</b></span>' +
      '<code class="tape-hash"><a href="/block/' + block.height + '">' + esc(block.hash) + '</a></code>' +
      '<a class="tape-consensus tape-' + consensus + '" href="/network#miners" aria-label="Open Miners in Network" title="' + esc(block.flags || consensus) + '">' + consensus.toUpperCase() + '</a>' +
      (block.miner ? '<code class="tape-hash tape-miner"><a href="/address/' + encodeURIComponent(block.miner) + '" title="Miner">' + esc(block.miner) + '</a></code>' : '') +
    '</div>';
  }).join('');

  const rhythm = blocks.slice().map((block) => {
    const txCount = Number(block.transactions || 0);
    return '<a class="rhythm-tick level-' + scaleLevel(txCount, maxTx) + '" href="/block/' + encodeURIComponent(block.height) + '" aria-label="Open block ' + esc(block.height) + '" title="Block ' +
      esc(block.height) + ' · ' + number(txCount) + ' transaction' + (txCount === 1 ? '' : 's') + '"></a>';
  }).join('');
  const rhythmTimes = blocks.slice().map((block) => {
    const consensus = String(block.flags || '').includes('proof-of-stake') ? 'pos' : 'pow';
    return '<span class="rhythm-time rhythm-' + consensus + '">' + esc(timeAgo(block.time, true)) + '</span>';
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
      '<div class="observatory-label"><span>TX / BLOCK</span><em class="observatory-source"><span class="live-dot"></span>MAX: ' + number(maxTx) + ' TX</em><strong>Transactions per block <b class="rhythm-direction-arrow" role="img" aria-label="Newest to oldest, left to right">→</b></strong></div>' +
      '<div class="rhythm-blocks">' +
        '<div class="rhythm-line" aria-label="Transactions per block on the current chain tape page">' + rhythm + '</div>' +
        '<div class="rhythm-times" aria-hidden="true">' + rhythmTimes + '</div>' +
      '</div>' +
    '</section>' +
    '<section class="ledger-section">' +
      railHeading('LATEST ACTIVITY', 'Recent blocks', rangeLabel + ' · confirming 1–6 · confirmed 7+') +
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
  const consensus = String(block.flags || '').includes('proof-of-stake') ? 'pos' : 'pow';
  const actions = '<a href="/">LIVE CHAIN</a>';
  const burnedTotal = transactions.reduce((sum, tx) =>
    sum + (Array.isArray(tx?.vout) ? tx.vout : []).reduce((s, vout) => s + (isUnspendable(vout) ? Number(vout?.value || 0) : 0), 0), 0);
  const feesTotal = transactions.reduce((sum, tx) => sum + (Number(tx?.feeYerb) || 0), 0);
  const burnedWithFees = burnedTotal + (consensus === 'pos' ? feesTotal : 0);

  const txGroups = transactions.length
    ? transactions.map((tx, index) => {
        const rawTxid = typeof tx === 'string' ? tx : tx?.txid;
        const txid = /^[0-9a-fA-F]{64}$/.test(String(rawTxid || '')) ? rawTxid : null;
        const txLink = txid
          ? '<a class="block-tx-id mono" href="/tx/' + encodeURIComponent(txid) + '?block=' + encodeURIComponent(block.hash) + '">' + responsiveIdentity(txid) + '</a>'
          : '<span class="block-tx-id mono">Unknown transaction</span>';
        const outputs = Array.isArray(tx?.vout) ? tx.vout : [];
        const totalOutput = outputs.reduce((sum, vout) => sum + Number(vout?.value || 0), 0);
        const isCoinbase = Array.isArray(tx?.vin) && tx.vin.some((vin) => Boolean(vin?.coinbase));

        const outputRows = outputs.length
          ? outputs.map((vout) => {
              const burned = isUnspendable(vout);
              return '<div class="block-output-row">' +
                '<span class="block-output-index">OUT ' + number(vout?.n) + '</span>' +
                '<strong>' + yerb(vout?.value) + ' <small>42</small></strong>' +
                '<div class="block-output-address">' +
                  '<span>DESTINATION</span>' +
                  outputAddresses(vout) +
                '</div>' +
              '</div>';
            }).join('')
          : '<div class="ledger-empty">No decoded outputs returned for this transaction.</div>';

        const inputDetails = Array.isArray(tx?.inputDetails) ? tx.inputDetails : [];
        const inputItems = inputDetails.map((input, i) => {
          const addrs = Array.isArray(input?.addresses) ? input.addresses.filter(Boolean) : [];
          return '<div class="block-io-item in">' +
            '<strong>' + (input?.amountYerb != null ? yerb(input.amountYerb) + ' <small>42</small>' : '—') + '</strong>' +
            (addrs.length ? addrs.map(a => '<a class="mono" href="/address/' + encodeURIComponent(a) + '" title="' + esc(a) + '">' + responsiveIdentity(a) + '</a>').join('') : (input?.coinbase ? '<span class="mono">COINBASE</span>' : '<span>—</span>')) +
          '</div>';
        }).join('');

        return '<article class="block-tx-group">' +
          '<div class="block-tx-head">' +
            '<span class="ledger-index">' + String(index + 1).padStart(2, '0') + '</span>' +
            '<span class="block-tx-type">' + (isCoinbase ? 'COINBASE' : 'TRANSACTION') + '</span>' +
            txLink +
            '<span class="block-tx-summary"><small>TOTAL</small><b>' + yerb(totalOutput) + ' 42</b></span>' +
            (tx.feeYerb != null ? '<span class="block-tx-summary"><small>FEE' + (consensus === 'pos' ? ' · BURNED' : '') + '</small><b>' + yerbAuto(tx.feeYerb) + ' 42</b></span>' : '') +
            (txid ? '<a class="ledger-open" href="/tx/' + encodeURIComponent(txid) + '?block=' + encodeURIComponent(block.hash) + '">OPEN ↗</a>' : '') +
          '</div>' +
          '<div class="block-tx-flow">' +
            '<div class="block-io-col inputs">' + (inputItems || '<div class="block-io-item in"><span>—</span></div>') + '</div>' +
            '<div class="block-io-arrow" aria-hidden="true">&#x2192;</div>' +
            '<div class="block-io-col outputs"><div class="block-output-list">' + outputRows + '</div></div>' +
          '</div>' +
        '</article>';
      }).join('')
    : '<div class="ledger-empty">No decoded transactions returned.</div>';

  app.innerHTML =
    ledgerHeader('BLOCK', '#' + number(block.height), block.hash, actions, '', true, 'Confirmed ledger entry · <strong class="detail-time">' + esc(isoTime(block.time)) + '</strong>') +
    telemetryRail([
      { label: 'CONFIRMATIONS', value: number(block.confirmations), note: 'active chain' },
      { label: 'TRANSACTIONS', value: number(transactions.length), note: 'decoded entries' },
      { label: 'SIZE', value: bytes(block.size), note: 'serialized' },
      { label: 'DIFFICULTY', value: number(block.difficulty, 8), note: 'target' },
      { label: 'CONSENSUS', value: consensus.toUpperCase() + ' BLOCK', note: block.flags || consensus },
      { label: 'BURNED 42', value: burnedWithFees === 0 ? '0' : yerbAuto(burnedWithFees), note: consensus === 'pos' ? 'unspendable outputs + fees' : (burnedTotal > 0 ? 'unspendable outputs in this block' : 'no unspendable outputs or fees') }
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
      (() => {
      const inTotal = transactions.reduce((sum, tx) => sum + (Array.isArray(tx?.vin) ? tx.vin.length : 0), 0);
      const outTotal = transactions.reduce((sum, tx) => sum + (Array.isArray(tx?.vout) ? tx.vout.length : 0), 0);
      return railHeading('BLOCK CONTENTS', 'Transactions + inputs + outputs',
        number(transactions.length) + ' txs · ' + number(inTotal) + ' in · ' + number(outTotal) + ' out');
    })() +
      '<div class="block-tx-list">' + txGroups + '</div>' +
    '</section>';
}

function isUnspendable(vout) {
  const script = vout?.scriptPubKey || {};
  const hasAddress = Array.isArray(script.addresses) ? script.addresses.length > 0 : Boolean(script.address);
  return script.type === 'nulldata' || !hasAddress;
}

function transactionBurned(tx) {
  const outputs = Array.isArray(tx?.vout) ? tx.vout : [];
  const outputTotal = outputs.reduce((sum, vout) => sum + (isUnspendable(vout) ? Number(vout?.value || 0) : 0), 0);
  return outputTotal + (tx?.pos ? Number(tx?.feeYerb || 0) : 0);
}

function outputAddresses(vout) {
  const script = vout?.scriptPubKey || {};
  const addresses = script.addresses || (script.address ? [script.address] : []);

  if (addresses.length) {
    return addresses.map((address) =>
      '<a class="mono" href="/address/' + encodeURIComponent(address) + '" title="' + esc(address) + '">' + responsiveIdentity(address) + '</a>'
    ).join('<br>');
  }

  return '<span class="muted">' + esc(script.type || 'script') + '</span>';
}

function yerbAuto(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return yerb(value, 3);
  return yerb(value, Math.abs(parsed) < 0.001 ? 8 : 3);
}

// Green for client versions >= 0.13.0 (map pins and peer groups), red below.
function versionAtLeast(subversion, major, minor, patch) {
  const match = String(subversion || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const version = [Number(match[1]), Number(match[2]), Number(match[3])];
  const floor = [major, minor, patch];
  for (let i = 0; i < 3; i++) {
    if (version[i] !== floor[i]) return version[i] > floor[i];
  }
  return true;
}

let movementThresholds = { low: 0.01, high: 0.1 }; // eIquidus movement_table low/high_warning_flag defaults
function movementAmountClass(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return 'amt-low';
  if (amount > movementThresholds.high) return 'amt-high';   // red
  if (amount > movementThresholds.low) return 'amt-mid';     // yellow
  return 'amt-low';                                          // green
}

function yerb(value, digits = 8) {
  if (value === null || value === undefined || value === '') return trimAmount(Number(0).toFixed(digits));
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return String(value);
  return trimAmount(parsed.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }));
}

async function renderTransactions() {
  document.title = 'Transactions · 42-coin Explorer';
  renderLoading('Reading recent confirmed transactions from 42-coin Core');

  const data = await api('/api/transactions?limit=200&blocks=100');
  const status = await api('/api/status');
  setRpcState('online', 'Core online');

  const items = Array.isArray(data.items) ? data.items : [];
  const rows = items.length
    ? items.map((tx, index) =>
        '<div class="recent-tx-row">' +
          '<span class="ledger-index">' + String(index + 1).padStart(2, '0') + '</span>' +
          '<span class="recent-tx-kind ' + (tx.pos ? 'is-pos' : 'is-pow') + '" title="' + (tx.coinbase ? 'Coinbase transaction · ' : '') + (tx.pos ? 'proof-of-stake block' : 'proof-of-work block') + '"><a class="recent-tx-kind-link" href="/network#miners" aria-label="Open Miners in Network">' + (tx.pos ? 'POS' : 'POW') + '</a></span>' +
          '<a class="recent-tx-id" href="/tx/' + encodeURIComponent(tx.txid) + '?block=' + encodeURIComponent(tx.blockHash) + '" title="' + esc(tx.txid) + '"><code>' + esc(tx.txid) + '</code></a>' +
          '<a href="/block/' + tx.blockHeight + '"><span><small>BLOCK</small><b>#' + number(tx.blockHeight) + '</b></span></a>' +
          '<span><small>AGE</small><b>' + timeAgoHtml(tx.blockTime) + '</b></span>' +
          '<span><small>IN / OUT</small><b>' + number(tx.inputs) + ' / ' + number(tx.outputs) + '</b></span>' +
          '<span><small>TOTAL OUT</small><b>' + yerb(tx.totalOutput) + '</b></span>' +
        '</div>'
      ).join('')
    : '<div class="ledger-empty">No recent confirmed transactions returned.</div>';

  app.innerHTML =
    '<div class="transactions-page">' +
      ledgerHeader(
        'TRANSACTIONS',
        'Recent transactions',
        number(items.length) + ' confirmed entries from ' + number(data.blocksScanned) + ' recent blocks'
      ) +
      telemetryRail([
        { label: 'LOADED', value: number(items.length), note: 'recent transactions' },
        { label: 'BLOCKS SCANNED', value: number(data.blocksScanned), note: 'decoded directly' },
        { label: 'CHAIN TIP', value: number(data.tip), note: '42-coin Core' },
        { label: 'MEMPOOL', value: number(status.mempool?.transactions), note: bytes(status.mempool?.bytes) }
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
      note.innerHTML = 'Last sent: <a href="/tx/' + encodeURIComponent(sent.txid) + (sent.blockHash ? '?block=' + encodeURIComponent(sent.blockHash) : '') + '">'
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

function addressColor(index) {
  return 'hsl(' + Math.round((index * 137.508) % 360) + ', 70%, 60%)';
}

function wealthDistributionHtml(data) {
  const total = BigInt(data.totalSatoshis || 0);
  const percent = (balance) => total > 0n
    ? (Number((BigInt(balance) * 10000n + total / 2n) / total) / 100).toFixed(2)
    : '0.00';
  const items = Array.isArray(data.items) ? data.items : [];
  const sumTop = (n) => String(items.slice(0, n).reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n));
  const w = data.wealth || null;
  const top5 = BigInt(w ? w.top5 : sumTop(5));
  const top10 = BigInt(w ? w.top10 : sumTop(10));
  const top50 = BigInt(w ? w.top50 : sumTop(50));
  const top100 = BigInt(w ? w.top100 : sumTop(100));
  const buckets = [
    { label: 'Top 5', balance: top5, color: '#4ade80', max: 5 },
    { label: 'Ranks 6\u201310', balance: top10 - top5, color: '#a3e635', max: 10 },
    { label: 'Ranks 11\u201350', balance: top50 - top10, color: '#57d9ec', max: 50 },
    { label: 'Ranks 51\u2013100', balance: top100 - top50, color: '#818cf8', max: 100 },
    { label: 'Ranks 101+', balance: total - top100, color: '#e879f9', max: Infinity }
  ].filter(bucket => bucket.balance > 0n);
  const rows = [
    ['Top 5', top5, 'w1', 5],
    ['Top 10', top10, 'w2', 10],
    ['Top 50', top50, 'w3', 50],
    ['Top 100', top100, 'w4', 100],
    ['Total supply', total, 'w6', Infinity]
  ].map(([label, balance, dot, max]) => '<tr data-hover-ring="inner" data-hover-class="' + dot + '" data-hover-threshold="' + max + '" data-hover-pct="' + percent(balance) + '" data-hover-label="' + esc(label + ' \u2014 ' + richlistAmount(balance) + ' 42 (' + percent(balance) + '%)') + '"><td><i class="peer-count-dot ' + dot + '"></i> ' + esc(label) + '</td><td>' + richlistAmount(balance) + '</td><td>' + percent(balance) + ' %</td></tr>').join('');
  // Nested donut: outer ring = top 100 addresses, inner ring = wealth distribution.
  const buildRing = (radius, width, segments) => {
    const circumference = 2 * Math.PI * radius;
    let offset = 0;
    return segments.map((seg) => {
      const share = total > 0n ? Number(seg.balance) / Number(total) : 0;
      const dash = share * circumference;
      const dataAttrs = 'data-seg-ring="' + seg.ring + '"'
        + (seg.ring === 'outer' ? ' data-seg-label="' + esc(seg.label) + '"' : '')
        + (seg.address ? ' data-seg-address="' + esc(seg.address) + '"' : '')
        + (seg.idx !== undefined ? ' data-seg-idx="' + seg.idx + '"' : '')
        + (seg.threshold !== undefined ? ' data-seg-threshold="' + seg.threshold + '"' : '')
        + ' data-pct="' + seg.pct + '"';
      const arc = '<circle ' + dataAttrs + ' cx="80" cy="80" r="' + radius + '" fill="none" stroke="' + seg.color + '" class="peer-chart-segment"' +
        ' stroke-width="' + width + '"' +
        ' stroke-dasharray="' + dash.toFixed(2) + ' ' + (circumference - dash).toFixed(2) + '"' +
        ' stroke-dashoffset="' + (-offset * circumference).toFixed(2) + '"' +
        ' transform="rotate(-90 80 80)"><title>' + esc(seg.title) + '</title></circle>';
      offset += share;
      return arc;
    }).join('');
  };
  const innerSegments = buckets.map((bucket) => ({
    ring: 'inner',
    threshold: bucket.max,
    balance: bucket.balance,
    color: bucket.color,
    title: bucket.label + ' \u2014 ' + richlistAmount(bucket.balance) + ' 42 (' + percent(bucket.balance) + '%)',
    pct: percent(bucket.balance)
  }));
  const outerSegments = items.map((item, index) => ({
    ring: 'outer',
    idx: index,
    label: item.address,
    address: item.address,
    balance: BigInt(item.balanceSatoshis),
    color: addressColor(index),
    pct: percent(item.balanceSatoshis),
    title: '#' + item.rank + ' ' + item.address + ' \u2014 ' + richlistAmount(item.balanceSatoshis) + ' 42 (' + percent(item.balanceSatoshis) + '%)'
  }));
  const outerListed = items.reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n);
  if (total > outerListed) {
    const rest = total - outerListed;
    outerSegments.push({
      ring: 'outer',
      idx: items.length,
      label: 'Outside top 100',
      balance: rest,
      color: '#8fa3b8',
      pct: percent(rest),
      title: 'Outside top 100 \u2014 ' + richlistAmount(rest) + ' 42 (' + percent(rest) + '%)'
    });
  }
  const donut = '<svg viewBox="0 0 160 160" class="peer-version-chart" role="img" aria-label="Top 100 addresses and wealth distribution">'
    + buildRing(62, 24, outerSegments)
    + buildRing(38, 24, innerSegments)
    + '<text class="donut-hover-pct" x="80" y="80" text-anchor="middle" dominant-baseline="central"></text>'
    + '</svg>';
  return '<section class="richlist-distribution" aria-label="Wealth distribution">'
    + '<div class="richlist-donut-head">'
    + '<a class="richlist-donut-selection" aria-live="polite" hidden></a>'
    + '<button type="button" class="richlist-fullscreen-toggle" aria-pressed="false" aria-label="Show wealth distribution fullscreen">&#x26F6;</button>'
    + '</div>'
    + '<div class="richlist-chart-layout richlist-wealth-donut">' + donut + '</div>'
    + '<div class="richlist-scroll"><table class="richlist-table richlist-wealth-table"><thead><tr><th>Top N addresses</th><th>Holdings</th><th>Percent</th></tr></thead><tbody>'
    + rows + '</tbody></table></div></section>';
}

function bindWealthDonut() {
  const section = app.querySelector('.richlist-distribution');
  const donut = section?.querySelector('.richlist-wealth-donut');
  if (!donut) return;
  const selection = section.querySelector('.richlist-donut-selection');
  const head = section.querySelector('.richlist-donut-head');
  const entersHead = event => Boolean(event.relatedTarget?.closest?.('.richlist-donut-head'));
  const preserveAddressLink = () => Boolean(selection?.hasAttribute('href') && section.matches(':hover'));
  const pctLabel = donut.querySelector('.donut-hover-pct');
  const rows = app.querySelectorAll('tr[data-hover-ring]');
  const showPct = (v) => {
    if (pctLabel) pctLabel.textContent = v + '%';
    donut.classList.add('pct-active');
  };
  const clear = () => {
    donut.querySelectorAll('.is-selected').forEach((el) => el.classList.remove('is-selected'));
    [...donut.classList].filter((c) => c.startsWith('hover-w')).forEach((c) => donut.classList.remove(c));
    donut.classList.remove('pct-active');
    if (pctLabel) pctLabel.textContent = '';
    if (selection) {
      selection.textContent = '';
      selection.title = '';
      selection.removeAttribute('href');
      selection.hidden = true;
      selection.style.removeProperty('--donut-segment-color');
    }
  };
  const showLabel = (value, color, address = '') => {
    if (!selection) return;
    selection.textContent = value;
    selection.title = value;
    if (address) selection.setAttribute('href', '/address/' + encodeURIComponent(address));
    else selection.removeAttribute('href');
    selection.hidden = !value;
    if (color) selection.style.setProperty('--donut-segment-color', color);
  };
  const selectSegment = (seg) => {
    clear();
    seg.classList.add('is-selected');
    showPct(seg.dataset.pct);
    const label = seg.dataset.segRing === 'inner'
      ? seg.querySelector('title')?.textContent
      : seg.dataset.segLabel;
    showLabel(label || '', seg.getAttribute('stroke'), seg.dataset.segAddress || '');
  };
  const outerSegment = (row) => donut.querySelector('circle[data-seg-ring="outer"][data-seg-idx="' + row.dataset.hoverIdx + '"]');
  const selectRow = (row) => {
    if (row.dataset.hoverRing === 'outer') {
      const seg = outerSegment(row);
      if (seg) selectSegment(seg);
      else clear();
      return;
    }
    clear();
    const t = Number(row.dataset.hoverThreshold);
    donut.querySelectorAll('circle[data-seg-ring="inner"]').forEach((c) => {
      if (Number(c.dataset.segThreshold) <= t) c.classList.add('is-selected');
    });
    if (row.dataset.hoverClass) donut.classList.add('hover-' + row.dataset.hoverClass);
    showPct(row.dataset.hoverPct);
    const dot = row.querySelector('.peer-count-dot');
    const color = dot ? getComputedStyle(dot).color : '';
    showLabel(row.dataset.hoverLabel || '', color);
  };
  let pinnedRestore = null;
  const restore = () => pinnedRestore ? pinnedRestore() : clear();
  const pin = (select) => {
    pinnedRestore = select;
    select();
  };
  clearRichlistPin = () => {
    if (!section.isConnected) {
      clearRichlistPin = null;
      return;
    }
    pinnedRestore = null;
    clear();
  };
  donut.querySelectorAll('circle[data-seg-ring]').forEach((seg) => {
    seg.addEventListener('pointerenter', () => selectSegment(seg));
    seg.addEventListener('pointerleave', (event) => {
      if (event.pointerType !== 'touch' && !entersHead(event) && !preserveAddressLink()) restore();
    });
    seg.addEventListener('click', () => pin(() => selectSegment(seg)));
  });
  donut.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch' && !entersHead(event) && !preserveAddressLink()) restore();
  });
  let touchSegment = null;
  let suppressTouchClick = false;
  const touchSegmentAt = (event) => {
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const seg = hit?.closest?.('circle[data-seg-ring]');
    return seg && donut.contains(seg) ? seg : null;
  };
  const selectTouchSegment = (event) => {
    const seg = touchSegmentAt(event);
    if (seg === touchSegment) return;
    touchSegment = seg;
    pinnedRestore = null;
    if (seg) selectSegment(seg);
    else restore();
  };
  donut.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    touchSegment = null;
    suppressTouchClick = false;
    selectTouchSegment(event);
  });
  donut.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    const previous = touchSegment;
    selectTouchSegment(event);
    if (previous !== touchSegment) suppressTouchClick = true;
  });
  donut.addEventListener('pointerup', (event) => {
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    touchSegment = null;
  });
  donut.addEventListener('pointercancel', (event) => {
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    touchSegment = null;
    suppressTouchClick = false;
    restore();
  });
  donut.addEventListener('click', (event) => {
    if (!suppressTouchClick) return;
    suppressTouchClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  rows.forEach((row) => {
    row.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') selectRow(row); });
    row.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch' && !entersHead(event) && !preserveAddressLink()) restore(); });
    row.addEventListener('click', (event) => {
      if (event.target.closest?.('a, button, input, select, textarea')) return;
      pin(() => selectRow(row));
    });
  });
  section.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch') restore();
  });
  head?.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch') restore();
  });
  const fullscreenButton = section.querySelector('.richlist-fullscreen-toggle');
  let fullscreenOpen = false;
  const setFullscreen = (open) => {
    fullscreenOpen = open;
    section.classList.toggle('is-fullscreen', open);
    document.body.classList.toggle('richlist-fullscreen-open', open);
    if (fullscreenButton) {
      fullscreenButton.textContent = open ? '×' : '⛶';
      fullscreenButton.setAttribute('aria-pressed', String(open));
      fullscreenButton.setAttribute('aria-label', open ? 'Exit wealth distribution fullscreen' : 'Show wealth distribution fullscreen');
    }
  };
  const onFullscreenKeydown = (event) => {
    if (event.key === 'Escape' && fullscreenOpen) {
      event.preventDefault();
      setFullscreen(false);
    }
  };
  fullscreenButton?.addEventListener('click', () => setFullscreen(!fullscreenOpen));
  document.addEventListener('keydown', onFullscreenKeydown);
  disposeRichlistFullscreen = () => {
    document.removeEventListener('keydown', onFullscreenKeydown);
    setFullscreen(false);
    disposeRichlistFullscreen = null;
  };
}

function richlistPercent(balanceSatoshis, totalSatoshis) {
  const total = BigInt(totalSatoshis || 0);
  if (total <= 0n) return '0.00';
  return (Number((BigInt(balanceSatoshis) * 10000n + total / 2n) / total) / 100).toFixed(2);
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
    const title = slice.label + ': ' + slice.percent + '% · ' + richlistAmount(slice.balance);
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
    + '<p>Total supply at snapshot: <strong>' + richlistAmount(total) + '</strong></p></section>';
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

async function renderExtraction() {
  // Extraction widget now lives on the Network page.
  history.replaceState(null, '', '/network' + location.search);
  return await renderNetworkHealth();
}

function minersSectionHtml(blocks, windowSize, basePath, mode = 'default') {
  minersView = { blocks, windowSize, basePath };
  const posOnly = mode === 'pos';
  const pow = blocks.filter((b) => b.consensus === 'pow');
  const pos = blocks.filter((b) => b.consensus === 'pos');
  const windowTotal = Math.max(1, blocks.length);
  const powPct = Math.round((pow.length / windowTotal) * 1000) / 10;
  const posPct = Math.round((100 - powPct) * 10) / 10;
  const formatPct = value => Number(value.toFixed(1));
  const minerMap = new Map();
  let missingPoSAddresses = 0;
  let unknownMiners = 0;
  for (const b of (posOnly ? pos : pow)) {
    const source = posOnly && Array.isArray(b.miners) && b.miners.length ? b.miners : (b.miner ? [b.miner] : []);
    const addresses = [...new Set(source.filter((address) => typeof address === 'string' && address))];
    if (!addresses.length) {
      if (posOnly) missingPoSAddresses += 1;
      else unknownMiners += 1;
      continue;
    }
    for (const address of addresses) minerMap.set(address, (minerMap.get(address) || 0) + 1);
  }
  const assignedMiners = [...minerMap.values()].reduce((sum, count) => sum + count, 0);
  const total = Math.max(1, posOnly ? assignedMiners : windowTotal);
  const minerSlices = [...minerMap.entries()].sort((a, b) => b[1] - a[1]);
  const topMiners = posOnly ? minerSlices : minerSlices.slice(0, 8);
  const otherMiners = posOnly ? 0 : minerSlices.slice(8).reduce((sum, entry) => sum + entry[1], 0);
  const palette = ['mdot-0', 'mdot-1', 'mdot-2', 'mdot-3', 'mdot-4', 'mdot-5', 'mdot-6', 'mdot-7', 'mdot-8'];
  const strokeColors = ['#ff7a59', '#5aa9ff', '#ffd84d', '#c07bff', '#3fe0c8', '#ff6fa5', '#a8d84a', '#ffb35c', '#8fa3b8'];
  const mr = 60, mc = 2 * Math.PI * mr, sw = 32;
  let acc = 0;
  const sliceEls = [];
  const legend = [];
  const pushSlice = (pct, color, title, index) => {
    const len = mc * pct + (posOnly ? 0 : 0.8);
    sliceEls.push('<circle data-miner-slice="' + index + '" cx="80" cy="80" r="' + mr + '" fill="none" stroke="' + color + '" stroke-width="' + sw + '"' +
      ' stroke-dasharray="' + len.toFixed(2) + ' ' + mc.toFixed(2) + '" transform="rotate(' + (acc * 360 - 90).toFixed(2) + ' 80 80)">' +
      '<title>' + title + '</title></circle>');
    if (!posOnly && pct >= 0.04) {
      const mid = (acc + pct / 2) * 360 - 90;
      const rad = (mid * Math.PI) / 180;
      const lx = 80 + mr * Math.cos(rad);
      const ly = 80 + mr * Math.sin(rad);
      sliceEls.push('<text data-miner-slice="' + index + '" x="' + lx.toFixed(1) + '" y="' + (ly + 3).toFixed(1) + '" text-anchor="middle" class="miners-slice-label">' + formatPct(pct * 100) + '%</text>');
    }
    acc += pct;
  };
  const slices = [];
  if (!posOnly && pos.length) slices.push({ pct: pos.length / total, stroke: '#4ade80', dot: 'mdot-pos', title: 'PoS \u00b7 ' + pos.length + ' blocks (' + posPct + '%)', legend: '<li class="miners-pos-summary" data-miner-slice="' + slices.length + '"><span class="miners-dot mdot-pos"></span><span class="miners-pos-label">PoS</span><b><span class="miners-count">' + pos.length + ' blocks</span> \u00b7 <span class="miners-pct">' + posPct + '%</span></b></li>' });
  topMiners.forEach(([addr, cnt], i) => {
    const pct = cnt / total;
    const color = palette[i % palette.length];
    slices.push({ pct, stroke: strokeColors[i % strokeColors.length], dot: color, title: esc(addr) + ' \u00b7 ' + cnt + ' blocks (' + formatPct(pct * 100) + '%)',
      legend: '<li data-miner-slice="' + slices.length + '"><span class="miners-dot ' + color + '"></span><span class="miners-address" title="' + esc(addr) + '" data-miner-address="' + esc(addr) + '">' + esc(compactHash(addr)) + '</span><b><span class="miners-count">' + cnt + ' blocks</span> \u00b7 <span class="miners-pct">' + formatPct(pct * 100) + '%</span></b></li>' });
  });
  const consensusLabel = posOnly ? 'PoS' : 'PoW';
  if (otherMiners > 0) slices.push({ pct: otherMiners / total, stroke: '#6b7f76', dot: 'mdot-other', title: 'Other ' + consensusLabel + ' miners \u00b7 ' + otherMiners + ' blocks',
    legend: '<li data-miner-slice="' + slices.length + '"><span class="miners-dot mdot-other"></span><span>Other ' + consensusLabel + ' (' + (minerSlices.length - 8) + ')</span><b><span class="miners-count">' + otherMiners + ' blocks</span> \u00b7 <span class="miners-pct">' + formatPct((otherMiners / total) * 100) + '%</span></b></li>' });
  const unknownLabel = 'Unknown miner';
  if (!posOnly && unknownMiners > 0) slices.push({ pct: unknownMiners / total, stroke: '#4a5a52', dot: 'mdot-unknown', title: unknownLabel + ' \u00b7 ' + unknownMiners + ' blocks',
    legend: '<li data-miner-slice="' + slices.length + '"><span class="miners-dot mdot-unknown"></span><span>' + unknownLabel + '</span><b><span class="miners-count">' + unknownMiners + ' blocks</span> \u00b7 <span class="miners-pct">' + formatPct((unknownMiners / total) * 100) + '%</span></b></li>' });
  slices.forEach((sl, i) => { pushSlice(sl.pct, sl.stroke, sl.title, i); legend.push(sl.legend); });
  const missingNote = posOnly && missingPoSAddresses > 0 ? ' \u00b7 ' + missingPoSAddresses + (missingPoSAddresses === 1 ? ' block' : ' blocks') + ' without address data' : '';
  const legendToggle = '<div class="miners-legend-actions"><span>' + (posOnly ? missingNote : '') + '</span><button type="button" class="miners-legend-toggle" data-miners-mode="' + (posOnly ? 'default' : 'pos') + '">' + (posOnly ? 'Show all miners' : 'PoS miners only') + '</button></div>';
  const donut = '<svg class="miners-donut miners-donut-lg" viewBox="0 0 160 160" width="224" height="224" aria-label="' + (posOnly ? 'PoS address share' : 'Block share') + '">' + sliceEls.join('') +
    '<text x="80" y="77" text-anchor="middle" class="miners-donut-label">' + (posOnly ? pos.length : blocks.length) + '</text><text x="80" y="95" text-anchor="middle" class="miners-donut-sub">' + (posOnly ? 'PoS blocks' : 'blocks') + '</text>' +
    '<text class="miners-donut-hover-pct" x="80" y="77" text-anchor="middle"></text>' +
    '<text class="miners-donut-hover-blocks" x="80" y="95" text-anchor="middle"></text></svg>';
  const chart = '<div class="miners-chart">' + donut + '<a class="miners-donut-selection" aria-live="polite" hidden></a></div>';
  const legendBlock = '<div class="miners-legend-wrap">' + legendToggle + '<ul class="miners-legend">' + legend.join('') + '</ul></div>';
  const telemetry = telemetryRail([
    { label: 'BLOCKS', value: number(blocks.length), noteHtml: 'latest ' + windowSize + ' \u00b7 window ' + '<span class=\"miners-window\"><a href=\"' + basePath + '?window=100\"' + (windowSize === 100 ? ' class=\"is-active\"' : '') + '>100</a><a href=\"' + basePath + '?window=500\"' + (windowSize === 500 ? ' class=\"is-active\"' : '') + '>500</a><a href=\"' + basePath + '?window=1000\"' + (windowSize === 1000 ? ' class=\"is-active\"' : '') + '>1000</a></span>' },
    { label: 'POW / POS', value: pow.length + ' / ' + pos.length, note: powPct + '% / ' + posPct + '% of window' }
  ]);
  const overview = '<div class="miners-overview">' + telemetry + chart + '</div>';
  const combined = '<div class="miners-block" data-miners-view="' + (posOnly ? 'pos' : 'default') + '"><div class="miners-flex">' +
    overview + legendBlock + '</div></div>';
  return '<section class="ledger-section miners-section" id="miners">' +
    '<div class="rail-heading miners-heading"><h3>' + (posOnly ? 'PoS Miners' : 'All Miners') + '</h3><small>PoW/PoS · contributors</small></div>' +
    '<div class="miners-top">' + combined + '</div>' +
    '</section>';
}

function bindMinersChart() {
  const section = app.querySelector('.miners-section');
  if (!section) return;
  const slices = section.querySelectorAll('[data-miner-slice]');
  const legendItems = section.querySelectorAll('.miners-legend [data-miner-slice]');
  const labelFor = (item) => item.querySelector('button, span:not(.miners-dot)');
  const donut = section.querySelector('.miners-donut');
  const chart = section.querySelector('.miners-chart');
  const readout = section.querySelector('.miners-donut-selection');
  const pctLabel = section.querySelector('.miners-donut-hover-pct');
  const blocksLabel = section.querySelector('.miners-donut-hover-blocks');
  let pinnedIndex = null;
  const clearReadout = () => {
    donut?.classList.remove('pct-active');
    if (pctLabel) pctLabel.textContent = '';
    if (blocksLabel) blocksLabel.textContent = '';
    if (readout) {
      readout.textContent = '';
      readout.title = '';
      readout.removeAttribute('href');
      delete readout.dataset.minersMode;
      readout.hidden = true;
      readout.style.removeProperty('--donut-segment-color');
    }
  };
  const clear = () => {
    slices.forEach((el) => el.classList.remove('is-selected'));
    legendItems.forEach((item) => {
      [labelFor(item), item.querySelector('b')].forEach((label) => {
        if (!label) return;
        label.classList.remove('is-selected');
        [...label.classList].filter((name) => name.startsWith('mdot-')).forEach((name) => label.classList.remove(name));
      });
    });
    clearReadout();
  };
  const showReadout = (index) => {
    if (!readout || !donut) return;
    const item = section.querySelector('.miners-legend [data-miner-slice="' + index + '"]');
    const label = item ? labelFor(item) : null;
    const address = label?.getAttribute('data-miner-address') || '';
    const value = address || label?.textContent || '';
    const posSummary = item?.classList.contains('miners-pos-summary') === true;
    const pct = item?.querySelector('.miners-pct')?.textContent || '';
    const blockCount = item?.querySelector('.miners-count')?.textContent || '';
    const circle = section.querySelector('.miners-donut circle[data-miner-slice="' + index + '"]');
    const href = address ? '/address/' + encodeURIComponent(address) : (posSummary ? '#miners' : '');
    const color = circle?.getAttribute('stroke');
    readout.textContent = value;
    readout.title = value;
    if (href) readout.setAttribute('href', href);
    else readout.removeAttribute('href');
    if (posSummary) readout.dataset.minersMode = 'pos';
    else delete readout.dataset.minersMode;
    readout.hidden = !value;
    if (color) readout.style.setProperty('--donut-segment-color', color);
    if (pctLabel) pctLabel.textContent = pct;
    if (blocksLabel) blocksLabel.textContent = blockCount;
    donut.classList.add('pct-active');
  };
  const select = (index) => {
    clear();
    slices.forEach((el) => el.classList.toggle('is-selected', el.dataset.minerSlice === index));
    const item = section.querySelector('.miners-legend [data-miner-slice="' + index + '"]');
    const labels = item ? [labelFor(item), item.querySelector('b')] : [];
    const dot = item?.querySelector('.miners-dot');
    labels.forEach((label) => {
      if (!label || !dot) return;
      label.classList.add('is-selected');
      [...dot.classList].filter((name) => name.startsWith('mdot-')).forEach((name) => label.classList.add(name));
    });
    showReadout(index);
  };
  const restore = () => pinnedIndex === null ? clear() : select(pinnedIndex);
  clearMinersPin = () => {
    if (!section.isConnected) {
      clearMinersPin = null;
      return;
    }
    pinnedIndex = null;
    clear();
  };
  section.querySelectorAll('.miners-donut circle[data-miner-slice]').forEach((circle) => {
    const index = circle.dataset.minerSlice;
    circle.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });
    circle.addEventListener('pointerleave', (event) => {
      if (event.pointerType !== 'touch' && !event.relatedTarget?.closest?.('.miners-chart')) restore();
    });
    circle.addEventListener('click', () => {
      pinnedIndex = index;
      select(index);
    });
  });
  chart?.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch') restore();
  });
  readout?.addEventListener('click', (event) => {
    if (readout.dataset.minersMode !== 'pos') return;
    const toggle = section.querySelector('button[data-miners-mode="pos"]');
    if (!toggle) return;
    event.preventDefault();
    event.stopPropagation();
    toggle.click();
  });
  legendItems.forEach((item) => {
    const index = item.dataset.minerSlice;
    item.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });
    item.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') restore(); });
    item.addEventListener('click', (event) => {
      if (event.target?.closest?.('a, button, input, select, textarea')) return;
      pinnedIndex = index;
      select(index);
    });
  });
  section.querySelectorAll('[data-miners-mode]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const view = minersView;
      const mode = button.dataset.minersMode;
      if (!view) return;
      section.outerHTML = minersSectionHtml(view.blocks, view.windowSize, view.basePath, mode);
      bindMinersChart();
      app.querySelector('.miners-section [data-miners-mode]')?.focus({ preventScroll: true });
    });
  });
}

function bindPeerChart() {
  const chart = app.querySelector('.peer-chart-col');
  if (!chart) return;
  const segments = chart.querySelectorAll('.peer-chart-segment[data-peer-seg]');
  if (!segments.length) return;
  const selection = chart.querySelector('.peer-chart-selection');
  const clear = () => {
    segments.forEach((el) => el.classList.remove('is-selected'));
    if (selection) {
      selection.textContent = '';
      selection.title = '';
      selection.hidden = true;
      selection.classList.remove('is-current', 'is-outdated');
    }
  };
  let pinnedIndex = null;
  const select = (index) => {
    clear();
    const segment = [...segments].find((el) => el.dataset.peerSeg === index);
    if (!segment) return;
    segment.classList.add('is-selected');
    const version = segment.dataset.peerVersion || '';
    if (selection) {
      if (version) selection.classList.add(versionAtLeast(version, 0, 13, 0) ? 'is-current' : 'is-outdated');
      selection.textContent = version;
      selection.title = version;
      selection.hidden = !version;
    }
  };
  const restore = () => pinnedIndex === null ? clear() : select(pinnedIndex);
  clearPeerPin = () => {
    if (!chart.isConnected) {
      clearPeerPin = null;
      return;
    }
    pinnedIndex = null;
    clear();
  };
  segments.forEach((segment) => {
    const index = segment.dataset.peerSeg;
    segment.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });
    segment.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') restore(); });
    segment.addEventListener('click', () => {
      pinnedIndex = index;
      select(index);
    });
  });
  app.querySelectorAll('.peer-version-head[data-peer-seg]').forEach((head) => {
    const index = head.dataset.peerSeg;
    head.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });
    head.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') restore(); });
    head.addEventListener('click', (event) => {
      if (event.target.closest?.('a, button, input, select, textarea')) return;
      pinnedIndex = index;
      select(index);
    });
  });
}

async function renderRichlist() {
  document.title = 'Rich List · 42-coin Explorer';
  renderLoading('Loading richest addresses');
  const data = await api('/api/v1/richlist');
  setRpcState('online', 'Core online');
  const rows = data.items.map((item, index) => '<tr data-hover-ring="outer" data-hover-idx="' + index + '"><td>' + item.rank + '</td><td><a title="' + esc(item.address) + '" href="/address/'
    + encodeURIComponent(item.address) + '">' + esc(item.address) + '</a>'
    + (addressLabel(item.address) ? '<br><strong>' + esc(addressLabel(item.address)) + '</strong>' : '') + watchedAddressNote(item.address) + '</td><td>'
    + richlistAmount(item.balanceSatoshis) + '</td><td>' + richlistPercent(item.balanceSatoshis, data.totalSatoshis) + ' %</td><td>'
    + (item.lastActive ? esc(new Date(item.lastActive * 1000).toLocaleString()) : '\u2014') + '</td><td>'
    + (item.lastActive ? timeAgoHtml(item.lastActive) : '\u2014') + '</td></tr>').join('');
  const receivedItems = Array.isArray(data.receivedItems) ? data.receivedItems : [];
  const hasReceived = receivedItems.length > 0;
  const receivedRows = receivedItems.map((item) => '<tr><td>' + item.rank + '</td><td><a title="' + esc(item.address) + '" href="/address/'
    + encodeURIComponent(item.address) + '">' + esc(item.address) + '</a>'
    + (addressLabel(item.address) ? '<br><strong>' + esc(addressLabel(item.address)) + '</strong>' : '') + watchedAddressNote(item.address) + '</td><td>'
    + richlistAmount(item.receivedSatoshis) + '</td></tr>').join('');
  const richlistTabs = hasReceived
    ? '<div class="richlist-tabs" role="tablist">'
      + '<button type="button" class="richlist-tab active" role="tab" data-richlist-tab="balance" aria-selected="true">Top 100 - Current Balance</button>'
      + '<button type="button" class="richlist-tab" role="tab" data-richlist-tab="received" aria-selected="false">Top 100 - Received Coins</button>'
      + '</div>'
    : '';
  const receivedPane = hasReceived
    ? '<div class="richlist-scroll richlist-received-pane" data-richlist-pane="received" hidden><table class="richlist-table"><thead><tr><th>Rank</th><th>Address</th><th>Received</th></tr></thead><tbody>'
      + receivedRows + '</tbody></table></div>'
    : '';
  app.innerHTML = '<div class="addresses-page">'
    + ledgerHeader('RICH LIST', '42-coin distribution', 'Top 100 · confirmed unspent 42')
    + (data.stale ? '<p class="ledger-warning">This snapshot is older than the configured refresh window.</p>' : '')
    + richlistTabs
    + '<div class="richlist-content"><div class="richlist-main">'
    + '<div class="richlist-scroll richlist-balance-pane" data-richlist-pane="balance"><table class="richlist-table"><thead><tr><th>Rank</th><th>Address</th><th>Balance</th><th>Percent</th><th>Last Active</th><th>Time Ago</th></tr></thead><tbody>'
    + rows + '</tbody></table></div>'
    + receivedPane
    + '</div>' + wealthDistributionHtml(data) + '</div>'
    + '<section class="ledger-section" aria-label="Snapshot details">'
    + '<p class="network-note">' + data.policy
    + ' Holdings are confirmed unspent 42 at snapshot block <a href="/block/' + data.height + '">' + number(data.height) + '</a> · Updated '
    + esc(new Date(data.generatedAt).toLocaleString())
    + '; percentage is the share of total supply. Balance of addresses outside the top 100: <b>' + richlistAmount(data.unattributedSatoshis) + '</b>.</p>'
    + '</section></div>';
  bindWealthDonut();
  bindRichlistTabs();
  void updateWatchedAddressNote();
  if (location.hash === '#activity') document.getElementById('activity')?.scrollIntoView();
}

function bindRichlistTabs() {
  const tabs = app.querySelectorAll('[data-richlist-tab]');
  if (!tabs.length) return;
  const panes = app.querySelectorAll('[data-richlist-pane]');
  const activate = (name) => {
    tabs.forEach((tab) => {
      const on = tab.dataset.richlistTab === name;
      tab.classList.toggle('active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panes.forEach((pane) => { pane.hidden = pane.dataset.richlistPane !== name; });
  };
  tabs.forEach((tab) => tab.addEventListener('click', () => {
    const name = tab.dataset.richlistTab;
    activate(name);
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  }));
  activate(location.hash === '#received' ? 'received' : 'balance');
}

async function renderAddresses() {
  document.title = 'Addresses · 42-coin Explorer';
  renderLoading('Checking 42-coin Core address indexes');
  const status = await api('/api/status');
  setRpcState('online', 'Core online');

  app.innerHTML =
    '<div class="addresses-page">' +
      ledgerHeader(
        'ADDRESSES',
        'Address lookup',
        'Direct Core-index lookup · no explorer address database'
      ) +
      telemetryRail([
        { label: 'CHAIN TIP', value: number(status.blocks), note: '42-coin Core' },
        { label: 'SOURCE', value: 'CORE RPC', note: 'live from node · no local database' },
        { label: 'LOOKUP', value: 'TXIDS + UTXOS', noteHtml: 'fallback: <a href="https://eiquidus.42-coin.org/" target="_blank" rel="noopener noreferrer">eiquidus.42-coin.org</a> index' }
      ]) +
      '<section class="address-lookup-panel">' +
        '<span class="address-lookup-eyebrow">42-COIN ADDRESS</span>' +
        '<h3>Open an address</h3>' +
        '<p>Enter a 42-coin address to view balance, indexed transactions, and UTXOs reported by Core.</p>' +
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


async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to legacy path */ }
  // Legacy fallback for non-secure (HTTP) contexts.
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

function copyButton(value, label) {
  return '<button type="button" class="copy-value" data-copy="' + esc(value) + '" aria-label="Copy ' + esc(label) + '">Copy</button>';
}

document.addEventListener('click', async (event) => {
  if (!event.target.closest?.('a, button, input, select, textarea, tr, circle[data-seg-ring], [data-miner-slice], [data-peer-seg]')) {
    clearRichlistPin?.();
    clearMinersPin?.();
    clearPeerPin?.();
  }
  const toggle = event.target.closest?.('.peer-version-toggle');
  if (toggle) {
    const rows = toggle.closest('.peer-version-head')?.nextElementSibling;
    if (rows && rows.classList.contains('peer-version-rows')) {
      const open = rows.hidden;
      rows.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Hide' : 'Show';
    }
    return;
  }
  const button = event.target.closest?.('button[data-copy]');
  if (!button) return;
  const ok = await copyText(button.dataset.copy);
  button.textContent = ok ? 'Copied' : 'Copy failed';
  setTimeout(() => { if (button.isConnected) button.textContent = 'Copy'; }, 2000);
});

function addressCountSummary(total, visible, showRatio) {
  if (!showRatio || total === null) return visible === null ? '—' : number(visible);
  return number(total) + ' / ' + (visible === null ? '—' : number(visible));
}

function addressQuery(page, utxoPage, filters = {}) {
  const params = new URLSearchParams();
  params.set('page', String(page));
  params.set('utxo_page', String(utxoPage));
  if (filters.tx) params.set('hide_zero_tx', '1');
  if (filters.utxo) params.set('hide_zero_utxo', '1');
  return params.toString();
}

function addressPager(address, page, pages, key, otherPage, anchor, filters = {}) {
  const otherKey = key === 'page' ? 'utxo_page' : 'page';
  const base = '/address/' + encodeURIComponent(address);
  const href = target => {
    const txPage = key === 'page' ? target : otherPage;
    const utxoPage = key === 'utxo_page' ? target : otherPage;
    return base + '?' + addressQuery(txPage, utxoPage, filters) + '#' + anchor;
  };
  const link = (target, label, enabled) => enabled ? '<a href="' + href(target) + '">' + label + '</a>' : '<span aria-disabled="true">' + label + '</span>';
  const filterInputs = (filters.tx ? '<input type="hidden" name="hide_zero_tx" value="1">' : '')
    + (filters.utxo ? '<input type="hidden" name="hide_zero_utxo" value="1">' : '');
  return '<nav class="rail-pagination address-pagination" aria-label="' + (key === 'page' ? 'Transaction' : 'Unspent output') + ' pages">' +
    link(1, 'First', page > 1) + link(page - 1, '← Prev', page > 1) +
    '<form method="get" action="' + base + '#' + anchor + '"><label>Page <input aria-label="' + (key === 'page' ? 'Transaction' : 'Unspent output') + ' page" type="number" name="' + key + '" min="1" max="' + pages + '" value="' + page + '"></label>' +
    '<span> / ' + number(pages) + '</span><input type="hidden" name="' + otherKey + '" value="' + otherPage + '">' + filterInputs + '<button type="submit">Go</button></form>' +
    link(page + 1, 'Next →', page < pages) + link(pages, 'Last', page < pages) + '</nav>';
}

function addressZeroToggle(address, kind, active, page, utxoPage, filters) {
  const nextFilters = { ...filters, [kind]: !active };
  const txPage = kind === 'tx' ? 1 : page;
  const nextUtxoPage = kind === 'utxo' ? 1 : utxoPage;
  const anchor = kind === 'tx' ? 'activity' : 'unspent';
  const noun = kind === 'tx' ? 'transactions' : 'outputs';
  const base = '/address/' + encodeURIComponent(address);
  const href = base + '?' + addressQuery(txPage, nextUtxoPage, nextFilters) + '#' + anchor;
  const label = (active ? 'Show zero ' : 'Hide zero ') + noun;
  const title = active ? 'Show all ' + noun + ', including verified zero values.'
    : 'Hide verified zero-value ' + noun + '. Unavailable amounts stay visible.';
  return '<div class="address-zero-filter"><a class="address-zero-toggle" role="button" aria-pressed="' + active + '" href="' + href + '" title="' + title + '">' + label + '</a></div>';
}

async function renderAddress(address) {
  renderLoading('Reading address index from 42-coin Core');

  const params = new URLSearchParams(location.search);
  const requestedPage = Number(params.get('page') || 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 && requestedPage <= 1000000 ? requestedPage : 1;
  const rawUtxoPage = Number(params.get('utxo_page') || 1);
  const utxoPage = Number.isSafeInteger(rawUtxoPage) && rawUtxoPage > 0 && rawUtxoPage <= 1000000 ? rawUtxoPage : 1;
  const filters = { tx: params.get('hide_zero_tx') === '1', utxo: params.get('hide_zero_utxo') === '1' };
  const data = await api('/api/address/' + encodeURIComponent(address) + '?' + addressQuery(page, utxoPage, filters));
  setRpcState('online', 'Core online');
  document.title = 'Address ' + data.address + ' · 42-coin Explorer';

  const balance = data.history?.balance;
  const richlistRank = data.richlistRank ?? null;
  const richlistRankAvailable = data.richlistRankAvailable === true;
  const richlistRankNote = data.richlistRankSource === 'merged' ? 'Richlist top 100' : 'Core top 100';
  const txids = Array.isArray(data.history?.txids) ? data.history.txids : [];
  const totalTransactions = data.history?.txidsTotal ?? null;
  const txOffset = data.history?.txOffset || 0;
  const currentPage = Math.floor(txOffset / 40) + 1;
  const totalPages = Math.max(1, Math.ceil((totalTransactions || 0) / 40));
  const utxoTotal = data.history?.utxosTotal ?? null;
  const currentUtxoPage = Math.floor((data.history?.utxoOffset || 0) / 40) + 1;
  const utxoPages = Math.max(1, Math.ceil((utxoTotal || 0) / 40));
  const totalTransactionsAll = data.history?.txidsTotalAll ?? null;
  const utxoTotalAll = data.history?.utxosTotalAll ?? null;
  const showTransactionRatio = filters.tx && totalTransactionsAll !== null;
  const showUtxoRatio = filters.utxo && utxoTotalAll !== null;
  const transactionNote = data.history?.limited || data.history?.recentAvailable ? 'latest 100 blocks' : data.history?.externalIndex ? 'external index' : 'indexed';
  const pagination = data.history?.txidsAvailable
    ? addressPager(address, currentPage, totalPages, 'page', currentUtxoPage, 'activity', filters) : '';
  const utxoPagination = data.history?.utxosAvailable
    ? addressPager(address, currentUtxoPage, utxoPages, 'utxo_page', currentPage, 'unspent', filters) : '';
  const details = new Map((data.history?.transactions || []).map(row => [row.txid, row]));
  const utxos = Array.isArray(data.history?.utxos) ? data.history.utxos : [];
  const txRows = txids.length
    ? txids.map((txid, index) => {
      const detail = details.get(txid);
      const badgeRaw = !detail?.available ? 'TX'
        : detail.direction === 'received' ? 'TXIN'
        : detail.direction === 'sent' ? 'TXOUT'
        : detail.direction === 'pos' ? 'POS'
        : detail.direction === 'pow' ? 'POW' : 'TX';
      const badgeCls = badgeRaw.toLowerCase();
      const badge = badgeRaw.length < 5
        ? badgeRaw + '<span class="ghost-pad">' + '\u00a0'.repeat(5 - badgeRaw.length) + '</span>'
        : badgeRaw;
      const amount = detail?.available
        ? '<strong>' + esc(yerbAuto(detail.amountYerb)) + '</strong>'
        : '<strong>—</strong>';
      const confNum = detail?.available ? String(Math.max(0, Math.floor(Number(detail.confirmations) || 0))) : null;
      const conf = confNum === null ? '—'
        : '<span class="ghost-pad">' + '0'.repeat(Math.max(0, 7 - confNum.length)) + '</span>' + confNum + ' ' + (confNum === '1' ? 'confirmation' : 'confirmations');
      const time = detail?.available ? esc(detail.time ? new Date(detail.time * 1000).toLocaleString() : 'Date unavailable') : '—';
      return '<div class="address-activity-row"><div class="ledger-row utxo-ledger-row row-link" data-href="/tx/' + encodeURIComponent(txid) + (detail?.blockHash ? '?block=' + encodeURIComponent(detail.blockHash) : '') + '">' +
        '<span class="ledger-index">' + time + '</span>' +
        (detail?.height || detail?.blockHash ? '<a class="row-conf row-conf-link" href="/block/' + encodeURIComponent(detail?.height || detail.blockHash) + '">' + conf + '</a>' : '<span class="row-conf">' + conf + '</span>') +
        '<span class="ledger-row-label tx-badge ' + badgeCls + '">' + badge + '</span>' +
        amount +
        '<code class="row-hash" title="' + esc(txid) + '">' + esc(txid.slice(0, 16) + '\u2026' + txid.slice(-16)) + '</code>' +
        '</div></div>';
    }).join('')
    : '<div class="ledger-empty">' + (data.history?.txidsAvailable ? (filters.tx ? 'No transactions match this filter.' : 'No indexed transactions.') : 'Transaction history unavailable.') + '</div>';

  const utxoOffset = data.history?.utxoOffset || 0;
  const utxoRows = utxos.length
    ? utxos.map((utxo, index) =>
        '<div class="ledger-row utxo-ledger-row row-link" data-href="/tx/' + encodeURIComponent(utxo.txid) + (utxo.blockHash ? '?block=' + encodeURIComponent(utxo.blockHash) : '') + '">' +
          '<span class="ledger-index">' + String(utxoOffset + index + 1).padStart(2, '0') + '</span>' +
          (utxo.height ? (() => {
            const label = utxo.confirmations != null
              ? (() => { const cn = String(Math.max(0, Math.floor(Number(utxo.confirmations) || 0))); return '<span class="ghost-pad">' + '0'.repeat(Math.max(0, 7 - cn.length)) + '</span>' + cn + ' ' + (cn === '1' ? 'confirmation' : 'confirmations'); })()
              : (() => { const bn = String(Math.max(0, Math.floor(Number(utxo.height) || 0))); return 'block #<span class="ghost-pad">' + '0'.repeat(Math.max(0, 7 - bn.length)) + '</span>' + bn; })();
            return '<a class="row-block" href="/block/' + utxo.height + '">' + label + '</a>';
          })() : '<span>\u2014</span>') +
          '<span class="ledger-row-label">UTXO</span>' +
          '<strong>' + (Number.isSafeInteger(utxo.satoshis) ? yerb(utxo.satoshis / 100000000, 8) : '—') + '</strong>' +
          '<span class="row-vout">vout ' + number(utxo.outputIndex) + '</span>' +
          '<code class="row-hash" title="' + esc(utxo.txid) + '">' + esc(utxo.txid.slice(0, 16) + '\u2026' + utxo.txid.slice(-16)) + '</code>' +
        '</div>'
      ).join('')
    : '<div class="ledger-empty">' + (data.history?.utxosAvailable ? (filters.utxo ? 'No unspent outputs match this filter.' : 'No unspent outputs.') : 'Unspent output list is unavailable from the current data sources.') + '</div>';

  const historyNotice = data.history?.limited
    ? '<div class="ledger-warning">Full transaction history is limited to the latest 100 blocks for this high-volume address. Current balance uses confirmed unspent outputs. ' + (data.history?.receivedSnapshot ? 'Lifetime received includes change and is saved through block ' + number(data.history.receivedSnapshot.height) + '.' : 'Lifetime received is being calculated in the background.') + '</div>'
    : data.history?.externalIndex
    ? '<p class="network-note">Balance and transaction history come from the public eIquidus (<a href="https://eiquidus.42-coin.org/address/' + encodeURIComponent(data.address) + '" target="_blank" rel="noopener noreferrer">eiquidus.42-coin.org</a>) index. Dates use your local time. Unspent outputs are shown only when supplied by the available data source.</p>'
    : !data.history?.available
    ? '<div class="ledger-warning">Core address index is unavailable on this node, so activity is a scan of the latest 100 blocks and balance comes from the richlist when the address is listed there. Unavailable values are not zero balances.</div>'
    : balance && data.history?.txidsAvailable && data.history?.utxosAvailable
    ? ''
    : '<div class="ledger-warning">Some address data is unavailable from Core. Unavailable values are not zero balances. Try again shortly.</div>';

  app.innerHTML =
    ledgerHeader('42-COIN ADDRESS', addressLabel(data.address) || 'Address', data.address,
      '<details class="address-qr"><summary>Show address QR code</summary><img width="200" height="200" loading="lazy" src="/api/qr/' + encodeURIComponent(data.address) + '" alt="QR code for ' + esc(data.address) + '"><p>' + esc(data.address) + '</p></details>') +
    watchedAddressNote(data.address) +
    '<div class="address-summary">' + telemetryRail([
      { label: 'BALANCE', value: balance?.balanceYerb == null ? 'Unavailable' : yerb(balance.balanceYerb, 8), noteHtml: balance?.source === 'unspent outputs' ? 'from confirmed UTXOs' : balance?.source === 'richlist top 100 (UTXO set)' ? 'from richlist' : balance?.source === 'eIquidus address index (eiquidus.42-coin.org)' ? 'via <a href="https://eiquidus.42-coin.org/address/' + encodeURIComponent(address) + '" target="_blank" rel="noopener noreferrer">eiquidus.42-coin.org</a>' : 'current' },
      { label: 'RICH LIST RANK', value: !richlistRankAvailable ? 'Unavailable' : richlistRank === null ? '—' : number(richlistRank), note: !richlistRankAvailable ? 'richlist unavailable' : richlistRank === null ? 'outside ' + richlistRankNote : richlistRankNote },
      { label: 'RECEIVED', value: balance?.receivedYerb == null ? 'Unavailable' : yerb(balance.receivedYerb, 8), note: data.history?.receivedSnapshot ? 'through block ' + number(data.history.receivedSnapshot.height) : 'lifetime' },
      { label: data.history?.limited || data.history?.recentAvailable ? 'RECENT TRANSACTIONS' : 'TRANSACTIONS', value: addressCountSummary(totalTransactionsAll, totalTransactions, showTransactionRatio), note: (showTransactionRatio ? 'total / visible · ' : '') + transactionNote },
      { label: 'UTXOS', value: addressCountSummary(utxoTotalAll, utxoTotal, showUtxoRatio), note: (showUtxoRatio ? 'total / visible · ' : '') + 'unspent' }
    ]) + '</div>' +
    '<section class="split-ledger">' +
      '<div class="ledger-pane" id="activity">' +
        railHeading('ACTIVITY', 'Address transactions', totalTransactions === null ? 'History unavailable' : number(totalTransactions) + ((data.history?.limited || data.history?.recentAvailable) ? ' in blocks ' + number(data.history.startHeight) + '–' + number(data.history.endHeight) : ' indexed') + ' · newest first',
          data.history?.txidsAvailable ? addressZeroToggle(address, 'tx', filters.tx, currentPage, currentUtxoPage, filters) : '') +
        pagination +
        '<div class="ledger-list">' + txRows + '</div>' +
        pagination +
      '</div>' +
      '<div class="ledger-pane" id="unspent">' +
        railHeading('AVAILABLE VALUE', 'Unspent outputs', utxoTotal === null ? 'Unavailable' : number(utxoTotal) + ' UTXOs',
          data.history?.utxosAvailable ? addressZeroToggle(address, 'utxo', filters.utxo, currentPage, currentUtxoPage, filters) : '') +
        utxoPagination + '<div class="ledger-list">' + utxoRows + '</div>' + utxoPagination +
      '</div>' +
    '</section>' +
    historyNotice;
  const identityEl = app.querySelector?.('.ledger-header .ledger-identity');
  if (identityEl) {
    identityEl.title = 'Click to copy';
    identityEl.addEventListener('click', async () => {
      const ok = await copyText(String(data.address).replace(/[`\s]/g, ''));
      identityEl.textContent = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => { if (identityEl.isConnected) identityEl.textContent = data.address; }, 2000);
    });
  }
  app.querySelectorAll?.('.row-link').forEach(row => {
    row.addEventListener('click', event => {
      // Only the hash cell opens the transaction; the block link opens the block.
      if (event.target.closest('.row-block')) return;
      if (event.target.closest('.row-conf-link')) return;
      if (!event.target.closest('.row-hash')) return;
      if (row.dataset.href) location.href = row.dataset.href;
    });
  });
  void updateWatchedAddressNote();
  if (['#activity', '#unspent'].includes(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView();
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

function networkMapSeverity(status) {
  return { 'pose-banned': 5, penalized: 4, offline: 3, slow: 2, online: 1 }[status] || 0;
}

function networkMapClusters(items) {
  const groups = new Map();

  for (const item of items) {
    if (!networkMapHasGeo(item)) continue;

    const latitude = Number(item.geo.latitude);
    const longitude = Number(item.geo.longitude);
    // Nodes in the same city always cluster together (one pin, one label),
    // even if their geolocation coordinates differ slightly.
    const cityKey = item.geo.city ? 'city:' + String(item.geo.city).trim().toLowerCase() : null;
    const key = cityKey || (latitude.toFixed(2) + ',' + longitude.toFixed(2));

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

    // A cluster is bright while at least one node is online; otherwise the worst status wins.
    if (item.status === 'online') {
      group.status = 'online';
    } else if (group.status !== 'online' && networkMapSeverity(item.status) > networkMapSeverity(group.status)) {
      group.status = item.status;
    }
  }

  return [...groups.values()];
}

// Azimuthal equidistant projection centered at the north pole, matching
// world-map-azimuthal.svg (square 3600x3600 viewBox on a square canvas):
// x = 1800 + xr * 1800/pi, y = 1800 - yr * 1800/pi, where c is the colatitude.
function networkMapPinPosition(latitude, longitude) {
  const phi = Number(latitude) * Math.PI / 180;
  const lambda = Number(longitude) * Math.PI / 180;
  const c = Math.max(0, Math.PI / 2 - phi);
  const k = c / Math.max(Math.sin(c), 1e-6);
  const left = ((1800 + k * Math.cos(phi) * Math.sin(lambda) * (1800 / Math.PI)) / 3600) * 100;
  const top = ((1800 + k * Math.cos(phi) * Math.cos(lambda) * (1800 / Math.PI)) / 3600) * 100;

  return {
    left: Math.max(0, Math.min(100, left)),
    top: Math.max(0, Math.min(100, top))
  };
}

function networkMapLocationLabel(cluster) {
  return [cluster.city, cluster.region, cluster.countryCode || cluster.country]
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
    '<small>Collateral ' + (node.collateralAmount === null || node.collateralAmount === undefined ? '—' : number(node.collateralAmount)) +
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

function networkMapTourPose(cluster, width, height, scale = 4.5) {
  const point = networkMapPinPosition(cluster.latitude, cluster.longitude);
  return { scale,
    x: Math.min(0, Math.max(width * (1 - scale), width / 2 - point.left / 100 * width * scale)),
    y: Math.min(0, Math.max(height * (1 - scale), height / 2 - point.top / 100 * height * scale)) };
}

async function renderNetworkMap() {
  renderLoading('Locating 42-coin network nodes');

  const params = new URLSearchParams(location.search);
  const view = 'peers';
  const allowedFilters = new Set(['all', 'countries', 'reachable', 'offline', 'pose-banned', 'plotted', 'unlocated', 'online', 'slow', 'penalized']);
  let activeFilter = allowedFilters.has(params.get('filter')) ? params.get('filter') : 'all';

  const data = await api('/api/network-map?view=' + encodeURIComponent(view));

  setRpcState('online', 'Core online');
  document.title = 'Network Map · 42-coin Explorer';

  disposeMap?.();
  disposeMap = null;
  disposeMapFullscreen?.();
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
    ['Reachable', stats.reachable, 'reachable'],
    ['Mapped', stats.plotted, 'plotted']
  ];

  const statCards = statDefinitions.map(([label, value, filter]) =>
    '<button type="button" class="network-stat' + (activeFilter === filter ? ' active' : '') + '"' +
      ' data-map-filter="' + filter + '" title="Show ' + esc(networkMapFilterLabel(filter)) + '">' +
      '<span>' + esc(label) + '</span><strong>' + number(value) + '</strong>' +
    '</button>'
  ).join('');

  app.innerHTML =
    '<section class="network-map-stats">' + statCards + '</section>' +

    '<form class="map-toolbar" id="map-filter-form">' +
      '<label>Find a node<input id="map-search" type="search" maxlength="200" placeholder="IP, city, country code or provider…" value="' + esc(searchQuery) + '"></label>' +
      '<label>Country<select id="map-country"><option value="">All countries</option>' + countryOptions + '</select></label>' +
      '<button type="button" id="map-clear">Clear filters</button>' +
      '<a class="map-refresh" href="/node-map?view=' + view + '">Refresh snapshot</a>' +
      '<span class="map-updated">Updated ' + esc(data.generatedAt ? new Date(data.generatedAt).toLocaleString() : 'time unavailable') + (view === 'peers' ? ' · refreshes every 15 minutes' : '') + '</span>' +
    '</form>' +
    '<div class="network-map-workspace"><section class="panel network-map-panel">' +
      '<div class="network-map-layout">' +
        '<div class="network-map-rail network-map-rail-left">' +
          '<span id="map-zoom-level" class="map-zoom-level">1.0×</span>' +
          '<div class="map-tour-controls"><button type="button" id="map-tour-toggle" aria-pressed="false">Play tour</button></div>' +
        '</div>' +
        '<div id="network-map-canvas" class="network-map-canvas" tabindex="0" role="region" aria-label="Interactive node map. Plus and minus zoom; arrow keys pan; zero resets.">' +
          '<div id="network-map-stage" class="network-map-stage">' +
            '<div id="network-map-base" class="network-map-base" aria-hidden="true"></div>' +
            '<div class="network-map-grid" aria-hidden="true"></div>' +
            '<div id="network-map-pins" class="network-map-pins"></div>' +
            '<div id="network-map-text-overlay" class="network-map-text-overlay" aria-hidden="true"></div>' +
          '</div>' +
          '<div id="network-map-pin-labels" class="network-map-pin-labels" aria-hidden="true"></div>' +
          '<span id="map-tour-location" class="map-tour-location" role="status" aria-live="polite" hidden>World overview</span>' +
          '<aside id="network-map-detail" class="network-map-detail hidden"></aside>' +
        '</div>' +
        '<div class="network-map-rail network-map-rail-right">' +
          '<div class="network-map-controls network-map-fullscreen-controls" aria-label="Map controls">' +
            '<button type="button" id="map-fullscreen" title="Fullscreen" aria-label="Toggle fullscreen">&#x26F6;</button>' +
          '</div>' +
          '<div class="network-map-controls network-map-zoom-controls" aria-label="Zoom controls">' +
            '<button type="button" data-map-zoom="in" title="Zoom in" aria-label="Zoom in">+</button>' +
            '<button type="button" data-map-zoom="out" title="Zoom out" aria-label="Zoom out">−</button>' +
            '<button type="button" id="map-reset-view" class="map-reset-view" data-map-zoom="reset" title="Reset view">Reset view</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="network-map-foot">' +
        '<div class="map-foot-legend-row"><span class="map-legend"><span class="map-legend-item"><i class="pin-dot pin-green"></i>actual versions</span><span class="map-legend-item"><i class="pin-dot pin-red"></i><a class=\"map-legend-link\" href=\"https://github.com/42-coin/42/releases\" target=\"_blank\" rel=\"noopener noreferrer\">update required</a></span></span></div>' +
        '<div class="map-foot-info-row">' +
        '<span>' + esc(data.source) + '</span>' +
        '<span id="network-map-filter-status" role="status" aria-live="polite"></span>' +
        '<span>Geo: HackMyIP · Map: Natural Earth · 1:50m · public domain · azimuthal equidistant</span>' +
        '</div>' +
      '</div>' +
    '</section></div>';
  const canvas = document.querySelector('#network-map-canvas');
  const stage = document.querySelector('#network-map-stage');
  const baseHost = document.querySelector('#network-map-base');
  const pinsElement = document.querySelector('#network-map-pins');
  const pinLabels = document.querySelector('#network-map-pin-labels');
  const detail = document.querySelector('#network-map-detail');
  const filterStatus = document.querySelector('#network-map-filter-status');

  // Inline the vector basemap so it stays crisp at any zoom (an <img> would rasterize once and blur).
  const countryLabelsPromise = fetch('/map-country-labels.json')
    .then(r => (r.ok ? r.json() : [])).catch(() => []);
  if (baseHost && !baseHost.firstChild) {
    fetch('/api/map-svg').then(r => (r.ok ? r.text() : '')).then(async svgText => {
      if (svgText) { baseHost.innerHTML = svgText; applyCountryLabelFilter(); }
      const svg = baseHost.querySelector('svg');
      const labels = await countryLabelsPromise;
      // Skip countries that already have a baked-in label to avoid duplicates.
      const alias = { 'czech republic': 'czechia', 'ivory coast': 'cote divoire', 'east timor': 'timor-leste',
        'macedonia': 'north macedonia', 'swaziland': 'eswatini', 'cape verde': 'cabo verde', 'the bahamas': 'bahamas',
        'democratic republic of the congo': 'dr congo', 'republic of the congo': 'congo', "people's republic of china": 'china',
        'turkiye': 'turkey', 'holland': 'netherlands', 'united states of america': 'united states',
        'western sahara': 'w. sahara', 'south sudan': 's. sudan' };
      const norm = (name) => {
        const n = name.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        return alias[n] || n;
      };
      const toks = (n) => n.replace(/[.]/g, ' ').split(/\s+/).filter(t => t.length > 1);
      const abbrEq = (a, b) => {
        const ta = toks(a), tb = toks(b);
        return ta.length === tb.length && ta.length > 0 && ta.every((t, i) => tb[i] === t || tb[i].startsWith(t));
      };
      const bakedNames = new Set([...svg.querySelectorAll('.map-text')].map(t => norm(t.textContent)));
      const bakedList = [...bakedNames];
      const seen = new Set(bakedNames);
      const extra = labels.filter(l => {
        const n = norm(l.text);
        if (seen.has(n) || bakedList.some(b => abbrEq(b, n))) return false;
        seen.add(n);
        return true;
      });
      if (svg && extra.length) {
        const labels = extra;
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'map-country-extra-labels');
        for (const l of labels) {
          const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
          t.setAttribute('class', 'map-text map-text-extra' + (l.rank <= 2 ? ' map-text-major' : '') + (l.rank > 4 ? ' map-text-tiny' : ''));
          t.setAttribute('x', String(Math.round(l.left * 36)));
          t.setAttribute('y', String(Math.round(l.top * 36)));
          t.setAttribute('text-anchor', 'middle');
          t.setAttribute('fill', l.rank <= 2 ? '#d7efe6' : '#cfe7dd');
          t.setAttribute('stroke', 'rgba(2,10,8,.95)');
          t.setAttribute('stroke-width', l.rank <= 2 ? '7' : '6');
          t.setAttribute('paint-order', 'stroke');
          t.setAttribute('stroke-linejoin', 'round');
          t.textContent = l.text;
          g.append(t);
        }
        svg.append(g);
      }
      // Move country labels into a dedicated overlay above the pins, so labels
      // always render on top of pin circles at any zoom.
      const overlayHost = document.getElementById('network-map-text-overlay');
      if (overlayHost && !overlayHost.firstChild) {
        const overlaySvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        overlaySvg.setAttribute('class', 'network-map-vector network-map-base network-map-text-layer');
        overlaySvg.setAttribute('viewBox', svg.getAttribute('viewBox') || '0 0 3600 1800');
        overlaySvg.setAttribute('preserveAspectRatio', svg.getAttribute('preserveAspectRatio') || 'xMidYMid meet');
        svg.querySelectorAll('.map-text').forEach((t) => overlaySvg.append(t));
        const extraGroup = svg.querySelector('g');
        overlayHost.append(overlaySvg);
      }
    }).catch(() => {});
  }

  let currentClusters = [];
  let mapView = { scale: 1, x: 0, y: 0 };
  let mapCenterWorld = null;
  let mapAnimTimer = null;
  let activeCountryIso = new Set();
  function applyCountryLabelFilter() {
    const hosts = [baseHost && baseHost.querySelector('svg'), document.getElementById('network-map-text-overlay')].filter(Boolean);
    for (const host of hosts) {
      host.querySelectorAll('.map-text').forEach((t) => {
        t.classList.toggle('map-text-active', activeCountryIso.has(t.dataset.iso));
      });
    }
  }
  // On touch devices the composited layer blurs while zooming; keep it vector-crisp instead.
  const finePointer = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches && !('ontouchstart' in window);
  let tourResumeTimer = null;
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
  let tourAnim = null;

  function updateTourButton() {
    const button = document.getElementById('map-tour-toggle');
    const tourLocation = document.getElementById('map-tour-location');
    button.textContent = touring ? 'Pause tour' : 'Play tour';
    button.setAttribute('aria-pressed', String(touring));
    tourLocation.hidden = !touring;
  }
  function pauseTour() {
    touring = false; updateTourButton();
    if (tourFrame !== null) cancelAnimationFrame(tourFrame);
    tourFrame = null; tourStarted = null;
    clearTimeout(tourResumeTimer);
    if (tourAnim) { tourAnim.cancel(); tourAnim = null; }
    canvas.classList.remove("is-animating");
    applyMapView();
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
      if (tourAnim) { tourAnim.cancel(); tourAnim = null; }
      applyMapView();
      tourFrom = { ...mapView };
      tourTo = stop ? networkMapTourPose(stop, rect.width, rect.height) : { scale: 1, x: 0, y: 0 };
      document.getElementById('map-tour-location').textContent = stop
        ? networkMapLocationLabel(stop) + ' · ' + number(stop.nodes.length) + ' nodes'
        : 'World overview';
      // The stage transform is owned by the compositor during the leg; the rAF
      // loop below only refreshes the cheap derived UI (badge, pin labels).
      canvas.classList.add("is-animating");
      tourAnim = stage.animate(
        [{ transform: viewTransformCss(tourFrom) }, { transform: viewTransformCss(tourTo) }],
        { duration: 4800, easing: 'cubic-bezier(0.42, 0, 0.58, 1)', fill: 'forwards' }
      );
    }
    const progress = Math.min(1, (now - tourStarted) / 4800);
    const smooth = progress * progress * (3 - 2 * progress);
    mapView = {
      scale: tourFrom.scale + (tourTo.scale - tourFrom.scale) * smooth,
      x: tourFrom.x + (tourTo.x - tourFrom.x) * smooth,
      y: tourFrom.y + (tourTo.y - tourFrom.y) * smooth
    };
    clampMapView();
    applyMapViewExtras();
    if (now - tourStarted >= 5100) {
      tourStarted = null;
      if (tourAnim) { tourAnim.cancel(); tourAnim = null; }
      mapView = { ...tourTo };
      // Drop the compositing layer and let the browser paint a crisp frame during the pause.
      applyMapView();
      canvas.classList.remove("is-animating");
      void stage.offsetWidth;
      clearTimeout(tourResumeTimer);
      tourResumeTimer = setTimeout(startTour, 2100);
      return;
    }
    startTour();
  }
  const observer = new IntersectionObserver(entries => {
    tourVisible = entries[0].isIntersecting;
    if (!tourVisible) { if (tourFrame !== null) cancelAnimationFrame(tourFrame); tourFrame = null; tourStarted = null; if (tourAnim) { tourAnim.cancel(); tourAnim = null; } }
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

  function viewTransformCss(view) {
    return 'translate(' + view.x.toFixed(2) + 'px,' + view.y.toFixed(2) + 'px) scale(' +
      view.scale.toFixed(4) + ')';
  }

  function applyMapView() {
    if (!stage) return;
    if (finePointer) {
      canvas.classList.add('is-animating');
      clearTimeout(mapAnimTimer);
      mapAnimTimer = setTimeout(() => {
        canvas.classList.remove('is-animating');
        // Force a crisp re-raster of the inline SVG at the final zoom.
        stage.style.transform = stage.style.transform + '';
        void stage.offsetWidth;
        repelPinLabels();
      }, 60);
    }
    clampMapView();
    stage.style.zoom = '';
    stage.style.transform = viewTransformCss(mapView);
    applyMapViewExtras();
  }

  // World point currently under the canvas center; refreshed on user zoom/pan
  // only, so a later resize can re-anchor the map to the same spot.
  function trackMapCenter() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    // The stage matches the canvas box and the SVG viewBox scales with it,
    // so track the center as a fraction of the canvas, not absolute px.
    mapCenterWorld = { x: (rect.width / 2 - mapView.x) / (rect.width * mapView.scale), y: (rect.height / 2 - mapView.y) / (rect.height * mapView.scale) };
  }

  // Re-anchor the map so the same world point stays under the canvas center
  // after the canvas resizes (fullscreen toggle, window resize).
  function recenterMapView() {
    if (!canvas || !mapCenterWorld || mapView.scale <= 1) return;
    const rect = canvas.getBoundingClientRect();
    mapView.x = rect.width / 2 - mapCenterWorld.x * rect.width * mapView.scale;
    mapView.y = rect.height / 2 - mapCenterWorld.y * rect.height * mapView.scale;
    applyMapView();
  }

  // Badge, pin labels and pin counter-scale — cheap DOM writes that still need
  // to track mapView every animation frame, but never touch the stage transform.
  function applyMapViewExtras() {
    canvas.classList.toggle('is-zoomed', mapView.scale > 1);
    canvas.classList.toggle('map-label-zoom', mapView.scale >= 1.35);
    canvas.classList.toggle('map-detail-zoom', mapView.scale >= 1.6);
    canvas.classList.toggle('map-close-zoom', mapView.scale >= 2.1);
    canvas.classList.toggle('map-mid-zoom', mapView.scale >= 4.6);
    canvas.classList.toggle('map-ultra-zoom', mapView.scale >= 8);
    canvas.classList.toggle('map-max-zoom', mapView.scale >= 23.5);
    canvas.style.setProperty('--map-text-scale', (1 / mapView.scale).toFixed(4));
    const zoomBadge = document.getElementById('map-zoom-level');
    if (zoomBadge) zoomBadge.textContent = mapView.scale.toFixed(1) + '×';
    if (pinLabels) {
      const rect = canvas.getBoundingClientRect();
      pinLabels.querySelectorAll('.network-pin-city').forEach((el) => {
        const l = Number(el.dataset.pinLeft), t = Number(el.dataset.pinTop);
        if (!Number.isFinite(l) || !Number.isFinite(t)) return;
        const x = mapView.x + (l / 100) * rect.width * mapView.scale;
        const y = mapView.y + (t / 100) * rect.height * mapView.scale;
        el.style.left = x + 'px';
        el.style.top = y + 'px';
        // Hide labels whose pin is outside the visible viewport (e.g. other continents at high zoom).
        el.classList.toggle('is-offscreen', x < -60 || y < -30 || x > rect.width + 60 || y > rect.height + 30);
      });
    }

    // Spread city labels apart only when the map is not moving.
    if (pinLabels && !canvas.classList.contains('is-animating')) repelPinLabels();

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

  // Simple force-repel: push overlapping city labels apart (never hide them).
  function repelPinLabels() {
    const labels = [...pinLabels.querySelectorAll('.network-pin-city:not(.is-offscreen)')];
    if (labels.length < 2) return;
    const rect = canvas.getBoundingClientRect();
    const items = labels.map(el => {
      const r = el.getBoundingClientRect();
      const x = Number(el.style.left.replace('px', '')) || 0;
      const y = Number(el.style.top.replace('px', '')) || 0;
      return { el, x, y, w: r.width, h: r.height };
    });
    for (let iter = 0; iter < 24; iter++) {
      let moved = false;
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i], b = items[j];
          const ax = a.x + a.w / 2, ay = a.y + a.h / 2;
          const bx = b.x + b.w / 2, by = b.y + b.h / 2;
          const overlapX = (a.w + b.w) / 2 + 2 - Math.abs(ax - bx);
          const overlapY = (a.h + b.h) / 2 + 2 - Math.abs(ay - by);
          if (overlapX <= 0 || overlapY <= 0) continue;
          moved = true;
          if (overlapX < overlapY) {
            const dir = ax < bx ? -1 : 1;
            a.x += dir * overlapX * 0.05; b.x -= dir * overlapX * 0.05;
          } else {
            const dir = ay < by ? -1 : 1;
            a.y += dir * overlapY * 0.05; b.y -= dir * overlapY * 0.05;
          }
        }
      }
      if (!moved) break;
    }
    for (const it of items) {
      it.x = Math.max(0, Math.min(rect.width - it.w, it.x));
      it.y = Math.max(0, Math.min(rect.height - it.h, it.y));
      it.el.style.left = it.x + 'px';
      it.el.style.top = it.y + 'px';
    }
  }

  function zoomMapAt(clientX, clientY, nextScale) {
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const oldScale = mapView.scale;
    const maxZoom = 24;
    const scale = Math.max(1, Math.min(maxZoom, nextScale));

    if (Math.abs(scale - oldScale) < 0.0001) return;

    const cursorX = clientX - rect.left;
    const cursorY = clientY - rect.top;
    const worldX = (cursorX - mapView.x) / oldScale;
    const worldY = (cursorY - mapView.y) / oldScale;

    mapView.scale = scale;
    mapView.x = cursorX - worldX * scale;
    mapView.y = cursorY - worldY * scale;
    applyMapView();
    trackMapCenter();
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
    mapCenterWorld = null;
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
    const cc = String(cluster.countryCode || '').toLowerCase();
    const flag = !cluster.unlocated && /^[a-z]{2}$/.test(cc)
      ? '<img class="peer-flag map-detail-flag" src="https://flagcdn.com/24x18/' + cc + '.png" alt="' + esc(cc.toUpperCase()) + '" width="24" height="18" loading="lazy">'
      : '';
    const nodes = cluster.nodes.slice(0, 20);

    pauseTour();
    detail.classList.remove('hidden');
    detail.innerHTML =
      '<button class="map-detail-close" type="button" aria-label="Close">×</button>' +
      '<p class="eyebrow">APPROXIMATE LOCATION</p>' +
      '<h3>' + flag + esc(location) + '</h3>' +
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
    activeCountryIso = new Set(currentClusters.map((cl) => cl.country).filter(Boolean));
    applyCountryLabelFilter();
    tourStops = networkMapTourStops(currentClusters);
    tourIndex = -1; tourStarted = null;

    pinsElement.innerHTML = currentClusters.map((cluster, index) => {
      const label = networkMapLocationLabel(cluster);
      const count = cluster.nodes.length;
      const position = networkMapPinPosition(cluster.latitude, cluster.longitude);

      const legacy013 = cluster.nodes.some(n => versionAtLeast(n.subversion, 0, 13, 0));
      return '<button class="network-pin status-' + esc(cluster.status) + (count > 1 ? ' cluster' : '') + (legacy013 ? ' version-0130' : '') + '"' +
        ' type="button" aria-label="' + esc(label + ', ' + count + (count > 1 ? ' nodes. Zoom to cluster or view details' : ' node')) + '" data-map-cluster="' + index + '"' +
        ' data-map-left="' + position.left.toFixed(4) + '"' +
        ' data-map-top="' + position.top.toFixed(4) + '"' +
        ' title="' + esc(label + ' · ' + count + (count === 1 ? ' node' : ' nodes')) + '">' +
        (count > 1 ? '<span>' + number(count) + '</span>' : '') +
      '</button>';
    }).join('');

    if (pinLabels) {
      pinLabels.innerHTML = currentClusters.map((cluster, index) => {
        const position = networkMapPinPosition(cluster.latitude, cluster.longitude);
        const pinLabel = cluster.city || cluster.region;
        return pinLabel
          ? '<span class="network-pin-city" data-pin-left="' + position.left.toFixed(4) + '" data-pin-top="' + position.top.toFixed(4) + '" data-pin-count="' + cluster.nodes.length + '">' + esc(pinLabel) + '</span>'
          : '';
      }).join('');
    }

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
          mapView = networkMapTourPose(cluster, width, height, 6.5);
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

  document.addEventListener('fullscreenchange', () => {
    recenterMapView();
    const until = performance.now() + 1000;
    const tick = () => {
      recenterMapView();
      if (performance.now() < until) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  // Most reliable signal that the canvas itself changed size (fullscreen etc.):
  // re-anchor immediately when the observer reports the new box.
  if (window.ResizeObserver && canvas) {
    let lastCanvasW = 0;
    let lastCanvasH = 0;
    new ResizeObserver(() => {
      const rect = canvas.getBoundingClientRect();
      if (Math.abs(rect.width - lastCanvasW) < 1 && Math.abs(rect.height - lastCanvasH) < 1) return;
      lastCanvasW = rect.width;
      lastCanvasH = rect.height;
      recenterMapView();
    }).observe(canvas);
  }

  const mapWorkspace = document.querySelector('.network-map-workspace');
  const mapFullscreenButton = document.getElementById('map-fullscreen');
  const setMapFallbackFullscreen = (open) => {
    mapWorkspace?.classList.toggle('is-fullscreen', open);
    document.body.classList.toggle('map-fullscreen-open', open);
    recenterMapView();
  };
  const onMapFullscreenKeydown = (event) => {
    if (event.key === 'Escape' && mapWorkspace?.classList.contains('is-fullscreen')) {
      event.preventDefault();
      setMapFallbackFullscreen(false);
    }
  };
  mapFullscreenButton?.addEventListener('click', async () => {
    pauseTour();
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    if (mapWorkspace?.classList.contains('is-fullscreen')) {
      setMapFallbackFullscreen(false);
      return;
    }
    if (mapWorkspace?.requestFullscreen) {
      try {
        await mapWorkspace.requestFullscreen();
        return;
      } catch {}
    }
    setMapFallbackFullscreen(true);
  });
  document.addEventListener('keydown', onMapFullscreenKeydown);
  disposeMapFullscreen = () => {
    document.removeEventListener('keydown', onMapFullscreenKeydown);
    if (document.fullscreenElement === mapWorkspace) document.exitFullscreen?.();
    setMapFallbackFullscreen(false);
    disposeMapFullscreen = null;
  };

  canvas?.addEventListener('wheel', (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    pauseTour();
    if (event.target.closest('.network-map-detail')) return;
    event.preventDefault();
    zoomMapAt(event.clientX, event.clientY, mapView.scale * (event.deltaY < 0 ? 1.18 : 1 / 1.18));
  }, { passive: false });

  canvas?.addEventListener('dblclick', (event) => {
    if (event.target.closest('.network-pin, .network-map-controls, .network-map-detail, .map-tour-controls, .map-zoom-level, .map-reset-view')) return;
    event.preventDefault();
    zoomMapAt(event.clientX, event.clientY, mapView.scale * 1.5);
  });

  canvas?.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.map-tour-controls, .map-zoom-level, .map-reset-view')) return;
    pauseTour();
    if (event.pointerType === 'touch' && mapView.scale <= 1) return;
    if (event.target.closest('.network-pin, .network-map-controls, .network-map-detail, .map-tour-controls, .map-zoom-level, .map-reset-view')) return;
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
    trackMapCenter();
    applyMapView();
  });

  function finishMapDrag(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    dragState = null;
    canvas?.classList.remove('is-dragging');
  }

  let pinchState = null;
  canvas?.addEventListener('touchstart', (event) => {
    if (event.touches.length === 2) {
      pauseTour();
      const t0 = event.touches[0], t1 = event.touches[1];
      pinchState = { d: Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY), scale: mapView.scale };
    }
  }, { passive: true });
  canvas?.addEventListener('touchmove', (event) => {
    if (!pinchState || event.touches.length !== 2) return;
    event.preventDefault();
    const t0 = event.touches[0], t1 = event.touches[1];
    const d = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
    zoomMapAt((t0.clientX + t1.clientX) / 2, (t0.clientY + t1.clientY) / 2, pinchState.scale * (d / pinchState.d));
  }, { passive: false });
  canvas?.addEventListener('touchend', () => { pinchState = null; });
  canvas?.addEventListener('pointerup', finishMapDrag);
  canvas?.addEventListener('pointercancel', finishMapDrag);
  window.addEventListener('resize', () => { recenterMapView(); applyMapView(); }, { passive: true });
  trackMapCenter();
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
  const burnedTotal = transactionBurned(tx);
  const inputs = tx.inputDetails || tx.vin || [];
  const pageSize = 20;
  const pages = { inputs: 0, outputs: 0 };
  function flowRows(side) {
    const rows = side === 'inputs' ? inputs : outputs;
    const start = pages[side] * pageSize;
    const cards = rows.slice(start, start + pageSize).map((row, index) => {
      if (row.coinbase) return '<article class="tx-flow-card"><strong>Newly created coins</strong><p>Block reward and transaction fees</p></article>';
      const incoming = side === 'inputs';
      const addresses = incoming ? (row.addresses || []) : (row.scriptPubKey?.addresses || (row.scriptPubKey?.address ? [row.scriptPubKey.address] : []));
      const amount = incoming ? (row.available ? number(row.amountYerb, 8) : 'Amount unavailable') : number(row.value, 8);
      const link = incoming ? '<a href="/tx/' + encodeURIComponent(row.txid) + '#output-' + row.vout + '">← Source · output ' + esc(row.vout) + '</a>' :
        (row.spentTxId ? '<a href="/tx/' + encodeURIComponent(row.spentTxId) + '#input-' + row.spentIndex + '">Follow spend →</a>' :
          (row.spendStatus === 'unspent' ? '<span>Unspent</span>' : '<span>Spend status unavailable</span>'));
      return '<article class="tx-flow-card" id="' + (incoming ? 'input-' + (start + index) : 'output-' + row.n) + '" tabindex="-1"><strong>' + esc(amount) + '</strong><small>' + (incoming ? 'INPUT ' + (start + index) : 'OUTPUT ' + row.n) + '</small>' +
        '<div class="tx-flow-address">' + (addresses.length ? addresses.map(address => '<a href="/address/' + encodeURIComponent(address) + '">' + esc(address) + '</a>').join('<br>') : '<span>Script / address unavailable</span>') + '</div><div class="tx-follow">' + link + '</div></article>';
    }).join('');
    return (cards || '<p>No ' + side + ' in this transaction.</p>') + (rows.length > pageSize ? '<nav class="rail-pagination" aria-label="' + side + ' pages"><button data-flow="' + side + '" data-step="-1" ' + (!pages[side] ? 'disabled' : '') + '>Previous</button><span>' + (start + 1) + '–' + Math.min(start + pageSize, rows.length) + ' of ' + rows.length + '</span><button data-flow="' + side + '" data-step="1" ' + (start + pageSize >= rows.length ? 'disabled' : '') + '>Next</button></nav>' : '');
  }

  const actions = copyButton(tx.txid, 'transaction ID') +
    (tx.blockhash ? '<a href="/block/' + encodeURIComponent(tx.blockhash) + '">BLOCK ↗</a>' : '');

  app.innerHTML =
    ledgerHeader(tx.confirmations ? 'CONFIRMED TRANSACTION' : 'MEMPOOL TRANSACTION', 'Transaction', tx.txid, actions) +
    '<div class="tx-overview">' + [
      ['Total output', number(totalOutput, 8)],
      ['Network fee', tx.feeYerb == null ? '—' : number(tx.feeYerb, 8)],
      ['Confirmations', number(tx.confirmations)],
      ['Size', bytes(tx.size)],
      ['Burned 42', number(burnedTotal, 8)]
    ].map(([label, value]) => '<div><span>' + esc(label) + '</span><strong>' + esc(value) + '</strong></div>').join('') + '</div>' +
    '<div class="tx-context"><span>' + (tx.blocktime || tx.time ? '<strong class="detail-time">' + esc(new Date((tx.blocktime || tx.time) * 1000).toLocaleString()) + '</strong>' : 'Awaiting confirmation') + '</span></div>' +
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


function networkTrendChart(items, field, title, format, secondField) {
  if (items.length < 2) return '<section class="network-chart"><h3>' + title + '</h3><p>Collecting observations. Charts appear after two samples, approximately five minutes apart. No earlier history is inferred.</p></section>';
  const minTime = items[0].time, maxTime = items.at(-1).time;
  const segmentsFor = (key) => {
    const rows = items.filter(row => Number.isFinite(Number(row[key])));
    if (!rows.length) return null;
    const values = rows.map(row => Number(row[key]));
    const minimum = Math.min(...values), maximum = Math.max(...values);
    const segments = []; let current = [];
    rows.forEach((row, index) => {
      if (index && row.time - rows[index - 1].time > 900) { segments.push(current); current = []; }
      current.push((20 + (row.time - minTime) / Math.max(1, maxTime - minTime) * 760).toFixed(2) + ',' + (160 - (Number(row[key]) - minimum) / Math.max(1e-12, maximum - minimum) * 130).toFixed(2));
    });
    segments.push(current);
    return { minimum, maximum, segments: segments.filter(points => points.length > 1) };
  };
  const main = segmentsFor(field);
  const secondary = secondField ? segmentsFor(secondField) : null;
  if (!main) return '<section class="network-chart"><h3>' + title + '</h3><p>No observations for this metric in the selected window.</p></section>';
  const mainClass = 'network-chart-line' + (field === 'difficulty' ? ' network-chart-line-pow' : '');
  const lines = main.segments.map(points => '<polyline class="' + mainClass + '" points="' + points.join(' ') + '"/>').join('')
    + (secondary ? secondary.segments.map(points => '<polyline class="network-chart-line network-chart-line-pos" points="' + points.join(' ') + '"/>').join('') : '');
  const rangeText = esc(format(main.minimum)) + ' – ' + esc(format(main.maximum))
    + (secondary ? ' · PoS ' + esc(format(secondary.minimum)) + ' – ' + esc(format(secondary.maximum)) : '');
  return '<section class="network-chart"><h3>' + title + '</h3><p>' + rangeText + '</p>' +
    '<svg viewBox="0 0 800 180" role="img" aria-label="' + esc(title) + ' over the selected period"><path d="M20 20V160H780" class="chart-axis"/>' +
    lines + '</svg>' +
    '<div class="chart-range"><span>' + esc(new Date(minTime * 1000).toLocaleString()) + '</span><span>' + esc(new Date(maxTime * 1000).toLocaleString()) + '</span></div></section>';
}

function peerConnectionHtml(peer) {
  if (peer.offline) {
    const lastSeen = Number(peer.lastSeen);
    return '<span class="peer-offline-label">Offline' + (Number.isFinite(lastSeen) && lastSeen > 0 ? ' · last seen ' + esc(new Date(lastSeen).toLocaleString()) : '') + '</span>';
  }
  return '<span>' + (peer.inbound ? 'Inbound' : 'Outbound') + '</span>' + (!peer.inbound ? copyButton('addnode=' + peer.address, 'addnode command') : '');
}

async function renderNetworkHealth() {
  renderLoading('Reading network observations');
  const days = [1,7,30].includes(Number(new URLSearchParams(location.search).get('days'))) ? Number(new URLSearchParams(location.search).get('days')) : 7;
  const windowSize = [100, 500, 1000].includes(Number(new URLSearchParams(location.search).get('window')))
    ? Number(new URLSearchParams(location.search).get('window')) : 100;
  const [history, snapshot, minerBlocks] = await Promise.all([
    api('/api/network-history?days=' + days),
    api('/api/v1/network/peers'),
    api('/api/extraction?limit=' + windowSize).catch(() => [])
  ]);
  const peers = [...new Map(snapshot.items.map(peer => {
    const host = peer.address?.startsWith('[') ? peer.address.slice(0, peer.address.indexOf(']') + 1) : peer.address?.split(':')[0];
    return [host || peer.address, peer];
  })).values()];
  const offlineCount = peers.filter(peer => peer.offline).length;
  const onlineCount = peers.length - offlineCount;
  document.title = 'Network health · 42-coin Explorer'; setRpcState('online', 'Core online');
  app.innerHTML = ledgerHeader('NETWORK', 'Network health', 'Observed hashrate, difficulty, miners and current peer connections') +
    '<nav class="rail-pagination network-range-nav"><a href="/network?days=1">24 hours</a><a href="/network?days=7">7 days</a><a href="/network?days=30">30 days</a></nav>' +
    '<div class="network-chart-grid">' + networkTrendChart(history.items, 'hashrate', 'Estimated network hashrate', hashRate) + networkTrendChart(history.items, 'difficulty', 'Difficulty (PoW / PoS)', value => number(value, 8), 'posDifficulty') + '</div>' +
    '<p class="network-note">' + number(history.items.length) + ' observations · sampled every five minutes · gaps remain visible · ' + days + '-day window</p>' +
    (minerBlocks.length ? minersSectionHtml(minerBlocks, windowSize, '/network') : '') +
    '<section class="peer-panel">' +
    '<div class="peer-snapshot-head">' + railHeading('', 'Peers and versions', number(peers.length) + ' distinct IPs · ' + number(onlineCount) + ' online · ' + number(offlineCount) + ' offline · ' + number(snapshot.count) + ' live connections · grouped by client version') + '</div>' +
    '<p>Copy an addnode command for your own node. Inbound peers may use temporary source ports; commands are offered only for live outbound peers.</p>' +
    (() => {
      const groups = new Map();
      for (const peer of peers) {
        const key = peer.subversion || 'Unknown version';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(peer);
      }
      const sortedGroups = [...groups.entries()]
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
      const versionColor = version => versionAtLeast(version, 0, 13, 0) ? '#4ade80' : '#ff7a59';
      const groupsHtml = sortedGroups.map(([version, list], segIndex) => {
        const share = peers.length ? Math.round((list.length / peers.length) * 100) : 0;
        const offlineInGroup = list.filter(peer => peer.offline).length;
        const versionClass = versionAtLeast(version, 0, 13, 0) ? ' class="version-0130"' : '';
        return '<section class="peer-version-group"><div class="peer-version-head" data-peer-seg="' + segIndex + '">' +
        '<button type="button" class="peer-version-toggle" aria-expanded="false">Show</button>' +
        '<h3 class="peer-version-title"><code' + versionClass + '>' + esc(String(version)) + '</code></h3><span class="peer-version-count">' + number(list.length) + ' peer' + (list.length === 1 ? '' : 's') + (offlineInGroup ? ' · ' + number(offlineInGroup) + ' offline' : '') + ' <i class="peer-count-dot ' + (versionAtLeast(version, 0, 13, 0) ? 'dot-current' : 'dot-outdated') + '"></i> ' + number(share) + '%</span></div>' +
        '<div class="peer-version-rows" hidden>' +
        list.map(peer => {
          const countryCode = peer.geo ? String(peer.geo.countryCode || '').toLowerCase() : '';
          const location = peer.geo ? [peer.geo.city, peer.geo.countryCode || peer.geo.country].filter(Boolean).join(', ') : '';
          const flag = countryCode && /^[a-z]{2}$/.test(countryCode)
            ? '<img class="peer-flag" src="https://flagcdn.com/16x12/' + countryCode + '.png" alt="' + esc(countryCode.toUpperCase()) + '" width="16" height="12" loading="lazy">'
            : '';
          const provider = peer.geo ? [peer.geo.isp, peer.geo.asn ? 'AS' + peer.geo.asn : null].filter(Boolean).join(' · ') : '';
          return '<div class="peer-tools-row' + (peer.offline ? ' peer-offline' : '') + '"><code>' + esc(peer.address) + '</code><span>protocol ' + number(peer.version) + '</span>' +
            (location ? '<span>' + esc(location) + '</span>' : '') + (flag || '') +
            (provider ? '<span class="peer-isp">' + esc(provider) + '</span>' : '') + peerConnectionHtml(peer) + '</div>';
        }).join('') +
        '</div></section>';
      }).join('');
      // Donut chart of peer share by client version (green >= 0.13.0, red below).
      const total = peers.length || 1;
      const radius = 60;
      const circumference = 2 * Math.PI * radius;
      let arcOffset = 0;
      const arcs = sortedGroups.map(([version, list], segIndex) => {
        const share = list.length / total;
        const dash = share * circumference;
        const pct = Math.round(share * 100);
        const midAngle = (arcOffset + share / 2) * 2 * Math.PI - Math.PI / 2;
        const labelX = (80 + radius * Math.cos(midAngle)).toFixed(1);
        const labelY = (80 + radius * Math.sin(midAngle)).toFixed(1);
        const arc = '<circle data-peer-seg="' + segIndex + '" data-peer-version="' + esc(version) + '" cx="80" cy="80" r="' + radius + '" fill="none" stroke="' + versionColor(version) + '" class="peer-chart-segment"' +
          ' stroke-width="32"' +
          ' stroke-dasharray="' + dash.toFixed(2) + ' ' + (circumference - dash).toFixed(2) + '" stroke-dashoffset="' + (-arcOffset * circumference).toFixed(2) + '"' +
          ' transform="rotate(-90 80 80)"><title>' + esc(version) + ' — ' + number(list.length) + ' peer' + (list.length === 1 ? '' : 's') + ' (' + number(pct) + '%)</title></circle>' +
          (share >= 0.045 ? '<text x="' + labelX + '" y="' + labelY + '" text-anchor="middle" dominant-baseline="central" class="peer-chart-pct">' + number(pct) + '%</text>' : '');
        arcOffset += share;
        return arc;
      }).join('');
      const donut = '<svg viewBox="0 0 160 160" class="peer-version-chart" role="img" aria-label="Peer share by client version">' + arcs +
        '<text x="80" y="77" text-anchor="middle" class="peer-chart-total">' + number(peers.length) + '</text>' +
        '<text x="80" y="95" text-anchor="middle" class="peer-chart-sub">known peers</text></svg>';
      return '<div class="peer-snapshot-grid"><div class="peer-groups-col">' + groupsHtml + '</div>' +
        '<aside class="peer-chart-col">' + donut + '<div class="peer-chart-selection" aria-live="polite" hidden></div></aside></div>' +
        '<p class="network-note">Updated ' + esc(new Date(snapshot.asOf).toLocaleString()) + ' · live peers refresh every 15 minutes · offline peers shown for 12 hours.</p>' +
        '<div class="map-foot-legend-row peer-legend-row"><span class="map-legend"><span class="map-legend-item"><i class="pin-dot pin-green"></i>actual versions (&#8805; 0.13.0)</span><span class="map-legend-item"><i class="pin-dot pin-red"></i><a class="map-legend-link" href="https://github.com/42-coin/42/releases" target="_blank" rel="noopener noreferrer">update required</a></span></span></div>';
    })() + '</section>';
  bindMinersChart();
  bindPeerChart();
  if (location.hash === '#miners' || new URLSearchParams(location.search).has('window')) {
    document.getElementById('miners')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

async function renderMovements() {
  renderLoading('Scanning the latest 100 confirmed blocks');
  const raw = new URLSearchParams(location.search).get('minimum') || '0.001';
  const minimum = /^\d{1,12}(?:\.\d{1,8})?$/.test(raw) ? raw : '0.001';
  const data = await api('/api/movement?minimum=' + encodeURIComponent(minimum));
  document.title = 'Large movements · 42-coin Explorer'; setRpcState('online', 'Core online');
  const extBase = /eiquidus/i.test(data.source || '') ? 'https://eiquidus.42-coin.org' : null;
  if (data.thresholds) movementThresholds = data.thresholds;
  app.innerHTML = '<div class="transactions-page">' + ledgerHeader('MOVEMENT', 'Large movements', 'Non-coinbase transactions by total native output value') +
    '<form class="tool-form" action="/movement"><label>Minimum total output (42)<input name="minimum" value="' + esc(minimum) + '" inputmode="decimal"></label><button>Filter</button></form>' +
        '<section class="ledger-section">' + railHeading('RECENT ACTIVITY', 'Large movements', 'non-coinbase transactions by total output value') + '<div class="recent-tx-list">' + (data.items.length ? data.items.map((tx, index) => '<div class="recent-tx-row">' +
      '<span class="ledger-index">' + String(index + 1).padStart(2, '0') + '</span>' +
      '<span class="recent-tx-kind ' + (tx.pos ? 'is-pos' : 'is-pow') + '" title="' + (tx.pos ? 'proof-of-stake block' : 'proof-of-work block') + '"><a class="recent-tx-kind-link" href="/network#miners" aria-label="Open Miners in Network">' + (tx.pos ? 'POS' : 'POW') + '</a></span>' +
      '<a class="recent-tx-id" href="/tx/' + encodeURIComponent(tx.txid) + '?block=' + encodeURIComponent(tx.blockHash) + '" title="' + esc(tx.txid) + '"><code>' + esc(tx.txid) + '</code></a>' +
      '<a href="/block/' + tx.height + '"><span><small>BLOCK</small><b>#' + number(tx.height) + '</b></span></a>' +
      '<span><small>AGE</small><b>' + timeAgoHtml(tx.time) + '</b></span>' +
      '<span><small>IN / OUT</small><b>' + number(tx.inputs) + ' / ' + number(tx.outputs) + '</b></span>' +
      '<span><small>TOTAL OUT</small><b><span class="' + movementAmountClass(tx.outputYerb) + '">' + esc(tx.outputYerb) + '</span></b></span>' +
    '</div>').join('') : '<div class="ledger-empty">No transactions meet this threshold in the scanned block range.</div>') + '</div></section>' +
    '<p class="network-note">' + (extBase ? 'Movement index by eIquidus (<a href="' + extBase + '/movement" target="_blank" rel="noopener noreferrer">eiquidus.42-coin.org</a>)' : (data.source ? esc(data.source) : '')) + (data.source || extBase ? '. ' : '') + (data.fromHeight != null ? 'Scanned blocks ' + number(data.fromHeight) + '–' + number(data.tip) + ' (' + number(data.blocksScanned) + ' blocks). ' : '') + 'Output totals include change and are not the amount sent to another owner.</p>' +
    '</div>';
}
async function route(background = false) {
  disposeRichlistFullscreen?.();
  disposeMapFullscreen?.();
  disposeOrderbookAlignment?.();
  if (!background) { pageGeneration++; pageApiPaths.clear(); }
  const section = location.pathname.split('/')[1];
  const activeSection = ({ block: 'blocks', tx: 'transactions', address: 'addresses' })[section] || section;
  document.body.dataset.page = activeSection || 'home';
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

    if (parts[0] === 'transactions') {
      return await renderTransactions();
    }

    if (parts[0] === 'richlist') return await renderRichlist();

    if (parts[0] === 'extraction') return await renderExtraction();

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
      return await renderAddress(decodeURIComponent(parts.slice(1).join('/')).replace(/[`\s]/g, ''));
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
    showNotice('Enter a block height, block hash, transaction ID, or 42-coin address.', 'error');
    return;
  }

  try {
    const result = await api('/api/search?q=' + encodeURIComponent(query));

    if (result.type === 'block') {
      location.href = '/block/' + encodeURIComponent(result.target);
    } else if (result.type === 'tx') {
      location.href = '/tx/' + encodeURIComponent(result.target) + (result.block ? '?block=' + encodeURIComponent(result.block) : '');
    } else if (result.type === 'address') {
      location.href = '/address/' + encodeURIComponent(result.target);
    }
  } catch (error) {
    showNotice(error.message, 'error');
  }
});

window.addEventListener('42-coin-layout-theme-change', () => {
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
      bindOrderbookAlignment();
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

setInterval(refreshExplorerPage, 420000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshExplorerPage();
});

const footerVersion = typeof document.getElementById === 'function' ? document.getElementById('footer-version') : null;
if (footerVersion && !footerVersion.dataset.copyBound) {
footerVersion.dataset.copyBound = '1';
footerVersion.addEventListener('click', async () => {
  const text = footerVersion.textContent.trim();
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch { /* fall through to legacy path */ }
  if (!ok) {
    // Legacy fallback for non-secure (HTTP) contexts.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  footerVersion.title = ok ? 'Copied!' : 'Copy failed';
  let toast = footerVersion.parentElement ? footerVersion.parentElement.querySelector('.footer-copy-toast') : null;
  if (!toast && footerVersion.parentElement) {
    toast = document.createElement('span');
    toast.className = 'footer-copy-toast';
    footerVersion.parentElement.append(toast);
  }
  if (toast) {
    toast.textContent = ok ? 'Copied!' : 'Copy failed';
    toast.classList.add('visible');
    setTimeout(() => { toast.classList.remove('visible'); footerVersion.title = 'Copy version'; }, 1200);
  } else {
    setTimeout(() => { footerVersion.title = 'Copy version'; }, 1200);
  }
});
}

route();
