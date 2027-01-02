import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_CLOUDFLARE_CIDRS = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32'
].join(',');

const DEFAULT_GOOGLEBOT_CIDRS = fs.readFileSync(new URL('./googlebot-cidrs.txt', import.meta.url), 'utf8').trim();

function loadDotEnv(filePath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals < 1) continue;

    const key = line.slice(0, equals).trim();
    let value = line.slice(equals + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

function intEnv(name, fallback, min, max) {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function boolEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

function csvEnv(name, fallback) {
  const raw = process.env[name] || fallback;
  return String(raw)
    .split(',')
    .map((value) => value.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function stateDirPath() {
  return '/var/lib/42-explorer';
}

function defaultMarketHistoryFile() {
  const stateDir = stateDirPath();
  try {
    if (!fs.existsSync(stateDir)) {
      fs.mkdirSync(stateDir, { recursive: true, mode: 0o750 });
    }
  } catch {
    // Without permission to create the state dir, fall back to a temp file.
  }
  if (fs.existsSync(stateDir)) {
    return path.join(stateDir, 'market-history.json');
  }
  return path.join(os.tmpdir(), '42-explorer-market-history.json');
}

loadDotEnv();

function normalizeRpcHost(value) {
  return value === '0.0.0.0' ? '127.0.0.1' : value;
}

const mainRpc = Object.freeze({
  protocol: process.env.RPC_PROTOCOL === 'https' ? 'https' : 'http',
  host: normalizeRpcHost(process.env.RPC_HOST || '127.0.0.1'),
  port: intEnv('RPC_PORT', 2121, 1, 65535),
  user: process.env.RPC_USER || '',
  password: process.env.RPC_PASSWORD || '',
  cookieFile: process.env.RPC_COOKIE_FILE || path.join(os.homedir(), '.42coin', '.cookie'),
  timeoutMs: intEnv('RPC_TIMEOUT_MS', 30000, 1000, 120000),
  queueTimeoutMs: intEnv('RPC_QUEUE_TIMEOUT_MS', 30000, 1000, 120000),
  maxConcurrent: intEnv('RPC_MAX_CONCURRENT', 8, 1, 32),
  maxQueue: intEnv('RPC_MAX_QUEUE', 64, 0, 10000)
});

const scanEndpointConfigured = [
  'ADDRESS_SCAN_RPC_PROTOCOL',
  'ADDRESS_SCAN_RPC_HOST',
  'ADDRESS_SCAN_RPC_PORT',
  'ADDRESS_SCAN_RPC_USER',
  'ADDRESS_SCAN_RPC_PASSWORD',
  'ADDRESS_SCAN_RPC_COOKIE_FILE'
].some(name => process.env[name] !== undefined);
const scanHost = process.env.ADDRESS_SCAN_RPC_HOST;
const scanPort = process.env.ADDRESS_SCAN_RPC_PORT;
const scanUser = process.env.ADDRESS_SCAN_RPC_USER;
const scanPassword = process.env.ADDRESS_SCAN_RPC_PASSWORD;
const scanCookieFile = process.env.ADDRESS_SCAN_RPC_COOKIE_FILE;
const scanAuthConfigured = Boolean(scanUser || scanPassword || scanCookieFile);

if (scanEndpointConfigured && (!scanHost || !scanPort)) {
  throw new Error('ADDRESS_SCAN_RPC_HOST and ADDRESS_SCAN_RPC_PORT must be set together when configuring a dedicated scan RPC.');
}
if (scanAuthConfigured && !scanCookieFile && (!scanUser || !scanPassword)) {
  throw new Error('Set both ADDRESS_SCAN_RPC_USER and ADDRESS_SCAN_RPC_PASSWORD, or ADDRESS_SCAN_RPC_COOKIE_FILE.');
}

const scanRpc = Object.freeze({
  protocol: (process.env.ADDRESS_SCAN_RPC_PROTOCOL || mainRpc.protocol) === 'https' ? 'https' : 'http',
  host: normalizeRpcHost(scanHost || mainRpc.host),
  port: intEnv('ADDRESS_SCAN_RPC_PORT', mainRpc.port, 1, 65535),
  user: scanAuthConfigured ? scanUser || '' : mainRpc.user,
  password: scanAuthConfigured ? scanPassword || '' : mainRpc.password,
  cookieFile: scanAuthConfigured ? scanCookieFile || '' : mainRpc.cookieFile,
  credentialsEnvPrefix: scanAuthConfigured ? 'ADDRESS_SCAN_RPC' : 'RPC'
});

export const config = Object.freeze({
  host: process.env.HOST || '127.0.0.1',
  port: intEnv('PORT', 3001, 1, 65535),
  http: Object.freeze({
    trustedProxyIps: Object.freeze(csvEnv('TRUSTED_PROXY_IPS', '127.0.0.1,::1')),
    cloudflareCidrs: Object.freeze(csvEnv('CLOUDFLARE_CIDRS', DEFAULT_CLOUDFLARE_CIDRS)),
    googlebotCidrs: Object.freeze(csvEnv('GOOGLEBOT_CIDRS', DEFAULT_GOOGLEBOT_CIDRS)),
    jsonNavigationGuardEnabled: boolEnv('JSON_NAVIGATION_GUARD_ENABLED', true),
    diagnostics: Object.freeze({
      enabled: boolEnv('DIAGNOSTICS_ENABLED', true),
      summaryMs: intEnv('DIAGNOSTICS_SUMMARY_MS', 300000, 1000, 3600000)
    })
  }),
  rpc: mainRpc,
  addressScan: Object.freeze({
    rpc: scanRpc,
    enabled: boolEnv('ADDRESS_SCAN_ENABLED', true),
    maxQueue: intEnv('ADDRESS_SCAN_MAX_QUEUE', 32, 0, 256),
    queueTimeoutMs: intEnv('ADDRESS_SCAN_QUEUE_TIMEOUT_MS', 180000, 1000, 600000),
    cacheMs: intEnv('ADDRESS_SCAN_CACHE_MS', 300000, 1000, 86400000)
  }),
  falcon: Object.freeze({
    enabled: boolEnv('FALCON_ENABLED', false),
    testnet: boolEnv('FALCON_TESTNET', false),
    reinterpretP2sh: boolEnv('FALCON_REINTERPRET_P2SH', false),
    addressVersion: Object.freeze({
      mainnet: intEnv('FALCON_ADDRESS_VERSION_MAINNET', 95, 0, 255),
      testnet: intEnv('FALCON_ADDRESS_VERSION_TESTNET', 127, 0, 255)
    })
  }),
  ai: Object.freeze({
    enabled: boolEnv('AI_API_ENABLED', true),
    maxBodyBytes: intEnv('AI_MAX_BODY_BYTES', 32768, 1024, 262144),
    marketPriceUrl: process.env.AI_MARKET_PRICE_URL || ''
  }),
  externalAddressIndex: Object.freeze({
    enabled: boolEnv('ADDRESS_INDEX_API_ENABLED', true),
    apiBase: process.env.ADDRESS_INDEX_API_BASE || 'https://eiquidus.42-coin.org',
    timeoutMs: intEnv('ADDRESS_INDEX_API_TIMEOUT_MS', 10000, 1000, 30000)
  }),
  networkMap: Object.freeze({
    enabled: boolEnv('NETWORK_MAP_ENABLED', true),
    geoUrl: process.env.NETWORK_MAP_GEO_URL || 'https://hackmyip.com/api/bulk',
    geoCacheMs: intEnv('NETWORK_MAP_GEO_CACHE_MS', 86400000, 60000, 604800000),
    geoTimeoutMs: intEnv('NETWORK_MAP_GEO_TIMEOUT_MS', 12000, 1000, 60000)
  }),
  ipfs: Object.freeze({
    previewGateways: Object.freeze(csvEnv(
      'IPFS_PREVIEW_GATEWAYS',
      'https://ipfs.io,https://ipfs.filebase.io,https://gateway.pinata.cloud'
    ))
  }),
  markets: Object.freeze({
    enabled: boolEnv('MARKETS_ENABLED', true),
    nestexApiBase: process.env.NESTEX_API_BASE || 'https://api.nestex.one',
    gateviaApiBase: process.env.GATEVIA_API_BASE || 'https://api.gatevia.io',
    nofinexApiBase: process.env.NOFINEX_API_BASE || 'https://www.nofinex.com',
    nofinexEnabled: boolEnv('NOFINEX_ENABLED', false),
    altquickApiBase: process.env.ALTQUICK_API_BASE || 'https://altquick.com',
    dexscreenerApiBase: process.env.DEXSCREENER_API_BASE || 'https://api.dexscreener.com',
    raydiumApiBase: process.env.RAYDIUM_API_BASE || 'https://api-v3.raydium.io',
    xbtsApiBase: process.env.XBTS_API_BASE || 'https://api.xbts.io',
    xbtsEnabled: boolEnv('XBTS_ENABLED', false),
    coingeckoApiBase: process.env.COINGECKO_API_BASE || 'https://api.coingecko.com/api/v3',
    cacheMs: intEnv('MARKETS_CACHE_MS', 30000, 5000, 300000),
    bscRpcBase: process.env.BSC_RPC_BASE || 'https://bsc.publicnode.com',
    timeoutMs: intEnv('MARKETS_TIMEOUT_MS', 10000, 1000, 30000),
    historyFile: process.env.MARKETS_HISTORY_FILE || defaultMarketHistoryFile(),
    historySnapshotMs: intEnv('MARKETS_HISTORY_SNAPSHOT_MS', 3600000, 600000, 21600000),
    historyRetentionDays: intEnv('MARKETS_HISTORY_RETENTION_DAYS', 30, 7, 90)
  }),
  richlist: Object.freeze({
    file: process.env.RICHLIST_FILE || (fs.existsSync(stateDirPath())
      ? path.join(stateDirPath(), 'richlist.json')
      : path.resolve('data/richlist.json')),
    maxAgeMs: intEnv('RICHLIST_MAX_AGE_MS', 172800000, 60000, 604800000),
    scanTimeoutMs: intEnv('RICHLIST_SCAN_TIMEOUT_MS', 1800000, 60000, 7200000)
  }),
  recentBlocks: intEnv('RECENT_BLOCKS', 18, 5, 25),
  cacheMs: intEnv('CACHE_MS', 5000, 0, 60000),
  // Movement amount color thresholds (same semantics as eIquidus movement_table flags)
  movement: Object.freeze({
    lowWarning: Number(process.env.MOVEMENT_LOW_WARNING || 0.01),
    highWarning: Number(process.env.MOVEMENT_HIGH_WARNING || 0.1)
  })
});

export { loadDotEnv };
