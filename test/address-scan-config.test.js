import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const configUrl = new URL('../src/config.js', import.meta.url).href;
const scanVariables = [
  'ADDRESS_SCAN_RPC_PROTOCOL',
  'ADDRESS_SCAN_RPC_HOST',
  'ADDRESS_SCAN_RPC_PORT',
  'ADDRESS_SCAN_RPC_USER',
  'ADDRESS_SCAN_RPC_PASSWORD',
  'ADDRESS_SCAN_RPC_COOKIE_FILE'
];

function loadConfig(env = {}) {
  const childEnv = { ...process.env };
  for (const name of scanVariables) delete childEnv[name];
  Object.assign(childEnv, env);
  const source = `
    const { config } = await import(${JSON.stringify(configUrl)});
    const endpoint = rpc => ({
      protocol: rpc.protocol,
      host: rpc.host,
      port: rpc.port,
      user: rpc.user,
      password: rpc.password,
      cookieFile: rpc.cookieFile
    });
    console.log(JSON.stringify({ main: endpoint(config.rpc), scan: endpoint(config.addressScan.rpc) }));
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: projectRoot,
    env: childEnv,
    encoding: 'utf8'
  });
}

const mainEnv = {
  RPC_PROTOCOL: 'http',
  RPC_HOST: '127.0.0.1',
  RPC_PORT: '2121',
  RPC_USER: 'main-user',
  RPC_PASSWORD: 'main-password',
  RPC_COOKIE_FILE: '/main/.cookie'
};

test('scan RPC inherits the main endpoint and authentication by default', () => {
  const result = loadConfig(mainEnv);
  assert.equal(result.status, 0, result.stderr);
  const { main, scan } = JSON.parse(result.stdout);
  assert.deepEqual(scan, main);
});

test('scan RPC overrides leave the main endpoint unchanged', () => {
  const result = loadConfig({
    ...mainEnv,
    ADDRESS_SCAN_RPC_PROTOCOL: 'https',
    ADDRESS_SCAN_RPC_HOST: '127.0.0.2',
    ADDRESS_SCAN_RPC_PORT: '21212',
    ADDRESS_SCAN_RPC_USER: 'scan-user',
    ADDRESS_SCAN_RPC_PASSWORD: 'scan-password'
  });
  assert.equal(result.status, 0, result.stderr);
  const { main, scan } = JSON.parse(result.stdout);
  assert.deepEqual(main, {
    protocol: 'http',
    host: '127.0.0.1',
    port: 2121,
    user: 'main-user',
    password: 'main-password',
    cookieFile: '/main/.cookie'
  });
  assert.deepEqual(scan, {
    protocol: 'https',
    host: '127.0.0.2',
    port: 21212,
    user: 'scan-user',
    password: 'scan-password',
    cookieFile: ''
  });
});

test('scan cookie authentication replaces inherited main credentials', () => {
  const result = loadConfig({
    ...mainEnv,
    ADDRESS_SCAN_RPC_HOST: '127.0.0.1',
    ADDRESS_SCAN_RPC_PORT: '21212',
    ADDRESS_SCAN_RPC_COOKIE_FILE: '/scan/.cookie'
  });
  assert.equal(result.status, 0, result.stderr);
  const { main, scan } = JSON.parse(result.stdout);
  assert.equal(main.user, 'main-user');
  assert.equal(main.password, 'main-password');
  assert.equal(scan.user, '');
  assert.equal(scan.password, '');
  assert.equal(scan.cookieFile, '/scan/.cookie');
});

test('partial scan endpoint or authentication configuration fails at startup', () => {
  const missingPort = loadConfig({ ADDRESS_SCAN_RPC_HOST: '127.0.0.1' });
  assert.notEqual(missingPort.status, 0);
  assert.match(missingPort.stderr, /ADDRESS_SCAN_RPC_HOST and ADDRESS_SCAN_RPC_PORT must be set together/);

  const missingPassword = loadConfig({
    ADDRESS_SCAN_RPC_HOST: '127.0.0.1',
    ADDRESS_SCAN_RPC_PORT: '21212',
    ADDRESS_SCAN_RPC_USER: 'scan-user'
  });
  assert.notEqual(missingPassword.status, 0);
  assert.match(missingPassword.stderr, /Set both ADDRESS_SCAN_RPC_USER and ADDRESS_SCAN_RPC_PASSWORD/);
});
