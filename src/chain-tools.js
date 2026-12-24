import { config } from './config.js';
import { scriptAddresses } from './falcon.js';
import { batchVerbose, callVerbose } from './rpc.js';

export function toDuffs(value) {
  const text = String(value);
  if (!/^\d+(?:\.\d{1,8})?$/.test(text)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return toDuffs(value.toFixed(8));
    throw new Error('Invalid native amount');
  }
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * 100000000n + BigInt(fraction.padEnd(8, '0'));
}
export function fromDuffs(value) {
  return (value / 100000000n).toString() + '.' + (value % 100000000n).toString().padStart(8, '0');
}
export function outputDestinations(output, falcon = config.falcon) {
  return scriptAddresses(output?.scriptPubKey, falcon);
}
// Some 42-coin Core builds return block.tx as raw hex strings (or txid strings)
// even at verbosity 2. Decode those entries into full transaction objects.
export async function decodeBlockTransactions(rpc, block) {
  const entries = Array.isArray(block?.tx) ? block.tx : [];
  if (!entries.length || entries.every(entry => entry && typeof entry === 'object')) return entries;
  const decoded = [];
  for (const entry of entries) {
    if (entry && typeof entry === 'object') { decoded.push(entry); continue; }
    if (typeof entry !== 'string' || !/^[0-9a-fA-F]+$/.test(entry)) continue;
    let tx = null;
    try {
      if (/^[0-9a-fA-F]{64}$/.test(entry)) {
        // Without txindex, getrawtransaction needs the containing block hash.
        tx = await callVerbose(rpc, 'getrawtransaction', entry.toLowerCase(), true)
          .catch(() => rpc.call('getrawtransaction', [entry.toLowerCase(), true, block.hash]));
      } else {
        tx = await rpc.call('decoderawtransaction', [entry]);
      }
    } catch { tx = null; }
    if (tx && typeof tx === 'object') {
      decoded.push({
        ...tx,
        // t42 decoderawtransaction output may lack size: count serialized hex bytes instead.
        size: tx.size ?? (typeof entry === 'string' && entry.length > 64 ? Math.floor(entry.length / 2) : undefined),
        blockhash: tx.blockhash || block.hash,
        confirmations: tx.confirmations ?? block.confirmations,
        blocktime: tx.blocktime ?? block.time
      });
    }
  }
  return decoded;
}

export async function enrichTransaction(rpc, tx, cached) {
  const inputs = tx.vin || [];
  if (inputs.some(input => input.coinbase)) return { ...tx, inputDetails: [{ coinbase: true }], feeYerb: null, feeReason: 'Newly created coinbase coins do not have a transaction fee.' };
  const details = [];
  for (let i = 0; i < inputs.length; i += 25) {
    details.push(...await Promise.all(inputs.slice(i, i + 25).map(async input => {
      try {
        if (input.value !== undefined || Number.isSafeInteger(input.valueSat)) {
          return { txid: input.txid, vout: input.vout, available: true, amountYerb: Number.isSafeInteger(input.valueSat) ? fromDuffs(BigInt(input.valueSat)) : fromDuffs(toDuffs(input.value)), addresses: input.address ? [input.address] : [] };
        }
        const previous = await cached('prevout:' + input.txid, 60000, () => callVerbose(rpc, 'getrawtransaction', input.txid, true));
        const output = previous.vout.find(output => output.n === input.vout);
        if (!output) throw new Error('Missing previous output');
        return { txid: input.txid, vout: input.vout, available: true, amountYerb: fromDuffs(toDuffs(output.value)), addresses: outputDestinations(output) };
      } catch { return { txid: input.txid, vout: input.vout, available: false }; }
    })));
  }
  const complete = details.length > 0 && details.every(input => input.available);
  const inputTotal = complete ? details.reduce((sum, input) => sum + toDuffs(input.amountYerb), 0n) : null;
  const outputTotal = (tx.vout || []).reduce((sum, output) => sum + toDuffs(output.value), 0n);
  const fee = complete && inputTotal >= outputTotal ? fromDuffs(inputTotal - outputTotal) : null;
  return { ...tx, inputDetails: details, feeYerb: fee,
    feeReason: fee === null ? 'Fee unavailable: previous outputs could not all be resolved, or this transaction creates additional coins.' : null };
}

export async function enrichTransactionSpendStatus(rpc, tx) {
  if (!tx?.txid || !Array.isArray(tx.vout)) return tx;
  const vout = [];
  for (let i = 0; i < tx.vout.length; i += 25) {
    vout.push(...await Promise.all(tx.vout.slice(i, i + 25).map(async (output, offset) => {
      const n = Number.isInteger(output?.n) ? output.n : i + offset;
      if (output?.spentTxId) return { ...output, spendStatus: 'spent' };
      let spent = null;
      try {
        spent = await rpc.call('getspentindex', [tx.txid, n]);
      } catch (error) {
        if (error?.code !== -1) return { ...output, spendStatus: 'unknown' };
      }
      if (spent && typeof spent === 'object' && typeof spent.txid === 'string' && Number.isInteger(spent.index)) {
        return { ...output, spentTxId: spent.txid, spentIndex: spent.index, spentHeight: spent.height ?? null, spendStatus: 'spent' };
      }
      try {
        const unspent = await rpc.call('gettxout', [tx.txid, n]);
        return { ...output, spendStatus: unspent && typeof unspent === 'object' ? 'unspent' : 'unknown' };
      } catch {
        return { ...output, spendStatus: 'unknown' };
      }
    })));
  }
  return { ...tx, vout };
}

export async function recentMovementBlocks(rpc, count = 100) {
  const tip = await rpc.call('getblockcount');
  const blocks = [];
  for (let offset = 0; offset < Math.min(count, tip + 1); offset += 5) {
    const heights = Array.from({ length: Math.min(5, count - offset, tip + 1 - offset) }, (_, i) => tip - offset - i);
    blocks.push(...await Promise.all(heights.map(async height => {
      const hash = await rpc.call('getblockhash', [height]);
      const block = await callVerbose(rpc, 'getblock', hash, 2);
      block.tx = await decodeBlockTransactions(rpc, block);
      return block;
    })));
  }
  const endHash = await rpc.call('getblockhash', [tip]);
  if (blocks[0]?.hash !== endHash) throw new Error('Chain changed during scan. Try again.');
  const items = [];
  for (const block of blocks) for (const tx of block.tx || []) {
    if (!tx || typeof tx !== 'object' || tx.vin?.some(input => input.coinbase)) continue;
    items.push({ txid: tx.txid, blockHash: block.hash, height: block.height, time: block.time,
      outputYerb: fromDuffs((tx.vout || []).reduce((sum, output) => sum + toDuffs(output.value), 0n)),
      inputs: Array.isArray(tx.vin) ? tx.vin.length : 0, outputs: tx.vout?.length || 0,
      pos: String(block.flags || '').includes('proof-of-stake') });
  }
  return { tip, fromHeight: blocks.at(-1)?.height ?? tip, blocksScanned: blocks.length, items };
}