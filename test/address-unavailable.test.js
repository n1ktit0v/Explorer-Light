import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const source = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const headingSource = source.slice(source.indexOf('function railHeading'), source.indexOf('function panelHeading'));
const headingContext = vm.createContext({ esc: String });
vm.runInContext(headingSource, headingContext);
const render = source.slice(source.indexOf('function addressCountSummary'), source.indexOf('function networkMapHasGeo'));
async function pageDetails(data, search = '') {
  const app = { innerHTML: '' };
  let request = '';
  const context = vm.createContext({ app, URLSearchParams, location: { search, hash: '' }, document: {},
    api: async url => { request = url; return data; }, renderLoading() {}, setRpcState() {}, updateWatchedAddressNote() {}, watchedAddressNote: () => '',
    addressLabel: () => '', ledgerHeader: () => '', copyButton: () => '', railHeading: (...args) => args.join(' '),
    telemetryRail: rows => rows.map(row => row.label + ': ' + row.value + (row.note ? ' [' + row.note + ']' : '')).join('\n'),
    esc: String, number: String, yerb: value => Number(value || 0).toFixed(8),
    yerbAuto: value => { const n = Number(value); return Number.isFinite(n) && Math.abs(n) < 0.001 ? n.toFixed(8) : Number(value || 0).toFixed(3); } });
  await vm.runInContext(render + '\nrenderAddress("address")', context);
  return { html: app.innerHTML, request };
}
async function page(data, search = '') {
  return (await pageDetails(data, search)).html;
}
test('rail heading keeps optional actions inside the heading without changing plain headings', () => {
  const withActions = headingContext.railHeading('ACTIVITY', 'Address transactions', '85 indexed', '<button>Hide zero</button>');
  assert.equal(withActions, '<div class="rail-heading"><div><span>ACTIVITY</span><h3>Address transactions</h3></div><div class="rail-heading-side"><small>85 indexed</small><button>Hide zero</button></div></div>');
  const plain = headingContext.railHeading('ACTIVITY', 'Address transactions', '85 indexed');
  assert.equal(plain, '<div class="rail-heading"><div><span>ACTIVITY</span><h3>Address transactions</h3></div><small>85 indexed</small></div>');
});

test('unavailable address data is distinct from verified zero balances and empty indexes', async () => {
  const unavailable = await page({ address: 'address', history: { balance: null } });
  assert.match(unavailable, /BALANCE: Unavailable/);
  assert.match(unavailable, /RECEIVED: Unavailable/);
  assert.match(unavailable, /Unspent output list is unavailable from the current data sources/);
  assert.doesNotMatch(unavailable, /0\.00 42|No unspent outputs/);
  const empty = await page({ address: 'address', history: { balance: { balanceYerb: '0.00000000', receivedYerb: '0.00000000' }, txidsAvailable: true, utxosAvailable: true, txidsTotal: 0, utxosTotal: 0 } });
  assert.match(empty, /BALANCE: 0\.00/);
  assert.match(empty, /No unspent outputs/);
  assert.match(empty, /Hide zero transactions/);
  assert.match(empty, /Hide zero outputs/);
  assert.equal((empty.match(/aria-pressed="false"/g) || []).length, 2);
});

test('address zero filters persist through API requests, toggles and pagination', async () => {
  const data = { address: 'address', history: {
    balance: { balanceYerb: '6.00000000', receivedYerb: '6.00000000' },
    txidsAvailable: true, utxosAvailable: true,
    txids: ['zero', 'nonzero', 'missing'], txidsTotal: 123, txidsTotalAll: 150, txOffset: 40,
    transactions: [
      { txid: 'zero', available: true, amountYerb: '0.00000000', direction: 'unchanged' },
      { txid: 'nonzero', available: true, amountYerb: '1.00000000', direction: 'received' },
      { txid: 'missing', available: false }
    ],
    utxosTotal: 456, utxosTotalAll: 500, utxoOffset: 80,
    utxos: [
      { txid: 'u0', outputIndex: 0, satoshis: 0 },
      { txid: 'u1', outputIndex: 0, satoshis: 1 },
      { txid: 'um', outputIndex: 1 }
    ]
  } };
  const { html, request } = await pageDetails(data, '?page=2&utxo_page=3&hide_zero_tx=1&hide_zero_utxo=1');
  assert.equal(request, '/api/address/address?page=2&utxo_page=3&hide_zero_tx=1&hide_zero_utxo=1');
  assert.match(html, /TRANSACTIONS: 150 \/ 123 \[total \/ visible · indexed\]/);
  assert.match(html, /UTXOS: 500 \/ 456 \[total \/ visible · unspent\]/);
  assert.match(html, /Show zero transactions/);
  assert.match(html, /Show zero outputs/);
  assert.equal((html.match(/aria-pressed="true"/g) || []).length, 2);
  const toggleHrefs = [...html.matchAll(/<a class="address-zero-toggle"[^>]*href="([^"]+)"/g)].map(match => match[1]);
  assert.equal(toggleHrefs.length, 2);
  const txToggle = new URL(toggleHrefs[0], 'http://local');
  assert.equal(txToggle.searchParams.get('page'), '1');
  assert.equal(txToggle.searchParams.get('utxo_page'), '3');
  assert.equal(txToggle.searchParams.has('hide_zero_tx'), false);
  assert.equal(txToggle.searchParams.get('hide_zero_utxo'), '1');
  assert.equal(txToggle.hash, '#activity');
  const utxoToggle = new URL(toggleHrefs[1], 'http://local');
  assert.equal(utxoToggle.searchParams.get('page'), '2');
  assert.equal(utxoToggle.searchParams.get('utxo_page'), '1');
  assert.equal(utxoToggle.searchParams.get('hide_zero_tx'), '1');
  assert.equal(utxoToggle.searchParams.has('hide_zero_utxo'), false);
  assert.equal(utxoToggle.hash, '#unspent');
  const navs = html.match(/<nav class="rail-pagination address-pagination"[\s\S]*?<\/nav>/g) || [];
  assert.equal(navs.length, 4);
  for (const nav of navs) {
    assert.match(nav, /type="hidden" name="hide_zero_tx" value="1"/);
    assert.match(nav, /type="hidden" name="hide_zero_utxo" value="1"/);
    for (const match of nav.matchAll(/href="([^"]+)"/g)) {
      const href = new URL(match[1], 'http://local');
      assert.equal(href.searchParams.get('hide_zero_tx'), '1');
      assert.equal(href.searchParams.get('hide_zero_utxo'), '1');
    }
  }
  const missingRow = html.split('<div class="ledger-row utxo-ledger-row row-link"').find(row => row.includes('title="um"'));
  assert.match(missingRow, /<strong>—<\/strong>/);
  assert.doesNotMatch(missingRow, /0\.00000000/);
});

test('summary ratios are independent and unfiltered counts keep the original display', async () => {
  const data = { address: 'address', history: {
    balance: { balanceYerb: '6.00000000', receivedYerb: '6.00000000' },
    txidsAvailable: true, utxosAvailable: true,
    txids: [], transactions: [], txidsTotal: 80, txidsTotalAll: 100,
    utxos: [], utxosTotal: 40, utxosTotalAll: 50
  } };
  const txOnly = await page(data, '?hide_zero_tx=1');
  assert.match(txOnly, /TRANSACTIONS: 100 \/ 80 \[total \/ visible · indexed\]/);
  assert.match(txOnly, /UTXOS: 40 \[unspent\]/);
  assert.doesNotMatch(txOnly, /UTXOS: 50 \/ 40/);
  const plain = await page(data);
  assert.match(plain, /TRANSACTIONS: 80 \[indexed\]/);
  assert.match(plain, /UTXOS: 40 \[unspent\]/);
  assert.doesNotMatch(plain, /total \/ visible/);
});

test('address telemetry distinguishes ranked, outside and unavailable richlist snapshots', async () => {
  const data = (rank, available, source = 'core') => ({ address: 'address', richlistRank: rank, richlistRankAvailable: available, richlistRankSource: source, history: {
    balance: { balanceYerb: '6.00000000', receivedYerb: '6.00000000' },
    txidsAvailable: true, utxosAvailable: true,
    txids: [], transactions: [], txidsTotal: 0,
    utxos: [], utxosTotal: 0
  } });
  const ranked = await page(data(7, true));
  assert.match(ranked, /RICH LIST RANK: 7 \[Core top 100\]/);
  const outside = await page(data(null, true));
  assert.match(outside, /RICH LIST RANK: — \[outside Core top 100\]/);
  const merged = await page(data(4, true, 'merged'));
  assert.match(merged, /RICH LIST RANK: 4 \[Richlist top 100\]/);
  const mergedOutside = await page(data(null, true, 'merged'));
  assert.match(mergedOutside, /RICH LIST RANK: — \[outside Richlist top 100\]/);
  const unavailable = await page(data(null, false));
  assert.match(unavailable, /RICH LIST RANK: Unavailable \[richlist unavailable\]/);
});

test('filtered empty states explain the active filter', async () => {
  const html = await page({ address: 'address', history: {
    balance: { balanceYerb: '0.00000000', receivedYerb: '0.00000000' },
    txidsAvailable: true, utxosAvailable: true, txidsTotal: 0, txidsTotalAll: 100, utxosTotal: 0, utxosTotalAll: 50
  } }, '?hide_zero_tx=1&hide_zero_utxo=1');
  assert.match(html, /TRANSACTIONS: 100 \/ 0 \[total \/ visible · indexed\]/);
  assert.match(html, /UTXOS: 50 \/ 0 \[total \/ visible · unspent\]/);
  assert.match(html, /No transactions match this filter/);
  assert.match(html, /No unspent outputs match this filter/);
});

test('unspent output and activity hashes use the compact form', async () => {
  const activityTxid = 'a'.repeat(64);
  const utxoTxid = 'b'.repeat(64);
  const html = await page({ address: 'address', history: {
    balance: { balanceYerb: '6.00000000', receivedYerb: '6.00000000' },
    txidsAvailable: true, utxosAvailable: true,
    txids: [activityTxid], txidsTotal: 1,
    transactions: [{ txid: activityTxid, available: true, amountYerb: '1.00000000', direction: 'received' }],
    utxos: [{ txid: utxoTxid, outputIndex: 0, satoshis: 1, height: 1 }], utxosTotal: 1
  } });
  const activity = html.split('<div class="ledger-pane" id="activity">')[1].split('<div class="ledger-pane" id="unspent">')[0];
  const unspent = html.split('<div class="ledger-pane" id="unspent">')[1];
  assert.ok(activity.includes(activityTxid.slice(0, 16) + '…' + activityTxid.slice(-16)));
  assert.ok(!activity.includes('>' + activityTxid + '</code>'));
  assert.ok(unspent.includes(utxoTxid.slice(0, 16) + '…' + utxoTxid.slice(-16)));
  assert.ok(!unspent.includes('>' + utxoTxid + '</code>'));
});

test('unspent output grid keeps compact hashes in a sixth evenly spaced column', async () => {
  const styles = await fs.readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const row = styles.match(/#unspent \.utxo-ledger-row\s*\{([^}]+)\}/);
  assert.ok(row);
  assert.match(row[1], /grid-template-columns:\s*repeat\(6,\s*auto\)/);
  assert.match(row[1], /justify-content:\s*space-between/);
  assert.match(row[1], /column-gap:\s*12px/);
  const hash = styles.match(/#unspent \.utxo-ledger-row \.row-hash\s*\{([^}]+)\}/);
  assert.ok(hash);
  assert.match(hash[1], /grid-column:\s*6/);
  assert.match(hash[1], /text-overflow:\s*ellipsis/);
  assert.match(hash[1], /white-space:\s*nowrap/);
  assert.match(hash[1], /overflow-wrap:\s*normal/);
});

test('activity grid keeps compact hashes in a fifth evenly spaced column', async () => {
  const styles = await fs.readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const row = styles.match(/#activity \.utxo-ledger-row\s*\{([^}]+)\}/);
  assert.ok(row);
  assert.match(row[1], /grid-template-columns:\s*repeat\(5,\s*auto\)/);
  assert.match(row[1], /justify-content:\s*space-between/);
  assert.match(row[1], /column-gap:\s*12px/);
  const hash = styles.match(/#activity \.utxo-ledger-row \.row-hash\s*\{([^}]+)\}/);
  assert.ok(hash);
  assert.match(hash[1], /grid-column:\s*5/);
  assert.match(hash[1], /text-overflow:\s*ellipsis/);
  assert.match(hash[1], /white-space:\s*nowrap/);
  assert.match(hash[1], /overflow-wrap:\s*normal/);
});

test('address confirmation labels use full singular and plural in both tables', async () => {
  const first = 'a'.repeat(64);
  const second = 'b'.repeat(64);
  const utxo = 'c'.repeat(64);
  const secondUtxo = 'f'.repeat(64);
  const html = await page({ address: 'address', history: {
    balance: { balanceYerb: '6.00000000', receivedYerb: '6.00000000' },
    txidsAvailable: true, utxosAvailable: true,
    txids: [first, second], txidsTotal: 2,
    transactions: [
      { txid: first, available: true, amountYerb: '1.00000000', direction: 'received', confirmations: 1, height: 100, blockHash: 'd'.repeat(64) },
      { txid: second, available: true, amountYerb: '2.00000000', direction: 'received', confirmations: 14, height: 101, blockHash: 'e'.repeat(64) }
    ],
    utxos: [
      { txid: utxo, outputIndex: 0, satoshis: 1, height: 102, confirmations: 7 },
      { txid: secondUtxo, outputIndex: 1, satoshis: 2, height: 103, confirmations: 1 }
    ], utxosTotal: 2
  } });
  const activity = html.split('<div class="ledger-pane" id="activity">')[1].split('<div class="ledger-pane" id="unspent">')[0];
  const unspent = html.split('<div class="ledger-pane" id="unspent">')[1];
  assert.ok(activity.includes('1 confirmation</a>'));
  assert.ok(activity.includes('14 confirmations</a>'));
  assert.ok(!activity.includes('1 conf</a>'));
  assert.ok(!activity.includes('14 conf</a>'));
  assert.ok(unspent.includes('7 confirmations</a>'));
  assert.ok(unspent.includes('1 confirmation</a>'));
  assert.ok(!unspent.includes('7 conf</a>'));
  assert.ok(!unspent.includes('1 conf</a>'));
});
