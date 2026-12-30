import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

test('block API can return decoded transactions', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes("url.searchParams.get('transactions') === '1'"));
  assert.ok(server.includes("includeTransactions ? 2 : 1"));
});

test('block page renders transaction outputs inline', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes("'?transactions=1'"));
  assert.ok(app.includes('Transactions + inputs + outputs'));
  assert.ok(app.includes('block-output-row'));
  assert.ok(app.includes('outputAddresses(vout)'));
  assert.ok(app.includes("isCoinbase ? 'COINBASE' : 'TRANSACTION'"));
});

test('block and transaction detail times are bold without bolding surrounding labels', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const blockStart = app.indexOf('async function renderBlock');
  const blockEnd = app.indexOf('function isUnspendable', blockStart);
  const block = app.slice(blockStart, blockEnd);
  assert.ok(block.includes('Confirmed ledger entry · <strong class="detail-time">'));
  assert.ok(block.includes("esc(isoTime(block.time)) + '</strong>')"));

  const txStart = app.indexOf('async function renderTransaction');
  const txEnd = app.indexOf('function networkTrendChart', txStart);
  const tx = app.slice(txStart, txEnd);
  assert.ok(tx.includes('<strong class="detail-time">'));
  assert.ok(tx.includes("toLocaleString()) + '</strong>'"));
  assert.ok(tx.includes(": 'Awaiting confirmation'"));
  assert.ok(/\.detail-time\s*\{[^}]*font-weight:\s*700;/s.test(css));
});

test('compactHalf shortens hashes and addresses to about half their length', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function compactHalf');
  const end = source.indexOf('const LOCALE_DECIMAL_SEP', start);
  const context = vm.createContext({
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  });
  vm.runInContext(source.slice(start, end), context);
  const hash = 'a'.repeat(64);
  const address = 'b'.repeat(34);
  assert.equal(vm.runInContext(`compactHalf(${JSON.stringify(hash)})`, context), 'a'.repeat(16) + '…' + 'a'.repeat(16));
  assert.equal(vm.runInContext(`compactHalf(${JSON.stringify(address)})`, context), 'b'.repeat(8) + '…' + 'b'.repeat(8));
  assert.equal(vm.runInContext("compactHalf('abc')", context), 'abc');
  const html = vm.runInContext(`responsiveIdentity(${JSON.stringify(hash)})`, context);
  assert.ok(html.includes('identity-value-full'));
  assert.ok(html.includes('identity-value-short'));
  assert.ok(html.includes('title="' + hash + '"'));
});

test('mobile block identities and richlist Last Active have responsive rules', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes('compactIdentityOnMobile'));
  assert.ok(app.includes('responsiveIdentity(txid)'));
  assert.ok(app.includes('responsiveIdentity(a)'));
  assert.ok(app.includes('responsiveIdentity(address)'));
  assert.ok(css.includes('span.identity-value-short { display: none; }'));
  assert.ok(css.includes('span.identity-value-full { display: none; }'));
  assert.ok(css.includes('.richlist-main > .richlist-balance-pane .richlist-table th:nth-child(5)'));
  assert.ok(css.includes('.richlist-main > .richlist-balance-pane .richlist-table td:nth-child(5) { display: none; }'));
  const blockFlow = css.indexOf('.block-tx-flow { grid-template-columns: minmax(0, 1fr); }');
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 700px)', blockFlow));
  assert.ok(mobile.includes('.block-tx-flow { grid-template-columns: minmax(0, 1fr); }'));
  assert.ok(mobile.includes('.block-io-arrow { display: none; }'));
  assert.ok(mobile.includes('.block-output-list { margin-left: 0; }'));
  assert.ok(mobile.includes('.block-output-row { grid-template-columns: 42px minmax(0, 1fr); }'));
  assert.ok(mobile.includes('.block-output-address { grid-column: 1 / -1; }'));
  assert.ok(mobile.includes('.block-output-address a {'));
  assert.ok(mobile.includes('display: block;'));
  assert.ok(mobile.includes('white-space: normal;'));
  assert.ok(mobile.includes('word-break: break-all;'));
  assert.ok(mobile.includes('.block-output-address .identity-value-full { display: inline; }'));
  assert.ok(mobile.includes('.block-output-address .identity-value-short { display: none; }'));
});

test('mobile richlist tables preserve intrinsic column widths and cell separators', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = css.indexOf('@media (max-width: 640px)', css.indexOf('.richlist-main > .richlist-balance-pane .richlist-table'));
  const end = css.indexOf('@media (max-width: 520px)', start);
  const mobile = css.slice(start, end);
  assert.ok(mobile.includes('.richlist-main > .richlist-scroll .richlist-table { width: max-content; min-width: 100%; }'));
  assert.ok(/\.richlist-table td\s*\{[^}]*border-bottom: 1px solid var\(--line\);/s.test(css));
  assert.ok(!css.includes('.richlist-table tbody td { border-bottom: 0; }'));
});
