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
  assert.ok(bind.includes("section.querySelectorAll('[data-miners-mode]')"));
  assert.ok(bind.includes('section.outerHTML = minersSectionHtml(view.blocks, view.windowSize, view.basePath, mode);'));
  assert.ok(bind.includes('event.stopPropagation();'));
  assert.ok(bind.includes('bindMinersChart();'));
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
  assert.ok(css.includes('.miners-pos-toggle {'));
  assert.ok(css.includes('.miners-mode-bar {'));
  assert.ok(css.includes('.miners-mode-reset {'));
  assert.ok(css.includes('.miners-block[data-miners-view="pos"] .miners-legend { max-height: 420px; overflow-y: auto;'));
  assert.ok(!css.includes('.miners-pos-address'));
  assert.ok(!css.includes('.miners-details'));
});

test('PoS mode charts every address with compact legend labels and no table', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function minersSectionHtml(');
  const end = app.indexOf('function bindMinersChart()', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;'),
    compactHash: value => 'compact-' + value,
    number: value => String(value),
    telemetryRail: () => '',
    minersView: null
  });
  vm.runInContext(app.slice(start, end), context);
  const blocks = [
    { consensus: 'pow', miner: 'pow-a' },
    { consensus: 'pow', miner: 'pow-a' },
    { consensus: 'pow', miner: 'pow-b' },
    { consensus: 'pow', miner: null },
    ...Array.from({ length: 3 }, () => ({ consensus: 'pos', miner: 'pos-shared' })),
    ...Array.from({ length: 8 }, (_, index) => ({ consensus: 'pos', miner: 'pos-' + (index + 1) })),
    { consensus: 'pos', miner: 'pos-shared', miners: ['pos-shared', 'pos-multi', 'pos-shared'] }
  ];
  const render = mode => vm.runInContext('minersSectionHtml(' + JSON.stringify(blocks) + ', 100, \'/network\', \'' + mode + '\')', context);
  const defaultHtml = render('default');
  assert.ok(defaultHtml.includes('data-miners-view="default"'));
  assert.ok(defaultHtml.includes('class="miners-pos-toggle" data-miners-mode="pos"'));
  assert.ok(defaultHtml.includes('PoS · 12 blocks (75%)'));
  assert.ok(defaultHtml.includes('compact-pow-a'));
  assert.ok(defaultHtml.includes('Unknown miner'));
  assert.ok(!defaultHtml.includes('pos-shared'));
  assert.ok(!defaultHtml.includes('pos-1'));
  assert.ok(defaultHtml.includes('class="miners-donut-label">16</text>'));
  assert.equal([...defaultHtml.matchAll(/<circle data-miner-slice=/g)].length, 4);

  const posHtml = render('pos');
  assert.ok(posHtml.includes('data-miners-view="pos"'));
  assert.ok(posHtml.includes('PoS addresses only'));
  assert.ok(posHtml.includes('class="miners-mode-reset" data-miners-mode="default"'));
  assert.ok(posHtml.includes('pos-shared · 4 blocks (30.8%)'));
  assert.ok(posHtml.includes('pos-multi · 1 blocks (7.7%)'));
  assert.ok(!posHtml.includes('Other PoS'));
  assert.ok(!posHtml.includes('Unknown PoS miner'));
  assert.ok(!posHtml.includes('without address data'));
  assert.ok(!posHtml.includes('pow-a'));
  assert.ok(!posHtml.includes('pow-b'));
  assert.ok(!posHtml.includes('PoS · 12 blocks'));
  assert.ok(!posHtml.includes('class="miners-pos-toggle"'));
  assert.ok(!posHtml.includes('<table'));
  assert.ok(!posHtml.includes('miners-details'));
  assert.ok(posHtml.includes('class="miners-donut-label">12</text>'));
  assert.ok(posHtml.includes('class="miners-donut-sub">PoS blocks</text>'));
  assert.equal([...posHtml.matchAll(/<circle data-miner-slice=/g)].length, 10);
  assert.ok(!posHtml.includes('class="miners-pos-address"'));
  assert.ok(posHtml.includes('href="/address/pos-shared" title="pos-shared">compact-pos-shared</a>'));
  for (const address of ['pos-shared', 'pos-multi', 'pos-1', 'pos-2', 'pos-3', 'pos-4', 'pos-5', 'pos-6', 'pos-7', 'pos-8']) {
    assert.ok(posHtml.includes('compact-' + address));
    assert.ok(posHtml.includes('title="' + address + '"'));
  }
  const circles = [...posHtml.matchAll(/<circle data-miner-slice="[^"]+"[^>]*>/g)].map(match => match[0]);
  assert.ok(circles.every(circle => circle.includes('r="60"') && circle.includes('stroke-width="32"')));
  const dashTotal = circles.reduce((sum, circle) => sum + Number(circle.match(/stroke-dasharray="([0-9.]+)/)[1]), 0);
  assert.ok(Math.abs(dashTotal - 2 * Math.PI * 60) < 0.2);
  assert.ok(!posHtml.includes('data-miner-ring='));
  const missingHtml = vm.runInContext('minersSectionHtml(' + JSON.stringify([...blocks, { consensus: 'pos', miner: null, miners: [] }]) + ', 100, \'/network\', \'pos\')', context);
  assert.ok(missingHtml.includes('1 block without address data'));
  assert.ok(!missingHtml.includes('Unknown PoS miner'));
  assert.ok(!missingHtml.includes('Other PoS'));
  assert.equal(render('default'), defaultHtml);
});

test('PoS mode click rerenders the section with the stored blocks and rebinds handlers', async () => {
  const appSource = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = appSource.indexOf('function bindMinersChart()');
  const end = appSource.indexOf('function bindPeerChart()', start);
  const listeners = {};
  const button = {
    dataset: { minersMode: 'pos' },
    addEventListener: (type, handler) => { listeners[type] = handler; }
  };
  const section = {
    isConnected: true,
    outerHTML: '',
    querySelectorAll: selector => selector === '[data-miners-mode]' ? [button] : [],
    querySelector: () => null
  };
  const app = { querySelector: selector => selector === '.miners-section' ? section : null };
  const blocks = [{ consensus: 'pos', miner: 'pos-a' }];
  const calls = [];
  const context = vm.createContext({
    app,
    minersView: { blocks, windowSize: 500, basePath: '/network' },
    clearMinersPin: null,
    minersSectionHtml: (...args) => {
      calls.push(args);
      return '<section data-mode="pos"></section>';
    }
  });
  vm.runInContext(appSource.slice(start, end), context);
  context.bindMinersChart();
  let rebounds = 0;
  context.bindMinersChart = () => { rebounds += 1; };
  let prevented = false;
  let stopped = false;
  listeners.click({ preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], blocks);
  assert.equal(calls[0][1], 500);
  assert.equal(calls[0][2], '/network');
  assert.equal(calls[0][3], 'pos');
  assert.equal(section.outerHTML, '<section data-mode="pos"></section>');
  assert.equal(rebounds, 1);
  assert.ok(prevented);
  assert.ok(stopped);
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
