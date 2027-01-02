import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('Explorer serves an explicit crawler policy', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const robots = await readFile(new URL('../public/robots.txt', import.meta.url), 'utf8');

  assert.ok(server.includes("['/robots.txt', ['robots.txt', 'text/plain; charset=utf-8']]"));
  assert.ok(robots.includes('User-agent: GPTBot\nDisallow: /'));
  assert.ok(robots.includes('User-agent: OAI-SearchBot\nAllow: /'));
  assert.ok(robots.includes('User-agent: Googlebot\nDisallow: /api/\nDisallow: /ext/\nDisallow: /block/\nDisallow: /tx/\nAllow: /'));
  assert.ok(!robots.includes('User-agent: Googlebot\nAllow: /'));
  assert.ok(robots.includes('Disallow: /api/'));
  assert.ok(robots.includes('Disallow: /ext/'));
});

test('nginx bot guard mirrors the production per-IP protections', async () => {
  const guard = await readFile(new URL('../scripts/install-nginx-bot-guard.sh', import.meta.url), 'utf8');
  const installer = await readFile(new URL('../scripts/install-fresh-server.sh', import.meta.url), 'utf8');

  for (const source of [guard, installer]) {
    assert.ok(source.includes('zone=explorer_all:10m rate=10r/s'));
    assert.ok(source.includes('zone=explorer_legacy:10m rate=25r/s'));
    assert.ok(source.includes('zone=explorer_scraper:10m rate=1r/s'));
    assert.ok(source.includes('zone=explorer_heavy:10m rate=2r/s'));
    assert.ok(source.includes('limit_req zone=explorer_all burst=40 nodelay'));
    assert.ok(source.includes('limit_req zone=explorer_legacy burst=150 nodelay'));
    assert.ok(source.includes('limit_req zone=explorer_scraper burst=5 nodelay'));
    assert.ok(source.includes('limit_req zone=explorer_heavy burst=4 nodelay'));
    assert.ok(source.includes('limit_conn explorer_conn 20'));
    assert.ok(source.includes('limit_conn explorer_heavy_conn 4'));
    assert.ok(source.includes('~*GPTBot 1'));
    assert.ok(source.includes('OAI-SearchBot|Googlebot|bingbot'));
  }
});

test('nginx guard rejects only JSON browser-navigation API probes', async () => {
  const guard = await readFile(new URL('../scripts/install-nginx-bot-guard.sh', import.meta.url), 'utf8');
  const installer = await readFile(new URL('../scripts/install-fresh-server.sh', import.meta.url), 'utf8');
  const pattern = '^/api/(?:v1/status|block/[^:]*|tx/[^:]*):application/json:none:navigate:document$';
  const matcher = new RegExp(pattern, 'i');
  const matches = (uri, accept, site, mode, dest) => matcher.test([uri, accept, site, mode, dest].join(':'));

  for (const source of [guard, installer]) {
    assert.ok(source.includes('map "$uri:$http_accept:$http_sec_fetch_site:$http_sec_fetch_mode:$http_sec_fetch_dest" $explorer_block_json_navigation {'));
    assert.ok(source.includes(`~*${pattern} 1;`));
    assert.ok(source.includes('if ($explorer_block_json_navigation) {\n    return 429;\n}'));
  }

  assert.equal(matches('/api/v1/status', 'application/json', 'none', 'navigate', 'document'), true);
  assert.equal(matches('/api/block/0000000016481ac1', 'application/json', 'none', 'navigate', 'document'), true);
  assert.equal(matches('/api/tx/af839cad2cbf2883', 'application/json', 'none', 'navigate', 'document'), true);
  assert.equal(matches('/api/v1/status', 'text/html,application/xhtml+xml', 'none', 'navigate', 'document'), false);
  assert.equal(matches('/api/v1/status', 'application/json', 'same-origin', 'cors', 'empty'), false);
  assert.equal(matches('/api/v1/status', 'application/json', 'none', 'cors', 'empty'), false);
  assert.equal(matches('/api/getblockcount', 'application/json', 'none', 'navigate', 'document'), false);
  assert.equal(matches('/api/v1/status/extra', 'application/json', 'none', 'navigate', 'document'), false);
  assert.equal(matches('/api/v1/status', 'application/json, text/plain, */*', 'none', 'navigate', 'document'), false);
});


test('existing-server bot guard validates and can roll nginx back', async () => {
  const guard = await readFile(new URL('../scripts/install-nginx-bot-guard.sh', import.meta.url), 'utf8');

  assert.ok(guard.includes('nginx -t'));
  assert.ok(guard.includes('rollback()'));
  assert.ok(guard.includes('restoring previous nginx/fail2ban configuration'));
  assert.ok(guard.includes('fail2ban-client -t'));
  assert.ok(guard.includes('maxretry = 30'));
  assert.ok(guard.includes('findtime = 10m'));
  assert.ok(guard.includes('bantime = 1h'));
});


test('legacy read-only API stays compatible with public mining/stat indexers', async () => {
  const guard = await readFile(new URL('../scripts/install-nginx-bot-guard.sh', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  assert.ok(guard.includes('~^/api/(?:getblockcount|getdifficulty|getnetworkhashps|getconnectioncount|getmininginfo|getblockchaininfo|getblockhash|getblock|getrawtransaction|getmasternodecount)$ 1;'));
  assert.ok(guard.includes('zone=explorer_legacy:10m rate=25r/s'));
  assert.ok(guard.includes('limit_req zone=explorer_legacy burst=150 nodelay'));
  assert.ok(server.includes("if (path === '/api/getblockcount')"));
  assert.ok(server.includes("return sendText(res, 200, await rpc.call('getblockcount'))"));
  assert.ok(server.includes("if (path === '/api/getmininginfo')"));
  assert.ok(server.includes("rpc.call('getmininginfo')"));
  assert.ok(server.includes("if (path === '/api/getblockchaininfo')"));
  assert.ok(server.includes("if (path === '/api/getnetworkhashps')"));
  assert.ok(server.includes("if (path === '/api/getdifficulty')"));
});
