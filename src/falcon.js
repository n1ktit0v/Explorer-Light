import crypto from 'node:crypto';

// Strict Falcon-512 script template reported as nonstandard by the wallet:
// push16 <salt> OP_? push32 <commitment> ... final OP_1 check.
export const FALCON_SCRIPT_REGEX = /^10[0-9a-f]{32}7520[0-9a-f]{64}b9b3(75){5}51$/i;

export function falconEnabled(falcon) {
  return falcon != null && falcon.enabled === true;
}

export function isFalconScript(scriptHex) {
  return scriptHex != null && FALCON_SCRIPT_REGEX.test(scriptHex);
}

export function base58CheckEncode(version, payload) {
  const data = Buffer.concat([Buffer.from([version]), payload]);
  const checksum = crypto.createHash('sha256').update(crypto.createHash('sha256').update(data).digest()).digest().slice(0, 4);
  const full = Buffer.concat([data, checksum]);
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const digits = [0];

  for (const byte of full) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }

  let encoded = '';
  for (const byte of full) {
    if (byte === 0) encoded += '1';
    else break;
  }
  for (let i = digits.length - 1; i >= 0; i--) encoded += alphabet[digits[i]];
  return encoded;
}

export function base58CheckDecode(address) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const bytes = [0];

  for (const char of address) {
    const digit = alphabet.indexOf(char);
    if (digit === -1) return null;
    let carry = digit;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry = carry >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry = carry >> 8;
    }
  }

  let pad = 0;
  for (const char of address) {
    if (char === '1') pad++;
    else break;
  }

  const full = Buffer.concat([Buffer.alloc(pad), Buffer.from(bytes.reverse())]);
  if (full.length < 5) return null;

  const data = full.slice(0, -4);
  const checksum = crypto.createHash('sha256').update(crypto.createHash('sha256').update(data).digest()).digest().slice(0, 4);
  if (!checksum.equals(full.slice(-4))) return null;
  return { version: data[0], payload: data.slice(1) };
}

export function falconAddressVersion(falcon) {
  return falcon.testnet === true ? falcon.addressVersion.testnet : falcon.addressVersion.mainnet;
}

export function falconAddressFromScript(scriptHex, falcon) {
  const script = Buffer.from(scriptHex, 'hex');
  const hash160 = crypto.createHash('ripemd160').update(crypto.createHash('sha256').update(script).digest()).digest();
  return base58CheckEncode(falconAddressVersion(falcon), hash160);
}

// A falcon address carries the same 20-byte payload as its P2SH output; only the version byte differs.
export function falconAddressFromP2sh(address, falcon) {
  if (typeof address !== 'string') return address;
  const decoded = base58CheckDecode(address);
  if (decoded == null || decoded.payload.length !== 20) return address;
  return base58CheckEncode(falconAddressVersion(falcon), decoded.payload);
}

export function reinterpretP2SHAsFalcon(scriptPubKey, falcon) {
  return falconEnabled(falcon) && falcon.reinterpretP2sh === true && scriptPubKey?.type === 'scripthash';
}

export function mapP2SHToFalcon(scriptPubKey, addressList, falcon) {
  if (reinterpretP2SHAsFalcon(scriptPubKey, falcon) && addressList != null) {
    return addressList.map((address) =>
      Array.isArray(address) ? address.map((item) => falconAddressFromP2sh(item, falcon)) : falconAddressFromP2sh(address, falcon));
  }
  return addressList;
}

// Resolve the display addresses of a scriptPubKey, deriving falcon addresses for bare
// falcon scripts and reinterpreting P2SH payloads when the chain enables it.
export function scriptAddresses(scriptPubKey, falcon) {
  const addresses = scriptPubKey?.addresses || (scriptPubKey?.address ? [scriptPubKey.address] : []);
  if (!falconEnabled(falcon) || !scriptPubKey) return addresses;
  if (isFalconScript(scriptPubKey.hex)) return [falconAddressFromScript(scriptPubKey.hex, falcon)];
  return mapP2SHToFalcon(scriptPubKey, addresses, falcon);
}

// Rewrite vout scriptPubKey addresses in place so API consumers see falcon addresses.
export function normalizeTransactionAddresses(tx, falcon) {
  if (!falconEnabled(falcon) || !tx || !Array.isArray(tx.vout)) return tx;
  for (const output of tx.vout) {
    const script = output?.scriptPubKey;
    if (!script) continue;
    const addresses = scriptAddresses(script, falcon);
    if (addresses.length) {
      script.addresses = addresses;
      delete script.address;
    }
  }
  return tx;
}
