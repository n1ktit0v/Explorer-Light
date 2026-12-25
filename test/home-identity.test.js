import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('home miner addresses share block hash identity markup and styles', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes('<code class="tape-hash tape-miner"><a href="/address/'));
  const minerRule = css.match(/\.tape-miner\s*\{([^}]*)\}/s)?.[1] || '';
  assert.ok(minerRule);
  assert.ok(!/(?:font-family|font-size|font-weight|color)\s*:/.test(minerRule));
  assert.ok(css.includes('.chain-tape-row > .tape-miner { display: block; }'));
});

test('home miner addresses stay on one line without truncation', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.chain-tape-row > \.tape-miner\.tape-hash\s*\{[^}]*overflow: visible;[^}]*text-overflow: clip;[^}]*white-space: nowrap;[^}]*overflow-wrap: normal;/s);
});

test('home and blocks address columns fit the full miner address on desktop', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const row = ':is(body[data-page="home"], body[data-page="blocks"]) .chain-tape-row';
  assert.ok(css.includes(row + ' { grid-template-columns: 50px 110px 84px 62px 94px auto max-content 50px; }'));
  assert.ok(css.includes(row + ' { grid-template-columns: 46px 100px 76px 56px 84px auto max-content 44px; }'));
  assert.ok(css.includes(row + ' { grid-template-columns: 42px 92px 70px 50px 76px auto max-content 42px; gap: 6px; }'));
  assert.ok(!css.includes('calc(215px + 2ch)'));
  assert.ok(!css.includes('calc(170px + 2ch)'));
  assert.ok(!css.includes('calc(150px + 2ch)'));
});

test('home and blocks mobile addresses stay on one line without truncation', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 700px)'));
  const row = ':is(body[data-page="home"], body[data-page="blocks"]) .chain-tape-row';
  assert.ok(mobile.includes(row + ' {'));
  assert.ok(mobile.includes('grid-template-columns: 30px 72px 66px 42px 52px max-content 48px;'));
  assert.ok(mobile.includes('width: max-content;'));
  assert.ok(mobile.includes('min-width: max(540px, 100%);'));
  assert.ok(mobile.includes(row + ' > .tape-miner.tape-hash {'));
  assert.match(mobile, /\.tape-miner\.tape-hash\s*\{[^}]*overflow: visible;[^}]*text-overflow: clip;[^}]*white-space: nowrap;[^}]*overflow-wrap: normal;/s);
});
