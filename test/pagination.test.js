import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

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


test('chain tape uses six-confirmation maturity states', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('confirmations >= 6'));
  assert.ok(app.includes("' is-confirmed'"));
  assert.ok(app.includes("' is-confirming'"));
  assert.ok(app.includes("confirmed 6+"));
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
  assert.ok(app.includes("(tx.pos ? 'POS' : 'POW') + '</span>'"));
  assert.ok(app.includes('is-pos') && app.includes('is-pow'));
  assert.ok(css.includes('.recent-tx-kind.is-pos'));
});

test('transaction page labels PoS block transactions instead of plain 42 transfer', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(app.includes("tx.pos\n    ? (isReward ? 'PoS stake reward' : 'PoS block transaction')"));
  assert.ok(server.includes('async function withBlockConsensus(rpcClient, tx)'));
  assert.ok(server.includes("String(block?.flags || '').includes('proof-of-stake')"));
});

test('block page marks unspendable outputs as burned and shows the burned total', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes('isUnspendable'));
  assert.ok(app.includes('BURNED') && app.includes('unspendable'));
  assert.ok(app.includes("{ label: 'BURNED', value: yerbAuto(burnedTotal)"));
  assert.ok(css.includes('.block-burned-badge'));
});

test('block page shows per-tx fees and counts PoS fees as burned', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(app.includes('feesTotal'));
  assert.ok(app.includes("'FEE' + (consensus === 'pos' ? ' · BURNED' : '')"));
  assert.ok(app.includes('burnedWithFees'));
  assert.ok(server.includes('enrichTransaction(rpc, tx, cachedPreviousOutput).catch(() => tx)'));
});
