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
  assert.ok(bind.includes("item.querySelector('a, span:not(.miners-dot)')"));
  assert.ok(bind.includes("label.classList.add('is-selected')"));
  assert.ok(bind.includes("name.startsWith('mdot-')"));
  const colors = {
    'mdot-pow': '#e0a08f',
    'mdot-pos': '#8fd6a0',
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
  assert.ok(css.includes('.miners-donut circle:hover { stroke-width: 30; }'));
  assert.ok(css.includes('.miners-donut circle.is-selected { stroke-width: 30; }'));
});

test('miners chart puts consensus inside and every block address outside', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function minersSectionHtml(');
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
    ...Array.from({ length: 10 }, (_, index) => ({ consensus: 'pow', miner: index < 2 ? 'shared' : 'pow-' + index })),
    ...Array.from({ length: 10 }, (_, index) => ({ consensus: 'pos', miner: index < 2 ? 'shared' : 'pos-' + index })),
    { consensus: 'pow', miner: null },
    { consensus: 'pos', miner: null }
  ];
  const html = vm.runInContext('minersSectionHtml(' + JSON.stringify(blocks) + ', 100, \'/network\')', context);
  const tags = [...html.matchAll(/<circle data-miner-ring="(inner|outer)"[^>]*>/g)].map(match => match[0]);
  const attribute = (tag, name) => tag.match(new RegExp(name + '="([^"]*)"'))?.[1];
  const inner = tags.filter(tag => attribute(tag, 'data-miner-ring') === 'inner');
  const outer = tags.filter(tag => attribute(tag, 'data-miner-ring') === 'outer');
  assert.equal(inner.length, 2);
  assert.deepEqual(inner.map(tag => attribute(tag, 'data-miner-consensus')), ['pow', 'pos']);
  assert.deepEqual(inner.map(tag => attribute(tag, 'data-miner-count')), ['11', '11']);
  assert.ok(inner.every(tag => attribute(tag, 'r') === '38' && attribute(tag, 'stroke-width') === '24'));
  assert.equal(outer.length, 20);
  assert.ok(outer.every(tag => attribute(tag, 'r') === '62' && attribute(tag, 'stroke-width') === '24'));
  const shared = outer.filter(tag => attribute(tag, 'data-miner-address') === 'shared');
  assert.deepEqual(shared.map(tag => attribute(tag, 'data-miner-consensus')), ['pow', 'pos']);
  assert.ok(html.includes('Other PoW addresses (1)'));
  assert.ok(html.includes('Other PoS addresses (1)'));
  assert.ok(html.includes('Unknown PoW address'));
  assert.ok(html.includes('Unknown PoS address'));
  for (const consensus of ['pow', 'pos']) {
    const innerCount = Number(attribute(inner.find(tag => attribute(tag, 'data-miner-consensus') === consensus), 'data-miner-count'));
    const outerCount = outer.filter(tag => attribute(tag, 'data-miner-consensus') === consensus)
      .reduce((sum, tag) => sum + Number(attribute(tag, 'data-miner-count')), 0);
    assert.equal(outerCount, innerCount);
  }
  const firstPosOffset = Number(attribute(outer.find(tag => attribute(tag, 'data-miner-consensus') === 'pos'), 'stroke-dashoffset'));
  assert.ok(Math.abs(firstPosOffset + Math.PI * 62) < 0.02);
  for (const ring of [inner, outer]) {
    assert.equal(ring.reduce((sum, tag) => sum + Number(attribute(tag, 'data-miner-count')), 0), blocks.length);
    const radius = Number(attribute(ring[0], 'r'));
    const dashTotal = ring.reduce((sum, tag) => sum + Number(attribute(tag, 'stroke-dasharray').split(' ')[0]), 0);
    assert.ok(Math.abs(dashTotal - 2 * Math.PI * radius) < 0.2);
  }
  const sliceIds = tags.map(tag => attribute(tag, 'data-miner-slice'));
  assert.equal(new Set(sliceIds).size, tags.length);
  for (const tag of tags) {
    const id = attribute(tag, 'data-miner-slice');
    const ring = attribute(tag, 'data-miner-ring');
    assert.ok(html.includes('<li data-miner-slice="' + id + '" data-miner-ring="' + ring + '">'));
  }
});
