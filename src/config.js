import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

// State dir lives at /var/lib/42-explorer. On first start after an upgrade the
// previous state directories are renamed into it, so market history and other
// snapshots survive the move; if rename is not permitted, fall back to reading
// the old directory in place.
function stateDirPath() {
  const preferred = '/var/lib/42-explorer';
  const previous = '/var/lib/42-coin-explorer-light';
  const legacy = '/var/lib/yerbas-explorer-light';
  if (fs.existsSync(preferred)) return preferred;
  for (const old of [previous, legacy]) {
    if (!fs.existsSync(old)) continue;
    try {
      fs.renameSync(old, preferred);
      return preferred;
    } catch {
      return old;
    }
  }
  return preferred;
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

export const config = Object.freeze({
  host: process.env.HOST || '127.0.0.1',
  port: intEnv('PORT', 3001, 1, 65535),
  rpc: Object.freeze({
    protocol: process.env.RPC_PROTOCOL === 'https' ? 'https' : 'http',
    host: process.env.RPC_HOST || '127.0.0.1',
    port: intEnv('RPC_PORT', 9998, 1, 65535),
    user: process.env.RPC_USER || '',
    password: process.env.RPC_PASSWORD || '',
    cookieFile: process.env.RPC_COOKIE_FILE || path.join(os.homedir(), '.42coin', '.cookie'),
    timeoutMs: intEnv('RPC_TIMEOUT_MS', 7000, 1000, 60000)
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
    altquickApiBase: process.env.ALTQUICK_API_BASE || 'https://altquick.com',
    dexscreenerApiBase: process.env.DEXSCREENER_API_BASE || 'https://api.dexscreener.com',
    raydiumApiBase: process.env.RAYDIUM_API_BASE || 'https://api-v3.raydium.io',
    xbtsApiBase: process.env.XBTS_API_BASE || 'https://api.xbts.io',
    coingeckoApiBase: process.env.COINGECKO_API_BASE || 'https://api.coingecko.com/api/v3',
    cacheMs: intEnv('MARKETS_CACHE_MS', 30000, 5000, 300000),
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
  recentBlocks: intEnv('RECENT_BLOCKS', 12, 5, 25),
  cacheMs: intEnv('CACHE_MS', 5000, 0, 60000)
});

export { loadDotEnv };
