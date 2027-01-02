import { isIP } from 'node:net';

function ipv6Groups(value) {
  const groups = value ? value.split(':') : [];
  const last = groups.at(-1);
  if (last?.includes('.')) {
    const octets = last.split('.').map(Number);
    groups.splice(-1, 1,
      ((octets[0] << 8) | octets[1]).toString(16),
      ((octets[2] << 8) | octets[3]).toString(16)
    );
  }
  return groups;
}

function ipv6Network(ip) {
  const halves = ip.split('::');
  const head = ipv6Groups(halves[0]);
  const tail = halves.length === 2 ? ipv6Groups(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  const groups = [...head, ...Array(Math.max(0, missing)).fill('0'), ...tail];
  if (groups.length !== 8) return 'unknown';
  const prefix = groups.slice(0, 4);
  if (prefix.some(group => !/^[\da-f]{1,4}$/i.test(group))) return 'unknown';
  const normalized = prefix.map(group => Number.parseInt(group, 16).toString(16));
  return (normalized.every(group => group === '0') ? '' : normalized.join(':')) + '::/64';
}

export function requestNetwork(value) {
  const text = String(value || '').trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text);
  const ip = mapped ? mapped[1] : text;
  const version = isIP(ip);
  if (version === 4) return ip.split('.').slice(0, 3).join('.') + '.0/24';
  if (version === 6) return ipv6Network(ip);
  return 'unknown';
}

function topEntries(map, limit) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }));
}

export class RequestDiagnostics {
  constructor({ windowMs = 300000, maxKeys = 10000, top = 10, now = () => Date.now() } = {}) {
    if (!Number.isFinite(windowMs) || windowMs <= 0) throw new Error('windowMs must be positive');
    if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new Error('maxKeys must be a positive integer');
    if (!Number.isInteger(top) || top < 1) throw new Error('top must be a positive integer');
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.top = top;
    this.now = now;
    this.reset(this.now());
  }

  reset(now) {
    this.startedAt = now;
    this.total = 0;
    this.droppedRequests = 0;
    this.userAgents = new Map();
    this.networks = new Map();
  }

  increment(map, key) {
    if (map.has(key)) {
      map.set(key, map.get(key) + 1);
      return true;
    }
    if (map.size >= this.maxKeys) return false;
    map.set(key, 1);
    return true;
  }

  record({ ip, userAgent = '' } = {}) {
    const now = this.now();
    if (now < this.startedAt || now - this.startedAt >= this.windowMs) this.reset(now);
    this.total += 1;
    const ua = String(userAgent || '(empty)').slice(0, 512);
    const uaStored = this.increment(this.userAgents, ua);
    const networkStored = this.increment(this.networks, requestNetwork(ip));
    if (!uaStored || !networkStored) this.droppedRequests += 1;
  }

  takeSummary() {
    const now = this.now();
    const summary = {
      windowStart: new Date(this.startedAt).toISOString(),
      windowEnd: new Date(now).toISOString(),
      total: this.total,
      droppedRequests: this.droppedRequests,
      topUserAgents: topEntries(this.userAgents, this.top),
      topNetworks: topEntries(this.networks, this.top)
    };
    this.reset(now);
    return summary;
  }
}
