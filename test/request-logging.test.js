import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { BlockList, isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

test('request IP trusts proxy headers only from verified networks', async () => {
  const source = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf('function normalizeRequestIp');
  const end = source.indexOf('function isAiQueryPath', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    config: { http: {
      trustedProxyIps: ['127.0.0.1', '::1', '10.0.0.0/8'],
      cloudflareCidrs: ['173.245.48.0/20', '2400:cb00::/32'],
      googlebotCidrs: ['66.249.64.224/27']
    } },
    BlockList,
    isIP,
    peerIps: new Set(['203.0.113.40'])
  });
  vm.runInContext(source.slice(start, end), context);
  const request = (remoteAddress, realIp, cloudflareIp) => {
    const headers = {};
    if (realIp !== undefined) headers['x-real-ip'] = realIp;
    if (cloudflareIp !== undefined) headers['cf-connecting-ip'] = cloudflareIp;
    return { socket: { remoteAddress }, headers };
  };

  assert.equal(context.requestClientIp(request('203.0.113.10', '198.51.100.20', '192.0.2.20')), '203.0.113.10');
  assert.equal(context.requestClientIp(request('127.0.0.1', '198.51.100.20')), '198.51.100.20');
  assert.equal(context.requestClientIp(request('::1', '2001:db8::20')), '2001:db8::20');
  assert.equal(context.requestClientIp(request('::ffff:127.0.0.1', '198.51.100.21')), '198.51.100.21');
  assert.equal(context.requestClientIp(request('127.0.0.1', 'not-an-ip')), '127.0.0.1');
  assert.equal(context.requestClientIp(request('::ffff:203.0.113.10')), '203.0.113.10');
  assert.equal(context.requestClientIp(request(undefined, '198.51.100.20')), 'unknown');

  assert.equal(context.requestClientIp(request('173.245.48.1', '198.51.100.30', '203.0.113.30')), '203.0.113.30');
  assert.equal(context.requestClientIp(request('::ffff:173.245.48.1', undefined, '203.0.113.31')), '203.0.113.31');
  assert.equal(context.requestClientIp(request('2400:cb00::1', undefined, '2001:db8::30')), '2001:db8::30');
  assert.equal(context.requestClientIp(request('2400:cb01::1', undefined, '2001:db8::31')), '2400:cb01::1');
  assert.equal(context.requestClientIp(request('173.245.48.1', undefined, 'not-an-ip')), '173.245.48.1');
  assert.equal(context.requestClientIp(request('10.20.30.40', '198.51.100.40')), '198.51.100.40');
  assert.equal(context.requestClientIp(request('11.20.30.40', '198.51.100.41')), '11.20.30.40');

  assert.equal(context.ipMatchesCidr('173.245.63.255', '173.245.48.0/20'), true);
  assert.equal(context.ipMatchesCidr('173.245.64.0', '173.245.48.0/20'), false);
  assert.equal(context.ipMatchesCidr('2400:cb00:ffff::1', '2400:cb00::/32'), true);
  assert.equal(context.ipMatchesCidr('2400:cb01::1', '2400:cb00::/32'), false);
  assert.equal(context.ipMatchesCidr('127.0.0.1', '127.0.0.1'), true);
  assert.equal(context.ipMatchesCidr('127.0.0.1', '127.0.0.0/33'), false);
  assert.equal(context.ipMatchesCidr('::1', '::1/128'), true);
  assert.equal(context.ipMatchesCidr('::1', '::/0'), true);
  assert.equal(context.ipMatchesCidr('127.0.0.1', '::/0'), false);

  assert.equal(context.requestLogIp('66.249.64.224'), '66.249.64.224 [googlebot]');
  assert.equal(context.requestLogIp('203.0.113.40'), '203.0.113.40 <<<[42 node]>>>');
  assert.equal(context.requestLogIp('203.0.113.10'), '203.0.113.10');
  context.peerIps.add('66.249.64.224');
  assert.equal(context.requestLogIp('66.249.64.224'), '66.249.64.224 [googlebot],<<<[42 node]>>>');

  const metadata = context.requestLogMetadata({ headers: {
    'user-agent': 'Googlebot/2.1 "test"\nHTTP 500',
    accept: 'application/json',
    'sec-fetch-site': 'cross-site',
    'sec-fetch-mode': 'cors',
    'sec-fetch-dest': 'empty',
    referer: 'https://example.org/block/abc',
    cookie: 'session=do-not-log',
    authorization: 'Bearer do-not-log'
  } }, true);
  assert.ok(metadata.startsWith(' ua="Googlebot/2.1'));
  assert.ok(metadata.includes('\\"test\\"'));
  assert.ok(metadata.includes('\\nHTTP 500'));
  assert.equal(metadata.includes('\n'), false);
  assert.ok(metadata.includes(' accept="application/json"'));
  assert.ok(metadata.includes(' sec-fetch-site="cross-site"'));
  assert.ok(metadata.includes(' sec-fetch-mode="cors"'));
  assert.ok(metadata.includes(' sec-fetch-dest="empty"'));
  assert.ok(metadata.endsWith(' ref="https://example.org/block/abc"'));
  assert.equal(metadata.includes('do-not-log'), false);
  assert.equal(context.requestLogMetadata({ headers: {} }), '');
  const longMetadata = context.requestLogMetadata({ headers: { 'user-agent': 'x'.repeat(600) } });
  assert.ok(longMetadata.includes('…'));
  assert.ok(longMetadata.length <= 520);
});

test('diagnostics false restores the legacy request log format', async () => {
  const source = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(source.includes('const logMetadata = requestLogMetadata(req, config.http.diagnostics.enabled);'));
  assert.equal(source.split('requestLogTimestamp(config.http.diagnostics.enabled)').length - 1, 2);
  const start = source.indexOf('function requestLogHeader');
  const end = source.indexOf('function requestClientIp', start);
  const context = vm.createContext({});
  vm.runInContext(source.slice(start, end), context);
  const request = { headers: {
    'user-agent': 'Mozilla/5.0 Chrome/145.0.0.0',
    accept: 'application/json',
    'sec-fetch-site': 'cross-site',
    'sec-fetch-mode': 'cors',
    'sec-fetch-dest': 'empty',
    referer: 'https://example.org/block/abc'
  } };
  assert.equal(
    context.requestLogMetadata(request, false),
    ' ua="Mozilla/5.0 Chrome/145" ref="https://example.org/block/abc"'
  );
  assert.equal(context.requestLogTimestamp(false), '');
  assert.match(context.requestLogTimestamp(true), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z $/);
});


test('diagnostics preserves original user agents while legacy mode compacts them', async () => {
  const source = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf('function requestLogHeader');
  const end = source.indexOf('function requestClientIp', start);
  const context = vm.createContext({});
  vm.runInContext(source.slice(start, end), context);
  const cases = [
    [
      '(Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99 Safari/537.36',
      '(Win64; x64) AppleWK/537 Chrome/99 Safari/537'
    ],
    [
      '(WinNT 10.0; Win64; x64) AppleWebKit/537 Chrome/99 Safari/537',
      '(Win64; x64) AppleWK/537 Chrome/99 Safari/537'
    ],
    [
      'Mozilla/5.0 HeadlessChrome/131.0.6778.85 Edg/131.0.2903.51',
      'Mozilla/5.0 HeadlessChrome/131 Edg/131'
    ],
    ['Mozilla/5.0 Firefox/133.0', 'Mozilla/5.0 Firefox/133'],
    ['Mozilla/5.0 Version/18.1 Safari/605.1.15', 'Mozilla/5.0 Version/18 Safari/605'],
    ['Googlebot/2.1 (+http://www.google.com/bot.html)', 'Googlebot/2.1 (+http://www.google.com/bot.html)'],
    ['node', 'node']
  ];
  for (const [userAgent, expected] of cases) {
    assert.equal(
      context.requestLogMetadata({ headers: { 'user-agent': userAgent } }, false),
      ' ua=' + JSON.stringify(expected)
    );
    assert.equal(
      context.requestLogMetadata({ headers: { 'user-agent': userAgent } }, true),
      ' ua=' + JSON.stringify(userAgent)
    );
  }
});

test('local Googlebot snapshot contains the official ranges', async () => {
  const snapshot = await fs.readFile(new URL('../src/googlebot-cidrs.txt', import.meta.url), 'utf8');
  const cidrs = snapshot.trim().split(',');
  assert.equal(cidrs.length, 317);
  assert.ok(cidrs.includes('66.249.64.224/27'));
  assert.ok(cidrs.includes('2001:4860:4801:10::/64'));
});

test('API request and error logs include the client IP and response status', async () => {
  let peerCalls = 0;
  const core = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    if (request.method === 'getpeerinfo') {
      peerCalls += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: request.id, result: [{ addr: '203.0.113.26:4242' }], error: null }));
      return;
    }
    if (request.method === 'getinfo') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: request.id, result: {}, error: null }));
      return;
    }
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('unavailable');
  });
  core.listen(0, '127.0.0.1');
  await once(core, 'listening');
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'request-logging-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      TRUSTED_PROXY_IPS: '127.0.0.1,::1',
      CLOUDFLARE_CIDRS: '127.0.0.0/8',
      GOOGLEBOT_CIDRS: '66.249.64.224/27',
      DIAGNOSTICS_SUMMARY_MS: '1000',
      RPC_HOST: '127.0.0.1',
      RPC_PORT: String(core.address().port),
      RPC_USER: 'test',
      RPC_PASSWORD: 'test',
      RPC_TIMEOUT_MS: '1000',
      MARKETS_ENABLED: 'false',
      NETWORK_MAP_ENABLED: 'false',
      AI_API_ENABLED: 'false',
      RICHLIST_FILE: path.join(directory, 'richlist.json'),
      MARKETS_HISTORY_FILE: path.join(directory, 'markets.json'),
      NETWORK_HISTORY_FILE: path.join(directory, 'network.json'),
      ADDRESS_RECEIVED_DIR: directory,
      IPFS_IMAGE_CACHE_DIR: directory
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const waitFor = async (predicate, message) => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (child.exitCode !== null) throw new Error('Server exited: ' + output);
      if (Date.now() >= deadline) throw new Error(message + '\n' + output);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const rawRequest = (requestPath, headers) => new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: requestPath, method: 'GET', headers }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    request.on('error', reject);
    request.end();
  });

  try {
    await waitFor(() => output.includes('listening on'), 'Server startup timed out');
    const proxied = await fetch('http://127.0.0.1:' + port + '/api/request-log-probe', {
      headers: {
        'x-real-ip': '203.0.113.24',
        accept: 'application/json',
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
        cookie: 'session=do-not-log',
        authorization: 'Bearer do-not-log'
      }
    });
    assert.equal(proxied.status, 404);
    await proxied.text();
    await waitFor(
      () => output.includes('HTTP GET /api/request-log-probe 404 ip=203.0.113.24'),
      'Proxied request log was not written'
    );
    assert.match(output, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z HTTP GET \/api\/request-log-probe 404 ip=203\.0\.113\.24/);
    assert.ok(output.includes('accept="application/json" sec-fetch-site="cross-site" sec-fetch-mode="cors" sec-fetch-dest="empty"'));
    assert.equal(output.includes('do-not-log'), false);

    const directUserAgent = '(Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99 Safari/537.36';
    const direct = await fetch('http://127.0.0.1:' + port + '/api/request-log-direct', {
      headers: { 'user-agent': directUserAgent }
    });
    assert.equal(direct.status, 404);
    await direct.text();
    await waitFor(
      () => output.includes('HTTP GET /api/request-log-direct 404 ip=127.0.0.1 ua=' + JSON.stringify(directUserAgent)),
      'Direct request log was not written'
    );

    const blocked = await rawRequest('/api/v1/status', {
      accept: 'application/json',
      'sec-fetch-site': 'none',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document'
    });
    assert.equal(blocked.status, 429, output);
    assert.deepEqual(JSON.parse(blocked.body), {
      error: 'Automated JSON navigation is not allowed.',
      code: 'JSON_NAVIGATION_BLOCKED'
    });
    await waitFor(
      () => output.includes('HTTP GET /api/v1/status 429'),
      'JSON navigation guard log was not written'
    );

    const peers = await fetch('http://127.0.0.1:' + port + '/api/peers');
    assert.equal(peers.status, 200);
    const peerItems = await peers.json();
    assert.equal(peerItems[0].address, '203.0.113.26:4242');
    const peerCallsAfterSnapshot = peerCalls;

    const cloudflare = await fetch('http://127.0.0.1:' + port + '/api/request-log-cloudflare', {
      headers: { 'cf-connecting-ip': '203.0.113.26', 'x-real-ip': '198.51.100.26' }
    });
    assert.equal(cloudflare.status, 404);
    await cloudflare.text();
    await waitFor(
      () => output.includes('HTTP GET /api/request-log-cloudflare 404 ip=203.0.113.26 <<<[42 node]>>>'),
      'Cloudflare request log was not written'
    );

    const googlebot = await fetch('http://127.0.0.1:' + port + '/api/request-log-googlebot', {
      headers: {
        'cf-connecting-ip': '66.249.64.224',
        'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)',
        referer: 'https://example.org/block/abc'
      }
    });
    assert.equal(googlebot.status, 404);
    await googlebot.text();
    await waitFor(
      () => output.includes('HTTP GET /api/request-log-googlebot 404 ip=66.249.64.224 [googlebot]')
        && output.includes('ua="Googlebot/2.1 (+http://www.google.com/bot.html)"')
        && output.includes('ref="https://example.org/block/abc"'),
      'Googlebot request log was not written'
    );

    const blockHash = 'bb'.repeat(32);
    const failed = await fetch('http://127.0.0.1:' + port + '/api/block/' + blockHash, {
      headers: { 'x-real-ip': '203.0.113.25' }
    });
    assert.equal(failed.status, 502);
    await failed.text();
    await waitFor(
      () => output.includes('HTTP GET /api/block/' + blockHash + ' 502 ip=203.0.113.25'),
      'RPC error log did not include the request IP'
    );
    assert.ok(output.includes('RpcError: 42-coin RPC returned an invalid response (HTTP 503).'));
    assert.equal(peerCalls, peerCallsAfterSnapshot);

    await waitFor(() => output.includes('HTTP diagnostics {'), 'Diagnostics summary was not written');
    const summaryLine = output.split('\n').find(line => line.startsWith('HTTP diagnostics '));
    const summary = JSON.parse(summaryLine.slice('HTTP diagnostics '.length));
    assert.ok(summary.total >= 1);
    assert.ok(Array.isArray(summary.topUserAgents));
    assert.ok(summary.topUserAgents.some(entry => entry.key === directUserAgent));
    assert.ok(summary.topNetworks.some(entry => entry.key === '203.0.113.0/24'));

    const readLoadSummaries = () => output.split('\n').flatMap(line => {
      if (!line.startsWith('HTTP load diagnostics ')) return [];
      try {
        return [JSON.parse(line.slice('HTTP load diagnostics '.length))];
      } catch {
        return [];
      }
    });
    await waitFor(() => {
      const summaries = readLoadSummaries();
      return summaries.some(item => item.httpTotal >= 1)
        && summaries.some(item => item.rpcMainTotal >= 1)
        && summaries.some(item => item.rpcBreakdown?.some(entry => entry.method === 'getblock'
          && entry.source === 'http' && entry.route === '/api/block/:id'));
    }, 'HTTP load diagnostics were not written');
    const loadSummaries = readLoadSummaries();
    const httpLoadSummary = loadSummaries.find(item => item.httpTotal >= 1);
    const rpcLoadSummary = loadSummaries.find(item => item.rpcMainTotal >= 1);
    assert.ok(httpLoadSummary.elapsedMs > 0);
    assert.ok(httpLoadSummary.httpRps > 0);
    assert.ok(rpcLoadSummary.rpcRps > 0);
    assert.ok(rpcLoadSummary.rpcMethodTotal >= rpcLoadSummary.rpcTotal);
    const blockCall = loadSummaries.flatMap(item => item.rpcBreakdown).find(entry => entry.method === 'getblock'
      && entry.source === 'http' && entry.route === '/api/block/:id');
    assert.ok(blockCall);
    assert.equal(blockCall.client, 'main');
    assert.ok(blockCall.requests >= 1);
    assert.ok(blockCall.methods >= blockCall.requests);
    assert.ok(blockCall.requestRps > 0);
    assert.ok(blockCall.methodRps > 0);
    for (const field of [
      'rpcScanQueueDepth', 'rpcScanQueueDepthMax', 'rpcScanQueueWaitAvgMs',
      'rpcScanQueueWaitMaxMs', 'rpcScanQueueWaitSamples', 'rpcScanRejectedTotal',
      'rpcScanQueueFullTotal', 'rpcScanQueueTimeoutTotal', 'rpcScanRejectedOtherTotal'
    ]) {
      assert.equal(typeof rpcLoadSummary[field], 'number', field);
    }
    assert.equal(JSON.stringify(loadSummaries).includes(blockHash), false);
    assert.equal(output.includes('do-not-log'), false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await new Promise(resolve => core.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
