# 42-coin Explorer Light

A deliberately small, **RPC-first** block explorer and read-only AI data gateway for 42-coin (42).

Explorer Light treats 42-coin Core and the blockchain as the source of truth. It talks directly to \`42d\` over JSON-RPC and does **not** require MongoDB, PostgreSQL, MySQL, SQLite, Redis, Express, React, or runtime npm packages.

## Design goals

- Zero explorer database.
- Zero runtime npm dependencies.
- Blocks and transactions come directly from 42-coin Core.
- Responsive desktop/mobile explorer UI.
- Small in-memory cache for live data only.
- Versioned, machine-readable AI tool API.
- No arbitrary RPC proxy.
- No wallet access, private keys, signing, transaction creation, broadcasting, or shell execution.
- Use native 42-coin Core indexes instead of duplicating blockchain data in an explorer database.

## Requirements

- Node.js 18.18+; Node 24 is used by CI.
- A synced 42-coin Core node with JSON-RPC enabled.
- 42-coin mainnet RPC defaults to port \`2121\`.

### Recommended Core configuration

For the full explorer/AI feature set:

\`\`\`ini
server=1
addressindex=1
spentindex=1
timestampindex=1
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
\`\`\`

These are **42-coin Core indexes**, not Explorer Light databases.

- \`addressindex=1\` supports address balance, transaction IDs, UTXOs, and deltas.

Changing index settings on an existing node can require a Core reindex.

If Explorer Light runs as the same OS user as \`42d\`, it automatically tries the RPC cookie at \`~/.42coin/.cookie\`. Otherwise configure an RPC user/password in \`.env\`.

## Bot and scraper protection

Explorer-Light ships with `scripts/install-nginx-bot-guard.sh` for existing deployments. The guard mirrors the production GeoWeedo approach while accounting for Explorer-Light's heavier IPFS preview endpoint:

- GPTBot: HTTP 403.
- Automated JSON requests disguised as browser navigation on `/api/v1/status`, `/api/block/*`, and `/api/tx/*`: HTTP 429 when `Accept` is exactly `application/json` and `Sec-Fetch-Site`/`Mode`/`Dest` are `none`/`navigate`/`document`. Explorer enforces this before RPC and nginx mirrors the rule. HTML navigations, the same-origin frontend, legacy APIs, and ordinary API clients do not match it. Set `JSON_NAVIGATION_GUARD_ENABLED=false` to disable the application-level check.
- OAI-SearchBot, Googlebot, Bingbot: permitted and subject to normal client limits.
- Obvious crawlers/scrapers: 1 request/second per IP, burst 5.
- All normal clients: 10 requests/second per IP, burst 40.
- Legacy read-only explorer compatibility calls (`/api/getblockcount`, `getdifficulty`, `getnetworkhashps`, `getconnectioncount`, `getmininginfo`, `getblockchaininfo`, `getblockhash`, `getblock`, `getrawtransaction`, `getmasternodecount`) use a dedicated 25 requests/second lane with burst 150 so public indexers and mining-stat services can poll the same API surface as the legacy explorer.
- All clients: maximum 20 concurrent requests per IP.
- `/api/ipfs-preview/`: 2 requests/second, burst 4, maximum 4 concurrent requests per IP.
- Repeated nginx rate-limit violations can trigger a one-hour Fail2ban ban after 30 logged violations within 10 minutes.
- `robots.txt` disallows GPTBot and generic API crawling while allowing the public Explorer pages.

The installer script backs up the active nginx site, validates changes with `nginx -t`, and restores the previous configuration automatically if validation or reload fails.

## Fresh-server installer

The complete hardened install is one generic command:

```bash
curl -fsSL https://raw.githubusercontent.com/The-42-coin-Endeavor/Explorer-Light/feature/rpc-first-test-build/install.sh | sudo bash
```

The wrapper prompts for the public explorer hostname, for example:

```text
[Explorer-Light] Enter the public explorer domain (example: explorer.example.org): explorer.example.org
```

Enter only the hostname — no `http://`, `https://`, path, or port. The default one-click flow enables Let's Encrypt HTTPS automatically and uses the default `exploreradmin` sudo/build account. For unattended installs, set `EXPLORER_DOMAIN=explorer.example.org` or pass `--domain explorer.example.org`.

The default installation performs the **entire explorer-node bootstrap and host hardening**:

- Creates a dedicated sudo/build administrator named `exploreradmin` by default; override it with `--admin-user NAME`.
- Copies the invoking user's authorized SSH keys, or root's authorized keys when run directly as root.
- Uses that non-root administrator for source builds and Explorer validation.
- Enables UFW with inbound deny-by-default.
- Opens only SSH, HTTP, HTTPS, and 42-coin mainnet P2P `15420/tcp`; Core RPC `2121` is never opened publicly.
- Enables Fail2ban SSH protection.
- Adds an nginx bot guard: GPTBot is denied, obvious scrapers are throttled to 1 req/s per IP with burst 5, normal clients to 10 req/s with burst 40, and each IP is capped at 20 concurrent requests.
- Gives the legacy read-only `/api/get*` compatibility surface a separate 25 req/s, burst-150 lane for MiningPoolStats-style polling and block scans.
- Applies a tighter IPFS-preview guard of 2 req/s with burst 4 and 4 concurrent preview requests per IP.
- Keeps OAI-SearchBot, Googlebot, and Bingbot out of the scraper-specific throttle while they remain subject to the normal per-IP limits.
- Adds a Fail2ban jail for repeated nginx rate-limit violations.
- Enables unattended security upgrades.
- Applies conservative kernel/network sysctl hardening.
- If SSH key migration is verified, disables root SSH login, password login, keyboard-interactive login, and restricts SSH access to the new administrator.
- If no usable authorized key is found, SSH login policy is deliberately left unchanged to avoid locking the operator out.
- Downloads the latest matching official 42-coin Core Linux release for Ubuntu 22.04, 24.04, or 26.04. If no matching binary exists, it falls back to a headless source build.
- Creates the dedicated `core42` Core service user and `explorer-light` web service user.
- Generates localhost-only Core RPC credentials.
- Writes Core configuration to `/home/core42/.42coin/42.conf`.
- Enables `addressindex=1`, `spentindex=1`, and `timestampindex=1`.
- Discovers the latest release from `The-42-coin-Endeavor/YERB-Bootstrap`.
- Downloads `bootstrap-index.zip` and `powcache.dat`.
- Verifies both files against the SHA-256 digests published by GitHub Releases.
- Extracts the indexed blockchain snapshot into `/home/core42/.42coin` **before Core starts**.
- Starts Core, waits for RPC, and then waits for the 42-coin blockchain to catch up before bringing the explorer online. The default synchronization window is up to 3 hours, with progress reports while Core loads/catches up.
- Only after Core is synchronized does it clone Explorer Light to `/opt/42-coin-explorer-light`.
- Writes the matching RPC host, port, username, and generated password to `/opt/42-coin-explorer-light/.env`.
- Runs `npm test` and `npm run check` as the non-root build administrator, then locks the deployed tree down for the service account.
- Installs and starts the Explorer Light systemd service.
- Uses systemd `StateDirectory=42-coin-explorer-light` for a small writable rolling market-history file while keeping the deployed application tree read-only.
- Configures nginx as the only public HTTP entry point.
- Requests a Let's Encrypt certificate by default when the generic one-click wrapper is used with a public domain.

The new administrator account is created as **SSH-key-only** with passwordless sudo so the installer never needs to create, print, or persist a reusable administrator password.

For a custom administrator name:

```bash
sudo /tmp/install-fresh-server.sh \
  --domain explorer.example.org \
  --admin-user exploreradmin
```

For a direct full-installer HTTPS run once DNS for `explorer.example.org` resolves to the server:

```bash
sudo /tmp/install-fresh-server.sh \
  --domain explorer.example.org \
  --https \
  --email admin@example.org
```

Useful installer options:

```text
--domain NAME
--https
--email ADDRESS
--admin-user NAME
--branch REF
--core-ref REF
--source-build
--skip-bootstrap
--keep-downloads
--jobs N
```

## Run the test build

\`\`\`bash
git clone https://github.com/The-42-coin-Endeavor/Explorer-Light.git
cd Explorer-Light
git checkout feature/rpc-first-test-build

cp .env.example .env

node --version
npm test
npm run check
npm start
\`\`\`

Open:

\`\`\`text
http://127.0.0.1:3001
\`\`\`

Check Core connectivity:

\`\`\`bash
curl -s http://127.0.0.1:3001/api/health
\`\`\`

Expected shape:

\`\`\`json
{"ok":true,"rpc":true,"height":1234567}
\`\`\`

## Explorer API

The browser never receives 42-coin RPC credentials. Explorer Light exposes a small read-only API:

- \`GET /api/health\`
- \`GET /api/status\`
- \`GET /api/blocks?limit=12\`
- \`GET /api/block/:height-or-hash\`
- \`GET /api/tx/:txid\`
- \`GET /api/search?q=...\`

Transactions opened from a known block do not require \`txindex\`; Explorer Light reads the full transaction from that block. Arbitrary historical TXID lookup is best served with \`txindex=1\`.

## AI gateway

Explorer Light is prepared as the public read-only data boundary for 42-coin AI implementations.

Discovery:

\`\`\`text
GET /.well-known/42-coin-ai.json
\`\`\`

Status:

\`\`\`text
GET /api/ai/v1/status
GET /ext/ai/status
\`\`\`

Tool definitions:

\`\`\`text
GET /api/ai/v1/tools
\`\`\`

Tool invocation:

\`\`\`text
POST /api/ai/v1/query
POST /ext/ai/query
\`\`\`

Current tools:

- \`get_network_summary\`
- \`get_recent_blocks\`
- \`get_block\`
- \`get_transaction\`
- \`get_address\`
- \`get_supply\`
- \`get_emission\`
- \`get_market_price\`

The AI gateway contains no LLM dependency. An external AI or agent chooses among the published tools; Explorer Light executes only the fixed read-only allowlist.

Earlier 42-coin AI prototypes can migrate through the compatibility aliases under \`/ext/ai/*\`.

See [docs/AI_GATEWAY.md](docs/AI_GATEWAY.md) for schemas, examples, security boundaries, Core index requirements, and future MCP/agent integration points.

## AI configuration

\`\`\`ini
AI_API_ENABLED=true
AI_MAX_BODY_BYTES=32768

# Optional trusted read-only JSON market source:
# AI_MARKET_PRICE_URL=https://example.org/42-price.json
\`\`\`

Market-price retrieval remains disabled until a source is explicitly configured.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| \`HOST\` | \`127.0.0.1\` | Explorer bind address |
| \`PORT\` | \`3001\` | Explorer HTTP port |
| \`TRUSTED_PROXY_IPS\` | \`127.0.0.1,::1\` | Trusted reverse proxies allowed to provide X-Real-IP for API request logs; CIDR ranges are supported |
| \`CLOUDFLARE_CIDRS\` | Official Cloudflare ranges | Trusted Cloudflare networks allowed to provide CF-Connecting-IP; override with ranges from https://www.cloudflare.com/ips/ |
| \`GOOGLEBOT_CIDRS\` | \`src/googlebot-cidrs.txt\` (317 ranges, 2026-12-29) | Optional comma-separated override for the googlebot log tag; source: https://developers.google.com/static/search/apis/ipranges/googlebot.json |
| \`JSON_NAVIGATION_GUARD_ENABLED\` | \`true\` | Return 429 for the precise automated JSON-navigation API signature before RPC; independent of diagnostics |
| \`DIAGNOSTICS_ENABLED\` | \`true\` | Enable extended request logs and bounded in-memory aggregation; `false` restores the legacy log format |
| \`DIAGNOSTICS_SUMMARY_MS\` | \`300000\` | Interval between diagnostic JSON summaries |
| \`RPC_PROTOCOL\` | \`http\` | 42-coin RPC protocol |
| \`RPC_HOST\` | \`127.0.0.1\` | 42-coin RPC host |
| \`RPC_PORT\` | \`2121\` | 42-coin mainnet RPC port |
| \`RPC_USER\` | empty | Optional RPC username |
| \`RPC_PASSWORD\` | empty | Optional RPC password |
| \`RPC_COOKIE_FILE\` | \`~/.42coin/.cookie\` | Cookie-auth path |
| \`RPC_TIMEOUT_MS\` | \`30000\` | RPC execution timeout after a slot is acquired |
| \`RPC_QUEUE_TIMEOUT_MS\` | \`30000\` | Maximum wait for an RPC slot; expiration returns 503 RPC_BUSY |
| \`RPC_MAX_CONCURRENT\` | \`8\` | Maximum concurrent Core RPC requests per Explorer process |
| \`RPC_MAX_QUEUE\` | \`64\` | Maximum queued Core RPC requests; overflow returns 503 RPC_BUSY |
| \`RECENT_BLOCKS\` | \`12\` | Blocks shown on home page |
| \`CACHE_MS\` | \`5000\` | In-memory live-data cache |
| \`IPFS_PREVIEW_GATEWAYS\` | \`https://ipfs.io,https://ipfs.filebase.io,https://gateway.pinata.cloud\` | Sequential public gateway fallback pool for same-origin IPFS image previews |
| \`MARKETS_ENABLED\` | \`true\` | Enable external exchange market feeds |
| \`ADDRESS_INDEX_API_ENABLED\` | \`true\` | Fall back to the public eIquidus address index (eiquidus.42-coin.org) when Core has no addressindex |
| \`ADDRESS_INDEX_API_BASE\` | \`https://eiquidus.42-coin.org\` | External eIquidus explorer base used for address balance/history fallback |
| \`ADDRESS_SCAN_ENABLED\` | \`true\` | Enable public scantxoutset fallbacks on an isolated single-worker RPC client; set false to disable scans |
| \`ADDRESS_SCAN_RPC_PROTOCOL\` | Main RPC protocol | Optional dedicated scan RPC protocol |
| \`ADDRESS_SCAN_RPC_HOST\` | Main RPC host | Dedicated scan RPC host; required together with the port when configuring a separate endpoint |
| \`ADDRESS_SCAN_RPC_PORT\` | Main RPC port | Dedicated scan RPC port; required together with the host when configuring a separate endpoint |
| \`ADDRESS_SCAN_RPC_USER\` | Main RPC username | Optional scan RPC username; set together with the scan password |
| \`ADDRESS_SCAN_RPC_PASSWORD\` | Main RPC password | Optional scan RPC password; set together with the scan username |
| \`ADDRESS_SCAN_RPC_COOKIE_FILE\` | Main RPC cookie path | Optional scan RPC cookie path; overrides inherited scan username/password authentication |
| \`ADDRESS_SCAN_MAX_QUEUE\` | \`32\` | Maximum scans waiting for the isolated worker; overflow fails fast with RPC_BUSY |
| \`ADDRESS_SCAN_QUEUE_TIMEOUT_MS\` | \`180000\` | Maximum time a scan may wait for the isolated worker |
| \`ADDRESS_SCAN_CACHE_MS\` | \`300000\` | Cache lifetime for successful address and P2PK UTXO scan results |
| \`NOFINEX_API_BASE\` | \`https://www.nofinex.com\` | NoFinex public API base (42/USDT, 42/BTC) |
| \`ALTQUICK_API_BASE\` | \`https://altquick.com\` | AltQuick public API base (42/BTC) |
| \`DEXSCREENER_API_BASE\` | \`https://api.dexscreener.com\` | DexScreener public API base (PancakeSwap BSC 42/WBNB, 42/BTCB; also the BTC/USDT rate fallback via pair search) |
| \`RAYDIUM_API_BASE\` | \`https://api-v3.raydium.io\` | Raydium public API v3 base (Solana 42/WSOL pool) |
| \`XBTS_API_BASE\` | \`https://api.xbts.io\` | XBTS DEX public API base (XBTSX.42/XBTSX.BTC) |
| \`COINGECKO_API_BASE\` | \`https://api.coingecko.com/api/v3\` | CoinGecko base for the BTC/USDT conversion rate (free tier needs a key; falls back to DexScreener, then to the rate implied by the live 42 pairs) |
| \`MARKETS_CACHE_MS\` | \`30000\` | External market response cache |
| \`MARKETS_TIMEOUT_MS\` | \`10000\` | External market request timeout |
| \`MARKETS_HISTORY_FILE\` | \`/var/lib/42-explorer/market-history.json\` on hardened installs | Rolling market snapshot file |
| \`MARKETS_HISTORY_SNAPSHOT_MS\` | \`3600000\` | Rolling market snapshot interval |
| \`MARKETS_HISTORY_RETENTION_DAYS\` | \`30\` | Rolling market history retention |
| \`AI_API_ENABLED\` | \`true\` | Enable read-only AI endpoints |
| \`AI_MAX_BODY_BYTES\` | \`32768\` | AI query body limit |
| \`AI_MARKET_PRICE_URL\` | empty | Optional trusted JSON market endpoint |

Explicit RPC credentials override cookie authentication. `ADDRESS_SCAN_RPC_*` settings apply only to the isolated UTXO scan client; light RPC requests continue to use `RPC_*`. Without scan overrides, the scan client inherits the main endpoint and authentication. Configure the scan host and port together, and use either a complete scan username/password pair or a scan cookie file to override inherited authentication.

### Client IP request logs

API and AI request logs start with an ISO 8601 response timestamp and include the client IP and response status. With **Cloudflare → Explorer**, the logger accepts `CF-Connecting-IP` only when the socket address matches `CLOUDFLARE_CIDRS`. The default ranges are the official Cloudflare networks; update the override from https://www.cloudflare.com/ips/ when Cloudflare changes them. Restrict the Explorer port to these ranges so visitors cannot bypass Cloudflare or spoof the header.

When present, request logs append `ua`, `accept`, `sec-fetch-site`, `sec-fetch-mode`, `sec-fetch-dest`, and `ref` fields. With `DIAGNOSTICS_ENABLED=true`, `ua` preserves the original User-Agent without compacting it. Values are JSON-escaped and limited to 512, 256, 64, 64, 64, and 1024 characters respectively; missing headers are omitted. Cookies and Authorization headers are never logged.

Every `DIAGNOSTICS_SUMMARY_MS` (five minutes by default), Explorer writes an `HTTP diagnostics {…}` JSON line with the window, total requests, dropped requests, top 10 original User-Agents, and top 10 networks. IPv4 addresses are grouped by `/24`, IPv6 by `/64`. Each dimension holds at most 10,000 keys; excess new keys are excluded and reported through `droppedRequests`. Aggregation covers completed API/AI requests only, resets after every summary, has no public endpoint, and never blocks traffic. `DIAGNOSTICS_ENABLED=false` disables aggregation and restores the pre-diagnostics per-request format: no ISO timestamp or additional header fields, only the legacy compacted `ua` and `ref` metadata.

For load comparison, Explorer independently writes `HTTP load diagnostics {…}` on the same interval when HTTP or RPC activity occurred. `httpTotal` and `httpRps` count every HTTP request received by Explorer at handler entry, including static files, malformed URLs, and guard-rejected `429` requests; requests stopped before Explorer by nginx or Cloudflare are not visible. `rpcTotal` and `rpcRps` count actual Core RPC POST attempts, including retries and background activity, while `rpcMethodTotal` and `rpcMethodRps` count individual JSON-RPC methods and therefore count each batch entry separately. `rpcMainTotal`/`rpcMainRps` and `rpcScanTotal`/`rpcScanRps` split POST attempts between the main and dedicated scan clients, with corresponding method totals and rates. Requests rejected by the local queue before `fetch` are excluded. Each summary covers the actual interval between snapshots (`windowStart`, `windowEnd`, and `elapsedMs`) and resets its counters afterward. This separate summary leaves the legacy `HTTP diagnostics` format unchanged; `DIAGNOSTICS_ENABLED=false` disables both summaries.

`rpcBreakdown` contains up to 50 entries sorted by method count. Every entry identifies `client`, `method`, `source`, and `route`, with `requests`, `methods`, `requestRps`, and `methodRps`. HTTP calls use `source: "http"` and a normalized route; dynamic identifiers become `:id`, query strings are removed, and RPC parameters are never logged. Async work started by an HTTP request inherits its route. Work started outside a request uses `source: "background"` and `route: "internal"`. For a batch, each distinct method receives one breakdown request and its actual occurrence count in `methods`; consequently, the sum of breakdown `requests` can exceed `rpcTotal`. At most 1,000 method/source/route keys are retained per window. Method occurrences beyond that bound are counted in `rpcBreakdownDropped`, while all aggregate counters remain intact.

Scan-queue diagnostics are local to the dedicated scan client. `rpcScanQueueDepth` is the point-in-time queue depth at the snapshot, and `rpcScanQueueDepthMax` is the maximum observed during the window, including the snapshot depth. `rpcScanQueueWaitAvgMs`, `rpcScanQueueWaitMaxMs`, and `rpcScanQueueWaitSamples` describe queued acquisitions and queued rejections completed during the window; immediate acquisitions do not add wait samples. `rpcScanRejectedTotal` counts requests rejected by the local queue before `fetch`, split into `rpcScanQueueFullTotal`, `rpcScanQueueTimeoutTotal`, and `rpcScanRejectedOtherTotal`. These are not daemon-side RPC errors and remain excluded from `rpcScanTotal` and `rpcTotal`. A summary is emitted for scan-queue activity even when no HTTP request or RPC POST occurred.

Logs can also include the suffixes ` [googlebot]` and ` <<<[42 node]>>>`. The Googlebot tag uses the local official snapshot in `src/googlebot-cidrs.txt`; set `GOOGLEBOT_CIDRS` to a comma-separated override when the official ranges change. The `<<<[42 node]>>>` tag means that the IP has appeared in a Core peer snapshot since Explorer started. New addresses are added at startup and every 15 minutes, while old addresses remain in the in-memory log set until restart. This cumulative set is used only for log tags and does not change `/api/peers` or the network map. The tag does not prove the request protocol, and identifying peers does not issue `getpeerinfo` for individual HTTP requests.

With **Cloudflare → nginx → Explorer**, configure nginx `real_ip_header CF-Connecting-IP` and `set_real_ip_from` for the Cloudflare ranges. nginx can then pass the restored address through `X-Real-IP`; only addresses in `TRUSTED_PROXY_IPS` are allowed to supply that header.

## Architecture

\`\`\`text
Browser                        AI / agent / MCP adapter
  |                                      |
  +------------------+-------------------+
                     |
                     v
              Explorer Light
          UI + fixed read-only APIs
                     |
                     v
          42-coin Core JSON-RPC :2121
                     |
           +---------+---------+
           |         |         |
       blockchain txindex addressindex
\`\`\`

Explorer Light database usage: **none**.

## Production notes

The included \`deploy/\` examples provide a local systemd service and nginx reverse proxy.

- Keep Explorer Light bound to \`127.0.0.1\` when nginx is on the same server.
- When Cloudflare connects directly, restrict the Explorer port to the official Cloudflare CIDRs.
- Keep 42-coin RPC bound to localhost.
- Do not expose RPC ports publicly, including \`2121\` and any dedicated scan RPC port.
- Put HTTPS and any public rate limiting in front of Explorer Light at nginx.
- Do not add RPC credentials to frontend JavaScript.

## Test checklist

1. \`/api/health\` reports the current block height.
2. Home page shows current height, difficulty, peer count, mempool count, and recent blocks.
3. Block and transaction pages resolve against the live 42-coin node.
4. \`/.well-known/42-coin-ai.json\` returns the AI manifest.
6. \`/api/ai/status\` reports a synced, read-only gateway.
7. \`get_network_summary\` returns live Core data.
8. \`get_emission\` returns the Core block subsidy.
10. With \`addressindex=1\`, \`get_address\` returns address history without an Explorer database.
12. Unknown AI tool names such as \`sendrawtransaction\` are rejected.
13. Stop \`42d\` and confirm the explorer reports RPC unavailable without crashing.

## Next AI layers

Explorer Light should remain the read-only data gateway.

Future layers can be separate services:

- MCP adapter over the published tool schemas.
- AI anomaly detection and chain analytics.
- Miner/pool telemetry tools.
- Agent public-key identity and signed messages.
- Explicitly authorized payment agents with strict wallet policy.

Signing keys and spending authority do **not** belong in Explorer Light.


## Public API

Explorer Light exposes a read-only public API backed directly by 42-coin Core and native indexes.

- Documentation: `/info`
- Versioned API index: `/api/v1`
- Recommended integrations: `/api/v1/...`
- Legacy compatibility: selected `/api/get...` and `/ext/...` routes from the older explorer
- CORS: public API responses allow `Access-Control-Allow-Origin: *`

Database-dependent legacy routes that cannot be reproduced faithfully without restoring a separate explorer database return HTTP 501 instead of fabricated data.



### Network map

- `/node-map` provides a global map of the peers currently connected to this Explorer-Light Core node through `getpeerinfo`, plus remembered offline peers for 12 hours.
- `/network` includes the same live and remembered offline peers in **Peers and versions**. Live snapshots refresh every 15 minutes; `/api/peers` remains a live-only compatibility endpoint.
- Node locations are approximate IP-geolocation results only; exact operator locations are not exposed.
- IP geolocation runs server-side, is cached, and is never requested directly from visitors' browsers.
- The public API is `/api/v1/network-map`.
- Explorer-Light remains database-free; the geolocation cache is ephemeral runtime cache rather than a blockchain/explorer database.

### Rich list

`/richlist` and `/api/v1/richlist` expose a top-100 richest-address snapshot.
A daily background job reads the patched local Core node's `getrichlist` RPC;
web requests never scan chainstate. No explorer database or new Core index is
required. See [docs/RICHLIST.md](docs/RICHLIST.md) for deployment and balance rules.


### Address history

Address pages show 40 transactions and 30 unspent outputs per page, with separate page navigation. Transaction dates and confirmations come from Core block headers; amounts are the exact net native 42 change for the address (including change and fees), not the transaction's gross output value. If an index or header lookup fails, unavailable details are labelled rather than inferred. Page contents follow the live confirmed chain and can shift when new transactions arrive.

### Additional lightweight chain tools

- `/network`: five-minute hashrate/difficulty samples retained for 30 days, plus current peer information and outbound-peer `addnode` commands. Samples start when deployed; missing periods are not backfilled. Set `NETWORK_HISTORY_FILE` to override the default alongside the market-history file.
- `/movement`: filters non-coinbase transactions in the last 100 blocks by total native output value. Totals include change and do not identify transfers between owners.
- Address QR codes are generated locally by the pinned `qrcode` package. Run `npm ci --omit=dev --ignore-scripts` after updating dependencies.
- Transaction fees are calculated only when every previous output resolves and input value is at least output value. Coinbase and unavailable previous outputs are explicitly labelled. Resolution is capped at 200 inputs with a bounded previous-output cache.

New API routes mirror these pages: `/api/network-history?days=7`, `/api/peers`, `/api/movement?minimum=1000`, `/api/qr/:address`.
