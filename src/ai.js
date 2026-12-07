import { decodeBlockTransactions, fromDuffs } from './chain-tools.js';
import { batchVerbose, callVerbose, RpcError } from './rpc.js';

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

function normalizeSmartnode(item) {
  const state = item?.state || {};
  const poseBanHeight = state.PoSeBanHeight ?? state.poseBanHeight ?? -1;
  const needToUpgrade = Boolean(item?.needToUpgrade);
  const status = poseBanHeight !== -1
    ? 'POSE_BANNED'
    : (needToUpgrade ? 'COLLATERAL_NOT_PAYABLE' : 'ENABLED');

  return {
    proTxHash: item?.proTxHash ?? null,
    status,
    service: state.service ?? null,
    collateral: {
      txid: item?.collateralHash ?? null,
      index: item?.collateralIndex ?? null,
      address: item?.collateralAddress ?? null,
      amount: item?.collateralAmount ?? null
    },
    confirmations: item?.confirmations ?? null,
    needToUpgrade,
    operatorReward: item?.operatorReward ?? null,
    registeredHeight: state.registeredHeight ?? null,
    lastPaidHeight: state.lastPaidHeight ?? null,
    PoSePenalty: state.PoSePenalty ?? null,
    PoSeRevivedHeight: state.PoSeRevivedHeight ?? null,
    PoSeBanHeight: poseBanHeight,
    ownerAddress: state.ownerAddress ?? null,
    votingAddress: state.votingAddress ?? null,
    payoutAddress: state.payoutAddress ?? null,
    pubKeyOperator: state.pubKeyOperator ?? null
  };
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
    description: 'Return a compact live 42-coin chain, peer, mempool, smartnode, and current-emission summary.',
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
        utxo_offset: { type: 'integer', minimum: 0, default: 0 }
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
    name: 'get_smartnodes',
    description: 'Return sanitized public deterministic smartnode data with optional status/collateral filters.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['ALL', 'ENABLED', 'POSE_BANNED', 'COLLATERAL_NOT_PAYABLE'],
          default: 'ALL'
        },
        collateral_amount: { type: 'number', minimum: 0 },
        offset: { type: 'integer', minimum: 0, default: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_smartnodes_by_collateral',
    description: 'Return sanitized public smartnodes matching an exact collateral amount.',
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'number', minimum: 0 },
        offset: { type: 'integer', minimum: 0, default: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 500 }
      },
      required: ['amount'],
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
      const [chain, network, mempool, smartnodes] = await Promise.all([
        rpc.call('getblockchaininfo'),
        rpc.call('getnetworkinfo'),
        rpc.call('getmempoolinfo'),
        rpc.call('smartnode', ['count']).catch(() => null)
      ]);

      let emission = null;
      try {
        let stats = null;
        try {
          stats = await rpc.call('getblockstats', [chain.blocks, ['height', 'blockhash', 'time', 'subsidy', 'txs']]);
        } catch (error) {
          if (!(error instanceof RpcError && error.code === -8)) throw error;
          stats = await rpc.call('getblockstats', [chain.blocks, ['height', 'blockhash', 'time', 'subsidy']]);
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
        },
        smartnodes,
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

    // Wallet-less nodes lack getaddressbalance/getaddressutxos (-32601);
    // fall back to a cached scantxoutset addr() scan for balance + UTXOs.
    let utxoList = utxoResult.status === 'fulfilled' && Array.isArray(utxoResult.value) ? utxoResult.value : null;
    let balanceValue = balanceResult.status === 'fulfilled' && balanceResult.value ? balanceResult.value : null;
    if (!utxoList || !balanceValue) {
      try {
        const scan = await cache('ai:scantxoutset:' + address, 120000, async () => {
          const result = await rpc.call('scantxoutset', ['start', [{ desc: 'addr(' + address + ')' }]]);
          const unspents = Array.isArray(result?.unspents) ? result.unspents : [];
          return unspents.map(row => ({
            txid: row.txid,
            vout: row.vout,
            height: row.height ?? null,
            coinbase: Boolean(row.coinbase),
            satoshis: Math.round(Number(row.amount) * 1e8),
            scriptPubKey: row.scriptPubKey
          }));
        });
        if (Array.isArray(scan)) {
          if (!utxoList) utxoList = scan;
          if (!balanceValue) {
            const total = scan.reduce((sum, row) => sum + BigInt(row.satoshis || 0), 0n);
            balanceValue = { balance: total.toString(), received: null };
          }
        }
      } catch { /* scantxoutset unavailable on this node */ }
    }

    const indexed = [balanceResult, txidResult, utxoResult].some((result) => result.status === 'fulfilled')
      || Array.isArray(utxoList) || balanceValue !== null;
    const txidsAvailable = txidResult.status === 'fulfilled' && Array.isArray(txidResult.value);
    const txidsTotal = txidsAvailable ? txidResult.value.length : null;
    const txOffset = Math.min(requestedTxOffset, Math.max(0, Math.ceil((txidsTotal || 0) / txLimit) - 1) * txLimit);
    const txEnd = (txidsTotal || 0) - txOffset;
    const txids = txidsAvailable
      ? txidResult.value.slice(Math.max(0, txEnd - txLimit), txEnd).reverse()
      : [];
    const utxosAvailable = Array.isArray(utxoList);
    const utxosTotal = utxosAvailable ? utxoList.length : null;
    const utxoOffset = Math.min(requestedUtxoOffset, Math.max(0, Math.ceil((utxosTotal || 0) / utxoLimit) - 1) * utxoLimit);
    const utxoEnd = (utxosTotal || 0) - utxoOffset;
    const utxos = utxosAvailable ? utxoList.slice(Math.max(0, utxoEnd - utxoLimit), utxoEnd).reverse() : [];

    // Sum the complete UTXO result before slicing pages; lifetime history may time out independently.
    const fallbackBalance = utxosAvailable && utxoList.every(row => Number.isSafeInteger(row.satoshis) && row.satoshis >= 0)
      ? utxoList.reduce((sum, row) => sum + BigInt(row.satoshis), 0n) : null;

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
        txids,
        txidsReturned: txids.length,
        txidsTotal,
        txidsAvailable,
        txOffset,
        txLimit,
        utxos,
        utxosReturned: utxos.length,
        utxosAvailable, utxosTotal, utxoOffset, utxoLimit,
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
    return cache('ai:supply', 60000, async () => {
      const stats = await rpc.call('gettxoutsetinfo');
      return {
        height: stats.height,
        bestBlock: stats.bestblock,
        transactions: stats.transactions,
        txouts: stats.txouts,
        totalAmountYerb: stats.total_amount,
        hashSerialized: stats.hash_serialized_2 ?? stats.hash_serialized ?? null
      };
    });
  }

  async function getEmission(args) {
    const height = args.height === undefined
      ? await rpc.call('getblockcount')
      : intArg(args.height, null, 0, Number.MAX_SAFE_INTEGER, 'height');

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

  async function loadSmartnodes() {
    return cache('ai:smartnodes:registered', 15000, async () => {
      const rows = await rpc.call('protx', ['list', 'registered', true]);
      if (!Array.isArray(rows)) return [];
      return rows.map(normalizeSmartnode);
    });
  }

  async function getSmartnodes(args) {
    const limit = intArg(args.limit, 100, 1, 500, 'limit');
    const offset = intArg(args.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
    const status = String(args.status || 'ALL').toUpperCase();
    const allowedStatuses = new Set(['ALL', 'ENABLED', 'POSE_BANNED', 'COLLATERAL_NOT_PAYABLE']);
    if (!allowedStatuses.has(status)) {
      throw new AiToolError('Unknown smartnode status filter.', { code: 'INVALID_ARGUMENT' });
    }

    const collateralAmount = args.collateral_amount === undefined
      ? null
      : numberArg(args.collateral_amount, 'collateral_amount');

    let rows = await loadSmartnodes();
    if (status !== 'ALL') rows = rows.filter((row) => row.status === status);
    if (collateralAmount !== null) {
      rows = rows.filter((row) => Number(row.collateral.amount) === collateralAmount);
    }

    const total = rows.length;
    const items = rows.slice(offset, offset + limit);
    return {
      total,
      returned: items.length,
      offset,
      limit,
      truncated: offset + items.length < total,
      items
    };
  }

  async function getSmartnodesByCollateral(args) {
    const amount = numberArg(args.amount, 'amount');
    return getSmartnodes({
      collateral_amount: amount,
      status: 'ALL',
      offset: args.offset,
      limit: args.limit ?? 500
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
    get_smartnodes: getSmartnodes,
    get_smartnodes_by_collateral: getSmartnodesByCollateral,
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
