import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

test('peer donut and version rows pin selections and clear on blank clicks', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('function bindPeerChart()');
  const end = app.indexOf('async function renderRichlist()', start);
  assert.ok(start >= 0 && end > start);
  const bind = app.slice(start, end);
  assert.ok(app.includes("'<aside class=\"peer-chart-col\">' + donut + '<div class=\"peer-chart-selection\" aria-live=\"polite\" hidden></div></aside>"));
  assert.ok(app.includes('<text x="80" y="77" text-anchor="middle" class="peer-chart-total">'));
  assert.ok(app.includes('<text x="80" y="95" text-anchor="middle" class="peer-chart-sub">known peers</text>'));
  assert.ok(app.includes('data-peer-version='));
  assert.ok(bind.includes("segment.addEventListener('pointerenter'"));
  assert.ok(bind.includes("segment.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });"));
  assert.ok(bind.includes("segment.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') restore(); });"));
  assert.ok(bind.includes("segment.addEventListener('click'"));
  assert.ok(bind.includes('pinnedIndex'));
  assert.ok(app.includes('let clearPeerPin = null;'));
  assert.ok(bind.includes('clearPeerPin = () => {'));
  assert.ok(bind.includes('    pinnedIndex = null;\n    clear();'));
  assert.ok(bind.includes('segment.dataset.peerVersion'));
  assert.ok(bind.includes('selection.hidden = !version'));
  assert.ok(bind.includes("selection.classList.remove('is-current', 'is-outdated')"));
  assert.ok(bind.includes("versionAtLeast(version, 0, 13, 0) ? 'is-current' : 'is-outdated'"));
  assert.ok(bind.includes("head.addEventListener('pointerenter'"));
  assert.ok(bind.includes("head.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') select(index); });"));
  assert.ok(bind.includes("head.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') restore(); });"));
  assert.ok(bind.includes("head.addEventListener('click'"));
  assert.ok(bind.includes("event.target.closest?.('a, button, input, select, textarea')"));
  assert.ok(css.includes('.peer-chart-selection { height: 1.5em; margin: .75rem 0 0;'));
  assert.ok(css.includes('.peer-chart-selection[hidden] { display: block; visibility: hidden; }'));
  assert.ok(css.includes('.peer-chart-selection.is-current { color: #4ade80; }'));
  assert.ok(css.includes('.peer-chart-selection.is-outdated { color: #ff7a59; }'));
});


test('offline peer rows show last seen without addnode while live rows keep connection actions', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('function peerConnectionHtml(peer)');
  const end = app.indexOf('async function renderNetworkHealth()', start);
  const context = vm.createContext({
    esc: value => String(value),
    copyButton: (value, label) => '<button data-command="' + value + '">' + label + '</button>',
    offlinePeer: { address: '5.6.7.8:4242', offline: true, lastSeen: 1700000000000 },
    liveOutbound: { address: '1.2.3.4:4242', offline: false, inbound: false },
    liveInbound: { address: '9.8.7.6:4242', offline: false, inbound: true }
  });
  vm.runInContext(app.slice(start, end), context);

  const offline = vm.runInContext('peerConnectionHtml(offlinePeer)', context);
  assert.match(offline, /Offline/);
  assert.match(offline, /last seen/);
  assert.doesNotMatch(offline, /addnode|<button/);
  const outbound = vm.runInContext('peerConnectionHtml(liveOutbound)', context);
  assert.match(outbound, /Outbound/);
  assert.match(outbound, /addnode=1\.2\.3\.4:4242/);
  const inbound = vm.runInContext('peerConnectionHtml(liveInbound)', context);
  assert.match(inbound, /Inbound/);
  assert.doesNotMatch(inbound, /addnode|<button/);

  const renderStart = app.indexOf('async function renderNetworkHealth()');
  const renderEnd = app.indexOf('async function renderMovements()', renderStart);
  const render = app.slice(renderStart, renderEnd);
  assert.ok(render.includes('const offlineCount = peers.filter(peer => peer.offline).length;'));
  assert.ok(render.includes("peer.offline ? ' peer-offline' : ''"));
  assert.ok(render.includes('offline peers shown for 12 hours'));
  assert.ok(css.includes('.peer-tools-row.peer-offline'));
  assert.ok(css.includes('.peer-offline-label'));
});


test('peer update note is outside and below the peer panel border', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('async function renderNetworkHealth()');
  const end = app.indexOf('async function renderMovements()', start);
  const render = app.slice(start, end);
  const note = '<p class="network-note">Updated ';
  assert.equal([...render.matchAll(/<p class="network-note">Updated /g)].length, 1);
  assert.ok(render.includes("})() + '</section>' +\n    '<p class=\"network-note\">Updated "));
  assert.ok(render.indexOf(note) > render.indexOf('peer-snapshot-grid'));
  assert.ok(render.includes('esc(new Date(snapshot.asOf).toLocaleString())'));
  assert.ok(render.includes('Copy an addnode command for your own node.'));
  assert.ok(css.includes('.network-note { font-size: 12px; color: var(--muted); }'));
  assert.ok(css.includes('.peer-panel + .network-note { margin-bottom: 0; }'));
});


test('network range nav has no extra space before the charts', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('async function renderNetworkHealth()');
  const end = app.indexOf('async function renderMovements()', start);
  const render = app.slice(start, end);
  const navIndex = render.indexOf('<nav class="rail-pagination network-range-nav">');
  const gridIndex = render.indexOf('<div class="network-chart-grid">');
  assert.ok(navIndex >= 0 && gridIndex > navIndex);
  assert.ok(css.includes('.network-range-nav {\n  min-height: 0;'));
  assert.ok(css.includes('.network-range-nav + .network-chart-grid { margin-top: 0; }'));
});


test('observations note uses the same top spacing as the peer update note', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('async function renderNetworkHealth()');
  const end = app.indexOf('async function renderMovements()', start);
  const render = app.slice(start, end);
  assert.equal([...render.matchAll(/<p class="network-note">/g)].length, 2);
  assert.ok(css.includes('.network-chart-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin: 24px 0 0; }'));
  assert.ok(css.includes('#app {\n  gap: 0;'));
  assert.ok(css.includes('.network-note { font-size: 12px; color: var(--muted); }'));
});


test('network peers API and background refresh use the remembered snapshot', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const routeStart = server.indexOf("if (path === '/api/v1/network/peers')");
  const routeEnd = server.indexOf("if (path === '/api/v1/market-price')", routeStart);
  const route = server.slice(routeStart, routeEnd);
  assert.ok(route.includes('const snapshot = await peerSnapshotWithMemory();'));
  assert.ok(route.includes('Offline peers remain visible for 12 hours.'));
  assert.ok(server.includes('function refreshPeerIps() {\n  return peerSnapshotWithMemory().catch(error => {'));
});
