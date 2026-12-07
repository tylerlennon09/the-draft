# Bag Breach

Draft five coins. Plant the bag or stop the breach.

## Flow

Home → **Play Bag Breach** → solo draft vs Bot 1 → **Starting Five** → **Enter Bag Breach** (`/breach.html?room=<id>`).
Back: arena → Starting Five (asks *Keep playing / Leave round* mid-round) · Starting Five ↔ read-only draft review · draft/lobby → Home (a live draft asks first; the clock keeps running).
Invite rooms draft head-to-head on the existing 40 s clock and end on the Starting Five with **Practice Bag Breach**: your five against Bot 1 playing the other player's five. Nothing is shared or scored. Old `/arena3d.html` links redirect to the arena.

## Where to tune

| What | File |
| --- | --- |
| Solo pick clock (25 s), reveal (1 s), opening beat (1.5 s) | `src/room.js` `SOLO_PREVIEW` |
| Bot 1 draft (rank + role mix) | `src/bot.js` `botPick` |
| Five arena roles and the draft-role mapping | `public/roles.js` (card, lineup, Starting Five and arena all read this) |
| Round timings, win conditions, side swap, decider | `public/breach-rules.js` (pure, tested in `test/breach.test.js`) |
| Map, combat, AI, camera, controls | `public/breach.js` |

Roles: Runner (fast, plants 35% faster), Entry (first hit on a new target lands harder), Brawler (more damage inside 5 m), Anchor (40% less damage standing still, defuses 30% faster), Marksman (long range, heavy shots, accurate only standing still). Market numbers never change how a coin plays.

Controls (full list under **?** / **H** in the arena): WASD or the left stick moves; mouse aim + click / Space, or the Fire button, fires; E or the action button plants, defuses or picks up; **F / Pass bag** passes the bag to the nearest teammate or takes it from them; 1–5 or a roster tap switches coin; **Move** (Z, right-click, minimap) sends the two teammates nearest the mark (Shift or **All 4**: everyone; on touch the marks wait for **Send 2**); X holds; C escorts the bag carrier.

First-round prompts show once per side and are remembered in `localStorage` (`bb:coach:attack`, `bb:coach:defend`); clear those keys to see them again.

Round: 3 s prep, 90 s to plant (60 s in the decider), 3 s plant, 25 s after a plant, 5 s defuse. You attack round 1, sides swap for round 2 with the same lineups, and a 1–1 split plays one deciding round where the side with more coins standing across both rounds attacks (round 1's winner on a tie).

## QA hooks

`window.__bb` exposes round, match, bag, units, fps, shot counts, `offMap` (share of the frame outside the map), `hud` (bag line, Next line, Escort target, Pass label, prompts), `orders` (each teammate's order and who Escort follows) and `feedLog`. Add `?qa` to the arena URL for `__bb.qa.teleport/hp/freezeBots/clock/speed/botSite` (used by the playthrough scripts, never linked from the UI). `?touch` forces the touch controls on a desktop browser.

## Known limits

- One map, solo only. Invite rooms play practice against Bot 1; there is no shared 3D match yet.
- A refresh or leaving mid-match restarts the Bag Breach match from round 1 (the draft and Starting Five are kept server-side; the match is client-side).
- Bot 1's defense is strong against a carrier who runs ahead of the squad; balance has had one tuning pass. A Runner carrying the bag outruns its escorts, a defending Marksman covers mid end to end, and the A lane door is a 3 m choke: see the feel-pass notes in [BAG_BREACH_PLAYTEST.md](BAG_BREACH_PLAYTEST.md).
- The server still contains the old Attention Wars engine (`src/match.js`, `/commit`, `/rematch`, `/enter`) because the room tests use it; no screen links to it any more. Removing it is a separate cleanup.
- Three.js loads from the jsDelivr CDN.
