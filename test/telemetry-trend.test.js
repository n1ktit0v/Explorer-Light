import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

async function trendContext() {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function telemetryNumber');
  const end = source.indexOf('function telemetryRail', start);
  const context = vm.createContext({
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  });
  vm.runInContext(source.slice(start, end), context);
  return context;
}

test('telemetry change uses a real baseline and preserves exact zero', async () => {
  const context = await trendContext();
  const change = (current, baseline) => vm.runInContext(`telemetryChange(${JSON.stringify(current)}, ${JSON.stringify(baseline)})`, context);
  assert.equal(change(110, { value: 100 }), 10);
  assert.equal(change(90, { value: 100 }), -10);
  assert.equal(change(100, { value: 100 }), 0);
  assert.equal(vm.runInContext('telemetryChange(-0, { value: 0 })', context), 0);
  assert.equal(change(0, { value: 100 }), -100);
  assert.equal(change(1, { value: 0 }), null);
  assert.equal(change(null, { value: 100 }), null);
  assert.equal(change(100, null), null);
});

test('money supply trend uses satoshi differences for arrow scale', async () => {
  const context = await trendContext();
  const change = (current, baseline) => vm.runInContext(`moneySupplyChange(${JSON.stringify(current)}, ${JSON.stringify(baseline)})`, context);
  assert.equal(change('41.99995067', { value: '41.99995066' }), 1);
  assert.equal(change('41.99995167', { value: '41.99995067' }), 100);
  assert.equal(change('41.99995066', { value: '41.99995067' }), -1);
  assert.equal(change('41.99995067', { value: '41.99995067' }), 0);
  assert.equal(change(0, { value: 0 }), 0);
  assert.equal(change(null, { value: 1 }), null);
  assert.equal(change(1, null), null);
  const render = (current, baseline) => vm.runInContext(`telemetryIndicator(moneySupplyChange(${JSON.stringify(current)}, ${JSON.stringify(baseline)}))`, context);
  const one = render('41.99995067', { value: '41.99995066' });
  assert.ok(one.includes('telemetry-trend-up'));
  assert.ok(one.includes('width="10.1"'));
  assert.ok(one.includes('+1.00%'));
  const hundred = render('41.99995167', { value: '41.99995067' });
  assert.ok(hundred.includes('width="20"'));
  assert.ok(hundred.includes('+100.00%'));
  const down = render('41.99995066', { value: '41.99995067' });
  assert.ok(down.includes('telemetry-trend-down'));
  assert.ok(down.includes('width="10.1"'));
  const flat = render('41.99995067', { value: '41.99995067' });
  assert.ok(flat.includes('telemetry-trend-flat'));
  assert.ok(flat.includes('<circle'));
  assert.equal(render(null, { value: '41.99995067' }), '');
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const home = source.slice(source.indexOf('async function renderHome()'), source.indexOf('const tape =', source.indexOf('async function renderHome()')));
  assert.ok(home.includes('change24hPct: moneySupplyChange(supply?.totalAmountYerb, baselines?.network?.moneySupply)'));
  assert.ok(!home.includes('change24hPct: telemetryChange(supply?.totalAmountYerb'));
});

test('telemetry indicator scales arrows and renders zero as a dot', async () => {
  const context = await trendContext();
  const indicator = value => vm.runInContext(`telemetryIndicator(${JSON.stringify(value)})`, context);
  assert.equal(indicator(null), '');
  assert.equal(vm.runInContext('telemetryIndicator(NaN)', context), '');
  const flat = vm.runInContext('telemetryIndicator(-0)', context);
  assert.ok(flat.includes('telemetry-trend-flat'));
  assert.ok(flat.includes('<circle'));
  assert.ok(flat.includes('0.00%'));
  const up = indicator(100);
  assert.ok(up.includes('telemetry-trend-up'));
  assert.ok(up.includes('width="20"'));
  assert.ok(up.includes('+100.00%'));
  const half = indicator(50);
  assert.ok(half.includes('width="15"'));
  const down = indicator(-100);
  assert.ok(down.includes('telemetry-trend-down'));
  assert.ok(down.includes('width="20"'));
  assert.ok(!up.includes('style='));
});

test('exchange zero is not trusted without an old 24h value', async () => {
  const context = await trendContext();
  const change = ticker => vm.runInContext(`exchangeTelemetryChange(${JSON.stringify(ticker)})`, context);
  assert.equal(change({ change24hPct: 0, old24h: null }), null);
  assert.equal(change({ change24hPct: 0, old24h: 100 }), 0);
  assert.equal(change({ change24hPct: 2.5, old24h: null }), 2.5);
  assert.equal(change({ change24hPct: null }), null);
});

test('market matrix price columns and RANGE stay free of trend indicators', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function renderMarkets()');
  const end = source.indexOf('function bindMarketSparklines', start);
  const segment = source.slice(start, end);
  assert.ok(!segment.includes('telemetryInlineValue(marketPrice(ticker.last)'));
  assert.ok(!segment.includes('telemetryInlineValue(marketPercent(displayedPriceChange)'));
  assert.ok(!segment.includes('telemetryChange(reference.rangePct'));
  assert.ok(segment.includes('telemetryChange(reference.marketCapUsdt, baselines?.reference?.marketCapUsdt)'));
  assert.ok(segment.includes('marketValuationCell(market, hasLiveData, marketCapChange)'));
});

test('market detail removes 24H CHANGE trend but keeps pooled reserve baselines', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function renderMarketDetail');
  const end = source.indexOf('async function renderOriginalHome', start);
  const segment = source.slice(start, end);
  const changeCell = segment.match(/\{ label: '24H CHANGE'[^\n]+/)?.[0] || '';
  assert.ok(!changeCell.includes('change24hPct'));
  assert.ok(segment.includes('change24hPct: poolBaseChange'));
  assert.ok(segment.includes('change24hPct: poolQuoteChange'));
});
