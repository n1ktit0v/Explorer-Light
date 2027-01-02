function perSecond(count, elapsedMs) {
  if (elapsedMs <= 0) return 0;
  return Math.round((count * 1000000) / elapsedMs) / 1000;
}

export class LoadDiagnostics {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.reset(this.now());
  }

  reset(now) {
    this.startedAt = now;
    this.httpTotal = 0;
    this.rpc = {
      main: { requests: 0, methods: 0 },
      scan: { requests: 0, methods: 0 }
    };
  }

  recordHttp() {
    this.httpTotal += 1;
  }

  recordRpc(client, methods = 1) {
    const target = this.rpc[client];
    if (!target) throw new Error('Unknown RPC diagnostics client: ' + client);
    const methodCount = Number.isSafeInteger(methods) && methods >= 0 ? methods : 1;
    target.requests += 1;
    target.methods += methodCount;
  }

  takeSummary() {
    const now = this.now();
    const elapsedMs = Math.max(0, now - this.startedAt);
    const rpcRequests = this.rpc.main.requests + this.rpc.scan.requests;
    const rpcMethods = this.rpc.main.methods + this.rpc.scan.methods;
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
      rpcScanTotal: this.rpc.scan.requests,
      rpcScanRps: perSecond(this.rpc.scan.requests, elapsedMs),
      rpcScanMethodTotal: this.rpc.scan.methods,
      rpcScanMethodRps: perSecond(this.rpc.scan.methods, elapsedMs)
    };
    this.reset(now);
    return summary;
  }
}
