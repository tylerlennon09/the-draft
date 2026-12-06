# Live Pump.fun catalog (redesign Phase 1)

Status: **built and proven locally against live Pump.fun, Solana and DEX Screener on 2026-12-06. Not deployed, and nothing has been provisioned.** With `CATALOG_MODE` unset (as on Render today) the server behaves exactly as before: the catalog is off, `/api/catalog/*` answers 503, and rooms use the labeled sample pool.

Phase 2 (Draft Night, Home, Coins and Lineup redesign), Phase 3 (3D) and deployment are held for later passes.

**Decisions for you** (details below):
1. **Hosting** — about $20/month on Render, or about $69 with a paid Solana RPC. Nothing is provisioned yet.
2. **Mayhem-mode coins** (2B supply, roughly 1 launch in 5): they are currently *flagged and kept out of drafts*, because DEX Screener's FDV for them is half the real value. The alternative is to show FDV computed from the on-chain supply, labeled as ours.
3. **Art hosts** — about 1 coin in 5 has its metadata on a launch tool's own server. Allowlisting four of those hosts would recover most of the missing art.
4. **Board quality** — whether to add a liquidity or market-cap floor so boards are not mostly sub-$2K launches.

## What it does

A coin moves through five states, and only the last one can enter a draft:

| State | Meaning | Shown to players as |
|---|---|---|
| detected | An upstream said a coin was created (PumpPortal stream, the chain index, or a replay) | "Waiting for on-chain origin proof" |
| verified | We read the create (or migrate) transaction from Solana ourselves and it proves a Pump launch of this exact mint | "Price pending: no exact-mint DEX pair yet" |
| quoted | A DEX Screener quote for this exact base mint, under 5 minutes old, consistent with the on-chain supply | normal card |
| selectable | quoted, launched or graduated in the window, has an on-chain name, passes the name filter | draftable |
| frozen | copied into a room when the room starts; never changes afterwards | the card in that room |

Side states: **stale** (last quote older than 5 min), **flagged** (quote inconsistent with supply), **rejected** (the transaction does not prove a Pump launch). Stale, flagged and rejected coins can be browsed but never drafted.

## Architecture

```
PumpPortal WS (create + migrate) ─┐
Chain index poll (Pump mint      ─┼─> token_events (dedupe on signature) ─> tokens (pending)
  authority signatures, 15 s)    ─┘                                         │
                                         getTransaction (verify, 5 s) ──────┤ origin proof + supply + launch time
                                         DEX Screener /tokens/v1 (45 s) ────┤ quotes (append-only)
                                         art: DEX image, else metadata ─────┤ art + art_blobs (sha256)
                                                                            ▼
                         room start: buildRoomPool -> freezeRoomSnapshot (one transaction)
```

- **One worker, no browsers involved.** `worker.js` runs the loops (verify 5 s, chain 15 s, quotes 45 s, art 20 s, prune hourly); loops never overlap themselves. Locally `CATALOG_INLINE=1` runs it inside the web server.
- **Postgres** through `pg` when `DATABASE_URL` is set; otherwise PGlite (Postgres compiled to WASM, a dev dependency) in `data/catalog-pg`. Tests use in-memory PGlite. Schema: `src/catalog/schema.js` (idempotent, applied on boot).
- **Files:** `src/catalog/` — `solana.js` (base58/mint checks, RPC client, origin proof, supply), `feed.js` (PumpPortal stream, checkpoint, replay, chain poller), `dex.js` (quote normalization), `art.js` (safe image fetch), `catalog.js` (jobs, status, room pool, snapshots, health), `cards.js` (catalog row → room card), `service.js` (what the web server uses), `worker.js`, `page.js` (`/catalog` page).
- **Routes:** `/catalog` (operator page: every coin, its state and reason, sources, health), `/api/catalog/health`, `/api/catalog/coins`, `/api/catalog/coins/:mint/timeline`, `/art/:sha256` (cached image, immutable).

### Reused from MemeTeam

| MemeTeam (`feature/first-playable-preview`) | Here | Changed |
|---|---|---|
| `src/lib/mint.ts` base58 + exact mint check | `solana.js` `isMint` | same rule: case-sensitive base58 that decodes to 32 bytes |
| `src/lib/discovery.ts` `normalizeDexPairs` | `dex.js` `normalizeDexPairs` | exact base mint only; known quote tokens (SOL/USDC/USDT) only; deterministic pool (liquid ≥ $1,000 first, then liquidity, then pair address); market cap and FDV kept separately; exact decimals kept as strings; supply consistency check |
| `src/lib/imageProxy.ts` bounded proxy | `art.js` | fetched once and **cached** by sha256 instead of proxied per view; IPFS gateway failover; metadata-image fallback |
| featured-pool name filter | `catalog.js` `BLOCKED` | widened after the live run (see below) |

## How origin is proven

Never from the ticker or the `…pump` mint suffix (one verified graduate in the live run, `6E5fvv…ahhd`, does not end in `pump`).

- **Create:** the Pump program (`6EF8rr…F6P`) logged `Create`/`CreateV2`; a Pump instruction names this mint as account 0 and Pump's mint authority (`TSLvdd…okM`) as account 1; the token program initialized this exact mint in the same successful transaction. Name, symbol and metadata URI are decoded from that instruction, so the stream's own payload is never trusted for identity. Launch time is the transaction's block time.
- **Graduation:** the Pump program logged `Migrate`/`MigrateV2` with this mint among its accounts. For a graduate we never saw created, name, symbol, URI and supply come from its Token-2022 mint account (one `getAccountInfo`). Its launch age stays unknown rather than guessed from the pair.
- **Supply:** the sum of the create transaction's `mintTo` amounts for this mint (Pump revokes the mint authority in the same transaction). This matters: **Pump's mayhem-mode coins mint 2 billion tokens**, and DEX Screener still prices them as 1B, so its FDV is half the real value. Quotes are checked against the on-chain supply and flagged when they disagree by more than 5%.

## Live run, 2026-12-06 (real upstreams)

Local machine, public Solana RPC, PumpPortal's free stream and DEX Screener's public API; PGlite store. Run from 08:03 to 08:43 UTC, with ten deliberate restarts (each a hard kill). By the end: 719 coins, 716 verified, 566 selectable, 20 flagged, 3 rejected; median quote age 18 s. A batch with source links: [docs/qa/catalog-batch.md](qa/catalog-batch.md).

### A fresh coin, detected to selectable to a room

`Loneliness` (`Lone`), mint `C158hErkZxqsUYvEDaZqxSv6zJb7iz7gFahfFMXHpump`, first seen after a restart at 08:26:33:

| Step | Time (UTC) | After launch |
|---|---|---|
| Launched (block time of the create tx) | 08:27:36 | 0 s |
| Detected (chain index) and verified from the transaction | 08:27:51 | 15 s |
| Picture cached from the on-chain metadata image | 08:27:54 | 18 s |
| First DEX Screener quote, pair `53YCgb…P8J` (pumpfun curve) | 08:28:04 | 28 s |
| Seen selectable | 08:28:12 | 36 s |
| Frozen into new room `4OrPQ9jx` as edition `DN-4ORP-L07` | 08:28:38 | 62 s |

Independent checks made by a separate script, not by the catalog:

- **Price:** the room's frozen price `0.000002363` is quote 6814 from 08:28:04; DEX Screener's same pair read directly 34 s later said `0.000002177` (the market moved; the room keeps the price it froze at).
- **Picture:** the metadata URI decoded from the create instruction → its `image` → bytes fetched directly from Pump's IPFS gateway have sha256 `98ae202b…eff2`; the bytes served at `/art/98ae202b…` and the hash frozen on the room card are identical.
- Links: [DEX Screener](https://dexscreener.com/solana/53ycgbkje1s7e4czaiv7ictiusuqpttz52in3sgr6p8j) · [Pump.fun](https://pump.fun/coin/C158hErkZxqsUYvEDaZqxSv6zJb7iz7gFahfFMXHpump) · [Solscan token](https://solscan.io/token/C158hErkZxqsUYvEDaZqxSv6zJb7iz7gFahfFMXHpump) · [create tx](https://solscan.io/tx/2E8TUYicjtpEBrTQN7W7RVgKQZmJ6GQqtYd4YFyJmkb8q4Th8ZZZyP9qG7F6ti5pEE31BLPwqPr2uyLwWfK3CM1S)

An earlier coin, `34percent` (`34%`), went launch → selectable in about 55 s with the same price and picture checks passing.

Screenshots of a room started from the homepage (Play vs Bot) with live art, and a coin sheet with price, cap, age, Copy CA and source links: `docs/qa/catalog-board-360.png`, `catalog-sheet-360.png`, `catalog-board-desktop.png`, `catalog-sheet-desktop.png`. The operator page: `docs/qa/catalog-page-desktop.png`.

### A started room keeps its snapshot

Room A (`TNIl2VSq`) started at 08:08:23 with 20 live cards. Its full pool JSON was saved, then compared after three process restarts and 16 minutes of quote refreshes: **byte-identical**. Room B, started at 08:24:56, saw the changes: WIFMAS (in both rooms) was `0.000009368` in A and `0.00002465` in B, and its art was an error placeholder in A (before the gateway fix) and the cached picture in B. Each room's cards are also written to `room_snapshot_cards` with the exact `quote_id` and art hash, and snapshot quotes are exempt from pruning.

### Cross-check against other upstreams

| Coin | Mint | GeckoTerminal agrees on mint and symbol | Price vs GeckoTerminal | Note |
|---|---|---|---|---|
| BetOnBlak | `BWy9pC…Mpump` | yes | 0.3% apart | GeckoTerminal FDV is 2× ours: **2B supply on chain** (mayhem mode). Led to the supply check above. |
| wifmas | `3aSMwK…Lpump` | yes | 2.4% apart | 1B supply on chain; consistent |
| insane (graduate) | `6E5fvv…ahhd` | yes | 91% apart | GeckoTerminal's headline price came from the retired bonding-curve pool ($0 reserve); on the same PumpSwap pool we use, it read `0.0000159` vs DEX Screener `0.0000119` (provider lag). Our deterministic pool choice is the live one. |

Pump.fun's own coin API returned 404 for all three from this machine, so the chain (create transaction and mint account) is the identity source of record.

### Feed completeness

- PumpPortal's free stream connected in ~0.3 s and stayed up. Over a reconciled 9-minute window it delivered 37 creates; the Pump mint authority's on-chain signature list had 177 transactions (13 failed). 36 of PumpPortal's 37 were in the chain list. **PumpPortal delivered about one create in five.**
- That is why the worker also polls the mint authority's signatures every 15 s (`chain-creates` checkpoint). Over the whole run: 90 creates first seen from PumpPortal, 442 from the chain index, 13 from replays. About 19 verified creates a minute (~27k a day).
- DEX Screener had a pair for 35 of 37 creates within ~10 minutes; most get one within 15–45 s. It returned **no image** for fresh coins, so on-chain metadata is the main art source.

### Art

The first live minute showed 15 art errors. The causes were `ipfs.io` and `dweb.link` both answering HTTP 429 to us, and about one coin in five using a metadata host outside the allowlist (launch tools' own hosts). The fixes:

- IPFS links are tried on Pump's own gateway first (`pump.mypinata.cloud`, ~0.3 s), then `ipfs.io`, then the shared Pinata gateway (3–5 s).
- Errors retry with backoff (1, 2, 4, 8 min; five tries).
- An `/ipfs/<cid>` link on an unlisted gateway (for example filebase) is fetched from our gateways instead. The unlisted host is never contacted.
- Any other off-allowlist host is **rejected without being contacted**. The card shows an explicit "no art" placeholder, and the reason names the host. The coin stays playable, and a DEX image appearing later replaces the placeholder.

**Open decision: art coverage.** About 1 coin in 5 still has no art because its metadata lives on a launch tool's own server. In the latest 300 coins those hosts were `meta.uxento.io` (26), `j7m.io` (21), `m.rapidlaunch.io` (4), an Axiom DigitalOcean Spaces bucket (4), `meta.launchghost.app`, `turbo-gateway.com` and `tmpfiles.org`. Adding the first four to the allowlist would recover most of that. The DNS, redirect, size and type checks would still apply. It is left off pending your call. Also for Phase 2: coin art is whatever the creator uploaded, including crude caricatures of real public figures. A report/hide control for art belongs in the Coins screen.

Safety rules: https only, an allowlisted host, DNS must resolve to public addresses only, no redirects, magic-byte check (png/jpeg/webp/gif; svg and html refused), 3 MB cap. Images are stored by sha256 and served same-origin with `nosniff` and a locked CSP.

### Problems the live run found, and what changed

| Found | Change |
|---|---|
| Public RPC returned "Too many requests for a specific RPC call" as a JSON error, not HTTP 429 | treated as a rate limit (backoff), not a hard failure |
| Mayhem-mode coins have 2B supply; DEX caps assume 1B | supply read from the chain; mismatches flagged, not drafted |
| Room A had three KITTYLICK copycats and two AURA | one card per ticker per room (largest cap kept) |
| A slur and a vulgar ticker reached room A | name filter widened (tested against ordinary words like "peacock" and "spicy") |
| Graduates seen only at migration had no name and showed as "COIN" | name, symbol, URI and supply read from the mint account; nameless coins are not selectable |
| Prices like `$5.70e-9` | shown as `$0.0₈570` (subscript = number of zeros) |
| Health showed only the last success, not the reason for a failure | `health.failing` names the failing job and its error |
| The newest-300 hot set let older coins in the 24 h window go stale | hot set split between the newest launches and the largest known caps |
| `/catalog` counted selectable coins from its 300-row listing | uses the health count |

## Failure drills (live)

### Process restart

Each restart (the server was killed without a graceful stop, ten times) came back in ~6 s with the catalog, checkpoints and room snapshots intact. On reconnect the stream replays creates since the saved cursor from the chain and records a `feed_gaps` row. Example after the first restart: a 50 s gap, 6 creates replayed, status **partial** with the reason "Too many requests" (public RPC). The chain poller then filled the rest from its own cursor. Migrations during a gap are not replayed (noted on every gap row); the next quote cycle still prices any graduate we already know.

### Quote provider down

The server was restarted with `DEX_BASE_URL` pointing at an unreachable host, using the real 5-minute cutoff. Health was sampled every 30 s (`data/live-run/drills/outage.json` locally):

| Time (UTC) | Selectable | Stale | Median quote age | Coins in catalog |
|---|---|---|---|---|
| 08:29:39 | last good quote refresh | | | |
| 08:30:55 | 288 | 135 | 80 s | 530 |
| 08:32:27 | 265 | 160 | 172 s | 546 |
| 08:34:29 | 252 | 175 | 294 s | 582 |
| 08:34:59 | **0** | 447 | 324 s | 589 |
| 08:37:01 | 0 | 447 | 446 s | 612 |

- Every coin left the draft exactly at the cutoff, and each showed "Last quote N min old".
- Detection, origin proof and art kept running: 530 → 612 coins during the outage.
- `health.failing.quotes` read `tokens/v1 (30 mints): fetch failed` the whole time, and `lastRefresh.quotes` stayed at 08:29:39.
- A room started during the outage (`ghPSVFqv`) got the **sample pool, labeled**, with the reason "Only 0 verified, freshly quoted Pump coins in the last 72h (need 16)."
- **Recovery:** the provider was restored at 08:37:46, and the first quote cycle at 08:37:57 brought 507 coins back to selectable 16 s after the restart. `failing` cleared.

The 135 coins that were stale *before* the outage exposed a separate problem. The hot set was "the newest 300", which at ~19 launches a minute stops re-quoting a coin about 15 minutes after launch. It is now half newest and half largest known cap (600 mints, ~20 DEX requests per 45 s cycle, well inside the rate limit). Stale coins outside an outage dropped from 135 to 6.

### Stream down

Covered by the fixture test (disconnect → backoff 1 s to 60 s with jitter → reconnect → bounded replay from the cursor, deduplicated, gap recorded). Live, the chain index covers most creates on its own, so a stream outage mostly costs latency, not coverage.

## Fixture tests (deterministic, no network)

`npm test`: 34 tests, 15 for rooms and 19 for the catalog. The catalog tests run on in-memory PGlite and real recorded transactions (`test/fixtures/`: a CreateV2 that is also a 2B mayhem launch, a MigrateV2, and that graduate's mint account). Covered: origin proof and spoofing, supply, exact-mint quotes, duplicate symbols, deterministic pools, FDV-only quotes, quote/cap mismatch (including mayhem), art security (allowlist, DNS rebinding, svg/html, oversize, redirect), gateway failover, rejected hosts, the full detected → selectable pipeline and staleness, metadata art fallback, explicit missing art, snapshot preservation, thin catalog → labeled sample, pool mix and widening, one card per ticker, the name filter, the split hot set, provider down, stream disconnect and replay, partial replays, restart persistence, graduation, and the chain poller's cursor.

## Eligibility (current settings, all env-tunable)

- 24 h launch window, widened to 72 h if fewer than 16 coins qualify; otherwise the room falls back to the **sample pool, labeled as such, with the reason** (never presented as live).
- 20 cards per room: graduates from the window get at least a quarter of the slots, the rest are the newest fresh launches. One card per ticker.
- Quote fresh for 5 minutes; quotes refresh every 45 s; up to 600 mints per cycle (half newest, half largest known cap).
- **Tuning to decide after more data:** with ~19 verified creates a minute, "newest first" means a fresh coin is only in new rooms for 2–3 minutes and many cards are sub-$2K caps. A minimum liquidity, market-cap floor or "survived N minutes" rule would make boards stronger. Not changed in this pass.

## Gameplay mapping (temporary)

Live cards borrow role, Hype, ability and home turf from the 16 sample archetypes in rotation (each card's lore says which). Price and market cap are shown but never feed strength. The real mapping belongs to the Phase 2/3 design.

## Hosting: cost before provisioning (approval needed)

Nothing below has been created. `render.yaml` is unchanged (one free web service).

What production needs:
1. **An always-on worker.** The free web service sleeps after ~15 minutes idle, which would stop ingestion. Both the web service and a background worker should be paid instances.
2. **Postgres.** Free Render Postgres expires after 30 days, so it is not suitable for the catalog of record.
3. **A keyed Solana RPC.** The public endpoint rate-limited `getTransaction` during this run. Estimated volume is ~29k `getTransaction` (verification) + ~6k `getSignaturesForAddress` (chain poll every 15 s) + a few hundred `getAccountInfo` a day, about **1.1M requests a month**, plus repeats.

| Item | Plan | Approx. monthly |
|---|---|---|
| Web service (keep rooms awake) | Render Starter, 512 MB | $7 |
| Worker | Render Starter background worker, 512 MB | $7 |
| Postgres | Render Basic-256mb (+ storage ~$0.30/GB) | $6–7 |
| Solana RPC | Helius Free (1M credits, 10 rps) is likely **just short** of the estimate; Developer is $49 (10M credits, 50 rps) | $0 or $49 |
| DEX Screener | public API, free (rate limit about 300 requests/min; we use ~14) | $0 |
| PumpPortal | free create/migrate stream | $0 |
| **Total** | | **≈ $20/mo**, or **≈ $69/mo** with a paid RPC |

Storage: the local store reached 130 MB in 28 minutes, mostly append-only quotes (up to 600 mints every 45 s). Before provisioning, either keep only changed quotes or cut quote retention from 7 days to about 24 hours, so a Basic-256mb database stays within a few GB.

Prices are from public pricing pages and third-party summaries on 2026-12-06 and should be confirmed on render.com and helius.dev before buying: makerkit.dev/pricing-calculator/render, deployhandbook.com/pricing/render, servercompass.app/blog/render-pricing-is-it-worth-it, apis.io/plans/helius/helius-plans-pricing, docs.rpcplane.dev/providers/helius, docs.dexscreener.com/api/reference.

To turn it on later (after approval): add a Render Postgres and a background worker running `node worker.js`; set `DATABASE_URL` on both services, plus `SOLANA_RPC_URL` (keyed, server-side only) on the worker, and `CATALOG_MODE=live` on the web service.

## Running it locally

```
CATALOG_MODE=live CATALOG_INLINE=1 PORT=5181 node server.js
```

Then open `http://localhost:5181/catalog`. Optional: `SOLANA_RPC_URL` (keyed RPC), `DATABASE_URL` (real Postgres), and `DEX_BASE_URL` (point it at an unreachable host to rehearse a provider outage).
