import fs from 'node:fs';

export class RpcError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'RpcError';
    this.code = options.code ?? null;
    this.status = options.status ?? null;
    this.httpStatus = options.httpStatus ?? null;
    this.method = options.method ?? null;
    this.retryOnTimeout = options.retryOnTimeout ?? true;
  }
}

function callHook(hooks, name, ...args) {
  try { hooks?.[name]?.(...args); } catch {}
}

class RpcConcurrencyLimit {
  constructor(limit, maxQueue, { now = () => Date.now() } = {}) {
    this.limit = limit;
    this.maxQueue = Number.isSafeInteger(maxQueue) && maxQueue >= 0 ? maxQueue : 64;
    this.active = 0;
    this.queue = [];
    this.now = now;
  }

  async run(producer, signal, hooks = {}) {
    await this.acquire(signal, hooks);
    try {
      if (signal?.aborted) throw signal.reason;
      return await producer();
    } finally {
      this.release();
    }
  }

  acquire(signal, hooks = {}) {
    if (this.active < this.limit) {
      this.active++;
      callHook(hooks, 'onAcquired', 0, false);
      return Promise.resolve();
    }
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(new RpcError('42-coin RPC queue is full; try again shortly.', {
        code: 'RPC_BUSY',
        httpStatus: 503,
        retryOnTimeout: false
      }));
    }
    return new Promise((resolve, reject) => {
      let waiter;
      const enqueuedAt = this.now();
      const onAbort = () => {
        const index = this.queue.indexOf(waiter);
        if (index < 0) return;
        this.queue.splice(index, 1);
        signal?.removeEventListener('abort', onAbort);
        reject(signal.reason);
      };
      waiter = () => {
        signal?.removeEventListener('abort', onAbort);
        callHook(hooks, 'onAcquired', this.now() - enqueuedAt, true);
        resolve();
      };
      this.queue.push(waiter);
      callHook(hooks, 'onQueued', enqueuedAt);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  release() {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }
}

// Some forks type the verbose argument of getblock/getrawtransaction as bool,
// others as int. Retry with the alternate type on a verbosity type mismatch.
export async function callVerbose(rpc, method, id, verbosity, timeoutMs) {
  try {
    return await rpc.call(method, [id, verbosity], timeoutMs);
  } catch (error) {
    if (error instanceof RpcError && /value is type \w+, expected (bool|int)/.test(error.message)) {
      return rpc.call(method, [id, typeof verbosity === 'boolean' ? (verbosity ? 1 : 0) : Boolean(verbosity)], timeoutMs);
    }
    throw error;
  }
}

// Same verbosity-type tolerance for batched calls: if the wallet rejects the
// batch over an int/bool verbosity mismatch, retry once with flipped types.
export async function batchVerbose(rpc, calls) {
  try {
    return await rpc.batch(calls);
  } catch (error) {
    if (error instanceof RpcError && /value is type \w+, expected (bool|int)/.test(error.message)) {
      return rpc.batch(calls.map((entry) => {
        if ((entry.method === 'getblock' || entry.method === 'getrawtransaction') && Array.isArray(entry.params) && entry.params.length === 2) {
          const verbosity = entry.params[1];
          return { ...entry, params: [entry.params[0], typeof verbosity === 'boolean' ? (verbosity ? 1 : 0) : Boolean(verbosity)] };
        }
        return entry;
      }));
    }
    throw error;
  }
}

export class CoreRpc {
  constructor(options) {
    this.options = options;
    this.nextId = 1;
    this.url = options.protocol + '://' + options.host + ':' + options.port + '/';
    const maxConcurrent = Number.isSafeInteger(options.maxConcurrent) && options.maxConcurrent > 0 ? options.maxConcurrent : 8;
    const maxQueue = Number.isSafeInteger(options.maxQueue) && options.maxQueue >= 0 ? options.maxQueue : 64;
    this.queueTimeoutMs = Number.isFinite(options.queueTimeoutMs) && options.queueTimeoutMs > 0 ? options.queueTimeoutMs : 30000;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.concurrencyLimit = new RpcConcurrencyLimit(maxConcurrent, maxQueue, { now: this.now });
  }

  get queueDepth() {
    return this.concurrencyLimit.queue.length;
  }

  emitQueueEvent(event) {
    try { this.options.onRpcQueueEvent?.({ depth: this.queueDepth, ...event }); } catch {}
  }

  authValue() {
    if (this.options.user && this.options.password) {
      return this.options.user + ':' + this.options.password;
    }

    try {
      return fs.readFileSync(this.options.cookieFile, 'utf8').trim();
    } catch {
      const prefix = this.options.credentialsEnvPrefix || 'RPC';
      throw new RpcError(
        '42-coin RPC credentials are missing. Set ' + prefix + '_USER/' + prefix + '_PASSWORD or make the RPC cookie readable at ' + this.options.cookieFile + '.'
      );
    }
  }

  async post(payload, timeoutMs) {
    const queueController = new AbortController();
    const controller = new AbortController();
    const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : this.options.timeoutMs;
    const queueTimer = setTimeout(() => queueController.abort(), this.queueTimeoutMs);
    let timer;
    let started = false;
    let queueEnteredAt = null;
    let queueAcquired = false;

    try {
      return await this.concurrencyLimit.run(async () => {
        started = true;
        clearTimeout(queueTimer);
        timer = setTimeout(() => controller.abort(), effectiveTimeout);
        const auth = Buffer.from(this.authValue(), 'utf8').toString('base64');
        const entries = Array.isArray(payload) ? payload : [payload];
        const methodNames = entries.map(entry => typeof entry?.method === 'string' && entry.method ? entry.method : 'unknown');
        try {
          this.options.onRpcRequest?.(methodNames.length, { methods: methodNames });
        } catch {}
        const response = await fetch(this.url, {
          method: 'POST',
          headers: {
            authorization: 'Basic ' + auth,
            'content-type': 'application/json',
            connection: 'close'
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });

        // Core returns JSON-RPC errors with HTTP 500/404; retain their code and message.
        let reply;
        try { reply = await response.json(); } catch {
          throw new RpcError('42-coin RPC returned an invalid response (HTTP ' + response.status + ').', { status: response.status });
        }
        if (!response.ok && !(reply && (reply.error || Array.isArray(reply)))) {
          throw new RpcError('42-coin RPC returned HTTP ' + response.status + '.', { status: response.status });
        }

        if (!reply || typeof reply !== 'object') throw new RpcError('Invalid 42-coin RPC response.');
        return reply;
      }, queueController.signal, {
        onQueued: enqueuedAt => {
          queueEnteredAt = enqueuedAt;
          this.emitQueueEvent({ type: 'queued', queued: true });
        },
        onAcquired: (waitMs, queued) => {
          queueAcquired = true;
          this.emitQueueEvent({ type: 'acquired', queued, waitMs });
        }
      });
    } catch (error) {
      if (!started && !queueAcquired && (error?.name === 'AbortError' || error?.code === 'RPC_BUSY')) {
        const reason = error?.name === 'AbortError' ? 'timeout' : (String(error.message).includes('queue is full') ? 'full' : 'timeout');
        this.emitQueueEvent({
          type: 'rejected',
          reason,
          queued: queueEnteredAt !== null,
          waitMs: queueEnteredAt === null ? 0 : Math.max(0, this.now() - queueEnteredAt)
        });
      }
      if (error?.name === 'AbortError') {
        if (!started) {
          throw new RpcError('42-coin RPC queue timed out after ' + this.queueTimeoutMs + ' ms.', {
            code: 'RPC_BUSY',
            httpStatus: 503,
            retryOnTimeout: false
          });
        }
        throw new RpcError('42-coin RPC request timed out after ' + effectiveTimeout + ' ms.', { retryOnTimeout: true });
      }
      if (error instanceof RpcError) throw error;
      throw new RpcError('Unable to reach 42-coin RPC at ' + this.url + ': ' + error.message);
    } finally {
      clearTimeout(queueTimer);
      if (timer) clearTimeout(timer);
    }
  }

  async call(method, params = [], timeoutMs) {
    const id = this.nextId++;
    let reply;
    try {
      reply = await this.post({ jsonrpc: '1.0', id, method, params }, timeoutMs);
    } catch (error) {
      // The daemon can be briefly unresponsive right after it starts (index load);
      // retry transient timeouts and connection failures once before giving up.
      if (error instanceof RpcError && error.retryOnTimeout !== false && /timed out|Unable to reach 42-coin RPC/.test(error.message || '')) {
        reply = await this.post({ jsonrpc: '1.0', id, method, params }, timeoutMs);
      } else {
        throw error;
      }
    }
    if (reply.id !== id) throw new RpcError('Mismatched 42-coin RPC response ID.', { method });
    if (reply.error) {
      throw new RpcError(reply.error.message || '42-coin RPC error.', {
        code: reply.error.code,
        method
      });
    }
    return reply.result;
  }

  async batch(calls) {
    if (!calls.length) return [];

    const entries = calls.map((call) => ({
      jsonrpc: '1.0',
      id: this.nextId++,
      method: call.method,
      params: call.params || []
    }));
    const ids = entries.map((entry) => entry.id);
    const reply = await this.post(entries);
    if (!Array.isArray(reply)) throw new RpcError('Invalid 42-coin RPC batch response.');
    const byId = new Map(reply.map((item) => [item.id, item]));

    return ids.map((id, index) => {
      const item = byId.get(id);
      if (!item) throw new RpcError('Missing 42-coin RPC batch response for ' + calls[index].method + '.');
      if (item.error) {
        throw new RpcError(item.error.message || '42-coin RPC error.', {
          code: item.error.code,
          method: calls[index].method
        });
      }
      return item.result;
    });
  }
}
