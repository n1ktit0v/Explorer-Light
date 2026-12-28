import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

async function depthContext() {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = server.indexOf('function altquickOrderbookDepth');
  const end = server.indexOf('async function altquickMarketDetail', start);
  const context = vm.createContext({});
  vm.runInContext(server.slice(start, end), context);
  return context;
}

const bids = [
  { price: 100, amount: 1 },
  { price: 100, amount: 2 },
  { price: 99, amount: 4 },
  { price: 98, amount: 8 },
  { price: 97, amount: 16 },
  { price: 0, amount: 100 },
  { price: 96, amount: -2 },
  { price: 95, amount: null }
];
const asks = [
  { price: 102, amount: 2 },
  { price: 102, amount: 1 },
  { price: 103, amount: 4 },
  { price: 104, amount: 8 },
  { price: 106, amount: 16 },
  { price: 107, amount: 0 }
];

test('AltQuick depth aggregates price levels and calculates mid-relative bands', async () => {
  const context = await depthContext();
  const result = JSON.parse(JSON.stringify(context.altquickOrderbookDepth(bids, asks)));
  assert.equal(result.mid, 101);
  assert.equal(result.bestBid, 100);
  assert.equal(result.bestAsk, 102);
  assert.equal(result.spread, 2);
  assert.ok(Math.abs(result.spreadPct - 2 / 101 * 100) < 1e-12);
  assert.deepEqual(result.bands.map(band => band.pct), [1, 2, 5]);

  const [one, two, five] = result.bands;
  assert.deepEqual(one.bids, { base: 3, quote: 300, levels: 1 });
  assert.deepEqual(one.asks, { base: 3, quote: 306, levels: 1 });
  assert.deepEqual(two.bids, { base: 7, quote: 696, levels: 2 });
  assert.deepEqual(two.asks, { base: 7, quote: 718, levels: 2 });
  assert.deepEqual(five.bids, { base: 31, quote: 3032, levels: 4 });
  assert.deepEqual(five.asks, { base: 31, quote: 3246, levels: 4 });
});

test('AltQuick depth includes orders exactly on band boundaries', async () => {
  const context = await depthContext();
  const result = JSON.parse(JSON.stringify(context.altquickOrderbookDepth(
    [{ price: 90, amount: 1 }, { price: 99, amount: 1 }, { price: 98, amount: 1 }],
    [{ price: 110, amount: 1 }, { price: 101, amount: 1 }, { price: 102, amount: 1 }]
  )));
  assert.equal(result.mid, 100);
  assert.deepEqual(result.bands[0].bids, { base: 1, quote: 99, levels: 1 });
  assert.deepEqual(result.bands[0].asks, { base: 1, quote: 101, levels: 1 });
});

test('AltQuick depth rejects empty, one-sided, crossed, and invalid books', async () => {
  const context = await depthContext();
  assert.equal(context.altquickOrderbookDepth([], []), null);
  assert.equal(context.altquickOrderbookDepth([{ price: 100, amount: 1 }], []), null);
  assert.equal(context.altquickOrderbookDepth([{ price: 102, amount: 1 }], [{ price: 101, amount: 1 }]), null);
  assert.equal(context.altquickOrderbookDepth([{ price: 101, amount: 1 }], [{ price: 101, amount: 1 }]), null);
  assert.equal(context.altquickOrderbookDepth([{ price: 0, amount: 1 }], [{ price: 102, amount: 0 }]), null);
});

test('AltQuick detail exposes depth before display slicing and renders unavailable state', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(server.includes('const orderbookDepth = altquickOrderbookDepth(bids, asks);'));
  assert.ok(server.includes('bids: bids.slice(0, 50), asks: asks.slice(0, 50)'));
  assert.ok(server.includes('orderbookDepth,'));
  assert.ok(app.includes('altquickDepthRail(market)'));
  assert.ok(app.includes('Empty or crossed bid/ask snapshot; no value calculated.'));
  assert.ok(app.includes('<small>SPREAD / MID</small>'));
  assert.ok(app.includes("'<small>DEPTH ±' + esc(band.pct) + '%</small>"));
});
