# Draft pool: the live Pump.fun board

New drafts get the latest valid board of 16 real Pump.fun coins. A room freezes its pool the moment it is
created, so its coins, caps, tiers and loadouts stay the same from the first pick to the last round.

## Where the coins come from

| Step | Source | Notes |
| --- | --- | --- |
| Discovery | GeckoTerminal pool lists (pumpswap by 24 h tx and volume, pump-fun, Solana trending) plus DEX Screener's latest profiles and boosts | Only Pump venues from the trending list. One candidate per mint. |
| Pump origin | Solana RPC `getMultipleAccounts` on each mint's bonding-curve PDA (`"bonding-curve"` + mint under `6EF8…F6P`) | Must be owned by the Pump program. This is what makes a coin a Pump.fun coin, not its ticker or its venue. |
| Supply | The same RPC call on the mint accounts | Supply and decimals, read from chain. |
| Price | DEX Screener `tokens/v1` by exact mint | Deepest SOL or USDC pair. Never looked up by ticker. |
| Art | The coin's own image from an allowlisted HTTPS host | No redirects, 3 MB cap, magic bytes checked, stored by sha256 and served from `/board-art/`. |

**Cap metric**: DEX Screener price × on-chain supply. A coin with no price or no supply is dropped; an unknown cap is
never shown as 0.

**Filters**: $10K liquidity floor, major and wrapped tickers excluded, blocked words, a duplicate ticker keeps the
deeper-liquidity mint, art required. The board keeps the top 16 by cap.

**Tiers** come from cap rank on the frozen board: top 4 Red Sweep, next 6 Flush, last 6 Wick. A five holds at most
two Red Sweeps.

## Refresh, staleness and outage

- Refresh every 12 min (`BOARD_REFRESH_MIN`). One request at a time, 2.2 s apart; a refresh takes 60–85 s and makes
  about 18 calls.
- A failed refresh retries after 60 s, doubling up to the refresh interval.
- The last good board is saved to `DATA_DIR/board-live.json` and reused after a restart.
- While refreshes fail, new drafts keep the last good board, labelled **stale**, for up to 3 h (`BOARD_STALE_MIN`).
  Past that, or with no good board at all, rooms get the saved frozen board, labelled as not current
  ("Saved board from …").
- `BOARD_LIVE=0` turns the live board off (frozen board only). `/healthz` reports `board.status`: live, stale or
  fallback.
- Logs say how many coins were found, verified and rejected, and why. They never print a URL, so a keyed
  `SOLANA_RPC_URL` stays out of the logs.

## Cost

$0. Every endpoint above is free and keyless at this volume: about 18 calls per refresh, 5 refreshes an hour, about
2,200 calls a day across GeckoTerminal (public limit about 30/min), DEX Screener (60–300/min) and Solana public RPC.
Nothing billable is enabled.

If the public RPC starts rate-limiting, set `SOLANA_RPC_URL` to a keyed endpoint. It needs only two `getMultipleAccounts`
calls per refresh (about 240 a day). Check the provider's free tier first, and don't provision one without approval.

## Env

| Var | Default | |
| --- | --- | --- |
| `BOARD_LIVE` | 1 | 0 serves the frozen board only |
| `BOARD_REFRESH_MIN` | 12 | minutes between refreshes |
| `BOARD_STALE_MIN` | 180 | how long a failing feed keeps the last good board |
| `BOARD_MIN_LIQUIDITY` | 10000 | USD liquidity floor |
| `SOLANA_RPC_URL` | public mainnet RPC | may hold a key; never logged |

Tests: `test/board.test.js` (PDA fixture, refresh, stale, fallback, failure, art checks, tier cutoffs, immutable
room snapshots, tier limit).
