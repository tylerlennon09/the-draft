# Bag Breach 24-hour SOL challenge

Free entry, one seeded challenge, five scored runs, results worked out by the server. Read with
docs/BAG_BREACH_RELEASE_HANDOFF.md (the brief) and docs/BAG_BREACH_RELEASE.md (what shipped and what is still open).

**The prize schedule is always shown; entry opens only when the event is ready.** Home and `/leaderboard.html` always
show the 2.5 SOL pool and the payout list. Entry opens only when the production server has both `CONTEST_START` and
`CONTEST_PRIZES_APPROVED=1`. Without both, the challenge reads "Not scheduled yet · entry closed": rules and prizes
only, no entries, no standings, nothing written to disk. That is the production state until Socio gives the start
time, approves the rules and the funded pool, and contest data has persistent storage (see "Persistence").

A preview server (`CONTEST_PREVIEW=1`) shows the same schedule but says "Test server · nothing is paid here", and every
ledger row there is a test row, whatever else is set. Nothing in the app sends funds.

## What players see

- `/leaderboard.html`: status, the prize pool and payout list (1st 1 SOL, 2nd 0.5 SOL, 3rd 0.3 SOL, 4th–10th
  0.1 SOL each), countdown, cutoff in local time, the two fixed fives and the seed, live standings, rules, ranking,
  and "How results are checked". Home shows "24-hour challenge · 2.5 SOL prize pool", the status, the countdown and
  the top five in the right-side panel; Play stays the main action.
- Join with a display name: free, no wallet, no purchase, no token holding. The entry token stays in this browser.
- Once winners are confirmed, the standings list each place's prize and, for each payout sent, its transaction
  signature with a Solscan link.
- A confirmed winner is asked for a Solana wallet address. Players never sign or approve anything.

## Rules (`public/contest-rules.js`, version `bag-breach-pve-2`)

- Same two fives, same seeded Bot 1 for everyone. A scored run is played with the event seed: every roll in the
  match comes from it.
- Five scored runs each (`CONTEST_ATTEMPTS`). A run counts the moment it starts. Leaving, closing the tab or letting
  it expire (30 min) scores it as a loss with 0 points. Starting a new run forfeits the open one.
- A run must finish before the cutoff. A run still open at the cutoff does not count.
- Practice drafts never touch the leaderboard.
- One entry per person. Each wallet can collect one award. To place you need at least one won run; places nobody
  qualifies for stay empty and unpaid.

Points per run: 100 a round won · 50 a plant (attack) · 50 a defuse (defence) · 10 a Bot 1 coin taken out · 1 a
whole second left in a round you win. A run is a win when you take the match (two rounds, or the deciding round
after a split).

Ranking and ties, in order: wins → total points → best single run → earliest time the final total was reached →
earliest entry. Ties are broken by that order; there is no shared place.

## Prize schedule (always shown)

| Place | Lamports | SOL |
|---|---|---|
| 1st | 1,000,000,000 | 1 |
| 2nd | 500,000,000 | 0.5 |
| 3rd | 300,000,000 | 0.3 |
| 4th–10th | 100,000,000 each | 0.1 each |
| Pool | 2,500,000,000 | 2.5 before network fees |

Amounts are integers in lamports (`PRIZE_LAMPORTS` in `public/contest-rules.js`). Network fees are paid by the
organizer on top.

## How a result is decided

The browser sends the inputs it played, not a score:

- the shared simulation (`public/arena-sim.js`) runs at a fixed 1/60 s step with deterministic math
  (`public/dmath.js`: only + − × ÷ and sqrt, so Chrome, Firefox, Safari and Node compute the same numbers);
- inputs are logged per step: movement, aim (quantized), attack and action keys, switches, orders, passes, taps,
  candle casts and "next round";
- on finish the server (`src/verify.js`) replays that log with the event's lineups and seed, bounded by how long the
  run was open on the server clock. The replay's round results are the only ones scored.

The browser's own per-round fingerprints are compared with the replay's. A mismatch flags the run for review; the
replay's result still stands. Runs are bound to seed, lineups, rules version, entrant and attempt; an older
simulation version is refused.

Refused outright: malformed logs, logs over the size limits, events that cannot happen (anything but "next" while a
round result is up), logs that end before the match does, and logs covering more match time than the run was open.

Flagged for review (scored, but must be cleared or excluded before winners are confirmed):

- browser and replay disagree on a round;
- attack or action pressed and released more than 14 times a second on average, or more than 9 attack taps a second;
- the same input log already submitted (by anyone);
- impossible timings in the report.

Every run's input log is kept in `DATA_DIR/contest-runs/<run id>.json` for review.

### Known limits (be honest about these)

- The seed is public and the bot is deterministic, so someone could search for a strong input sequence offline and
  submit it. Mitigations: input-rate and identical-log flags, organizer review of the top ten, and the right to
  exclude runs that look scripted. This is the main residual risk of a deterministic PvE prize event.
- Identity is a browser token plus a display name. One person can make several entries from several browsers. The
  defences are: entries limited per connection, one award per wallet (enforced), and organizer review before
  confirmation, where duplicates can be disqualified. A stronger identity (X sign-in or a wallet signature) is a
  separate decision for Socio.
- Cross-browser parity was verified Chromium ↔ Node only. Firefox and Safari use the same code path and the same
  arithmetic, but were not run.

## Cutoff and review

1. At the cutoff the standings freeze (`frozenAt`). No new entries, runs or submissions are accepted after it.
2. The organizer reviews flagged runs on `/contest-admin.html`: clear (counts), exclude (does not count), or
   disqualify an entrant. Each decision re-ranks the same frozen runs and is written to the audit log.
3. "Confirm winners" locks the standings and opens the payout ledger: the top ten with at least one win, each with
   the lamports for their place.

## Payouts (manual, organizer-run)

- Payouts are sent by hand from the organizer's wallet, outside the app. The app never holds keys or funds.
- Target timing to publish with the event: within 72 hours of the cutoff, after review.
- For each place: the winner submits an address (must be a wallet on the ed25519 curve; program-derived addresses
  are refused; an address already given for another place is refused), the organizer confirms it, sends the SOL,
  then records the recipient, the exact lamports and the transaction signature.
- Recording checks: the recipient equals the confirmed address, the amount equals the place's lamports exactly, the
  signature is well formed, and no signature is used twice. Recording the same signature again changes nothing; a
  second signature for a sent place is refused.
- Every confirm, wallet confirmation and payout is in the audit log with a timestamp.

## Automatic payouts (`src/payouts/`, off unless `PAYOUT_MODE=auto`)

With automatic payouts on, the organizer still reviews flagged runs and confirms the winners. Then, once, they
approve the payout list on `/contest-admin.html`: places, recipient addresses and amounts, from the prize wallet, on
the named cluster. The page sends the hash of exactly the list it showed; if anything changed since, approval is
refused. Approved addresses are locked. Places still waiting for an address are left out and approved later the same
way. After approval the server sends each award from a **dedicated prize wallet** and records it as sent only when
the transfer is finalized and its contents check out (from the prize wallet, to the approved address, exactly the
award, no error). Each signature is shown in the ledger and on the public standings with a Solscan link.

How a payout is never sent twice:

- **Write-ahead.** Each transfer is signed and saved to disk (flushed) with its signature and the last block height
  its blockhash is valid for, before it is broadcast.
- **One live attempt per place.** While an attempt could still land, only the same signed bytes are rebroadcast:
  same signature, so the network includes it at most once. A new attempt is made only once the old one is proven
  dead: its blockhash expired at finalized height and the signature is not on chain.
- **Memo check.** Each transfer carries the memo `bag-breach <event> place <n> <lamports> <address prefix>`. Before any
  new attempt the server looks for it in the prize wallet's finalized history and adopts a match instead of sending.
- **Reconcile first.** Every pass, and every restart, settles in-flight attempts before anything new is sent.
- **Stop on surprises.** An on-chain failure, or a finalized transfer that does not match its payout, marks the place
  failed and pauses all sending. The organizer checks the cause, then retries that place and resumes.
- Manual recording is refused for a place approved for automatic payout.

Funding is checked (finalized balance) before every transfer: all unsent approved awards, a 5,000-lamport fee each
and the wallet's rent reserve (890,880 lamports) must be covered, or nothing is sent and the ledger says why.

The key: `PAYOUT_SECRET_KEY` is set only in the host's secret settings (Render: Environment, as a secret), is read once
at start, removed from the process environment, and never saved, logged or returned. `PAYOUT_FROM` names the wallet
it must belong to. Use a wallet created only for prizes and funded with the pool plus a little for fees, never the dev
wallet. The server checks the RPC's genesis hash against the named cluster before approving or sending.

Turning it on for mainnet, in order: run `node tools/devnet-payouts.js <devnet-keypair.json>` and see it pass; create
and fund the dedicated prize wallet; set `PAYOUT_MODE=auto`, `PAYOUT_CLUSTER=mainnet-beta`, `PAYOUT_FROM`,
`PAYOUT_SECRET_KEY` and `PAYOUT_ALLOW_MAINNET=1`; check the organizer page shows the right wallet and no problems.
Render services with a disk stop the old instance before starting a new one, so two servers never send at once.

The devnet run (`tools/devnet-payouts.js`) pays all ten places on devnet while the server is made to crash after
signing place 2, after broadcasting place 4 and after place 6 is final but before it is recorded, and with every
broadcast of place 8's first transfer lost. It then checks each payout on chain independently and restarts once more
to check nothing else goes out. `PAYOUT_TEST_CRASH` and `PAYOUT_TEST_DROP` work on devnet only.

## Persistence

`DATA_DIR/contest.json` holds the event, entrants, runs, flags, review decisions, frozen standings, payouts and the
audit log. It is written to a temporary file and renamed, so a crash mid-write cannot corrupt it. Run logs sit next
to it. Restart recovery was tested (see the release report). **On Render the free instance has no persistent disk:
a deploy or restart there wipes `DATA_DIR`. A prized event needs a persistent disk.**

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `CONTEST_START` | unset: no event (preview: top of the current hour) | event start, ISO UTC. Entry opens only with `CONTEST_PRIZES_APPROVED=1` too |
| `CONTEST_HOURS` | 24 | event length |
| `CONTEST_ATTEMPTS` | 5 | scored runs per entrant |
| `CONTEST_ADMIN_KEY` | unset | organizer key; unset turns organizer routes off (404) |
| `CONTEST_PRIZES_APPROVED` | unset | `1`: the pool is funded and the rules approved. Opens entry (with `CONTEST_START`) and makes ledger rows real. Ignored in preview |
| `SOLANA_RPC_URL` | unset | optional keyed Solana RPC for the live coin board, tried first. Without it the board uses the public endpoint, then `solana.publicnode.com` |
| `PAYOUT_MODE` | unset (manual) | `auto`: send approved payouts from the prize wallet (see "Automatic payouts") |
| `PAYOUT_CLUSTER` | unset | `devnet` or `mainnet-beta`; checked against the RPC's genesis hash |
| `PAYOUT_FROM` | unset | the prize wallet's public address |
| `PAYOUT_SECRET_KEY` | unset | the prize wallet keypair, as a host secret only (base58 or JSON byte array) |
| `PAYOUT_ALLOW_MAINNET` | unset | `1` is also needed before anything is sent on mainnet |
| `PAYOUT_RPC_URL` | the cluster's public endpoint | optional keyed RPC for payouts |
| `TOKEN_MINT` | unset (hidden) | the official token mint; shows the CA strip (label, copy button, Solscan and DEX Screener links) on Home and the challenge page |
| `TOKEN_SYMBOL` | unset | ticker for the CA label, without `$` |
| `BOARD_HIDE_MINTS` | unset | mints kept off the live draft board and refused by Add a coin by CA (comma separated), e.g. a retired launch |
| `TOKEN_PUMPFUN` | unset | `1` adds a Pump.fun link to the CA strip |
| `CONTEST_PREVIEW` | unset | `1`: practice only, test entrants, simulated closeout, test wallets and signatures |
| `DATA_DIR` | `./data` | where the event and run logs are stored |
| `PUBLIC_URL` | `https://bagbreach.com` | canonical origin for `<link rel=canonical>` and `og:url` |

## Draft rules for legal review (not legal advice)

Before any prized event: free entry with no purchase, deposit or token holding; skill-based PvE with a published,
fixed prize schedule funded by the organizer; open only where such contests are lawful; eligibility (age of majority,
excluded jurisdictions, organizer and family excluded), tax responsibility of winners, the organizer's right to
disqualify for cheating or duplicate entries, and the payout window. Have these reviewed by qualified counsel for
the intended jurisdictions before the event is promoted.

## Go-live mechanics (checked in a local rehearsal)

- **Start time.** The event opens exactly at `CONTEST_START` and closes `CONTEST_HOURS` later; until then Home and the
  challenge page say "Opens soon · entry closed" with a countdown, and entry is refused. Set `CONTEST_START` a few
  minutes after the deploy will finish (Render deploys here take 25–55 s; allow 10 minutes), so a slow deploy never
  shortens the 24 hours. Rehearsal: start set 3 minutes ahead, entry refused before, first entry accepted 1 s after.
- **Never change `CONTEST_START`, `CONTEST_HOURS` or the rules after entries arrive.** A saved event that no longer
  matches the settings is archived as `contest-archive-<id>-<time>.json` (never overwritten), and a new empty event
  starts in its place: the standings would restart.
- **Storage.** `/healthz` shows `storage.dir` (must be `/var/data` on Render), the marker's `createdAt` and `boots`.
  After a deploy the same `createdAt` with a higher `boots` proves the disk persisted. Rehearsal: an entry and its open
  run survived a restart.
- **Payout readiness while sending is off.** With `PAYOUT_MODE=auto`, `PAYOUT_CLUSTER=mainnet-beta`, `PAYOUT_FROM` and
  `PAYOUT_SECRET_KEY` set but not `PAYOUT_ALLOW_MAINNET`, nothing can be sent; the organizer page's "Check prize wallet
  (read only)" confirms the network, that the key belongs to the wallet, and the finalized balance against what is
  needed. The public rule line says "by hand" until sending is enabled, then "sent automatically".
- **CA.** Hidden until `TOKEN_MINT` is set; an invalid mint shows nothing.
- **Payout wording.** The challenge page's last rule and its Prizes paragraph both say "by hand" until this server can
  send (`PAYOUT_ALLOW_MAINNET=1` with a valid wallet and key), then "sent automatically after organizer approval".
