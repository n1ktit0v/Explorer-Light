# 42-coin / Falcon-512 address support

Explorer-Light can explore a 42-coin wallet and render its post-quantum
Falcon-512 outputs as first-class addresses, mirroring the support added in
`The-42-coin-Endeavor`/`n1ktit0v` but-x `vibe/42-coin-falcon-924be0`.

## How it works

- A strict Falcon-512 script (`10 <16-byte salt> 75 20 <32-byte commitment> b9 b3 75 75 75 75 51`)
  is reported by the wallet as `nonstandard` with no address. `src/falcon.js`
  detects the script (`isFalconScript`) and derives the falcon address as
  `base58check(version, hash160(script))` (`falconAddressFromScript`).
- A falcon address carries the same 20-byte payload as its P2SH output, only the
  version byte differs. When `FALCON_REINTERPRET_P2SH=true`, P2SH (`scripthash`)
  addresses are re-encoded locally with the falcon version byte
  (`falconAddressFromP2sh`, `mapP2SHToFalcon`).
- Address resolution flows through `scriptAddresses` in `src/falcon.js`, used by
  `src/chain-tools.js` (`outputDestinations`) and `src/address-activity.js`, and
  `normalizeTransactionAddresses` rewrites vout addresses in `/api/tx/...` and
  `/api/block/...?transactions=1` responses, so the UI needs no changes.

## Configuration (`.env`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `FALCON_ENABLED` | `false` | Enable falcon script/address support |
| `FALCON_TESTNET` | `false` | Encode falcon addresses with the testnet version byte |
| `FALCON_REINTERPRET_P2SH` | `false` | Relabel P2SH outputs as falcon addresses |
| `FALCON_ADDRESS_VERSION_MAINNET` | `95` | Base58 version byte for mainnet falcon addresses |
| `FALCON_ADDRESS_VERSION_TESTNET` | `127` | Base58 version byte for testnet falcon addresses |

To explore a 42-coin wallet, also point the RPC settings at it (the 42-coin
wallet RPC default port is `2121`): `RPC_PORT=2121` plus matching
`RPC_USER`/`RPC_PASSWORD` or `RPC_COOKIE_FILE`, and set `FALCON_ENABLED=true`.

Note: enabling falcon after data was already viewed requires the affected
transactions to be re-read from Core; the explorer is database-free, so simply
reload the pages.
