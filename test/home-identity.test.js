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

test('home miner addresses wrap instead of being truncated', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.chain-tape-row > \.tape-miner\.tape-hash\s*\{[^}]*overflow: visible;[^}]*text-overflow: clip;[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/s);
});

test('home address column expands two characters to the left on desktop', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes('calc(215px + 2ch)'));
  assert.ok(css.includes('calc(170px + 2ch)'));
  assert.ok(css.includes('calc(150px + 2ch)'));
});

test('home mobile addresses stay on one line without truncation', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /body\[data-page="home"\] \.chain-tape-row\s*\{[^}]*grid-template-columns: 30px 72px 66px 42px 52px max-content 48px;[^}]*width: max-content;[^}]*min-width: max\(540px, 100%\);/s);
  assert.match(css, /body\[data-page="home"\] \.chain-tape-row > \.tape-miner\.tape-hash\s*\{[^}]*overflow: visible;[^}]*text-overflow: clip;[^}]*white-space: nowrap;[^}]*overflow-wrap: normal;/s);
});
