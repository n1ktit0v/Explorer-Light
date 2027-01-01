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
});

test('PoS legend mode renders only PoS addresses and resets to the original single ring', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function minersSectionHtml(');
  const end = app.indexOf('function bindMinersChart()', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;'),
    compactHash: value => value,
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
    { consensus: 'pos', miner: null }
  ];
  const render = mode => vm.runInContext('minersSectionHtml(' + JSON.stringify(blocks) + ', 100, \'/network\', \'' + mode + '\')', context);
  const defaultHtml = render('default');
  assert.ok(defaultHtml.includes('data-miners-view="default"'));
  assert.ok(defaultHtml.includes('class="miners-pos-toggle" data-miners-mode="pos"'));
  assert.ok(defaultHtml.includes('PoS · 12 blocks (75%)'));
  assert.ok(defaultHtml.includes('pow-a'));
  assert.ok(defaultHtml.includes('pow-b'));
  assert.ok(defaultHtml.includes('Unknown miner'));
  assert.ok(!defaultHtml.includes('pos-shared'));
  assert.ok(!defaultHtml.includes('pos-1'));
  assert.ok(defaultHtml.includes('class="miners-donut-label">16</text>'));
  assert.equal([...defaultHtml.matchAll(/<circle data-miner-slice=/g)].length, 4);
  assert.ok(!defaultHtml.includes('data-miner-ring='));

  const posHtml = render('pos');
  assert.ok(posHtml.includes('data-miners-view="pos"'));
  assert.ok(posHtml.includes('PoS addresses only'));
  assert.ok(posHtml.includes('class="miners-mode-reset" data-miners-mode="default"'));
  assert.ok(posHtml.includes('pos-shared · 3 blocks (25.0%)'));
  assert.ok(posHtml.includes('Other PoS (1)'));
  assert.ok(posHtml.includes('Unknown PoS miner'));
  assert.ok(!posHtml.includes('pow-a'));
  assert.ok(!posHtml.includes('pow-b'));
  assert.ok(!posHtml.includes('PoS · 12 blocks'));
  assert.ok(!posHtml.includes('class="miners-pos-toggle"'));
  assert.ok(posHtml.includes('class="miners-donut-label">12</text>'));
  assert.ok(posHtml.includes('class="miners-donut-sub">PoS blocks</text>'));
  assert.equal([...posHtml.matchAll(/<circle data-miner-slice=/g)].length, 10);
  for (const html of [defaultHtml, posHtml]) {
    const circles = [...html.matchAll(/<circle data-miner-slice="[^"]+"[^>]*>/g)].map(match => match[0]);
    assert.ok(circles.every(circle => circle.includes('r="60"') && circle.includes('stroke-width="32"')));
    assert.ok(!html.includes('data-miner-ring='));
  }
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
