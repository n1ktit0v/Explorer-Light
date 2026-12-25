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
