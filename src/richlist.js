import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { toDuffs } from './chain-tools.js';
import { config } from './config.js';
import { falconAddressFromP2sh } from './falcon.js';

const amount = (value) => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value);

// 42-coin style getrichlist returns { total_amount, txouts, addresses, richlist: [{ address, balance, txouts }] }
// in coin units; convert it to the explorer snapshot schema in satoshis. P2SH payloads become
// falcon addresses when FALCON_REINTERPRET_P2SH is enabled.
export function normalizeWalletRichlist(result, height, bestblock) {
  const falcon = config.falcon;
  const rows = (Array.isArray(result.richlist) ? result.richlist : [])
    .map((item) => ({
      address: falcon.enabled === true && falcon.reinterpretP2sh === true ? falconAddressFromP2sh(String(item.address), falcon) : String(item.address),
      balanceSatoshis: String(toDuffs(item.balance))
    }))
    .sort((a, b) => {
      const byBalance = BigInt(b.balanceSatoshis) - BigInt(a.balanceSatoshis);
      if (byBalance !== 0n) return byBalance > 0n ? 1 : -1;
      return a.address < b.address ? -1 : 1;
    });
  const totalSatoshis = String(toDuffs(result.total_amount));
  const listed = rows.reduce((sum, row) => sum + BigInt(row.balanceSatoshis), 0n);
  const total = BigInt(totalSatoshis);
  return {
    height,
    bestblock,
    addresses: Number.isSafeInteger(result.addresses) ? result.addresses : rows.length,
    txouts: Number.isSafeInteger(result.txouts) ? result.txouts : 0,
    totalSatoshis,
    unattributedSatoshis: String(total > listed ? total - listed : 0n),
    items: rows.map((row, index) => ({ rank: index + 1, ...row }))
  };
}
export function validateRichlist(data) {
  if (!data || !Number.isSafeInteger(data.height) || data.height < 0
    || !/^[a-f0-9]{64}$/.test(data.bestblock)
    || !Number.isSafeInteger(data.addresses) || data.addresses < 0
    || !Number.isSafeInteger(data.txouts) || data.txouts < 0
    || !amount(data.totalSatoshis) || !amount(data.unattributedSatoshis)
    || BigInt(data.unattributedSatoshis) > BigInt(data.totalSatoshis)
    || !Array.isArray(data.items) || data.items.length > 1000
    || data.items.length !== Math.min(100, data.addresses)) {
    throw new Error('Invalid rich list snapshot.');
  }
  const seen = new Set();
  let previous = null;
  let sum = 0n;
  for (const [index, item] of data.items.entries()) {
    if (item.rank !== index + 1 || typeof item.address !== 'string'
      || !/^[1-9A-HJ-NP-Za-km-z]{20,128}$/.test(item.address)
      || seen.has(item.address) || !amount(item.balanceSatoshis) || BigInt(item.balanceSatoshis) === 0n
      || (previous && (BigInt(previous.balanceSatoshis) < BigInt(item.balanceSatoshis)
        || (previous.balanceSatoshis === item.balanceSatoshis && previous.address >= item.address)))) {
      throw new Error('Invalid rich list rankings.');
    }
    seen.add(item.address);
    previous = item;
    sum += BigInt(item.balanceSatoshis);
  }
  if (sum + BigInt(data.unattributedSatoshis) > BigInt(data.totalSatoshis)) {
    throw new Error('Invalid rich list total.');
  }
  return data;
}

export async function refreshRichlist(rpc, file, now = () => new Date()) {
  const status = await rpc.call('getblockchaininfo');
  if (status.initialblockdownload !== false) throw new Error('Core must finish syncing before a rich list scan.');
  const result = await rpc.call('getrichlist', [100]);
  let snapshot;
  if (Array.isArray(result.items)) {
    snapshot = validateRichlist(result);
  } else {
    const height = await rpc.call('getblockcount');
    const bestblock = await rpc.call('getblockhash', [height]);
    snapshot = validateRichlist(normalizeWalletRichlist(result, height, bestblock));
  }
  if (await rpc.call('getblockhash', [snapshot.height]) !== snapshot.bestblock) {
    throw new Error('Rich list snapshot reorganized; keeping the previous file.');
  }
  const stored = { ...snapshot, generatedAt: now().toISOString(), schemaVersion: 1 };
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(stored) + '\n', { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return stored;
}

export async function readRichlist(file, maxAgeMs, now = Date.now()) {
  const handle = await fs.open(file, 'r');
  let data;
  try {
    if ((await handle.stat()).size > 1024 * 1024) throw new Error('Rich list snapshot exceeds size limit.');
    data = JSON.parse(await handle.readFile('utf8'));
  } finally { await handle.close(); }
  validateRichlist(data);
  const timestamp = Date.parse(data.generatedAt);
  if (data.schemaVersion !== 1 || !Number.isFinite(timestamp) || timestamp > now + 60000) {
    throw new Error('Invalid rich list snapshot metadata.');
  }
  return { ...data, stale: now - timestamp > maxAgeMs,
    policy: 'Confirmed unspent native 42, including immature rewards and locked collateral. Excludes mempool changes. Addresses are not individual owners.' };
}
