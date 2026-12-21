import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('header theme toggle keeps only the Dark color toggle button', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const theme = await readFile(new URL('../public/theme.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(!html.includes('data-layout-theme-option'));
  assert.ok(html.includes('data-color-theme-toggle'));
  assert.ok(!html.includes('>Light</button>'));
  assert.ok(!html.includes('>Original</button>'));
  assert.ok(theme.includes("new Set(['new'])"));
  assert.ok(html.indexOf('/theme.js') < html.indexOf('/styles.css'));
  assert.ok(theme.includes("const fallbackTheme = 'new'"));
  assert.ok(theme.includes('42-coin-explorer-layout-theme'));
  assert.ok(theme.includes('localStorage.setItem(storageKey, theme)'));
  assert.ok(theme.includes('42-coin-layout-theme-change'));
  assert.ok(server.includes("['/theme.js', ['theme.js', 'text/javascript; charset=utf-8']]"));
});

test('Original mode recreates the legacy Exor visual language', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(css.includes('html[data-layout-theme="original"]'));
  assert.ok(css.includes('--ink: #222'));
  assert.ok(css.includes('--panel-solid: #303030'));
  assert.ok(css.includes('--panel-raised: #444'));
  assert.ok(css.includes('--green: #00bc8c'));
  assert.ok(css.includes('.original-header-panels'));
  assert.ok(css.includes('.original-latest-table'));
});

test('Original home restores the classic 42-coin explorer hierarchy using live RPC data', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(app.includes('async function renderOriginalHome()'));
  assert.ok(app.includes("document.title = '42-coin Block Explorer'"));
  assert.ok(app.includes('A listing of all verified 42-coin transactions'));
  assert.ok(app.includes('Latest Transactions'));
  assert.ok(app.includes("api('/ext/getsummary')"));
  assert.ok(app.includes("api('/api/transactions?limit=500&blocks=' + pageSize + '&offsetBlocks=' + blockOffset)"));
  assert.ok(app.includes("if (layoutTheme() === 'original' && location.pathname === '/')"));
  assert.ok(app.includes("window.addEventListener('42-coin-layout-theme-change'"));
});

test('New and Original have independent header navigation treatments', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(!html.includes('href="/assets"'));
  assert.ok(!html.includes('href="/smartnodes"'));
  assert.ok(html.includes('https://github.com/42-coin/42'));
  assert.ok(!html.includes('The-42-coin-Endeavor'));
  assert.ok(html.includes('class="header-link original-nav-link" href="/">Explorer</a>'));
  assert.ok(html.includes('class="header-link original-nav-link" href="/transactions">Transactions</a>'));
  assert.ok(html.includes('class="header-link original-nav-link" href="/markets">Markets</a>'));
  assert.ok(css.includes('html[data-layout-theme="original"] .new-nav-link'));
  assert.ok(css.includes('html[data-layout-theme="original"] .original-nav-link'));
});


test('Original palette matches the deployed legacy explorer colors', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(css.includes('--ink: #000000'));
  assert.ok(css.includes('background: #4f7942'));
  assert.ok(css.includes('background: #444444'));
  assert.ok(css.includes('background: #0c0c0c'));
  assert.ok(css.includes('background: #158cba'));
});


test('New theme applies the larger typography globally across Explorer pages', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(css.includes('New layout — global readability pass'));
  assert.ok(css.includes('html[data-layout-theme="new"] .mast-telemetry small'));
  assert.ok(css.includes('html[data-layout-theme="new"] .telemetry-cell > span'));
  assert.ok(css.includes('html[data-layout-theme="new"] .tape-age'));
  assert.ok(css.includes('html[data-layout-theme="new"] .asset-matrix-row'));
  assert.ok(css.includes('html[data-layout-theme="new"] .node-stream-row'));
  assert.ok(css.includes('html[data-layout-theme="new"] .market-exchange small'));
  assert.ok(css.includes('html[data-layout-theme="new"] .block-tx-type'));
  assert.ok(css.includes('html[data-layout-theme="new"] .ipfs-display-head span'));
  assert.ok(css.includes('html[data-layout-theme="new"] .map-node-row strong'));
});

test('global readability pass remains explicitly scoped to the New theme', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(css.includes('New layout — global readability pass'));
  assert.ok(css.includes('html[data-layout-theme="new"] body'));
  assert.ok(css.includes('html[data-layout-theme="new"] .telemetry-cell > span'));
  assert.ok(css.includes('html[data-layout-theme="original"] .original-pagination'));
});


test('Original latest transactions hides zero-value rows', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.ok(app.includes(".filter((tx) => Number(tx?.totalOutput || 0) > 0)"));
});


test('Original latest transactions paginates by ten blocks', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.ok(app.includes('const pageSize = 10'));
  assert.ok(app.includes("'&offsetBlocks=' + blockOffset"));
  assert.ok(app.includes('new Set()'));
  assert.ok(app.includes('.slice(0, pageSize)'));
  assert.ok(app.includes("'<span class=\"original-page-status\">Page ' + number(page) + ' of ' + number(totalPages) + '</span>'"));
  assert.ok(app.includes('>Older</a>'));
  assert.ok(app.includes('>Newer</a>'));
  assert.ok(server.includes("url.searchParams.get('offsetBlocks')"));
  assert.ok(server.includes('recentTransactions(limit, blockLimit, blockOffset)'));
  assert.ok(css.includes('.original-pagination'));
});

test('accent palette follows the eIquidus Lumen style instead of green', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes('--green: #158cba;'));
  assert.ok(css.includes('21, 140, 186'));
  assert.ok(!css.includes('#7ee33f'));
  assert.ok(!css.includes('141, 241, 158'));
  assert.ok(css.includes('--holo-cyan: #158cba;'));
});

test('network page groups peers by client version', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes('peer-version-group'));
  assert.ok(app.includes('grouped by client version'));
  assert.ok(app.includes("peer.subversion || 'Unknown version'"));
  assert.ok(css.includes('.peer-version-head'));
});

test('API info page loads theme.js before styles and has the color theme toggle', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/info.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('/theme.js') < html.indexOf('/styles.css'));
  assert.ok(html.includes('data-color-theme-toggle'));
});

test('API page panels and code blocks follow the light theme', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes('html[data-layout-theme="new"][data-color-theme="light"] .detail-hero'));
  assert.ok(css.includes('html[data-layout-theme="new"][data-color-theme="light"] .raw pre'));
  assert.ok(css.includes('html[data-layout-theme="new"][data-color-theme="light"] .raw-ledger pre'));
});

test('API version panels are light in the light theme', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes('html[data-layout-theme="new"][data-color-theme="light"] .panel,\nhtml[data-layout-theme="new"][data-color-theme="light"] .loading-card,'));
  assert.ok(css.includes('background: var(--panel-solid);'));
});

test('API page header matches the explorer navigation without the API tab', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/info.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('rpc-state'));
  assert.ok(html.includes('class="header-link new-nav-link" href="/blocks"'));
  assert.ok(html.includes('class="header-link new-nav-link" href="/richlist"'));
  assert.ok(!html.includes('class="header-link new-nav-link" href="/info"'));
  assert.ok(html.includes('data-color-theme-toggle'));
});

test('API stays reachable only from the footer on the info page', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/info.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('href="/info" aria-current="page"'));
  assert.ok(html.includes('<a href="/api/v1">API JSON</a>'));
});

test('API docs do not advertise masternode or smartnode endpoints', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/info.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('GET /api/getmasternodecount'));
  assert.ok(!html.includes('GET /ext/getmasternodelist'));
  assert.ok(!html.includes('/ext/getmasternoderewards/'));
  assert.ok(!html.includes('DB0'));
  assert.ok(!html.includes('network-map?view=smartnodes'));
});
