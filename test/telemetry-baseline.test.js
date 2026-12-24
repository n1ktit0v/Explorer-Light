import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASELINE_WINDOW_SECONDS,
  MARKET_BASELINE_TOLERANCE_SECONDS,
  NETWORK_BASELINE_TOLERANCE_SECONDS,
  baselineFor,
  buildMarketBaseline,
  buildNetworkBaseline,
  buildReferenceBaseline,
  epochSeconds,
  metricNumber,
  referenceMetricsFromRow
} from '../src/telemetry-baseline.js';

const NOW = 2_000_000_000;
const TARGET = NOW - BASELINE_WINDOW_SECONDS;

test('metricNumber preserves zero and rejects missing or non-finite values', () => {
  assert.equal(metricNumber(0), 0);
  assert.equal(metricNumber('0'), 0);
  assert.equal(metricNumber(null), null);
  assert.equal(metricNumber(undefined), null);
  assert.equal(metricNumber(''), null);
  assert.equal(metricNumber('not-a-number'), null);
  assert.equal(metricNumber(Infinity), null);
});

test('epochSeconds normalizes millisecond timestamps', () => {
  assert.equal(epochSeconds(TARGET), TARGET);
  assert.equal(epochSeconds(TARGET * 1000), TARGET);
  assert.equal(epochSeconds(null), null);
});

test('baselineFor selects the nearest observation to the 24h target', () => {
  const rows = [
    { timestamp: TARGET - 1000, value: 10 },
    { timestamp: TARGET + 100, value: 20 },
    { timestamp: TARGET - 300, value: 30 },
    { timestamp: NOW, value: 40 }
  ];
  assert.deepEqual(
    baselineFor(rows, 'value', NOW, NETWORK_BASELINE_TOLERANCE_SECONDS),
    { value: 20, timestamp: TARGET + 100 }
  );
});

test('baselineFor excludes carried observations', () => {
  const rows = [
    { timestamp: TARGET, value: 999, observed: false },
    { timestamp: TARGET + 100, value: 20, observed: true }
  ];
  assert.deepEqual(
    baselineFor(rows, 'value', NOW, NETWORK_BASELINE_TOLERANCE_SECONDS),
    { value: 20, timestamp: TARGET + 100 }
  );
});

test('baselineFor prefers the later observation when distances tie', () => {
  const rows = [
    { timestamp: TARGET - 100, value: 10 },
    { timestamp: TARGET + 100, value: 20 }
  ];
  assert.deepEqual(
    baselineFor(rows, 'value', NOW, NETWORK_BASELINE_TOLERANCE_SECONDS),
    { value: 20, timestamp: TARGET + 100 }
  );
});

test('baselineFor rejects observations outside tolerance and preserves numeric zero', () => {
  assert.equal(baselineFor([{ timestamp: TARGET - 10000, value: 1 }], 'value', NOW, 60), null);
  assert.deepEqual(
    baselineFor([{ timestamp: TARGET * 1000, value: 0 }], 'value', NOW, 60),
    { value: 0, timestamp: TARGET }
  );
  assert.equal(baselineFor([], 'value', NOW, 60), null);
});

test('network baseline exposes only metrics with real observations', () => {
  const rows = [{
    time: TARGET,
    height: 100,
    difficulty: 2,
    hashrate: 300,
    posDifficulty: 4,
    connections: 0,
    moneySupply: 42
  }];
  const baseline = buildNetworkBaseline(rows, NOW);
  assert.equal(baseline.powDifficulty.value, 2);
  assert.equal(baseline.posDifficulty.value, 4);
  assert.equal(baseline.hashrate.value, 300);
  assert.equal(baseline.blockHeight.value, 100);
  assert.equal(baseline.connections.value, 0);
  assert.equal(baseline.moneySupply.value, 42);
  assert.equal(buildNetworkBaseline([{ time: TARGET, difficulty: 2, hashrate: 3 }], NOW).connections, null);
});

test('reference metrics derive volume, low, high and range from observed sources', () => {
  const metrics = referenceMetricsFromRow({
    timestamp: TARGET,
    price: 100,
    supplyYerb: 2,
    sources: [
      { priceUsdt: 100, volume24hBase: 2, lowUsdt: 90, highUsdt: 110 },
      { priceUsdt: 120, volume24hBase: 3, lowUsdt: 95, highUsdt: 130 }
    ]
  });
  assert.equal(metrics.priceUsdt, 100);
  assert.equal(metrics.marketCapUsdt, 200);
  assert.equal(metrics.volume24hUsdt, 500);
  assert.equal(metrics.low24hUsdt, 90);
  assert.equal(metrics.high24hUsdt, 130);
  assert.equal(metrics.rangePct, 20);
});

test('reference metrics do not invent market cap or volume without observations', () => {
  const metrics = referenceMetricsFromRow({ timestamp: TARGET, price: 100, sources: [] });
  assert.equal(metrics.marketCapUsdt, null);
  assert.equal(metrics.volume24hUsdt, null);
  assert.equal(metrics.low24hUsdt, null);
  assert.equal(metrics.high24hUsdt, null);
  assert.equal(metrics.rangePct, null);
});

test('reference baseline excludes carried rows and sources', () => {
  const rows = [{
    timestamp: TARGET,
    price: 999,
    observed: false,
    sources: [{ priceUsdt: 999, volume24hBase: 999 }]
  }, {
    timestamp: TARGET + 100,
    price: 100,
    sources: [
      { priceUsdt: 100, volume24hBase: 2, observed: true },
      { priceUsdt: 9999, volume24hBase: 9999, observed: false }
    ]
  }];
  const baseline = buildReferenceBaseline(rows, NOW);
  assert.equal(baseline.priceUsdt.value, 100);
  assert.equal(baseline.volume24hUsdt.value, 200);
});

test('reference baseline uses stored metric fields and full persisted rows', () => {
  const rows = [
    { timestamp: TARGET - 10000, price: 1, supplyYerb: 1, marketCapUsdt: 1 },
    {
      timestamp: TARGET,
      price: 100,
      supplyYerb: 42,
      marketCapUsdt: 4200,
      volume24hUsdt: 0,
      low24hUsdt: 90,
      high24hUsdt: 110,
      rangePct: 0
    },
    { timestamp: NOW, price: 200, supplyYerb: 42, marketCapUsdt: 8400 }
  ];
  const baseline = buildReferenceBaseline(rows, NOW);
  assert.equal(baseline.priceUsdt.value, 100);
  assert.equal(baseline.marketCapUsdt.value, 4200);
  assert.equal(baseline.volume24hUsdt.value, 0);
  assert.equal(baseline.rangePct.value, 0);
  assert.equal(baseline.low24hUsdt.value, 90);
  assert.equal(baseline.high24hUsdt.value, 110);
});

test('market baseline keeps independent metrics and ignores carried or invalid rows', () => {
  const rows = [
    { timestamp: TARGET - 100, price: 10, baseVolume: 0, quoteVolume: 20, liquidityUsdt: 30 },
    { timestamp: TARGET, price: 1000, baseVolume: 1000, quoteVolume: 1000, liquidityUsdt: 1000, observed: false },
    { timestamp: TARGET + 100, price: 11, baseVolume: 2, quoteVolume: null, liquidityUsdt: 40 },
    { timestamp: NOW, price: 99, baseVolume: 99, quoteVolume: 99, liquidityUsdt: 99 }
  ];
  const baseline = buildMarketBaseline(rows, NOW);
  assert.equal(baseline.price.value, 11);
  assert.equal(baseline.baseVolume.value, 2);
  assert.equal(baseline.quoteVolume.value, 20);
  assert.equal(baseline.liquidityUsdt.value, 40);
  assert.equal(baseline.marketCapUsdt, null);
  assert.equal(MARKET_BASELINE_TOLERANCE_SECONDS, 7200);
});
