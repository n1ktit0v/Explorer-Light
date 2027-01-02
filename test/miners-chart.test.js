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
  assert.ok(bind.includes("circle.addEventListener('pointerleave', (event) => {"));
  assert.ok(bind.includes("!event.relatedTarget?.closest?.('.miners-chart')"));
  assert.ok(bind.includes("chart?.addEventListener('pointerleave'"));
  assert.ok(bind.includes("item.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });"));
  assert.ok(bind.includes("item.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') restore(); });"));
  assert.ok(bind.includes("circle.addEventListener('click'"));
  assert.ok(bind.includes('pinnedIndex'));
  assert.ok(app.includes('let clearMinersPin = null;'));
  assert.ok(bind.includes('clearMinersPin = () => {'));
  assert.ok(bind.includes('    pinnedIndex = null;\n    clear();'));
  assert.ok(bind.includes("item.addEventListener('click'"));
  assert.ok(!bind.includes("item.classList.contains('miners-pos-summary')"));
  assert.ok(bind.includes("[labelFor(item), item.querySelector('b')]"));
  assert.ok(bind.includes("item.querySelector('button, span:not(.miners-dot)')"));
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
  assert.ok(css.includes('.miners-legend .miners-address { color: var(--text); cursor: text; }'));
  assert.ok(!css.includes('.miners-legend a {'));
  assert.ok(css.includes('text-align: right; cursor: text;'));
  assert.ok(css.includes('text-align: left; cursor: text;'));
  assert.ok(css.includes('.miners-pos-label { color: var(--text); cursor: text; }'));
  assert.ok(css.includes('.miners-legend-actions { min-height: 28px; margin: 0 0 8px; display: flex; align-items: center; justify-content: flex-end;'));
  assert.ok(!css.includes('.miners-legend-actions { min-height: 28px; margin: 0 0 8px; padding-left: 22px;'));
  assert.ok(css.includes('.miners-legend-toggle {'));
  assert.ok(css.includes('.miners-flex .miners-legend-wrap { min-width: 300px; margin-left: 24px; }'));
  assert.ok(css.includes('.miners-legend { list-style: none; margin: 0; padding: 0; display: grid; gap: 0;'));
  assert.ok(!css.includes('.miners-legend { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px;'));
  assert.ok(css.includes('.miners-top { display: flex; align-items: flex-start;'));
  assert.ok(css.includes('.miners-flex { display: flex; align-items: flex-start;'));
  assert.ok(css.includes('.miners-overview { display: flex; align-items: flex-start; gap: 36px; flex-wrap: wrap; position: sticky; top: 90px; align-self: start; }'));
  assert.ok(css.includes('.miners-top .miners-overview .telemetry-rail { margin: 0; position: relative; top: 112px; transform: translateY(-50%); }'));
  assert.ok(!css.includes('min-height: 224px'));
  assert.ok(css.includes('@media (max-width: 900px) { .miners-overview { position: static; } .miners-top .miners-overview .telemetry-rail { top: 0; transform: none; } }'));
  assert.ok(!css.includes('.miners-top.miners-top-pos'));
  assert.ok(!css.includes('.miners-block[data-miners-view="pos"] .miners-flex'));
  assert.ok(css.includes('.rail-heading {\n  min-height: 48px;'));
  assert.ok(css.includes('.miners-block[data-miners-view="pos"] .miners-legend { max-height: none; overflow: visible; }'));
  assert.ok(!css.includes('.miners-block[data-miners-view="pos"] .miners-legend { max-height: 420px; overflow-y: auto;'));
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
    telemetryRail: () => '<section class="telemetry-rail">telemetry</section>',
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
  const assertReadoutMarkup = html => {
    assert.ok(html.includes('<div class="miners-chart">'));
    assert.ok(html.includes('<a class="miners-donut-selection" aria-live="polite" hidden></a>'));
    assert.ok(html.includes('<text class="miners-donut-hover-pct"'));
    assert.ok(html.includes('<text class="miners-donut-hover-blocks"'));
    assert.ok(html.includes('<text x="80" y="77" text-anchor="middle" class="miners-donut-label">'));
    assert.ok(html.includes('<text x="80" y="95" text-anchor="middle" class="miners-donut-sub">'));
    assert.ok(html.includes('<text class="miners-donut-hover-pct" x="80" y="77" text-anchor="middle"></text>'));
    assert.ok(html.includes('<text class="miners-donut-hover-blocks" x="80" y="95" text-anchor="middle"></text>'));
    const overviewStart = html.indexOf('<div class="miners-overview">');
    const telemetryStart = html.indexOf('<section class="telemetry-rail">');
    const svgEnd = html.indexOf('</svg>');
    const readoutStart = html.indexOf('<a class="miners-donut-selection"');
    const legendStart = html.indexOf('<ul class="miners-legend">');
    assert.ok(overviewStart >= 0 && overviewStart < telemetryStart && telemetryStart < svgEnd);
    assert.ok(svgEnd >= 0 && svgEnd < readoutStart && readoutStart < legendStart);
  };
  const assertLegendToggle = (html, mode, label) => {
    const blockStart = html.indexOf('<div class="miners-block"');
    const wrapStart = html.indexOf('<div class="miners-legend-wrap">');
    const actionsStart = html.indexOf('<div class="miners-legend-actions">');
    const noteStart = html.indexOf('<span>', actionsStart);
    const toggleStart = html.indexOf('<button type="button" class="miners-legend-toggle"');
    const legendStart = html.indexOf('<ul class="miners-legend">');
    assert.ok(blockStart >= 0 && blockStart < wrapStart && wrapStart < actionsStart && actionsStart < noteStart && noteStart < toggleStart && toggleStart < legendStart);
    assert.ok(html.includes('<button type="button" class="miners-legend-toggle" data-miners-mode="' + mode + '">' + label + '</button>'));
    assert.equal([...html.matchAll(/data-miners-mode=/g)].length, 1);
    assert.ok(!html.includes('PoS addresses only'));
  };
  const defaultHtml = render('default');
  assert.ok(defaultHtml.includes('data-miners-view="default"'));
  assert.ok(defaultHtml.includes('<div class="miners-top">'));
  assert.ok(!defaultHtml.includes('miners-top-pos'));
  assert.ok(defaultHtml.includes('<div class="rail-heading miners-heading"><h3>All Miners</h3><small>PoW/PoS · contributors</small></div>'));
  assert.ok(defaultHtml.includes('<li class="miners-pos-summary" data-miner-slice="0"><span class="miners-dot mdot-pos"></span><span class="miners-pos-label">PoS</span>'));
  assertLegendToggle(defaultHtml, 'pos', 'PoS miners only');
  assert.ok(defaultHtml.includes('PoS · 12 blocks (75%)'));
  assert.ok(defaultHtml.includes('compact-pow-a'));
  assert.ok(defaultHtml.includes('<span class="miners-address" title="pow-a" data-miner-address="pow-a">compact-pow-a</span>'));
  assert.ok(defaultHtml.includes('Unknown miner'));
  assert.ok(!defaultHtml.includes('pos-shared'));
  assert.ok(!defaultHtml.includes('pos-1'));
  assert.ok(defaultHtml.includes('class="miners-donut-label">16</text>'));
  assert.ok(defaultHtml.includes('class="miners-slice-label"'));
  assertReadoutMarkup(defaultHtml);
  assert.ok(defaultHtml.includes('class="miners-address"'));
  assert.ok(!defaultHtml.includes('<a href="/address/'));
  assert.equal([...defaultHtml.matchAll(/<circle data-miner-slice=/g)].length, 4);

  const posHtml = render('pos');
  assert.ok(posHtml.includes('data-miners-view="pos"'));
  assert.ok(posHtml.includes('<div class="miners-top">'));
  assert.ok(!posHtml.includes('miners-top-pos'));
  assert.ok(posHtml.includes('<div class="rail-heading miners-heading"><h3>PoS Miners</h3><small>PoW/PoS · contributors</small></div>'));
  assertLegendToggle(posHtml, 'default', 'Show all miners');
  assert.ok(!posHtml.includes('PoS addresses only'));
  assert.ok(posHtml.includes('pos-shared · 4 blocks (30.8%)'));
  assert.ok(posHtml.includes('pos-multi · 1 blocks (7.7%)'));
  assert.ok(!posHtml.includes('Other PoS'));
  assert.ok(!posHtml.includes('Unknown PoS miner'));
  assert.ok(!posHtml.includes('without address data'));
  assert.ok(!posHtml.includes('pow-a'));
  assert.ok(!posHtml.includes('pow-b'));
  assert.ok(!posHtml.includes('PoS · 12 blocks'));
  assert.ok(!posHtml.includes('miners-pos-summary'));
  assert.ok(!posHtml.includes('miners-pos-label'));
  assert.ok(!posHtml.includes('<table'));
  assert.ok(!posHtml.includes('miners-details'));
  assert.ok(posHtml.includes('class="miners-donut-label">12</text>'));
  assert.ok(posHtml.includes('class="miners-donut-sub">PoS blocks</text>'));
  assert.ok(!posHtml.includes('class="miners-slice-label"'));
  assertReadoutMarkup(posHtml);
  assert.ok(!posHtml.includes('<a href="/address/'));
  assert.equal([...posHtml.matchAll(/<circle data-miner-slice=/g)].length, 10);
  assert.ok(!posHtml.includes('class="miners-pos-address"'));
  assert.ok(posHtml.includes('<span class="miners-address" title="pos-shared" data-miner-address="pos-shared">compact-pos-shared</span>'));
  for (const address of ['pos-shared', 'pos-multi', 'pos-1', 'pos-2', 'pos-3', 'pos-4', 'pos-5', 'pos-6', 'pos-7', 'pos-8']) {
    assert.ok(posHtml.includes('compact-' + address));
    assert.ok(posHtml.includes('title="' + address + '"'));
    assert.ok(posHtml.includes('data-miner-address="' + address + '"'));
  }
  const circles = [...posHtml.matchAll(/<circle data-miner-slice="[^"]+"[^>]*>/g)].map(match => match[0]);
  assert.ok(circles.every(circle => circle.includes('r="60"') && circle.includes('stroke-width="32"')));
  const dashTotal = circles.reduce((sum, circle) => sum + Number(circle.match(/stroke-dasharray="([0-9.]+)/)[1]), 0);
  assert.ok(Math.abs(dashTotal - 2 * Math.PI * 60) < 0.2);
  assert.ok(!posHtml.includes('data-miner-ring='));
  const missingHtml = vm.runInContext('minersSectionHtml(' + JSON.stringify([...blocks, { consensus: 'pos', miner: null, miners: [] }]) + ', 100, \'/network\', \'pos\')', context);
  assert.ok(missingHtml.includes('1 block without address data'));
  assert.ok(!missingHtml.includes('PoS addresses only'));
  assert.ok(!missingHtml.includes('Unknown PoS miner'));
  assert.ok(!missingHtml.includes('Other PoS'));
  const wholeBlocks = Array.from({ length: 100 }, (_, index) => ({
    consensus: 'pow',
    miner: index < 37 ? 'whole' : 'remainder'
  }));
  const wholeHtml = vm.runInContext('minersSectionHtml(' + JSON.stringify(wholeBlocks) + ', 100, \'/network\', \'default\')', context);
  assert.ok(wholeHtml.includes('whole · 37 blocks (37%)'));
  assert.ok(wholeHtml.includes('<span class="miners-pct">37%</span>'));
  assert.ok(wholeHtml.includes('class="miners-slice-label">37%</text>'));
  assert.ok(!wholeHtml.includes('.0%'));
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

test('main and PoS donut hover shows the full address and percentage and click pins the readout', async () => {
  const appSource = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = appSource.indexOf('function bindMinersChart()');
  const end = appSource.indexOf('function bindPeerChart()', start);
  class FakeClassList extends Set {
    remove(...names) { names.forEach(name => this.delete(name)); }
    contains(name) { return this.has(name); }
    toggle(name, force) {
      if (force === undefined) force = !this.has(name);
      if (force) this.add(name);
      else this.delete(name);
      return force;
    }
  }
  class FakeElement {
    constructor({ dataset = {}, classes = [], textContent = '', title = '' } = {}) {
      this.dataset = dataset;
      this.classList = new FakeClassList(classes);
      this.textContent = textContent;
      this.title = title;
      this.hidden = false;
      this.isConnected = true;
      this.attributes = new Map();
      this.listeners = {};
      this.style = {
        values: new Map(),
        setProperty: (name, value) => this.style.values.set(name, String(value)),
        removeProperty: name => this.style.values.delete(name)
      };
    }
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler({ pointerType: 'mouse', relatedTarget: null, preventDefault() {}, stopPropagation() {}, ...event });
    }
    click() { this.emit('click', { target: this }); }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    removeAttribute(name) { this.attributes.delete(name); }
    closest(selector) { return this.isChart && selector === '.miners-chart' ? this : null; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }
  const addresses = ['pos-address-0', 'pos-address-1'];
  const percentages = ['60.0%', '40.0%'];
  const blockCounts = ['12 blocks', '8 blocks'];
  const colors = ['#4ade80', '#5aa9ff'];
  const circles = addresses.map((address, index) => {
    const circle = new FakeElement({ dataset: { minerSlice: String(index) } });
    circle.setAttribute('stroke', colors[index]);
    return circle;
  });
  const items = addresses.map((address, index) => {
    const item = new FakeElement({ dataset: { minerSlice: String(index) } });
    const label = new FakeElement({ textContent: 'compact-' + address, title: address });
    const bold = new FakeElement();
    const pct = new FakeElement({ textContent: percentages[index] });
    const count = new FakeElement({ textContent: blockCounts[index] });
    const dot = new FakeElement({ classes: ['mdot-' + index] });
    label.setAttribute('data-miner-address', address);
    item.querySelector = selector => ({
      'button, span:not(.miners-dot)': label,
      'b': bold,
      '.miners-pct': pct,
      '.miners-count': count,
      '.miners-dot': dot
    })[selector] || null;
    return item;
  });
  const donut = new FakeElement();
  const chart = new FakeElement();
  const readout = new FakeElement();
  const posToggle = new FakeElement();
  const pctLabel = new FakeElement();
  const blocksLabel = new FakeElement();
  let toggleClicks = 0;
  posToggle.addEventListener('click', () => { toggleClicks += 1; });
  chart.isChart = true;
  readout.hidden = true;
  const section = new FakeElement();
  section.querySelectorAll = selector => {
    if (selector === '[data-miner-slice]') return [...circles, ...items];
    if (selector === '.miners-legend [data-miner-slice]') return items;
    if (selector === '.miners-donut circle[data-miner-slice]') return circles;
    return [];
  };
  section.querySelector = selector => {
    const fixed = {
      '.miners-donut': donut,
      '.miners-chart': chart,
      '.miners-donut-selection': readout,
      '.miners-donut-hover-pct': pctLabel,
      '.miners-donut-hover-blocks': blocksLabel,
      'button[data-miners-mode="pos"]': posToggle
    };
    if (fixed[selector]) return fixed[selector];
    const legend = selector.match(/^\.miners-legend \[data-miner-slice="([^"]+)"\]$/);
    if (legend) return items[Number(legend[1])] || null;
    const circle = selector.match(/^\.miners-donut circle\[data-miner-slice="([^"]+)"\]$/);
    if (circle) return circles[Number(circle[1])] || null;
    return null;
  };
  const context = vm.createContext({
    app: { querySelector: selector => selector === '.miners-section' ? section : null },
    clearMinersPin: null,
    minersView: null,
    minersSectionHtml: () => ''
  });
  vm.runInContext(appSource.slice(start, end), context);
  context.bindMinersChart();
  const assertReadout = index => {
    assert.equal(readout.textContent, addresses[index]);
    assert.equal(readout.title, addresses[index]);
    assert.equal(readout.hidden, false);
    assert.equal(readout.getAttribute('href'), '/address/' + addresses[index]);
    assert.equal(readout.style.values.get('--donut-segment-color'), colors[index]);
    assert.equal(pctLabel.textContent, percentages[index]);
    assert.equal(blocksLabel.textContent, blockCounts[index]);
    assert.ok(donut.classList.has('pct-active'));
  };
  const assertCleared = () => {
    assert.equal(readout.textContent, '');
    assert.equal(readout.title, '');
    assert.equal(readout.hidden, true);
    assert.equal(readout.getAttribute('href'), null);
    assert.equal(readout.dataset.minersMode, undefined);
    assert.equal(readout.style.values.has('--donut-segment-color'), false);
    assert.equal(pctLabel.textContent, '');
    assert.equal(blocksLabel.textContent, '');
    assert.equal(donut.classList.has('pct-active'), false);
  };
  assertCleared();
  circles[0].emit('pointerenter');
  assertReadout(0);
  circles[0].emit('pointerleave', { relatedTarget: chart });
  assertReadout(0);
  circles[1].emit('pointerenter');
  assertReadout(1);
  circles[1].emit('pointerleave');
  assertCleared();
  circles[0].emit('pointerenter');
  circles[0].emit('click');
  circles[1].emit('pointerenter');
  assertReadout(1);
  chart.emit('pointerleave');
  assertReadout(0);
  context.clearMinersPin();
  assertCleared();
  circles[1].emit('pointerenter');
  assertReadout(1);
  chart.emit('pointerleave');
  assertCleared();
  items[1].emit('click', { target: items[1] });
  assertReadout(1);
  items[1].emit('pointerleave');
  assertReadout(1);
  items[0].classList.add('miners-pos-summary');
  items[0].emit('click', { target: items[0] });
  assertReadout(0);
  items[0].emit('pointerleave');
  assertReadout(0);
  context.clearMinersPin();
  assertCleared();
  items[0].classList.remove('miners-pos-summary');
  const aggregateLabel = items[0].querySelector('button, span:not(.miners-dot)');
  aggregateLabel.removeAttribute('data-miner-address');
  aggregateLabel.textContent = 'PoS';
  items[0].classList.add('miners-pos-summary');
  circles[0].emit('pointerenter');
  assert.equal(readout.textContent, 'PoS');
  assert.equal(readout.title, 'PoS');
  assert.equal(readout.hidden, false);
  assert.equal(readout.getAttribute('href'), '#miners');
  assert.equal(readout.dataset.minersMode, 'pos');
  readout.emit('click', { target: readout });
  assert.equal(toggleClicks, 1);
  chart.emit('pointerleave');
  assertCleared();
  assert.ok(css.includes('.miners-chart { flex: 0 0 224px; width: 224px; max-width: 100%; }'));
  assert.ok(css.includes('.miners-donut-selection[hidden] { display: block; visibility: hidden; }'));
  assert.ok(css.includes('.miners-donut.pct-active .miners-donut-hover-pct { opacity: 1; }'));
  assert.ok(css.includes('.miners-donut.pct-active .miners-donut-label, .miners-donut.pct-active .miners-donut-sub { opacity: 0; }'));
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
