import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const source = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const context = vm.createContext({ addressLabel: () => '', compactHash: value => value });
vm.runInContext(source.slice(source.indexOf('function richlistDistribution('), source.indexOf('function richlistChart(')), context);
const distribute = context.richlistDistribution;
test('distribution uses total supply and groups ranks 11–100 exactly', () => {
  const items = Array.from({length:100}, (_, i) => ({rank:i+1,address:'address'+i,balanceSatoshis:'9007199254740993'}));
  const data = distribute(items, '1801439850948198600');
  assert.equal(data.total,1801439850948198600n);
  assert.equal(data.slices.length,12);
  assert.equal(data.slices[0].percent,'0.50');
  assert.equal(data.slices[10].percent,'45.00');
  assert.equal(data.slices[10].balance,9007199254740993n*90n);
  assert.equal(data.slices[11].percent,'50.00');
  assert.equal(data.slices[11].label,'Remaining supply');
  assert.equal(data.slices.reduce((sum,item)=>sum+item.balance,0n),data.total);
});
test('empty and single-address snapshots produce valid distributions', () => {
  assert.equal(distribute([], '0').slices.length,0);
  assert.equal(distribute([{rank:1,address:'a',balanceSatoshis:'0'}], '0').slices.length,0);
  const single = distribute([{rank:1,address:'a',balanceSatoshis:'1'}], '1');
  assert.equal(single.slices.length,1);
  assert.equal(single.slices[0].fraction,1);
  assert.equal(single.slices[0].percent,'100.00');
});

test('rejects inconsistent supply instead of showing misleading percentages', () => {
  assert.throws(() => distribute([{rank:1,address:'a',balanceSatoshis:'2'}], '1'));
});

test('wealth donut pins rows and links the address readout above it', () => {
  const start = source.indexOf('function addressColor(');
  const end = source.indexOf('function bindWealthDonut(', start);
  const context = vm.createContext({
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;'),
    richlistAmount: value => String(value),
    addressLabel: () => '',
    compactHash: value => value
  });
  vm.runInContext(source.slice(start, end), context);
  const data = {
    totalSatoshis: '1000',
    items: [{ rank: 1, address: '4NBb2UqC1PjbTBe3vVQAYBammCFJ8PWgXQ', balanceSatoshis: '100' }],
    wealth: { top5: '100', top10: '200', top50: '300', top100: '400' }
  };
  const html = vm.runInContext('wealthDistributionHtml(' + JSON.stringify(data) + ')', context);
  assert.ok(html.indexOf('richlist-donut-selection') < html.indexOf('richlist-wealth-donut'));
  assert.ok(html.includes('<a class="richlist-donut-selection"'));
  assert.ok(html.includes('data-seg-label="4NBb2UqC1PjbTBe3vVQAYBammCFJ8PWgXQ"'));
  assert.ok(html.includes('data-seg-address="4NBb2UqC1PjbTBe3vVQAYBammCFJ8PWgXQ"'));
  assert.ok(html.includes('data-seg-ring="inner" data-seg-threshold="10"'));
  assert.ok(html.includes('Ranks 6–10'));
  assert.ok(html.includes('data-seg-label="Outside top 100"'));
  assert.ok(html.includes('data-hover-label="Top 10 — 200 42 (20.00%)"'));
  const bind = source.slice(source.indexOf('function bindWealthDonut('), source.indexOf('function richlistPercent('));
  const globalClick = source.slice(source.indexOf("document.addEventListener('click', async (event) => {"), source.indexOf('function addressPager'));
  assert.ok(source.includes('let clearRichlistPin = null;'));
  assert.ok(globalClick.includes("'a, button, input, select, textarea, tr, circle[data-seg-ring], [data-miner-slice], [data-peer-seg]'"));
  assert.ok(globalClick.includes('clearRichlistPin?.();'));
  assert.ok(globalClick.includes('clearMinersPin?.();'));
  assert.ok(globalClick.includes('clearPeerPin?.();'));
  assert.ok(bind.includes('clearRichlistPin = () => {'));
  assert.ok(bind.includes("seg.addEventListener('pointerenter'"));
  assert.ok(bind.includes("seg.addEventListener('pointerleave', (event) =>"));
  assert.ok(bind.includes("event.pointerType !== 'touch'"));
  assert.ok(bind.includes("seg.addEventListener('click'"));
  assert.ok(bind.includes('pinnedRestore'));
  assert.ok(bind.includes('    pinnedRestore = null;\n    clear();'));
  assert.ok(bind.includes('const selectRow = (row) => {'));
  assert.ok(bind.includes('pin(() => selectSegment(seg))'));
  assert.ok(bind.includes('pin(() => selectRow(row))'));
  assert.ok(bind.includes("row.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') selectRow(row); });"));
  assert.ok(bind.includes("row.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch' && !entersHead(event) && !preserveAddressLink()) restore(); });"));
  assert.ok(bind.includes("row.addEventListener('click', (event) => {"));
  assert.ok(bind.includes("event.target.closest?.('a, button, input, select, textarea')"));
  assert.ok(bind.includes('const seg = outerSegment(row);'));
  assert.ok(bind.includes('if (seg) selectSegment(seg);'));
  assert.ok(bind.includes("showLabel(row.dataset.hoverLabel || '', color)"));
  assert.ok(bind.includes('getComputedStyle(dot).color'));
  assert.ok(bind.includes("selection.style.setProperty('--donut-segment-color', color)"));
  assert.ok(bind.includes("selection.style.removeProperty('--donut-segment-color')"));
  assert.ok(bind.includes("seg.querySelector('title')?.textContent"));
  assert.ok(bind.includes("selection.textContent = '';"));
  assert.ok(bind.includes("selection.title = '';"));
  assert.ok(bind.includes("selection.removeAttribute('href')"));
  assert.ok(bind.includes("selection.setAttribute('href', '/address/' + encodeURIComponent(address))"));
  assert.ok(bind.includes("seg.dataset.segAddress || ''"));
  assert.ok(bind.includes("head?.addEventListener('pointerleave'"));
  assert.ok(bind.includes('const preserveAddressLink = () =>'));
  assert.ok(bind.includes("donut.addEventListener('pointerleave'"));
  assert.ok(bind.includes("section.addEventListener('pointerleave'"));
  assert.ok(bind.includes('selection.title = value;'));
  assert.ok(bind.includes('selection.hidden = true;'));
});

test('donut readout reserves one line without a scrollbar', async () => {
  const css = await fs.readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.richlist-donut-selection\s*\{[^}]*height: 1.5em;[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/s);
  assert.match(css, /\.richlist-donut-selection\[hidden\]\s*\{[^}]*display: block;[^}]*visibility: hidden;/s);
  assert.ok(css.includes('color: var(--donut-segment-color, var(--text));'));
  assert.match(css, /\.richlist-donut-selection\[href\]\s*\{[^}]*cursor: pointer;[^}]*text-decoration: none;/s);
  assert.match(css, /\.richlist-donut-selection:not\(\[href\]\):hover\s*\{[^}]*color: var\(--donut-segment-color, var\(--text\)\);[^}]*text-decoration: none;[^}]*cursor: default;/s);
});

test('wealth distribution fullscreen toggle supports Escape and route cleanup', async () => {
  const start = source.indexOf('function wealthDistributionHtml(');
  const end = source.indexOf('function richlistPercent(', start);
  const segment = source.slice(start, end);
  assert.ok(segment.includes('class="richlist-fullscreen-toggle"'));
  assert.ok(segment.includes('class="richlist-donut-head"'));
  assert.ok(segment.includes('aria-pressed="false"'));
  assert.ok(segment.includes("event.key === 'Escape'"));
  assert.ok(segment.includes("section.classList.toggle('is-fullscreen', open)"));
  assert.ok(segment.includes("document.body.classList.toggle('richlist-fullscreen-open', open)"));
  assert.ok(segment.includes('disposeRichlistFullscreen = () =>'));
  const route = source.slice(source.indexOf('async function route('));
  assert.ok(route.slice(0, 200).includes('disposeRichlistFullscreen?.();'));
  const css = await fs.readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.richlist-content \.richlist-distribution\.is-fullscreen\s*\{[^}]*position: fixed;[^}]*inset: 0;[^}]*z-index: 1000;[^}]*grid-template-areas:[^}]*max-height: none;[^}]*background: var\(--panel-solid\);/s);
  assert.match(css, /body\.richlist-fullscreen-open\s*\{[^}]*overflow: hidden;/s);
  assert.match(css, /\.richlist-fullscreen-toggle\s*\{[^}]*width: 20px;[^}]*height: 20px;[^}]*padding: 0;[^}]*border: 0;[^}]*opacity: \.35;/s);
  assert.match(css, /\.richlist-content \.richlist-distribution,\s*\.richlist-content \.richlist-distribution \.richlist-scroll\s*\{[^}]*scrollbar-width: none;[^}]*-ms-overflow-style: none;/s);
  assert.ok(css.includes('.richlist-content .richlist-distribution::-webkit-scrollbar'));
  assert.match(css, /@media \(max-width: 700px\)\s*\{\s*\.richlist-content \.richlist-distribution\.is-fullscreen\s*\{[^}]*grid-template-areas: "head" "donut" "table";/s);
});

test('wealth donut follows touch drag without turning it into a click', async () => {
  const bind = source.slice(source.indexOf('function bindWealthDonut('), source.indexOf('function richlistPercent('));
  assert.ok(bind.includes("donut.addEventListener('pointerdown'"));
  assert.ok(bind.includes("donut.addEventListener('pointermove'"));
  assert.ok(bind.includes('document.elementFromPoint(event.clientX, event.clientY)'));
  assert.ok(bind.includes('suppressTouchClick'));
  assert.ok(bind.includes('event.stopPropagation()'));
  const css = await fs.readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.richlist-content \.richlist-distribution\.is-fullscreen \.richlist-wealth-donut\s*\{[^}]*touch-action: none;/s);
});
