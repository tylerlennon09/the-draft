# The Draft — AI Handoff

## 2026-12-05 — Hosted on Render

**Stable URL:** https://draft-night-n3zc.onrender.com (create a room there, send the invite link). Repo: https://github.com/tylerlennon09/the-draft (public). Render service `draft-night` (free plan, Blueprint from `render.yaml`, auto-deploys every push to `main`).

- **Making changes:** edit, commit, `git push` to `main`; Render rebuilds in under a minute. Service settings live in `render.yaml` (Blueprint-synced).
- Free plan sleeps after ~15 min idle (first load ~50 s) and restarts clear open rooms.
- Hosted QA passed 2026-12-05 from fresh browser contexts (desktop host, phone invitee): invite join, third seat refused, out-of-turn 409, ten picks, identical lineups/editions in both views, hidden commitment, CHILLGUY payoff in both views. Screenshots: `docs/qa/*-hosted.png`. The reveal-to-CHILLGUY clip is still to capture.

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
1. **Hosting:** the server needs one long-lived Node process (SSE plus in-memory rooms, so not serverless). Render, Railway, or Fly with one instance would all work. None of them is set up on this PC, `gh` is not logged in, and no deploy CLI is installed. Tyler needs to choose a host and log in, or create the public GitHub repo, before there can be a stable URL for Izak.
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
5. Once browser checks pass, the target is an invite-only preview hosted independently of Tyler's PC, with a stable URL Tyler can send to Izak. Make joining quick from a fresh browser session. Public matchmaking and the 24/7 feed are follow-up work.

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
