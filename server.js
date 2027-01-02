import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { AddressReceived } from './src/address-received.js';
import { createTimedCache } from './src/timed-cache.js';
import QRCode from 'qrcode';
import { decodeBlockTransactions, enrichTransaction, enrichTransactionSpendStatus, fromDuffs, outputDestinations, recentMovementBlocks, toDuffs } from './src/chain-tools.js';
import { base58CheckDecode, falconAddressFromP2sh, normalizeTransactionAddresses, scriptAddresses } from './src/falcon.js';
import { NetworkHistory } from './src/network-history.js';
import {
  BASELINE_WINDOW_SECONDS,
  buildMarketBaseline,
  buildNetworkBaseline,
  buildReferenceBaseline,
  metricNumber as telemetryMetricNumber
} from './src/telemetry-baseline.js';
import http from 'node:http';
import { BlockList, isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AiToolError, AI_API_VERSION, AI_PROTOCOL, AI_TOOL_DEFINITIONS, createAiGateway } from './src/ai.js';
import { lastXeggeXSend } from './src/address-watch.js';
import { normalizeWalletRichlist, readRichlist, validateRichlist } from './src/richlist.js';
import { addressActivity, filterZeroUtxos, recentAddressHistory } from './src/address-activity.js';
import { DiskImageCache } from './src/disk-image-cache.js';
import { metadataImageTarget } from './src/ipfs-metadata.js';
import { ImageCache } from './src/image-cache.js';
import { config } from './src/config.js';
import { batchVerbose, callVerbose, RpcError, CoreRpc } from './src/rpc.js';
import { classifySearchInput } from './src/search.js';
import { RequestDiagnostics } from './src/request-diagnostics.js';
import { LoadDiagnostics, currentRpcSource, runWithRpcRoute } from './src/load-diagnostics.js';
import { isJsonNavigationApiProbe } from './src/request-guard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, 'public');

// Build version = short hash of the current git HEAD, resolved once at startup.
// The footer version and asset ?v= cache-busters are injected from this at render time.
function resolveBuildVersion() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch { /* fall through to .git parsing */ }
  try {
    const head = fsSync.readFileSync(path.join(__dirname, '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head.slice(0, 7);
    const ref = head.slice(4).trim();
    try {
      return fsSync.readFileSync(path.join(__dirname, '.git', ref), 'utf8').trim().slice(0, 7);
    } catch { /* packed-refs fallback */ }
    const packed = fsSync.readFileSync(path.join(__dirname, '.git', 'packed-refs'), 'utf8');
    const line = packed.split('\n').find(l => l.endsWith(' ' + ref));
    if (line) return line.split(' ')[0].slice(0, 7);
  } catch { /* not a git checkout */ }
  return 'dev';
}
const BUILD_VERSION = resolveBuildVersion();
const loadDiagnostics = config.http.diagnostics.enabled ? new LoadDiagnostics() : null;
const recordRpc = (client, methods, details = {}) => {
  if (!loadDiagnostics) return;
  loadDiagnostics.recordRpc(client, methods, { ...details, ...currentRpcSource() });
};
const rpc = new CoreRpc({
  ...config.rpc,
  onRpcRequest: (methods, details) => recordRpc('main', methods, details)
});
const scanRpc = new CoreRpc({
  ...config.rpc,
  ...config.addressScan.rpc,
  maxConcurrent: 1,
  maxQueue: config.addressScan.maxQueue,
  queueTimeoutMs: config.addressScan.queueTimeoutMs,
  onRpcRequest: (methods, details) => recordRpc('scan', methods, details),
  onRpcQueueEvent: event => loadDiagnostics?.recordRpcQueueEvent('scan', event)
});
const cached = createTimedCache();
const cachedPeerSnapshot = createTimedCache(1);
const requestDiagnostics = config.http.diagnostics.enabled
  ? new RequestDiagnostics({ windowMs: config.http.diagnostics.summaryMs })
  : null;
const PEER_REFRESH_MS = 15 * 60 * 1000;
const peerIps = new Set();
const receivedAddresses = [...new Set((process.env.ADDRESS_UTXO_ONLY || '').split(',').map(value => value.trim()).filter(value => /^[A-Za-z0-9]{20,64}$/.test(value)))].slice(0, 16);
const addressReceived = new AddressReceived(process.env.ADDRESS_RECEIVED_DIR || '/var/lib/42-explorer/address-received');
const networkGeoCache = new Map();

// Manual geolocation corrections for IP ranges that the provider misplaces (verified by node operators).
// Keys: exact IP or /24 CIDR. Shown as region-level location without a misleading city name.
const GEO_OVERRIDES = new Map([
  ['24.52.248.0/24', {
    latitude: 42.4046,
    longitude: -82.0819,
    city: 'Chatham',
    region: null,
    countryCode: 'CA',
    country: 'Canada',
    isp: 'TekSavvy Solutions, Inc.',
    asn: null
  }]
]);

function geoOverrideFor(ip) {
  const direct = GEO_OVERRIDES.get(ip);
  if (direct) return { ...direct, ip };
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  const cidr = GEO_OVERRIDES.get(parts.slice(0, 3).join('.') + '.0/24');
  return cidr ? { ...cidr, ip } : null;
}
const previousOutputCache = new Map();
function cachedPreviousOutput(key, ttl, producer) {
  const entry = previousOutputCache.get(key);
  if (entry && entry.expires > Date.now()) return entry.promise;
  previousOutputCache.delete(key);
  while (previousOutputCache.size >= 64) previousOutputCache.delete(previousOutputCache.keys().next().value);
  const promise = Promise.resolve().then(producer).catch(error => { previousOutputCache.delete(key); throw error; });
  previousOutputCache.set(key, { expires: Date.now() + ttl, promise });
  return promise;
}
const networkHistory = new NetworkHistory(process.env.NETWORK_HISTORY_FILE || path.join(path.dirname(config.markets.historyFile), 'network-history.json'));
const ipfsImageCache = new ImageCache();
const ipfsDiskCache = new DiskImageCache(process.env.IPFS_IMAGE_CACHE_DIR || '/var/lib/42-explorer/ipfs-images');

function securityHeaders(extra = {}) {
  return {
    'content-security-policy': "default-src 'self'; script-src 'self' 'sha256-5qAQUAklrqMfn+B4fRV/VzeXqj5uttX1mAtMGR0cYVw='; style-src 'self'; connect-src 'self'; img-src 'self' data: https://ipfs.io https://upload.wikimedia.org https://flagcdn.com; frame-src https://ipfs.io; base-uri 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    ...extra
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, securityHeaders({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'content-length': Buffer.byteLength(body)
  }));
  res.end(body);
}

function sendText(res, status, data) {
  const body = String(data ?? '');
  res.writeHead(status, securityHeaders({
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'content-length': Buffer.byteLength(body)
  }));
  res.end(body);
}

const IPFS_PREVIEW_MAX_BYTES = 64 * 1024 * 1024;
const IPFS_PREVIEW_TIMEOUT_MS = 45000;

function validIpfsCid(value) {
  return /^[A-Za-z0-9]{32,128}$/.test(String(value || ''));
}

function safeImageContentType(buffer, upstreamType = '') {
  const reported = String(upstreamType).split(';', 1)[0].trim().toLowerCase();
  const allowed = new Set([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/avif'
  ]);
  if (allowed.has(reported)) return reported;

  if (buffer.length >= 8
      && buffer[0] === 0x89
      && buffer[1] === 0x50
      && buffer[2] === 0x4e
      && buffer[3] === 0x47
      && buffer[4] === 0x0d
      && buffer[5] === 0x0a
      && buffer[6] === 0x1a
      && buffer[7] === 0x0a) {
    return 'image/png';
  }

  if (buffer.length >= 3
      && buffer[0] === 0xff
      && buffer[1] === 0xd8
      && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  if (buffer.length >= 6) {
    const signature = buffer.subarray(0, 6).toString('ascii');
    if (signature === 'GIF87a' || signature === 'GIF89a') {
      return 'image/gif';
    }
  }

  if (buffer.length >= 12
      && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
      && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }

  if (buffer.length >= 12
      && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') {
      return 'image/avif';
    }
  }

  return null;
}

async function readResponseLimited(response, maxBytes) {
  const declared = Number.parseInt(response.headers.get('content-length') || '', 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    const error = new Error('IPFS image exceeds the preview size limit.');
    error.status = 413;
    throw error;
  }

  const chunks = [];
  let total = 0;

  for await (const chunk of response.body || []) {
    const buffer = Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      const error = new Error('IPFS image exceeds the preview size limit.');
      error.status = 413;
      throw error;
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks, total);
}

const IPFS_DIRECTORY_MAX_BYTES = 2 * 1024 * 1024;
const IPFS_DIRECTORY_TAR_MAX_BYTES = 96 * 1024 * 1024;
const IPFS_IMAGE_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|avif)$/i;

function ipfsDirectoryImagePath(html, cid) {
  const hrefPattern = /href\s*=\s*["']([^"'#]+)["']/gi;
  const expectedPrefix = '/ipfs/' + cid + '/';
  let match;

  while ((match = hrefPattern.exec(String(html))) !== null) {
    let rawHref = match[1].replace(/&amp;/g, '&').trim();
    if (!rawHref) continue;

    let relativePath = null;

    try {
      const absolute = new URL(rawHref);
      let pathname = decodeURIComponent(absolute.pathname);
      if (pathname.startsWith(expectedPrefix)) {
        relativePath = pathname.slice(expectedPrefix.length);
      }
    } catch {
      rawHref = rawHref.split(/[?#]/, 1)[0];
      try {
        rawHref = decodeURIComponent(rawHref);
      } catch {
        continue;
      }

      if (rawHref.startsWith(expectedPrefix)) {
        relativePath = rawHref.slice(expectedPrefix.length);
      } else if (!rawHref.startsWith('/') && !rawHref.includes('://')) {
        relativePath = rawHref.replace(/^\.\//, '');
      }
    }

    if (!relativePath || relativePath.includes('..')) continue;
    if (!IPFS_IMAGE_EXTENSIONS.test(relativePath)) continue;

    return relativePath;
  }

  return null;
}

function ipfsGatewayUrl(gateway, cid, relativePath = null, format = null) {
  const suffix = relativePath
    ? '/' + relativePath.split('/').map((part) => encodeURIComponent(part)).join('/')
    : '';
  const url = new URL(
    String(gateway).replace(/\/+$/, '')
      + '/ipfs/'
      + encodeURIComponent(cid)
      + suffix
  );
  if (format) url.searchParams.set('format', format);
  return url;
}

async function cancelResponseBody(response) {
  try {
    await response?.body?.cancel();
  } catch {
    // Ignore cleanup failures while trying the next public gateway.
  }
}

// Bound each gateway attempt so a stalled host cannot starve the fallbacks.
async function fetchIpfsGateway(url, options) {
  const controller = new AbortController();
  const parentSignal = options.signal;
  const abort = () => controller.abort();
  if (parentSignal?.aborted) abort();
  else parentSignal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 8000);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchIpfsPreviewResponse(cid, relativePath, signal) {
  let lastStatus = null;
  let lastError = null;

  for (const gateway of config.ipfs.previewGateways) {
    try {
      const response = await fetchIpfsGateway(ipfsGatewayUrl(gateway, cid, relativePath), {
        headers: {
          accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,text/html;q=0.2,*/*;q=0.1',
          'user-agent': '42-coin-Explorer-Light/1.0'
        },
        redirect: 'follow',
        signal
      });

      if (response.ok) {
        return { response, gateway };
      }

      lastStatus = response.status;
      await cancelResponseBody(response);
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
    }
  }

  const error = new Error(
    lastStatus !== null
      ? 'All IPFS gateways failed; last HTTP ' + lastStatus + '.'
      : (lastError?.message || 'All IPFS gateways failed.')
  );
  error.status = 502;
  throw error;
}

function tarOctal(buffer, start, length) {
  const raw = buffer
    .subarray(start, start + length)
    .toString('ascii')
    .replace(/\0.*$/, '')
    .trim();

  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 8);
  return Number.isFinite(parsed) ? parsed : null;
}

function tarString(buffer, start, length) {
  return buffer
    .subarray(start, start + length)
    .toString('utf8')
    .replace(/\0.*$/, '');
}

function ipfsTarFirstImage(buffer) {
  let offset = 0;

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;

    const name = tarString(header, 0, 100);
    const prefix = tarString(header, 345, 155);
    const fullName = prefix ? prefix + '/' + name : name;
    const size = tarOctal(header, 124, 12);
    const typeFlag = String.fromCharCode(header[156] || 0);

    if (size === null || size < 0) return null;

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > buffer.length) return null;

    const regularFile = typeFlag === '\0' || typeFlag === '0';
    if (regularFile && IPFS_IMAGE_EXTENSIONS.test(fullName)) {
      const data = buffer.subarray(dataStart, dataEnd);
      const contentType = safeImageContentType(data, '');
      if (contentType) {
        return {
          name: fullName,
          contentType,
          data
        };
      }
    }

    offset = dataStart + (Math.ceil(size / 512) * 512);
  }

  return null;
}

async function fetchIpfsDirectoryTarImage(cid, signal) {
  for (const gateway of config.ipfs.previewGateways) {
    let response;

    try {
      response = await fetchIpfsGateway(ipfsGatewayUrl(gateway, cid, null, 'tar'), {
        headers: {
          accept: 'application/x-tar,application/octet-stream;q=0.9,*/*;q=0.1',
          'user-agent': '42-coin-Explorer-Light/1.0'
        },
        redirect: 'follow',
        signal
      });

      if (!response.ok) {
        await cancelResponseBody(response);
        continue;
      }

      const tar = await readResponseLimited(response, IPFS_DIRECTORY_TAR_MAX_BYTES);
      const image = ipfsTarFirstImage(tar);
      if (image) {
        return {
          ...image,
          gateway
        };
      }
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }

  return null;
}

function sendCachedIpfsImage(req, res, image) {
  res.writeHead(200, securityHeaders({
    'content-type': image.contentType,
    'cache-control': 'public, max-age=86400, immutable',
    'content-length': image.data.length,
    'content-disposition': 'inline',
    'cross-origin-resource-policy': 'same-origin',
    'x-ipfs-gateway': new URL(image.gateway).host
  }));
  return res.end(req.method === 'HEAD' ? undefined : image.data);
}

async function sendIpfsImagePreview(req, res, cid) {
  if (!validIpfsCid(cid)) {
    return sendJson(res, 400, { error: 'Invalid IPFS CID.' });
  }

  const cachedImage = ipfsImageCache.get(cid);
  if (cachedImage) return sendCachedIpfsImage(req, res, cachedImage);
  const diskImage = await ipfsDiskCache.get(cid);
  if (diskImage && safeImageContentType(diskImage.data, '') === diskImage.contentType) {
    ipfsImageCache.set(cid, diskImage);
    return sendCachedIpfsImage(req, res, diskImage);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IPFS_PREVIEW_TIMEOUT_MS);

  try {
    let fetchResult = await fetchIpfsPreviewResponse(cid, null, controller.signal);
    let response = fetchResult.response;
    let gatewayUsed = fetchResult.gateway;

    let data = await readResponseLimited(response, IPFS_PREVIEW_MAX_BYTES);
    let contentType = safeImageContentType(
      data,
      response.headers.get('content-type') || ''
    );

    if (!contentType) {
      const upstreamType = String(response.headers.get('content-type') || '').toLowerCase();
      let resolved = false;
      const target = metadataImageTarget(data, cid);
      if (target) {
        const result = await fetchIpfsPreviewResponse(target.cid, target.path, controller.signal);
        const imageData = await readResponseLimited(result.response, IPFS_PREVIEW_MAX_BYTES);
        const imageType = safeImageContentType(imageData, '');
        if (imageType) {
          data = imageData; contentType = imageType; gatewayUsed = result.gateway; resolved = true;
        }
      }

      if (!resolved && upstreamType.includes('text/html') && data.length <= IPFS_DIRECTORY_MAX_BYTES) {
        const imagePath = ipfsDirectoryImagePath(data.toString('utf8'), cid);

        if (imagePath) {
          fetchResult = await fetchIpfsPreviewResponse(cid, imagePath, controller.signal);
          response = fetchResult.response;
          gatewayUsed = fetchResult.gateway;
          data = await readResponseLimited(response, IPFS_PREVIEW_MAX_BYTES);
          contentType = safeImageContentType(
            data,
            response.headers.get('content-type') || ''
          );
          resolved = Boolean(contentType);
        }
      }

      if (!resolved) {
        const tarImage = await fetchIpfsDirectoryTarImage(cid, controller.signal);
        if (tarImage) {
          data = tarImage.data;
          contentType = tarImage.contentType;
          gatewayUsed = tarImage.gateway;
          resolved = true;
        }
      }

      if (!resolved || !contentType) {
        return sendJson(res, 415, {
          error: 'IPFS content does not contain a supported image preview.'
        });
      }
    }

    const image = { data, contentType, gateway: gatewayUsed };
    ipfsImageCache.set(cid, image);
    void ipfsDiskCache.set(cid, image);
    return sendCachedIpfsImage(req, res, image);
  } catch (error) {
    if (error?.name === 'AbortError') {
      return sendJson(res, 504, { error: 'IPFS gateway request timed out.' });
    }
    return sendJson(res, error?.status || 502, {
      error: error?.message || 'Unable to load IPFS image preview.'
    });
  } finally {
    clearTimeout(timer);
  }
}

function apiInt(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}


const ai = createAiGateway({
  rpc,
  scanRpc,
  cached,
  lifetimeReceived: address => receivedAddresses.includes(address) ? cachedPreviousOutput('received-snapshot:' + address, 15000, () => addressReceived.snapshot(rpc, address)) : null,
  marketPriceUrl: config.ai.marketPriceUrl
});

function isHash(value) {
  return /^[0-9a-fA-F]{64}$/.test(value);
}

function isAiPath(pathname) {
  return pathname === '/.well-known/42-coin-ai.json'
    || pathname === '/api/ai/v1/status'
    || pathname === '/api/ai/v1/tools'
    || pathname === '/api/ai/v1/query'
    || pathname === '/api/ai/status'
    || pathname === '/api/ai/tools'
    || pathname === '/api/ai/query'
    || pathname === '/ext/ai/status'
    || pathname === '/ext/ai/query';
}

function normalizeRequestIp(value) {
  const ip = String(value || '').trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const normalized = mapped ? mapped[1] : ip;
  return isIP(normalized) ? normalized : '';
}

function createIpMatcher(cidrs) {
  const lists = { 4: new BlockList(), 6: new BlockList() };
  for (const cidr of cidrs) {
    const parts = String(cidr || '').trim().split('/');
    if (parts.length > 2 || (parts.length === 2 && !/^\d+$/.test(parts[1]))) continue;
    const network = normalizeRequestIp(parts[0]);
    const version = isIP(network);
    if (!version) continue;
    const bits = version === 4 ? 32 : 128;
    const prefix = parts.length === 1 ? bits : Number(parts[1]);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) continue;
    lists[version].addSubnet(network, prefix, version === 4 ? 'ipv4' : 'ipv6');
  }
  return value => {
    const ip = normalizeRequestIp(value);
    const version = isIP(ip);
    return version ? lists[version].check(ip, version === 4 ? 'ipv4' : 'ipv6') : false;
  };
}

const ipMatcherCache = new Map();

function ipMatchesCidr(value, cidr) {
  const key = String(cidr);
  let matcher = ipMatcherCache.get(key);
  if (!matcher) {
    matcher = createIpMatcher([key]);
    ipMatcherCache.set(key, matcher);
  }
  return matcher(value);
}

const googlebotIpMatcher = createIpMatcher(config.http.googlebotCidrs || []);

function requestLogIp(value) {
  const ip = normalizeRequestIp(value) || String(value || 'unknown');
  const tags = [];
  if (googlebotIpMatcher(ip)) tags.push('[googlebot]');
  if (peerIps.has(ip)) tags.push('<<<[42 node]>>>');
  return ip + (tags.length ? ' ' + tags.join(',') : '');
}

function requestLogHeader(value, maxLength) {
  const text = String(value || '').trim();
  if (!text) return '';
  const truncated = text.length > maxLength ? text.slice(0, maxLength - 1) + '…' : text;
  return JSON.stringify(truncated);
}

function requestLogTimestamp(enabled) {
  return enabled ? new Date().toISOString() + ' ' : '';
}

function requestLogUserAgent(value, diagnosticsEnabled = false) {
  const userAgent = String(value || '');
  if (diagnosticsEnabled) return userAgent;
  return userAgent
    .replace(/\b(?:Windows NT|WinNT) [^;)]+;\s*/g, '')
    .replace(/\bWindows NT\b/g, 'WinNT')
    .replace(/\s*\(KHTML, like Gecko\)/g, '')
    .replace(
      /\b(HeadlessChrome|Chrome|Chromium|CriOS|Firefox|FxiOS|Edg|EdgA|EdgiOS|OPR|Opera|SamsungBrowser|AppleWebKit|Safari|Version)\/(\d+)(?:\.\d+)+/g,
      '$1/$2'
    )
    .replace(/\bAppleWebKit\b/g, 'AppleWK');
}

function requestLogMetadata(req, diagnosticsEnabled = false) {
  const fields = [
    ['ua', requestLogUserAgent(req.headers?.['user-agent'], diagnosticsEnabled), 512]
  ];
  if (diagnosticsEnabled) {
    fields.push(
      ['accept', req.headers?.accept, 256],
      ['sec-fetch-site', req.headers?.['sec-fetch-site'], 64],
      ['sec-fetch-mode', req.headers?.['sec-fetch-mode'], 64],
      ['sec-fetch-dest', req.headers?.['sec-fetch-dest'], 64]
    );
  }
  fields.push(['ref', req.headers?.referer, 1024]);
  return fields.map(([name, value, maxLength]) => {
    const formatted = requestLogHeader(value, maxLength);
    return formatted ? ' ' + name + '=' + formatted : '';
  }).join('');
}

function requestClientIp(req) {
  const socketIp = normalizeRequestIp(req.socket?.remoteAddress);
  const cloudflareIp = normalizeRequestIp(req.headers['cf-connecting-ip']);
  const cloudflareProxy = socketIp && cloudflareIp
    && (config.http.cloudflareCidrs || []).some(cidr => ipMatchesCidr(socketIp, cidr));
  if (cloudflareProxy) return cloudflareIp;

  const trustedProxy = socketIp && config.http.trustedProxyIps.some(proxy => ipMatchesCidr(socketIp, proxy));
  if (trustedProxy) {
    const proxyIp = normalizeRequestIp(req.headers['x-real-ip']);
    if (proxyIp) return proxyIp;
  }
  return socketIp || 'unknown';
}

function isAiQueryPath(pathname) {
  return pathname === '/api/ai/v1/query'
    || pathname === '/api/ai/query'
    || pathname === '/ext/ai/query';
}

async function readJsonBody(req, maxBytes) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new AiToolError('AI query body exceeds the configured size limit.', {
        code: 'BODY_TOO_LARGE',
        status: 413
      });
    }
    chunks.push(chunk);
  }

  if (!chunks.length) return {};

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AiToolError('AI query body must contain valid JSON.', {
      code: 'INVALID_JSON',
      status: 400
    });
  }
}

async function blockHashFromIdentifier(identifier) {
  if (/^\d+$/.test(identifier)) {
    const height = Number.parseInt(identifier, 10);
    if (!Number.isSafeInteger(height) || height < 0) throw new RpcError('Invalid block height.', { code: -8 });
    return rpc.call('getblockhash', [height]);
  }
  if (!isHash(identifier)) throw new RpcError('Invalid block hash.', { code: -8 });
  return identifier.toLowerCase();
}

// Attach block consensus to a transaction so PoS stake transactions are identifiable.
async function withBlockConsensus(rpcClient, tx) {
  const blockhash = tx?.blockhash || tx?.blockHash;
  if (!blockhash || typeof blockhash !== 'string' || !isHash(blockhash)) return tx;
  try {
    const block = await cached('block-flags:' + blockhash, 60000, () => callVerbose(rpcClient, 'getblock', blockhash, 1));
    return { ...tx, pos: String(block?.flags || '').includes('proof-of-stake') };
  } catch {
    return tx;
  }
}

// t42 has no getblockchaininfo/getmempoolinfo; treat -32601 as "absent".
async function rpcOptional(method, ...params) {
  try {
    return await rpc.call(method, ...params);
  } catch (error) {
    if (error && (error.code === -32601 || /method not found/i.test(error.message || ''))) return null;
    throw error;
  }
}

async function statusPayload() {
  const [chain, network, mempool] = await Promise.all([
    rpcOptional('getblockchaininfo'),
    rpcOptional('getnetworkinfo'),
    rpcOptional('getmempoolinfo')
  ]);

  return {
    chain: chain?.chain ?? null,
    blocks: chain?.blocks ?? null,
    headers: chain?.headers ?? null,
    bestBlockHash: chain?.bestblockhash ?? null,
    difficulty: chain?.difficulty ?? null,
    verificationProgress: chain?.verificationprogress ?? null,
    initialBlockDownload: chain?.initialblockdownload ?? null,
    network: network ? {
      version: network.version,
      subversion: network.subversion,
      protocolVersion: network.protocolversion,
      connections: network.connections,
      relayFee: network.relayfee
    } : null,
    mempool: mempool ? {
      transactions: mempool.size,
      bytes: mempool.bytes,
      usage: mempool.usage
    } : null
  };
}

// Verbose block fetch. t42 quirk: some getblock calls only accept boolean verbosity
// (then tx arrive as txids, undecodable without txindex), others accept int 2 (raw tx
// hex). So: callVerbose first; if any tx entry is a 64-hex txid, refetch with strict
// int 2 and keep whichever reply carries decodable tx.
async function getBlocksVerbose2(hashes) {
  const out = new Array(hashes.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, hashes.length) }, async () => {
    while (cursor < hashes.length) {
      const i = cursor++;
      let block = null;
      for (let attempt = 0; attempt < 2 && !block; attempt++) {
        try { block = await callVerbose(rpc, 'getblock', hashes[i], 2, 90000); } catch { /* retry */ }
      }
      if (!block) continue;
      const txidEntries = Array.isArray(block.tx) && block.tx.some((e) => typeof e === 'string' && /^[0-9a-f]{64}$/i.test(e));
      if (txidEntries) {
        try {
          const strict = await rpc.call('getblock', [hashes[i], 2], 90000);
          const strictOk = Array.isArray(strict?.tx) && !strict.tx.some((e) => typeof e === 'string' && /^[0-9a-f]{64}$/i.test(e));
          if (strictOk) block = strict;
        } catch { /* keep callVerbose result */ }
      }
      out[i] = block;
    }
  });
  await Promise.all(workers);
  return out;
}

// Decode only the coinbase (tx[0]) of each block, in small batches (42d RPC backlog is tiny).
async function decodeCoinbases(blocks) {
  // Decode tx[0] (coinbase) and tx[1] (coinstake for PoS) when they are raw hex strings.
  const jobs = [];
  const txidJobs = [];
  blocks.forEach((block, i) => {
    if (!Array.isArray(block?.tx)) return;
    for (const pos of [0, 1]) {
      const entry = block.tx[pos];
      if (typeof entry !== 'string' || !/^[0-9a-f]+$/i.test(entry)) continue;
      if (entry.length === 64) txidJobs.push([i, pos, entry, block.hash]);
      else jobs.push([i, pos, entry]);
    }
  });
  for (let start = 0; start < jobs.length; start += 20) {
    const chunk = jobs.slice(start, start + 20);
    const decoded = await rpc.batch(chunk.map(([, , hex]) => ({ method: 'decoderawtransaction', params: [hex] }))).catch(() => []);
    chunk.forEach(([i, pos], k) => { if (decoded[k]) blocks[i].tx[pos] = decoded[k]; });
  }
  for (let start = 0; start < txidJobs.length; start += 4) {
    const chunk = txidJobs.slice(start, start + 4);
    const decoded = await Promise.all(chunk.map(([, , txid, hash]) => decodeBlockTransactions(rpc, { tx: [txid], hash })));
    chunk.forEach(([i, pos], k) => {
      const tx = decoded[k]?.[0];
      if (tx) blocks[i].tx[pos] = tx;
    });
  }
  return blocks;
}

// Miner address of a decoded block: PoW -> coinbase (tx[0]) output with an address;
// PoS coinbase is nonstandard, the stake reward is paid by coinstake (tx[1]).
function blockMiners(block) {
  const isPos = String(block?.flags || '').includes('proof-of-stake');
  const sourceTx = Array.isArray(block?.tx) ? (isPos ? (block.tx[1] ?? block.tx[0]) : block.tx[0]) : null;
  if (!Array.isArray(sourceTx?.vout)) return [];
  const addresses = sourceTx.vout.flatMap((vout) => outputDestinations(vout) || []);
  return [...new Set(addresses.filter((address) => typeof address === 'string' && address))];
}

function blockMiner(block) {
  return blockMiners(block)[0] ?? null;
}

async function recentBlocks(limit, offset = 0) {
  const tip = await rpc.call('getblockcount');
  const safeOffset = Math.max(0, offset);
  if (safeOffset > tip) return [];
  const start = tip - safeOffset;
  const heights = Array.from({ length: Math.min(limit, start + 1) }, (_, i) => start - i);
  const hashes = await rpc.batch(heights.map((height) => ({ method: 'getblockhash', params: [height] })));
  // Verbosity 2 so the coinbase tx is included without needing txindex.
  // Some builds return block.tx as strings even at verbosity 2; decode those.
  const rawBlocks = await getBlocksVerbose2(hashes);
  const blocks = await Promise.all(rawBlocks.map(async (block) => block ? (block.tx = await decodeBlockTransactions(rpc, block), block) : null));
  const statsList = await rpc.batch(hashes.map((hash) => ({ method: 'getblockstats', params: [hash] }))).catch(() => []);

  return blocks.map((block, index) => {
    if (!block) return { height: heights[index], hash: hashes[index], time: null, confirmations: null, transactions: null, inputs: null, size: null, difficulty: null, flags: null, previousBlockHash: null, miner: null };
    return {
      height: block.height ?? heights[index],
      hash: block.hash ?? hashes[index],
      time: block.time,
      confirmations: block.confirmations,
      transactions: Array.isArray(block.tx) ? block.tx.length : (block.nTx ?? null),
      inputs: statsList[index]?.ins ?? null,
      size: block.size,
      difficulty: block.difficulty,
      flags: block.flags ?? null,
      previousBlockHash: block.previousblockhash ?? null,
      miner: blockMiner(block)
    };
  });
}

// Chainz-style extraction stats: recent blocks with reward, type and miner.
async function extractionData(limit = 100) {
  const tip = await rpc.call('getblockcount');
  const count = Math.min(limit, tip + 1);
  const heights = Array.from({ length: count }, (_, i) => tip - i);
  const hashes = await rpc.batch(heights.map((height) => ({ method: 'getblockhash', params: [height] })));
  const rawBlocks = await getBlocksVerbose2(hashes);
  const blocks = await decodeCoinbases(rawBlocks.filter(Boolean));
  return blocks.map((block, index) => {
    const miners = blockMiners(block);
    return {
      ...(block || {}),
      height: block?.height ?? heights[index],
      hash: block?.hash ?? hashes[index],
      time: block?.time ?? null,
      consensus: String(block?.flags || '').includes('proof-of-stake') ? 'pos' : 'pow',
      transactions: Array.isArray(block?.tx) ? block.tx.length : (block?.nTx ?? null),
      // t42 getblockstats is unavailable; the block header carries the minted amount.
      rewardYerb: block?.mint != null ? String(block.mint) : null,
      miner: miners[0] ?? null,
      miners
    };
  });
}

async function recentTransactions(limit = 50, blockLimit = 8, blockOffset = 0) {
  const tip = await rpc.call('getblockcount');
  const safeOffset = Math.max(0, Number(blockOffset) || 0);
  if (safeOffset > tip) {
    return {
      tip,
      blockOffset: safeOffset,
      blocksScanned: 0,
      items: []
    };
  }

  const startHeight = tip - safeOffset;
  const heights = Array.from(
    { length: Math.min(blockLimit, startHeight + 1) },
    (_, index) => startHeight - index
  );
  const hashes = await batchVerbose(rpc,
    heights.map((height) => ({ method: 'getblockhash', params: [height] }))
  );
  const blocks = await getBlocksVerbose2(hashes);
  await Promise.all(blocks.map(async block => {
    if (block && Array.isArray(block.tx)) block.tx = await decodeBlockTransactions(rpc, block);
  }));

  const items = [];
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    const transactions = Array.isArray(block?.tx) ? block.tx : [];

    for (let txIndex = 0; txIndex < transactions.length; txIndex += 1) {
      const tx = transactions[txIndex];
      if (!tx || typeof tx !== 'object' || !tx.txid) continue;

      const inputs = Array.isArray(tx.vin) ? tx.vin : [];
      const outputs = Array.isArray(tx.vout) ? tx.vout : [];
      const totalOutput = outputs.reduce(
        (sum, vout) => sum + Number(vout?.value || 0),
        0
      );

      items.push({
        txid: tx.txid,
        blockHash: block.hash || hashes[blockIndex],
        blockHeight: block.height ?? heights[blockIndex],
        blockTime: block.time ?? tx.blocktime ?? null,
        confirmations: block.confirmations ?? null,
        index: txIndex,
        coinbase: inputs.some((vin) => Boolean(vin?.coinbase)),
        pos: String(block.flags || '').includes('proof-of-stake'),
        inputs: inputs.length,
        outputs: outputs.length,
        totalOutput,
        size: tx.size ?? null
      });

      if (items.length >= limit) {
        return {
          tip,
          blockOffset: safeOffset,
          blocksScanned: blockIndex + 1,
          items
        };
      }
    }
  }

  return {
    tip,
    blockOffset: safeOffset,
    blocksScanned: blocks.length,
    items
  };
}

async function handleAi(req, res, url) {
  if (!config.ai.enabled) {
    return sendJson(res, 404, { error: 'Not found.' });
  }

  if (url.pathname === '/.well-known/42-coin-ai.json') {
    if (!['GET', 'HEAD'].includes(req.method || '')) {
      return sendJson(res, 405, { error: 'Method not allowed.' });
    }
    return sendJson(res, 200, ai.manifest());
  }

  if (url.pathname === '/api/ai/v1/status' || url.pathname === '/api/ai/status' || url.pathname === '/ext/ai/status') {
    if (!['GET', 'HEAD'].includes(req.method || '')) {
      return sendJson(res, 405, { error: 'Method not allowed.' });
    }
    return sendJson(res, 200, await ai.status());
  }

  if (url.pathname === '/api/ai/v1/tools' || url.pathname === '/api/ai/tools') {
    if (!['GET', 'HEAD'].includes(req.method || '')) {
      return sendJson(res, 405, { error: 'Method not allowed.' });
    }
    return sendJson(res, 200, {
      protocol: AI_PROTOCOL,
      version: AI_API_VERSION,
      readOnly: true,
      tools: AI_TOOL_DEFINITIONS
    });
  }

  if (isAiQueryPath(url.pathname)) {
    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Method not allowed. AI tool invocation requires POST.' });
    }

    const body = await readJsonBody(req, config.ai.maxBodyBytes);
    const tool = body.tool || body.name || (typeof body.query === 'string' ? body.query : '');
    const args = body.arguments || body.args || body.params || {};
    const result = await ai.invoke(tool, args);
    return sendJson(res, 200, result);
  }

  return sendJson(res, 404, { error: 'AI route not found.' });
}

function serviceHost(value) {
  const text = String(value || '').trim();
  if (!text) return '';

  if (text.startsWith('[')) {
    const end = text.indexOf(']');
    return end > 1 ? text.slice(1, end) : '';
  }

  const firstColon = text.indexOf(':');
  const lastColon = text.lastIndexOf(':');

  if (firstColon > 0 && firstColon === lastColon) {
    return text.slice(0, lastColon);
  }

  return text;
}

function isLoopbackPeer(peer) {
  const host = normalizeRequestIp(serviceHost(peer?.address || peer?.host || ''));
  return host === '127.0.0.1' || host === '::1';
}

function isPublicIp(ip) {
  const version = isIP(ip);
  if (!version) return false;

  if (version === 4) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;

    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a >= 224) return false;
    return true;
  }

  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return false;
  if (lower.startsWith('fe80:')) return false;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return false;
  if (lower.startsWith('2001:db8:')) return false;
  return true;
}

function normalizeGeoResult(row) {
  if (!row || typeof row !== 'object') return null;

  const location = row.location && typeof row.location === 'object' ? row.location : row;
  const ip = row.ip || row.query || row.address || null;
  const latitude = Number(location.latitude ?? location.lat);
  const longitude = Number(location.longitude ?? location.lon ?? location.lng);

  if (!ip || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  return {
    ip: String(ip),
    latitude,
    longitude,
    city: location.city || row.city || null,
    region: location.region || location.region_name || row.region || row.regionName || null,
    countryCode: location.country || location.country_code || row.countryCode || row.country_code || null,
    country: location.country_name || row.country || row.country_name || location.country || null,
    isp: row.network?.isp || row.isp || row.org || null,
    asn: row.network?.asn || row.asn || null
  };
}

async function geolocateIps(ips) {
  if (!config.networkMap.enabled) return new Map();

  const now = Date.now();
  const unique = [...new Set(ips.filter(isPublicIp))];
  const results = new Map();
  const missing = [];

  for (const ip of unique) {
    const override = geoOverrideFor(ip);
    if (override) {
      results.set(ip, override);
      networkGeoCache.set(ip, { value: override, expiresAt: now + config.networkMap.geoCacheMs });
      continue;
    }
    const cachedGeo = networkGeoCache.get(ip);
    if (cachedGeo && cachedGeo.expiresAt > now) {
      if (cachedGeo.value) results.set(ip, cachedGeo.value);
    } else {
      missing.push(ip);
    }
  }

  for (let offset = 0; offset < missing.length; offset += 50) {
    const batch = missing.slice(offset, offset + 50);

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.networkMap.geoTimeoutMs);

      const response = await fetch(config.networkMap.geoUrl, {
        method: 'POST',
        headers: {
          'accept': 'application/json',
          'content-type': 'application/json',
          'user-agent': '42-coin-Explorer-Light/1.0'
        },
        body: JSON.stringify({ ips: batch }),
        signal: controller.signal
      }).finally(() => clearTimeout(timeout));

      if (!response.ok) throw new Error('Geolocation HTTP ' + response.status);

      const payload = await response.json();
      const rows = Array.isArray(payload)
        ? payload
        : (Array.isArray(payload?.data?.results)
          ? payload.data.results
          : (Array.isArray(payload?.results) ? payload.results : []));

      const found = new Set();
      for (const row of rows) {
        const geo = normalizeGeoResult(row);
        if (!geo || !batch.includes(geo.ip)) continue;

        found.add(geo.ip);
        results.set(geo.ip, geo);
        networkGeoCache.set(geo.ip, {
          value: geo,
          expiresAt: now + config.networkMap.geoCacheMs
        });
      }

      for (const ip of batch) {
        if (!found.has(ip)) {
          networkGeoCache.set(ip, {
            value: null,
            expiresAt: now + Math.min(config.networkMap.geoCacheMs, 3600000)
          });
        }
      }
    } catch {
      for (const ip of batch) {
        networkGeoCache.set(ip, {
          value: null,
          expiresAt: now + 300000
        });
      }
    }
  }

  return results;
}

function mapNodeStatus(node, view) {
  if (view === 'peers') {
    return Number(node.pingTime || 0) > 0.5 ? 'slow' : 'online';
  }

  if (node.status === 'POSE_BANNED') return 'pose-banned';
  if (Number(node.PoSePenalty || 0) > 0) return 'penalized';
  if (node.status === 'ENABLED') return 'online';
  return 'offline';
}

// Peers that drop off the live peer list stay in network views for 12 hours as offline rows and dimmed map pins.
const PEER_MEMORY_MS = 12 * 60 * 60 * 1000;
const peerMemoryFile = path.join(path.dirname(config.markets.historyFile), 'network-peers.json');

async function loadPeerMemory() {
  try {
    const value = JSON.parse(await fs.readFile(peerMemoryFile, 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

async function mergeRememberedPeers(currentPeers) {
  const now = Date.now();
  const cutoff = now - PEER_MEMORY_MS;
  // Key by IP, not address:port — a reconnecting node often gets a new source port,
  // and keying by port would create a duplicate offline pin next to the live one.
  const hostOf = (peer) => serviceHost(peer.address) || peer.address;
  const memory = new Map((await loadPeerMemory()).map(row => [row.host || hostOf(row), row]));
  for (const peer of currentPeers) {
    const host = hostOf(peer);
    memory.set(host, {
      host,
      address: peer.address,
      inbound: peer.inbound,
      version: peer.version,
      subversion: peer.subversion,
      pingTime: peer.pingTime,
      lastSeen: now
    });
  }
  const rows = [...memory.values()].filter(row => Number(row.lastSeen) >= cutoff);
  try {
    await fs.mkdir(path.dirname(peerMemoryFile), { recursive: true });
    const tmp = peerMemoryFile + '.tmp-' + process.pid;
    await fs.writeFile(tmp, JSON.stringify(rows) + '\n', { mode: 0o600 });
    await fs.rename(tmp, peerMemoryFile);
  } catch { /* memory is best-effort */ }
  const liveHosts = new Set(currentPeers.map(hostOf));
  const offline = rows
    .filter(row => !liveHosts.has(row.host || hostOf(row)))
    .map(row => ({ ...row, offline: true }));
  return [...currentPeers, ...offline];
}

async function peerSnapshotWithMemory() {
  const snapshot = await peerSnapshot();
  const livePeers = [...new Map(snapshot.items.map(peer => [serviceHost(peer.address) || peer.address, peer])).values()];
  const items = (await mergeRememberedPeers(livePeers)).filter(peer => !isLoopbackPeer(peer));
  return {
    ...snapshot,
    uniqueIpCount: new Set(items.map(peer => serviceHost(peer.address)).filter(Boolean)).size,
    offlineCount: items.filter(peer => peer.offline).length,
    offlineMemoryMs: PEER_MEMORY_MS,
    items
  };
}

async function networkMapData() {
  const normalizedView = 'peers';
  const snapshot = await peerSnapshotWithMemory();
  const peers = snapshot.items;
  const nodes = peers.map((peer) => ({
    id: peer.address,
    service: peer.address,
    ip: serviceHost(peer.address),
    status: peer.offline ? 'offline' : mapNodeStatus(peer, 'peers'),
    inbound: peer.inbound,
    version: peer.version,
    subversion: peer.subversion,
    pingTime: peer.pingTime,
    bytesSent: peer.bytesSent,
    bytesRecv: peer.bytesRecv
  }));

  const geoByIp = await geolocateIps(nodes.map((node) => node.ip));
  const items = nodes.map((node) => {
    const geo = geoByIp.get(node.ip) || null;
    return {
      ...node,
      geo
    };
  });

  const plotted = items.filter((item) => item.geo);
  const countries = new Set(plotted.map((item) => item.geo.countryCode || item.geo.country).filter(Boolean));

  const counts = {
    online: items.filter((item) => item.status === 'online').length,
    slow: items.filter((item) => item.status === 'slow').length,
    penalized: items.filter((item) => item.status === 'penalized').length,
    offline: items.filter((item) => item.status === 'offline').length,
    poseBanned: items.filter((item) => item.status === 'pose-banned').length
  };

  return {
    view: normalizedView,
    generatedAt: snapshot?.asOf || new Date().toISOString(),
    ...(snapshot ? { refreshIntervalSeconds: snapshot.refreshIntervalSeconds, connectionCount: snapshot.count } : {}),
    approximate: true,
    source: '42-coin Core getpeerinfo',
    geolocation: {
      enabled: config.networkMap.enabled,
      provider: config.networkMap.enabled ? 'HackMyIP bulk IP geolocation' : null,
      cacheMs: config.networkMap.geoCacheMs
    },
    stats: {
      totalNodes: items.length,
      countries: countries.size,
      reachable: counts.online + counts.slow + counts.penalized,
      offline: counts.offline,
      poseBanned: counts.poseBanned,
      plotted: plotted.length,
      ...counts
    },
    items
  };
}

async function peerSnapshot() {
  return cachedPeerSnapshot('snapshot', PEER_REFRESH_MS, async () => {
    const items = (await loadCurrentPeers()).filter(peer => !isLoopbackPeer(peer));
    for (const peer of items) {
      const ip = normalizeRequestIp(serviceHost(peer.address));
      if (ip) peerIps.add(ip);
    }
    return {
      asOf: new Date().toISOString(),
      refreshIntervalSeconds: PEER_REFRESH_MS / 1000,
      count: items.length,
      uniqueIpCount: new Set(items.map(peer => serviceHost(peer.address)).filter(Boolean)).size,
      items
    };
  });
}

async function currentPeers() {
  return (await peerSnapshot()).items;
}

function refreshPeerIps() {
  return peerSnapshotWithMemory().catch(error => {
    console.warn('Peer IP snapshot unavailable:', error.message);
  });
}

async function loadCurrentPeers() {
  const [peers, info] = await Promise.all([
    rpc.call('getpeerinfo'),
    rpc.call('getinfo').catch(() => null)
  ]);
  if (!Array.isArray(peers)) return [];

  const mapped = peers.map((peer) => ({
    address: peer.addr ?? null,
    addrlocal: peer.addrlocal ?? null,
    services: peer.services ?? null,
    relayTxes: peer.relaytxes ?? null,
    lastSend: peer.lastsend ?? null,
    lastRecv: peer.lastrecv ?? null,
    bytesSent: peer.bytessent ?? null,
    bytesRecv: peer.bytesrecv ?? null,
    connectionTime: peer.conntime ?? null,
    timeOffset: peer.timeoffset ?? null,
    pingTime: peer.pingtime ?? null,
    version: peer.version ?? null,
    subversion: peer.subver ?? null,
    inbound: peer.inbound ?? null,
    startingHeight: peer.startingheight ?? null,
    syncedHeaders: peer.synced_headers ?? null,
    syncedBlocks: peer.synced_blocks ?? null
  }));

  // getpeerinfo never lists the node itself — add the server's own public address.
  // Source: EXPLORER_SELF_ADDRESS env override, else the "ip" field of getinfo (default P2P port 4242).
  const envSelf = (process.env.EXPLORER_SELF_ADDRESS || '').trim();
  const envHost = envSelf ? envSelf.split(':')[0] : null;
  const selfHost = (envHost && isPublicIp(envHost)) ? envHost : (isPublicIp(info?.ip) ? String(info.ip) : null);
  if (selfHost) {
    const ownAddress = selfHost + ':' + (envHost ? (Number(envSelf.split(':')[1]) || 4242) : 4242);
    if (!mapped.some(peer => peer.address === ownAddress)) {
      mapped.push({
        address: ownAddress,
        addrlocal: ownAddress,
        services: null,
        relayTxes: true,
        lastSend: null,
        lastRecv: null,
        bytesSent: null,
        bytesRecv: null,
        connectionTime: null,
        timeOffset: 0,
        pingTime: 0,
        // getinfo "version" is a build string; peers report the numeric protocol version.
        version: Number.isInteger(info?.protocolversion) ? info.protocolversion : null,
        subversion: '/Satoshi:' + ((String(info?.version || '').match(/\d+\.\d+\.\d+/) || ['0.13.0'])[0]) + '/',
        inbound: false,
        startingHeight: null,
        syncedHeaders: null,
        syncedBlocks: null,
        self: true
      });
    }
  }
  return mapped;
}

async function supplyData() {
  const result = await ai.invoke('get_supply', {});
  return result.data;
}

function marketNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeOrderSide(value, side) {
  let entries = [];
  if (Array.isArray(value)) {
    entries = value.map((entry) => Array.isArray(entry)
      ? entry
      : [entry?.price, entry?.quantity ?? entry?.amount ?? entry?.remaining_volume ?? entry?.volume]);
  } else if (value && typeof value === 'object') {
    entries = Object.entries(value);
  }

  return entries
    .map(([priceRaw, amountRaw]) => {
      const price = marketNumber(priceRaw);
      const amount = marketNumber(amountRaw);
      if (price === null || amount === null) return null;
      return {
        price,
        amount,
        total: price * amount
      };
    })
    .filter(Boolean)
    .sort((a, b) => side === 'bid' ? b.price - a.price : a.price - b.price);
}

function marketPercentNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(String(value).replace('%', '').trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function marketTimestamp(value) {
  const numeric = marketNumber(value);
  if (numeric !== null) return numeric;
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function normalizeTrades(payload) {
  const rows = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload?.data) ? payload.data : []);
  return rows.map((trade) => {
    const price = marketNumber(trade?.price);
    const amount = marketNumber(trade?.quantity ?? trade?.amount ?? trade?.num ?? trade?.volume);
    return {
      id: trade?.trade_id ?? trade?.id ?? trade?.orders_id ?? null,
      side: String(trade?.side ?? trade?.taker_type ?? trade?.takerType ?? trade?.type ?? '').toUpperCase() || null,
      price,
      amount,
      total: price !== null && amount !== null ? price * amount : null,
      timestamp: marketEpochSeconds(
        trade?.trade_time
        ?? trade?.timestamp
        ?? trade?.created_at
        ?? trade?.createdAt
        ?? trade?.traded_at
        ?? trade?.tradedAt
        ?? trade?.time
        ?? trade?.date
      )
    };
  });
}

const MARKET_HISTORY_DAYS = 7;
const MARKET_HISTORY_DAY_SECONDS = 24 * 60 * 60;
const MARKET_HISTORY_CACHE_MS = 5 * 60 * 1000;
const MARKET_HISTORY_STORE_VERSION = 1;

let marketHistoryState = null;
let marketHistoryLoadPromise = null;
let marketHistoryWriteChain = Promise.resolve();

function emptyMarketHistoryState() {
  return {
    version: MARKET_HISTORY_STORE_VERSION,
    updatedAt: null,
    markets: {}
  };
}

async function loadMarketHistoryState() {
  if (marketHistoryState) return marketHistoryState;
  if (marketHistoryLoadPromise) return marketHistoryLoadPromise;

  marketHistoryLoadPromise = (async () => {
    try {
      const raw = await fs.readFile(config.markets.historyFile, 'utf8');
      const parsed = JSON.parse(raw);
      const markets = parsed?.markets && typeof parsed.markets === 'object'
        ? parsed.markets
        : {};

      marketHistoryState = {
        version: MARKET_HISTORY_STORE_VERSION,
        updatedAt: parsed?.updatedAt || null,
        markets
      };
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.warn('Market history state load failed:', error.message);
      }
      marketHistoryState = emptyMarketHistoryState();
    }

    return marketHistoryState;
  })();

  return marketHistoryLoadPromise;
}

async function persistedMarketHistoryEntries(exchange) {
  const state = await loadMarketHistoryState();
  const rows = Array.isArray(state.markets?.[exchange]) ? state.markets[exchange] : [];

  return rows
    .map((row) => ({
      ...row,
      timestamp: marketEpochSeconds(row?.timestamp),
      price: marketNumber(row?.price)
    }))
    .filter((row) =>
      row.timestamp !== null
      && row.price !== null
      && row.price > 0
    );
}

function marketHistoryMetricFields(market) {
  const ticker = market?.ticker || {};
  const valuation = market?.valuation || {};
  const liquidity = market?.liquidity || {};
  const fields = {
    baseVolume: ticker.baseVolume,
    quoteVolume: ticker.quoteVolume,
    liquidityUsdt: ticker.liquidityUsdt,
    marketCapUsdt: valuation.marketCapUsdt ?? market?.marketCapUsdt,
    supplyYerb: valuation.supplyYerb ?? market?.supplyYerb,
    high: ticker.high,
    low: ticker.low,
    bid: ticker.bid,
    ask: ticker.ask,
    poolBase: ticker.poolBase,
    poolQuote: ticker.poolQuote,
    trades24h: ticker.trades24h,
    spread: ticker.spread,
    spreadPct: ticker.spreadPct,
    volume24hUsdt: market?.volume24hUsdt,
    low24hUsdt: market?.low24hUsdt,
    high24hUsdt: market?.high24hUsdt,
    rangePct: market?.rangePct,
    liquidityTotalUsdt: liquidity.totalUsdt,
    pooledYerb: liquidity.pooledYerb,
    pooledUsdt: liquidity.pooledUsdt,
    poolGrowthPct: liquidity.growthPct
  };
  return Object.fromEntries(Object.entries(fields)
    .map(([key, value]) => [key, telemetryMetricNumber(value)])
    .filter(([, value]) => value !== null));
}

async function telemetryBaselinePayload() {
  const now = Math.floor(Date.now() / 1000);
  const state = await loadMarketHistoryState();
  const marketKeys = Object.keys(state.markets || {})
    .filter(key => key !== 'reference-avg-usdt');
  const [networkRows, referenceRows, marketRows] = await Promise.all([
    networkHistory.read(),
    persistedMarketHistoryEntries('reference-avg-usdt'),
    Promise.all(marketKeys.map(async key => [key, await persistedMarketHistoryEntries(key)]))
  ]);
  return {
    windowSeconds: BASELINE_WINDOW_SECONDS,
    generatedAt: new Date(now * 1000).toISOString(),
    network: buildNetworkBaseline(networkRows, now),
    reference: buildReferenceBaseline(referenceRows, now),
    markets: Object.fromEntries(marketRows.map(([key, rows]) => [key, buildMarketBaseline(rows, now)]))
  };
}

async function writeMarketHistoryState(state) {
  const filePath = config.markets.historyFile;
  const directory = path.dirname(filePath);
  const tempPath = filePath + '.tmp-' + process.pid;

  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    tempPath,
    JSON.stringify(state, null, 2) + '\n',
    { encoding: 'utf8', mode: 0o640 }
  );
  await fs.rename(tempPath, filePath);
}

function recordMarketHistorySnapshot(markets, referenceSummary = null, now = Math.floor(Date.now() / 1000)) {
  marketHistoryWriteChain = marketHistoryWriteChain
    .then(async () => {
      const state = await loadMarketHistoryState();
      const bucketSeconds = Math.max(
        600,
        Math.floor(config.markets.historySnapshotMs / 1000)
      );
      const bucket = Math.floor(now / bucketSeconds) * bucketSeconds;
      const cutoff = now - (
        config.markets.historyRetentionDays * MARKET_HISTORY_DAY_SECONDS
      );
      let changed = false;

      const observations = [...(Array.isArray(markets) ? markets : [])];
      let reference = referenceSummary && referenceSummary.priceUsdt > 0
        ? referenceSummary
        : marketReferenceSummary(observations, await resolveQuoteRates(observations));
      if (reference.priceUsdt > 0) {
        observations.push({
          exchange: 'reference-avg-usdt',
          quote: 'USDT',
          ticker: { last: reference.priceUsdt },
          sources: reference.sources,
          ...marketHistoryMetricFields(reference)
        });
      }

      for (const market of observations) {
        if (!market || market.available === false) continue;

        const baseExchange = String(market.exchange || '').trim().toLowerCase();
        // Store per trading pair (e.g. 'altquick-42_BTC'); reference series stays 'reference-avg-usdt'.
        const exchange = (market.tickerId || market.pair)
          ? baseExchange + '-' + String(market.tickerId || market.pair)
          : baseExchange;
        const price = marketNumber(market.ticker?.last);
        if (!exchange || price === null || price <= 0) continue;

        const rows = Array.isArray(state.markets[exchange])
          ? state.markets[exchange]
          : [];

        const retained = rows.filter((row) =>
          marketEpochSeconds(row?.timestamp) >= cutoff
        );
        const last = retained[retained.length - 1];

        const lastTimestamp = marketEpochSeconds(last?.timestamp);
        const sameBucket = lastTimestamp !== null && Math.floor(lastTimestamp / bucketSeconds) * bucketSeconds === bucket;
        const metricFields = marketHistoryMetricFields(market);
        if (sameBucket) {
          const additions = Object.fromEntries(Object.entries(metricFields)
            .filter(([key]) => last?.[key] === undefined || last?.[key] === null));
          const needsSources = market.sources && (!Array.isArray(last?.sources) || last.sources.length === 0);
          if (Object.keys(additions).length || needsSources) {
            retained[retained.length - 1] = {
              ...last,
              ...additions,
              ...(needsSources ? { sources: market.sources } : {})
            };
            changed = true;
          }
        } else {
          retained.push({
            timestamp: bucket,
            price,
            quote: market.quote || null,
            ...metricFields,
            ...(market.sources ? { sources: market.sources } : {})
          });
          changed = true;
        }

        if (retained.length !== rows.length) changed = true;
        state.markets[exchange] = retained;
      }

      if (!changed) return;

      state.version = MARKET_HISTORY_STORE_VERSION;
      state.updatedAt = new Date(now * 1000).toISOString();
      await writeMarketHistoryState(state);
    })
    .catch((error) => {
      console.warn('Market history snapshot failed:', error.message);
    });

  return marketHistoryWriteChain;
}

function marketEpochSeconds(value) {
  const timestamp = marketTimestamp(value);
  if (timestamp === null) return null;
  return Math.floor(timestamp > 100000000000 ? timestamp / 1000 : timestamp);
}

function marketDayStart(timestamp) {
  const date = new Date(Number(timestamp) * 1000);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate()
  ) / 1000;
}

function marketHistoryWindow(now = Math.floor(Date.now() / 1000)) {
  const today = marketDayStart(now);
  const start = today - ((MARKET_HISTORY_DAYS - 1) * MARKET_HISTORY_DAY_SECONDS);
  return {
    now,
    today,
    start,
    fetchFrom: start - MARKET_HISTORY_DAY_SECONDS
  };
}

function marketSparkPoints(normalized, currentPrice, window, maxPoints = 72) {
  const points = (Array.isArray(normalized) ? normalized : [])
    .filter((entry) => entry.timestamp >= window.start && entry.timestamp <= window.now)
    .map((entry) => ({
      timestamp: entry.timestamp,
      price: entry.price,
      ...(entry.sources ? { sources: entry.sources } : {}),
      observed: true
    }));

  const livePrice = marketNumber(currentPrice);
  if (livePrice !== null && livePrice > 0) {
    const last = points[points.length - 1];
    if (!last || last.timestamp !== window.now || last.price !== livePrice) {
      points.push({
        timestamp: window.now,
        price: livePrice,
        observed: true
      });
    }
  }

  if (points.length <= maxPoints) return points;

  const sampled = [];
  const lastIndex = points.length - 1;
  for (let i = 0; i < maxPoints; i += 1) {
    const index = Math.round((i / (maxPoints - 1)) * lastIndex);
    const point = points[index];
    if (!sampled.length
        || sampled[sampled.length - 1].timestamp !== point.timestamp
        || sampled[sampled.length - 1].price !== point.price) {
      sampled.push(point);
    }
  }
  return sampled;
}

function referenceHistoryWindow(entries, hours, now = Math.floor(Date.now() / 1000)) {
  const start = now - hours * 3600;
  const observed = entries.filter(point => point.timestamp >= start && point.timestamp <= now)
    .sort((a, b) => a.timestamp - b.timestamp);
  return {
    windowStart: start,
    windowEnd: now,
    observationCount: observed.length,
    sparkPoints: marketSparkPoints(observed, null, { start, now }, 144)
  };
}

function marketHistory7d(entries, currentPrice, quote, source) {
  const window = marketHistoryWindow();
  const normalized = (Array.isArray(entries) ? entries : [])
    .map((entry) => ({
      timestamp: marketEpochSeconds(entry?.timestamp),
      price: marketNumber(entry?.price),
      ...(entry?.sources ? { sources: entry.sources } : {})
    }))
    .filter((entry) =>
      entry.timestamp !== null
      && entry.price !== null
      && entry.price > 0
      && entry.timestamp <= window.now
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  const points = [];
  let index = 0;
  let carry = null;

  while (index < normalized.length && normalized[index].timestamp < window.start) {
    carry = normalized[index].price;
    index += 1;
  }

  for (let day = 0; day < MARKET_HISTORY_DAYS; day += 1) {
    const timestamp = window.start + (day * MARKET_HISTORY_DAY_SECONDS);
    const end = timestamp + MARKET_HISTORY_DAY_SECONDS;
    let observed = false;

    while (index < normalized.length && normalized[index].timestamp < end) {
      carry = normalized[index].price;
      observed = true;
      index += 1;
    }

    points.push({
      timestamp,
      price: carry,
      observed
    });
  }

  const livePrice = marketNumber(currentPrice);
  if (livePrice !== null && livePrice > 0 && points.length) {
    points[points.length - 1].price = livePrice;
    points[points.length - 1].observed = true;
  }

  const sparkPoints = marketSparkPoints(normalized, currentPrice, window);
  const pricedDays = points.filter((point) => point.price !== null).length;
  const observedDays = points.filter((point) => point.observed).length;
  const first = points[0]?.price ?? null;
  const last = points[points.length - 1]?.price ?? null;
  const completeWindow = first !== null;
  const changePct = completeWindow && first && last !== null
    ? ((last - first) / first) * 100
    : null;

  return {
    days: MARKET_HISTORY_DAYS,
    quote,
    source,
    changePct,
    pricedDays,
    observedDays,
    sparkObservations: sparkPoints.length,
    completeWindow,
    windowStart: window.start,
    windowEnd: window.now,
    sparkPoints,
    points
  };
}

const NOFINEX_PAIRS = [
  { base: '42', quote: 'USDT', tickerId: '42_USDT', currencyId: 710, currencyTradeId: 166, tradeUrl: 'https://www.nofinex.com/market/pair/42-USDT.html' },
  { base: '42', quote: 'BTC', tickerId: '42_BTC', currencyId: 710, currencyTradeId: 30, tradeUrl: 'https://www.nofinex.com/market/pair/42-BTC.html' }
];

function nofinexPairFor(tickerId) {
  return NOFINEX_PAIRS.find(pair => pair.tickerId === tickerId) || NOFINEX_PAIRS[0];
}

const nofinexFailureLog = new Map();

function nofinexMarketListing(pair) {
  return {
    exchange: 'nofinex',
    exchangeName: 'NoFinex',
    pair: pair.base + '/' + pair.quote,
    tickerId: pair.tickerId,
    base: pair.base,
    quote: pair.quote,
    tradeUrl: pair.tradeUrl,
    source: config.markets.nofinexApiBase,
    available: false,
    status: 'external-live-market',
    asOf: Date.now(),
    ticker: {
      last: null,
      old24h: null,
      change24hPct: null,
      bid: null,
      ask: null,
      spread: null,
      spreadPct: null,
      high: null,
      low: null,
      baseVolume: null,
      quoteVolume: null,
      decimals: null,
      liquidityUsdt: null
    },
    valuation: {
      supplyYerb: null,
      marketCapUsdt: null,
      basis: null
    },
    history7d: null,
    liquidity: null,
    apiDocsUrl: 'https://www.nofinex.com/docs/api'
  };
}

async function nofinexPost(path, params) {
  if (!config.markets.nofinexEnabled) return null;
  const base = config.markets.nofinexApiBase.endsWith('/')
    ? config.markets.nofinexApiBase.slice(0, -1)
    : config.markets.nofinexApiBase;
  const response = await fetch(base + path, {
    method: 'POST',
    headers: {
      accept: '*/*',
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(config.markets.timeoutMs)
  });
  if (!response.ok) {
    const warnKey = 'http:' + response.status + ':' + path;
    const now = Date.now();
    const lastLogged = nofinexFailureLog.get(warnKey) || 0;
    if (now - lastLogged > 300000) {
      nofinexFailureLog.set(warnKey, now);
      console.warn('NoFinex API returned HTTP ' + response.status + ' for ' + path);
    }
    return null;
  }
  return response.json();
}

function nofinexHistoryBody(pair) {
  return {
    currency_id: String(pair.currencyId),
    currency_trade_id: String(pair.currencyTradeId),
    trade_add_time: '0',
    currency_digit_num: '8'
  };
}

function nofinexOrdersBody(pair, type) {
  return {
    currency_id: String(pair.currencyId),
    currency_trade_id: String(pair.currencyTradeId),
    type,
    order_id: '',
    currency_digit_num: '8',
    scan_one: ''
  };
}

function nofinexRows(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body?.result)) return body.result;
  if (Array.isArray(body?.info)) return body.info;
  return [];
}

async function nofinexMarketSummary(pair) {
  const listing = nofinexMarketListing(pair);
  if (!config.markets.enabled) return listing;
  if (pair.currencyTradeId === null) return { ...listing, status: 'missing-currency-id' };
  // NoFinex is polled only every 8 hours to avoid hammering a flaky API.
  return cached('market:nofinex:' + pair.tickerId, 28800000, async () => {
    try {
      const body = await nofinexPost('/Orders/history.html', nofinexHistoryBody(pair));
      const rows = nofinexRows(body);
      const numeric = value => (typeof value === 'number' || (typeof value === 'string' && value.trim()))
        ? marketNumber(value) : null;
      const positive = value => numeric(value) > 0 ? numeric(value) : null;
      const trades = rows
        .map(row => ({ price: positive(row?.price ?? row?.deal_price ?? row?.trade_price), amount: numeric(row?.amount ?? row?.num ?? row?.volume), timestamp: marketEpochSeconds(row?.trade_time ?? row?.add_time ?? row?.timestamp ?? row?.time) }))
        .filter(row => row.price !== null && row.price > 0 && row.timestamp > 0)
        .sort((a, b) => b.timestamp - a.timestamp);
      if (!trades.length) return listing;
      const last = trades[0].price;
      const prices = trades.map(row => row.price);
      const high = Math.max(...prices);
      const low = Math.min(...prices);
      const volume = trades.reduce((sum, row) => sum + (row.amount ?? 0), 0);
      const quoteVolume = trades.reduce((sum, row) => sum + (row.price ?? 0) * (row.amount ?? 0), 0);
      const dayAgo = trades[0].timestamp - MARKET_HISTORY_DAY_SECONDS;
      const lastDay = trades.filter(row => row.timestamp >= dayAgo);
      const oldest = lastDay.length ? lastDay[lastDay.length - 1] : trades[trades.length - 1];
      const change24hPct = oldest && oldest.price > 0 ? ((last - oldest.price) / oldest.price) * 100 : null;
      return {
        ...listing,
        available: true,
        status: 'live-api',
        asOf: Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          old24h: oldest?.price ?? null,
          change24hPct,
          high,
          low,
          baseVolume: volume > 0 ? volume : null,
          quoteVolume: quoteVolume > 0 ? quoteVolume : null
        }
      };
    } catch (error) {
      const now = Date.now();
      const lastLogged = nofinexFailureLog.get(pair.tickerId) || 0;
      if (now - lastLogged > 300000) {
        nofinexFailureLog.set(pair.tickerId, now);
        console.warn('NoFinex ticker fetch failed for ' + pair.tickerId + ':', error.message);
      }
      return listing;
    }
  });
}

async function nofinexMarketHistory(pair, last) {
  if (!config.markets.enabled) return null;
  let saved = [];
  try { saved = await persistedMarketHistoryEntries('nofinex-' + pair.tickerId); } catch { /* Snapshots only. */ }
  return marketHistory7d(saved, last, pair.quote, 'Explorer snapshots');
}

async function nofinexOrderbookSnapshot(pair) {
  if (pair.currencyTradeId === null) return null;
  return cached('market:nofinex:orderbook:' + pair.tickerId, config.markets.cacheMs, async () => {
    const [buyBody, sellBody] = await Promise.all([
      nofinexPost('/Orders/getOrdersss.html', nofinexOrdersBody(pair, 'buy')).catch(() => null),
      nofinexPost('/Orders/getOrdersss.html', nofinexOrdersBody(pair, 'sell')).catch(() => null)
    ]);
    if (!buyBody && !sellBody) return null;
    const toLevels = body => nofinexRows(body).map(level =>
      Array.isArray(level) ? level : [level?.price, level?.amount ?? level?.num ?? level?.volume]);
    const bids = normalizeOrderSide(toLevels(buyBody), 'bid');
    const asks = normalizeOrderSide(toLevels(sellBody), 'ask');
    const orderbookDepth = altquickOrderbookDepth(bids, asks);
    return { timestamp: Date.now(), bids, asks, orderbookDepth };
  });
}

async function nofinexMarketDetail(pair) {
  const summary = await nofinexMarketSummary(pair);
  if (pair.currencyTradeId === null) return { ...summary, orderbook: null, orderbookDepth: null, trades: null };
  const [snapshot, tradesBody] = await Promise.all([
    nofinexOrderbookSnapshot(pair),
    nofinexPost('/Orders/history.html', nofinexHistoryBody(pair)).catch(() => null)
  ]);
  const bids = snapshot?.bids || [];
  const asks = snapshot?.asks || [];
  const trades = normalizeTrades(nofinexRows(tradesBody))
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
    .slice(0, 100);
  return {
    ...summary,
    orderbook: snapshot ? { timestamp: snapshot.timestamp, bids: bids.slice(0, 50), asks: asks.slice(0, 50) } : null,
    orderbookDepth: snapshot?.orderbookDepth ?? null,
    trades: trades.length ? { page: 1, items: trades } : null
  };
}

const ALTQUICK_PAIRS = [
  { base: '42', quote: 'BTC', tickerId: '42_BTC', market: 'BTC_42', tradeUrl: 'https://altquick.com/market/42-coin-bitcoin/' }
];

function altquickPairFor(tickerId) {
  return ALTQUICK_PAIRS.find(pair => pair.tickerId === tickerId) || ALTQUICK_PAIRS[0];
}

function altquickMarketListing(pair) {
  return {
    exchange: 'altquick',
    exchangeName: 'AltQuick',
    pair: pair.base + '/' + pair.quote,
    tickerId: pair.tickerId,
    base: pair.base,
    quote: pair.quote,
    tradeUrl: pair.tradeUrl,
    source: config.markets.altquickApiBase,
    available: false,
    status: 'external-live-market',
    asOf: Date.now(),
    ticker: {
      last: null,
      old24h: null,
      change24hPct: null,
      bid: null,
      ask: null,
      spread: null,
      spreadPct: null,
      high: null,
      low: null,
      baseVolume: null,
      quoteVolume: null,
      decimals: null,
      liquidityUsdt: null
    },
    valuation: {
      supplyYerb: null,
      marketCapUsdt: null,
      basis: null
    },
    history7d: null,
    liquidity: null,
    apiDocsUrl: 'https://github.com/AltQuick-com/api'
  };
}

async function altquickGet(path) {
  const base = config.markets.altquickApiBase.endsWith('/')
    ? config.markets.altquickApiBase.slice(0, -1)
    : config.markets.altquickApiBase;
  const response = await fetch(base + path, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(config.markets.timeoutMs)
  });
  if (!response.ok) {
    console.warn('AltQuick API returned HTTP ' + response.status + ' for ' + path);
    return null;
  }
  return response.json();
}

async function altquickMarketSummary(pair) {
  const listing = altquickMarketListing(pair);
  if (!config.markets.enabled) return listing;
  return cached('market:altquick:' + pair.tickerId, config.markets.cacheMs, async () => {
    try {
      const [ticker, tradesBody] = await Promise.all([
        altquickGet('/api/v1/ticker/24hr?market=' + pair.market).catch(() => null),
        altquickGet('/api/v1/trades?market=' + pair.market + '&limit=500').catch(() => null)
      ]);
      const trades = (Array.isArray(tradesBody) ? tradesBody : [])
        .map(row => ({ price: marketNumber(row?.price), amount: marketNumber(row?.quantity), timestamp: marketEpochSeconds(row?.timestamp) }))
        .filter(row => row.price !== null && row.price > 0 && row.timestamp > 0)
        .sort((a, b) => b.timestamp - a.timestamp);
      const last = trades.length ? trades[0].price : marketNumber(ticker?.lastPrice);
      if (!(last > 0)) return listing;
      const dayAgo = Math.floor(Date.now() / 1000) - MARKET_HISTORY_DAY_SECONDS;
      const lastDay = trades.filter(row => row.timestamp >= dayAgo);
      const window = lastDay;
      // 24h stats must reflect the last 24h only: when no trades happened in the window,
      // fall back to the exchange's own 24hr ticker values, never to the whole trade history.
      const statWindow = lastDay.length ? lastDay : null;
      const statPrices = statWindow ? statWindow.map(row => row.price) : [];
      const tickerHigh = marketNumber(ticker?.highPrice);
      const tickerLow = marketNumber(ticker?.lowPrice);
      const high = statWindow && statPrices.length ? Math.max(...statPrices) : (tickerHigh > 0 ? tickerHigh : null);
      const low = statWindow && statPrices.length ? Math.min(...statPrices) : (tickerLow > 0 ? tickerLow : null);
      const tickerBaseVolume = marketNumber(ticker?.volume);
      const tickerQuoteVolume = marketNumber(ticker?.quoteVolume);
      const volume = statWindow
        ? statWindow.reduce((sum, row) => sum + row.amount, 0)
        : (tickerBaseVolume > 0 ? tickerBaseVolume : null);
      const quoteVolume = statWindow
        ? statWindow.reduce((sum, row) => sum + row.price * row.amount, 0)
        : (tickerQuoteVolume > 0 ? tickerQuoteVolume : null);
      const oldest = window.length ? window[window.length - 1] : null;
      const change24hPct = oldest && oldest.price > 0
        ? ((last - oldest.price) / oldest.price) * 100
        : marketNumber(ticker?.priceChangePercent);
      const bid = marketNumber(ticker?.bidPrice);
      const ask = marketNumber(ticker?.askPrice);
      const spread = bid > 0 && ask > 0 ? ask - bid : null;
      return {
        ...listing,
        available: true,
        status: 'live-api',
        asOf: Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          old24h: oldest?.price ?? null,
          change24hPct,
          bid: bid > 0 ? bid : null,
          ask: ask > 0 ? ask : null,
          spread,
          spreadPct: spread !== null && bid > 0 ? (spread / bid) * 100 : null,
          high,
          low,
          baseVolume: volume > 0 ? volume : null,
          quoteVolume: quoteVolume > 0 ? quoteVolume : null
        }
      };
    } catch (error) {
      console.warn('AltQuick ticker fetch failed for ' + pair.tickerId + ':', error.message);
      return listing;
    }
  });
}

async function altquickMarketHistory(pair, last) {
  if (!config.markets.enabled) return null;
  let saved = [];
  try { saved = await persistedMarketHistoryEntries('altquick-' + pair.tickerId); } catch { /* Snapshots only. */ }
  return marketHistory7d(saved, last, pair.quote, 'Explorer snapshots');
}

function altquickOrderbookDepth(bids, asks) {
  const aggregate = (orders, side) => {
    const levels = new Map();
    for (const order of orders) {
      const price = Number(order?.price);
      const amount = Number(order?.amount);
      if (!Number.isFinite(price) || !Number.isFinite(amount) || price <= 0 || amount <= 0) continue;
      const level = levels.get(price) || { price, amount: 0 };
      level.amount += amount;
      levels.set(price, level);
    }
    return [...levels.values()]
      .map(level => ({ ...level, total: level.price * level.amount }))
      .sort((a, b) => side === 'bid' ? b.price - a.price : a.price - b.price);
  };
  const aggregatedBids = aggregate(bids, 'bid');
  const aggregatedAsks = aggregate(asks, 'ask');
  if (!aggregatedBids.length || !aggregatedAsks.length) return null;
  const bestBid = aggregatedBids[0].price;
  const bestAsk = aggregatedAsks[0].price;
  if (bestBid >= bestAsk) return null;
  const mid = (bestBid + bestAsk) / 2;
  const spread = bestAsk - bestBid;
  const summarize = (orders, predicate) => {
    const selected = orders.filter(predicate);
    return {
      base: selected.reduce((sum, order) => sum + order.amount, 0),
      quote: selected.reduce((sum, order) => sum + order.total, 0),
      levels: selected.length
    };
  };
  return {
    mid,
    bestBid,
    bestAsk,
    spread,
    spreadPct: spread / mid * 100,
    bands: [1, 2, 5].map(pct => {
      const lower = mid * (1 - pct / 100);
      const upper = mid * (1 + pct / 100);
      return {
        pct,
        bids: summarize(aggregatedBids, order => order.price >= lower),
        asks: summarize(aggregatedAsks, order => order.price <= upper)
      };
    })
  };
}

async function altquickOrderbookSnapshot(pair) {
  return cached('market:altquick:orderbook:' + pair.tickerId, config.markets.cacheMs, async () => {
    const depth = await altquickGet('/api/v1/depth?market=' + pair.market + '&limit=100').catch(() => null);
    if (!depth) return null;
    const bids = normalizeOrderSide(Array.isArray(depth.bids) ? depth.bids : [], 'bid');
    const asks = normalizeOrderSide(Array.isArray(depth.asks) ? depth.asks : [], 'ask');
    const orderbookDepth = altquickOrderbookDepth(bids, asks);
    return { timestamp: Date.now(), bids, asks, orderbookDepth };
  });
}

async function altquickMarketDetail(pair) {
  const summary = await altquickMarketSummary(pair);
  const [snapshot, tradesBody] = await Promise.all([
    altquickOrderbookSnapshot(pair),
    altquickGet('/api/v1/trades?market=' + pair.market + '&limit=100').catch(() => null)
  ]);
  const bids = snapshot?.bids || [];
  const asks = snapshot?.asks || [];
  const trades = normalizeTrades(Array.isArray(tradesBody) ? tradesBody : [])
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
    .slice(0, 100);
  const orderbookDepth = snapshot?.orderbookDepth ?? null;
  return {
    ...summary,
    orderbook: snapshot ? { timestamp: snapshot.timestamp, bids: bids.slice(0, 50), asks: asks.slice(0, 50) } : null,
    orderbookDepth,
    trades: trades.length ? { page: 1, items: trades } : null
  };
}

const PANCAKESWAP_BSC_TOKEN = '0x73CF73c2503154dE4Dc12067546AA9357DaDAFF2';
const PANCAKESWAP_PAIRS = [
  // pairAddress = PancakeSwap v2 pool (Swap events); used for the trade stream via BSC RPC logs.
  { base: '42', quote: 'BTCB', tickerId: '42_BTCB', quoteSymbol: 'BTCB', pairAddress: '0x335D9Bd82dDE909A5F3F5504522A90a2a3D3C121', tradeUrl: 'https://pancakeswap.finance/swap?outputCurrency=0x73CF73c2503154dE4Dc12067546AA9357DaDAFF2&chainId=56&inputCurrency=0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c' },
  { base: '42', quote: 'WBNB', tickerId: '42_WBNB', quoteSymbol: 'WBNB', pairAddress: '0x85B4ebe2313cf8e2d9088c8E38F0eFec493B7981', tradeUrl: 'https://pancakeswap.finance/swap?outputCurrency=0x73CF73c2503154dE4Dc12067546AA9357DaDAFF2&chainId=56&inputCurrency=0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c' }
];

function pancakeswapPairFor(tickerId) {
  return PANCAKESWAP_PAIRS.find(pair => pair.tickerId === tickerId) || PANCAKESWAP_PAIRS[0];
}

function pancakeswapMarketListing(pair) {
  return {
    exchange: 'pancakeswap',
    exchangeName: 'PancakeSwap (BSC)',
    pair: pair.base + '/' + pair.quote,
    tickerId: pair.tickerId,
    base: pair.base,
    quote: pair.quote,
    pairAddress: pair.pairAddress,
    tradeUrl: pair.tradeUrl,
    source: config.markets.dexscreenerApiBase,
    available: false,
    status: 'external-live-market',
    asOf: Date.now(),
    ticker: {
      last: null,
      old24h: null,
      change24hPct: null,
      bid: null,
      ask: null,
      spread: null,
      spreadPct: null,
      high: null,
      low: null,
      baseVolume: null,
      quoteVolume: null,
      decimals: null,
      liquidityUsdt: null
    },
    valuation: {
      supplyYerb: null,
      marketCapUsdt: null,
      basis: null
    },
    history7d: null,
    liquidity: null,
    apiDocsUrl: 'https://docs.dexscreener.com/api/reference'
  };
}

async function dexscreenerGet(path) {
  const base = config.markets.dexscreenerApiBase.endsWith('/')
    ? config.markets.dexscreenerApiBase.slice(0, -1)
    : config.markets.dexscreenerApiBase;
  const response = await fetch(base + path, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(config.markets.timeoutMs)
  });
  if (!response.ok) {
    console.warn('DexScreener API returned HTTP ' + response.status + ' for ' + path);
    throw new Error('DexScreener HTTP ' + response.status + ' for ' + path);
  }
  return response.json();
}

async function pancakeswapBscPairs() {
  if (!config.markets.enabled) return [];
  return cached('market:pancakeswap:bsc-token', config.markets.cacheMs, async () => {
    const body = await dexscreenerGet('/latest/dex/tokens/' + PANCAKESWAP_BSC_TOKEN);
    return (Array.isArray(body?.pairs) ? body.pairs : [])
      .filter(pair => pair?.chainId === 'bsc' && pair?.dexId === 'pancakeswap');
  }).catch(() => []);
}

function pancakeswapAddressEquals(left, right) {
  const a = String(left || '').toLowerCase();
  const b = String(right || '').toLowerCase();
  return Boolean(a && b && a === b);
}

function pancakeswapPairMatch(pairs, pair, allowQuoteFallback = true) {
  const rows = Array.isArray(pairs) ? pairs : [];
  const pinned = rows.find(candidate => pancakeswapAddressEquals(candidate?.pairAddress, pair.pairAddress));
  if (pinned || !allowQuoteFallback) return pinned || null;
  return rows.find(candidate => String(candidate?.quoteToken?.symbol || '').toUpperCase() === pair.quoteSymbol) || null;
}

async function pancakeswapPairMetadata(pair, allowQuoteFallback = true) {
  const pairAddress = pair.pairAddress;
  if (!pairAddress) return null;
  const match = pancakeswapPairMatch(await pancakeswapBscPairs(), pair, allowQuoteFallback);
  if (match) return match;
  const body = await dexscreenerGet('/latest/dex/pairs/bsc/' + pairAddress).catch(() => null);
  const candidates = [
    ...(Array.isArray(body?.pairs) ? body.pairs : []),
    ...(body?.pair ? [body.pair] : [])
  ];
  return candidates.find(candidate => pancakeswapAddressEquals(candidate?.pairAddress, pairAddress)) || null;
}

async function pancakeswapMarketSummary(pair) {
  const listing = pancakeswapMarketListing(pair);
  if (!config.markets.enabled) return listing;
  return cached('market:pancakeswap:' + pair.tickerId, config.markets.cacheMs, async () => {
    try {
      const match = await pancakeswapPairMetadata(pair);
      const last = marketNumber(match?.priceNative);
      if (!(last > 0)) throw new Error('PancakeSwap: no live price for ' + pair.tickerId);
      const change24hPct = marketNumber(match?.priceChange?.h24);
      const volumeUsd = marketNumber(match?.volume?.h24);
      const priceUsd = marketNumber(match?.priceUsd);
      const liquidityUsd = marketNumber(match?.liquidity?.usd);
      const old24h = change24hPct !== null && change24hPct > -100 ? last / (1 + change24hPct / 100) : null;
      // DexScreener volume is USD; express it in the pair's quote token (BTCB/WBNB).
      const quoteVolumeNative = volumeUsd > 0 && priceUsd > 0 && last > 0 ? (volumeUsd * last) / priceUsd : null;
      return {
        ...listing,
        pairAddress: match.pairAddress,
        available: true,
        status: 'live-api',
        asOf: Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          old24h,
          change24hPct,
          high: null,
          low: null,
          baseVolume: priceUsd > 0 && volumeUsd > 0 ? volumeUsd / priceUsd : null,
          quoteVolume: quoteVolumeNative !== null ? quoteVolumeNative : null,
          liquidityUsdt: liquidityUsd > 0 ? liquidityUsd : null,
          poolBase: marketNumber(match?.liquidity?.base),
          poolQuote: marketNumber(match?.liquidity?.quote),
          trades24h: (Number(match?.txns?.h24?.buys) || 0) + (Number(match?.txns?.h24?.sells) || 0) || null
        }
      };
    } catch (error) {
      console.warn('PancakeSwap ticker fetch failed for ' + pair.tickerId + ':', error.message);
      throw error; // do not cache failures
    }
  });
}

async function pancakeswapMarketHistory(pair, last) {
  if (!config.markets.enabled) return null;
  let saved = [];
  try { saved = await persistedMarketHistoryEntries('pancakeswap-' + pair.tickerId); } catch { /* Snapshots only. */ }
  return marketHistory7d(saved, last, pair.quote, 'Explorer snapshots');
}

const PANCAKE_SWAP_TOPIC = '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822';
const FORTY_TWO_BSC_ADDRESS = '73cf73c2503154de4dc12067546aa9357dadaff2'; // no 0x, compared with raw eth_call output

const BSC_WILLOW_RPC = 'https://api.willow.tech/v1/rpc/56/public';
const BSC_DEFAULT_LOG_RANGE = 10000;
const BSC_RPC_SEEDS = [
  config.markets.bscRpcBase,
  BSC_WILLOW_RPC,
  'https://bsc-rpc.publicnode.com',
  'https://bsc.publicnode.com',
  'https://bsc-dataseed.binance.org',
  'https://bsc-dataseed1.defibit.io'
].filter((value, index, all) => value && all.indexOf(value) === index);

async function bscRpcCall(method, params, spanBlocks = 8000) {
  const seeds = method === 'eth_getLogs' && spanBlocks > BSC_DEFAULT_LOG_RANGE
    ? [BSC_WILLOW_RPC, ...BSC_RPC_SEEDS.filter(seed => seed !== BSC_WILLOW_RPC)]
    : BSC_RPC_SEEDS;
  const errors = [];
  let lastError = null;
  for (const [index, seed] of seeds.entries()) {
    try {
      const response = await fetch(seed, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) {
        const error = new Error('HTTP ' + response.status);
        error.status = response.status;
        throw error;
      }
      const body = await response.json();
      if (body.error) {
        const error = new Error(body.error.message || 'BSC RPC error');
        error.code = body.error.code ?? null;
        throw error;
      }
      return body.result;
    } catch (error) {
      lastError = error;
      errors.push('#' + (index + 1) + ' ' + bscErrorMessage(error));
    }
  }
  const error = new Error('BSC RPC ' + method + ' failed: ' + (errors.join(' | ') || 'no endpoints configured'));
  error.code = lastError?.code ?? null;
  error.status = lastError?.status ?? null;
  throw error;
}

function bscErrorMessage(error) {
  return String(error?.message || error || 'Unknown error')
    .replace(/https?:\/\/[^\s]+/gi, '[rpc-url]')
    .replace(/([?&](?:api[-_]?key|token|password)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function bscErrorKind(error) {
  const message = bscErrorMessage(error);
  if (/limit exceeded|rate limit|too many requests|HTTP 429|HTTP 403|\b429\b|\b403\b/i.test(message)) return 'rate';
  if (/head|timeout|timed out/i.test(message)) return 'temporary';
  if (/block range|range.*(?:exceed|limit|too)|too many blocks|exceeds.*block/i.test(message)) return 'range';
  return 'fatal';
}

async function bscGetLogs(pairAddress, fromBlock, toBlock, depth = 0, budget = null) {
  const range = toBlock - fromBlock + 1;
  if (budget) {
    if (budget.remaining <= 0) throw new Error('BSC log request budget exhausted');
    budget.remaining -= 1;
  }
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await bscRpcCall('eth_getLogs', [{
        address: pairAddress,
        topics: [PANCAKE_SWAP_TOPIC],
        fromBlock: '0x' + fromBlock.toString(16),
        toBlock: '0x' + toBlock.toString(16)
      }], range);
      if (!Array.isArray(result)) throw new Error('BSC eth_getLogs returned a non-array result');
      return result;
    } catch (error) {
      lastError = error;
      if (bscErrorKind(error) !== 'temporary') break;
    }
  }
  if (depth < 8 && range > 1 && bscErrorKind(lastError) === 'range') {
    const middle = fromBlock + Math.floor(range / 2) - 1;
    const left = await bscGetLogs(pairAddress, fromBlock, middle, depth + 1, budget);
    const right = await bscGetLogs(pairAddress, middle + 1, toBlock, depth + 1, budget);
    return [...left, ...right];
  }
  throw lastError || new Error('BSC eth_getLogs failed');
}

function swapLogNumber(value) {
  try { return BigInt(value ?? '0x0'); } catch { return 0n; }
}

function compareSwapLogsNewestFirst(left, right) {
  const leftBlock = swapLogNumber(left?.blockNumber);
  const rightBlock = swapLogNumber(right?.blockNumber);
  if (leftBlock !== rightBlock) return leftBlock > rightBlock ? -1 : 1;
  const leftIndex = swapLogNumber(left?.logIndex);
  const rightIndex = swapLogNumber(right?.logIndex);
  if (leftIndex !== rightIndex) return leftIndex > rightIndex ? -1 : 1;
  return 0;
}

async function pancakeswapTradesFromLogs(pair, match) {
  const pairAddress = match?.pairAddress;
  if (!pairAddress) throw new Error('PancakeSwap pair address is unavailable');
  let baseIsToken0 = String(match?.baseToken?.address || '').toLowerCase().replace(/^0x/, '') === FORTY_TWO_BSC_ADDRESS;
  try {
    const token0Raw = await bscRpcCall('eth_call', [{ to: pairAddress, data: '0x0dfe1681' }, 'latest']);
    const token0 = String(token0Raw || '').slice(-40).toLowerCase();
    if (/^[0-9a-f]{40}$/.test(token0)) baseIsToken0 = token0 === FORTY_TWO_BSC_ADDRESS;
  } catch {}
  async function tokenDecimals(address, fallback) {
    try {
      const raw = await bscRpcCall('eth_call', [{ to: address, data: '0x313ce567' }, 'latest']);
      const value = Number(BigInt(raw || '0x0'));
      if (value > 0 && value <= 36) return value;
    } catch {}
    return fallback;
  }
  const baseTokenAddress = match?.baseToken?.address || ('0x' + FORTY_TWO_BSC_ADDRESS);
  const quoteTokenAddress = match?.quoteToken?.address || null;
  let baseDecimals = Number(match?.baseToken?.decimals);
  let quoteDecimals = Number(match?.quoteToken?.decimals);
  if (!(baseDecimals > 0) && baseTokenAddress) baseDecimals = await tokenDecimals(baseTokenAddress, 8);
  if (!(quoteDecimals > 0) && quoteTokenAddress) quoteDecimals = await tokenDecimals(quoteTokenAddress, 18);
  if (!(baseDecimals > 0)) baseDecimals = 8;
  if (!(quoteDecimals > 0)) quoteDecimals = 18;
  const latestHex = await bscRpcCall('eth_blockNumber', []);
  const latest = Number(BigInt(latestHex || '0x0'));
  if (!(latest > 0)) throw new Error('BSC latest block is unavailable');
  const SPAN = 300000;
  const CHUNK = SPAN;
  const logs = [];
  const oldest = Math.max(0, latest - SPAN);
  const scanTip = Math.max(0, latest - 1);
  const budget = { remaining: 128 };
  let partial = false;
  let streamError = null;
  for (let to = scanTip; to >= oldest && logs.length < 200;) {
    const from = Math.max(oldest, to - CHUNK + 1);
    let chunk;
    try {
      chunk = await bscGetLogs(pairAddress, from, to, 0, budget);
    } catch (error) {
      if (bscErrorKind(error) !== 'rate') throw error;
      partial = true;
      streamError = bscErrorMessage(error);
      break;
    }
    logs.push(...chunk);
    if (from === oldest) break;
    to = from - 1;
  }
  const uniqueLogs = [...new Map(logs.map(log => [
    String(log?.transactionHash || log?.blockHash || log?.blockNumber || '') + ':' + String(log?.logIndex ?? ''),
    log
  ])).values()];
  const recent = uniqueLogs.sort(compareSwapLogsNewestFirst).slice(0, 100);
  if (!recent.length) return { page: 1, items: [], partial, error: streamError };
  const blockNumbers = [...new Set(recent.map(log => log.blockNumber))];
  const blockTimes = new Map();
  for (let i = 0; i < blockNumbers.length; i += 5) {
    await Promise.all(blockNumbers.slice(i, i + 5).map(async blockHex => {
      try {
        const block = await bscRpcCall('eth_getBlockByNumber', [blockHex, false]);
        if (block?.timestamp) blockTimes.set(blockHex, Number(BigInt(block.timestamp)));
        else partial = true;
      } catch { partial = true; }
    }));
  }
  const items = [];
  for (const log of recent) {
    try {
      const data = String(log.data || '').replace(/^0x/, '');
      if (data.length < 256) { partial = true; continue; }
      const word = (i) => BigInt('0x' + data.slice(i * 64, (i + 1) * 64));
      const amount0In = word(0), amount1In = word(1), amount0Out = word(2), amount1Out = word(3);
      const baseIn = baseIsToken0 ? amount0In : amount1In;
      const baseOut = baseIsToken0 ? amount0Out : amount1Out;
      const quoteIn = baseIsToken0 ? amount1In : amount0In;
      const quoteOut = baseIsToken0 ? amount1Out : amount0Out;
      const soldBase = baseIn > 0n;
      const baseAmountRaw = soldBase ? baseIn : baseOut;
      const quoteAmountRaw = soldBase ? quoteOut : quoteIn;
      if (baseAmountRaw <= 0n || quoteAmountRaw <= 0n) { partial = true; continue; }
      const baseAmount = Number(baseAmountRaw) / 10 ** baseDecimals;
      const quoteAmount = Number(quoteAmountRaw) / 10 ** quoteDecimals;
      const price = quoteAmount / baseAmount;
      const trader = Array.isArray(log.topics) && log.topics[2]
        ? '0x' + String(log.topics[2]).slice(-40)
        : null;
      items.push({
        id: String(log.transactionHash || '').slice(0, 10),
        side: soldBase ? 'SELL' : 'BUY',
        price,
        amount: baseAmount,
        total: quoteAmount,
        timestamp: blockTimes.get(log.blockNumber) || null,
        trader
      });
    } catch { partial = true; }
  }
  return { page: 1, items, partial, error: streamError };
}

async function pancakeswapMarketDetail(pair) {
  const summary = await pancakeswapMarketSummary(pair);
  let trades = null;
  let tradesStatus = {
    source: 'BSC Swap logs',
    available: false,
    partial: false,
    error: 'BSC RPC or pair metadata unavailable'
  };
  try {
    const pairAddress = summary.pairAddress || pair.pairAddress;
    const match = await pancakeswapPairMetadata({ ...pair, pairAddress }, false);
    if (!match?.pairAddress) throw new Error('PancakeSwap pair metadata unavailable');
    trades = await cached(
      'market:pancakeswap:trades:' + pair.tickerId + ':' + String(pairAddress).toLowerCase(),
      30000,
      () => pancakeswapTradesFromLogs(pair, match)
    );
    const loaded = Boolean(trades && Array.isArray(trades.items));
    tradesStatus = {
      source: 'BSC Swap logs',
      available: loaded,
      partial: Boolean(trades?.partial),
      error: loaded ? (trades?.error || null) : 'BSC RPC or pair metadata unavailable'
    };
  } catch (error) {
    const message = bscErrorMessage(error);
    trades = null;
    tradesStatus = {
      source: 'BSC Swap logs',
      available: false,
      partial: false,
      error: 'BSC trade stream: ' + message
    };
    console.warn('PancakeSwap trades fetch failed for ' + pair.tickerId + ':', message);
  }
  let high = null, low = null;
  const dayAgo = Math.floor(Date.now() / 1000) - 86400;
  for (const trade of trades?.items || []) {
    const tradeTs = Number(trade.timestamp);
    if ((tradeTs && tradeTs < dayAgo) || !(Number(trade.price) > 0)) continue;
    high = high === null ? trade.price : Math.max(high, trade.price);
    low = low === null ? trade.price : Math.min(low, trade.price);
  }
  const ticker = { ...(summary.ticker || {}) };
  if (high !== null) { ticker.high = high; ticker.low = low; }
  if (trades?.items?.length) {
    const last24h = trades.items.filter(t => { const ts = Number(t.timestamp); return !ts || ts >= dayAgo; });
    trades = { ...trades, items: last24h.length ? last24h : trades.items };
  }
  return { ...summary, ticker, orderbook: null, trades, tradesStatus };
}

const RAYDIUM_POOL_42_WSOL = 'EeEBBN5WGr8JHPvNdxVUx2yXegh6GYyhyLNMzScRrfxL';
const RAYDIUM_PAIRS = [
  { base: '42', quote: 'WSOL', tickerId: '42_WSOL', poolId: RAYDIUM_POOL_42_WSOL, tradeUrl: 'https://raydium.io/liquidity/increase/?mode=add&pool_id=' + RAYDIUM_POOL_42_WSOL }
];

function raydiumPairFor(tickerId) {
  return RAYDIUM_PAIRS.find(pair => pair.tickerId === tickerId) || RAYDIUM_PAIRS[0];
}

function raydiumMarketListing(pair) {
  return {
    exchange: 'raydium',
    exchangeName: 'Raydium (Solana)',
    pair: pair.base + '/' + pair.quote,
    tickerId: pair.tickerId,
    base: pair.base,
    quote: pair.quote,
    tradeUrl: pair.tradeUrl,
    source: config.markets.raydiumApiBase,
    available: false,
    status: 'external-live-market',
    asOf: Date.now(),
    ticker: {
      last: null,
      old24h: null,
      change24hPct: null,
      bid: null,
      ask: null,
      spread: null,
      spreadPct: null,
      high: null,
      low: null,
      baseVolume: null,
      quoteVolume: null,
      decimals: null,
      liquidityUsdt: null
    },
    valuation: {
      supplyYerb: null,
      marketCapUsdt: null,
      basis: null
    },
    history7d: null,
    liquidity: null,
    apiDocsUrl: 'https://api-v3.raydium.io'
  };
}

async function raydiumGet(path) {
  const base = config.markets.raydiumApiBase.endsWith('/')
    ? config.markets.raydiumApiBase.slice(0, -1)
    : config.markets.raydiumApiBase;
  const response = await fetch(base + path, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(config.markets.timeoutMs)
  });
  if (!response.ok) {
    console.warn('Raydium API returned HTTP ' + response.status + ' for ' + path);
    throw new Error('Raydium HTTP ' + response.status + ' for ' + path);
  }
  return response.json();
}

async function raydiumPool(poolId) {
  const body = await raydiumGet('/pools/info/ids?ids=' + poolId);
  return Array.isArray(body?.data) ? body.data[0] || null : null;
}

async function raydiumMarketSummary(pair) {
  const listing = raydiumMarketListing(pair);
  if (!config.markets.enabled) return listing;
  return cached('market:raydium:' + pair.tickerId, config.markets.cacheMs, async () => {
    try {
      const pool = await raydiumPool(pair.poolId).catch(() => null);
      // Raydium pool price is mintB per mintA; when mintA is the quote token
      // (WSOL) the 42 price in quote units is the inverse.
      const poolPrice = marketNumber(pool?.price);
      const mintAIsQuote = String(pool?.mintA?.symbol || '').toUpperCase() === String(pair.quote || '').toUpperCase();
      const orient = value => value > 0 ? (mintAIsQuote ? 1 / value : value) : null;
      const last = orient(poolPrice);
      if (!(last > 0)) throw new Error('Raydium: no live price for ' + pair.tickerId);
      const volume = marketNumber(pool?.day?.volume);
      const tvl = marketNumber(pool?.tvl);
      const month = pool?.month || {};
      const high = orient(marketNumber(month.priceMax));
      const low = orient(marketNumber(month.priceMin));
      return {
        ...listing,
        available: true,
        status: 'live-api',
        asOf: Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          old24h: null,
          change24hPct: null,
          high,
          low,
          baseVolume: null,
          quoteVolume: volume > 0 ? volume : null,
          liquidityUsdt: tvl > 0 ? tvl : null,
          poolBase: (() => { const a = marketNumber(pool?.mintAmountA), b = marketNumber(pool?.mintAmountB); const aIsBase = String(pool?.mintA?.symbol || '').toUpperCase() === '42'; return aIsBase ? a : b; })(),
          poolQuote: (() => { const a = marketNumber(pool?.mintAmountA), b = marketNumber(pool?.mintAmountB); const aIsBase = String(pool?.mintA?.symbol || '').toUpperCase() === '42'; return aIsBase ? b : a; })(),
          trades24h: await dexscreenerGet('/latest/dex/pairs/solana/' + pair.poolId)
            .then(body => { const t = Array.isArray(body?.pairs) ? body.pairs[0]?.txns?.h24 : null; return t ? (Number(t.buys) || 0) + (Number(t.sells) || 0) : null; })
            .catch(() => null)
        }
      };
    } catch (error) {
      console.warn('Raydium pool fetch failed for ' + pair.tickerId + ':', error.message);
      throw error; // do not cache failures
    }
  });
}

async function raydiumMarketHistory(pair, last) {
  if (!config.markets.enabled) return null;
  let saved = [];
  try { saved = await persistedMarketHistoryEntries('raydium-' + pair.tickerId); } catch { /* Snapshots only. */ }
  return marketHistory7d(saved, last, pair.quote, 'Explorer snapshots');
}

async function raydiumMarketDetail(pair) {
  const summary = await raydiumMarketSummary(pair);
  return { ...summary, orderbook: null, trades: null };
}

const XBTS_PAIRS = [
  { base: '42', quote: 'BTC', tickerId: '42_BTC', apiPair: '42_btc', tradeUrl: 'https://ex.xbts.io/market/XBTSX.42_XBTSX.BTC' }
];

function xbtsPairFor(tickerId) {
  return XBTS_PAIRS.find(pair => pair.tickerId === tickerId) || XBTS_PAIRS[0];
}

function xbtsMarketListing(pair) {
  return {
    exchange: 'xbts',
    exchangeName: 'XBTS',
    pair: pair.base + '/' + pair.quote,
    tickerId: pair.tickerId,
    base: pair.base,
    quote: pair.quote,
    tradeUrl: pair.tradeUrl,
    source: config.markets.xbtsApiBase,
    available: false,
    status: 'external-live-market',
    asOf: Date.now(),
    ticker: {
      last: null,
      old24h: null,
      change24hPct: null,
      bid: null,
      ask: null,
      spread: null,
      spreadPct: null,
      high: null,
      low: null,
      baseVolume: null,
      quoteVolume: null,
      decimals: null,
      liquidityUsdt: null
    },
    valuation: {
      supplyYerb: null,
      marketCapUsdt: null,
      basis: null
    },
    history7d: null,
    liquidity: null,
    apiDocsUrl: 'https://market-api-v1.xbts.io/'
  };
}

async function xbtsGet(path) {
  if (!config.markets.xbtsEnabled) return null;
  const base = config.markets.xbtsApiBase.endsWith('/')
    ? config.markets.xbtsApiBase.slice(0, -1)
    : config.markets.xbtsApiBase;
  const response = await fetch(base + path, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(config.markets.timeoutMs)
  });
  if (!response.ok) {
    console.warn('XBTS API returned HTTP ' + response.status + ' for ' + path);
    return null;
  }
  return response.json();
}

// XBTS public ticker: docs say https://public.xbts.io/ticker/<pair>; legacy api.xbts.io/api/ticker/<pair> kept as fallback.
// Polled at most every 2 hours while the API is flaky.
async function xbtsTickerBody(pair) {
  if (!config.markets.xbtsEnabled) return null;
  const candidates = [
    'https://public.xbts.io/ticker/' + pair.apiPair,
    config.markets.xbtsApiBase.replace(/\/$/, '') + '/api/ticker/' + pair.apiPair
  ];
  for (const url of candidates) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(config.markets.timeoutMs || 7000), headers: { accept: 'application/json' } });
      if (!response.ok) continue;
      const body = await response.json();
      if (body && typeof body === 'object') return body;
    } catch { /* try next */ }
  }
  return null;
}

async function xbtsMarketSummary(pair) {
  const listing = xbtsMarketListing(pair);
  if (!config.markets.enabled) return listing;
  return cached('market:xbts:' + pair.tickerId, 28800000, async () => {
    try {
      const body = await xbtsTickerBody(pair);
      const ticker = body?.[pair.base + '_' + pair.quote] || body?.[pair.apiPair.toUpperCase()] || null;
      const last = marketNumber(ticker?.last);
      if (!(last > 0)) return listing;
      const change24hPct = marketNumber(ticker?.percent_change);
      const bid = marketNumber(ticker?.buy);
      const ask = marketNumber(ticker?.sell);
      const spread = bid > 0 && ask > 0 ? ask - bid : null;
      const volume = marketNumber(ticker?.vol);
      const volumeCur = marketNumber(ticker?.vol_cur);
      return {
        ...listing,
        available: true,
        status: 'live-api',
        asOf: Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          old24h: change24hPct !== null && change24hPct > -100 ? last / (1 + change24hPct / 100) : null,
          change24hPct,
          bid: bid > 0 ? bid : null,
          ask: ask > 0 ? ask : null,
          spread,
          spreadPct: spread !== null && bid > 0 ? (spread / bid) * 100 : null,
          high: marketNumber(ticker?.high) > 0 ? marketNumber(ticker?.high) : null,
          low: marketNumber(ticker?.low) > 0 ? marketNumber(ticker?.low) : null,
          baseVolume: volume > 0 ? volume : null,
          quoteVolume: volumeCur > 0 ? volumeCur : null
        }
      };
    } catch (error) {
      console.warn('XBTS ticker fetch failed for ' + pair.tickerId + ':', error.message);
      return listing;
    }
  });
}

async function xbtsMarketHistory(pair, last) {
  if (!config.markets.enabled) return null;
  let saved = [];
  try { saved = await persistedMarketHistoryEntries('xbts-' + pair.tickerId); } catch { /* Snapshots only. */ }
  return marketHistory7d(saved, last, pair.quote, 'Explorer snapshots');
}

// XBTS is a BitShares DEX: recent trades come from the BitShares database API over
// websocket (get_trade_history for the XBTSX.42 / XBTSX.BTC market). Best-effort.
const XBTS_WS_NODES = ['wss://apis.xbts.io/ws', 'wss://btsws.roelandp.nl/ws'];

function xbtsWsCall(nodeUrl, apiId, method, params, timeoutMs = 10000) {
  if (!config.markets.xbtsEnabled) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    let ws;
    try { ws = new WebSocket(nodeUrl); } catch { return done(null); }
    const timer = setTimeout(() => { try { ws.close(); } catch {} done(null); }, timeoutMs);
    ws.onopen = () => { try { ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [apiId, method, params] })); } catch { done(null); } };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.id === 1) { clearTimeout(timer); try { ws.close(); } catch {} done(msg.error ? null : msg.result); }
      } catch { /* ignore */ }
    };
    ws.onerror = () => { clearTimeout(timer); done(null); };
  });
}

// XBTS public REST has no raw-trade endpoint, only hourly OHLC candles —
// the trade stream is filled from those (real market activity, hourly resolution).
async function xbtsTrades(pair) {
  try {
    const body = await xbtsGet('/api/history/market/' + pair.apiPair + '/24/hours').catch(() => null);
    if (!Array.isArray(body) || !body.length) return null;
    const items = body.map((candle) => {
      const open = marketNumber(candle?.open);
      const close = marketNumber(candle?.close);
      const vol = marketNumber(candle?.vol);
      const volCur = marketNumber(candle?.vol_cur);
      return {
        id: null,
        side: close !== null && open !== null ? (close >= open ? 'BUY' : 'SELL') : null,
        price: close,
        amount: vol,
        total: volCur,
        timestamp: marketEpochSeconds(candle?.time) || null,
        trader: null
      };
    }).filter(t => t.price !== null);
    return items.length ? { page: 1, items } : null;
  } catch { return null; }
}

async function xbtsTradesViaWs(pair) {
  const baseSymbol = 'XBTSX.' + pair.base;
  const quoteSymbol = 'XBTSX.' + pair.quote;
  for (const node of XBTS_WS_NODES) {
    const assets = await xbtsWsCall(node, 0, 'lookup_asset_symbols', [[baseSymbol, quoteSymbol]]);
    const baseAsset = Array.isArray(assets) ? assets.find(a => a && a.symbol === baseSymbol) : null;
    const quoteAsset = Array.isArray(assets) ? assets.find(a => a && a.symbol === quoteSymbol) : null;
    if (!baseAsset || !quoteAsset) continue;
    const history = await xbtsWsCall(node, 0, 'get_trade_history', [baseAsset.id, quoteAsset.id, 50, 0]);
    if (!Array.isArray(history) || !history.length) continue;
    const items = history.map((fill) => {
      const price = Number(fill?.price);
      const baseAmount = Number(fill?.pays);
      const quoteAmount = Number(fill?.receives);
      return {
        id: String(fill?.id || '').slice(0, 10),
        side: String(fill?.side || '').toUpperCase() === 'ASK' || Number(fill?.side) === 1 ? 'SELL' : 'BUY',
        price: price > 0 ? price : null,
        amount: baseAmount > 0 ? baseAmount : null,
        total: quoteAmount > 0 ? quoteAmount : null,
        timestamp: fill?.date ? Math.floor(new Date(String(fill.date).replace(' ', 'T') + 'Z').getTime() / 1000) : null,
        trader: null
      };
    }).filter(t => t.price !== null && t.amount !== null);
    if (items.length) return { page: 1, items };
  }
  return null;
}

async function xbtsMarketDetail(pair) {
  const summary = await xbtsMarketSummary(pair);
  const trades = (await xbtsTrades(pair).catch(() => null)) || (await xbtsTradesViaWs(pair).catch(() => null));
  // REST has no order book; expose the best bid/ask from the ticker as single levels.
  const ticker = summary.ticker || {};
  const bid = marketNumber(ticker.bid);
  const ask = marketNumber(ticker.ask);
  const orderbook = (bid > 0 || ask > 0)
    ? {
        bids: bid > 0 ? [{ price: bid, amount: null, total: null }] : [],
        asks: ask > 0 ? [{ price: ask, amount: null, total: null }] : []
      }
    : null;
  return { ...summary, orderbook, trades };
}

const MARKET_FEEDS = [
  ...(config.markets.nofinexEnabled ? NOFINEX_PAIRS.map(pair => ({ exchange: 'nofinex', pair })) : []),
  ...ALTQUICK_PAIRS.map(pair => ({ exchange: 'altquick', pair })),
  ...(config.markets.xbtsEnabled ? XBTS_PAIRS.map(pair => ({ exchange: 'xbts', pair })) : []),
  ...PANCAKESWAP_PAIRS.map(pair => ({ exchange: 'pancakeswap', pair })),
  ...RAYDIUM_PAIRS.map(pair => ({ exchange: 'raydium', pair }))
];

const CEX_EXCHANGES = new Set(['altquick', 'nofinex']);
const DETAIL_CHART_EXCHANGES = new Set(['altquick', 'nofinex', 'pancakeswap', 'raydium', 'xbts']);

async function cexOrderbookSnapshot(feed) {
  if (feed.exchange === 'altquick') return altquickOrderbookSnapshot(feed.pair);
  if (feed.exchange === 'nofinex') return nofinexOrderbookSnapshot(feed.pair);
  return null;
}

const OFFLINE_FEED_CACHE_MS = 300000;
const offlineFeedCache = new Map();

// Offline feeds are re-checked only every 5 minutes; online feeds keep the normal cache TTL.
async function marketSummaryForCached(feed) {
  const key = feed.exchange + ':' + (feed.pair?.tickerId || feed.pair?.pair || '');
  const now = Date.now();
  const hit = offlineFeedCache.get(key);
  if (hit && hit.expires > now) return hit.summary;
  let summary;
  try {
    summary = await marketSummaryFor(feed);
  } catch {
    return marketListingFor(feed);
  }
  if (summary.available === false) offlineFeedCache.set(key, { summary, expires: now + OFFLINE_FEED_CACHE_MS });
  else offlineFeedCache.delete(key);
  return summary;
}

function marketSummaryFor(feed) {
  if (feed.exchange === 'altquick') return altquickMarketSummary(feed.pair);
  if (feed.exchange === 'pancakeswap') return pancakeswapMarketSummary(feed.pair);
  if (feed.exchange === 'raydium') return raydiumMarketSummary(feed.pair);
  if (feed.exchange === 'xbts') return xbtsMarketSummary(feed.pair);
  return nofinexMarketSummary(feed.pair);
}

function marketListingFor(feed) {
  if (feed.exchange === 'altquick') return altquickMarketListing(feed.pair);
  if (feed.exchange === 'pancakeswap') return pancakeswapMarketListing(feed.pair);
  if (feed.exchange === 'raydium') return raydiumMarketListing(feed.pair);
  if (feed.exchange === 'xbts') return xbtsMarketListing(feed.pair);
  return nofinexMarketListing(feed.pair);
}

function marketHistoryFor(market, last) {
  if (market?.exchange === 'altquick') return altquickMarketHistory(altquickPairFor(market.tickerId), last);
  if (market?.exchange === 'pancakeswap') return pancakeswapMarketHistory(pancakeswapPairFor(market.tickerId), last);
  if (market?.exchange === 'raydium') return raydiumMarketHistory(raydiumPairFor(market.tickerId), last);
  if (market?.exchange === 'xbts') return xbtsMarketHistory(xbtsPairFor(market.tickerId), last);
  return nofinexMarketHistory(nofinexPairFor(market.tickerId), last);
}

function marketStoreKey(market) {
  return String(market?.exchange || 'market') + '-' + String(market?.tickerId || market?.pair || 'unknown');
}

async function marketHistoryRanges(market) {
  const saved = await persistedMarketHistoryEntries(marketStoreKey(market));
  const recent = (market.history7d?.sparkPoints || []).filter(point => point.observed === true);
  const now = Math.floor(Date.now() / 1000);
  const entries = [...new Map([...saved, ...recent]
    .map(point => [point.timestamp, point])).values()];
  return {
    '24h': referenceHistoryWindow(entries, 24, now),
    '7d': marketHistory7d(entries, marketNumber(market.ticker?.last), market.quote, market.exchangeName),
    '30d': referenceHistoryWindow(entries, 30 * 24, now)
  };
}

function marketDetailFor(exchangeId, base, quote) {
  if (exchangeId === 'altquick') {
    const pair = ALTQUICK_PAIRS.find(candidate =>
      candidate.base === base && (candidate.quote === quote || candidate.tickerId === base + '_' + quote));
    return pair ? altquickMarketDetail(pair) : null;
  }
  if (exchangeId === 'pancakeswap') {
    const pair = PANCAKESWAP_PAIRS.find(candidate =>
      candidate.base === base && (candidate.quote === quote || candidate.tickerId === base + '_' + quote));
    return pair ? pancakeswapMarketDetail(pair) : null;
  }
  if (exchangeId === 'raydium') {
    const pair = RAYDIUM_PAIRS.find(candidate =>
      candidate.base === base && (candidate.quote === quote || candidate.tickerId === base + '_' + quote));
    return pair ? raydiumMarketDetail(pair) : null;
  }
  if (exchangeId === 'xbts') {
    const pair = XBTS_PAIRS.find(candidate =>
      candidate.base === base && (candidate.quote === quote || candidate.tickerId === base + '_' + quote));
    return pair && config.markets.xbtsEnabled ? xbtsMarketDetail(pair) : null;
  }
  const pair = NOFINEX_PAIRS.find(candidate =>
    candidate.base === base && (candidate.quote === quote || candidate.tickerId === base + '_' + quote));
  return pair && config.markets.nofinexEnabled ? nofinexMarketDetail(pair) : null;
}

// BTC-quoted markets (BTC, BTCB) are converted to USDT through the BTC/USDT
// rate; WBNB is wrapped BNB and goes through the BNB/USDT rate instead.
const BTC_QUOTED = new Set(['BTC', 'BTCB']);
const BNB_QUOTED = new Set(['BNB', 'WBNB']);
const SOL_QUOTED = new Set(['SOL', 'WSOL']);

async function btcUsdtPrice() {
  const base = config.markets.coingeckoApiBase.endsWith('/')
    ? config.markets.coingeckoApiBase.slice(0, -1)
    : config.markets.coingeckoApiBase;
  return cached('market:btc-usdt', 60000, async () => {
    const response = await fetch(base + '/simple/price?ids=bitcoin&vs_currencies=usdt', {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(config.markets.timeoutMs)
    });
    if (!response.ok) return null;
    const body = await response.json();
    const value = marketNumber(body?.bitcoin?.usdt);
    return value !== null && value > 0 ? value : null;
  }).catch(() => null);
}

// DexScreener lookup for a token's USD rate: CoinGecko's free tier answers
// simple/price with an empty object unless an API key is supplied, so use the
// USD price of the highest-liquidity pair where the wanted token is the base
// and the quote is a USD stablecoin (USDT/USDC).
async function dexscreenerTopPairUsdt(searchQuery, baseSymbols, cacheKey) {
  const quoteSymbols = new Set(['USDT', 'USDC']);
  return cached(cacheKey, 60000, async () => {
    const body = await dexscreenerGet('/latest/dex/search?q=' + encodeURIComponent(searchQuery));
    const pairs = Array.isArray(body?.pairs) ? body.pairs : [];
    let best = null;
    let bestLiquidity = -1;
    for (const pair of pairs) {
      const baseSymbol = String(pair?.baseToken?.symbol || '').toUpperCase();
      const quoteSymbol = String(pair?.quoteToken?.symbol || '').toUpperCase();
      if (!baseSymbols.has(baseSymbol) || !quoteSymbols.has(quoteSymbol)) continue;
      const priceUsd = marketNumber(pair?.priceUsd);
      if (!(priceUsd > 0)) continue;
      const liquidityUsd = marketNumber(pair?.liquidity?.usd) || 0;
      if (liquidityUsd > bestLiquidity) {
        bestLiquidity = liquidityUsd;
        best = priceUsd;
      }
    }
    return best !== null && best > 0 ? best : null;
  }).catch(() => null);
}

async function dexscreenerBtcUsdt() {
  return dexscreenerTopPairUsdt('BTC/USDT', new Set(['BTC', 'BTCB', 'WBTC']), 'market:btc-usdt-dexscreener');
}

async function dexscreenerBnbUsdt() {
  return dexscreenerTopPairUsdt('BNB/USDT', new Set(['BNB', 'WBNB']), 'market:bnb-usdt-dexscreener');
}

async function dexscreenerSolUsdt() {
  return dexscreenerTopPairUsdt('SOL/USDT', new Set(['SOL', 'WSOL']), 'market:sol-usdt-dexscreener');
}

// When the external BTC/USDT rate is unavailable, derive it from the live
// pairs themselves: BTC/USDT = (42/USDT price) / (42/BTC price), averaged
// across every available BTC-quoted feed so one stale pair cannot skew it.
function impliedBtcUsdt(markets) {
  const usdt = (markets || []).find(m => m?.quote === 'USDT' && m?.available !== false);
  const usdtPrice = marketNumber(usdt?.ticker?.last);
  if (!(usdtPrice > 0)) return null;
  const rates = (markets || [])
    .filter(m => m?.available !== false && BTC_QUOTED.has(String(m?.quote || '').toUpperCase()))
    .map(m => marketNumber(m?.ticker?.last))
    .filter(price => price !== null && price > 0)
    .map(price => usdtPrice / price);
  if (!rates.length) return null;
  return rates.reduce((sum, value) => sum + value, 0) / rates.length;
}

async function resolveBtcUsdtWithSource(markets) {
  const coingecko = await btcUsdtPrice();
  if (coingecko) return { rate: coingecko, source: 'coingecko' };
  const dexscreener = await dexscreenerBtcUsdt();
  if (dexscreener) return { rate: dexscreener, source: 'dexscreener' };
  const implied = impliedBtcUsdt(markets);
  return implied ? { rate: implied, source: 'implied' } : { rate: null, source: null };
}

async function resolveBtcUsdt(markets) {
  return (await resolveBtcUsdtWithSource(markets)).rate;
}

// USDT value of one unit of every non-USDT quote currency used by the feeds.
async function resolveQuoteRates(markets) {
  const { rate: btcUsdt, source: btcUsdtSource } = await resolveBtcUsdtWithSource(markets);
  const bnbUsdt = await dexscreenerBnbUsdt();
  const solUsdt = await dexscreenerSolUsdt();
  return {
    btcUsdt,
    btcUsdtSource,
    bnbUsdt,
    bnbUsdtSource: bnbUsdt ? 'dexscreener' : null,
    solUsdt,
    solUsdtSource: solUsdt ? 'dexscreener' : null
  };
}

function quoteUsdtRate(quote, rates) {
  const normalized = String(quote || '').toUpperCase();
  if (BTC_QUOTED.has(normalized)) return { rate: rates?.btcUsdt || null, source: rates?.btcUsdtSource || null };
  if (BNB_QUOTED.has(normalized)) return { rate: rates?.bnbUsdt || null, source: rates?.bnbUsdtSource || null };
  if (SOL_QUOTED.has(normalized)) return { rate: rates?.solUsdt || null, source: rates?.solUsdtSource || null };
  return { rate: null, source: null };
}

function withOrderbookDepthUsdt(market, rates) {
  const depth = market?.orderbookDepth;
  if (!depth || !Array.isArray(depth.bands)) return market;
  const quote = String(market.quote || '').toUpperCase();
  const { rate: rawRate, source } = quote === 'USDT'
    ? { rate: 1, source: null }
    : quoteUsdtRate(quote, rates);
  const rate = Number(rawRate);
  if (!Number.isFinite(rate) || rate <= 0) return market;
  const convertSide = (side) => ({
    ...side,
    usdt: Number.isFinite(side?.quote) ? side.quote * rate : null
  });
  return {
    ...market,
    orderbookDepth: {
      ...depth,
      quoteUsdt: rate,
      quoteUsdtSource: source,
      bands: depth.bands.map(band => ({
        ...band,
        bids: convertSide(band.bids),
        asks: convertSide(band.asks)
      }))
    }
  };
}

function withQuoteVolumeUsdt(market, rates) {
  const quote = String(market?.quote || '').toUpperCase();
  const rawVolume = market?.ticker?.quoteVolume;
  if (rawVolume === null || rawVolume === undefined || rawVolume === '') return market;
  const volume = marketNumber(rawVolume);
  const { rate: rawRate, source } = quote === 'USDT'
    ? { rate: 1, source: null }
    : quoteUsdtRate(quote, rates);
  const rate = Number(rawRate);
  if (volume === null || volume < 0 || !Number.isFinite(rate) || rate <= 0) return market;
  return {
    ...market,
    ticker: {
      ...market.ticker,
      quoteVolumeUsdt: volume * rate,
      quoteVolumeUsdtSource: source
    }
  };
}

function withTradeVolumeUsdt(market, rates) {
  if (!Array.isArray(market?.trades?.items)) return market;
  const quote = String(market.quote || '').toUpperCase();
  const { rate: rawRate, source } = quote === 'USDT'
    ? { rate: 1, source: null }
    : quoteUsdtRate(quote, rates);
  const rate = Number(rawRate);
  if (!Number.isFinite(rate) || rate <= 0) return market;
  return {
    ...market,
    trades: {
      ...market.trades,
      quoteUsdt: rate,
      quoteUsdtSource: source,
      items: market.trades.items.map(trade => {
        const rawTotal = trade?.total;
        const total = rawTotal === null || rawTotal === undefined || rawTotal === '' ? null : marketNumber(rawTotal);
        return { ...trade, totalUsdt: total === null || total < 0 ? null : total * rate };
      })
    }
  };
}

function withOrderbookVolumeUsdt(market, rates) {
  if (!market?.orderbook || (!Array.isArray(market.orderbook.bids) && !Array.isArray(market.orderbook.asks))) return market;
  const quote = String(market.quote || '').toUpperCase();
  const { rate: rawRate, source } = quote === 'USDT'
    ? { rate: 1, source: null }
    : quoteUsdtRate(quote, rates);
  const rate = Number(rawRate);
  if (!Number.isFinite(rate) || rate <= 0) return market;
  const convert = order => {
    const rawTotal = order?.total;
    const total = rawTotal === null || rawTotal === undefined || rawTotal === '' ? null : marketNumber(rawTotal);
    return { ...order, totalUsdt: total === null || total < 0 ? null : total * rate };
  };
  return {
    ...market,
    orderbook: {
      ...market.orderbook,
      quoteUsdt: rate,
      quoteUsdtSource: source,
      bids: Array.isArray(market.orderbook.bids) ? market.orderbook.bids.map(convert) : market.orderbook.bids,
      asks: Array.isArray(market.orderbook.asks) ? market.orderbook.asks.map(convert) : market.orderbook.asks
    }
  };
}

async function coreSupplyYerb() {
  try {
    const supply = await cached('core-supply-yerb', 60000, () => supplyData());
    const value = marketNumber(supply?.totalAmountYerb);
    return value !== null && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function marketReferenceSummary(markets, rates = {}) {
  const sources = [];

  for (const market of markets || []) {
    if (!market || market.available === false) continue;
    if (market.base !== '42') continue;
    const quote = String(market.quote || '').toUpperCase();
    const last = marketNumber(market.ticker?.last);
    if (last === null || last <= 0) continue;
    const { rate, source } = quote === 'USDT' ? { rate: 1, source: null } : quoteUsdtRate(quote, rates);
    if (quote !== 'USDT' && !(rate > 0)) continue;
    const priceUsdt = last * rate;
    const highNative = marketNumber(market.ticker?.high);
    const lowNative = marketNumber(market.ticker?.low);
    const volume24hBase = marketNumber(market.ticker?.baseVolume);
    sources.push({
      volume24hBase: volume24hBase > 0 ? volume24hBase : 0,
      exchange: market.exchange,
      exchangeName: market.exchangeName,
      pair: market.pair,
      priceUsdt,
      nativeLast: last,
      nativeQuote: quote,
      quoteUsdt: quote === 'USDT' ? null : rate,
      quoteUsdtSource: source,
      conversion: quote === 'USDT' ? 'direct' : BTC_QUOTED.has(quote) ? 'btc' : BNB_QUOTED.has(quote) ? 'bnb' : 'sol',
      highUsdt: highNative > 0 ? highNative * rate : priceUsdt,
      lowUsdt: lowNative > 0 ? lowNative * rate : priceUsdt
    });
  }

  const prices = sources.map((source) => source.priceUsdt);
  const priceUsdt = prices.length
    ? prices.reduce((sum, value) => sum + value, 0) / prices.length
    : null;
  const lowUsdt = prices.length ? Math.min(...prices) : null;
  const highUsdt = prices.length ? Math.max(...prices) : null;
  const highs24h = sources.map((source) => source.highUsdt).filter((value) => value > 0);
  const lows24h = sources.map((source) => source.lowUsdt).filter((value) => value > 0);
  const high24hUsdt = highs24h.length ? Math.max(...highs24h) : highUsdt;
  const low24hUsdt = lows24h.length ? Math.min(...lows24h) : lowUsdt;
  const rangePct = priceUsdt && lowUsdt !== null && highUsdt !== null
    ? ((highUsdt - lowUsdt) / priceUsdt) * 100
    : null;
  const supplyYerb = (markets || [])
    .map((market) => marketNumber(market?.valuation?.supplyYerb))
    .find((value) => value !== null && value > 0) ?? null;
  const marketCapUsdt = supplyYerb !== null && priceUsdt !== null
    ? supplyYerb * priceUsdt
    : null;
  // Rolling last-24h volume (exchange ticker windows, not calendar day), converted at the average rate.
  const volume24hUsdt = priceUsdt !== null && sources.some((source) => source.volume24hBase > 0)
    ? sources.reduce((sum, source) => sum + source.volume24hBase, 0) * priceUsdt
    : null;

  return {
    base: '42',
    quote: 'USDT',
    method: 'live exchange price',
    priceUsdt,
    marketCapUsdt,
    supplyYerb,
    lowUsdt,
    highUsdt,
    low24hUsdt,
    high24hUsdt,
    rangePct,
    btcUsdt: rates.btcUsdt > 0 ? rates.btcUsdt : null,
    btcUsdtSource: rates.btcUsdtSource || null,
    bnbUsdt: rates.bnbUsdt > 0 ? rates.bnbUsdt : null,
    bnbUsdtSource: rates.bnbUsdtSource || null,
    solUsdt: rates.solUsdt > 0 ? rates.solUsdt : null,
    solUsdtSource: rates.solUsdtSource || null,
    sourceCount: sources.length,
    volume24hUsdt,
    sources
  };
}

function enrichMarketRow(market, reference, rates) {
  if (!market || !market.available) return market;
  const last = marketNumber(market.ticker?.last);
  if (!(reference.supplyYerb > 0) || !(last > 0)) return market;
  const quote = String(market.quote || '').toUpperCase();
  const { rate: quoteRate, source: quoteRateSource } = quoteUsdtRate(quote, rates);
  const lastUsdt = quote === 'USDT' ? last : quoteRate > 0 ? last * quoteRate : null;
  const ticker = { ...(market.ticker || {}), last };
  if (lastUsdt !== null && lastUsdt !== last) {
    ticker.lastUsdt = lastUsdt;
    ticker.quoteUsdt = quoteRate;
    ticker.quoteUsdtSource = quoteRateSource;
  }
  return {
    ...market,
    ticker,
    valuation: {
      supplyYerb: reference.supplyYerb,
      marketCapUsdt: lastUsdt !== null ? reference.supplyYerb * lastUsdt : null,
      basis: '42-coin Core UTXO-set total amount × ' + market.exchangeName + (lastUsdt !== null && lastUsdt !== last ? ' USDT-converted' : '') + ' last price'
    }
  };
}

async function currentMarketSummaries(includeDetails) {
  const results = await Promise.allSettled(MARKET_FEEDS.map(feed => marketSummaryForCached(feed)));
  const summaries = results.map((result, index) =>
    result.status === 'fulfilled' ? result.value : marketListingFor(MARKET_FEEDS[index]));
  if (!includeDetails) return summaries;
  return Promise.all(summaries.map(async (market, index) => {
    const feed = MARKET_FEEDS[index];
    if (!CEX_EXCHANGES.has(feed.exchange) || market.available === false) return market;
    const snapshot = await cexOrderbookSnapshot(feed).catch(() => null);
    return { ...market, orderbookDepth: snapshot?.orderbookDepth ?? null };
  }));
}

async function snapshotMarketHistoryFromFeeds() {
  if (!config.markets.enabled) return;

  const results = await Promise.allSettled(MARKET_FEEDS.map(feed => marketSummaryForCached(feed)));
  const summaries = results
    .filter((result) => result.status === 'fulfilled')
    .map((result) => result.value);

  if (summaries.length) {
    const supplyYerb = await coreSupplyYerb();
    const rates = await resolveQuoteRates(summaries);
    const rows = summaries.map(market => ({
      ...market,
      valuation: { ...(market.valuation || {}), supplyYerb }
    }));
    const reference = marketReferenceSummary(rows, rates);
    const markets = rows.map(market => enrichMarketRow(market, reference, rates));
    await recordMarketHistorySnapshot(markets, reference);
  }
}

function startMarketHistorySnapshots() {
  if (!config.markets.enabled) return;

  const run = () => {
    snapshotMarketHistoryFromFeeds().catch((error) => {
      console.warn('Market history background snapshot failed:', error.message);
    });
  };

  const warmup = setTimeout(run, 15000);
  warmup.unref?.();

  const interval = setInterval(run, config.markets.historySnapshotMs);
  interval.unref?.();
}

async function addressRichlistSnapshot(rpcClient) {
  return cached('address-richlist-balance', 60000, async () => {
    const raw = await rpcClient.call('getrichlist', [100]);
    if (Array.isArray(raw?.items)) return validateRichlist(raw);
    const height = await rpcClient.call('getblockcount');
    const bestblock = await rpcClient.call('getblockhash', [height]);
    return normalizeWalletRichlist(raw, height, bestblock);
  });
}

async function addressBalanceFromRichlist(rpcClient, address) {
  try {
    const snapshot = await addressRichlistSnapshot(rpcClient);
    const row = snapshot.items.find(item => item.address === address);
    if (!row) return null;
    return {
      balanceDuffs: row.balanceSatoshis,
      balanceYerb: fromDuffs(BigInt(row.balanceSatoshis)),
      receivedDuffs: null,
      receivedYerb: null,
      source: 'richlist top 100 (UTXO set)'
    };
  } catch {
    return null;
  }
}

async function addressRichlistRank(rpcClient, address) {
  try {
    const external = await externalRichlistSnapshot();
    const items = external
      ? await mergedRichlistItems(external, rpcClient)
      : (await addressRichlistSnapshot(rpcClient)).items;
    const key = richlistPayloadKey(address);
    const row = items.find(item => richlistPayloadKey(item.address) === key);
    return { available: true, rank: row?.rank ?? null, source: external ? 'merged' : 'core' };
  } catch {
    return { available: false, rank: null, source: null };
  }
}

// External eIquidus address index (eiquidus.42-coin.org) used when the local 42d
// build has no getaddress* RPCs. Amounts arrive as satoshi strings.
// Primary external index plus a known-compatible fallback (same eIquidus API format).
function externalIndexBases() {
  const primary = config.externalAddressIndex.apiBase.endsWith('/')
    ? config.externalAddressIndex.apiBase.slice(0, -1)
    : config.externalAddressIndex.apiBase;
  return [...new Set([primary, 'https://oldeiquidus.42-coin.org'])];
}

async function eiquidusFetchJson(path) {
  for (const base of externalIndexBases()) {
    try {
      const response = await fetch(base + path, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(config.externalAddressIndex.timeoutMs)
      });
      if (!response.ok) continue;
      return await response.json();
    } catch { /* try the next base */ }
  }
  return null;
}

function externalTransactionBlockHash(external) {
  return String(
    external?.tx?.blockhash
    || external?.tx?.blockHash
    || external?.blockhash
    || external?.blockHash
    || ''
  ).toLowerCase();
}

async function externalTransactionForLookup(txid) {
  if (!config.externalAddressIndex.enabled) return null;
  return cached('tx-ext-block:' + txid, 300000, async () => {
    const external = await eiquidusFetchJson('/ext/gettx/' + encodeURIComponent(txid));
    if (!external || typeof external !== 'object') throw new Error('External transaction index unavailable');
    return external;
  }, external => isHash(externalTransactionBlockHash(external))).catch(() => null);
}

// eIquidus "Coin Movements" data via its JSON API (/ext/getlasttxs/<minimum>),
// which indexes far more history than a local 100-block scan can cover.
async function externalMovement(minimum) {
  if (!config.externalAddressIndex.enabled) return null;
  return cached('movement-external:' + minimum, 60000, async () => {
    const rows = await eiquidusFetchJson('/ext/getlasttxs/' + encodeURIComponent(minimum));
    if (!Array.isArray(rows)) return null;
    return {
      source: 'eIquidus movement index (eiquidus.42-coin.org)',
      items: await Promise.all(rows.filter(row => row && row.txid).map(async row => {
        // Input count: prefer local Core (getrawtransaction works with blockhash, no txindex),
        // fall back to the external index /ext/gettx vin[].
        let inputs = null;
        try {
          const blockHash = row.blockhash || '';
          if (isHash(blockHash)) {
            // Same path as /api/tx: t42 has no txindex, so read the tx from its block.
            const tx = await cached('movement-tx:' + row.txid, 300000, async () => {
              const block = await callVerbose(rpc, 'getblock', blockHash, 2, 30000);
              if (Array.isArray(block.tx)) block.tx = await decodeBlockTransactions(rpc, block);
              return Array.isArray(block.tx)
                ? block.tx.find((item) => item && typeof item === 'object' && item.txid === row.txid)
                : null;
            });
            if (Array.isArray(tx?.vin)) inputs = tx.vin.length;
          }
        } catch { /* try external below */ }
        if (inputs == null) {
          try {
            const tx = await cached('movement-ext-tx:' + row.txid, 300000, async () =>
              eiquidusFetchJson('/ext/gettx/' + encodeURIComponent(row.txid)));
            const vin = tx?.tx?.vin;
            if (Array.isArray(vin)) inputs = vin.length;
          } catch { /* leave null */ }
        }
        return {
          txid: row.txid,
          blockHash: row.blockhash || '',
          height: Number(row.blockindex || 0),
          time: Number(row.timestamp || 0),
          outputYerb: String(row.amount || '0'),
          inputs,
          outputs: Number(row.recipients || 0)
        };
      }))
    };
  });
}

// The public eIquidus index renders /richlist as HTML; parse its table rows
// into the explorer snapshot schema (balances in satoshis).
async function externalRichlistSnapshot() {
  if (!config.externalAddressIndex.enabled) return null;
  return cached('external-richlist', 300000, async () => {
    // The page renders two rich-list tables with the same row markup: the first is
    // "Top 100 - Current Balance", the second "Top 100 - Received Coins"; a third
    // table is the wealth summary sidebar.
    const rowPattern = /<tr><td class="text-center">(\d+)<\/td><td><a class="breakWord" href="\/address\/([^"]+)">[^<]*<\/a>(?:<label\b[\s\S]*?<\/label>)?<\/td><td class="text-center">(\d+)\.<span class="decimal">(\d+)<\/span><\/td>/g;
    const parseRows = (slice) => {
      const rows = [];
      let match;
      rowPattern.lastIndex = 0;
      while ((match = rowPattern.exec(slice)) !== null) {
        let amountSatoshis;
        try {
          amountSatoshis = String(toDuffs(Number(match[3] + '.' + match[4])));
        } catch {
          continue;
        }
        rows.push({ rank: Number(match[1]), address: match[2], amountSatoshis });
      }
      return rows;
    };
    // Try each index base in order and accept the first that actually yields rich-list
    // rows, so a primary that is down or returns a non-richlist page (HTTP 200 stub)
    // falls through to the fallback (oldeiquidus), which serves identical data.
    for (const base of externalIndexBases()) {
      try {
        const response = await fetch(base + '/richlist', {
          headers: { accept: 'text/html', 'user-agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(config.externalAddressIndex.timeoutMs)
        });
        if (!response.ok) continue;
        const html = await response.text();
        const firstTable = html.indexOf('<table');
        const secondTable = firstTable === -1 ? -1 : html.indexOf('<table', firstTable + 1);
        const thirdTable = secondTable === -1 ? -1 : html.indexOf('<table', secondTable + 1);
        const balanceRows = parseRows(secondTable === -1 ? html : html.slice(0, secondTable));
        if (!balanceRows.length) continue;
        const items = balanceRows.map((row) => ({ rank: row.rank, address: row.address, balanceSatoshis: row.amountSatoshis }));
        items.sort((a, b) => (BigInt(b.balanceSatoshis) - BigInt(a.balanceSatoshis) > 0n ? 1 : -1));
        const listedSatoshis = String(items.reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n));
        const receivedItems = (secondTable === -1 ? [] : parseRows(html.slice(secondTable, thirdTable === -1 ? undefined : thirdTable)))
          .map((row) => ({ address: row.address, receivedSatoshis: row.amountSatoshis }))
          .sort((a, b) => (BigInt(b.receivedSatoshis) - BigInt(a.receivedSatoshis) > 0n ? 1 : -1))
          .slice(0, 100)
          .map((row, index) => ({ rank: index + 1, address: row.address, receivedSatoshis: row.receivedSatoshis }));
        return { items, listedSatoshis, receivedItems };
      } catch { /* try the next base */ }
    }
    return null;
  }).catch(() => null);
}

// Dedup by base58 payload, not by address string: the external index uses the
// falcon form (version 95, "9...") of the same 20-byte hash that Core reports
// as P2SH ("f..."), so string keys would list one holder twice.
function richlistPayloadKey(address) {
  const decoded = base58CheckDecode(String(address || ''));
  return decoded ? decoded.payload.toString('hex') : String(address);
}

async function mergedRichlistItems(external, rpc) {
  const merged = new Map();
  for (const item of external.items) merged.set(richlistPayloadKey(item.address), item);
  // Merge in the Core getrichlist rows so P2SH holders are not lost. Keep the raw
  // addresses (no falcon reinterpretation) so the list matches Core output.
  try {
    const local = await cached('richlist-rpc-merge', 60000, () => rpc.call('getrichlist', [100]));
    const localRows = Array.isArray(local?.richlist)
      ? local.richlist
      : Array.isArray(local?.items) ? local.items : [];
    for (const row of localRows) {
      const address = String(row?.address || '');
      if (!address || merged.has(richlistPayloadKey(address))) continue;
      try {
        const balanceSatoshis = typeof row?.balanceSatoshis === 'string'
          ? row.balanceSatoshis
          : String(toDuffs(row.balance));
        merged.set(richlistPayloadKey(address), { address, balanceSatoshis });
      } catch { /* skip unparseable balance */ }
    }
  } catch { /* external index only */ }
  return [...merged.values()]
    .sort((a, b) => (BigInt(b.balanceSatoshis) - BigInt(a.balanceSatoshis) > 0n ? 1 : -1))
    .slice(0, 100)
    .map((item, index) => ({ rank: index + 1, address: item.address, balanceSatoshis: item.balanceSatoshis }));
}

// Wealth distribution buckets (Top 10/100/1000) from the Core UTXO-set richlist.
async function wealthDistribution() {
  return cached('richlist-wealth-all', 120000, async () => {
    const result = await rpc.call('getrichlist', [1000]);
    const rows = Array.isArray(result?.richlist) ? result.richlist : [];
    const sum = (n) => String(rows.slice(0, n).reduce((total, row) => total + BigInt(toDuffs(row.balance)), 0n));
    return {
      addresses: Number.isSafeInteger(result?.addresses) ? result.addresses : rows.length,
      top5: sum(5),
      top10: sum(10),
      top50: sum(50),
      top100: sum(100),
      top500: sum(500),
      top1000: sum(1000)
    };
  }).catch(() => null);
}

async function localAddressTxDetails(address, txids) {
  const tip = await cached('address-delta-tip', 5000, () => rpc.call('getblockcount'));
  return Promise.all(txids.map(async txid => {
    try {
      const tx = await callVerbose(rpc, 'getrawtransaction', txid, true);
      // t42's verbose vin has no address/value: resolve previous outputs to detect spends.
      const enriched = await enrichTransaction(rpc, tx, cachedPreviousOutput).catch(() => null);
      const vinDetails = Array.isArray(enriched?.inputDetails) ? enriched.inputDetails : [];
      const destinations = output => scriptAddresses(output?.scriptPubKey, config.falcon);
      const incoming = (tx.vout || []).filter(output => destinations(output).includes(address));
      const outgoing = (tx.vin || []).filter((input, index) => {
        const detail = vinDetails[index];
        const addresses = detail?.addresses?.length ? detail.addresses : (input.address ? [input.address] : []);
        return addresses.includes(address);
      });
      if (!incoming.length && !outgoing.length) return { txid, available: false };
      const amount = output => Number.isSafeInteger(output.valueSat) ? BigInt(output.valueSat) : toDuffs(output.value);
      const spent = (tx.vin || []).reduce((sum, input, index) => {
        const detail = vinDetails[index];
        const addresses = detail?.addresses?.length ? detail.addresses : (input.address ? [input.address] : []);
        return addresses.includes(address) ? sum + toDuffs(detail?.amountYerb || input.value || 0) : sum;
      }, 0n);
      const net = incoming.reduce((sum, output) => sum + amount(output), 0n) - spent;
      const absolute = net < 0n ? -net : net;
      const hasRealInputs = (tx.vin || []).some(input => !input.coinbase);
      const isCoinbase = (tx.vin || []).some(input => input.coinbase);
      // A coinbase input is PoW; a real-input tx with an empty first output (or inside a
      // proof-of-stake block) is a coinstake (PoS).
      const stakeMarker = !isCoinbase && hasRealInputs && (tx.vout || [])[0] && !(tx.vout[0].scriptPubKey?.hex || '');
      let isPosBlock = false;
      if (!isCoinbase && hasRealInputs && !stakeMarker && tx.blockhash) {
        try {
          const block = await cachedPreviousOutput('blockflags:' + tx.blockhash, 300000, () => rpc.call('getblock', tx.blockhash));
          isPosBlock = String(block?.flags || '').includes('proof-of-stake');
        } catch { /* leave false */ }
      }
      const isPos = stakeMarker || isPosBlock;
      return {
        txid,
        available: true,
        height: tx.blockheight ?? (Number(tx.confirmations) > 0 ? Math.max(0, Number(tip) - Number(tx.confirmations) + 1) : null),
        blockHash: tx.blockhash ?? null,
        time: tx.time ?? tx.blocktime ?? null,
        confirmations: tx.confirmations ?? (tx.blockheight != null ? Math.max(0, Number(tip) - tx.blockheight + 1) : null),
        direction: isCoinbase ? 'pow' : (isPos ? 'pos' : net < 0n ? 'sent' : net > 0n ? 'received' : 'unchanged'),
        amountYerb: fromDuffs(absolute)
      };
    } catch {
      return { txid, available: false };
    }
  }));
}

// P2PK (pay-to-pubkey) addresses cannot be matched by addr() or a hash160-based raw() script:
// their outputs carry the raw 33-byte pubkey. Recover it from any transaction paying to the
// address and return the full output script hex (21<pubkey>ac), or null.
async function p2pkScriptForAddress(rpc, address, txids) {
  const decoded = base58CheckDecode(address);
  if (!decoded || !Buffer.isBuffer(decoded.payload) || decoded.payload.length !== 20) return null;
  for (const txid of txids.slice(0, 60)) {
    try {
      const tx = await callVerbose(rpc, 'getrawtransaction', txid, true);
      for (const output of tx?.vout || []) {
        const hex = output?.scriptPubKey?.hex || '';
        if (output?.scriptPubKey?.type === 'pubkey' && /^21[0-9a-f]{66}ac$/i.test(hex)) {
          const pubkey = Buffer.from(hex.slice(2, -2), 'hex');
          const hash = crypto.createHash('ripemd160').update(crypto.createHash('sha256').update(pubkey).digest()).digest();
          if (hash.equals(decoded.payload)) return hex;
        }
      }
    } catch { /* try the next transaction */ }
  }
  return null;
}

async function externalAddressIndex(address, offset, limit, hideZero = false) {
  if (!config.externalAddressIndex.enabled) return null;
  // eIquidus indexes falcon-reinterpreted addresses (same payload, version 95);
  // try the original form first, then the falcon form.
  const candidates = [address];
  const falconAddress = falconAddressFromP2sh(address, config.falcon);
  if (falconAddress !== address) candidates.push(falconAddress);
  for (const candidate of candidates) {
    try {
      const info = await eiquidusFetchJson('/ext/getaddress/' + encodeURIComponent(candidate));
      if (!info || info.error || !info.address) continue;
      // eIquidus ext/getaddress reports amounts in whole coins (e.g. "4.66247931", "0E-8").
      const coinToDuffs = value => {
        const text = String(value ?? '').trim();
        if (!text) return null;
        const parsed = Number(text);
        if (!Number.isFinite(parsed) || parsed < 0) return null;
        try { return String(toDuffs(parsed)); } catch { return null; }
      };
      const fetchRows = (rowOffset, rowLimit) => eiquidusFetchJson('/ext/getaddresstxs/' + encodeURIComponent(candidate) + '/' + rowOffset + '/' + rowLimit);
      let txRows;
      let txidsTotal;
      let txidsTotalAll = null;
      let pageOffset = offset;
      let p2pkTxids = null;
      if (hideZero) {
        const allRows = await cached('ext-txrows:' + candidate, 300000, async () => {
          const rows = [];
          while (rows.length < 5000) {
            const body = await fetchRows(rows.length, 100);
            if (!Array.isArray(body)) throw new Error('Address history page unavailable');
            rows.push(...body);
            if (body.length < 100) return rows;
          }
          return rows;
        });
        txidsTotalAll = allRows.length;
        const recoveryOffset = Math.min(offset, Math.max(0, Math.ceil(allRows.length / limit) - 1) * limit);
        p2pkTxids = allRows.slice(recoveryOffset, recoveryOffset + limit)
          .map(row => row?.txid || row?.addresses).filter(Boolean);
        const visibleRows = allRows.filter(row => {
          const sent = coinToDuffs(row?.sent);
          const received = coinToDuffs(row?.received);
          return sent === null || received === null || BigInt(sent) !== BigInt(received);
        });
        txidsTotal = visibleRows.length;
        pageOffset = Math.min(offset, Math.max(0, Math.ceil(txidsTotal / limit) - 1) * limit);
        txRows = visibleRows.slice(pageOffset, pageOffset + limit);
      } else {
        const txsBody = await fetchRows(offset, limit);
        txRows = Array.isArray(txsBody) ? txsBody : [];
        txidsTotal = offset + txRows.length;
        // eIquidus exposes no total count; when the requested page is full, count the rest by
        // paging (100/request, capped) and cache it so pagination reflects the real total.
        if (txRows.length === limit) {
          const counted = await cached('ext-txcount:' + candidate, 300000, async () => {
            let count = 0;
            while (count < 5000) {
              const rows = await fetchRows(count, 100);
              const n = Array.isArray(rows) ? rows.length : 0;
              count += n;
              if (n < 100) return count;
            }
            return 5000;
          });
          if (Number.isFinite(counted) && counted > txidsTotal) txidsTotal = counted;
        }
      }
      const txids = txRows.map(row => row?.txid || row?.addresses).filter(Boolean);
      const externalRows = new Map(txRows.map(row => [row?.txid, row]));
      const localDetails = await localAddressTxDetails(address, txids);
      const transactions = localDetails.map(detail => {
        const row = externalRows.get(detail.txid);
        if (detail.available || !row) return detail;
        const sentDuffs = coinToDuffs(row.sent);
        const receivedDuffs = coinToDuffs(row.received);
        const sent = sentDuffs !== null ? fromDuffs(BigInt(sentDuffs)) : null;
        const received = receivedDuffs !== null ? fromDuffs(BigInt(receivedDuffs)) : null;
        const amount = receivedDuffs !== null && BigInt(receivedDuffs) > 0n ? received : sent;
        return {
          ...detail,
          available: sentDuffs !== null || receivedDuffs !== null,
          time: row.timestamp ?? detail.time ?? null,
          direction: Number(row.sent || 0) > 0 && Number(row.received || 0) === 0 ? 'sent'
            : Number(row.received || 0) > 0 && Number(row.sent || 0) === 0 ? 'received'
            : 'unchanged',
          amountYerb: amount
        };
      });
      const balanceDuffs = coinToDuffs(info.balance);
      const receivedDuffs = coinToDuffs(info.received);
      return {
        balance: balanceDuffs !== null ? {
          balanceDuffs,
          balanceYerb: fromDuffs(BigInt(balanceDuffs)),
          receivedDuffs,
          receivedYerb: receivedDuffs !== null ? fromDuffs(BigInt(receivedDuffs)) : null,
          source: 'eIquidus address index (eiquidus.42-coin.org)'
        } : null,
        transactions,
        ...(hideZero ? { p2pkTxids, txidsTotalAll } : {}),
        txids,
        txidsReturned: txids.length,
        txidsTotal,
        txidsAvailable: true,
        txOffset: pageOffset,
        txLimit: limit,
        recentAvailable: false,
        externalIndex: true
      };
    } catch {
      continue;
    }
  }
  return null;
}

async function addressData(address, txLimit = 100, utxoLimit = 100) {
  const result = await ai.invoke('get_address', {
    address,
    tx_limit: Math.min(200, Math.max(1, txLimit)),
    utxo_limit: Math.min(200, Math.max(1, utxoLimit))
  });
  return result.data;
}

async function handlePublicApi(req, res, url) {
  const path = url.pathname;

  if (path.startsWith('/api/ipfs-preview/')) {
    const cid = decodeURIComponent(path.slice('/api/ipfs-preview/'.length)).trim();
    return sendIpfsImagePreview(req, res, cid);
  }

  if (path === '/api/v1') {
    return sendJson(res, 200, {
      name: '42-coin Explorer Light Public API',
      version: '1',
      readOnly: true,
      source: '42-coin Core RPC / native blockchain indexes',
      documentation: '/info',
      endpoints: {
        status: '/api/v1/status',
        blocks: '/api/v1/blocks?limit=12&offset=0',
        block: '/api/v1/block/:height-or-hash',
        transaction: '/api/v1/tx/:txid',
        address: '/api/v1/address/:address',
        richlist: '/api/v1/richlist',
        supply: '/api/v1/supply',
        emission: '/api/v1/emission?height=',
        peers: '/api/v1/network/peers',
        marketPrice: '/api/v1/market-price',
        markets: '/api/v1/markets',
        market: '/api/v1/market/nofinex/42/USDT'
      }
    });
  }

  if (path === '/api/v1/supply') {
    return sendJson(res, 200, await supplyData());
  }

  if (path === '/api/v1/emission') {
    const height = url.searchParams.get('height');
    const result = await ai.invoke('get_emission', height === null ? {} : { height });
    return sendJson(res, 200, result.data);
  }

  if (path === '/api/v1/network-map') {
    return sendJson(res, 200, await networkMapData());
  }

  if (path === '/api/v1/network/peers') {
    const snapshot = await peerSnapshotWithMemory();
    const hosts = [...new Set(snapshot.items.map(peer => serviceHost(peer.address)).filter(Boolean))];
    const geoByIp = await geolocateIps(hosts);
    const items = snapshot.items.map(peer => ({
      ...peer,
      geo: geoByIp.get(serviceHost(peer.address)) || null
    }));
    return sendJson(res, 200, {
      ...snapshot,
      items,
      current: false,
      note: '42-coin Core connection snapshot, refreshed every 15 minutes. Offline peers remain visible for 12 hours. Multiple connections can share an IP address.'
    });
  }

  if (path === '/api/v1/market-price') {
    const summaries = await currentMarketSummaries(false);
    const supplyYerb = await coreSupplyYerb();
    const rows = supplyYerb === null ? summaries : summaries.map(market => ({
      ...market,
      valuation: { ...(market.valuation || {}), supplyYerb }
    }));
    const reference = marketReferenceSummary(rows, await resolveQuoteRates(summaries));
    const primary = summaries.find(market => market.available !== false && market.base === '42' && market.ticker?.last > 0) || null;
    return sendJson(res, 200, {
      available: reference.sourceCount > 0,
      base: '42',
      quote: 'USDT',
      exchange: reference.sources[0]?.exchange,
      exchangeName: reference.sourceCount === 1 ? reference.sources[0].exchangeName : 'cross-exchange average',
      pair: '42/USDT',
      priceUsdt: reference.priceUsdt,
      high24hUsdt: reference.high24hUsdt,
      low24hUsdt: reference.low24hUsdt,
      marketCapUsdt: reference.marketCapUsdt,
      sourceCount: reference.sourceCount,
      sources: reference.sources.map(source => ({
        exchange: source.exchange,
        exchangeName: source.exchangeName,
        pair: source.pair,
        priceUsdt: source.priceUsdt,
        nativeLast: source.nativeLast,
        nativeQuote: source.nativeQuote,
        quoteUsdt: source.quoteUsdt,
        quoteUsdtSource: source.quoteUsdtSource,
        conversion: source.conversion
      })),
      source: reference.sourceCount ? 'cross-exchange average of ' + reference.sourceCount + ' live feed' + (reference.sourceCount === 1 ? '' : 's') : 'no live market feed',
      tradeUrl: primary?.tradeUrl || null,
      asOf: Date.now()
    });
  }

  if (path.startsWith('/api/v1/')) {
    const rewritten = new URL(url.toString());
    rewritten.pathname = '/api/' + path.slice('/api/v1/'.length);
    return handleApi(req, res, rewritten);
  }

  if (path === '/api/getdifficulty') {
    const mining = await rpc.call('getmininginfo').catch(() => null);
    const chain = await rpc.call('getblockchaininfo');
    return sendJson(res, 200, {
      'proof-of-work': mining?.difficulty?.['proof-of-work'] ?? chain.difficulty,
      'proof-of-stake': mining?.difficulty?.['proof-of-stake'] ?? null
    });
  }

  if (path === '/api/getconnectioncount') {
    return sendText(res, 200, await rpc.call('getconnectioncount'));
  }

  if (path === '/api/getblockcount') {
    return sendText(res, 200, await rpc.call('getblockcount'));
  }

  if (path === '/api/getmininginfo') {
    try {
      return sendJson(res, 200, await rpc.call('getmininginfo'));
    } catch {
      const [chain, hashRate] = await Promise.all([
        rpc.call('getblockchaininfo'),
        rpc.call('getnetworkhashps').catch(() => null)
      ]);
      return sendJson(res, 200, {
        blocks: chain.blocks,
        difficulty: chain.difficulty,
        networkhashps: hashRate,
        chain: chain.chain
      });
    }
  }

  if (path === '/api/getblockchaininfo') {
    return sendJson(res, 200, await rpc.call('getblockchaininfo'));
  }

  if (path === '/api/getblockhash') {
    const index = apiInt(url.searchParams.get('index'), -1, 0, Number.MAX_SAFE_INTEGER);
    if (index < 0) return sendJson(res, 400, { error: 'index is required.' });
    return sendText(res, 200, await rpc.call('getblockhash', [index]));
  }

  if (path === '/api/getblock') {
    const hash = (url.searchParams.get('hash') || '').trim();
    if (!isHash(hash)) return sendJson(res, 400, { error: 'Valid block hash is required.' });
    return sendJson(res, 200, await callVerbose(rpc, 'getblock', hash, 1));
  }

  if (path === '/api/getrawtransaction') {
    const txid = (url.searchParams.get('txid') || '').trim().toLowerCase();
    if (!isHash(txid)) return sendJson(res, 400, { error: 'Valid txid is required.' });
    const decrypt = url.searchParams.get('decrypt') !== '0';
    const tx = await callVerbose(rpc, 'getrawtransaction', txid, decrypt);
    return decrypt ? sendJson(res, 200, tx) : sendText(res, 200, tx);
  }

  if (path === '/api/getnetworkhashps') {
    return sendText(res, 200, await rpc.call('getnetworkhashps'));
  }

  if (path === '/ext/getmoneysupply') {
    const supply = await supplyData();
    return sendText(res, 200, supply.totalAmountYerb ?? 0);
  }

  if (path.startsWith('/ext/getaddress/')) {
    const address = decodeURIComponent(path.slice('/ext/getaddress/'.length));
    return sendJson(res, 200, await addressData(address));
  }

  if (path.startsWith('/ext/getaddresstxs/')) {
    const parts = path.slice('/ext/getaddresstxs/'.length).split('/');
    const address = decodeURIComponent(parts[0] || '');
    const start = apiInt(parts[1], 0, 0, Number.MAX_SAFE_INTEGER);
    const length = apiInt(parts[2], 50, 1, 100);
    const data = await addressData(address, Math.min(200, start + length), 1);
    const txids = data.history?.txids || [];
    return sendJson(res, 200, txids.slice(start, start + length));
  }

  if (path.startsWith('/ext/gettx/')) {
    const txid = decodeURIComponent(path.slice('/ext/gettx/'.length)).toLowerCase();
    if (!isHash(txid)) return sendJson(res, 400, { error: 'Invalid transaction ID.' });
    return sendJson(res, 200, await callVerbose(rpc, 'getrawtransaction', txid, true));
  }

  if (path.startsWith('/ext/getbalance/')) {
    const address = decodeURIComponent(path.slice('/ext/getbalance/'.length));
    const data = await addressData(address, 1, 1);
    if (data.history?.balance?.balanceYerb == null) return sendJson(res, 503, { error: 'Address balance unavailable from Core. Try again shortly.' });
    return sendText(res, 200, data.history.balance.balanceYerb);
  }

  if (path === '/ext/getnetworkpeers') {
    return sendJson(res, 200, await currentPeers());
  }

  if (path === '/ext/getbasicstats') {
    const [chain, supply, summaries] = await Promise.all([
      rpc.call('getblockchaininfo'),
      supplyData(),
      currentMarketSummaries(false)
    ]);
    const reference = marketReferenceSummary(summaries, await resolveQuoteRates(summaries));
    return sendJson(res, 200, {
      block_count: chain.blocks,
      money_supply: supply.totalAmountYerb ?? null,
      last_price_usdt: reference.priceUsdt,
      last_price_usd: reference.priceUsdt
    });
  }

  if (path === '/ext/getsummary') {
    const [chain, network, supply, hashRate, market] = await Promise.all([
      rpcOptional('getblockchaininfo'),
      rpcOptional('getnetworkinfo'),
      supplyData(),
      rpc.call('getnetworkhashps').catch(() => null),
      config.markets.nofinexEnabled ? nofinexMarketSummary(NOFINEX_PAIRS[0]).catch(() => null) : null
    ]);
    return sendJson(res, 200, {
      difficulty: chain?.difficulty ?? null,
      difficultyHybrid: '',
      supply: supply.totalAmountYerb ?? null,
      hashrate: hashRate,
      lastPrice: market?.ticker?.last ?? null,
      connections: network?.connections ?? null,
      blockcount: chain?.blocks ?? null
    });
  }

  if (path === '/ext/getcurrentprice') {
    const summaries = await currentMarketSummaries(false);
    const reference = marketReferenceSummary(summaries, await resolveQuoteRates(summaries));
    return sendJson(res, 200, {
      available: reference.sourceCount > 0,
      exchange: reference.sourceCount === 1 ? reference.sources[0].exchangeName : 'cross-exchange average',
      pair: '42/USDT',
      last_price_usdt: reference.priceUsdt,
      last_price_usd: reference.priceUsdt,
      source: reference.sourceCount ? 'cross-exchange average of ' + reference.sourceCount + ' live feed' + (reference.sourceCount === 1 ? '' : 's') : 'no live market feed',
      sources: reference.sources.map(source => ({
        exchange: source.exchangeName,
        pair: source.pair,
        priceUsdt: source.priceUsdt,
        conversion: source.conversion
      }))
    });
  }

  if (path === '/ext/getdistribution'
      || path.startsWith('/ext/getlasttxs/')
      || path.startsWith('/ext/getmasternoderewards/')
      || path.startsWith('/ext/getmasternoderewardstotal/')) {
    return sendJson(res, 501, {
      error: 'This legacy endpoint depended on the old explorer database and is not implemented in database-free Explorer Light.',
      documentation: '/info'
    });
  }

  return null;
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/map-svg') {
    return await sendFile(req, res, 'world-map-azimuthal.svg', 'image/svg+xml', 'no-store');
  }

  if (url.pathname === '/api/address-watch') {
    const data = await cached('address-watch:xeggex', 300000, () => lastXeggeXSend(rpc));
    return sendJson(res, 200, data);
  }

  if (url.pathname === '/api/richlist') {
    const external = await externalRichlistSnapshot();
    if (external) {
      try {
        const height = await rpc.call('getblockcount');
        const bestblock = await rpc.call('getblockhash', [height]);
        const items = await mergedRichlistItems(external, rpc);
        const supply = await coreSupplyYerb();
        // Last-active timestamp per listed address from the external index (newest tx), batched + cached.
        for (let i = 0; i < items.length; i += 10) {
          await Promise.all(items.slice(i, i + 10).map(async (item) => {
            try {
              const body = await cached('richlist-lasttx:' + item.address, 300000, async () =>
                eiquidusFetchJson('/ext/getaddresstxs/' + encodeURIComponent(item.address) + '/0/1'));
              const ts = Array.isArray(body) && body[0] ? Number(body[0].timestamp) : null;
              if (Number.isFinite(ts) && ts > 0) item.lastActive = ts;
            } catch { /* leave unset */ }
          }));
        }
        const listed = items.reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n);
        const supplyDuffs = supply !== null ? BigInt(String(toDuffs(supply))) : null;
        const total = supplyDuffs !== null && supplyDuffs >= listed ? supplyDuffs : listed;
        return sendJson(res, 200, {
          height,
          bestblock,
          addresses: items.length,
          txouts: 0,
          totalSatoshis: String(total),
          unattributedSatoshis: String(total > listed ? total - listed : 0n),
          wealth: await wealthDistribution(),
          items,
          receivedItems: external.receivedItems || [],
          stale: false,
          generatedAt: new Date().toISOString(),
          schemaVersion: 1,
          source: 'external index ' + config.externalAddressIndex.apiBase + ' + Core getrichlist',
          policy: 'Top addresses from the public eIquidus (<a href="https://eiquidus.42-coin.org/richlist" target="_blank" rel="noopener noreferrer">eiquidus.42-coin.org</a>) index merged with Core getrichlist (P2SH holders included); total supply from the Core UTXO set. Addresses are not individual owners.'
        });
      } catch {
        // Fall through to the local snapshot below.
      }
    }
    try {
      const data = await readRichlist(config.richlist.file, config.richlist.maxAgeMs);
      const active = await cached('richlist-block:' + data.bestblock, config.cacheMs,
        () => rpc.call('getblockhash', [data.height]));
      if (active !== data.bestblock) {
        return sendJson(res, 503, { error: 'Rich list snapshot was reorganized. Waiting for a refresh.' });
      }
      // Snapshot-only path: derive buckets locally, no Core scan (keeps the route read-only).
      data.wealth = {
        addresses: Number.isSafeInteger(data.addresses) ? data.addresses : data.items.length,
        top5: String(data.items.slice(0, 5).reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n)),
        top10: String(data.items.slice(0, 10).reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n)),
        top50: String(data.items.slice(0, 50).reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n)),
        top100: String(data.items.slice(0, 100).reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n)),
        top500: String(data.items.reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n)),
        top1000: String(data.items.reduce((sum, item) => sum + BigInt(item.balanceSatoshis), 0n))
      };
      return sendJson(res, 200, data);
    } catch {
      return sendJson(res, 503, { error: 'Rich list is unavailable. A valid snapshot and reachable Core node are required.' });
    }
  }

  if (url.pathname === '/api/health') {
    const height = await rpc.call('getblockcount');
    return sendJson(res, 200, { ok: true, rpc: true, height });
  }

  if (url.pathname === '/api/status') {
    const data = await cached('status', config.cacheMs, statusPayload);
    return sendJson(res, 200, data);
  }

  if (url.pathname === '/api/telemetry-baseline') {
    return sendJson(res, 200, await telemetryBaselinePayload());
  }

  if (url.pathname === '/api/market-reference') {
    const summaries = await currentMarketSummaries(false);
    const supplyYerb = await coreSupplyYerb();
    const rows = supplyYerb === null ? summaries : summaries.map(market => ({
      ...market,
      valuation: { ...(market.valuation || {}), supplyYerb }
    }));
    return sendJson(res, 200, marketReferenceSummary(rows, await resolveQuoteRates(summaries)));
  }

  if (url.pathname === '/api/markets') {
    const summaries = await currentMarketSummaries(true);
    const supplyYerb = await coreSupplyYerb();
    const rates = await resolveQuoteRates(summaries);
    const marketRows = await Promise.all(summaries.map(async market => ({
      ...market,
      valuation: { ...(market.valuation || {}), supplyYerb },
      history7d: await marketHistoryFor(market, market.ticker.last)
    })));
    const reference = marketReferenceSummary(marketRows, rates);
    const markets = marketRows.map(market => enrichMarketRow(market, reference, rates))
      .map(market => withOrderbookDepthUsdt(market, rates))
      .map(market => withQuoteVolumeUsdt(market, rates));
    await recordMarketHistorySnapshot(markets, reference);
    const referenceEntries = await persistedMarketHistoryEntries('reference-avg-usdt');
    const referenceHistory7d = marketHistory7d(referenceEntries, null, 'USDT', 'Cross-exchange average 42 price in USDT (all feeds)');
    return sendJson(res, 200, {
      referenceHistory7d,
      exchangeHistoryRanges: Object.fromEntries(await Promise.all(markets.map(async market =>
        [marketStoreKey(market), await marketHistoryRanges(market)]
      ))),
      referenceHistory24h: referenceHistoryWindow(referenceEntries, 24),
      referenceHistory30d: referenceHistoryWindow(referenceEntries, 30 * 24),
      generatedAt: new Date().toISOString(),
      reference,
      markets
    });
  }

  if (url.pathname.startsWith('/api/market/')) {
    const parts = decodeURIComponent(url.pathname.slice('/api/market/'.length)).split('/');
    const exchangeId = String(parts[0] || '').toLowerCase();
    if (exchangeId !== 'nofinex' && exchangeId !== 'altquick' && exchangeId !== 'pancakeswap' && exchangeId !== 'raydium' && exchangeId !== 'xbts') {
      return sendJson(res, 404, { error: 'Unknown market exchange.' });
    }
    let detail = null;
    try {
      detail = await marketDetailFor(exchangeId, parts[1], parts[2]);
    } catch (error) {
      console.warn('Market detail failed for ' + exchangeId + ':', error.message);
      return sendJson(res, 502, { error: 'Market feed temporarily unavailable.' });
    }
    if (!detail) return sendJson(res, 404, { error: 'Unknown ' + exchangeId + ' market pair.' });
    // Enrich like /api/markets so MARKET CAP EST and USDT conversion work on detail pages too.
    const summaries = await currentMarketSummaries(false);
    const supplyYerb = await coreSupplyYerb();
    const rows = supplyYerb === null ? summaries : summaries.map(market => ({
      ...market,
      valuation: { ...(market.valuation || {}), supplyYerb }
    }));
    const rates = await resolveQuoteRates(summaries);
    const reference = marketReferenceSummary(rows, rates);
    const history7d = await marketHistoryFor(detail, detail.ticker?.last);
    const enriched = withOrderbookVolumeUsdt(withTradeVolumeUsdt(enrichMarketRow({ ...detail, history7d }, reference, rates), rates), rates);
    const historyRanges = DETAIL_CHART_EXCHANGES.has(exchangeId)
      ? await marketHistoryRanges(enriched)
      : null;
    return sendJson(res, 200, { ...enriched, ...(historyRanges ? { historyRanges } : {}) });
  }

  if (url.pathname === '/api/extraction') {
    const requested = Number.parseInt(url.searchParams.get('limit') || '100', 10);
    const limit = Number.isFinite(requested) ? Math.min(1000, Math.max(1, requested)) : 100;
    const data = await cached('extraction:' + limit, config.cacheMs, () => extractionData(limit));
    return sendJson(res, 200, data);
  }

  if (url.pathname === '/api/blocks') {
    const requested = Number.parseInt(url.searchParams.get('limit') || String(config.recentBlocks), 10);
    const requestedOffset = Number.parseInt(url.searchParams.get('offset') || '0', 10);
    const limit = Number.isFinite(requested) ? Math.min(25, Math.max(1, requested)) : config.recentBlocks;
    const offset = Number.isFinite(requestedOffset) ? Math.max(0, requestedOffset) : 0;
    const data = await cached('blocks:' + limit + ':' + offset, config.cacheMs, () => recentBlocks(limit, offset));
    return sendJson(res, 200, data);
  }

  if (url.pathname === '/api/transactions') {
    const requestedLimit = Number.parseInt(url.searchParams.get('limit') || '50', 10);
    const requestedBlocks = Number.parseInt(url.searchParams.get('blocks') || '8', 10);
    const requestedOffset = Number.parseInt(url.searchParams.get('offsetBlocks') || '0', 10);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(500, Math.max(1, requestedLimit))
      : 50;
    const blockLimit = Number.isFinite(requestedBlocks)
      ? Math.min(100, Math.max(1, requestedBlocks))
      : 8;
    const blockOffset = Number.isFinite(requestedOffset)
      ? Math.max(0, requestedOffset)
      : 0;
    const cacheKey = 'transactions:' + limit + ':' + blockLimit + ':' + blockOffset;
    const data = await cached(
      cacheKey,
      Math.max(config.cacheMs, 10000),
      () => recentTransactions(limit, blockLimit, blockOffset)
    );
    return sendJson(res, 200, data);
  }

  if (url.pathname.startsWith('/api/block/')) {
    const identifier = decodeURIComponent(url.pathname.slice('/api/block/'.length));
    let hash;
    try {
      hash = await blockHashFromIdentifier(identifier);
    } catch (error) {
      return sendJson(res, 400, { error: 'Invalid block identifier.' });
    }
    const includeTransactions = url.searchParams.get('transactions') === '1'
      || url.searchParams.get('verbose') === '2';
    const block = await callVerbose(rpc, 'getblock', hash, includeTransactions ? 2 : 1);
    const blockStats = await rpc.call('getblockstats', [hash]).catch(() => null);
    if (blockStats) block.inputs = blockStats.ins ?? null;
    if (includeTransactions && Array.isArray(block.tx)) {
      block.tx = await decodeBlockTransactions(rpc, block);
      // Attach per-transaction fees so burned fees in PoS blocks are visible on the block page.
      block.tx = await Promise.all(block.tx.map(async tx => {
        const enriched = await enrichTransaction(rpc, tx, cachedPreviousOutput).catch(() => tx);
        normalizeTransactionAddresses(enriched, config.falcon);
        return enriched;
      }));
    }
    return sendJson(res, 200, block);
  }

  if (url.pathname.startsWith('/api/tx/')) {
    // t42 block-decoded txs lack size; decodeBlockTransactions derives it from raw hex length.
    const withSize = async (tx) => {
      if (!tx || tx.size != null) return tx;
      // t42 (v0.13-era core) has no size/vsize in TxToJSON and no txindex, so
      // getrawtransaction/gettransaction only work for mempool/wallet txs. The reliable
      // size source is the raw hex from the containing block (see decodeBlockTransactions,
      // which already sets size from hex length). Here: best-effort gettransaction /
      // verbose getrawtransaction, using their hex payload when size is absent.
      const sizeFromHex = (hex) => (typeof hex === 'string' && /^[0-9a-fA-F]+$/.test(hex) && hex.length >= 20)
        ? Math.floor(hex.length / 2) : null;
      try {
        const gt = await rpc.call('gettransaction', [tx.txid], 15000).catch(() => null);
        if (gt && typeof gt === 'object') {
          if (gt.size != null) return { ...tx, size: gt.size, vsize: gt.vsize ?? null };
          const size = sizeFromHex(gt.hex);
          // Non-segwit chain: vsize == size.
          if (size != null) return { ...tx, size, vsize: tx.vsize ?? size };
        }
      } catch { /* fall through */ }
      try {
        const full = await callVerbose(rpc, 'getrawtransaction', tx.txid, true).catch(() => null);
        if (full && full.size != null) return { ...tx, size: full.size, vsize: full.vsize ?? null };
        const size = full ? sizeFromHex(full.hex) : null;
        if (size != null) return { ...tx, size, vsize: tx.vsize ?? size };
      } catch { /* size stays unavailable */ }
      return tx;
    };

    const withSpendStatus = async (tx) => enrichTransactionSpendStatus(rpc, await withSize(tx));
    const txid = decodeURIComponent(url.pathname.slice('/api/tx/'.length)).toLowerCase();
    const findBlockTransaction = async (blockHash) => {
      const block = await callVerbose(rpc, 'getblock', blockHash, 2, 90000);
      if (block && Array.isArray(block.tx)) block.tx = await decodeBlockTransactions(rpc, block);
      const tx = block && Array.isArray(block.tx)
        ? block.tx.find((item) => item && typeof item === 'object' && item.txid === txid)
        : null;
      return { block, tx };
    };
    const enrichBlockTransaction = async (block, tx, blockHash) => {
      const enriched = await enrichTransaction(rpc, {
        ...tx,
        blockhash: tx.blockhash || block.hash || blockHash,
        confirmations: tx.confirmations ?? block.confirmations,
        blocktime: tx.blocktime || block.time,
        pos: String(block.flags || '').includes('proof-of-stake')
      }, cachedPreviousOutput);
      return normalizeTransactionAddresses(await withSpendStatus(enriched), config.falcon);
    };
    if (!isHash(txid)) return sendJson(res, 400, { error: 'Invalid transaction ID.' });

    const knownBlock = (url.searchParams.get('block') || '').toLowerCase();
    if (knownBlock) {
      if (!isHash(knownBlock)) return sendJson(res, 400, { error: 'Invalid block hash.' });
      let resolved = null;
      try {
        resolved = await findBlockTransaction(knownBlock);
      } catch (error) {
        console.warn('getblock failed for ?block=' + knownBlock + ': ' + (error?.message || error));
        if (error instanceof RpcError && error.httpStatus) throw error;
        if (error instanceof RpcError && /timed out/.test(error.message || '')) {
          return sendJson(res, 504, { error: 'The supplied block could not be read because 42-coin RPC timed out. Please try again.' });
        }
        resolved = null;
      }
      if (resolved?.tx) return sendJson(res, 200, await enrichBlockTransaction(resolved.block, resolved.tx, knownBlock));
      // Older Core builds may list block transactions as bare txid strings.
      const listed = resolved?.block && Array.isArray(resolved.block.tx) && resolved.block.tx.some((item) => typeof item === 'string' && item === txid);
      if (!listed) return sendJson(res, 404, { error: 'Transaction was not found in the supplied block.' });
    }

    try {
      const tx = await callVerbose(rpc, 'getrawtransaction', txid, true);
      const enriched = await enrichTransaction(rpc, await withBlockConsensus(rpc, tx), cachedPreviousOutput);
      return sendJson(res, 200, normalizeTransactionAddresses(await withSpendStatus(enriched), config.falcon));
    } catch (error) {
      if (error instanceof RpcError && error.code === -5) {
        const external = await externalTransactionForLookup(txid);
        const fallbackBlock = externalTransactionBlockHash(external);
        if (isHash(fallbackBlock)) {
          try {
            const resolved = await findBlockTransaction(fallbackBlock);
            if (resolved.tx) return sendJson(res, 200, await enrichBlockTransaction(resolved.block, resolved.tx, fallbackBlock));
          } catch (fallbackError) {
            console.warn('block fallback failed for ' + txid + ': ' + (fallbackError?.message || fallbackError));
            return sendJson(res, 502, {
              error: 'The external index returned a block hash, but the transaction block could not be read. Open the transaction from its block or try again later.',
              rpcCode: error.code
            });
          }
        }
        if (!external) {
          return sendJson(res, 503, {
            error: 'Direct transaction lookup is unavailable without a working external index. Open the transaction from its block with ?block=<hash> or try again later.',
            rpcCode: error.code
          });
        }
        return sendJson(res, 404, {
          error: 'Transaction not found by direct lookup. Open it from a block with ?block=<hash> or try again when the external index has newer data.',
          rpcCode: error.code
        });
      }
      throw error;
    }
  }

  if (url.pathname.startsWith('/api/qr/')) {
    const address = decodeURIComponent(url.pathname.slice('/api/qr/'.length));
    if (!/^[1-9A-HJ-NP-Za-km-z]{26,40}$/.test(address)) return sendJson(res, 400, { error: 'Invalid address.' });
    const validation = await cached('qr-address:' + address, 60000, () => rpc.call('validateaddress', [address]));
    if (!validation.isvalid) return sendJson(res, 400, { error: 'Invalid address.' });
    const svg = await QRCode.toString(address, { type: 'svg', errorCorrectionLevel: 'M', margin: 4, width: 200 });
    res.writeHead(200, securityHeaders({ 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' }));
    return res.end(req.method === 'HEAD' ? undefined : svg);
  }
  if (url.pathname === '/api/network-history') {
    const days = apiInt(url.searchParams.get('days'), 7, 1, 30);
    const since = Date.now() / 1000 - days * 86400;
    const items = (await networkHistory.read()).filter(row => row.time >= since);
    return sendJson(res, 200, { days, intervalSeconds: 300, items });
  }
  if (url.pathname === '/api/peers') return sendJson(res, 200, await currentPeers());
  if (url.pathname === '/api/movement') {
    const minimum = url.searchParams.get('minimum') || '0.001';
    if (!/^\d{1,12}(?:\.\d{1,8})?$/.test(minimum)) return sendJson(res, 400, { error: 'Invalid minimum amount.' });
    const external = await externalMovement(minimum).catch(() => null);
    if (external) return sendJson(res, 200, { minimum, source: external.source, items: external.items, thresholds: { low: config.movement.lowWarning, high: config.movement.highWarning } });
    const data = await cached('movement:100', 60000, () => recentMovementBlocks(rpc, 100));
    return sendJson(res, 200, { ...data, minimum, source: 'local Core scan (100 blocks)', items: data.items.filter(tx => toDuffs(tx.outputYerb) >= toDuffs(minimum)), thresholds: { low: config.movement.lowWarning, high: config.movement.highWarning } });
  }
  if (url.pathname === '/api/network-map') {
    return sendJson(res, 200, await networkMapData());
  }

  if (url.pathname.startsWith('/api/address/')) {
    const address = decodeURIComponent(url.pathname.slice('/api/address/'.length)).trim();
    if (!address || address.length > 128) {
      return sendJson(res, 400, { error: 'Invalid 42-coin address.' });
    }

    const requestedPage = Number(url.searchParams.get('page') || 1);
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1 || requestedPage > 1000000) {
      return sendJson(res, 400, { error: 'Invalid address history page.' });
    }

    const utxoPage = Number(url.searchParams.get('utxo_page') || 1);
    if (!Number.isSafeInteger(utxoPage) || utxoPage < 1 || utxoPage > 1000000) {
      return sendJson(res, 400, { error: 'Invalid unspent-output page.' });
    }
    const zeroTxParam = url.searchParams.get('hide_zero_tx');
    const zeroUtxoParam = url.searchParams.get('hide_zero_utxo');
    if (![null, '0', '1'].includes(zeroTxParam) || ![null, '0', '1'].includes(zeroUtxoParam)) {
      return sendJson(res, 400, { error: 'Invalid address zero-value filter.' });
    }
    const hideZeroTx = zeroTxParam === '1';
    const hideZeroUtxo = zeroUtxoParam === '1';
    const result = await ai.invoke('get_address', {
      address,
      tx_limit: 40,
      tx_offset: (requestedPage - 1) * 40,
      utxo_limit: 40,
      utxo_offset: (utxoPage - 1) * 40,
      hide_zero_tx: hideZeroTx,
      hide_zero_utxo: hideZeroUtxo
    });

    if (!result.data?.isValid) {
      return sendJson(res, 404, { error: 'Invalid 42-coin address.' });
    }

    const richlistRankPromise = addressRichlistRank(rpc, address);
    try {
      const history = result.data.history;
      const coreEmpty = !history.available
        || (history.balance == null
          && (history.txidsTotal || 0) === 0
          && (history.utxosTotal || 0) === 0);
      // t42 has no getaddresstxids: even with a working UTXO scan, take tx history from the external index.
      if (history.limited || coreEmpty || !history.txidsAvailable) {
        const external = await externalAddressIndex(address, (requestedPage - 1) * 40, 40, hideZeroTx);
        if (external) {
          Object.assign(result.data.history, external);
        } else {
          Object.assign(result.data.history, await recentAddressHistory(rpc, address, (requestedPage - 1) * 40, 40, cachedPreviousOutput, hideZeroTx));
          if (!result.data.history.balance) {
            result.data.history.balance = await addressBalanceFromRichlist(rpc, address);
          }
        }
      } else {
        result.data.history.transactions = await addressActivity(rpc, address, result.data.history.txids || [], cached);
      }
    } catch {
      result.data.history.transactions = [];
    }
    // P2PK recovery uses the isolated scan RPC client and the same enable flag.
    const history = result.data.history;
    const recoveryTxids = Array.isArray(history.p2pkTxids) ? history.p2pkTxids : history.txids;
    delete history.p2pkTxids;
    if (config.addressScan.enabled && history.utxosAvailable && Array.isArray(recoveryTxids) && recoveryTxids.length) {
      try {
        const scannedList = await cached('address-p2pk-recovery:' + address, config.addressScan.cacheMs, async () => {
          const p2pkScript = await p2pkScriptForAddress(rpc, address, recoveryTxids);
          if (!p2pkScript) return null;
          const scanObjects = ['addr(' + address + ')'];
          const falconForm = falconAddressFromP2sh(address, config.falcon);
          if (falconForm !== address) scanObjects.push('addr(' + falconForm + ')');
          const decoded = base58CheckDecode(address);
          if (decoded && Buffer.isBuffer(decoded.payload) && decoded.payload.length === 20) {
            const hex = decoded.payload.toString('hex');
            scanObjects.push('raw(76a914' + hex + '88ac)', 'raw(a914' + hex + '87)');
          }
          scanObjects.push('raw(' + p2pkScript + ')');
          const scan = await scanRpc.call('scantxoutset', ['start', scanObjects], 180000);
          const unspents = Array.isArray(scan?.unspents) ? scan.unspents : [];
          return unspents.map(row => ({
            txid: row.txid,
            vout: row.vout,
            outputIndex: row.vout,
            height: row.height ?? null,
            coinbase: Boolean(row.coinbase),
            satoshis: Math.round(Number(row.amount) * 1e8),
            scriptPubKey: row.scriptPubKey
          }));
        });
        if (Array.isArray(scannedList) && scannedList.length) {
          const list = hideZeroUtxo ? filterZeroUtxos(scannedList) : scannedList;
          const utxoLimit = 40;
          const utxoOffset = Math.min((utxoPage - 1) * utxoLimit, Math.max(0, Math.ceil(list.length / utxoLimit) - 1) * utxoLimit);
          const utxoEnd = list.length - utxoOffset;
          history.utxos = list.slice(Math.max(0, utxoEnd - utxoLimit), utxoEnd).reverse();
          history.utxosReturned = history.utxos.length;
          history.utxosTotal = list.length;
          if (hideZeroUtxo) history.utxosTotalAll = scannedList.length;
          history.utxoOffset = utxoOffset;
          history.utxoLimit = utxoLimit;
          if (!history.balance) {
            const total = list.reduce((sum, row) => sum + BigInt(row.satoshis || 0), 0n);
            history.balance = {
              balanceDuffs: total.toString(),
              balanceYerb: fromDuffs(total),
              receivedDuffs: null,
              receivedYerb: null,
              source: 'unspent outputs (scantxoutset)'
            };
          }
        }
      } catch (error) { console.warn('p2pk scantxoutset failed for ' + address + ':', error?.message || error); }
    }
    // t42 scantxoutset omits height; recover block height for the visible UTXO page via the
    // external eIquidus index (cached), so "block N" is not a dash.
    if (Array.isArray(history.utxos)) {
      await Promise.all(history.utxos.map(async utxo => {
        if (utxo.height != null || !utxo.txid) return;
        try {
          const body = await cached('addr-ext-tx:' + utxo.txid, 300000, async () =>
            eiquidusFetchJson('/ext/gettx/' + encodeURIComponent(utxo.txid)));
          // eIquidus ext/gettx has no blockheight; derive it: tip - confirmations + 1.
          const confirmations = Number(body?.confirmations || 0);
          const blockcount = Number(body?.blockcount || 0);
          const blockHeight = confirmations > 0 && blockcount > 0 ? blockcount - confirmations + 1 : 0;
          if (blockHeight > 0) utxo.height = blockHeight;
          if (confirmations > 0) utxo.confirmations = confirmations;
          const blockHash = body?.tx?.blockhash || body?.blockhash || null;
          if (!utxo.blockHash && blockHash) utxo.blockHash = blockHash;
        } catch { /* leave null */ }
      }));
      // Newest first within the visible page (height recovered above; unknown heights sink to the bottom).
      history.utxos.sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
    }
    const richlistRank = await richlistRankPromise;
    result.data.richlistRank = richlistRank.rank;
    result.data.richlistRankAvailable = richlistRank.available;
    result.data.richlistRankSource = richlistRank.source;
    return sendJson(res, 200, result.data);
  }

  if (url.pathname === '/api/search') {
    const query = url.searchParams.get('q') || '';
    const classified = classifySearchInput(query);
    if (classified.kind === 'empty') return sendJson(res, 400, { error: 'Enter a block height, block hash, transaction ID, or 42-coin address.' });

    if (classified.kind === 'height') {
      await rpc.call('getblockhash', [classified.value]);
      return sendJson(res, 200, { type: 'block', target: String(classified.value) });
    }

    if (classified.kind === 'hash') {
      try {
        await callVerbose(rpc, 'getblock', classified.value, 1);
        return sendJson(res, 200, { type: 'block', target: classified.value });
      } catch (blockError) {
        try {
          const tx = await callVerbose(rpc, 'getrawtransaction', classified.value, true);
          const block = String(tx?.blockhash || tx?.blockHash || '').toLowerCase();
          return sendJson(res, 200, { type: 'tx', target: classified.value, block: isHash(block) ? block : undefined });
        } catch (txError) {
          if (txError instanceof RpcError && txError.code === -5) {
            const external = await externalTransactionForLookup(classified.value);
            const block = externalTransactionBlockHash(external);
            if (isHash(block)) return sendJson(res, 200, { type: 'tx', target: classified.value, block });
          }
          throw blockError;
        }
      }
    }

    try {
      const validation = await rpc.call('validateaddress', [classified.value]);
      if (validation?.isvalid) {
        return sendJson(res, 200, {
          type: 'address',
          target: classified.value,
          supported: true
        });
      }
    } catch {
      // Older nodes may not expose validateaddress.
    }

    return sendJson(res, 404, { error: 'No block, transaction, or 42-coin address matched that search.' });
  }

  return sendJson(res, 404, { error: 'API route not found.' });
}

const staticFiles = new Map([
  ['/world-map.svg', ['world-map.svg', 'image/svg+xml']],
  ['/world-map-azimuthal.svg', ['world-map-azimuthal.svg', 'image/svg+xml', 'no-cache']],
  ['/map-labels.json', ['map-labels.json', 'application/json', 'no-cache']],
  ['/map-country-labels.json', ['map-country-labels.json', 'application/json', 'no-cache']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/theme.js', ['theme.js', 'text/javascript; charset=utf-8']],
  ['/theme-boot.js', ['theme-boot.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/42-coin-logo.png', ['42-coin-logo.png', 'image/png']],
  ['/42-center.png', ['42-center.png', 'image/png', 'no-cache']],
  ['/robots.txt', ['robots.txt', 'text/plain; charset=utf-8']]
]);

// HTML pages are sent with the theme cookie applied to the static <html> tag,
// so even the first paint before any script matches the user's chosen theme.
async function sendHtmlPage(req, res, fileName) {
  const cookieTheme = /42-coin-explorer-color-theme=(dark|light)/.exec(req.headers.cookie || '')?.[1];
  let data = await fs.readFile(path.join(publicDir, fileName), 'utf8');
  if (cookieTheme) data = data.replace('data-color-theme="light"', 'data-color-theme="' + cookieTheme + '"');
  data = data
    .replace(/(<small id="footer-version"[^>]*>)v-[0-9a-f]+(?: \[[^\]]*\])?<\/small>/, '$1v-' + BUILD_VERSION + '</small>')
    .replace(/\?v=[0-9a-f]+(")/g, '?v=' + BUILD_VERSION + '$1');
  res.writeHead(200, securityHeaders({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-length': Buffer.byteLength(data) }));
  if (req.method === 'HEAD') return res.end();
  res.end(data);
}

async function sendFile(req, res, fileName, contentType, cacheControl = 'no-cache') {
  const data = await fs.readFile(path.join(publicDir, fileName));
  res.writeHead(200, securityHeaders({
    'content-type': contentType,
    'cache-control': cacheControl,
    'content-length': data.length
  }));
  if (req.method === 'HEAD') return res.end();
  res.end(data);
}

async function requestHandler(req, res) {
  loadDiagnostics?.recordHttp();
  const clientIp = requestClientIp(req);
  const clientLogIp = requestLogIp(clientIp);
  const logMetadata = requestLogMetadata(req, config.http.diagnostics.enabled);
  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
  } catch {
    // Malformed request targets (e.g. scanner probes like "//host%2f..") must not 500.
    return sendJson(res, 400, { error: 'Invalid request URL.' });
  }
  if (isAiPath(url.pathname) || url.pathname.startsWith('/api/') || url.pathname.startsWith('/ext/')) {
    res.once('finish', () => {
      console.log(requestLogTimestamp(config.http.diagnostics.enabled) + 'HTTP ' + (req.method || 'UNKNOWN') + ' ' + url.pathname + ' ' + res.statusCode + ' ip=' + clientLogIp + logMetadata);
      requestDiagnostics?.record({
        ip: clientIp,
        userAgent: requestLogUserAgent(req.headers?.['user-agent'], config.http.diagnostics.enabled)
      });
    });
  }
  try {
    if (config.http.jsonNavigationGuardEnabled && isJsonNavigationApiProbe(req.headers, url.pathname)) {
      return sendJson(res, 429, {
        error: 'Automated JSON navigation is not allowed.',
        code: 'JSON_NAVIGATION_BLOCKED'
      });
    }

    if (isAiPath(url.pathname)) {
      return await handleAi(req, res, url);
    }

    if (req.method === 'OPTIONS' && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ext/'))) {
      res.writeHead(204, securityHeaders({
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
        'access-control-allow-headers': 'content-type, accept',
        'access-control-max-age': '86400'
      }));
      return res.end();
    }

    if (!['GET', 'HEAD'].includes(req.method || '')) {
      return sendJson(res, 405, { error: 'Method not allowed.' });
    }

    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ext/')) {
      const publicResult = await handlePublicApi(req, res, url);
      if (publicResult !== null) return publicResult;
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return sendJson(res, 404, { error: 'Legacy API route not found.', documentation: '/info' });
    }

    const staticFile = staticFiles.get(url.pathname);
    if (staticFile) return await sendFile(req, res, staticFile[0], staticFile[1], staticFile[2] || 'no-cache');

    if (url.pathname === '/info') {
      return await sendHtmlPage(req, res, 'info.html');
    }

    if (url.pathname === '/'
      || url.pathname === '/blocks'
      || ['/network', '/movement'].includes(url.pathname)
      || url.pathname === '/transactions'
      || url.pathname === '/addresses'
      || url.pathname === '/richlist'
      || url.pathname === '/extraction'
      || url.pathname.startsWith('/block/')
      || url.pathname.startsWith('/tx/')
      || url.pathname.startsWith('/address/')

      || url.pathname === '/node-map'
      || url.pathname === '/markets'
      || url.pathname.startsWith('/markets/')) {
      return await sendHtmlPage(req, res, 'index.html');
    }

    return sendJson(res, 404, { error: 'Page not found.' });
  } catch (error) {
    if (error instanceof URIError) return sendJson(res, 400, { error: 'Invalid URL encoding.' });
    if (error instanceof AiToolError) {
      return sendJson(res, error.status, {
        ok: false,
        error: {
          code: error.code,
          message: error.message
        }
      });
    }

    const isRpc = error instanceof RpcError;
    const notFound = isRpc && [-5, -8].includes(error.code);
    const status = notFound ? 404 : (isRpc ? (error.httpStatus ?? 502) : 500);
    console.error(requestLogTimestamp(config.http.diagnostics.enabled) + 'HTTP ' + (req.method || 'UNKNOWN') + ' ' + url.pathname + ' ' + status + ' ip=' + clientLogIp + logMetadata, error);
    return sendJson(res, status, {
      error: error.message || 'Unexpected explorer error.',
      rpcCode: isRpc ? error.code : undefined
    });
  }
}

const server = http.createServer((req, res) => {
  if (!loadDiagnostics) return requestHandler(req, res);
  let route = '/invalid';
  try { route = new URL(req.url || '/', 'http://localhost').pathname; } catch {}
  return runWithRpcRoute(route, () => requestHandler(req, res));
});
server.setMaxListeners(50); // avoid MaxListenersExceededWarning on close
server.listen(config.port, config.host, () => {
  console.log('42-coin Explorer Light listening on http://' + config.host + ':' + config.port);
  console.log('42-coin RPC target: ' + config.rpc.protocol + '://' + config.rpc.host + ':' + config.rpc.port);
  console.log('42-coin scan RPC target: ' + config.addressScan.rpc.protocol + '://' + config.addressScan.rpc.host + ':' + config.addressScan.rpc.port);
  console.log('Database: disabled (RPC-only mode)');
  console.log('AI gateway: ' + (config.ai.enabled ? 'enabled (read-only)' : 'disabled'));
  console.log('Market history: ' + config.markets.historyFile);
  refreshPeerIps();
  const peerIpRefreshTimer = setInterval(refreshPeerIps, PEER_REFRESH_MS);
  peerIpRefreshTimer.unref();
  if (requestDiagnostics) {
    const diagnosticsTimer = setInterval(() => {
      const summary = requestDiagnostics.takeSummary();
      if (summary.total > 0) console.log('HTTP diagnostics ' + JSON.stringify(summary));
    }, config.http.diagnostics.summaryMs);
    diagnosticsTimer.unref();
  }
  if (loadDiagnostics) {
    const loadDiagnosticsTimer = setInterval(() => {
      const summary = loadDiagnostics.takeSummary({ scanQueueDepth: scanRpc.queueDepth });
      const hasActivity = summary.httpTotal > 0 || summary.rpcTotal > 0
        || summary.rpcScanQueueDepth > 0 || summary.rpcScanQueueDepthMax > 0
        || summary.rpcScanQueueWaitSamples > 0 || summary.rpcScanRejectedTotal > 0;
      if (hasActivity) console.log('HTTP load diagnostics ' + JSON.stringify(summary));
    }, config.http.diagnostics.summaryMs);
    loadDiagnosticsTimer.unref();
  }
  startMarketHistorySnapshots();
  let historyRunning = false;
  const sampleNetwork = async () => {
    if (historyRunning) return;
    historyRunning = true;
    try {
      const [chain, hashrate, mining, network, supply] = await Promise.all([
        rpcOptional('getblockchaininfo').catch(() => null),
        rpc.call('getnetworkhashps').catch(() => null),
        rpc.call('getmininginfo').catch(() => null),
        rpcOptional('getnetworkinfo').catch(() => null),
        coreSupplyYerb()
      ]);
      const difficulty = telemetryMetricNumber(chain?.difficulty);
      const hashRate = telemetryMetricNumber(hashrate);
      const height = telemetryMetricNumber(chain?.blocks);
      if (chain && !chain.initialblockdownload && difficulty !== null && hashRate !== null && height !== null && difficulty >= 0 && hashRate >= 0) {
        const sample = {
          time: Math.floor(Date.now() / 1000),
          height,
          difficulty,
          hashrate: hashRate
        };
        const posDifficulty = telemetryMetricNumber(mining?.difficulty?.['proof-of-stake']);
        const connections = telemetryMetricNumber(network?.connections);
        const moneySupply = telemetryMetricNumber(supply);
        if (posDifficulty !== null && posDifficulty >= 0) sample.posDifficulty = posDifficulty;
        if (connections !== null && connections >= 0) sample.connections = connections;
        if (moneySupply !== null && moneySupply >= 0) sample.moneySupply = moneySupply;
        await networkHistory.record(sample);
      }
    } catch (error) { console.warn('Network history sample unavailable:', error.message); }
    finally { historyRunning = false; }
  };
  let receivedRunning = false;
  const updateReceived = async () => {
    if (receivedRunning) return;
    receivedRunning = true;
    try {
      if (!receivedAddresses.length) return;
      const chain = await rpc.call('getblockchaininfo');
      if (chain.initialblockdownload) return;
      for (const address of receivedAddresses) {
        try { await addressReceived.refresh(rpc, address); }
        catch (error) { console.warn('Lifetime received update unavailable:', error.message); }
      }
    } catch (error) { console.warn('Lifetime received worker unavailable:', error.message); }
    finally { receivedRunning = false; }
  };
  const receivedWarmup = setTimeout(updateReceived, 10000); receivedWarmup.unref();
  const receivedTimer = setInterval(updateReceived, 60000); receivedTimer.unref();
  const historyWarmup = setTimeout(sampleNetwork, 5000); historyWarmup.unref();
  const historyTimer = setInterval(sampleNetwork, 300000); historyTimer.unref();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
