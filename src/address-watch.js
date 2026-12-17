import { callVerbose } from './rpc.js';
export const XEGGEX_ADDRESS = 'yYRDT2bovVEJrJ7BbcEXG3FCBwnYdX9Zg7';

export async function lastXeggeXSend(rpc) {
  let deltas;
  try {
    deltas = await rpc.call('getaddressdeltas', [{ addresses: [XEGGEX_ADDRESS] }]);
  } catch (error) {
    // t42 has no addressindex: getaddressdeltas is absent -> report as unavailable, not an error.
    if (error && (error.code === -32601 || /method not found/i.test(error.message || ''))) {
      return { address: XEGGEX_ADDRESS, lastSent: null, unavailable: true, checkedAt: new Date().toISOString() };
    }
    throw error;
  }
  if (!Array.isArray(deltas)) throw new Error('Address index is unavailable.');
  const outgoing = deltas.filter(item => item.address === XEGGEX_ADDRESS && item.satoshis < 0
    && Number.isSafeInteger(item.height) && item.height > 0 && /^[a-f0-9]{64}$/.test(item.txid));
  outgoing.sort((a, b) => b.height - a.height || b.blockindex - a.blockindex);
  const latest = outgoing[0];
  if (!latest) return { address: XEGGEX_ADDRESS, lastSent: null, checkedAt: new Date().toISOString() };
  const blockHash = await rpc.call('getblockhash', [latest.height]);
  const block = await callVerbose(rpc, 'getblock', blockHash, 1);
  if (!block.tx?.includes(latest.txid) || !(block.confirmations > 0)
    || !Number.isSafeInteger(block.time) || block.time <= 0
    || await rpc.call('getblockhash', [latest.height]) !== blockHash) {
    throw new Error('Address history changed during verification. Retry later.');
  }
  return { address: XEGGEX_ADDRESS,
    lastSent: { txid: latest.txid, height: latest.height, blockHash, time: block.time },
    checkedAt: new Date().toISOString() };
}
