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
