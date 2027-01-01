import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

test('miner slices and stats clicks color and pin legend labels and stats', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('function bindMinersChart()');
  const end = app.indexOf('function bindPeerChart()', start);
  assert.ok(start >= 0 && end > start);
  const bind = app.slice(start, end);
  assert.ok(bind.includes("circle.addEventListener('pointerenter'"));
  assert.ok(bind.includes("circle.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });"));
  assert.ok(bind.includes("circle.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') restore(); });"));
  assert.ok(bind.includes("item.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });"));
  assert.ok(bind.includes("item.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') restore(); });"));
  assert.ok(bind.includes("circle.addEventListener('click'"));
  assert.ok(bind.includes('pinnedIndex'));
  assert.ok(app.includes('let clearMinersPin = null;'));
  assert.ok(bind.includes('clearMinersPin = () => {'));
  assert.ok(bind.includes('    pinnedIndex = null;\n    clear();'));
  assert.ok(bind.includes("item.querySelector('b').addEventListener('click'"));
  assert.ok(bind.includes("[labelFor(item), item.querySelector('b')]"));
  assert.ok(bind.includes("item.querySelector('a, button, span:not(.miners-dot)')"));
  assert.ok(bind.includes("section.querySelector('#pos-miner-details')"));
  assert.ok(bind.includes("section.querySelector('[data-miners-details-toggle]')"));
  assert.ok(bind.includes('details.hidden = !open;'));
  assert.ok(bind.includes("detailsToggle.setAttribute('aria-expanded', String(open))"));
  assert.ok(!bind.includes('section.outerHTML'));
  assert.ok(bind.includes("label.classList.add('is-selected')"));
  assert.ok(bind.includes("name.startsWith('mdot-')"));
  const colors = {
    'mdot-pos': '#4ade80',
    'mdot-other': '#6b7f76',
    'mdot-unknown': '#4a5a52',
    'mdot-0': '#ff7a59',
    'mdot-1': '#5aa9ff',
    'mdot-2': '#ffd84d',
    'mdot-3': '#c07bff',
    'mdot-4': '#3fe0c8',
    'mdot-5': '#ff6fa5',
    'mdot-6': '#a8d84a',
    'mdot-7': '#ffb35c',
    'mdot-8': '#8fa3b8'
  };
  for (const [name, color] of Object.entries(colors)) {
    assert.ok(css.includes(`.miners-legend .is-selected.${name} { color: ${color}; }`));
  }
  assert.ok(css.includes('.miners-legend a { color: var(--text); text-decoration: none; cursor: pointer; }'));
  assert.ok(css.includes('text-align: right; cursor: text;'));
  assert.ok(css.includes('text-align: left; cursor: text;'));
  assert.ok(css.includes('.miners-details[hidden] { display: none; }'));
  assert.ok(css.includes('.miners-details-scroll { max-height: 420px; overflow: auto;'));
  assert.ok(css.includes('.miners-detail-address { overflow-wrap: anywhere;'));
});

test('PoS details list every address without block rows or changing the summary ring', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function minerAddresses(');
  const end = app.indexOf('function bindMinersChart()', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;'),
    compactHash: value => value,
    number: value => String(value),
    telemetryRail: () => ''
  });
  vm.runInContext(app.slice(start, end), context);
  const blocks = [
    ...Array.from({ length: 10 }, (_, index) => ({ consensus: 'pow', miner: 'pow-' + index, height: 200 + index, hash: 'pow-hash-' + index })),
    { consensus: 'pow', miner: null, height: 210, hash: 'pow-hash-210' },
    { consensus: 'pos', height: 101, hash: 'hash-101', miner: 'pos-a', miners: ['pos-a', 'pos-b', 'pos-a'] },
    { consensus: 'pos', height: 102, hash: 'hash-102', miner: 'pos-b', miners: ['pos-b'] },
    { consensus: 'pos', height: 103, hash: 'hash-103', miner: 'pos-c' },
    { consensus: 'pos', height: 104, hash: 'hash-104', miner: null, miners: [] },
    { consensus: 'pos', height: 105, hash: 'hash-105', miner: 'pos-d', miners: ['pos-d', 'pos-e', 'pos-f', 'pos-g', 'pos-h', 'pos-i', 'pos-j'] }
  ];
  const html = vm.runInContext('minersSectionHtml(' + JSON.stringify(blocks) + ', 100, \'/network\')', context);
  const detailsStart = html.indexOf('<section class="miners-details"');
  assert.ok(detailsStart > 0);
  const main = html.slice(0, detailsStart);
  const details = html.slice(detailsStart);
  assert.ok(main.includes('Other PoW (2)'));
  assert.ok(main.includes('Unknown miner'));
  assert.ok(main.includes('PoS · 5 blocks'));
  assert.ok(!main.includes('pos-a'));
  assert.ok(!main.includes('pos-b'));
  assert.ok(!main.includes('pos-c'));
  assert.ok(!main.includes('without address data'));
  assert.equal([...main.matchAll(/<circle data-miner-slice=/g)].length, 11);
  assert.ok(details.includes('id="pos-miner-details" hidden'));
  assert.ok(details.includes('data-miners-details-close'));
  assert.ok(details.includes('PoS address details'));
  assert.ok(html.includes('aria-label="Show PoS address details"'));
  assert.ok(details.includes('10 addresses · 5 PoS blocks in the selected window'));
  assert.ok(details.includes('1 block without address data'));
  assert.ok(details.includes('<th>Address</th><th>Blocks</th>'));
  assert.ok(!details.includes('/block/'));
  const body = details.split('<tbody>')[1].split('</tbody>')[0];
  assert.equal([...body.matchAll(/<tr>/g)].length, 10);
  assert.equal([...body.matchAll(/class="miners-detail-address"/g)].length, 10);
  const firstRow = body.split('</tr>')[0];
  assert.ok(firstRow.includes('pos-b'));
  assert.ok(firstRow.includes('class="miners-detail-count">2</td>'));
  for (const address of ['pos-a', 'pos-b', 'pos-c', 'pos-d', 'pos-e', 'pos-f', 'pos-g', 'pos-h', 'pos-i', 'pos-j']) {
    assert.ok(details.includes(address));
  }
  assert.ok(!details.includes('Unknown PoS miner'));
  assert.ok(!details.includes('Other PoS'));
});

test('PoS details toggle preserves the main ring and supports Close', async () => {
  const appSource = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = appSource.indexOf('function bindMinersChart()');
  const end = appSource.indexOf('function bindPeerChart()', start);
  const listeners = {};
  const attributes = {};
  const slice = { dataset: { minerSlice: '0' }, classList: { add() {}, remove() {}, toggle() {} } };
  let focused = false;
  const toggle = {
    title: '',
    addEventListener: (type, handler) => { listeners.toggle = handler; },
    setAttribute: (name, value) => { attributes[name] = value; },
    focus: () => { focused = true; }
  };
  const close = { addEventListener: (type, handler) => { listeners.close = handler; } };
  const details = { hidden: true };
  const section = {
    isConnected: true,
    outerHTML: 'summary-ring',
    querySelectorAll: selector => selector === '[data-miner-slice]' ? [slice] : [],
    querySelector: selector => {
      if (selector === '#pos-miner-details') return details;
      if (selector === '[data-miners-details-toggle]') return toggle;
      if (selector === '[data-miners-details-close]') return close;
      return null;
    }
  };
  const app = { querySelector: selector => selector === '.miners-section' ? section : null };
  const context = vm.createContext({ app, clearMinersPin: null });
  vm.runInContext(appSource.slice(start, end), context);
  context.bindMinersChart();
  const event = () => ({
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; }
  });
  const openEvent = event();
  listeners.toggle(openEvent);
  assert.equal(details.hidden, false);
  assert.equal(attributes['aria-expanded'], 'true');
  assert.equal(toggle.title, 'Hide PoS address details');
  assert.equal(section.outerHTML, 'summary-ring');
  assert.ok(openEvent.prevented);
  assert.ok(openEvent.stopped);
  const closeEvent = event();
  listeners.close(closeEvent);
  assert.equal(details.hidden, true);
  assert.equal(attributes['aria-expanded'], 'false');
  assert.equal(toggle.title, 'Show PoS address details');
  assert.equal(section.outerHTML, 'summary-ring');
  assert.ok(focused);
  assert.ok(closeEvent.prevented);
  assert.ok(closeEvent.stopped);
});

test('PoS extraction decodes txid coinstake and returns every unique address', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const decodeStart = server.indexOf('async function decodeCoinbases(');
  const decodeEnd = server.indexOf('// Miner address', decodeStart);
  const minersStart = server.indexOf('function blockMiners(');
  const minersEnd = server.indexOf('async function recentBlocks', minersStart);
  const extractionStart = server.indexOf('async function extractionData(');
  const extractionEnd = server.indexOf('async function recentTransactions', extractionStart);
  assert.ok(decodeStart >= 0 && decodeEnd > decodeStart);
  assert.ok(minersStart >= 0 && minersEnd > minersStart);
  assert.ok(extractionStart >= 0 && extractionEnd > extractionStart);
  const txid = 'aa'.repeat(32);
  const rawHex = 'bb'.repeat(120);
  const blockHash = 'cc'.repeat(32);
  const coinbase = { txid: 'coinbase', vout: [{ scriptPubKey: { addresses: ['coinbase-address'] } }] };
  const coinstake = { txid, vout: [
    { scriptPubKey: { addresses: ['pos-a', 'pos-b'] } },
    { scriptPubKey: { addresses: ['pos-a'] } },
    { scriptPubKey: { address: 'pos-c' } },
    { scriptPubKey: { addresses: [] } }
  ] };
  const block = { hash: blockHash, height: 7, time: 123, flags: 'proof-of-stake', mint: 1, tx: [rawHex, txid] };
  const calls = [];
  const context = vm.createContext({
    outputDestinations: output => {
      const script = output?.scriptPubKey;
      return script?.addresses || (script?.address ? [script.address] : []);
    },
    rpc: {
      call: async method => {
        calls.push(method);
        if (method === 'getblockcount') return 7;
        throw new Error('Unexpected RPC call ' + method);
      },
      batch: async jobs => {
        calls.push(...jobs.map(job => job.method));
        if (jobs[0]?.method === 'getblockhash') return jobs.map(() => blockHash);
        if (jobs[0]?.method === 'decoderawtransaction') return jobs.map(() => coinbase);
        throw new Error('Unexpected RPC batch ' + jobs[0]?.method);
      }
    },
    decodeBlockTransactions: async (rpc, input) => {
      calls.push('decodeBlockTransactions:' + input.tx[0] + ':' + input.hash);
      return [coinstake];
    },
    getBlocksVerbose2: async () => [block]
  });
  vm.runInContext(server.slice(decodeStart, decodeEnd), context);
  vm.runInContext(server.slice(minersStart, minersEnd), context);
  vm.runInContext(server.slice(extractionStart, extractionEnd), context);
  const data = JSON.parse(JSON.stringify(await context.extractionData(1)));
  assert.equal(data.length, 1);
  assert.equal(data[0].consensus, 'pos');
  assert.equal(data[0].miner, 'pos-a');
  assert.deepEqual(data[0].miners, ['pos-a', 'pos-b', 'pos-c']);
  assert.equal(context.blockMiner(block), 'pos-a');
  assert.ok(calls.includes('decoderawtransaction'));
  assert.ok(calls.includes('decodeBlockTransactions:' + txid + ':' + blockHash));
});
