import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

test('blocks API supports offset pagination from the current tip', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes("url.searchParams.get('offset')"));
  assert.ok(server.includes("recentBlocks(limit, offset)"));
  assert.ok(server.includes('flags: block.flags ?? null'));
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes("includes('proof-of-stake')"));
  assert.ok(app.includes('tape-consensus tape-'));
  assert.ok(server.includes("'blocks:' + limit + ':' + offset"));
});

test('home chain tape exposes full-history pagination controls', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  for (const label of ['LATEST', '← NEWER', 'OLDER →', 'GENESIS']) {
    assert.ok(app.includes(label), `missing chain pagination label: ${label}`);
  }
  assert.ok(app.includes("'/api/blocks?limit=' + pageSize + '&offset=' + offset"));
  assert.ok(app.includes("page === 1 && index === 0 ? ' is-tip' : ''"));
});


test('chain tape uses seven-confirmation maturity states', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('confirmations >= 7'));
  assert.ok(app.includes("' is-confirmed'"));
  assert.ok(app.includes("' is-confirming'"));
  assert.ok(app.includes("confirmed 7+"));
  assert.ok(app.includes('block-check'));
});
test('block detail page shows a PoW/PoS consensus badge and telemetry cell', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(app.includes("String(block.flags || '').includes('proof-of-stake') ? 'pos' : 'pow'"));
  assert.ok(app.includes("{ label: 'CONSENSUS', value: consensus.toUpperCase() + ' BLOCK', note: block.flags || consensus }"));
  assert.ok(!app.includes("' BLOCK</span>'"));
});

test('transaction list labels rows by block consensus (POW/POS) and keeps coinbase marker', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(server.includes("pos: String(block.flags || '').includes('proof-of-stake')"));
  assert.equal(app.split("(tx.pos ? 'POS' : 'POW') + '</a></span>'").length - 1, 2);
  assert.ok(app.includes('is-pos') && app.includes('is-pow'));
  assert.ok(css.includes('.recent-tx-kind.is-pos'));
});

test('transaction and movement columns use even desktop spacing and link consensus to miners', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  for (const [startMarker, endMarker] of [
    ['async function renderTransactions()', 'const addressLabels'],
    ['async function renderMovements()', 'async function route']
  ]) {
    const start = app.indexOf(startMarker);
    const end = app.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start);
    const page = app.slice(start, end);
    assert.ok(page.includes('<span class="recent-tx-kind '));
    assert.ok(page.includes('<a class="recent-tx-kind-link" href="/network#miners" aria-label="Open Miners in Network">'));
  }
  const row = 'html[data-layout-theme="new"] :is(body[data-page="transactions"], body[data-page="movement"]) .transactions-page .recent-tx-row';
  assert.ok(css.includes('.recent-tx-kind-link {\n  display: block;'));
  assert.ok(css.includes(row + ' {'));
  assert.ok(css.includes('grid-template-columns: 38px max-content minmax(0, max-content) 102px 92px 98px 132px;'));
  assert.ok(css.includes('justify-content: space-between;'));
  assert.ok(css.includes(row + ' > .ledger-index {\n    text-align: right;'));
});

test('total out values omit the native ticker in transaction and movement rows', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  for (const [startMarker, endMarker] of [
    ['async function renderTransactions()', 'const addressLabels'],
    ['async function renderMovements()', 'async function route']
  ]) {
    const start = app.indexOf(startMarker);
    const end = app.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start);
    const page = app.slice(start, end);
    const totalOut = page.match(/TOTAL OUT<\/small><b>(.*?)<\/b><\/span>/);
    assert.ok(totalOut, `missing TOTAL OUT cell in ${startMarker}`);
    assert.ok(!totalOut[1].includes('42'), `unexpected native ticker in ${startMarker}`);
  }
});

test('transaction page removes type classifiers but keeps consensus for burned calculation', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('async function renderTransaction');
  const end = app.indexOf('async function renderNetworkHealth', start);
  const page = app.slice(start, end);
  for (const label of ['Smartnode', 'Quorum commitment', 'Future transaction', 'Asset registration', 'Asset reissue', 'Asset transfer', 'PoS stake reward', 'PoS block transaction', '42 transfer']) {
    assert.ok(!page.includes(label), `unexpected transaction classifier: ${label}`);
  }
  assert.ok(!page.includes('const types ='));
  assert.ok(!page.includes('const kind ='));
  assert.ok(!page.includes('class="tx-type"'));
  assert.ok(!css.includes('.tx-type'));
  assert.ok(server.includes('async function withBlockConsensus(rpcClient, tx)'));
  assert.ok(server.includes("String(block?.flags || '').includes('proof-of-stake')"));
});

test('transaction burned includes unspendable outputs and PoS fees only', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function isUnspendable');
  const end = app.indexOf('function outputAddresses', start);
  const context = vm.createContext({});
  vm.runInContext(app.slice(start, end), context);
  context.tx = {
    pos: false,
    feeYerb: '0.5',
    vout: [
      { value: 1, scriptPubKey: { type: 'pubkeyhash', addresses: ['address'] } },
      { value: 2, scriptPubKey: { type: 'nulldata', addresses: [] } },
      { value: 4, scriptPubKey: { type: 'nonstandard' } }
    ]
  };
  assert.equal(vm.runInContext('transactionBurned(tx)', context), 6);
  context.tx.pos = true;
  assert.equal(vm.runInContext('transactionBurned(tx)', context), 6.5);
});

test('transaction telemetry adds burned and uses equal responsive columns', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes("['Burned 42', number(burnedTotal, 8)]"));
  assert.ok(css.includes('grid-template-columns:repeat(5,minmax(0,1fr))'));
  assert.ok(css.includes('grid-template-columns:repeat(2,minmax(0,1fr))'));
});

test('block page marks unspendable outputs as burned and shows the burned total', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes('isUnspendable'));
  assert.ok(app.includes("{ label: 'BURNED 42', value: burnedWithFees === 0 ? '0' : yerbAuto(burnedWithFees)"));
  assert.ok(app.includes("note: consensus === 'pos' ? 'unspendable outputs + fees'"));
  assert.ok(app.includes("'no unspendable outputs or fees'"));
});

test('block page shows per-tx fees and counts PoS fees as burned', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(app.includes('feesTotal'));
  assert.ok(app.includes('FEE') && app.includes('BURNED'));
  assert.ok(app.includes('burnedWithFees'));
  assert.ok(server.includes('enrichTransaction(rpc, tx, cachedPreviousOutput).catch(() => tx)'));
});
