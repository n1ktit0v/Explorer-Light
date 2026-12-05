import fs from 'node:fs/promises';
import { AddressReceived } from './src/address-received.js';
import { createTimedCache } from './src/timed-cache.js';
import QRCode from 'qrcode';
import { enrichTransaction, recentMovementBlocks, smartnodeRewards, toDuffs } from './src/chain-tools.js';
import { normalizeTransactionAddresses } from './src/falcon.js';
import { referenceBackfill } from './src/reference-backfill.js';
import { NetworkHistory } from './src/network-history.js';
import http from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AiToolError, AI_API_VERSION, AI_PROTOCOL, AI_TOOL_DEFINITIONS, createAiGateway } from './src/ai.js';
import { lastXeggeXSend } from './src/address-watch.js';
import { readRichlist } from './src/richlist.js';
import { addressActivity, recentAddressHistory } from './src/address-activity.js';
import { DiskImageCache } from './src/disk-image-cache.js';
import { metadataImageTarget } from './src/ipfs-metadata.js';
import { ImageCache } from './src/image-cache.js';
import { config } from './src/config.js';
import { batchVerbose, callVerbose, RpcError, YerbasRpc } from './src/rpc.js';
import { classifySearchInput } from './src/search.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, 'public');
const rpc = new YerbasRpc(config.rpc);
const cached = createTimedCache();
const cachedPeerSnapshot = createTimedCache(1);
const PEER_REFRESH_MS = 12 * 60 * 60 * 1000;
const receivedAddresses = [...new Set((process.env.ADDRESS_UTXO_ONLY || '').split(',').map(value => value.trim()).filter(value => /^[A-Za-z0-9]{20,64}$/.test(value)))].slice(0, 16);
const addressReceived = new AddressReceived(process.env.ADDRESS_RECEIVED_DIR || '/var/lib/yerbas-explorer-light/address-received');
const networkGeoCache = new Map();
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
const ipfsDiskCache = new DiskImageCache(process.env.IPFS_IMAGE_CACHE_DIR || '/var/lib/yerbas-explorer-light/ipfs-images');

function securityHeaders(extra = {}) {
  return {
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: https://ipfs.io https://upload.wikimedia.org; frame-src https://ipfs.io; base-uri 'none'; frame-ancestors 'none'",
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
  cached,
  lifetimeReceived: address => receivedAddresses.includes(address) ? cachedPreviousOutput('received-snapshot:' + address, 15000, () => addressReceived.snapshot(rpc, address)) : null,
  marketPriceUrl: config.ai.marketPriceUrl
});

function isHash(value) {
  return /^[0-9a-fA-F]{64}$/.test(value);
}

function isAiPath(pathname) {
  return pathname === '/.well-known/yerbas-ai.json'
    || pathname === '/api/ai/v1/status'
    || pathname === '/api/ai/v1/tools'
    || pathname === '/api/ai/v1/query'
    || pathname === '/api/ai/status'
    || pathname === '/api/ai/tools'
    || pathname === '/api/ai/query'
    || pathname === '/ext/ai/status'
    || pathname === '/ext/ai/query';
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

async function statusPayload() {
  const [chain, network, mempool] = await Promise.all([
    rpc.call('getblockchaininfo'),
    rpc.call('getnetworkinfo'),
    rpc.call('getmempoolinfo')
  ]);

  return {
    chain: chain.chain,
    blocks: chain.blocks,
    headers: chain.headers,
    bestBlockHash: chain.bestblockhash,
    difficulty: chain.difficulty,
    verificationProgress: chain.verificationprogress,
    initialBlockDownload: chain.initialblockdownload,
    network: {
      version: network.version,
      subversion: network.subversion,
      protocolVersion: network.protocolversion,
      connections: network.connections,
      relayFee: network.relayfee
    },
    mempool: {
      transactions: mempool.size,
      bytes: mempool.bytes,
      usage: mempool.usage
    }
  };
}

async function recentBlocks(limit, offset = 0) {
  const tip = await rpc.call('getblockcount');
  const safeOffset = Math.max(0, offset);
  if (safeOffset > tip) return [];
  const start = tip - safeOffset;
  const heights = Array.from({ length: Math.min(limit, start + 1) }, (_, i) => start - i);
  const hashes = await rpc.batch(heights.map((height) => ({ method: 'getblockhash', params: [height] })));
  const blocks = await batchVerbose(rpc, hashes.map((hash) => ({ method: 'getblock', params: [hash, 1] })));

  return blocks.map((block, index) => ({
    height: block.height ?? heights[index],
    hash: block.hash ?? hashes[index],
    time: block.time,
    confirmations: block.confirmations,
    transactions: Array.isArray(block.tx) ? block.tx.length : (block.nTx ?? null),
    size: block.size,
    difficulty: block.difficulty,
    previousBlockHash: block.previousblockhash ?? null
  }));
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
  const blocks = await batchVerbose(rpc,
    hashes.map((hash) => ({ method: 'getblock', params: [hash, 2] }))
  );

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

function assetKind(name) {
  if (name.endsWith('!')) return 'Owner';
  if (name.startsWith('$')) return 'Restricted';
  if (name.startsWith('#')) return 'Qualifier';
  if (name.includes('#')) return 'Unique';
  if (name.includes('/')) return 'Sub-asset';
  return 'Root';
}

function assetMetadataRef(metadata = {}) {
  const ipfs = metadata.ipfs_hash || null;
  const txid = metadata.txid_hash || metadata.txid || null;
  if (ipfs) return { type: 'ipfs', value: ipfs };
  if (txid) return { type: 'txid', value: txid };
  return null;
}

async function loadAssetDirectory() {
  return cached('assets:directory:all', 60000, async () => {
    const assets = await rpc.call('listassets', ['*', true, 50000, 0]);
    if (typeof assets === 'string') {
      throw new RpcError(assets.replace(/^_/, ''), { method: 'listassets' });
    }

    return Object.entries(assets || {}).map(([name, metadata]) => ({
      name,
      type: assetKind(name),
      metadataRef: assetMetadataRef(metadata),
      ...metadata
    }));
  });
}

async function loadHolderCounts(names) {
  if (!names.length) return [];
  const calls = names.map((name) => ({
    method: 'listaddressesbyasset',
    params: [name, true]
  }));

  try {
    return await rpc.batch(calls);
  } catch {
    const values = [];
    for (const name of names) {
      try {
        values.push(await rpc.call('listaddressesbyasset', [name, true]));
      } catch {
        values.push(null);
      }
    }
    return values;
  }
}

async function loadAssetIndexStats() {
  return cached('assets:index-stats', 300000, async () => {
    const assets = await loadAssetDirectory();
    const holderCounts = [];
    const chunkSize = 50;

    for (let offset = 0; offset < assets.length; offset += chunkSize) {
      const chunk = assets.slice(offset, offset + chunkSize);
      const counts = await loadHolderCounts(chunk.map((asset) => asset.name));
      holderCounts.push(...counts);
    }

    const indexedHolders = holderCounts.reduce((sum, value) => {
      const count = Number(value);
      return sum + (Number.isFinite(count) ? count : 0);
    }, 0);

    return {
      ready: true,
      indexedAssets: assets.length,
      indexedHolders,
      generatedAt: new Date().toISOString()
    };
  });
}

async function handleAi(req, res, url) {
  if (!config.ai.enabled) {
    return sendJson(res, 404, { error: 'Not found.' });
  }

  if (url.pathname === '/.well-known/yerbas-ai.json') {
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

async function networkMapData(view) {
  const normalizedView = view === 'peers' ? 'peers' : 'smartnodes';
  let nodes;
  let snapshot = null;

  if (normalizedView === 'peers') {
    snapshot = await peerSnapshot();
    const peers = [...new Map(snapshot.items.map(peer => [serviceHost(peer.address) || peer.address, peer])).values()];
    nodes = peers.map((peer) => ({
      id: peer.address,
      service: peer.address,
      ip: serviceHost(peer.address),
      status: mapNodeStatus(peer, 'peers'),
      inbound: peer.inbound,
      version: peer.version,
      subversion: peer.subversion,
      pingTime: peer.pingTime,
      bytesSent: peer.bytesSent,
      bytesRecv: peer.bytesRecv
    }));
  } else {
    const live = await loadLiveSmartnodes();
    nodes = live.items.map((node) => ({
      id: node.proTxHash || node.outpoint,
      service: node.service,
      ip: serviceHost(node.service),
      status: mapNodeStatus(node, 'smartnodes'),
      payoutAddress: node.payoutAddress,
      collateralAmount: node.collateralAmount,
      PoSePenalty: node.PoSePenalty,
      PoSeBanHeight: node.PoSeBanHeight,
      proTxHash: node.proTxHash
    }));
  }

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
    source: normalizedView === 'peers'
      ? '42-coin Core getpeerinfo'
      : '42-coin Core smartnodelist/protx',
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
    const items = await loadCurrentPeers();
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

async function loadCurrentPeers() {
  const peers = await rpc.call('getpeerinfo');
  if (!Array.isArray(peers)) return [];

  return peers.map((peer) => ({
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
}

async function supplyData() {
  const result = await ai.invoke('get_supply', {});
  return result.data;
}

function marketNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function nestexUrl(relativePath) {
  const base = config.markets.nestexApiBase.endsWith('/')
    ? config.markets.nestexApiBase
    : config.markets.nestexApiBase + '/';
  return new URL(String(relativePath).replace(/^\/+/, ''), base);
}

async function marketFetchJson(relativePath, cacheKey) {
  if (!config.markets.enabled) {
    throw new Error('Market data is disabled by server configuration.');
  }

  return cached('market:nestex:' + cacheKey, config.markets.cacheMs, async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.markets.timeoutMs);
    try {
      const url = nestexUrl(relativePath);
      const response = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': '42-coin-Explorer-Light/1.0'
        },
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error('NestEx market source returned HTTP ' + response.status + '.');
      }
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  });
}

function gateviaUrl(relativePath) {
  const base = config.markets.gateviaApiBase.endsWith('/')
    ? config.markets.gateviaApiBase
    : config.markets.gateviaApiBase + '/';
  return new URL(String(relativePath).replace(/^\/+/, ''), base);
}

async function gateviaMarketFetchJson(relativePath, cacheKey) {
  if (!config.markets.enabled) {
    throw new Error('Market data is disabled by server configuration.');
  }

  return cached('market:gatevia:' + cacheKey, config.markets.cacheMs, async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.markets.timeoutMs);
    try {
      const url = gateviaUrl(relativePath);
      const response = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': '42-coin-Explorer-Light/1.0'
        },
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error('Gatevia market source returned HTTP ' + response.status + '.');
      }
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  });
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
    const amount = marketNumber(trade?.quantity ?? trade?.amount ?? trade?.volume);
    return {
      id: trade?.trade_id ?? trade?.id ?? null,
      side: String(trade?.side ?? trade?.taker_type ?? trade?.takerType ?? '').toUpperCase() || null,
      price,
      amount,
      total: price !== null && amount !== null ? price * amount : null,
      timestamp: marketTimestamp(
        trade?.timestamp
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
  const rows = exchange === 'yerb-reference-five' || exchange === 'yerb-reference-four'
    ? referenceBackfill(state.markets, exchange)
    : (Array.isArray(state.markets?.[exchange]) ? state.markets[exchange] : []);

  return rows
    .map((row) => ({
      timestamp: marketEpochSeconds(row?.timestamp),
      price: marketNumber(row?.price),
      ...(Array.isArray(row?.sources) ? { sources: row.sources } : {})
    }))
    .filter((row) =>
      row.timestamp !== null
      && row.price !== null
      && row.price > 0
    );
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

function recordMarketHistorySnapshot(markets, now = Math.floor(Date.now() / 1000)) {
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
      const referenceExchanges = ['nestex', 'gatevia', 'neoxex', 'filodex'];
      for (const [key, exchanges] of [
        ['yerb-reference-four', referenceExchanges],
        ['yerb-reference-five', [...referenceExchanges, 'spotex']]
      ]) {
        const reference = marketReferenceSummary(observations.filter(market => exchanges.includes(market?.exchange)));
        if (exchanges.every(exchange => reference.sources.some(source => source.exchange === exchange))) {
          observations.push({ exchange: key, quote: 'USDT', ticker: { last: reference.priceUsdt }, sources: reference.sources });
        }
      }

      for (const market of observations) {
        if (!market || market.available === false) continue;

        const exchange = String(market.exchange || '').trim().toLowerCase();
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
        // Capture the first detailed observation after upgrading a legacy snapshot.
        const addDetailedPoint = sameBucket && market.sources && !last.sources && now > lastTimestamp;
        if (!sameBucket || addDetailedPoint) {
          retained.push({
            timestamp: addDetailedPoint ? now : bucket,
            price,
            quote: market.quote || null,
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

async function nestexMarketHistoryEntries7d() {
  return cached(
    'market:nestex:history7d:YERB_USDT',
    Math.max(config.markets.cacheMs, MARKET_HISTORY_CACHE_MS),
    async () => {
      const window = marketHistoryWindow();
      const entries = [];
      const seen = new Set();
      let previousSignature = null;

      for (let page = 1; page <= 6; page += 1) {
        const payload = await marketFetchJson(
          'cg/tradebook/YERB_USDT?page=' + page,
          'tradebook:YERB_USDT:history:' + page
        );
        const trades = normalizeTrades(payload)
          .map((trade) => ({
            id: trade.id,
            timestamp: marketEpochSeconds(trade.timestamp),
            price: marketNumber(trade.price)
          }))
          .filter((trade) =>
            trade.timestamp !== null
            && trade.price !== null
            && trade.price > 0
          );

        if (!trades.length) break;

        const signature = [
          trades.length,
          trades[0]?.id ?? '',
          trades[0]?.timestamp ?? '',
          trades[trades.length - 1]?.id ?? '',
          trades[trades.length - 1]?.timestamp ?? ''
        ].join(':');

        if (previousSignature && signature === previousSignature) break;
        previousSignature = signature;

        for (const trade of trades) {
          const key = [
            trade.id ?? '',
            trade.timestamp,
            trade.price
          ].join(':');
          if (seen.has(key)) continue;
          seen.add(key);
          entries.push({
            timestamp: trade.timestamp,
            price: trade.price
          });
        }

        const oldest = Math.min(...trades.map((trade) => trade.timestamp));
        if (oldest <= window.fetchFrom) break;

        const currentPage = marketNumber(payload?.page);
        const totalPages = marketNumber(
          payload?.total_pages
          ?? payload?.totalPages
          ?? payload?.pages
        );
        if (currentPage !== null && totalPages !== null && currentPage >= totalPages) break;
      }

      const localEntries = await persistedMarketHistoryEntries('nestex');
      return entries.concat(localEntries);
    }
  );
}

async function gateviaMarketHistoryEntries7d() {
  return cached(
    'market:gatevia:history7d:YERB_DOGE',
    Math.max(config.markets.cacheMs, MARKET_HISTORY_CACHE_MS),
    async () => {
      const window = marketHistoryWindow();
      const payload = await gateviaMarketFetchJson(
        'public/markets/YERB_DOGE/k-line?period=1440&time_from='
          + window.fetchFrom
          + '&time_to='
          + window.now,
        'k-line:YERB_DOGE:1440:' + window.start
      );
      const rows = Array.isArray(payload)
        ? payload
        : (Array.isArray(payload?.data) ? payload.data : []);

      const exchangeEntries = rows
        .map((row) => ({
          timestamp: marketEpochSeconds(Array.isArray(row) ? row[0] : row?.timestamp),
          price: marketNumber(Array.isArray(row) ? row[4] : (row?.close ?? row?.last))
        }))
        .filter((entry) =>
          entry.timestamp !== null
          && entry.price !== null
          && entry.price > 0
        );

      const localEntries = await persistedMarketHistoryEntries('gatevia');
      return exchangeEntries.concat(localEntries);
    }
  );
}

async function gateviaUsdtHistory() {
  const saved = await persistedMarketHistoryEntries('gatevia');
  const references = [
    ...await persistedMarketHistoryEntries('yerb-reference-four'),
    ...await persistedMarketHistoryEntries('yerb-reference-five')
  ];
  let trades = [];
  try {
    const payload = await cached('market:gatevia:doge-usdt:conversion-trades', MARKET_HISTORY_CACHE_MS,
      () => gateviaMarketFetchJson('public/markets/DOGE_USDT/trades?limit=1000&order_by=desc', 'conversion-trades:DOGE_USDT'));
    const rows = Array.isArray(payload) ? payload : (payload?.data || []);
    trades = rows.map(row => ({ timestamp: marketEpochSeconds(row.ts ?? row.timestamp), price: marketNumber(row.price) }))
      .filter(row => row.timestamp > 0 && row.price > 0).sort((a, b) => a.timestamp - b.timestamp);
  } catch { /* Saved conversion observations remain available. */ }
  const entries = new Map();
  let tradeIndex = -1;
  for (const point of saved.sort((a, b) => a.timestamp - b.timestamp)) {
    while (tradeIndex + 1 < trades.length && trades[tradeIndex + 1].timestamp <= point.timestamp) tradeIndex++;
    const rate = trades[tradeIndex]?.price;
    if (rate > 0) entries.set(point.timestamp, {
      timestamp: point.timestamp, price: point.price * rate,
      sources: [{ nativeLast: point.price, nativeQuote: 'DOGE', quoteUsdt: rate }]
    });
  }
  for (const point of references) {
    const source = point.sources?.find(source => source.exchange === 'gatevia');
    if (source?.priceUsdt > 0 && source.quoteUsdt > 0) entries.set(point.timestamp, {
      timestamp: point.timestamp, price: source.priceUsdt, sources: [source]
    });
  }
  const points = [...entries.values()].sort((a, b) => a.timestamp - b.timestamp);
  return {
    '24h': { ...referenceHistoryWindow(points, 24), quote: 'USDT' },
    '7d': marketHistory7d(points, null, 'USDT', 'Historical Gatevia conversions'),
    '30d': { ...referenceHistoryWindow(points, 30 * 24), quote: 'USDT' }
  };
}

async function fourExchangeHistory(markets) {
  const saved = await persistedMarketHistoryEntries('yerb-reference-four');
  const window = marketHistoryWindow();
  let conversion = [];
  try {
    const payload = await cached('market:gatevia:doge-usdt:reference-history', MARKET_HISTORY_CACHE_MS, () =>
      gateviaMarketFetchJson('public/markets/DOGE_USDT/k-line?period=1440&time_from=' +
        window.start + '&time_to=' + window.now, 'k-line:DOGE_USDT:1440:' + window.start));
    conversion = Array.isArray(payload) ? payload : (Array.isArray(payload?.data) ? payload.data : []);
  } catch { /* Keep the directly observed four-exchange averages. */ }
  const dogeByDay = new Map(conversion.map(row => [
    marketDayStart(marketEpochSeconds(Array.isArray(row) ? row[0] : row?.timestamp)),
    marketNumber(Array.isArray(row) ? row[4] : row?.close)
  ]));
  const exchangeNames = new Map([['nestex', 'NestEx'], ['gatevia', 'Gatevia'], ['neoxex', 'NeoxEX'], ['filodex', 'FiloDex']]);
  const historyByExchange = [...exchangeNames.keys()].map(exchange =>
    new Map((markets.find(market => market.exchange === exchange)?.history7d?.points || [])
      .filter(point => point.observed && point.price > 0).map(point => [point.timestamp, point.price])));
  const backfill = [];
  for (let day = window.start; day < window.today; day += MARKET_HISTORY_DAY_SECONDS) {
    if (saved.some(row => marketDayStart(row.timestamp) === day)) continue;
    const prices = historyByExchange.map(history => history.get(day));
    const doge = dogeByDay.get(day);
    if (!(doge > 0) || !prices.every(price => price > 0)) continue;
    const sources = [...exchangeNames].map(([exchange, exchangeName], index) => {
      const nativeLast = prices[index];
      return exchange === 'gatevia'
        ? { exchange, exchangeName, nativeLast, nativeQuote: 'DOGE', quoteUsdt: doge, priceUsdt: nativeLast * doge }
        : { exchange, exchangeName, nativeLast, nativeQuote: 'USDT', priceUsdt: nativeLast };
    });
    backfill.push({
      timestamp: day + MARKET_HISTORY_DAY_SECONDS - 1,
      price: sources.reduce((sum, source) => sum + source.priceUsdt, 0) / sources.length,
      sources
    });
  }
  return marketHistory7d([...backfill, ...saved], null, 'USDT', 'Four-exchange daily history and snapshots');
}

async function gateviaMarketSummary(includeDetails = true) {
  const tickerId = 'YERB_DOGE';
  const [tickerResult, dogeUsdtResult, supply, orderbookResult, historyEntries] = await Promise.all([
    gateviaMarketFetchJson('public/markets/' + tickerId + '/tickers', 'ticker:' + tickerId).catch(() => null),
    gateviaMarketFetchJson('public/markets/DOGE_USDT/tickers', 'ticker:DOGE_USDT').catch(() => null),
    supplyData().catch(() => null),
    includeDetails ? gateviaMarketFetchJson('public/markets/' + tickerId + '/depth?limit=5', 'depth:' + tickerId + ':5').catch(() => null) : null,
    includeDetails ? gateviaMarketHistoryEntries7d().catch(() => []) : []
  ]);

  const ticker = tickerResult?.ticker && typeof tickerResult.ticker === 'object'
    ? tickerResult.ticker
    : (tickerResult || {});
  const dogeTicker = dogeUsdtResult?.ticker && typeof dogeUsdtResult.ticker === 'object'
    ? dogeUsdtResult.ticker
    : (dogeUsdtResult || {});

  const last = marketNumber(ticker.last ?? ticker.last_price);
  const open = marketNumber(ticker.open);
  const bids = normalizeOrderSide(orderbookResult?.bids, 'bid');
  const asks = normalizeOrderSide(orderbookResult?.asks, 'ask');
  const bid = marketNumber(ticker.buy ?? ticker.bid) ?? bids[0]?.price ?? null;
  const ask = marketNumber(ticker.sell ?? ticker.ask) ?? asks[0]?.price ?? null;
  const spread = bid !== null && ask !== null ? ask - bid : null;
  const midpoint = bid !== null && ask !== null ? (bid + ask) / 2 : null;
  const reportedSpreadPct = marketPercentNumber(ticker.spread);
  const change24hPct = marketPercentNumber(ticker.price_change_percent)
    ?? (open && last !== null ? ((last - open) / open) * 100 : null);
  const dogeUsdt = marketNumber(dogeTicker.last ?? dogeTicker.last_price);
  const lastUsdt = last !== null && dogeUsdt !== null ? last * dogeUsdt : null;
  const supplyYerb = marketNumber(supply?.totalAmountYerb);
  const available = last !== null;

  return {
    exchange: 'gatevia',
    exchangeName: 'Gatevia',
    pair: 'YERB/DOGE',
    tickerId,
    base: 'YERB',
    quote: 'DOGE',
    tradeUrl: 'https://gatevia.io/exchange/YERB_DOGE',
    source: 'https://api.gatevia.io/public/markets/YERB_DOGE/tickers',
    available,
    status: available ? 'live-api' : 'api-unavailable',
    asOf: marketTimestamp(tickerResult?.at ?? ticker.at) || Date.now(),
    ticker: {
      last,
      old24h: open,
      change24hPct,
      bid,
      ask,
      spread,
      spreadPct: midpoint && spread !== null ? (spread / midpoint) * 100 : reportedSpreadPct,
      high: marketNumber(ticker.high),
      low: marketNumber(ticker.low),
      baseVolume: marketNumber(ticker.amount ?? ticker.base_volume),
      quoteVolume: marketNumber(ticker.volume ?? ticker.quote_volume),
      decimals: null,
      liquidityUsdt: null,
      lastUsdt,
      quoteUsdt: dogeUsdt
    },
    valuation: {
      supplyYerb,
      marketCapUsdt: supplyYerb !== null && lastUsdt !== null ? supplyYerb * lastUsdt : null,
      basis: lastUsdt !== null
        ? '42-coin Core UTXO-set total amount × Gatevia YERB/DOGE × Gatevia DOGE/USDT'
        : null
    },
    history7d: marketHistory7d(
      historyEntries,
      last,
      'DOGE',
      'Gatevia daily k-line'
    ),
    liquidity: null
  };
}

function spotexMarketListing() {
  return {
    exchange: 'spotex',
    exchangeName: 'SpotEx',
    pair: 'YERB/USDT',
    tickerId: 'YERB-USDT',
    base: 'YERB',
    quote: 'USDT',
    tradeUrl: 'https://spotex.trade/trade/YERB-USDT',
    source: 'https://spotex.trade/docs/api',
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
    apiDocsUrl: 'https://spotex.trade/docs/api'
  };
}

const spotexApi = 'https://spotex.trade/api/public/v1/';

async function spotexFetch(route) {
  const response = await fetch(spotexApi + route, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(config.markets.timeoutMs)
  });
  return response.ok ? response.json() : null;
}

async function spotexMarketSummary() {
  const listing = spotexMarketListing();
  if (!config.markets.enabled) return listing;
  return cached('market:spotex:YERB-USDT', config.markets.cacheMs, async () => {
    try {
      const row = await spotexFetch('ticker/24hr?symbol=YERB-USDT');
      const numeric = value => (typeof value === 'number' || (typeof value === 'string' && value.trim()))
        ? marketNumber(value) : null;
      const positive = value => numeric(value) > 0 ? numeric(value) : null;
      const last = positive(row?.lastPrice);
      if (row?.symbol !== listing.tickerId || last === null) return listing;
      return {
        ...listing,
        available: true,
        status: 'live-api',
        asOf: positive(row.updatedAt) ?? Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          change24hPct: numeric(row.changePercent24h),
          high: positive(row.high24h),
          low: positive(row.low24h),
          baseVolume: numeric(row.baseVolume24h),
          quoteVolume: numeric(row.quoteVolume24h)
        }
      };
    } catch { return listing; }
  });
}

async function spotexMarketHistory(last) {
  if (!config.markets.enabled) return null;
  const candles = await cached('market:spotex:candles:YERB-USDT', MARKET_HISTORY_CACHE_MS, async () => {
    try {
      const rows = await spotexFetch('klines?symbol=YERB-USDT&interval=1h&limit=200');
      const window = marketHistoryWindow();
      return (Array.isArray(rows) ? rows.slice(-200) : [])
        .filter(row => Array.isArray(row) && Number(row[5]) > 0)
        .map(row => ({ timestamp: marketEpochSeconds(row[0]), price: marketNumber(row[4]) }))
        .filter(row => row.timestamp >= window.fetchFrom && row.timestamp <= window.now && row.price > 0)
        .sort((a, b) => a.timestamp - b.timestamp);
    } catch { return []; }
  });
  let saved = [];
  try { saved = await persistedMarketHistoryEntries('spotex'); } catch { /* Candles remain usable. */ }
  const earlier = candles.length ? saved.filter(row => row.timestamp < candles[0].timestamp) : saved;
  return marketHistory7d([...earlier, ...candles], last, 'USDT',
    candles.length ? (earlier.length ? 'SpotEx hourly candles and explorer snapshots' : 'SpotEx hourly candle closes') : 'Explorer snapshots');
}

function finexboxMarketListing() {
  return {
    exchange: 'finexbox',
    exchangeName: 'FinexBox',
    pair: 'YERB/USDT',
    tickerId: 'YERB_USDT',
    base: 'YERB',
    quote: 'USDT',
    tradeUrl: 'https://www.finexbox.com/market/pair/yerb-usdt.html',
    source: config.markets.finexboxApiBase,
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
    apiDocsUrl: 'https://www.finexbox.com/docs/api'
  };
}

async function finexboxFetch(route) {
  const base = config.markets.finexboxApiBase.endsWith('/')
    ? config.markets.finexboxApiBase.slice(0, -1)
    : config.markets.finexboxApiBase;
  const response = await fetch(base + '/' + route, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(config.markets.timeoutMs)
  });
  return response.ok ? response.json() : null;
}

async function finexboxMarketSummary() {
  const listing = finexboxMarketListing();
  if (!config.markets.enabled) return listing;
  return cached('market:finexbox:YERB_USDT', config.markets.cacheMs, async () => {
    try {
      const body = await finexboxFetch('ticker?market=yerb_usdt');
      const result = body?.result;
      const numeric = value => (typeof value === 'number' || (typeof value === 'string' && value.trim()))
        ? marketNumber(value) : null;
      const positive = value => numeric(value) > 0 ? numeric(value) : null;
      const volume = value => numeric(value) >= 0 ? numeric(value) : null;
      const last = positive(result?.last);
      if (result == null || last === null) return listing;
      return {
        ...listing,
        available: true,
        status: 'live-api',
        asOf: Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          old24h: positive(result.open),
          change24hPct: marketPercentNumber(result.percent),
          high: positive(result.high),
          low: positive(result.low),
          baseVolume: volume(result.volume)
        }
      };
    } catch { return listing; }
  });
}

async function finexboxMarketHistory(last) {
  if (!config.markets.enabled) return null;
  const candles = await cached('market:finexbox:candles:YERB_USDT', MARKET_HISTORY_CACHE_MS, async () => {
    try {
      const window = marketHistoryWindow();
      const rows = await finexboxFetch('market/yerb_usdt/k-line?time_from=' + window.fetchFrom
        + '&time_to=' + window.now + '&period=1440');
      return (Array.isArray(rows) ? rows : [])
        .filter(row => Array.isArray(row) && marketEpochSeconds(row[0]) > 0 && marketNumber(row[4]) > 0)
        .map(row => ({ timestamp: marketEpochSeconds(row[0]), price: marketNumber(row[4]) }))
        .filter(row => row.timestamp >= window.fetchFrom && row.timestamp <= window.now)
        .sort((a, b) => a.timestamp - b.timestamp);
    } catch { return []; }
  });
  let saved = [];
  try { saved = await persistedMarketHistoryEntries('finexbox'); } catch { /* Candles remain usable. */ }
  const earlier = candles.length ? saved.filter(row => row.timestamp < candles[0].timestamp) : saved;
  return marketHistory7d([...earlier, ...candles], last, 'USDT',
    candles.length ? 'FinexBox daily candle closes' : 'Explorer snapshots');
}

async function finexboxMarketDetail() {
  const [summary, ordersResult, tradesResult] = await Promise.all([
    finexboxMarketSummary(),
    finexboxFetch('orders?market=yerb_usdt&count=100').catch(() => null),
    finexboxFetch('history?market=yerb_usdt&count=100').catch(() => null)
  ]);
  const bids = normalizeOrderSide(ordersResult?.bids, 'bid').slice(0, 50);
  const asks = normalizeOrderSide(ordersResult?.asks, 'ask').slice(0, 50);
  const trades = normalizeTrades(tradesResult).slice(0, 100);
  return {
    ...summary,
    orderbook: ordersResult ? { timestamp: Date.now(), bids, asks } : null,
    trades: Array.isArray(tradesResult) ? { page: 1, items: trades } : null
  };
}

async function neoxexMarketSummary() {
  const listing = {
    ...spotexMarketListing(),
    exchange: 'neoxex',
    exchangeName: 'NeoxEX',
    tickerId: 'YERB_USDT',
    tradeUrl: 'https://neoxa.exchange/trade/YERB_USDT',
    source: 'https://neoxa.exchange/api/exchange/ticker/YERB_USDT',
    apiDocsUrl: 'https://neoxa.exchange/api-docs'
  };
  if (!config.markets.enabled) return listing;
  return cached('market:neoxex:YERB_USDT', config.markets.cacheMs, async () => {
    try {
      const response = await fetch(listing.source, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(config.markets.timeoutMs)
      });
      if (!response.ok) return listing;
      const data = await response.json();
      const ticker = data?.ticker;
      const numeric = value => typeof value === 'number' || (typeof value === 'string' && value.trim())
        ? marketNumber(value) : null;
      const positive = value => numeric(value) > 0 ? numeric(value) : null;
      const volume = value => numeric(value) >= 0 ? numeric(value) : null;
      const last = positive(ticker?.lastPrice);
      if (data?.success !== true || data.pair !== listing.tickerId || last === null) return listing;
      return {
        ...listing,
        available: true,
        status: 'live-api',
        asOf: positive(ticker.computedAt) ?? Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          change24hPct: numeric(ticker.changePercent),
          high: positive(ticker.high24h),
          low: positive(ticker.low24h),
          bid: positive(ticker.bestBid),
          ask: positive(ticker.bestAsk),
          spread: volume(ticker.spread),
          baseVolume: volume(ticker.volume24h),
          quoteVolume: volume(ticker.quoteVolume24h)
        }
      };
    } catch {
      return listing;
    }
  });
}

async function neoxexMarketHistory(last) {
  if (!config.markets.enabled) return null;
  const candles = await cached('market:neoxex:candles:YERB_USDT', MARKET_HISTORY_CACHE_MS, async () => {
    try {
      const response = await fetch('https://neoxa.exchange/api/exchange/candles/YERB_USDT?interval=1h&limit=168', {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(config.markets.timeoutMs)
      });
      if (!response.ok) return [];
      const data = await response.json();
      if (data?.success !== true || data.pair !== 'YERB_USDT' || data.interval !== '1h' || !Array.isArray(data.candles)) return [];
      return data.candles.slice(-168)
        .filter(row => Number(row?.volume) > 0 && marketEpochSeconds(row?.time) > 0 && marketNumber(row?.close) > 0)
        .map(row => ({ timestamp: row.time, price: row.close }));
    } catch { return []; }
  });
  if (candles.length >= 2) return marketHistory7d(candles, last, 'USDT', 'NeoxEX hourly candle closes');
  let saved = [];
  try { saved = await persistedMarketHistoryEntries('neoxex'); } catch { /* The ticker still works without local history. */ }
  return marketHistory7d(candles.length && !saved.length ? candles : saved, last, 'USDT',
    candles.length && !saved.length ? 'NeoxEX hourly candle closes' : 'Explorer snapshots');
}

async function filodexMarketSummary() {
  const tradeUrl = 'https://filodex.xyz/trade/YERB_USDT';
  const listing = {
    ...spotexMarketListing(),
    exchange: 'filodex',
    exchangeName: 'FiloDex',
    tickerId: 'YERB_USDT',
    tradeUrl,
    source: 'https://api.filodex.xyz/cmc/summary',
    apiDocsUrl: null
  };
  if (!config.markets.enabled) return listing;
  return cached('market:filodex:YERB_USDT', config.markets.cacheMs, async () => {
    try {
      const response = await fetch(listing.source, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(config.markets.timeoutMs)
      });
      if (!response.ok) return listing;
      const data = await response.json();
      const row = Array.isArray(data) && data.find(market => market?.trading_pairs === listing.tickerId
        && market.base_currency === listing.base && market.quote_currency === listing.quote);
      const numeric = value => (typeof value === 'number' || (typeof value === 'string' && value.trim()))
        ? marketNumber(value) : null;
      const positive = value => numeric(value) > 0 ? numeric(value) : null;
      const volume = value => numeric(value) >= 0 ? numeric(value) : null;
      const last = positive(row?.last_price);
      if (last === null) return listing;
      return {
        ...listing,
        available: true,
        status: 'live-api',
        asOf: Date.now(),
        ticker: {
          ...listing.ticker,
          last,
          change24hPct: numeric(row.price_change_percent_24h),
          bid: positive(row.highest_bid),
          ask: positive(row.lowest_ask),
          high: positive(row.highest_price_24h),
          low: positive(row.lowest_price_24h),
          baseVolume: volume(row.base_volume),
          quoteVolume: volume(row.quote_volume)
        }
      };
    } catch {
      return listing;
    }
  });
}

async function filodexMarketHistory(last) {
  if (!config.markets.enabled) return null;
  const trades = await cached('market:filodex:trades:YERB_USDT', MARKET_HISTORY_CACHE_MS, async () => {
    try {
      const response = await fetch('https://api.filodex.xyz/cmc/trades?market_pair=YERB_USDT', {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(config.markets.timeoutMs)
      });
      if (!response.ok) return [];
      const data = await response.json();
      if (!Array.isArray(data)) return [];
      const window = marketHistoryWindow();
      return data.slice(0, 100)
        .map(row => ({ timestamp: marketEpochSeconds(row?.timestamp), price: marketNumber(row?.price) }))
        .filter(row => row.timestamp >= window.fetchFrom && row.timestamp <= window.now && row.price > 0)
        .sort((a, b) => a.timestamp - b.timestamp);
    } catch { return []; }
  });

  let saved = [];
  try { saved = await persistedMarketHistoryEntries('filodex'); } catch { /* Exchange trades can still be displayed. */ }
  if (!trades.length) return marketHistory7d(saved, last, 'USDT', 'Explorer snapshots');
  const earlier = saved.filter(row => row.timestamp < trades[0].timestamp);
  return marketHistory7d([...earlier, ...trades], last, 'USDT',
    earlier.length ? 'FiloDex trades and explorer snapshots' : 'FiloDex recent trades');
}

function marketReferenceSummary(markets) {
  const sources = [];

  for (const market of markets || []) {
    if (!market || market.available === false) continue;

    let priceUsdt = null;
    let conversion = 'direct';

    if (market.base === 'YERB' && market.quote === 'USDT') {
      priceUsdt = marketNumber(market.ticker?.last);
    } else if (market.exchange === 'gatevia') {
      priceUsdt = marketNumber(market.ticker?.lastUsdt);
      conversion = 'YERB/DOGE × DOGE/USDT';
    }

    if (priceUsdt === null || priceUsdt <= 0) continue;

    sources.push({
      exchange: market.exchange,
      exchangeName: market.exchangeName,
      pair: market.pair,
      priceUsdt,
      nativeLast: marketNumber(market.ticker?.last),
      nativeQuote: market.quote,
      ...(market.exchange === 'gatevia' ? { quoteUsdt: market.ticker.quoteUsdt } : {}),
      conversion
    });
  }

  const prices = sources.map((source) => source.priceUsdt);
  const priceUsdt = prices.length
    ? prices.reduce((sum, value) => sum + value, 0) / prices.length
    : null;
  const lowUsdt = prices.length ? Math.min(...prices) : null;
  const highUsdt = prices.length ? Math.max(...prices) : null;
  const rangePct = priceUsdt && lowUsdt !== null && highUsdt !== null
    ? ((highUsdt - lowUsdt) / priceUsdt) * 100
    : null;
  const supplyYerb = (markets || [])
    .map((market) => marketNumber(market?.valuation?.supplyYerb))
    .find((value) => value !== null && value > 0) ?? null;
  const marketCapUsdt = supplyYerb !== null && priceUsdt !== null
    ? supplyYerb * priceUsdt
    : null;

  return {
    base: 'YERB',
    quote: 'USDT',
    method: 'simple mean of live exchange prices',
    priceUsdt,
    marketCapUsdt,
    supplyYerb,
    lowUsdt,
    highUsdt,
    rangePct,
    sourceCount: sources.length,
    sources
  };
}

async function nestexMarketSummary(includeDetails = true) {
  const tickerId = 'YERB_USDT';
  const [ticker, supply, liquidityResult, historyEntries] = await Promise.all([
    marketFetchJson('cg/tickers/' + tickerId, 'ticker:' + tickerId),
    supplyData().catch(() => null),
    includeDetails ? marketFetchJson('v1/liquidity/YERB', 'liquidity:YERB').catch(() => null) : null,
    includeDetails ? nestexMarketHistoryEntries7d().catch(() => []) : []
  ]);

  const last = marketNumber(ticker?.last_price);
  const old24h = marketNumber(ticker?.oldltp24h);
  const bid = marketNumber(ticker?.bid);
  const ask = marketNumber(ticker?.ask);
  const supplyYerb = marketNumber(supply?.totalAmountYerb);
  const change24hPct = old24h && last !== null
    ? ((last - old24h) / old24h) * 100
    : null;
  const spread = bid !== null && ask !== null ? ask - bid : null;
  const midpoint = bid !== null && ask !== null ? (bid + ask) / 2 : null;
  const liquidity = liquidityResult?.data && typeof liquidityResult.data === 'object'
    ? liquidityResult.data
    : null;

  return {
    exchange: 'nestex',
    exchangeName: 'NestEx',
    pair: 'YERB/USDT',
    tickerId,
    base: 'YERB',
    quote: 'USDT',
    tradeUrl: 'https://trade.nestex.one/spot/YERB_USDT',
    source: 'https://api.nestex.one',
    asOf: Date.now(),
    ticker: {
      last,
      old24h,
      change24hPct,
      bid,
      ask,
      spread,
      spreadPct: midpoint && spread !== null ? (spread / midpoint) * 100 : null,
      high: marketNumber(ticker?.high),
      low: marketNumber(ticker?.low),
      baseVolume: marketNumber(ticker?.base_volume),
      quoteVolume: marketNumber(ticker?.target_volume),
      decimals: marketNumber(ticker?.decimals),
      liquidityUsdt: marketNumber(ticker?.liquidity)
    },
    valuation: {
      supplyYerb,
      marketCapUsdt: supplyYerb !== null && last !== null ? supplyYerb * last : null,
      basis: '42-coin Core UTXO-set total amount × NestEx last price'
    },
    history7d: marketHistory7d(
      historyEntries,
      last,
      'USDT',
      'NestEx public tradebook'
    ),
    liquidity: liquidity ? {
      score: marketNumber(liquidity.score),
      totalUsdt: marketNumber(liquidity.total),
      pooledYerb: marketNumber(liquidity.pooledCoin),
      pooledUsdt: marketNumber(liquidity.pooledUsdt),
      growthPct: marketNumber(liquidity.growth),
      dumpFee: liquidity.dump === true || String(liquidity.dump).toLowerCase() === 'true',
      leaderboard: Array.isArray(liquidity.leaderboard)
        ? liquidity.leaderboard.map(marketNumber).filter((value) => value !== null)
        : []
    } : null
  };
}

async function nestexMarketDetail() {
  const [summary, orderbookResult, tradebookResult] = await Promise.all([
    nestexMarketSummary(),
    marketFetchJson('cg/orderbook/YERB_USDT?depth=100', 'orderbook:YERB_USDT:100').catch(() => null),
    marketFetchJson('cg/tradebook/YERB_USDT?page=1', 'tradebook:YERB_USDT:1').catch(() => null)
  ]);

  const bids = normalizeOrderSide(orderbookResult?.bids, 'bid').slice(0, 50);
  const asks = normalizeOrderSide(orderbookResult?.asks, 'ask').slice(0, 50);
  const trades = normalizeTrades(tradebookResult).slice(0, 100);

  return {
    ...summary,
    orderbook: orderbookResult ? {
      timestamp: marketNumber(orderbookResult.timestamp),
      bids,
      asks
    } : null,
    trades: tradebookResult ? {
      page: marketNumber(tradebookResult.page) || 1,
      items: trades
    } : null
  };
}

async function gateviaMarketDetail() {
  const tickerId = 'YERB_DOGE';
  const [summary, orderbookResult, tradesResult] = await Promise.all([
    gateviaMarketSummary(),
    gateviaMarketFetchJson('public/markets/' + tickerId + '/depth?limit=100', 'depth:' + tickerId + ':100').catch(() => null),
    gateviaMarketFetchJson('public/markets/' + tickerId + '/trades?limit=100&order_by=desc', 'trades:' + tickerId + ':100').catch(() => null)
  ]);

  const bids = normalizeOrderSide(orderbookResult?.bids, 'bid').slice(0, 50);
  const asks = normalizeOrderSide(orderbookResult?.asks, 'ask').slice(0, 50);
  const trades = normalizeTrades(tradesResult).slice(0, 100);

  return {
    ...summary,
    orderbook: orderbookResult ? {
      timestamp: marketTimestamp(orderbookResult.timestamp ?? orderbookResult.at) || Date.now(),
      bids,
      asks
    } : null,
    trades: tradesResult ? {
      page: 1,
      items: trades
    } : null
  };
}

async function currentMarketSummaries(includeDetails) {
  const results = await Promise.allSettled([
    nestexMarketSummary(includeDetails),
    gateviaMarketSummary(includeDetails),
    neoxexMarketSummary(),
    filodexMarketSummary(),
    spotexMarketSummary(),
    finexboxMarketSummary()
  ]);
  return results.map((result, index) => {
    if (result.status === 'fulfilled') return result.value;
    if (index !== 0) throw result.reason;
    return {
      ...spotexMarketListing(),
      exchange: 'nestex',
      exchangeName: 'NestEx',
      tickerId: 'YERB_USDT',
      tradeUrl: 'https://trade.nestex.one/spot/YERB_USDT',
      source: 'https://api.nestex.one',
      apiDocsUrl: null,
      status: 'unavailable'
    };
  });
}

async function snapshotMarketHistoryFromFeeds() {
  if (!config.markets.enabled) return;

  const results = await Promise.allSettled([
    nestexMarketSummary(),
    gateviaMarketSummary(),
    neoxexMarketSummary(),
    filodexMarketSummary(),
    spotexMarketSummary(),
    finexboxMarketSummary()
  ]);

  const markets = results
    .filter((result) => result.status === 'fulfilled')
    .map((result) => result.value);

  if (markets.length) {
    await recordMarketHistorySnapshot(markets);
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

async function smartnodeData(url) {
  const result = await ai.invoke('get_smartnodes', {
    limit: apiInt(url.searchParams.get('limit'), 100, 1, 500),
    offset: apiInt(url.searchParams.get('offset'), 0, 0, Number.MAX_SAFE_INTEGER),
    status: url.searchParams.get('status') || 'ALL',
    collateral_amount: url.searchParams.has('collateral')
      ? Number(url.searchParams.get('collateral'))
      : undefined
  });
  return result.data;
}

async function allSmartnodes() {
  const first = (await ai.invoke('get_smartnodes', { limit: 500, offset: 0 })).data;
  const items = [...first.items];
  for (let offset = 500; offset < first.total; offset += 500) {
    const page = (await ai.invoke('get_smartnodes', { limit: 500, offset })).data;
    items.push(...page.items);
  }
  return { total: first.total, items };
}

async function loadLiveSmartnodes() {
  return cached('smartnodes:live-directory', 15000, async () => {
    const [listResult, protxResult, countResult, networkResult] = await Promise.all([
      rpc.call('smartnodelist', ['json']),
      rpc.call('protx', ['list', 'registered', true]),
      rpc.call('smartnode', ['count']).catch(() => null),
      rpc.call('getnetworkinfo').catch(() => null)
    ]);

    const detailed = Array.isArray(protxResult) ? protxResult : [];
    const byHash = new Map(detailed.map((item) => [String(item?.proTxHash || ''), item]));

    const items = Object.entries(listResult || {}).map(([outpoint, row]) => {
      const protx = byHash.get(String(row?.proTxHash || '')) || null;
      const state = protx?.state || {};
      const poseBanHeight = state.PoSeBanHeight ?? state.poseBanHeight ?? -1;

      return {
        outpoint,
        proTxHash: row?.proTxHash ?? protx?.proTxHash ?? null,
        service: row?.address ?? state.service ?? null,
        payoutAddress: row?.payee ?? state.payoutAddress ?? null,
        ownerAddress: row?.owneraddress ?? state.ownerAddress ?? null,
        votingAddress: row?.votingaddress ?? state.votingAddress ?? null,
        collateralAddress: row?.collateraladdress ?? protx?.collateralAddress ?? null,
        collateralAmount: protx?.collateralAmount ?? null,
        pubKeyOperator: row?.pubkeyoperator ?? state.pubKeyOperator ?? null,
        status: row?.status ?? (poseBanHeight !== -1 ? 'POSE_BANNED' : 'UNKNOWN'),
        lastPaidTime: row?.lastpaidtime ?? null,
        lastPaidBlock: row?.lastpaidblock ?? state.lastPaidHeight ?? null,
        registeredHeight: state.registeredHeight ?? null,
        PoSePenalty: state.PoSePenalty ?? null,
        PoSeRevivedHeight: state.PoSeRevivedHeight ?? null,
        PoSeBanHeight: poseBanHeight,
        confirmations: protx?.confirmations ?? null,
        needToUpgrade: Boolean(protx?.needToUpgrade)
      };
    });

    const total = typeof countResult === 'object' && countResult !== null
      ? Number(countResult.total ?? items.length)
      : items.length;
    const enabled = typeof countResult === 'object' && countResult !== null
      ? Number(countResult.enabled ?? items.filter((item) => item.status === 'ENABLED').length)
      : items.filter((item) => item.status === 'ENABLED').length;

    return {
      generatedAt: new Date().toISOString(),
      protocolVersion: networkResult?.protocolversion ?? null,
      total,
      enabled,
      poseBanned: items.filter((item) => item.status === 'POSE_BANNED').length,
      items
    };
  });
}

async function smartnodeRegisteredTimes(items) {
  const heights = [...new Set(items
    .map((item) => Number(item.registeredHeight))
    .filter((height) => Number.isSafeInteger(height) && height >= 0))];

  if (!heights.length) return new Map();

  try {
    const hashes = await rpc.batch(heights.map((height) => ({ method: 'getblockhash', params: [height] })));
    const blocks = await batchVerbose(rpc, hashes.map((hash) => ({ method: 'getblock', params: [hash, 1] })));
    return new Map(heights.map((height, index) => [height, blocks[index]?.time ?? null]));
  } catch {
    return new Map();
  }
}

async function smartnodeDirectory(url) {
  const live = await loadLiveSmartnodes();
  const query = (url.searchParams.get('q') || '').trim().toLowerCase();
  const status = (url.searchParams.get('status') || 'ENABLED').trim().toUpperCase();
  const collateral = (url.searchParams.get('collateral') || '').trim();
  const sort = (url.searchParams.get('sort') || 'pay-age-asc').trim().toLowerCase();
  const count = apiInt(url.searchParams.get('count'), 50, 1, 100);
  const page = apiInt(url.searchParams.get('page'), 1, 1, 1000000);

  let items = [...live.items];

  if (status && status !== 'ALL') {
    items = items.filter((item) => item.status === status);
  }

  if (collateral) {
    const amount = Number(collateral);
    if (Number.isFinite(amount)) {
      items = items.filter((item) => Number(item.collateralAmount) === amount);
    }
  }

  if (query) {
    items = items.filter((item) => [
      item.proTxHash,
      item.outpoint,
      item.service,
      item.payoutAddress,
      item.ownerAddress,
      item.votingAddress,
      item.collateralAddress
    ].some((value) => String(value || '').toLowerCase().includes(query)));
  }

  items.sort((a, b) => {
    const dir = sort.endsWith('-desc') ? -1 : 1;
    const numeric = (left, right) => (Number(left || 0) - Number(right || 0)) * dir;
    const text = (left, right) => String(left || '').localeCompare(String(right || '')) * dir;

    if (sort.startsWith('service-') || sort === 'service') {
      return text(a.service, b.service) || text(a.proTxHash, b.proTxHash);
    }

    if (sort.startsWith('payout-')) {
      return text(a.payoutAddress, b.payoutAddress) || text(a.service, b.service);
    }

    if (sort.startsWith('collateral-') || sort === 'collateral-desc') {
      return numeric(a.collateralAmount, b.collateralAmount) || text(a.service, b.service);
    }

    if (sort.startsWith('pose-')) {
      return numeric(a.PoSePenalty, b.PoSePenalty)
        || numeric(a.PoSeBanHeight, b.PoSeBanHeight)
        || text(a.service, b.service);
    }

    if (sort.startsWith('registered-') || sort === 'registered') {
      const aHeight = a.registeredHeight ?? Number.MAX_SAFE_INTEGER;
      const bHeight = b.registeredHeight ?? Number.MAX_SAFE_INTEGER;
      return (Number(aHeight) - Number(bHeight)) * dir || text(a.service, b.service);
    }

    if (sort.startsWith('status-')) {
      return text(a.status, b.status) || text(a.service, b.service);
    }

    if (sort.startsWith('pay-age-') || sort.startsWith('last-paid-') || sort === 'last-paid') {
      return numeric(a.lastPaidBlock, b.lastPaidBlock) || text(a.service, b.service);
    }

    return numeric(a.lastPaidBlock, b.lastPaidBlock) || text(a.service, b.service);
  });

  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / count));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * count;
  const pageItems = items.slice(start, start + count);
  const registeredTimes = await smartnodeRegisteredTimes(pageItems);

  const queueRanks = new Map();
  live.items
    .filter((item) => item.status === 'ENABLED')
    .sort((a, b) => Number(a.lastPaidBlock || 0) - Number(b.lastPaidBlock || 0))
    .forEach((item, index) => queueRanks.set(item.proTxHash || item.outpoint, index + 1));

  const collateralCounts = {};
  for (const item of live.items.filter((entry) => entry.status === 'ENABLED')) {
    const key = item.collateralAmount === null || item.collateralAmount === undefined
      ? 'unknown'
      : String(item.collateralAmount);
    collateralCounts[key] = (collateralCounts[key] || 0) + 1;
  }

  return {
    generatedAt: live.generatedAt,
    protocolVersion: live.protocolVersion,
    network: {
      total: live.total,
      enabled: live.enabled,
      poseBanned: live.poseBanned
    },
    collateralCounts,
    filters: {
      q: url.searchParams.get('q') || '',
      status,
      collateral,
      sort
    },
    page: safePage,
    count,
    total,
    totalPages,
    returned: pageItems.length,
    items: pageItems.map((item) => ({
      ...item,
      paymentAgeRank: queueRanks.get(item.proTxHash || item.outpoint) ?? null,
      registeredTime: registeredTimes.get(Number(item.registeredHeight)) ?? null
    }))
  };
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
        assets: '/api/v1/assets?q=&page=1&count=25&type=&metadata=&reissuable=',
        assetStats: '/api/v1/assets/stats',
        asset: '/api/v1/asset/:asset-name',
        supply: '/api/v1/supply',
        emission: '/api/v1/emission?height=',
        smartnodes: '/api/v1/smartnodes?status=ENABLED&page=1&count=50&collateral=&q=&sort=pay-age-asc',
        networkMap: '/api/v1/network-map?view=smartnodes',
        peers: '/api/v1/network/peers',
        marketPrice: '/api/v1/market-price',
        markets: '/api/v1/markets',
        market: '/api/v1/market/nestex/YERB/USDT'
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

  if (path === '/api/v1/smartnodes') {
    return sendJson(res, 200, await smartnodeDirectory(url));
  }

  if (path === '/api/v1/network-map') {
    const view = url.searchParams.get('view') === 'peers' ? 'peers' : 'smartnodes';
    return sendJson(res, 200, await networkMapData(view));
  }

  if (path === '/api/v1/network/peers') {
    const snapshot = await peerSnapshot();
    return sendJson(res, 200, {
      ...snapshot,
      current: false,
      note: '42-coin Core connection snapshot, refreshed every 12 hours. Multiple connections can share an IP address.'
    });
  }

  if (path === '/api/v1/market-price') {
    const market = await nestexMarketSummary();
    return sendJson(res, 200, {
      available: true,
      exchange: market.exchange,
      exchangeName: market.exchangeName,
      pair: market.pair,
      priceUsdt: market.ticker.last,
      bidUsdt: market.ticker.bid,
      askUsdt: market.ticker.ask,
      high24hUsdt: market.ticker.high,
      low24hUsdt: market.ticker.low,
      change24hPct: market.ticker.change24hPct,
      volume24hYerb: market.ticker.baseVolume,
      volume24hUsdt: market.ticker.quoteVolume,
      marketCapUsdt: market.valuation.marketCapUsdt,
      source: market.source,
      tradeUrl: market.tradeUrl,
      asOf: market.asOf
    });
  }

  if (path.startsWith('/api/v1/')) {
    const rewritten = new URL(url.toString());
    rewritten.pathname = '/api/' + path.slice('/api/v1/'.length);
    return handleApi(req, res, rewritten);
  }

  if (path === '/api/getdifficulty') {
    const info = await rpc.call('getblockchaininfo');
    return sendText(res, 200, info.difficulty);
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

  if (path === '/api/getmasternodecount') {
    const count = await rpc.call('smartnode', ['count']);
    const total = typeof count === 'object' && count !== null ? (count.total ?? count.enabled ?? 0) : count;
    return sendText(res, 200, total);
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
    const [chain, supply, count, market] = await Promise.all([
      rpc.call('getblockchaininfo'),
      supplyData(),
      rpc.call('smartnode', ['count']).catch(() => null),
      nestexMarketSummary().catch(() => null)
    ]);
    const total = typeof count === 'object' && count !== null ? (count.total ?? null) : count;
    return sendJson(res, 200, {
      block_count: chain.blocks,
      money_supply: supply.totalAmountYerb ?? null,
      last_price_usdt: market?.ticker?.last ?? null,
      last_price_usd: market?.ticker?.last ?? null,
      masternode_count: total
    });
  }

  if (path === '/ext/getsummary') {
    const [chain, network, supply, hashRate, count, market] = await Promise.all([
      rpc.call('getblockchaininfo'),
      rpc.call('getnetworkinfo'),
      supplyData(),
      rpc.call('getnetworkhashps').catch(() => null),
      rpc.call('smartnode', ['count']).catch(() => null),
      nestexMarketSummary().catch(() => null)
    ]);
    const total = typeof count === 'object' && count !== null ? (count.total ?? null) : count;
    const enabled = typeof count === 'object' && count !== null ? (count.enabled ?? null) : null;
    return sendJson(res, 200, {
      difficulty: chain.difficulty,
      difficultyHybrid: '',
      supply: supply.totalAmountYerb ?? null,
      hashrate: hashRate,
      lastPrice: market?.ticker?.last ?? null,
      connections: network.connections,
      masternodeCountOnline: enabled,
      masternodeCountOffline: total !== null && enabled !== null ? Math.max(0, total - enabled) : null,
      blockcount: chain.blocks
    });
  }

  if (path === '/ext/getmasternodelist') {
    const nodes = await allSmartnodes();
    return sendJson(res, 200, nodes.items);
  }

  if (path === '/ext/getcurrentprice') {
    const market = await nestexMarketSummary();
    return sendJson(res, 200, {
      available: true,
      exchange: market.exchangeName,
      pair: market.pair,
      last_price_usdt: market.ticker.last,
      last_price_usd: market.ticker.last,
      bid: market.ticker.bid,
      ask: market.ticker.ask,
      change_24h: market.ticker.change24hPct,
      source: market.source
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
  if (url.pathname === '/api/address-watch') {
    const data = await cached('address-watch:xeggex', 300000, () => lastXeggeXSend(rpc));
    return sendJson(res, 200, data);
  }

  if (url.pathname === '/api/richlist') {
    try {
      const data = await readRichlist(config.richlist.file, config.richlist.maxAgeMs);
      const active = await cached('richlist-block:' + data.bestblock, config.cacheMs,
        () => rpc.call('getblockhash', [data.height]));
      if (active !== data.bestblock) {
        return sendJson(res, 503, { error: 'Rich list snapshot was reorganized. Waiting for a refresh.' });
      }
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

  if (url.pathname === '/api/market-reference') {
    return sendJson(res, 200, marketReferenceSummary(await currentMarketSummaries(false)));
  }

  if (url.pathname === '/api/markets') {
    const [nestex, gatevia, neoxex, filodex, spotex, finexbox] = await currentMarketSummaries(true);
    const [history7d, filoHistory, spotHistory, finexHistory] = await Promise.all([
      neoxexMarketHistory(neoxex.ticker.last), filodexMarketHistory(filodex.ticker.last),
      spotexMarketHistory(spotex.ticker.last), finexboxMarketHistory(finexbox.ticker.last)
    ]);
    const marketRows = [nestex, gatevia, { ...spotex, history7d: spotHistory }, { ...neoxex, history7d }, { ...filodex, history7d: filoHistory }, { ...finexbox, history7d: finexHistory }];
    const reference = marketReferenceSummary(marketRows);
    const markets = marketRows.map(market => {
      if (!['spotex', 'neoxex', 'filodex', 'finexbox'].includes(market.exchange) || !market.available) return market;
      const last = marketNumber(market.ticker?.last);
      if (!(reference.supplyYerb > 0) || !(last > 0)) return market;
      return {
        ...market,
        valuation: {
          supplyYerb: reference.supplyYerb,
          marketCapUsdt: reference.supplyYerb * last,
          basis: '42-coin Core UTXO-set total amount × ' + market.exchangeName + ' last price'
        }
      };
    });
    await recordMarketHistorySnapshot(markets);
    const referenceEntries = await persistedMarketHistoryEntries('yerb-reference-five');
    const referenceHistory7d = marketHistory7d(referenceEntries, null, 'USDT', 'Five-exchange reference snapshots');
    return sendJson(res, 200, {
      referenceHistory7d,
      gateviaUsdtHistory: await gateviaUsdtHistory(),
      exchangeHistoryRanges: Object.fromEntries(await Promise.all(markets.map(async market => {
        const saved = await persistedMarketHistoryEntries(market.exchange);
        const recent = (market.history7d?.sparkPoints || []).filter(point => point.observed === true);
        const now = Math.floor(Date.now() / 1000);
        const entries = [...new Map([...saved, ...recent]
          .map(point => [point.timestamp, point])).values()];
        return [market.exchange, {
          '24h': referenceHistoryWindow(entries, 24, now),
          '30d': referenceHistoryWindow(entries, 30 * 24, now)
        }];
      }))),
      referenceHistory24h: referenceHistoryWindow(referenceEntries, 24),
      referenceHistory30d: referenceHistoryWindow(referenceEntries, 30 * 24),
      referenceHistoryFour7d: referenceHistory7d.observedDays < 7 ? await fourExchangeHistory(markets) : null,
      generatedAt: new Date().toISOString(),
      reference,
      markets
    });
  }

  if (url.pathname === '/api/market/nestex/YERB/USDT'
    || url.pathname === '/api/market/nestex/YERB_USDT') {
    return sendJson(res, 200, await nestexMarketDetail());
  }

  if (url.pathname === '/api/market/gatevia/YERB/DOGE'
    || url.pathname === '/api/market/gatevia/YERB_DOGE') {
    return sendJson(res, 200, await gateviaMarketDetail());
  }

  if (url.pathname === '/api/market/finexbox/YERB/USDT'
    || url.pathname === '/api/market/finexbox/YERB_USDT') {
    return sendJson(res, 200, await finexboxMarketDetail());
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
      ? Math.min(25, Math.max(1, requestedBlocks))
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
    const hash = await blockHashFromIdentifier(identifier);
    const includeTransactions = url.searchParams.get('transactions') === '1'
      || url.searchParams.get('verbose') === '2';
    const block = await callVerbose(rpc, 'getblock', hash, includeTransactions ? 2 : 1);
    if (includeTransactions && Array.isArray(block.tx)) {
      for (const tx of block.tx) normalizeTransactionAddresses(tx, config.falcon);
    }
    return sendJson(res, 200, block);
  }

  if (url.pathname.startsWith('/api/tx/')) {
    const txid = decodeURIComponent(url.pathname.slice('/api/tx/'.length)).toLowerCase();
    if (!isHash(txid)) return sendJson(res, 400, { error: 'Invalid transaction ID.' });

    const knownBlock = (url.searchParams.get('block') || '').toLowerCase();
    if (knownBlock) {
      if (!isHash(knownBlock)) return sendJson(res, 400, { error: 'Invalid block hash.' });
      const block = await callVerbose(rpc, 'getblock', knownBlock, 2);
      const tx = Array.isArray(block.tx)
        ? block.tx.find((item) => item && typeof item === 'object' && item.txid === txid)
        : null;
      if (!tx) return sendJson(res, 404, { error: 'Transaction was not found in the supplied block.' });
      return sendJson(res, 200, normalizeTransactionAddresses(await enrichTransaction(rpc, {
        ...tx,
        blockhash: tx.blockhash || block.hash || knownBlock,
        confirmations: tx.confirmations ?? block.confirmations,
        blocktime: tx.blocktime || block.time
      }, cachedPreviousOutput), config.falcon));
    }

    try {
      const tx = await callVerbose(rpc, 'getrawtransaction', txid, true);
      return sendJson(res, 200, normalizeTransactionAddresses(await enrichTransaction(rpc, tx, cachedPreviousOutput), config.falcon));
    } catch (error) {
      if (error instanceof RpcError && error.code === -5) {
        error.message = 'Transaction not found. Direct historical TXID lookup needs txindex=1, but transactions opened from a block work without it.';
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
    const minimum = url.searchParams.get('minimum') || '1000';
    if (!/^\d{1,12}(?:\.\d{1,8})?$/.test(minimum)) return sendJson(res, 400, { error: 'Invalid minimum amount.' });
    const data = await cached('movement:100', 60000, () => recentMovementBlocks(rpc, 100));
    return sendJson(res, 200, { ...data, minimum, items: data.items.filter(tx => toDuffs(tx.outputYerb) >= toDuffs(minimum)) });
  }
  if (url.pathname.startsWith('/api/rewards/')) {
    const address = decodeURIComponent(url.pathname.slice('/api/rewards/'.length));
    if (!/^[1-9A-HJ-NP-Za-km-z]{26,40}$/.test(address)) return sendJson(res, 400, { error: 'Invalid address.' });
    const validation = await rpc.call('validateaddress', [address]);
    if (!validation.isvalid) return sendJson(res, 400, { error: 'Invalid address.' });
    const blocks = apiInt(url.searchParams.get('blocks'), 1000, 100, 2000);
    return sendJson(res, 200, await cached('rewards:' + address + ':' + blocks, 60000, () => smartnodeRewards(rpc, address, blocks, cached)));
  }

  if (url.pathname === '/api/network-map') {
    const view = url.searchParams.get('view') === 'peers' ? 'peers' : 'smartnodes';
    return sendJson(res, 200, await networkMapData(view));
  }

  if (url.pathname === '/api/smartnodes') {
    return sendJson(res, 200, await smartnodeDirectory(url));
  }

  if (url.pathname === '/api/assets/stats') {
    return sendJson(res, 200, await loadAssetIndexStats());
  }

  if (url.pathname === '/api/assets') {
    const rawQuery = (url.searchParams.get('q') || '').trim();
    if (rawQuery.length > 128) {
      return sendJson(res, 400, { error: 'Asset search is too long.' });
    }

    const page = apiInt(url.searchParams.get('page'), 1, 1, 1000000);
    const count = apiInt(url.searchParams.get('count'), 25, 1, 100);
    const type = (url.searchParams.get('type') || '').trim();
    const metadata = (url.searchParams.get('metadata') || '').trim().toLowerCase();
    const reissuable = (url.searchParams.get('reissuable') || '').trim().toLowerCase();
    const sort = (url.searchParams.get('sort') || 'name').trim().toLowerCase();

    let items = await loadAssetDirectory();

    if (rawQuery) {
      const needle = rawQuery.toLowerCase();
      items = items.filter((asset) => asset.name.toLowerCase().includes(needle));
    }

    if (type) {
      items = items.filter((asset) => asset.type.toLowerCase() === type.toLowerCase());
    }

    if (metadata === 'yes') items = items.filter((asset) => Boolean(asset.metadataRef));
    if (metadata === 'no') items = items.filter((asset) => !asset.metadataRef);

    if (reissuable === 'yes') items = items.filter((asset) => Number(asset.reissuable) === 1);
    if (reissuable === 'no') items = items.filter((asset) => Number(asset.reissuable) !== 1);

    items = [...items].sort((a, b) => {
      if (sort === 'supply-desc') return Number(b.amount || 0) - Number(a.amount || 0);
      if (sort === 'supply-asc') return Number(a.amount || 0) - Number(b.amount || 0);
      if (sort === 'holders-desc') return 0;
      return a.name.localeCompare(b.name);
    });

    const total = items.length;
    const totalPages = Math.max(1, Math.ceil(total / count));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * count;
    const pageItems = items.slice(start, start + count);
    const holderCounts = await loadHolderCounts(pageItems.map((asset) => asset.name));

    const enriched = pageItems.map((asset, index) => ({
      ...asset,
      holders: Number.isFinite(Number(holderCounts[index])) ? Number(holderCounts[index]) : null
    }));

    if (sort === 'holders-desc') {
      enriched.sort((a, b) => Number(b.holders || 0) - Number(a.holders || 0));
    }

    return sendJson(res, 200, {
      query: rawQuery,
      filters: { type, metadata, reissuable, sort },
      count,
      page: safePage,
      total,
      totalPages,
      returned: enriched.length,
      items: enriched
    });
  }

  if (url.pathname.startsWith('/api/asset/')) {
    const assetName = decodeURIComponent(url.pathname.slice('/api/asset/'.length)).trim();
    if (!assetName || assetName.length > 128) {
      return sendJson(res, 400, { error: 'Invalid 42-coin asset name.' });
    }

    const requestedHolderPage = apiInt(url.searchParams.get('page'), 1, 1, 1000000);
    const [metadataResult, directoryResult, holderCountResult] = await Promise.allSettled([
      rpc.call('getassetdata', [assetName]),
      rpc.call('listassets', [assetName, true, 1, 0]),
      rpc.call('listaddressesbyasset', [assetName, true])
    ]);

    const metadata = metadataResult.status === 'fulfilled' ? metadataResult.value : null;
    if (!metadata || typeof metadata !== 'object') {
      return sendJson(res, 404, { error: '42-coin asset was not found.' });
    }

    const directory = directoryResult.status === 'fulfilled' && directoryResult.value && typeof directoryResult.value === 'object'
      ? directoryResult.value[assetName] || Object.values(directoryResult.value)[0] || null
      : null;

    const holderCount = holderCountResult.status === 'fulfilled' && Number.isFinite(Number(holderCountResult.value))
      ? Number(holderCountResult.value)
      : null;

    const holderPages = Math.max(1, Math.ceil((holderCount || 0) / 100));
    const holderPage = Math.min(requestedHolderPage, holderPages);
    const holdersResult = await Promise.allSettled([rpc.call('listaddressesbyasset', [assetName, false, 100, (holderPage - 1) * 100])]);
    const holderValue = holdersResult[0].status === 'fulfilled' ? holdersResult[0].value : null;
    const holdersAvailable = holderValue && typeof holderValue === 'object' && !Array.isArray(holderValue);
    const holders = holdersAvailable
      ? Object.entries(holderValue).map(([address, balance]) => ({ address, balance }))
      : [];

    return sendJson(res, 200, {
      name: metadata.name || assetName,
      metadata,
      issuance: directory ? {
        blockHeight: directory.block_height ?? null,
        blockHash: directory.blockhash ?? null
      } : null,
      holders: {
        available: holdersAvailable,
        total: holderCount, page: holderPage, totalPages: holderPages, limit: 100,
        returned: holders.length,
        items: holders,
        unavailableReason: typeof holderValue === 'string' ? holderValue.replace(/^_/, '') : null
      }
    });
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
    const result = await ai.invoke('get_address', {
      address,
      tx_limit: 40,
      tx_offset: (requestedPage - 1) * 40,
      utxo_limit: 30,
      utxo_offset: (utxoPage - 1) * 30
    });

    if (!result.data?.isValid) {
      return sendJson(res, 404, { error: 'Invalid 42-coin address.' });
    }

    try {
      if (result.data.history.limited) {
        Object.assign(result.data.history, await recentAddressHistory(rpc, address, (requestedPage - 1) * 40, 40, cachedPreviousOutput));
      } else {
        result.data.history.transactions = await addressActivity(rpc, address, result.data.history.txids || [], cached);
      }
    } catch {
      result.data.history.transactions = [];
    }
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
          await callVerbose(rpc, 'getrawtransaction', classified.value, true);
          return sendJson(res, 200, { type: 'tx', target: classified.value });
        } catch {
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
      // Older nodes may not expose validateaddress. Continue to asset lookup.
    }

    try {
      const asset = await rpc.call('getassetdata', [classified.value]);
      if (asset && typeof asset === 'object' && asset.name) {
        return sendJson(res, 200, {
          type: 'asset',
          target: asset.name
        });
      }
    } catch {
      // Not an asset. Fall through to the normal not-found response.
    }

    return sendJson(res, 404, { error: 'No block, transaction, 42-coin address, or asset matched that search.' });
  }

  return sendJson(res, 404, { error: 'API route not found.' });
}

const staticFiles = new Map([
  ['/world-map.svg', ['world-map.svg', 'image/svg+xml']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/theme.js', ['theme.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/yerbas-logo.png', ['yerbas-logo.png', 'image/png']],
  ['/robots.txt', ['robots.txt', 'text/plain; charset=utf-8']]
]);

async function sendFile(req, res, fileName, contentType, cacheControl = 'public, max-age=300') {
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
  try {
    const url = new URL(req.url || '/', 'http://localhost');

    if (['GET', 'HEAD'].includes(req.method || '') && url.pathname === '/markets/gatevia/YERB/DOGE') {
      res.writeHead(302, securityHeaders({ location: 'https://gatevia.io/exchange/YERB_DOGE', 'cache-control': 'no-cache' }));
      return res.end();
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
    if (staticFile) return await sendFile(req, res, staticFile[0], staticFile[1]);

    if (url.pathname === '/info') {
      return await sendFile(req, res, 'info.html', 'text/html; charset=utf-8', 'no-cache');
    }

    if (url.pathname === '/'
      || url.pathname === '/blocks'
      || ['/network', '/movement', '/rewards'].includes(url.pathname)
      || url.pathname === '/transactions'
      || url.pathname === '/addresses'
      || url.pathname === '/richlist'
      || url.pathname.startsWith('/block/')
      || url.pathname.startsWith('/tx/')
      || url.pathname.startsWith('/address/')
      || url.pathname === '/assets'
      || url.pathname.startsWith('/asset/')
      || url.pathname === '/smartnodes'
      || url.pathname === '/masternodes'
      || url.pathname === '/node-map'
      || url.pathname === '/markets'
      || url.pathname.startsWith('/markets/')) {
      return await sendFile(req, res, 'index.html', 'text/html; charset=utf-8', 'no-cache');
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
    const status = notFound ? 404 : (isRpc ? 502 : 500);
    console.error(error);
    return sendJson(res, status, {
      error: error.message || 'Unexpected explorer error.',
      rpcCode: isRpc ? error.code : undefined
    });
  }
}

const server = http.createServer(requestHandler);
server.listen(config.port, config.host, () => {
  console.log('42-coin Explorer Light listening on http://' + config.host + ':' + config.port);
  console.log('42-coin RPC target: ' + config.rpc.protocol + '://' + config.rpc.host + ':' + config.rpc.port);
  console.log('Database: disabled (RPC-only mode)');
  console.log('AI gateway: ' + (config.ai.enabled ? 'enabled (read-only)' : 'disabled'));
  console.log('Market history: ' + config.markets.historyFile);
  startMarketHistorySnapshots();
  let historyRunning = false;
  const sampleNetwork = async () => {
    if (historyRunning) return;
    historyRunning = true;
    try {
      const [chain, hashrate] = await Promise.all([rpc.call('getblockchaininfo'), rpc.call('getnetworkhashps').catch(() => null)]);
      if (!chain.initialblockdownload && hashrate != null) await networkHistory.record({ time: Math.floor(Date.now() / 1000), height: chain.blocks, difficulty: Number(chain.difficulty), hashrate: Number(hashrate) });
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
