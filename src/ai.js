import { decodeBlockTransactions, fromDuffs } from './chain-tools.js';
import { filterZeroTxids, filterZeroUtxos } from './address-activity.js';
import { config } from './config.js';
import { base58CheckDecode, base58CheckEncode, falconAddressVersion } from './falcon.js';
import { batchVerbose, callVerbose, RpcError } from './rpc.js';

// Derive raw scriptPubKey candidates for an address so scantxoutset can match via raw() as well
// as addr(). The same 20-byte payload can sit on a P2PKH output (version 8, 4-...) or on the
// falcon-reinterpreted P2SH output (version 95, f-/9-...) — scan both forms.
function scriptPubKeysForAddress(address) {
  const decoded = base58CheckDecode(address);
  if (!decoded || !Buffer.isBuffer(decoded.payload) || decoded.payload.length !== 20) return [];
  const hex = decoded.payload.toString('hex');
  return ['76a914' + hex + '88ac', 'a914' + hex + '87'];
}

// The same 20-byte payload re-encoded with the falcon address version is the P2SH-falcon form
// (f-/9-...); eIquidus indexes addresses in that form, and coins may sit on its script.
function falconFormOfAddress(address) {
  const decoded = base58CheckDecode(address);
  if (!decoded || !Buffer.isBuffer(decoded.payload) || decoded.payload.length !== 20) return null;
  if (decoded.version === falconAddressVersion(config.falcon)) return null;
  return base58CheckEncode(falconAddressVersion(config.falcon), decoded.payload);
}

export const AI_API_VERSION = '0.1.0';
export const AI_PROTOCOL = '42-coin-ai-tools';

export class AiToolError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'AiToolError';
    this.code = options.code || 'AI_TOOL_ERROR';
    this.status = options.status || 400;
  }
}

const HASH_RE = /^[0-9a-fA-F]{64}$/;
const DUFFS_PER_YERB = 100000000;

function intArg(value, fallback, min, max, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new AiToolError(name + ' must be an integer between ' + min + ' and ' + max + '.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  return parsed;
}

function booleanArg(value, name) {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') {
    throw new AiToolError(name + ' must be a boolean.', { code: 'INVALID_ARGUMENT' });
  }
  return value;
}

function numberArg(value, name) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new AiToolError(name + ' must be a non-negative number.', { code: 'INVALID_ARGUMENT' });
  }
  return parsed;
}

function stringArg(value, name, maxLength = 256) {
  const text = String(value ?? '').trim();
  if (!text || text.length > maxLength) {
    throw new AiToolError(name + ' is required and must be at most ' + maxLength + ' characters.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  return text;
}

function hashArg(value, name) {
  const hash = stringArg(value, name, 64).toLowerCase();
  if (!HASH_RE.test(hash)) {
    throw new AiToolError(name + ' must be a 64-character hexadecimal hash.', { code: 'INVALID_ARGUMENT' });
  }
  return hash;
}

function duffsToYerb(value) {
  if (!Number.isFinite(Number(value))) return null;
  return (Number(value) / DUFFS_PER_YERB).toFixed(8);
}

function rpcReason(error) {
  if (error instanceof RpcError) {
    return {
      rpcCode: error.code,
      message: error.message
    };
  }
  return { message: error?.message || 'Unavailable.' };
}

export const AI_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'get_network_summary',
    description: 'Return a compact live 42-coin chain, peer, mempool, and current-emission summary.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'get_recent_blocks',
    description: 'Return compact summaries for the most recent 42-coin blocks.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 25, default: 10 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_block',
    description: 'Return a 42-coin block by height or hash. Full transaction objects are optional.',
    inputSchema: {
      type: 'object',
      properties: {
        height: { type: 'integer', minimum: 0 },
        hash: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' },
        include_transactions: { type: 'boolean', default: false }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_transaction',
    description: 'Return a public 42-coin transaction. Supplying block_hash avoids requiring txindex for historical transactions.',
    inputSchema: {
      type: 'object',
      properties: {
        txid: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' },
        block_hash: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' }
      },
      required: ['txid'],
      additionalProperties: false
    }
  },
  {
    name: 'get_address',
    description: 'Validate a 42-coin address and, when Core addressindex is enabled, return balance, txids, and UTXOs.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', minLength: 1, maxLength: 128 },
        start_height: { type: 'integer', minimum: 0 },
        end_height: { type: 'integer', minimum: 0 },
        tx_limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
        tx_offset: { type: 'integer', minimum: 0, default: 0 },
        utxo_limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
        utxo_offset: { type: 'integer', minimum: 0, default: 0 },
        hide_zero_tx: { type: 'boolean', default: false },
        hide_zero_utxo: { type: 'boolean', default: false }
      },
      required: ['address'],
      additionalProperties: false
    }
  },
  {
    name: 'get_supply',
    description: 'Return the current UTXO-set supply snapshot reported by 42-coin Core.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'get_emission',
    description: 'Return the block subsidy/emission for a requested height, or the current tip when omitted.',
    inputSchema: {
      type: 'object',
      properties: {
        height: { type: 'integer', minimum: 0 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_market_price',
    description: 'Return market price data from an administrator-configured read-only JSON endpoint, when configured.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  }
]);

const PROHIBITED_CAPABILITIES = Object.freeze([
  'arbitrary_rpc',
  'wallet_access',
  'private_keys',
  'signing',
  'transaction_creation',
  'transaction_broadcast',
  'shell_execution'
]);

export function createAiGateway({ rpc, cached, marketPriceUrl = '', lifetimeReceived = async () => null }) {
  if (!rpc || typeof rpc.call !== 'function') throw new Error('createAiGateway requires an RPC client.');
  const cache = typeof cached === 'function'
    ? cached
    : async (_key, _ttl, producer) => producer();

  async function getNetworkSummary() {
    return cache('ai:network-summary', 5000, async () => {
      const optional = (method, ...params) => rpc.call(method, ...params).catch((error) => {
        if (error && (error.code === -32601 || /method not found/i.test(error.message || ''))) return null;
        throw error;
      });
      const [chain, network, mempool] = await Promise.all([
        optional('getblockchaininfo'),
        optional('getnetworkinfo'),
        optional('getmempoolinfo')
      ]);

      let emission = null;
      try {
        let stats = null;
        try {
          stats = chain ? await rpc.call('getblockstats', [chain.blocks, ['height', 'blockhash', 'time', 'subsidy', 'txs']]) : null;
        } catch (error) {
          if (!(error instanceof RpcError && error.code === -8)) throw error;
          stats = chain ? await rpc.call('getblockstats', [chain.blocks, ['height', 'blockhash', 'time', 'subsidy']]) : null;
        }
        let txCount = Number.isFinite(stats.txs) ? stats.txs : null;
        if (txCount === null) {
          try {
            const block = await callVerbose(rpc, 'getblock', stats.blockhash, 1);
            txCount = Array.isArray(block.tx) ? Math.max(0, block.tx.length - 1) : null;
          } catch { /* tx count is best-effort */ }
        }
        emission = {
          height: stats.height,
          blockHash: stats.blockhash,
          subsidyDuffs: stats.subsidy,
          subsidyYerb: duffsToYerb(stats.subsidy),
          transactionsExcludingCoinbase: txCount,
          time: stats.time
        };
      } catch {
        // Older nodes may not expose getblockstats. Network summary still remains useful.
      }

      return {
        chain: chain?.chain ?? null,
        blocks: chain?.blocks ?? null,
        headers: chain?.headers ?? null,
        bestBlockHash: chain?.bestblockhash ?? null,
        difficulty: chain?.difficulty ?? null,
        verificationProgress: chain?.verificationprogress ?? null,
        initialBlockDownload: chain?.initialblockdownload ?? null,
        network: {
          version: network?.version ?? null,
          subversion: network?.subversion ?? null,
          protocolVersion: network?.protocolversion ?? null,
          connections: network?.connections ?? null,
          relayFee: network?.relayfee ?? null
        },
        mempool: {
          transactions: mempool?.size ?? null,
          bytes: mempool?.bytes ?? null,
          usage: mempool?.usage ?? null
        },
        emission
      };
    });
  }

  async function getRecentBlocks(args) {
    const limit = intArg(args.limit, 10, 1, 25, 'limit');
    return cache('ai:recent-blocks:' + limit, 5000, async () => {
      const tip = await rpc.call('getblockcount');
      const heights = Array.from({ length: Math.min(limit, tip + 1) }, (_, index) => tip - index);
      const hashes = await rpc.batch(heights.map((height) => ({ method: 'getblockhash', params: [height] })));
      const blocks = await batchVerbose(rpc, hashes.map((hash) => ({ method: 'getblock', params: [hash, 1] })));

      return blocks.map((block, index) => ({
        height: block.height ?? heights[index],
        hash: block.hash ?? hashes[index],
        time: block.time,
        confirmations: block.confirmations,
        transactions: Array.isArray(block.tx) ? block.tx.length : (block.nTx ?? null),
        size: block.size,
        difficulty: block.difficulty
      }));
    });
  }

  async function getBlock(args) {
    const hasHeight = args.height !== undefined && args.height !== null;
    const hasHash = args.hash !== undefined && args.hash !== null;
    if (hasHeight === hasHash) {
      throw new AiToolError('Supply exactly one of height or hash.', { code: 'INVALID_ARGUMENT' });
    }

    const hash = hasHeight
      ? await rpc.call('getblockhash', [intArg(args.height, null, 0, Number.MAX_SAFE_INTEGER, 'height')])
      : hashArg(args.hash, 'hash');
    const verbosity = args.include_transactions === true ? 2 : 1;
    return callVerbose(rpc, 'getblock', hash, verbosity);
  }

  async function getTransaction(args) {
    const txid = hashArg(args.txid, 'txid');
    if (args.block_hash) {
      const blockHash = hashArg(args.block_hash, 'block_hash');
      const block = await callVerbose(rpc, 'getblock', blockHash, 2);
      const tx = Array.isArray(block.tx)
        ? block.tx.find((entry) => entry && typeof entry === 'object' && entry.txid === txid)
        : null;
      if (!tx) {
        throw new AiToolError('Transaction was not found in the supplied block.', {
          code: 'NOT_FOUND',
          status: 404
        });
      }
      return {
        ...tx,
        blockhash: tx.blockhash || block.hash || blockHash,
        confirmations: tx.confirmations ?? block.confirmations,
        blocktime: tx.blocktime || block.time
      };
    }

    try {
      return await callVerbose(rpc, 'getrawtransaction', txid, true);
    } catch (error) {
      if (error instanceof RpcError && error.code === -5) {
        throw new AiToolError(
          'Historical transaction lookup by TXID requires Core txindex=1. Supply block_hash when the containing block is already known.',
          { code: 'TXINDEX_REQUIRED', status: 409 }
        );
      }
      throw error;
    }
  }

  async function getAddress(args) {
    const address = stringArg(args.address, 'address', 128);
    const validation = await rpc.call('validateaddress', [address]);
    if (!validation?.isvalid) {
      return {
        address,
        isValid: false,
        history: { available: false }
      };
    }

    const txLimit = intArg(args.tx_limit, 50, 1, 200, 'tx_limit');
    const requestedTxOffset = intArg(args.tx_offset, 0, 0, Number.MAX_SAFE_INTEGER, 'tx_offset');
    const utxoLimit = intArg(args.utxo_limit, 50, 1, 200, 'utxo_limit');
    const requestedUtxoOffset = intArg(args.utxo_offset, 0, 0, Number.MAX_SAFE_INTEGER, 'utxo_offset');
    const hideZeroTx = booleanArg(args.hide_zero_tx, 'hide_zero_tx');
    const hideZeroUtxo = booleanArg(args.hide_zero_utxo, 'hide_zero_utxo');
    const start = args.start_height === undefined
      ? null
      : intArg(args.start_height, null, 0, Number.MAX_SAFE_INTEGER, 'start_height');
    const end = args.end_height === undefined
      ? null
      : intArg(args.end_height, null, 0, Number.MAX_SAFE_INTEGER, 'end_height');

    if ((start === null) !== (end === null)) {
      throw new AiToolError('start_height and end_height must be supplied together.', { code: 'INVALID_ARGUMENT' });
    }
    if (start !== null && end < start) {
      throw new AiToolError('end_height must be greater than or equal to start_height.', {
        code: 'INVALID_ARGUMENT'
      });
    }

    const addressParams = { addresses: [address] };
    if (start !== null) {
      addressParams.start = start;
      addressParams.end = end;
    }

    const utxoOnly = (process.env.ADDRESS_UTXO_ONLY || '').split(',').map(value => value.trim()).includes(address);
    const unavailableHistory = () => Promise.reject(new Error('Lifetime history temporarily disabled for this high-volume address; current balance uses confirmed UTXOs.'));
    const [balanceResult, txidResult, utxoResult] = await Promise.allSettled([
      utxoOnly ? unavailableHistory() : rpc.call('getaddressbalance', [{ addresses: [address] }]),
      utxoOnly ? unavailableHistory() : rpc.call('getaddresstxids', [addressParams]),
      rpc.call('getaddressutxos', [{ addresses: [address] }])
    ]);

    // Wallet-less nodes lack getaddressbalance/getaddressutxos (-32601), and without
    // addressindex getaddressutxos can also return a misleading empty list — fall back to a
    // cached scantxoutset scan (addr() + raw() script) for balance + UTXOs whenever the
    // address-RPC answer is missing or empty.
    let utxoList = utxoResult.status === 'fulfilled' && Array.isArray(utxoResult.value) ? utxoResult.value : null;
    let balanceValue = balanceResult.status === 'fulfilled' && balanceResult.value ? balanceResult.value : null;
    if (!utxoList || utxoList.length === 0 || !balanceValue) {
      try {
        const scan = await cache('ai:scantxoutset:' + address, 120000, async () => {
          const scanObjects = ['addr(' + address + ')'];
          const falconForm = falconFormOfAddress(address);
          if (falconForm) scanObjects.push('addr(' + falconForm + ')');
          for (const rawScript of scriptPubKeysForAddress(address)) scanObjects.push('raw(' + rawScript + ')');
          const result = await rpc.call('scantxoutset', ['start', scanObjects], 180000);
          const unspents = Array.isArray(result?.unspents) ? result.unspents : [];
          return unspents.map(row => ({
            txid: row.txid,
            vout: row.vout,
            outputIndex: row.vout ?? null,
            height: row.height ?? null,
            coinbase: Boolean(row.coinbase),
            satoshis: Math.round(Number(row.amount) * 1e8),
            scriptPubKey: row.scriptPubKey
          }));
        });
        if (Array.isArray(scan)) {
          if (!utxoList || (utxoList.length === 0 && scan.length > 0)) utxoList = scan;
          const scanTotal = scan.reduce((sum, row) => sum + BigInt(row.satoshis || 0), 0n);
          if (!balanceValue || (scanTotal > 0n && BigInt(balanceValue.balance || 0) === 0n)) {
            balanceValue = { balance: scanTotal.toString(), received: balanceValue?.received ?? null };
          }
        }
      } catch (error) { console.warn('scantxoutset fallback failed for ' + address + ':', error?.message || error); }
    }

    const indexed = [balanceResult, txidResult, utxoResult].some((result) => result.status === 'fulfilled')
      || Array.isArray(utxoList) || balanceValue !== null;
    let txidsAvailable = txidResult.status === 'fulfilled' && Array.isArray(txidResult.value);
    let addressTxids = txidsAvailable ? txidResult.value : [];
    const txidsTotalAll = txidsAvailable ? addressTxids.length : null;
    const pageTxids = rows => {
      const offset = Math.min(requestedTxOffset, Math.max(0, Math.ceil(rows.length / txLimit) - 1) * txLimit);
      const end = rows.length - offset;
      return { rows: rows.slice(Math.max(0, end - txLimit), end).reverse(), offset };
    };
    const recoveryPage = pageTxids(addressTxids);
    if (hideZeroTx && txidsAvailable && addressTxids.length) {
      let deltas;
      try {
        deltas = await cache('address-deltas:' + address + ':' + (start !== null ? start + ':' + end : 'all'), 15000,
          () => rpc.call('getaddressdeltas', [addressParams]));
      } catch {}
      if (Array.isArray(deltas)) addressTxids = filterZeroTxids(addressTxids, deltas, address);
      else {
        txidsAvailable = false;
        addressTxids = [];
      }
    }
    const filteredPage = pageTxids(addressTxids);
    const txidsTotal = txidsAvailable ? addressTxids.length : null;
    const txOffset = filteredPage.offset;
    const txids = txidsAvailable ? filteredPage.rows : [];
    if (Array.isArray(utxoList)) {
      utxoList = utxoList.map(row => ({ ...row, outputIndex: row.outputIndex ?? row.vout ?? null }));
    }
    const utxosAvailable = Array.isArray(utxoList);
    const utxosTotalAll = utxosAvailable ? utxoList.length : null;
    const fallbackBalance = utxosAvailable && utxoList.every(row => Number.isSafeInteger(row.satoshis) && row.satoshis >= 0)
      ? utxoList.reduce((sum, row) => sum + BigInt(row.satoshis), 0n) : null;
    if (hideZeroUtxo && utxosAvailable) utxoList = filterZeroUtxos(utxoList);
    const utxosTotal = utxosAvailable ? utxoList.length : null;
    const utxoOffset = Math.min(requestedUtxoOffset, Math.max(0, Math.ceil((utxosTotal || 0) / utxoLimit) - 1) * utxoLimit);
    const utxoEnd = (utxosTotal || 0) - utxoOffset;
    const utxos = utxosAvailable ? utxoList.slice(Math.max(0, utxoEnd - utxoLimit), utxoEnd).reverse() : [];

    let receivedSnapshot = null;
    if (utxoOnly) {
      try { receivedSnapshot = await lifetimeReceived(address); } catch { /* Preserve a verified current balance if the checkpoint is unavailable. */ }
    }
    return {
      address,
      isValid: true,
      history: {
        available: indexed,
        limited: utxoOnly,
        receivedSnapshot: receivedSnapshot ? { height: receivedSnapshot.height, updatedAt: receivedSnapshot.updatedAt } : null,
        startHeight: start,
        endHeight: end,
        balance: balanceResult.status === 'fulfilled'
          ? {
              balanceDuffs: balanceResult.value.balance,
              balanceYerb: duffsToYerb(balanceResult.value.balance),
              receivedDuffs: balanceResult.value.received,
              receivedYerb: duffsToYerb(balanceResult.value.received)
            }
          : balanceValue
            ? {
                balanceDuffs: balanceValue.balance,
                balanceYerb: duffsToYerb(balanceValue.balance),
                receivedDuffs: balanceValue.received ?? null,
                receivedYerb: balanceValue.received != null ? duffsToYerb(balanceValue.received) : null,
                source: 'unspent outputs (scantxoutset)'
              }
          : fallbackBalance !== null ? {
              balanceDuffs: fallbackBalance.toString(), balanceYerb: fromDuffs(fallbackBalance),
              receivedDuffs: receivedSnapshot?.receivedDuffs ?? null, receivedYerb: receivedSnapshot?.receivedYerb ?? null, source: 'unspent outputs'
            } : null,
        ...(hideZeroTx ? { p2pkTxids: recoveryPage.rows, txidsTotalAll } : {}),
        txids,
        txidsReturned: txids.length,
        txidsTotal,
        txidsAvailable,
        txOffset,
        txLimit,
        utxos,
        utxosReturned: utxos.length,
        utxosAvailable, utxosTotal,
        ...(hideZeroUtxo ? { utxosTotalAll } : {}),
        utxoOffset, utxoLimit,
        unavailableReason: indexed
          ? null
          : rpcReason(
              balanceResult.status === 'rejected'
                ? balanceResult.reason
                : (txidResult.status === 'rejected' ? txidResult.reason : utxoResult.reason)
            )
      }
    };
  }

  async function getSupply() {
    // t42: gettxoutsetinfo is a full UTXO-set scan (very slow). getinfo.moneysupply is instant.
    return cache('ai:supply', 60000, async () => {
      const info = await rpc.call('getinfo');
      const supply = Number(info?.moneysupply);
      return {
        height: info?.blocks ?? null,
        bestBlock: null,
        transactions: null,
        txouts: null,
        totalAmountYerb: Number.isFinite(supply) ? supply : null,
        hashSerialized: null,
        source: 'getinfo.moneysupply'
      };
    });
  }

  async function getEmission(args) {
    const height = (args.height === undefined || args.height === null)
      ? await rpc.call('getblockcount')
      : intArg(args.height, 0, 0, Number.MAX_SAFE_INTEGER, 'height');

    return cache('ai:emission:' + height, 30000, async () => {
      const hash = await rpc.call('getblockhash', [height]);
      // Newer 42d supports the full stat list incl. 'txs'; older builds reject it with -8.
      let stats = null;
      let statsSource = null;
      try {
        stats = await rpc.call('getblockstats', [height, ['height', 'blockhash', 'time', 'subsidy', 'txs']]);
        statsSource = 'getblockstats';
      } catch (error) {
        if (error instanceof RpcError && error.code === -8) {
          stats = await rpc.call('getblockstats', [height, ['height', 'blockhash', 'time', 'subsidy']]);
          statsSource = 'getblockstats (txs unsupported)';
        }
      }
      if (stats) {
        let txCount = Number.isFinite(stats.txs) ? stats.txs : null;
        if (txCount === null) {
          try {
            const block = await callVerbose(rpc, 'getblock', stats.blockhash || hash, 1);
            txCount = Array.isArray(block.tx) ? Math.max(0, block.tx.length - 1) : null;
          } catch { /* tx count is best-effort */ }
        }
        return {
          height: stats.height ?? height,
          blockHash: stats.blockhash || hash,
          time: stats.time ?? null,
          subsidyDuffs: stats.subsidy ?? null,
          subsidyYerb: stats.subsidy != null ? duffsToYerb(stats.subsidy) : null,
          transactionsExcludingCoinbase: txCount,
          source: statsSource
        };
      }
      // getblockstats unusable on this node: getblocksubsidy, else coinbase output sum
      // via getblock verbosity 2 (decoded locally, no txindex needed).
      const block = await callVerbose(rpc, 'getblock', hash, 2);
      block.tx = await decodeBlockTransactions(rpc, block);
      let subsidyDuffs = null;
      try {
        const subsidy = await rpc.call('getblocksubsidy', [height]);
        const value = Number(subsidy?.blockSubsidy);
        if (Number.isFinite(value) && value >= 0) subsidyDuffs = BigInt(Math.round(value * 1e8));
      } catch { /* no getblocksubsidy on this fork */ }
      if (subsidyDuffs === null) {
        const coinbase = (block.tx || []).find(tx => tx?.vin?.some(vin => vin?.coinbase));
        if (coinbase) {
          subsidyDuffs = (coinbase.vout || []).reduce((sum, output) => sum + BigInt(Math.round(Number(output.value) * 1e8)), 0n);
        }
      }
      return {
        height: block.height ?? height,
        blockHash: block.hash || hash,
        time: block.time ?? null,
        subsidyDuffs: subsidyDuffs !== null ? subsidyDuffs.toString() : null,
        subsidyYerb: subsidyDuffs !== null ? duffsToYerb(subsidyDuffs.toString()) : null,
        transactionsExcludingCoinbase: Array.isArray(block.tx) ? Math.max(0, block.tx.length - 1) : null,
        source: 'getblocksubsidy/coinbase (getblockstats unavailable)'
      };
    });
  }

  async function getMarketPrice() {
    if (!marketPriceUrl) {
      return {
        available: false,
        reason: 'No market price endpoint is configured for Explorer Light.'
      };
    }

    let url;
    try {
      url = new URL(marketPriceUrl);
    } catch {
      throw new AiToolError('AI_MARKET_PRICE_URL is invalid.', { code: 'SERVER_CONFIGURATION', status: 500 });
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new AiToolError('AI_MARKET_PRICE_URL must use HTTP or HTTPS.', {
        code: 'SERVER_CONFIGURATION',
        status: 500
      });
    }

    return cache('ai:market-price', 15000, async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch(url, {
          headers: { accept: 'application/json' },
          signal: controller.signal
        });
        if (!response.ok) {
          throw new AiToolError('Market price endpoint returned HTTP ' + response.status + '.', {
            code: 'MARKET_SOURCE_ERROR',
            status: 502
          });
        }
        return {
          available: true,
          source: url.toString(),
          data: await response.json()
        };
      } finally {
        clearTimeout(timer);
      }
    });
  }

  const handlers = {
    get_network_summary: getNetworkSummary,
    get_recent_blocks: getRecentBlocks,
    get_block: getBlock,
    get_transaction: getTransaction,
    get_address: getAddress,
    get_supply: getSupply,
    get_emission: getEmission,
    get_market_price: getMarketPrice
  };

  async function invoke(name, args = {}) {
    if (typeof name !== 'string' || !(name in handlers)) {
      throw new AiToolError('Unknown AI tool.', { code: 'UNKNOWN_TOOL', status: 404 });
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new AiToolError('Tool arguments must be a JSON object.', { code: 'INVALID_ARGUMENT' });
    }

    const data = await handlers[name](args);
    return {
      ok: true,
      tool: name,
      data,
      meta: {
        protocol: AI_PROTOCOL,
        version: AI_API_VERSION,
        readOnly: true,
        source: '42-coin Core RPC / public blockchain data',
        generatedAt: new Date().toISOString()
      }
    };
  }

  function manifest() {
    return {
      protocol: AI_PROTOCOL,
      version: AI_API_VERSION,
      name: '42-coin Explorer Light AI Gateway',
      readOnly: true,
      sourceOfTruth: '42-coin Core / 42-coin blockchain',
      endpoints: {
        manifest: '/.well-known/42-coin-ai.json',
        status: '/api/ai/v1/status',
        tools: '/api/ai/v1/tools',
        query: '/api/ai/v1/query',
        compatibilityStatus: '/api/ai/status',
        compatibilityTools: '/api/ai/tools',
        compatibilityQuery: '/api/ai/query',
        legacyStatus: '/ext/ai/status',
        legacyQuery: '/ext/ai/query'
      },
      tools: AI_TOOL_DEFINITIONS,
      marketPriceConfigured: Boolean(marketPriceUrl),
      nativeCoreIndexes: {
        txindex: 'recommended for arbitrary historical TXID lookup',
        addressindex: 'recommended for address balances, txids, and UTXOs'
      },
      prohibitedCapabilities: PROHIBITED_CAPABILITIES,
      future: {
        mcpAdapter: 'schema-ready; protocol adapter not yet enabled',
        agentIdentity: 'not implemented',
        signedAgentMessages: 'not implemented',
        payments: 'not implemented'
      }
    };
  }

  async function status() {
    const [height, chain] = await Promise.all([
      rpc.call('getblockcount'),
      rpc.call('getblockchaininfo')
    ]);
    return {
      ok: true,
      service: '42-coin Explorer Light AI Gateway',
      protocol: AI_PROTOCOL,
      version: AI_API_VERSION,
      readOnly: true,
      chain: chain.chain,
      height,
      synced: !chain.initialblockdownload && chain.blocks === chain.headers,
      tools: AI_TOOL_DEFINITIONS.length,
      marketPriceConfigured: Boolean(marketPriceUrl),
      prohibitedCapabilities: PROHIBITED_CAPABILITIES
    };
  }

  return { invoke, manifest, status };
}
