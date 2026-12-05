import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base58CheckDecode,
  base58CheckEncode,
  falconAddressFromP2sh,
  falconAddressFromScript,
  isFalconScript,
  mapP2SHToFalcon,
  normalizeTransactionAddresses,
  reinterpretP2SHAsFalcon,
  scriptAddresses
} from '../src/falcon.js';

const FALCON_SCRIPT_HEX = '10000102030405060708090a0b0c0d0e0f7520000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fb9b3757575757551';
const P2PKH_SCRIPT_HEX = '76a914000102030405060708090a0b0c0d0e0f101112131415161788ac';
const mainnetFalcon = { enabled: true, testnet: false, reinterpretP2sh: false, addressVersion: { mainnet: 95, testnet: 127 } };
const testnetFalcon = { ...mainnetFalcon, testnet: true };
const disabledFalcon = { ...mainnetFalcon, enabled: false };

test('isFalconScript detects only the strict falcon script template', () => {
  assert.equal(isFalconScript(FALCON_SCRIPT_HEX), true);
  assert.equal(isFalconScript(FALCON_SCRIPT_HEX.toUpperCase()), true);
  assert.equal(isFalconScript(P2PKH_SCRIPT_HEX), false);
  assert.equal(isFalconScript(null), false);
  assert.equal(isFalconScript(undefined), false);
});

test('falconAddressFromScript derives the mainnet falcon address from a strict falcon script', () => {
  assert.equal(falconAddressFromScript(FALCON_SCRIPT_HEX, mainnetFalcon), 'fRfbpt3HTqKuxeqUUYXtG47VYhg15VQz4k');
});

test('falcon address version byte follows the testnet flag', () => {
  const mainnetAddress = falconAddressFromScript(FALCON_SCRIPT_HEX, mainnetFalcon);
  const testnetAddress = falconAddressFromScript(FALCON_SCRIPT_HEX, testnetFalcon);
  assert.equal(base58CheckDecode(mainnetAddress).version, 95);
  assert.equal(base58CheckDecode(testnetAddress).version, 127);
  assert.ok(base58CheckDecode(testnetAddress).payload.equals(base58CheckDecode(mainnetAddress).payload));
});

test('falconAddressFromP2sh re-encodes the same 20-byte payload with the falcon version', () => {
  assert.equal(falconAddressFromP2sh('93m5uCYPXxJzgdrHZ5NoHw69gmtP8J8HoU', mainnetFalcon), 'fE7KkLtznV4i29JnPYMhfLW9tcD8PwmALm');
  assert.equal(falconAddressFromP2sh('not-an-address', mainnetFalcon), 'not-an-address');
  assert.equal(falconAddressFromP2sh(42, mainnetFalcon), 42);
});

test('base58check round-trips version and payload', () => {
  const payload = Buffer.from('000102030405060708090a0b0c0d0e0f10111213', 'hex');
  const decoded = base58CheckDecode(base58CheckEncode(95, payload));
  assert.equal(decoded.version, 95);
  assert.ok(decoded.payload.equals(payload));
  assert.equal(base58CheckDecode(base58CheckEncode(95, payload) + 'x'), null);
});

test('scriptAddresses derives an address for bare falcon scripts only when enabled', () => {
  const script = { type: 'nonstandard', hex: FALCON_SCRIPT_HEX };
  assert.deepEqual(scriptAddresses(script, mainnetFalcon), ['fRfbpt3HTqKuxeqUUYXtG47VYhg15VQz4k']);
  assert.deepEqual(scriptAddresses(script, disabledFalcon), []);
  assert.deepEqual(scriptAddresses({ type: 'pubkeyhash', address: 'address' }, disabledFalcon), ['address']);
  assert.deepEqual(scriptAddresses({ type: 'pubkeyhash', address: 'address' }, mainnetFalcon), ['address']);
});

test('P2SH addresses are reinterpreted as falcon only when enabled and allowed', () => {
  const script = { type: 'scripthash', addresses: ['93m5uCYPXxJzgdrHZ5NoHw69gmtP8J8HoU'] };
  const reinterpreting = { ...mainnetFalcon, reinterpretP2sh: true };
  assert.equal(reinterpretP2SHAsFalcon(script, reinterpreting), true);
  assert.deepEqual(mapP2SHToFalcon(script, script.addresses, reinterpreting), ['fE7KkLtznV4i29JnPYMhfLW9tcD8PwmALm']);
  assert.deepEqual(scriptAddresses(script, reinterpreting), ['fE7KkLtznV4i29JnPYMhfLW9tcD8PwmALm']);
  assert.deepEqual(scriptAddresses(script, mainnetFalcon), ['93m5uCYPXxJzgdrHZ5NoHw69gmtP8J8HoU']);
  assert.deepEqual(scriptAddresses(script, disabledFalcon), ['93m5uCYPXxJzgdrHZ5NoHw69gmtP8J8HoU']);
  assert.equal(reinterpretP2SHAsFalcon({ type: 'pubkeyhash' }, reinterpreting), false);
});

test('normalizeTransactionAddresses rewrites vout addresses and leaves other data intact', () => {
  const tx = { txid: 'tx', vout: [
    { n: 0, value: 1, scriptPubKey: { type: 'nonstandard', hex: FALCON_SCRIPT_HEX } },
    { n: 1, value: 2, scriptPubKey: { type: 'pubkeyhash', address: 'address' } }
  ] };
  const normalized = normalizeTransactionAddresses(tx, mainnetFalcon);
  assert.deepEqual(normalized.vout[0].scriptPubKey.addresses, ['fRfbpt3HTqKuxeqUUYXtG47VYhg15VQz4k']);
  assert.equal(normalized.vout[0].scriptPubKey.address, undefined);
  assert.deepEqual(normalized.vout[1].scriptPubKey.addresses, ['address']);
  const untouched = normalizeTransactionAddresses({ vout: [{ scriptPubKey: { type: 'nonstandard', hex: FALCON_SCRIPT_HEX } }] }, disabledFalcon);
  assert.equal(untouched.vout[0].scriptPubKey.addresses, undefined);
});
