import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('peer donut hovers and clicks show a color-coded version below the chart', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('function bindPeerChart()');
  const end = app.indexOf('async function renderRichlist()', start);
  assert.ok(start >= 0 && end > start);
  const bind = app.slice(start, end);
  assert.ok(app.includes("'<aside class=\"peer-chart-col\">' + donut + '<div class=\"peer-chart-selection\" aria-live=\"polite\" hidden></div></aside>"));
  assert.ok(app.includes('data-peer-version='));
  assert.ok(bind.includes("segment.addEventListener('pointerenter'"));
  assert.ok(bind.includes("segment.addEventListener('pointerleave', restore)"));
  assert.ok(bind.includes("segment.addEventListener('click'"));
  assert.ok(bind.includes('pinnedIndex'));
  assert.ok(bind.includes('segment.dataset.peerVersion'));
  assert.ok(bind.includes('selection.hidden = !version'));
  assert.ok(bind.includes("selection.classList.remove('is-current', 'is-outdated')"));
  assert.ok(bind.includes("versionAtLeast(version, 0, 13, 0) ? 'is-current' : 'is-outdated'"));
  assert.ok(bind.includes("head.addEventListener('pointerenter'"));
  assert.ok(css.includes('.peer-chart-selection { height: 1.5em; margin: .75rem 0 0;'));
  assert.ok(css.includes('.peer-chart-selection[hidden] { display: block; visibility: hidden; }'));
  assert.ok(css.includes('.peer-chart-selection.is-current { color: #4ade80; }'));
  assert.ok(css.includes('.peer-chart-selection.is-outdated { color: #ff7a59; }'));
});
