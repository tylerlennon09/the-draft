# Bag Breach playtest and feel pass

Baseline: PR #8 at 5812e06. Review the same scenario on the baseline and the revised build. Record one unassisted run on desktop and one on a phone with real touch. Keep the frozen board and 25-second solo clock for these comparisons.

| Priority | What to change | What the playtest should show |
| --- | --- | --- |
| 1. Opening camera | Bias the follow camera inward at both spawns and ease into its usual view as play moves toward mid. Give the spawn exits, Site A and Site B distinctive silhouettes and directional markings in the world. | The first camera frame shows a way forward and the controlled coin. Space beyond the map occupies less than 15% of the opening frame at both spawns. A new player can name a route to one site without opening squad view. |
| 2. First round instructions | Start with three device-specific prompts for move, fire and objective. Keep the full controls under Help. During play show where the bag is and give the next relevant action. | New players can move, switch, and start a plant without reopening the help panel. |
| 3. Carrier and orders | Let a player give the bag to a nearby ally deliberately, and show the carrier and controlled coin separately. Preview where the squad will go before confirming Move on touch. Verify who Escort follows after a switch. | Start with a Brawler, switch to a Runner, pass the bag, send two teammates ahead through a flank and reach a site with support. The HUD explains who has the bag at each step. |
| 4. 3D identity and fights | Give each site a clear landmark, varied cover silhouettes and stronger material separation within the current palette. Keep real ticker faces prominent. Add clear shoot, blocked, hit and incoming-direction feedback. | At a glance, players tell which coin is theirs, what hit them and which cover broke sight. Holding a corner and sending support produces a visibly different fight from rushing alone. |
| 5. Draft readability | Put the role badge under the ticker and the gameplay trait on its own line. Keep pick status away from the ticker. Make the selected detail answer why the role matters when attacking or defending. | Scan all five roles without opening cards. At 360px and 390px, check the longest ticker, role trait and pick badge in a full board after pick ten. |

## Run the same scenarios before and after

1. First run with no QA hooks. Time from Home to first manual lock, from spawn to first purposeful movement, and from spawn to first plant attempt. Record every unintended Back, Help reopen, accidental pick, and moment where the player cannot tell what to do next. Capture draft pick one, Starting Five, both spawns, and the first fight.
2. Rerun with the same two lineups on desktop and phone. Attack once through mid alone and once through a flank with Escort and a deliberate carrier handoff. Record the route, time to first contact, teammates still within support range, whether the plant started, and why the fight ended. Check squad movement and camera before touching bot health or damage.
3. Run the side swap and a decider, then rematch. Check mouse and touch input, Back to lineup, visible close actions, long text, and the invite-only practice label. Use QA hooks for repeatable round edge cases after the normal runs.
4. Review short paired clips at the same points and keep changes that improve the first attempt. Record observations separately from passing unit tests. Compare the first fight at normal speed and judge whether the player can see, decide, and act in time.

## Feel pass 1: what changed and what the runs showed

Build: `claude/bag-breach-feel` on top of `codex/bag-breach-feel-review` (b1198c3). The draft, the 25 s solo clock and the card layout are unchanged.

### Changes

| Priority | Change |
| --- | --- |
| 1. Opening camera | The follow camera knows where the map edges are. Near an edge (both spawns) it slides the look point inward and keeps the controlled coin inside the middle 55% of the frame; toward mid it eases back to the usual view. Phones in portrait look more steeply down. Painted routes leave the attack spawn: **A LONG** (gold), **MID** (cream, splitting to A and B at the mid door) and **B LONG** (green). Site A is warm (gold dashed ring, hazard stripes, crates, a water tower behind it, an **A** board on its entrance wall); Site B is cool (green ring, tiles, sandbags, a radio mast with a blinking light, a **B** board). Walls are pale concrete with a dark footing and an outline; waist cover takes a shape by place (crates, sandbags, jersey barriers, barrels). Coin faces are 20% larger and tilt toward the camera. |
| 2. First round | The controls wall no longer opens on first spawn. Three short prompts (Move, Fire, Objective, worded per device) tick off as you do each one and retire; they show once for attack and once for defend. A **Next** line under the bag status always says what to do now (carry, pass, take, plant, defuse, recover). Full controls stay under **?** and **H**. |
| 3. Carrier and orders | **F** / **Pass bag** hands the bag to the nearest teammate in reach (4.5 m, in sight); pressed by a non-carrier it takes the bag from a teammate in reach, or calls the carrier over. Your coin wears a cream arrow and a **YOU** tag; the carrier wears a gold halo and a **BAG** tag; the roster and your card say who carries it. **Escort** names who it follows (the carrier, or you); the coin you switch away from now keeps the squad's order instead of freezing on Hold. **Move** sends the two teammates nearest the mark (never a teammate carrying the bag) so two keep escorting; Shift (or **All 4**) sends everyone. Marks show the path each teammate will walk. On touch, Move places the marks and waits for **Send 2**, **All 4** or **Cancel**. |
| 4. Fights | Solid tracers (thicker on a hit, coral when aimed at you), a muzzle flash, and an impact that says what happened: a burst and damage number on a hit, a dust puff on a miss, a gold chip and **Cover** when waist cover took the shot, a grey chip and **Blocked** when a wall stopped it. When you are shot at, a coral arrow around your coin points at the shooter and the screen edge flashes on a hit. A quick tap of fire always fires once. |

### Measurements (QA hook `__bb.offMap`, share of the frame outside the map, 2 s after spawn)

| Viewport | Attack spawn | Defend spawn |
| --- | --- | --- |
| Before, 1280×720 | ≈ 33% (estimate from the frame) | site frame, edge visible |
| 1280×720 | 12.5% | 14.0% |
| 1366×800 | 12.2% | 14.0% |
| 390×844 phone | 7.7% | 10.0% |
| 844×390 phone landscape | 14.2% | 14.5% |

### Rush vs push, same lineup, before and after (balance.js, room V8bmMDZH, 4 runs each, QA speed ×3)

| Build | Solo rush (squad holds at spawn) | Coordinated push (Escort, carrier waits for 3 teammates) |
| --- | --- | --- |
| Before | 0/4 wins, 0 plants | 3/4 wins, 1 plant, 0.8 defenders left |
| After | 0/4 wins, 0 plants | 3/4 wins, 2 plants, 0.3 defenders left |

Coordination still decides the round, so bot health, damage and the defence were not changed.

### Scenario runs (observations, not unit tests)

The scenario was driven from Home with real input only (keyboard and mouse on desktop; touch through the stick, roster, Pass bag, Move, Send 2 and Fire on a 390×844 phone): spawn as the Brawler carrying the bag, switch to the Runner, take the bag, send two teammates up A long, reach Site A with support.

- Every run, both devices: no console errors; Help never opened; the prompts showed and ticked; after the switch the HUD read *$Brawler has the bag · F takes it* (touch: *Pass bag takes it*), Escort read the Brawler, and the three escorts followed the Brawler while the Brawler escorted you; after F the bag moved to the Runner and every escort re-anchored on the Runner; Move changed only the pair, and on touch nothing changed until Send 2.
- Desktop reached Site A carrying the bag with support in 2 of 8 scripted runs (two and one teammates within 6 m); the plant was interrupted both times. Touch runs (2) did not reach the site.
- Where the scripted pushes died: (1) the Runner carrying the bag outruns its escorts down mid and meets the defenders' Marksman, who covers the whole mid corridor; (2) the A lane door is 3 m wide and a full squad stacked in it loses to three defenders in cover. A split (two flank, two escort) lost every scripted round; the full escort push through mid wins 3 of 4. Worth a human run before any change: a wider lane door or a second cover piece outside A would be a map change, not a bot change.

### Clips

Clips are review files, not committed. Paired clips from the same script (Home → draft → Starting Five → round 1 opening → defend spawn): `before-desktop.webm` / `after-desktop.webm`, `before-phone.webm` / `after-phone.webm`, with matching spawn stills. Scenario recordings: `after-desktop-scenario.webm`, `after-touch-scenario.webm`.

## Final polish (PR #10): what changed and what the runs showed

Build: `claude/bag-breach-final` on top of `codex/bag-breach-final-handoff`. Bot health, damage, speed and defence posts are unchanged.

### Changes

| Area | Change |
| --- | --- |
| Escort | Escorts sprint to catch up when they fall more than 3.5 m behind the carrier and hold a shape set by the carrier's heading (two beside, two behind). In a door they take the nearest open spot a body apart, so the squad files through instead of piling onto the bag. While the carrier stands on a site, escorts step in front of it toward the nearest known defender. |
| Cues | The Next line says *squad catching up · n of m with you* when fewer than two escorts are within 6 m, and *clear Site A first · $X is close* while the carrier is on a site with a defender in sight within 7 m (a hit cancels a plant). |
| Map | One mirrored pair of waist crates just outside each lane door (6.5, ±15.9). A mid pillar was tried and removed (no gain). |
| Labels | Bag, Escort, Pass and the roster/tag BAG and YOU flags repaint on the same frame as a switch, pass, take, drop or pickup (76 of 76 checks agree on desktop and phone). |
| Touch | The stick releases on lost pointer capture, window blur and tab hide. At 360–390 px the order bar stays one row, and the coach prompts and Move confirm sit above the unit tags. |
| Invite | Home, the lobby, the join screen and the invite Starting Five say friends draft together and the arena is solo practice against Bot 1. |
| Load failure | If Three.js or WebGL fails, the arena shows *The arena didn't load* with **Back to lineup** and **Reload**; after 20 s a still-loading note appears. |

### Normal-speed runs (real time, no QA time scale)

Scripted from Home with keyboard/mouse (1280×720) or Chromium touch emulation (390×844; not a real phone): draft through the UI, switch to the Runner in prep, take the bag, send two up A Long, wait at the lane gates and on the catching-up cue, then go in with two escorts.

| Run | Result |
| --- | --- |
| Batch on API-drafted rooms (7 rooms, A and B, PR head behaviour) | Push planted in 18 of 19; won 8. Solo rush (2 rooms) planted 1 of 8, won 0. |
| UI-drafted, desktop, carrier plants on arrival (PR head) | Reached Site A with 3–4 teammates in 8.5–9.3 s; 1 of 3 plant attempts, 0 completed. Two defenders were already on the site 2 m away. |
| UI-drafted, desktop, clear the site first (this build) | 3 of 3 started a plant (one by a teammate), 1 completed. Next run set: 2 of 3 started, 1 completed. |
| UI-drafted, touch (emulated), clear the site first | Reached Site A with 3 teammates both runs; 1 of 2 started a plant, 0 completed. |

A far-site rotation delay for Bot 1 was tried and removed: 6 of 6 plants with it and 6 of 6 without.

### Remaining

- With the lineup the UI draft produces (Bot 1 holding A with an Anchor and an Entry on the plant spot), a coordinated A push reaches the site together and trades about evenly; the plant completes about one time in three on desktop and was not completed on emulated touch. A human run decides whether that is the right difficulty.
- Full Escort up A Long or through mid still loses to a strong lineup more often than the split push.
- No real phone or cellular network was available; touch is Chromium emulation.

## V2: live board, tier candles, HUD and cameras

### What the playtests changed

- **Lineup type matters more than tier.** QA speed ×3, A and B pushes, same scripted player:
  - Mixed lineup (1 Red Sweep, Wick Runner, Wick Anchor, 2 Flush): planted 5/6, won 3/6.
  - Role-blind high-cap lineup (2 Red Sweeps, 3 Flush, no Anchor): planted 0–1/6, won 0/6.
  - Same high-cap lineup with candles turned off for both sides (`__bb.qa.noCandles()`): won 0/8.

  So candles weren't the cause; a five with no Anchor and a Runner that outruns the squad loses. The draft's lineup
  line lists the open roles while you pick.
- **Red Sweep was too swingy.** In a normal-speed run, one bot Red Sweep caught four attackers bunched on A Long and
  decided the round 12 s in. Changes:
  - blast is now 60 at the centre and 30 at the rim (was 70/38);
  - teammates step out of an enemy ring after 0.2–0.4 s (was 0.3–0.54 s).

  The re-run with the same script planted and won the round 4v1.
- **Touch candle button** hid its charge count ("Red Sweep left"); it now reads "Red Sweep / 1 left".

### Full loop (Home → draft → Starting Five → R1 attack → R2 defend → final → Rematch)

`fullloop.js` runs it with UI clicks and taps, using QA hooks only to teleport and to speed up the bot's plant.

| | Desktop 1280×720 | 390×844 touch (emulated) | 360×740 touch (emulated) |
| --- | --- | --- | --- |
| Draft by UI, tier chips, pool label | pass | pass | pass |
| Switch to Runner, take bag, plant A | pass | pass | pass |
| Result + play summary | pass | pass | pass |
| Side swap, defuse B | pass | pass | pass |
| Final, Rematch to 0–0 | pass | pass | pass |
| UI taps fire or order | none | none | none |

Home: Play loads in under 100 ms and sits above the fold at 1280×720, 390×844 and 360×740. The replay plays only
when it is on screen; with reduced motion it stays a still.

Outage: with `BOARD_LIVE=0`, `/healthz` says fallback and rooms get the saved board, labelled "Saved board from
2026-12-06… caps are not current".

**Real phones:** none available in this session. Every touch result above is Chromium device emulation.

### Cameras (same room, same push, normal speed)

- **Close third-person** (default): your five, the bag and an enemy Red Sweep ring all fit in frame. Labels are
  readable.
- **High**: more of the site, but coins are smaller.
- **First-person** (desktop only, K): fine for aiming. You lose sight of your other four and lean on the minimap,
  and nearby crates fill the frame.

Recommendation: keep close as the default, with high and first-person as options.

## Player feedback pass and the 24-hour challenge

These changes follow docs/BAG_BREACH_PLAYER_FEEDBACK.md. The leaderboard has its own write-up:
docs/BAG_BREACH_LEADERBOARD.md.

### What changed

- **Attack is a visible control.**
  - An Attack button with a cooldown ring sits in the dock, and on touch the fire button is labelled Attack.
  - Until your first hit, a one-time prompt points at Attack.
  - When an attack doesn't land, a short line says why: a wall, cover, out of range, or "Can't attack while planting".
  - Arcade feedback: a squash on hit, a takedown banner, and feed credit "You took out $X with $Y".
- **Orders.**
  - Regroup (C) pulls the squad onto you, or onto the bag carrier.
  - Move on touch keeps its preview and confirm step.
- **Bag on switch** (`bagOnSwitch`):
  - within 4.5 m with a clear line, the bag hands over;
  - farther away, the carrier brings it to you;
  - an eliminated carrier or an enemy carrier doesn't transfer.
- **Pause menu** (P or Esc).
  - The round clock, objective timers and bots all stop. The sim uses a fixed 60 Hz step with no catch-up after a pause.
  - The menu shows the current coin.
  - Settings: sound, reduced effects, camera.
  - Buttons: Controls, Match history, Leave.
- **Recap.**
  - Final score and a coin of the match, with its art and a reason: "secured the bag", "shut the door" or "led the squad".
  - A per-coin table of takedowns, damage and bag work, plus your own line.
  - The round list.
  - Local match history: the last 20, kept in this browser, never duplicated by a reopened result or a rematch.
  - Easter egg: tap the coin of the match five times.
- **Home.**
  - The arena is a full-bleed backdrop behind a light panel with one large Play button. Friend draft, Resume and
    "Add a coin by CA" sit below it.
  - Play shows a short five-slot transition you can skip. On reduced motion it fades instead. Room creation never
    waits for it.
- **Daylight palette** across Home, draft, Starting Five, the arena HUD, pause, recap, history and the leaderboard.
  - Warm whites, clean mint, and dark type.
  - Strong colour only for Play, Attack and the red candles.
- **Brighter arena.**
  - Light sky, fog, ground and walls.
  - Allies stay green, enemies orange, and crimson stays reserved for candles. The minimap was recoloured to match.
- **Add a coin by CA.**
  - The player pastes a Solana mint. The server looks it up on DEX Screener and shows a review card. The card
    shows the market cap, never FDV; a missing cap shows as unknown.
  - The host adds the coin. Up to 2 coins per draft, each replacing one of the lowest-cap board coins.
  - The board for that room freezes before pick 1, and both seats see it. The global board never changes.
  - EVM and malformed addresses are refused before any request is made.
- **Home replay footage** was re-recorded in the bright arena.
  - It is a scripted run in the real engine: the Runner's path along A Long is scripted. The escort AI, the plant
    and the HUD are live.

### Checks (Chromium via Playwright, desktop 1366×820 and 1280×720, phone emulation 375×760)

| Check | Result |
|---|---|
| Attack prompt | Placed over the Attack button; clears on the first hit. |
| Pause mid-round | Clock 88.85 → 88.85 over 1.5 s paused, then counts down again after Resume. |
| Bag switch, ally 2 m away | Bag handed over: "$GORF handed the bag to $PINU". |
| Bag switch, ally 14 m away | "$PINU is bringing you the bag · 14 m away". Blocked line and eliminated carrier are covered by unit tests. |
| Full solo match | 2–0 → recap with coin of the match and table; exactly one history entry. |
| Scored run | Real play, no QA helpers in scored mode. Server-scored loss, 30 points; provisional rank #1 shown in the recap. |
| Organizer flow | Seed → simulated closeout → three flagged runs cleared or excluded → confirm → test addresses → unit switched to SOL for 2nd → test signature recorded. The same signature again is a no-op; a different one gets 409. |
| CA, EVM address | Refused with an explanation; no DEX Screener request. |
| CA, real mint | Found on DEX Screener with its market cap. The solo draft board kept 16 cards, with the coin badged "Added by CA". |
| CA, shared draft | Covered by unit tests: both seats see the same board, the coin can't be added after the draft starts, and only the host can add. Not clicked through in a browser. |
| Leaderboard on a 375 px phone | No horizontal overflow. |

**Real phones:** none available. Every touch result is Chromium device emulation.
