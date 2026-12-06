# The Draft — AI Handoff

> **Names rule (all agents, all files):** never use the owners' real names in code, docs, tests, commit messages, screenshots, or clips. Use **Socio** (the host seat) and **Cupsey** (the invited player), or **Bot 1 / Bot 2** for generic test players. This repo is public.

## 2026-12-06 — Claude: redesign Phase 1, live Pump.fun catalog (branch `claude/live-catalog-phase1`, PR for review, not deployed)

Implements section 1 of docs/THE_DRAFT_REDESIGN.md only. Phase 2 (screens), Phase 3 (3D) and deployment are held. The full write-up, live proof, drills and costs are in **docs/CATALOG.md**.

- **What:** `src/catalog/` — PumpPortal stream plus a chain-index poller, origin proven from Solana transactions, supply read from the chain, DEX Screener quotes (exact mint, deterministic pool), art cached by sha256 with SSRF guards, Postgres (PGlite locally), and room snapshots frozen in one transaction. `worker.js` runs the loops in production; `CATALOG_INLINE=1` runs them inside the server locally.
- **Off by default.** Without `CATALOG_MODE=live` the server is unchanged, and rooms use the labeled sample pool. `render.yaml` is untouched.
- **Live proof (2026-12-06):** a coin went launch → selectable in 36 s and was frozen into a new room with the same price, quote id and picture hash. Price was checked against DEX Screener directly; picture bytes against the on-chain metadata image. A started room was byte-identical after three restarts while the next room saw new prices and art. DEX outage: every coin left drafts at the 5-minute cutoff, rooms fell back to the labeled sample, and recovery took one quote cycle. Restarts: ten hard kills, with state, cursors and snapshots intact and gaps recorded.
- **Findings that changed the code:** PumpPortal's free stream carries about 1 create in 5 (hence the chain poller); Pump's mayhem-mode coins mint 2B tokens, which DEX prices as 1B; IPFS gateways rate-limit; copycat tickers and slurs reached a board; graduates seen only at migration had no name.
- **Waiting on Socio:** hosting spend (≈$20/mo, or ≈$69 with a paid RPC); whether to show or flag mayhem coins; whether to allowlist launch-tool art hosts; whether to add a board-quality floor.
- **Tests:** `npm test` (34). Live checks are reported separately from fixture checks in docs/CATALOG.md.

## 2026-12-05 — Claude: solo practice, Play vs Bot (branch `claude/solo-practice-handoff`, PR for review, not deployed)

Implements "Next task: solo practice from the homepage" in docs/ATTENTION_WARS_HANDOFF.md. The tuning PR (#1) is merged and live at 1b93c74. This branch waits for Socio's approval before main.

**Homepage**
- **Play vs Bot** is the primary button. **Create private room** sits right under it, and the invite flow is unchanged.
- The name field is optional. Solo players default to "Player", and the opponent is always **Bot 1**.

**Server (`src/bot.js`, `createSoloRoom` and `botAct` in `src/room.js`)**
- A solo room seats Bot 1 in seat two and freezes the same 16-card pool right away. The snake order, 40 s clock, stage reveals, match rules and rematch are unchanged.
- There is no invite. The view hides it, and a join attempt gets "already has two players".
- The server tick calls `botAct`, which is idempotent: it acts only when Bot 1 is due, so repeated calls or reconnects can't double-pick or double-lock.
- **Draft:** Bot 1 picks 1.8 s after the previous pick's 3 s stage reveal, so every pick gets its reveal. It takes the best available coin by rank, with a little noise.
- **Match:** Bot 1 locks 2.5 s after each exchange opens. It never reads the human's hidden commitment. It tries every legal (card, location, stance) against every legal reply from the human's remaining public hand, resolves each pair with the real rules, and keeps the best average. On the last exchange it maximizes wins instead. This lets it contest held territory, answer the REMIX threat and use abilities (including CHILLGUY's edge) without special cases.
- Rematch builds a fresh match (`openedAt` reset), so Bot 1 starts over with all five cards and needs no invite.

**Strength check (300 random drafts, Bot 1 in the second seat):**

| Opponent | Bot 1 wins | Bot 1 losses | Draws |
|---|---|---|---|
| Random human | 261 | 13 | 26 |
| Spreading bot | 197 | 73 | 30 |

Beatable, but it punishes careless play.

**Verified locally (fresh browser contexts, homepage → Play vs Bot, no invite)**
- **360×740 phone and 1280 desktop:**
  - 10 picks: the player taps a tile and confirms in the sheet, and Bot 1 picks on its own.
  - Both starting fives (5/5) appear, then all five exchanges and the final screen.
  - The rematch resets to exchange 1 with five cards, and a second full match finishes.
  - Reloading on the final screen returns to it.
- No page errors, no console errors, and no horizontal overflow on either viewport.
- **Two-human smoke test:** Socio at 360px and Cupsey at 1280 went from invite to the five-exchange result, and Socio won 2–1 on the CHILLGUY swing. No errors.
- **Fixed in passing:** at 360px the stance buttons were cramped ("Momentum" ran into "Defend"). They now fit.
- `npm test`: 15 passing. New tests cover:
  - the solo seat with no invite;
  - Bot 1's pick timing and turn order;
  - Bot 1's move being the same whatever the human locked;
  - legal bot moves across two full matches with a rematch.
- QA screenshots: `docs/qa/solo-home-360.png`, `solo-dock-360.png`, `solo-final-360.png`, `solo-final-desktop.png`.

**Open**
- Bot 1 always sits in the second seat, so the human always picks first. A seat toggle could come later.
- Solo rooms use the same 12 h expiry and `data/rooms.json` persistence as private rooms.

## 2026-12-05 — Claude: Attention Wars tuning (branch `claude/attention-wars-tuning`, merged in PR #1, live at 1b93c74)

Main contains a revert of the playtest pass (662b376). This branch restores it (2d74763) and adds the tuning below. Hold the merge and the deploy until Socio reviews.

**Problems fixed**
- CHILLGUY earned a special reveal for claiming an empty Trenches, which any card would have claimed. That reveal is gone.
- Spreading out was always the safe line: a lone walk-in flipped the opponent's location for free, so nobody had a reason to clash.

**Rule changes (`RULES` in `src/match.js`; `LEGACY_RULES` keeps the old behavior for comparison)**
- **Breach (held-territory defense):** a lone card at a location the opponent holds only breaks the hold, and the location goes open. Taking it needs a won clash or a later walk-in.
- **CHILLGUY · Unbothered:** +4 Hype in a clash at The Trenches while the opponent holds it. The reveal only calls it out (tag `specialist-payoff`) when the edge decided the clash.
  - Counterplay: don't hold The Trenches, or beat its stance. Momentum beats its usual Counter, and COPE with Momentum stalls it 8–8.

**Simulator.** Run `node scripts/sim.js 4000`: random snake drafts played by scripted bots.
- spread: avoids the opponent.
- force: goes where the spreader will go.
- adaptive: forces only when trailing.

The first three columns are from the spread mirror.

| Rule set | Clashes/match | Draws | Late swings | Force wins vs spread | Adaptive vs spread (win/loss) |
|---|---|---|---|---|---|
| Legacy: walk-ins flip | 1.20 | 0% | 0% | 4% | 44% / 56% |
| **A: walk-in breaks a hold (shipped)** | **2.24** | 12% | **10%** | **10%** | 33% / 61% |
| B: walk-in can't touch a hold | 1.21 | 0% | 0% | 20% | 48% / 52% |
| C: walk-ins flip, holder +2 at home | 1.19 | 0% | 0% | 5% | 42% / 58% |

- A is the only variant that roughly doubles clashes and creates late swings in the spread mirror. B helps forcing more, but it freezes the board, with no late swings and no draws.
- Spreading is still safer than pure forcing under A. Forcing is now a real option when the forcer holds CHILLGUY: its edge fired 86 times in 4000 force-vs-spread matches.
- Open: in the A spread mirror, Bot 2 wins 50% vs Bot 1 39%. The second seat in the snake draft may be stronger now. Watch it in human playtests.

**Played in the browser (Socio's client at 360×740, Cupsey's at 1280)**
- **Match A, both spread:** Socio drafted REMIX, LZPUP, LOAF, COPE, TURBO; Cupsey drafted GFROG, WAGMI, GMGM, PEBL, BZZ. Four breaches, and it ended in a 1–1 draw. Spreading is no longer a free win.
- **Match B, trailing player forces clashes:** Socio drafted GFROG, LZPUP, GMGM, PEBL, CHILLGUY; Cupsey drafted REMIX, WAGMI, LOAF, COPE, HOG.
  - Cupsey led 2–1 going into exchange 5.
  - Socio sent CHILLGUY (pick #9) into Cupsey's Trenches with Counter: 4 + 4 Unbothered + 3 = 11 vs WAGMI's 8. An ordinary Hype-4 card loses that clash 7–8.
  - Socio won 2–1, a late swing.
- No page errors and no horizontal overflow at 360px.
- QA: `docs/qa/clip-360-draft-to-result.webm` (108 s, real speed, Socio's 360px client, from room creation to the final screen), plus `B-ex5-math-360.png`, `B-final-360.png` and `A-final-360.png`.
- `npm test`: 11 passing. New tests: the breach rule, CHILLGUY's late swing, and CHILLGUY's counterplay with no tag on an empty claim.

## 2026-12-05 — Claude: Attention Wars playtest pass (branch `codex/attention-wars-preview`, not on main)

Implements docs/ATTENTION_WARS_HANDOFF.md. Not deployed: main auto-deploys to Render, so this waits for Socio's approval.

**Match (preview baseline, tune freely; see `src/match.js`)**
- 5 exchanges; each side secretly commits one unused card per exchange (each drafted card plays exactly once).
- Control persists. One side alone at a location claims it (or flips it). A clash goes to higher power and flips if needed; a tie keeps the current holder. Stances and ability math are unchanged (Hype + ability + 3 for the winning stance).
- Remix's Feed threat is a public telegraph for exchange 1 only: an unguarded Feed goes to its owner, and the Remix card stays playable.
- After 5 exchanges, most locations held wins; equal is an explicit draw.
- Final screen: score, late-swing note, the card that made the difference (with pick #), who secured each location, credible alternatives ("could have had a 2–1 win by sending COPE to The Group Chat"), exchange-by-exchange recap, and a same-lineup rematch.

**Turn UX**
- Header shows the objective, live holds for both sides, and exchanges left.
- Each location wears an ownership tag ("YOU HOLD" / "CUPSEY HOLDS" / "OPEN") plus owner-colored lighting, so it reads on mute and with reduced motion.
- The dock walks card → location → stance, shows the current pick, a one-line fit for every card, projected power at the target, and what holding/claiming means there. On phone the dock is sticky.
- Reveal: countdown, then per location in order — cards arrive, stance/ability bonuses fire, the ownership stamp lands. A plain-language summary follows, with "Show the math" on demand. The district scrolls into view when a reveal starts.

**District:** one composed scene in perspective. The Feed is a wall of social posts, The Trenches a launch floor with pads and launch tape, The Group Chat a stack of incoming messages.

**Draft:** board tiles now show role, Hype, and the ability with its fit. The pool is labeled once as a sample. When the stage is scrolled off-screen (phone), the pick reveal floats under the HUD.

**Stuck-reveal fix (cause not proven):** the likely cause is background-tab timer throttling stalling the reveal queue. The client now treats the server phase as authoritative:
- Reveal sleeps end immediately in hidden tabs.
- Consecutive picks play short catch-up reveals.
- A 1 s watchdog forces the starting fives if a reveal runs over 6 s.
- Arena entry is stored server-side (`POST /enter`), so a refresh lands in the current phase.

**Verified locally (desktop 1280 + phone 390, fresh browser contexts, no reloads in the main runs):**
- Rapid picks: both clients reached the starting fives.
- Normal pacing, with a refresh mid-reveal: recovered at the right pick, with no stale reveal.
- Final-pick clock expiry: auto-pick, then both clients reached the starting fives.
- Refresh mid-match: both landed in the arena on the right exchange.
- Late-swing match: Socio won 2–1 on exchange 5.
- Close match: Cupsey won 2–1 when the auto-picked #10 flipped The Group Chat.
- Rematch reset to exchange 1 with all cards.
- `npm test`: 10 passing (phase transitions, card reuse, hidden commits, persistent control and ties, late win, draw).

QA (old clip removed; see the tuning pass above): the earlier clip was `clip-pick-to-final.webm`, 39 s. In the clip, exchanges 1–4 are fast-forwarded (their animations flushed); the late pick on stage, the starting fives, and the final exchange play at real speed.

**Open / next**
- Addressed by the tuning pass above. Playtest note: players often split up, so many exchanges are uncontested claims, and clashes are rarer than expected. Consider tuning (e.g. a claim on a held location needs to beat a defender bonus, or two commits per exchange later in the match).
- The verified Pump.fun launch batch with real thumbnails was not attempted. No data source was available offline, so the pool is still the labeled sample.
- Phone dock plus district fit at 390×844; smaller phones were not checked.
- Commit 01d971d (Codex) carries a personal email as its author on a public repo. Future commits should use the GitHub no-reply address.

## 2026-12-05 — Hosted on Render

**Stable URL:** https://draft-night-n3zc.onrender.com (create a room there, send the invite link). Repo: https://github.com/tylerlennon09/the-draft (public). Render service `draft-night` (free plan, Blueprint from `render.yaml`, auto-deploys every push to `main`).

- **Making changes:** edit, commit, `git push` to `main`; Render rebuilds in under a minute. Service settings live in `render.yaml` (Blueprint-synced).
- Free plan sleeps after ~15 min idle (first load ~50 s) and restarts clear open rooms.
- Hosted QA passed 2026-12-05 from fresh browser contexts (desktop host, phone invitee): invite join, third seat refused, out-of-turn 409, ten picks, identical lineups/editions in both views, hidden commitment, CHILLGUY payoff in both views. The clip was captured later in the Attention Wars pass (see above).

## 2026-12-05 — Claude: first playable Draft Night preview (local)

**Status:** Playable locally from invite through Attention Wars, verified in two separate browsers (desktop host in the app browser, phone-size invitee in Playwright). **Not hosted yet** (see blockers).

**Run:** `npm start` in this folder (Node ≥ 20, no dependencies) → http://localhost:5180. Tests: `npm test` (6 passing, room rules + CHILLGUY branches).

### What exists
- `server.js`: node:http + Server-Sent Events. Rooms live in memory and are mirrored to `data/rooms.json`.
- `src/room.js`: room, invite, seats, draft, clock, arena, reveal resolution, and per-viewer projection (opponent commitment hidden until both lock).
- `src/pool.js`: the fixed 16-coin pool, locations, and stances. `public/`: single-page client (stage, board, rails, reveals, arena). Coin art is procedural SVG.

### Pool
- **CHILLGUY** and **Remix** are tagged `brief-sample` (from the CHILLGUY excerpt). Their stats are still sample numbers.
- The other 14 coins are original names tagged `preview-fixture` and labeled "Preview fixture" in the UI. They are interim filler, not Grok recommendations.
- **Grok's full report was still not found**, so replace these 14 when it turns up.
- Displayed stats are frozen sample snapshots, not live data.
- At draft start each room deep-copies the pool and stamps editions (`DN-<room>-NN`, "Draft Night Preview · Ed. NN/16").

### Preview defaults (all open for decision)
- Pick order: snake. A B | B A | A B | B A | A B.
- Clock: 40 s per pick, plus 3 s for the reveal. There is a 4 s "lights up" intro after the invitee joins.
- Clock expiry: the server auto-picks the highest-ranked available coin (`rank` in pool.js). The pick is marked AUTO in the reveal and in the rails.
- The draft starts automatically the moment seat 2 is filled, and that is when the pool freezes. A third join gets 409 "Room full".
- Stale `pickNo`, out-of-turn picks, and taken coins are rejected with 409, and the board does not change.
- Seat identity is a token in **sessionStorage**, so each tab or browser session is its own seat. Closing the tab loses the seat (no rejoin link yet).
- Rooms expire after 12 h.

### Preview rules for one exchange (not balanced; scoring and ties are open)
- Each side secretly commits one card from its five to one location, with a stance: Momentum, Defend, or Counter. Momentum beats Counter, Counter beats Defend, Defend beats Momentum.
- Remix's ability (Feed Takeover) puts it on The Feed as a public threat from the start.
- Duel: Hype + ability bonus + 3 for the winning stance. Equal totals show "Contested (tie handling open)".
- One side alone at a location takes it or builds momentum there. A commit at The Feed answers Remix's threat. An unguarded Feed falls to Remix.
- CHILLGUY (Unbothered) takes The Trenches outright if nothing opposes it there.
- Both branches were verified in the browser:
  - Defender stays at The Feed → "The late pick pays off: CHILLGUY (pick #9) takes The Trenches".
  - Defender covers The Trenches → HOG beats CHILLGUY, and Remix takes The Feed.
- "Run another exchange" resets the commitments so the line can be replayed.

### Browser checks done (2026-12-05)
- Invite join from a second session works. A third session sees "Room full", and its join call returns 409.
- Both views show the same frozen pool, active picker, and clock.
- All ten picks revealed in both views. An out-of-turn or stale pick returned 409 with the board unchanged. Clock expiry auto-picked pick #4.
- Starting fives matched the arena lineups card by card, including edition IDs. The arena has a "Lineups carried from Draft Night" table for comparing them.
- The opponent's commitment stayed `{locked:true}` until both sides locked. The CHILLGUY result is readable on phone (390×844) and desktop.
- Screenshots are in `docs/qa/`. **The reveal-to-CHILLGUY clip has not been captured yet.**

### Blockers / next
1. **Hosting:** the server needs one long-lived Node process (SSE plus in-memory rooms, so not serverless). Render, Railway, or Fly with one instance would all work. None of them is set up on this PC, `gh` is not logged in, and no deploy CLI is installed. Socio needs to choose a host and log in, or create the public GitHub repo, before there can be a stable URL for Cupsey.
2. Source the real roster and abilities from Grok's report.
3. Add a rejoin link so a player who closes the tab doesn't lose their seat.
4. Capture the clip during hosted QA.

## 2026-12-05 — Claude build brief for the first preview

**Next task:** Build one private Draft Night from invite through arena handoff. Read the [project brief](PROJECT_BRIEF.md), then get two browser sessions through the same fixed-pool draft and into Attention Wars with both exact starting fives.

### Build sequence

1. Make a fixed pool from Grok's existing Attention Wars report as a temporary sample baseline. Include CHILLGUY and the Remix example. Use the report for the remaining coins and abilities when accessible. If you need interim filler to unblock the draft, label those entries as preview fixtures. Give the pool distinct IDs and enough options for two players to pick five each with choices left over.
2. Wire room creation and a private invite for a second player. Freeze a single pool and stat snapshot. Sync the shared board, active picker, clock, and confirmed picks. Reject a third seat, out-of-turn picks, and already-taken coins. Record any provisional pick order, clock expiry behavior, or other preview defaults in the next handoff.
3. Polish the stage with vibrant lighting, original meme-coin visuals and copy, coin art, readable pick reveals, and the full starting-five reveal. Keep both controls and pick state clear while the camera moves.
4. Open the Attention Wars screen with the exact drafted card identities and editions for both players. Show the three locations and exercise one secret commitment per side with a simultaneous reveal. Stage the CHILLGUY example with Remix threatening The Feed and CHILLGUY taking The Trenches when the defender stays at The Feed. Leave full match balance, scoring, and tie handling open.
5. Once browser checks pass, the target is an invite-only preview hosted independently of Socio's PC, with a stable URL Socio can send to Cupsey. Make joining quick from a fresh browser session. Public matchmaking and the 24/7 feed are follow-up work.

### Source paths

Paths below are relative to this docs folder. Use the existing projects as read-only references.

- [Fantasy room creation, join, pick checks, and lock](<../../../Archive/FANTASY - WAIVER/waiver/src/fantasy-game.js#L112>)
- [Fantasy draft UI](<../../../Archive/FANTASY - WAIVER/waiver/public/fantasy-v3.js>)
- [MemeTeam card schema and sample pool](<../../../../Codex/2026-11-29/new-chat-2/memeteam-settlement/src/lib/catalog.ts>)
- [MemeTeam edition mapping and draft pool selection](<../../../../Codex/2026-11-29/new-chat-2/memeteam-settlement/src/lib/game.ts>)
- [MemeTeam discovery and eligibility for later live-pool work](<../../../../Codex/2026-11-29/new-chat-2/memeteam-settlement/src/lib/discovery.ts>)

### First browser checks

- Open the host and invitee in separate browser sessions. Join from the invite and confirm a third session cannot take a seat. Both players see the same frozen pool, displayed stats, active picker, and pick clock.
- Finish all ten picks. Check that an out-of-turn or duplicate pick leaves the board unchanged, every accepted pick reveals in both views, and the stage effects leave the clock and controls readable.
- Compare both revealed starting fives with both arena lineups card by card. Check that commitments stay hidden before the shared reveal and that the CHILLGUY outcome is readable in The Trenches.
- For hosted QA, repeat invite entry from a fresh browser at the stable URL. Capture one lineup-reveal screenshot and a short reveal-to-CHILLGUY clip.

### Ownership and status

Claude starts this preview build. Codex retains planning, reuse coordination, and preview QA. Grok's report supplies temporary sample ideas. This docs update records the supplied CHILLGUY example. The full report was not located in the available project files, so the rest of its roster still needs to be sourced from the report.

## Earlier planning

Attention Wars was selected as the destination for Draft Night's starting five. This build brief narrows the first preview to the private draft, lineup carryover, and a demonstration of the simultaneous reveal.
