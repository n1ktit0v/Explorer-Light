import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const NOW = 2_000_000_000;

async function timeContext() {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function timeAgo(');
  const end = source.indexOf('function isoTime', start);
  const context = vm.createContext({
    Date: { now: () => NOW * 1000 },
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  });
  vm.runInContext(source.slice(start, end), context);
  return context;
}

test('timeAgo keeps full desktop text and adds compact mobile units', async () => {
  const context = await timeContext();
  const ago = (seconds, compact = false) => vm.runInContext(`timeAgo(${NOW - seconds}, ${compact})`, context);
  assert.equal(ago(30), '30 seconds');
  assert.equal(ago(30, true), '30s');
  assert.equal(ago(60), '1 minute');
  assert.equal(ago(60, true), '1m');
  assert.equal(ago(3600), '1 hour');
  assert.equal(ago(3600, true), '1h');
  assert.equal(ago(86400), '1 day');
  assert.equal(ago(86400, true), '1d');
  assert.equal(ago(40 * 86400), '1 month 10 days');
  assert.equal(ago(40 * 86400, true), '1mo 10d');
  assert.equal(ago(400 * 86400), '1 year 1 month 10 days');
  assert.equal(ago(400 * 86400, true), '1y 1mo 10d');
});

test('timeAgoHtml provides responsive full and short values', async () => {
  const context = await timeContext();
  const html = vm.runInContext(`timeAgoHtml(${NOW - 3600})`, context);
  assert.ok(html.includes('class="age-value-full"'));
  assert.ok(html.includes('1 hour'));
  assert.ok(html.includes('class="age-value-short"'));
  assert.ok(html.includes('title="1 hour"'));
  assert.ok(html.includes('>1h</span>'));
});

test('transactions movement and richlist use responsive age values on mobile', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes('timeAgoHtml(tx.blockTime)'));
  assert.ok(app.includes('timeAgoHtml(tx.time)'));
  assert.ok(app.includes('timeAgoHtml(item.lastActive)'));
  assert.ok(css.includes('.age-value-short { display: none; }'));
  assert.ok(css.includes('@media (max-width: 640px)'));
  assert.ok(css.includes('.age-value-full { display: none; }'));
  assert.ok(css.includes('.age-value-short { display: inline; }'));
});
