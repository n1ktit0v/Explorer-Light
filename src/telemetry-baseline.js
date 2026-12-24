export const BASELINE_WINDOW_SECONDS = 24 * 60 * 60;
export const NETWORK_BASELINE_TOLERANCE_SECONDS = 30 * 60;
export const MARKET_BASELINE_TOLERANCE_SECONDS = 2 * 60 * 60;

export function metricNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function epochSeconds(value) {
  const numeric = metricNumber(value);
  if (numeric === null) return null;
  return Math.floor(numeric > 100000000000 ? numeric / 1000 : numeric);
}

export function baselineFor(rows, selector, nowSeconds, toleranceSeconds) {
  const target = nowSeconds - BASELINE_WINDOW_SECONDS;
  let best = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.observed === false) continue;
    const timestamp = epochSeconds(row?.timestamp ?? row?.time);
    const value = metricNumber(typeof selector === 'function' ? selector(row) : row?.[selector]);
    if (timestamp === null || value === null) continue;
    const distance = Math.abs(timestamp - target);
    if (distance > toleranceSeconds) continue;
    if (!best || distance < best.distance || (distance === best.distance && timestamp > best.timestamp)) {
      best = { value, timestamp, distance };
    }
  }
  return best ? { value: best.value, timestamp: best.timestamp } : null;
}

export function referenceMetricsFromRow(row) {
  const sources = (Array.isArray(row?.sources) ? row.sources : []).filter(source => source?.observed !== false);
  const priceUsdt = metricNumber(row?.priceUsdt ?? row?.price);
  const supplyYerb = metricNumber(row?.supplyYerb);
  const storedMarketCap = metricNumber(row?.marketCapUsdt);
  const marketCapUsdt = storedMarketCap ?? (supplyYerb !== null && priceUsdt !== null ? supplyYerb * priceUsdt : null);
  const volumeBase = sources.reduce((sum, source) => sum + (metricNumber(source?.volume24hBase) ?? 0), 0);
  const hasVolume = sources.some(source => (metricNumber(source?.volume24hBase) ?? 0) > 0);
  const volume24hUsdt = metricNumber(row?.volume24hUsdt) ?? (priceUsdt !== null && hasVolume ? volumeBase * priceUsdt : null);
  const lows = sources.map(source => metricNumber(source?.lowUsdt)).filter(value => value !== null && value > 0);
  const highs = sources.map(source => metricNumber(source?.highUsdt)).filter(value => value !== null && value > 0);
  const prices = sources.map(source => metricNumber(source?.priceUsdt)).filter(value => value !== null && value > 0);
  const low24hUsdt = metricNumber(row?.low24hUsdt) ?? (lows.length ? Math.min(...lows) : null);
  const high24hUsdt = metricNumber(row?.high24hUsdt) ?? (highs.length ? Math.max(...highs) : null);
  const rangePct = metricNumber(row?.rangePct) ?? (priceUsdt > 0 && prices.length
    ? ((Math.max(...prices) - Math.min(...prices)) / priceUsdt) * 100
    : null);
  return { priceUsdt, supplyYerb, marketCapUsdt, volume24hUsdt, low24hUsdt, high24hUsdt, rangePct };
}

export function buildNetworkBaseline(rows, nowSeconds) {
  return {
    powDifficulty: baselineFor(rows, 'difficulty', nowSeconds, NETWORK_BASELINE_TOLERANCE_SECONDS),
    posDifficulty: baselineFor(rows, 'posDifficulty', nowSeconds, NETWORK_BASELINE_TOLERANCE_SECONDS),
    connections: baselineFor(rows, 'connections', nowSeconds, NETWORK_BASELINE_TOLERANCE_SECONDS),
    moneySupply: baselineFor(rows, 'moneySupply', nowSeconds, NETWORK_BASELINE_TOLERANCE_SECONDS),
    hashrate: baselineFor(rows, 'hashrate', nowSeconds, NETWORK_BASELINE_TOLERANCE_SECONDS),
    blockHeight: baselineFor(rows, 'height', nowSeconds, NETWORK_BASELINE_TOLERANCE_SECONDS)
  };
}

export function buildReferenceBaseline(rows, nowSeconds) {
  const metrics = (Array.isArray(rows) ? rows : [])
    .filter(row => row?.observed !== false)
    .map(row => ({
      timestamp: epochSeconds(row?.timestamp ?? row?.time),
      ...referenceMetricsFromRow(row)
    }));
  const keys = ['priceUsdt', 'supplyYerb', 'marketCapUsdt', 'volume24hUsdt', 'low24hUsdt', 'high24hUsdt', 'rangePct'];
  return Object.fromEntries(keys.map(key => [key, baselineFor(metrics, key, nowSeconds, MARKET_BASELINE_TOLERANCE_SECONDS)]));
}

export function buildMarketBaseline(rows, nowSeconds) {
  const keys = [
    'price', 'baseVolume', 'quoteVolume', 'liquidityUsdt', 'marketCapUsdt', 'supplyYerb',
    'high', 'low', 'bid', 'ask', 'poolBase', 'poolQuote', 'trades24h', 'spread', 'spreadPct',
    'liquidityTotalUsdt', 'pooledYerb', 'pooledUsdt', 'poolGrowthPct'
  ];
  return Object.fromEntries(keys.map(key => [key, baselineFor(rows, key, nowSeconds, MARKET_BASELINE_TOLERANCE_SECONDS)]));
}
