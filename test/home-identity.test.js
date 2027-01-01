import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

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

test('home and blocks evenly space desktop columns around the consensus badge', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const hash = app.indexOf('\'<code class="tape-hash"><a href="/block/\'');
  const badge = app.indexOf('\'<a class="tape-consensus tape-\'', hash);
  const miner = app.indexOf('(block.miner ? \'<code class="tape-hash tape-miner">', hash);
  assert.ok(hash >= 0 && badge > hash && miner > badge);
  const row = ':is(body[data-page="home"], body[data-page="blocks"]) .chain-tape-row';
  assert.ok(css.includes(row + ' { grid-template-columns: 50px 110px 84px 62px 94px minmax(0, max-content) max-content max-content; justify-content: space-between; }'));
  assert.ok(css.includes(row + ' { grid-template-columns: 46px 100px 76px 56px 84px minmax(0, max-content) max-content max-content; justify-content: space-between; }'));
  assert.ok(css.includes(row + ' { grid-template-columns: 42px 92px 70px 50px 76px minmax(0, max-content) max-content max-content; gap: 6px; justify-content: space-between; }'));
  assert.ok(css.includes(row + ' > .tape-hash:not(.tape-miner) {\n    display: block;\n  }'));
  assert.ok(css.includes(row + ' > .tape-hash:not(.tape-miner) > a {'));
  assert.ok(css.includes('text-overflow: ellipsis;'));
  assert.ok(!css.includes('calc(215px + 2ch)'));
  assert.ok(!css.includes('calc(170px + 2ch)'));
  assert.ok(!css.includes('calc(150px + 2ch)'));
});

test('consensus badges and window controls open the same Network miners anchor', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const badge = app.indexOf('\'<a class="tape-consensus tape-\'');
  assert.ok(badge >= 0);
  const tag = app.slice(badge, app.indexOf('</a>', badge) + 4);
  assert.match(tag, /href="\/network#miners"/);
  assert.match(tag, /aria-label="Open Miners in Network"/);
  assert.ok(app.includes('<section class="ledger-section miners-section" id="miners">'));
  assert.match(app, /if \(location\.hash === '#miners' \|\| new URLSearchParams\(location\.search\)\.has\('window'\)\) \{\n    document\.getElementById\('miners'\)\?\.scrollIntoView/);
  assert.ok(!app.includes("document.querySelector('.network-chart-grid + .network-note')?.scrollIntoView"));
  assert.ok(css.includes('#activity, #unspent, #miners { scroll-margin-top: 100px; }'));
  assert.ok(css.includes('#activity, #unspent, #miners { scroll-margin-top: 160px; }'));
});

test('home and blocks mobile addresses stay on one line without truncation', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 700px)'));
  const row = ':is(body[data-page="home"], body[data-page="blocks"]) .chain-tape-row';
  assert.ok(mobile.includes(row + ' {'));
  assert.ok(mobile.includes('grid-template-columns: 30px 72px 66px 42px 52px 48px max-content;'));
  assert.ok(mobile.includes('width: max-content;'));
  assert.ok(mobile.includes('min-width: max(540px, 100%);'));
  assert.ok(mobile.includes(row + ' > .tape-miner.tape-hash {'));
  assert.match(mobile, /\.tape-miner\.tape-hash\s*\{[^}]*overflow: visible;[^}]*text-overflow: clip;[^}]*white-space: nowrap;[^}]*overflow-wrap: normal;/s);
});

test('home rhythm ticks open their corresponding blocks', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('const rhythm = blocks.slice()');
  const end = app.indexOf('const newestHeight', start);
  assert.ok(start >= 0 && end > start);
  const rhythm = app.slice(start, end);
  assert.ok(!rhythm.includes('.reverse()'));
  assert.ok(rhythm.includes('<a class="rhythm-tick level-'));
  assert.ok(rhythm.includes('href="/block/\' + encodeURIComponent(block.height) + \'"'));
  assert.ok(rhythm.includes('aria-label="Open block '));
  assert.ok(!rhythm.includes('<i class="rhythm-tick'));
  assert.match(css, /\.rhythm-tick\s*\{[^}]*display: block;[^}]*cursor: pointer;/s);
  assert.ok(!/\.rhythm-tick\s*\{[^}]*cursor:\s*help;/s.test(css));
});

test('home rhythm direction arrow follows the transactions per block label', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes('<strong>Transactions per block <b class="rhythm-direction-arrow" role="img" aria-label="Newest to oldest, left to right">→</b></strong>'));
  assert.ok(!app.includes('<strong title="Oldest blocks on the left'));
  assert.ok(!app.includes('class="rhythm-direction"'));
  assert.match(css, /\.observatory-label \.rhythm-direction-arrow\s*\{[^}]*display: inline-block;[^}]*color: var\(--green-hot\);[^}]*font-size: 22px;/s);
  const mobileStart = css.indexOf('@media (max-width: 700px)');
  const mobileEnd = css.indexOf('@media', mobileStart + 1);
  const mobile = css.slice(mobileStart, mobileEnd);
  assert.match(mobile, /\.observatory-label \.rhythm-direction-arrow\s*\{[^}]*font-size: 16px;/s);
});

test('home rhythm ticks have visible compact time markers', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('const rhythmTimes = blocks.slice()');
  const end = app.indexOf('const newestHeight', start);
  assert.ok(start >= 0 && end > start);
  assert.ok(app.slice(start, end).includes('timeAgo(block.time, true)'));
  assert.ok(app.includes('<div class="rhythm-times" aria-hidden="true">\' + rhythmTimes + \'</div>'));
  assert.match(css, /\.rhythm-times\s*\{[^}]*display: grid;[^}]*grid-template-columns: repeat\(18, minmax\(2px, 1fr\)\);[^}]*pointer-events: none;/s);
  assert.match(css, /\.rhythm-times\s*\{[^}]*font: 9px\/1.2 var\(--mono\);/s);
  assert.match(css, /\.rhythm-time\s*\{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;/s);
  const mobileStart = css.indexOf('@media (max-width: 700px)');
  const mobileEnd = css.indexOf('@media', mobileStart + 1);
  const mobile = css.slice(mobileStart, mobileEnd);
  assert.match(mobile, /\.rhythm-times\s*\{[^}]*font-size: 7px;/s);
});

test('home rhythm time markers use their block consensus badge colors', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const start = app.indexOf('const rhythmTimes = blocks.slice()');
  const end = app.indexOf('const newestHeight', start);
  const context = vm.createContext({
    blocks: [{ flags: 'proof-of-work', time: 1 }, { flags: 'proof-of-stake', time: 2 }],
    timeAgo: epoch => epoch === 1 ? '6m' : '1h',
    esc: value => String(value)
  });
  const markup = vm.runInContext(app.slice(start, end) + '\nrhythmTimes', context);
  assert.equal(markup, '<span class="rhythm-time rhythm-pow">6m</span><span class="rhythm-time rhythm-pos">1h</span>');
  assert.match(css, /\.rhythm-time\.rhythm-pos\s*\{[^}]*color: #00bc8c;/s);
  assert.match(css, /\.rhythm-time\.rhythm-pow\s*\{[^}]*color: #ff8f9b;/s);
  const posBadge = css.match(/\.tape-consensus\.tape-pos\s*\{([^}]*)\}/s)?.[1] || '';
  const powBadge = css.match(/\.tape-consensus\.tape-pow\s*\{([^}]*)\}/s)?.[1] || '';
  assert.ok(posBadge.includes('color: #00bc8c'));
  assert.ok(posBadge.includes('border-color: rgba(0, 188, 140, .45)'));
  assert.ok(powBadge.includes('color: #ff8f9b'));
  assert.ok(powBadge.includes('border-color: rgba(255, 143, 155, .45)'));
  assert.ok(css.includes('.telemetry-trend-up { color: #00bc8c; }'));
  assert.ok(css.includes('.telemetry-trend-down { color: #ff8f9b; }'));
});
