import { AsyncLocalStorage } from 'node:async_hooks';

const rpcRouteStorage = new AsyncLocalStorage();
const backgroundRpcSource = Object.freeze({ source: 'background', route: 'internal' });
const dynamicRouteParents = new Set(['address', 'block', 'tx', 'qr', 'ipfs-preview']);

function perSecond(count, elapsedMs) {
  if (elapsedMs <= 0) return 0;
  return Math.round((count * 1000000) / elapsedMs) / 1000;
}

function roundedMs(value) {
  return Math.round(value * 1000) / 1000;
}

function diagnosticLabel(value, fallback, maxLength) {
  const text = String(value ?? '').trim();
  return (text || fallback).slice(0, maxLength);
}

function emptyRpcTarget() {
  return {
    requests: 0,
    methods: 0,
    queueDepthMax: 0,
    queueWaitTotalMs: 0,
    queueWaitMaxMs: 0,
    queueWaitSamples: 0,
    rejectedTotal: 0,
    rejectedFullTotal: 0,
    rejectedTimeoutTotal: 0,
    rejectedOtherTotal: 0
  };
}

export function normalizeRpcRoute(value) {
  const pathname = String(value || '/').split(/[?#]/)[0];
  const segments = pathname.split('/').filter(Boolean).slice(0, 8);
  if (!segments.length) return '/';
  const normalized = segments.map((segment, index) => {
    const previous = segments[index - 1]?.toLowerCase();
    if (dynamicRouteParents.has(previous)) return ':id';
    if (/^(?:\d+|[0-9a-f]{16,}|[a-z0-9]{20,64})$/i.test(segment)) return ':id';
    return segment.replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || ':id';
  });
  return '/' + normalized.join('/');
}

export function currentRpcSource() {
  return rpcRouteStorage.getStore() || backgroundRpcSource;
}

export function runWithRpcRoute(route, callback) {
  return rpcRouteStorage.run({ source: 'http', route: normalizeRpcRoute(route) }, callback);
}

export class LoadDiagnostics {
  constructor({ now = () => Date.now(), maxBreakdownKeys = 1000, breakdownTop = 50 } = {}) {
    if (!Number.isInteger(maxBreakdownKeys) || maxBreakdownKeys < 1) throw new Error('maxBreakdownKeys must be a positive integer');
    if (!Number.isInteger(breakdownTop) || breakdownTop < 1) throw new Error('breakdownTop must be a positive integer');
    this.now = now;
    this.maxBreakdownKeys = maxBreakdownKeys;
    this.breakdownTop = breakdownTop;
    this.reset(this.now());
  }

  reset(now) {
    this.startedAt = now;
    this.httpTotal = 0;
    this.rpc = {
      main: emptyRpcTarget(),
      scan: emptyRpcTarget()
    };
    this.rpcBreakdown = new Map();
    this.rpcBreakdownDropped = 0;
  }

  recordHttp() {
    this.httpTotal += 1;
  }

  recordRpc(client, methods = 1, details = {}) {
    const target = this.rpc[client];
    if (!target) throw new Error('Unknown RPC diagnostics client: ' + client);
    const methodCount = Number.isSafeInteger(methods) && methods >= 0 ? methods : 1;
    target.requests += 1;
    target.methods += methodCount;

    const info = details || {};
    const source = diagnosticLabel(info.source, 'background', 64);
    const route = diagnosticLabel(info.route, 'internal', 128);
    const counts = new Map();
    const names = Array.isArray(info.methods) ? info.methods : [];
    if (names.length) {
      for (const value of names) {
        const method = diagnosticLabel(value, 'unknown', 64);
        counts.set(method, (counts.get(method) || 0) + 1);
      }
    } else {
      counts.set('unknown', methodCount);
    }

    for (const [method, count] of counts) {
      const key = JSON.stringify([client, method, source, route]);
      let entry = this.rpcBreakdown.get(key);
      if (!entry) {
        if (this.rpcBreakdown.size >= this.maxBreakdownKeys) {
          this.rpcBreakdownDropped += count;
          continue;
        }
        entry = { client, method, source, route, requests: 0, methods: 0 };
        this.rpcBreakdown.set(key, entry);
      }
      entry.requests += 1;
      entry.methods += count;
    }
  }

  recordRpcQueueEvent(client, event) {
    const target = this.rpc[client];
    if (!target) throw new Error('Unknown RPC diagnostics client: ' + client);
    if (!event || typeof event !== 'object') return;
    const depth = Number.isFinite(event.depth) && event.depth >= 0 ? Math.floor(event.depth) : 0;
    const waitMs = Number.isFinite(event.waitMs) && event.waitMs >= 0 ? event.waitMs : 0;
    target.queueDepthMax = Math.max(target.queueDepthMax, depth);
    if (event.type === 'acquired' && event.queued === true) this.recordQueueWait(target, waitMs);
    if (event.type !== 'rejected') return;
    target.rejectedTotal += 1;
    if (event.reason === 'full') target.rejectedFullTotal += 1;
    else if (event.reason === 'timeout') target.rejectedTimeoutTotal += 1;
    else target.rejectedOtherTotal += 1;
    if (event.queued === true) this.recordQueueWait(target, waitMs);
  }

  recordQueueWait(target, waitMs) {
    target.queueWaitTotalMs += waitMs;
    target.queueWaitMaxMs = Math.max(target.queueWaitMaxMs, waitMs);
    target.queueWaitSamples += 1;
  }

  takeSummary({ scanQueueDepth = 0 } = {}) {
    const now = this.now();
    const elapsedMs = Math.max(0, now - this.startedAt);
    const rpcRequests = this.rpc.main.requests + this.rpc.scan.requests;
    const rpcMethods = this.rpc.main.methods + this.rpc.scan.methods;
    const scan = this.rpc.scan;
    const currentScanQueueDepth = Number.isFinite(scanQueueDepth) && scanQueueDepth >= 0 ? Math.floor(scanQueueDepth) : 0;
    const breakdown = [...this.rpcBreakdown.values()]
      .sort((a, b) => b.methods - a.methods || b.requests - a.requests
        || a.client.localeCompare(b.client) || a.method.localeCompare(b.method)
        || a.source.localeCompare(b.source) || a.route.localeCompare(b.route))
      .slice(0, this.breakdownTop)
      .map(entry => ({
        client: entry.client,
        method: entry.method,
        source: entry.source,
        route: entry.route,
        requests: entry.requests,
        methods: entry.methods,
        requestRps: perSecond(entry.requests, elapsedMs),
        methodRps: perSecond(entry.methods, elapsedMs)
      }));
    const summary = {
      windowStart: new Date(this.startedAt).toISOString(),
      windowEnd: new Date(now).toISOString(),
      elapsedMs,
      httpTotal: this.httpTotal,
      httpRps: perSecond(this.httpTotal, elapsedMs),
      rpcTotal: rpcRequests,
      rpcRps: perSecond(rpcRequests, elapsedMs),
      rpcMethodTotal: rpcMethods,
      rpcMethodRps: perSecond(rpcMethods, elapsedMs),
      rpcMainTotal: this.rpc.main.requests,
      rpcMainRps: perSecond(this.rpc.main.requests, elapsedMs),
      rpcMainMethodTotal: this.rpc.main.methods,
      rpcMainMethodRps: perSecond(this.rpc.main.methods, elapsedMs),
      rpcScanTotal: scan.requests,
      rpcScanRps: perSecond(scan.requests, elapsedMs),
      rpcScanMethodTotal: scan.methods,
      rpcScanMethodRps: perSecond(scan.methods, elapsedMs),
      rpcBreakdown: breakdown,
      rpcBreakdownDropped: this.rpcBreakdownDropped,
      rpcScanQueueDepth: currentScanQueueDepth,
      rpcScanQueueDepthMax: Math.max(scan.queueDepthMax, currentScanQueueDepth),
      rpcScanQueueWaitAvgMs: scan.queueWaitSamples ? roundedMs(scan.queueWaitTotalMs / scan.queueWaitSamples) : 0,
      rpcScanQueueWaitMaxMs: roundedMs(scan.queueWaitMaxMs),
      rpcScanQueueWaitSamples: scan.queueWaitSamples,
      rpcScanRejectedTotal: scan.rejectedTotal,
      rpcScanQueueFullTotal: scan.rejectedFullTotal,
      rpcScanQueueTimeoutTotal: scan.rejectedTimeoutTotal,
      rpcScanRejectedOtherTotal: scan.rejectedOtherTotal
    };
    this.reset(now);
    return summary;
  }
}
