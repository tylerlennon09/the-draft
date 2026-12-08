# Bag Breach 24-hour leaderboard (PvE)

The rules, integrity model, settings and payout flow for the free 24-hour Bag Breach challenge. It implements
docs/BAG_BREACH_PVE_REWARDS.md. **Status: practice event, simulated.** Players see "Practice event · no live prizes"
and no prize amounts anywhere. Nothing is paid from this build.

## What a player sees (`/leaderboard.html`)

- Time remaining to the cutoff, from the server clock.
- Provisional rank, wins, points and scored runs left. After the cutoff: frozen rank. After review: final rank.
- A compact scoreboard first (status, countdown, Start or Resume run, standings); lineups and rules lower down.
- No prizes. Prize settings exist for organizers only and stay off the public API (`prizes.shown: false`) while
  `approved` is false, which it always is in code.
- The challenge: both fixed fives and the seed. The rules, scoring and the published tiebreak.
- Join with a name: free, no wallet, no purchase, no token holding. The entry token stays in this browser
  (`localStorage dn:contest`).
- Start a scored run. It opens `/breach.html?run=<id>` with the event's lineups and seed. A run counts as soon as
  it starts.
- The winner's address form shows only once prizes are approved (never, in this build). Players never sign,
  connect or approve anything.

Home links the challenge as a small secondary nav item marked "practice". There is no prize teaser.

## Rules (`public/contest-rules.js`, version `bag-breach-pve-1`)

- Everyone plays the same two fives against the same seeded Bot 1. Each round's randomness comes from
  `seededRng(seed:round)` and the sim steps at a fixed 60 Hz, so the same inputs replay the same way.
- Every entrant gets the same number of scored runs (`CONTEST_ATTEMPTS`, default 5).
- If you leave, close the tab or let a run expire (30 minutes), it scores as a loss with 0 points. Starting a new
  run forfeits an open one.
- A run must finish before the cutoff. A run still open at the cutoff does not count.
- Practice drafts never touch the leaderboard.

Scoring for each run. The server computes it from the round results.

| | Points |
|---|---|
| Round won | 100 |
| Plant (your attack rounds) | 50 |
| Defuse (your defence rounds) | 50 |
| Bot 1 coin taken out | 10 each |
| Clock left in a round you win | 1 per whole second |

A run is a win when you take the match: two rounds, or the deciding round after a split.

Ranking, in order:

1. Wins. Once verification exists, only server-verified wins count.
2. Total points.
3. Best single run.
4. Earliest time the final total was reached.
5. Earliest entry.

The top three entrants with at least one win place. All three places win equal prizes.

## Integrity: what the server does today

- **Runs.** The server issues every run. Each run is single-use, belongs to one entry token, expires after 30
  minutes, and can't finish after the cutoff. The attempt limit is enforced on the server.
- **Scoring.** The server scores each run itself from the round list. The page's own score is ignored. The round
  list is checked against the match rules (`breach-rules.js`):
  - side order, and when a deciding round happens;
  - that each round's winner fits how the round ended;
  - survivor counts and clock ranges;
  - plant and defuse points are never claimed: they follow from how the round ended and which side attacked.
- **Flags.** Some runs are scored but flagged for organizer review:
  - a round shorter than 12 s;
  - rounds that add up to more than the server-measured run time plus 20 s.
- **Entry and organizer routes.**
  - At most 3 entries per connection per day.
  - Organizer routes need `CONTEST_ADMIN_KEY`, compared in constant time. If the key is unset, those routes return 404.
- **Freeze.** At the cutoff the standings freeze. Review decisions re-rank the same frozen runs; nothing after the
  cutoff can enter.

## What is missing for verified results

The round results still come from the player's browser, and a modified browser could report a win it didn't play.
That is why `verification` is fixed to `simulated` in `src/contest.js`. No environment switch turns it to `verified`.

To make results verifiable:

1. **Input log.** Record the player's inputs each sim step (movement, aim point, attack, candle, switch, orders,
   act) with the step number, and send the log with the run, not the outcome.
2. **Headless sim on the server.**
   - Move the arena simulation out of `public/breach.js` into a module that runs in Node without WebGL.
   - The 3D scene stays in the browser. Only vector math, collision and the bot AI move.
   - Make every random draw come from the run's seeded RNG: the groundwork is in place.
   - Replay at 60 Hz from the seed and the input log.
3. **Decide from the replay.** Score from the replay's rounds. If the replay disagrees with what the browser
   showed, it is the replay that counts. Cap replay CPU per run, and reject logs that are too long or malformed.
4. **Determinism tests.** The same seed and log must give the same result in Node and in Chrome, Safari and Firefox.
   Watch floating-point math in the bot AI and pathing.

Until all four are done, the leaderboard stays labelled **Simulated standings**. If a real prize ever has to go
out before then, the organizer would be paying on browser-reported results.

## Prizes and payouts (organizer test settings only)

- Nothing about prizes reaches players. `publicView` returns `prizes: { shown: false }` and drops payout amounts until
  `approved` is true; `approved` is false in code and changing it needs a reviewed PR, not an environment flag.
- Organizers can still set test prizes to exercise the ledger: `CONTEST_TOKEN_AMOUNT`, `CONTEST_TOKEN_SYMBOL`,
  `CONTEST_TOKEN_MINT`, `CONTEST_SOL_AMOUNT`, `CONTEST_PRIZE_UNIT=sol`. **No amount and no denomination are chosen by
  default**: unset shows "Not set" on the organizer page, and the SOL option is off.
- Payouts would come from tokens the organizer already holds, sent by hand outside the app. The app never holds keys,
  never signs, and never sends anything.
- Ledger flow (`/contest-admin.html`):
  1. The cutoff freezes the standings.
  2. The organizer clears or excludes each flagged run, and can disqualify or reinstate entrants.
  3. Confirm winners. This is blocked while any flag is open.
  4. The winner submits an address.
  5. The organizer confirms the address.
  6. The organizer sends the payout by hand.
  7. The organizer records the transaction signature.
- Recording is idempotent:
  - the same signature again changes nothing;
  - a different signature for a place already sent is refused (409);
  - a signature already used for another place is refused.
- Each row keeps a status history. While results are simulated or the prizes aren't approved, every payout row is
  marked **test**.

## Settings

| Variable | Default | |
|---|---|---|
| `CONTEST_START` | top of the current UTC hour | ISO time the 24-hour window opens |
| `CONTEST_HOURS` | 24 | |
| `CONTEST_ATTEMPTS` | 5 | scored runs per entrant (1–20) |
| `CONTEST_TOKEN_AMOUNT` / `_SYMBOL` / `_MINT` | unset / unset / unset | organizer test settings, never shown to players |
| `CONTEST_SOL_AMOUNT` | unset (off) | organizer test setting |
| `CONTEST_PRIZE_UNIT` | token | `token` or `sol` |
| `CONTEST_ADMIN_KEY` | unset | unset = no organizer routes |
| `CONTEST_PREVIEW` | unset | `1` turns on test tools (see below) and lifts the entry limit. Never set this on production. |

`CONTEST_PREVIEW=1` adds four test tools:

- seed test entrants: test names, and a few runs flagged for review;
- simulated closeout, which moves the cutoff to now and freezes;
- test addresses and test signatures;
- reset the event.

State lives in `DATA_DIR/contest.json`, written to a temp file and then renamed into place. Render's free disk
doesn't persist across deploys, so a real event needs a persistent disk or an external store before launch. Adding
one costs money and needs approval.

## Still waiting on approval

- Any prized event needs Socio's approval of the amount, the unit and a funded organizer wallet, plus a reviewed code change. Until then it is a practice event with no live prizes.
- Server replay verification is not built yet (see above).
- Merge to main and the Render deploy haven't happened.
- No real payout has been sent.
- Legal and eligibility review for the regions where the challenge is open.
