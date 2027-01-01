import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';


test('network map defaults to the peers view when no view param is present', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes("const view = 'peers';"));
});


test('network map pins counter-scale against map zoom', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(app.includes('const screenPinScale = Math.min(1.7, 1 + (mapView.scale - 1) * 0.1)'));
  assert.ok(app.includes("pinsElement.style.setProperty('--network-pin-scale'"));
  assert.ok(app.includes("pinsElement.style.setProperty('--network-pin-hover-scale'"));
  assert.ok(css.includes('scale(var(--network-pin-scale, 1))'));
  assert.ok(css.includes('scale(var(--network-pin-hover-scale, 1.16))'));
});

import vm from 'node:vm';
test('map search combines status, country and case-insensitive node fields', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const context = vm.createContext({});
  vm.runInContext(app.slice(app.indexOf('function networkMapHasGeo('), app.indexOf('function networkMapFilterLabel(')), context);
  const rows = [
    { service: '1.2.3.4:1234', status: 'online', geo: { latitude: 37, longitude: -122, city: 'San Jose', country: 'United States', countryCode: 'US', isp: 'Example Hosting' } },
    { service: '5.6.7.8:1234', status: 'offline', geo: null },
    { service: '9.9.9.9:1234', status: 'online', geo: { latitude: null, longitude: null } }
  ];
  assert.equal(context.networkMapSearch(rows, 'online', 'HOSTING', 'US').length, 1);
  assert.equal(context.networkMapSearch(rows, 'offline', '', 'US').length, 0);
  assert.equal(context.networkMapSearch(rows, 'unlocated', '', '').length, 2);
  assert.equal(context.networkMapSearch(rows, 'all', '5.6.7.8', '').length, 1);
  assert.equal(context.networkMapSearch(rows, 'all', 'missing', '').length, 0);
  assert.equal(context.networkMapHasGeo({ geo: { latitude: 91, longitude: 0 } }), false);
  assert.equal(context.networkMapHasGeo({ geo: { latitude: 0, longitude: 0 } }), true);
});

test('map camera tour selects geographically distinct stops and stays within bounds', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const context = vm.createContext({});
  vm.runInContext(app.slice(app.indexOf('function networkMapPinPosition('), app.indexOf('function networkMapLocationLabel(')), context);
  vm.runInContext(app.slice(app.indexOf('function networkMapTourStops('), app.indexOf('async function renderNetworkMap(')), context);
  const clusters = [
    { latitude: 40, longitude: -74, nodes: Array(10) },
    { latitude: 41, longitude: -73, nodes: Array(4) },
    { latitude: 35, longitude: 139, nodes: Array(6) }
  ];
  const stops = context.networkMapTourStops(clusters);
  assert.equal(stops.length, 4);
  assert.equal(stops[0], clusters[0]);
  assert.equal(stops[1], null);
  assert.equal(stops[2], clusters[2]);
  for (const cluster of [...clusters, { latitude: 89, longitude: -179 }]) {
    const pose = context.networkMapTourPose(cluster, 1000, 500);
    assert.ok(pose.x <= 0 && pose.x >= 1000 * (1 - pose.scale));
    assert.ok(pose.y <= 0 && pose.y >= 500 * (1 - pose.scale));
  }
  assert.ok(!app.includes('id="map-directory-list"'));
  assert.ok(app.includes("window.matchMedia('(prefers-reduced-motion: reduce)')"));
});

test('detailed basemap is a local vector asset with borders, lakes and zoom labels', async () => {
  const svg = await readFile(new URL('../public/world-map.svg', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(svg.includes('viewBox="0 0 3600 1800"'));
  assert.ok(svg.includes('class="map-land"'));
  assert.ok(svg.includes('class="map-lakes"'));
  assert.ok(svg.includes('class="map-country-labels"'));
  assert.ok((svg.match(/<path /g) || []).length > 300);
  assert.ok(!/<script|<foreignObject|\son\w+=|href=/i.test(svg));
  assert.ok(server.includes("['/world-map.svg', ['world-map.svg', 'image/svg+xml']]"));
  assert.ok(app.includes("canvas.classList.toggle('map-detail-zoom'"));
});

test('polar azimuthal equidistant basemap (vector SVG, north pole) is served no-store and used with matching pin projection', async () => {
  const svg = await readFile(new URL('../public/world-map-azimuthal.svg', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(svg.includes('viewBox="0 0 3600 3600"'));
  assert.ok(svg.includes('class="map-land"'));
  assert.ok(svg.includes('map-ocean-disk'));
  assert.ok(svg.includes('class="map-ocean-disk" cx="1800" cy="1800" r="1798" fill="#005080"'));
  assert.ok(svg.includes('<path fill="#00283f" stroke="#7ce0d0"'));
  assert.ok(svg.includes('class="map-borders"'));
  assert.ok((svg.match(/<path /g) || []).length >= 600);
  assert.ok(svg.includes('class="map-pole"'));
  assert.ok(svg.includes('class="map-graticule"'));
  assert.ok(svg.includes('class="map-equator" cx="1800" cy="1800" r="900'));
  assert.ok((svg.match(/class="map-tropic"/g) || []).length === 2);
  assert.ok((svg.match(/class="map-polar-circle"/g) || []).length === 2);
  assert.ok(svg.includes('stroke-dasharray="16 12 4 12"'));
  assert.ok(svg.includes('class="map-sectors"'));
  assert.ok((svg.match(/<line /g) || []).length === 24);
  assert.ok(svg.includes('TROPIC OF CANCER · 23.5°N') && svg.includes('EQUATOR · 0°') && svg.includes('TROPIC OF CAPRICORN · 23.5°S') && svg.includes('ARCTIC CIRCLE · 60°N') && svg.includes('ANTARCTIC CIRCLE · 60°S'));
  assert.ok(svg.includes('font-style="italic" font-weight="300"'));
  assert.ok((svg.match(/map-degree-labels[\s\S]*?<\/g>/)[0].match(/<text /g) || []).length === 24);
  assert.ok(/x="1800\.0" y="3550\.0"[^>]*>0°</.test(svg));
  assert.ok(svg.indexOf('class="map-land"') < svg.indexOf('class="map-graticule"') && svg.indexOf('class="map-borders"') < svg.indexOf('class="map-sectors"'));
  assert.ok(/<g class="map-pole"[^>]*><polygon points="[^"]+" fill="#7ce0d0"/.test(svg));
  assert.ok(svg.includes('stroke-dasharray="16 12"'));
  assert.ok(svg.includes('fill="#7ce0d0" stroke="#005080"'));
  assert.ok(svg.includes('class="map-text-labels"'));
  assert.ok((svg.match(/<text /g) || []).length + (svg.match(/<image /g) || []).length > 80);
  assert.ok(/<text class="map-text map-text-major"[^>]*>Russia<\/text>/.test(svg));
  assert.ok(css.includes('font-size: calc(46px * var(--map-text-scale, 1))'));
  assert.ok(app.includes("canvas.style.setProperty('--map-text-scale', (1 / mapView.scale).toFixed(4))"));
  assert.ok(css.includes('.map-close-zoom .network-map-base .map-text:not(.map-text-extra) { opacity: .45; }'));
  assert.ok(!app.includes('network-map-labels'));
  assert.ok(css.includes('.network-map-vector .map-borders path'));
  assert.ok((css.match(/\.network-map-vector \.map-ocean-disk \{ fill: #005080; \}/g) || []).length === 2);
  assert.ok(css.includes('.network-map-vector .map-land path { fill: #00283f; stroke: #7ce0d0;'));
  assert.ok((svg.match(/<path /g) || []).length > 300);
  assert.ok(!/<script|<foreignObject|\son\w+=/i.test(svg));
  assert.ok(!/href="(?!#)/i.test(svg));
  assert.ok((svg.match(/<textPath href="#arc-/g) || []).length === 5);
  assert.ok(svg.includes('ANTARCTIC CIRCLE · 60°S'));
  assert.ok(app.includes('map-text-active') && app.includes('activeCountryIso'));
  assert.ok(/data-iso="[A-Z]{2}"/.test(svg));
  assert.ok(server.includes("url.pathname === '/api/map-svg'"));
  assert.ok(server.includes("sendFile(req, res, 'world-map-azimuthal.svg', 'image/svg+xml', 'no-store')"));
  assert.ok(server.includes("['/world-map-azimuthal.svg', ['world-map-azimuthal.svg', 'image/svg+xml', 'no-cache']]"));
  assert.ok(server.includes("['/map-labels.json', ['map-labels.json', 'application/json', 'no-cache']]"));
  assert.ok(app.includes('<div id="network-map-base" class="network-map-base" aria-hidden="true"></div>'));
  assert.ok(app.includes("fetch('/api/map-svg')"));
  assert.ok(app.includes('18'));
  assert.ok(!/^\.network-map-stage \{[^}]*will-change/m.test(css));
  assert.ok(css.includes('.network-map-canvas.is-animating .network-map-stage'));
  assert.ok(css.includes('.network-map-canvas.is-animating .map-text'));
  assert.ok(app.includes("id=\"network-map-pin-labels\""));
  assert.ok(app.includes('data-pin-left'));
  assert.ok(css.includes('.network-map-pin-labels {'));
  assert.ok(css.includes('.network-pin-city {'));
  assert.ok(app.includes("if (finePointer) {"));
  assert.ok(app.includes('pinchState'));
  assert.ok(app.includes('map-fullscreen'));
  assert.ok(app.includes('map-zoom-level'));
  assert.ok(app.includes('map-reset-view'));
  assert.ok(!css.includes('.map-tour-controls span { display: none; }'));
  assert.ok(app.includes('18'));
  assert.ok(app.includes('void stage.offsetWidth'));
  assert.ok(css.includes('.network-map-base svg {'));
  assert.ok(css.includes('width: min(100%, calc((100vh - 280px) * 1.265));'));
  assert.ok(!app.includes("fetch('/map-labels.json')"));
  assert.ok(app.includes('const c = Math.max(0, Math.PI / 2 - phi);'));
  assert.ok(app.includes('(1800 + k * Math.cos(phi) * Math.sin(lambda) * (1800 / Math.PI)) / 3600'));
  assert.ok(app.includes('(1800 + k * Math.cos(phi) * Math.cos(lambda) * (1800 / Math.PI)) / 3600'));
  assert.ok(!app.includes('upload.wikimedia.org'));
  assert.ok(!app.includes('network-map-hero'));
  assert.ok(!app.includes('network-map-hint'));
  assert.ok(app.includes('<span id="map-zoom-level" class="map-zoom-level">1.0×</span>'));
  assert.ok(app.includes('zoomBadge.textContent = mapView.scale.toFixed(1)'));
  assert.ok(/\.map-zoom-level \{[^}]*background: var\(--panel-solid\);/.test(css));
  assert.ok(css.includes('.map-tour-controls { position: absolute; left: 20px; bottom: 18px; z-index: 10; display: flex; align-items: center; gap: 14px; max-width: calc(100% - 40px); padding: 10px 14px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--panel-solid);'));
  assert.ok(css.includes('.network-map-workspace .network-map-panel { min-width: 0; margin: 0; background: var(--panel-solid); border-color: var(--line); }'));
  assert.ok(/\.network-map-controls button \{[^}]*background: var\(--panel-solid\);/.test(css));
  assert.ok(/\.network-map-detail \{[^}]*background: var\(--panel-solid\);/.test(css));
  assert.ok(!/\.network-map-detail \{[^}]*rgba\(5, 13, 8/.test(css));
  assert.ok(!css.includes('.network-map-hint'));
  assert.ok(!app.includes("'No location'"));
  assert.ok(css.includes('grid-template-columns: repeat(4, minmax(0, 1fr));'));
  assert.ok(css.includes('background: var(--panel-solid);'));
  assert.ok(/\.network-map-stats \{[^}]*border-radius: 18px/.test(css));
  assert.ok(/\.network-map-canvas \{[^}]*linear-gradient\(180deg, var\(--ink-soft\), var\(--ink\)\)/.test(css));
  assert.ok(/\.network-map-canvas \{\s*position: relative;\s*aspect-ratio: 1 \/ 1/.test(css));
});


test('known-misplaced IPs have manual geo overrides (24.52.248.239 -> Chatham, CA)', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes("['24.52.248.0/24'"));
  assert.ok(server.includes("countryCode: 'CA'"));
  assert.ok(server.includes("city: 'Chatham'"));
  assert.ok(server.includes('geoOverrideFor(ip)'));
});


test('server injects build version (git HEAD short hash) into footer and asset ?v= at render time', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('function resolveBuildVersion()'));
  assert.ok(server.includes("git rev-parse --short HEAD"));
  assert.ok(server.includes("'$1v-' + BUILD_VERSION + '</small>'"));
  assert.ok(server.includes("'?v=' + BUILD_VERSION + '$1'"));
});


test('network difficulty chart renders solid PoW red and PoS green series', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes("function networkTrendChart(items, field, title, format, secondField)"));
  assert.ok(app.includes("'posDifficulty'"));
  assert.ok(app.includes('network-chart-line-pow'));
  assert.ok(app.includes('network-chart-line-pos'));
  const powRule = css.match(/\.network-chart \.network-chart-line\.network-chart-line-pow\s*\{([^}]*)\}/s)?.[1] || '';
  const posRule = css.match(/\.network-chart \.network-chart-line\.network-chart-line-pos\s*\{([^}]*)\}/s)?.[1] || '';
  assert.ok(app.includes("const strokeColors = ['#ff7a59'"));
  assert.ok(app.includes("stroke: '#4ade80'"));
  assert.ok(powRule.includes('stroke: #ff7a59'));
  assert.ok(posRule.includes('stroke: #4ade80'));
  assert.ok(!powRule.includes('stroke-dasharray'));
  assert.ok(!posRule.includes('stroke-dasharray'));
});


test('map keeps offline peers for 12h (peer memory) and dims offline pins', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(server.includes('const PEER_MEMORY_MS = 12 * 60 * 60 * 1000;'));
  assert.ok(server.includes('mergeRememberedPeers(livePeers)'));
  assert.ok(server.includes("status: peer.offline ? 'offline' : mapNodeStatus(peer, 'peers')"));
  assert.ok(css.includes('.network-pin.status-offline { --pin-color: #94a3b8; opacity: .45; }'));
});

test('map fullscreen is available on coarse pointers and has a cleaned-up fallback', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(!css.includes('@media (pointer: coarse) { #map-fullscreen { display: none; } }'));
  assert.ok(app.includes('setMapFallbackFullscreen(true)'));
  assert.ok(app.includes("event.key === 'Escape' && mapWorkspace?.classList.contains('is-fullscreen')"));
  assert.ok(app.includes('disposeMapFullscreen = () =>'));
  assert.ok(app.includes('disposeMapFullscreen?.();'));
  assert.match(css, /body\.map-fullscreen-open\s*\{[^}]*overflow: hidden;/s);
  assert.match(css, /\.network-map-workspace\.is-fullscreen\s*\{[^}]*position: fixed;[^}]*inset: 0;[^}]*z-index: 1000;/s);
});

test('desktop map controls use side rails without changing the mobile overlay', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const leftRailStart = app.indexOf('<div class="network-map-rail network-map-rail-left"');
  const canvasStart = app.indexOf('<div id="network-map-canvas"');
  const rightRailStart = app.indexOf('<div class="network-map-rail network-map-rail-right"');
  const canvasMarkup = app.slice(canvasStart, rightRailStart);
  const leftRailMarkup = app.slice(leftRailStart, canvasStart);
  const rightRailMarkup = app.slice(rightRailStart, app.indexOf('  const canvas =', rightRailStart));
  assert.ok(canvasStart > leftRailStart);
  assert.ok(rightRailStart > canvasStart);
  assert.ok(leftRailMarkup.includes('id="map-zoom-level"'));
  assert.ok(!leftRailMarkup.includes('id="map-fullscreen"'));
  assert.ok(rightRailMarkup.includes('id="map-fullscreen"'));
  assert.ok(!rightRailMarkup.includes('id="map-zoom-level"'));
  for (const control of ['map-fullscreen', 'map-tour-toggle', 'map-zoom-level', 'map-reset-view', 'data-map-zoom="in"', 'data-map-zoom="out"']) {
    assert.ok(!canvasMarkup.includes(control), control + ' must be outside the canvas markup');
  }
  assert.ok(canvasMarkup.includes('id="network-map-detail"'));
  assert.match(css, /\.network-map-rail\s*\{[^}]*display: contents;/s);
  assert.match(css, /@media \(min-width: 721px\) and \(pointer: fine\)[\s\S]*?\.network-map-layout\s*\{[^}]*grid-template-columns: auto minmax\(0, 1fr\) auto;/s);
  assert.ok(css.includes('max-width: calc((100vh - 280px) * 1.265 + 272px);'));
  assert.ok(css.includes('max-width: calc(100vh + 272px);'));
  assert.ok(css.includes('max-width: calc((100vh - 90px) + 272px);'));
  assert.match(css, /\.network-map-rail-left \.map-zoom-level\s*\{[^}]*align-self: flex-end;[^}]*width: auto;[^}]*min-width: 48px;[^}]*padding-inline: 2px;/s);
  assert.match(css, /\.map-zoom-level \{[^}]*border: 1px solid var\(--line\);/);
  assert.match(css, /\.network-map-rail-right \.network-map-controls\.network-map-fullscreen-controls\s*\{[^}]*justify-items: start;/s);
  assert.match(css, /\.network-map-rail\s*\{[^}]*align-self: stretch;/s);
  assert.match(css, /\.network-map-rail-left \.map-tour-controls\s*\{[^}]*position: absolute;[^}]*bottom: 14px;/s);
  assert.match(css, /\.network-map-rail-right \.network-map-controls button\.map-reset-view\s*\{[^}]*position: absolute;[^}]*bottom: 14px;/s);
  assert.match(css, /@media \(min-width: 721px\) and \(pointer: fine\)[\s\S]*?\.network-map-rail \.network-map-controls,[\s\S]*?position: static;/s);
  assert.match(css, /@media \(max-width: 720px\), \(pointer: coarse\)[\s\S]*?\.network-map-rail-right \.network-map-zoom-controls\s*\{[^}]*display: contents;/s);
  assert.match(css, /@media \(max-width: 720px\), \(pointer: coarse\)[\s\S]*?\[data-map-zoom="in"\]\s*\{[^}]*top: 50px;/s);
  assert.match(css, /@media \(max-width: 720px\), \(pointer: coarse\)[\s\S]*?\[data-map-zoom="out"\]\s*\{[^}]*top: 90px;/s);
  assert.match(css, /@media \(min-width: 721px\) and \(pointer: coarse\)[\s\S]*?\[data-map-zoom="in"\]\s*\{[^}]*top: 56px;/s);
});

test('tour location is a top-center canvas overlay visible only while touring', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const leftRailStart = app.indexOf('<div class="network-map-rail network-map-rail-left"');
  const canvasStart = app.indexOf('<div id="network-map-canvas"');
  const rightRailStart = app.indexOf('<div class="network-map-rail network-map-rail-right"');
  const leftRailMarkup = app.slice(leftRailStart, canvasStart);
  const canvasMarkup = app.slice(canvasStart, rightRailStart);
  assert.ok(!leftRailMarkup.includes('id="map-tour-location"'));
  assert.ok(canvasMarkup.includes('<span id="map-tour-location" class="map-tour-location" role="status" aria-live="polite" hidden>'));
  assert.ok(app.includes('tourLocation.hidden = !touring;'));
  assert.match(css, /\.map-tour-location\s*\{[^}]*position: absolute;[^}]*top: 14px;[^}]*left: 50%;[^}]*transform: translateX\(-50%\);[^}]*pointer-events: none;/s);
  assert.match(css, /\.map-tour-location\[hidden\]\s*\{[^}]*display: none;/s);
  assert.match(css, /@media \(max-width: 720px\), \(pointer: coarse\)\s*\{\s*\.map-tour-location\s*\{[^}]*top: 50px;/s);
});

test('tour and reset buttons share the same visual treatment', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.map-reset-view,\s*#map-tour-toggle\s*\{[^}]*border: 1px solid var\(--line-strong\);[^}]*background: var\(--panel-solid\);[^}]*font: 800 11px\/1 var\(--mono\);[^}]*box-shadow: 0 8px 24px rgba\(0, 0, 0, \.24\);/s);
  assert.match(css, /\.map-tour-controls\s*\{[^}]*padding: 0;[^}]*border: 0;[^}]*background: transparent;[^}]*box-shadow: none;/s);
  assert.match(css, /#map-tour-toggle\s*\{[^}]*min-width: 75px;[^}]*height: 36px;[^}]*padding: 1px 9px;/s);
  assert.match(css, /\.network-map-rail-left \.map-tour-controls\s*\{[^}]*left: auto;[^}]*width: 88px;[^}]*padding: 0;/s);
  assert.match(css, /\.network-map-rail-left \.map-tour-controls #map-tour-toggle\s*\{[^}]*width: 100%;[^}]*padding-inline: 6px;/s);
  assert.match(css, /@media \(max-width: 720px\)\s*\{\s*#map-tour-toggle\s*\{[^}]*height: 34px;/s);
});

test('map detail allows text selection while the canvas stays non-selectable', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const detail = css.match(/\.network-map-detail\s*\{([^}]+)\}/);
  const canvas = css.match(/\.network-map-canvas\s*\{([^}]+)\}/);
  assert.ok(detail);
  assert.ok(canvas);
  assert.match(detail[1], /user-select:\s*text/);
  assert.match(detail[1], /cursor:\s*text/);
  assert.match(canvas[1], /user-select:\s*none/);
  assert.ok(app.includes("if (event.target.closest('.network-pin, .network-map-controls, .network-map-detail,"));
});
