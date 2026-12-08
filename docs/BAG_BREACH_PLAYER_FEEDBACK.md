# Draft Night player feedback pass

Start from PR #11 at ca277aa and this brief. Build on a fresh review branch. Socio played V2 and likes the core loop. Keep the five-pick draft, direct movement and switching, and teammates following and firing on their own. Keep the current draft format and pace unless a specific usability problem shows up.

## Combat and controls

- Make basic attack obvious from the first moment of control. Put a visible Attack button and its desktop keys (mouse click / Space if unchanged) near the controlled coin's HUD and distinguish it clearly from the tier-based Candle action. Show the touch equivalents. Keep the wording consistent in the first-run hint, pause controls and active HUD. Teach it in one small prompt that retires after the first successful attack.
- Improve the arcade feel. Show where the attack is aimed, when it is ready, what connected, and why an attack was blocked. Use a short impact reaction, readable HP changes and a distinct elimination cue. Give the player credit in the feed and recap when they finish a coin. Keep feedback quick and legible through effects. The goal is responsive combat with understandable outcomes.
- Keep the existing autonomous follow and fire behavior. Make basic squad orders easy to find and use. Give Follow or regroup a clear one-action path, and make Move show which coins are going where before committing on touch. Keep advanced options out of the primary HUD. Check switching while moving, aiming and giving orders.
- On a deliberate switch, if your side carries the bag, transfer it to the newly controlled living ally. A planted bag stays planted, a dropped bag stays where it fell, and switching after the carrier is eliminated must still require recovery. Define a consistent range/line-of-sight rule so switching cannot teleport the bag across sites or through cover. If transfer is out of range, have the carrier follow or offer a clear Take Bag action and label who has it. Cancel ongoing plant/defuse cleanly. Synchronize the objective HUD and escorts immediately. Test close, distant, blocked, eliminated and enemy-carrier cases.

## Pause and settings

- Add a visible Pause button and Esc support. In the client-side bot arena, pause the simulation and all match timers together, including bot movement, hazards, charge/cooldown, plant/defuse progress and the round clock. Clear held inputs on open/close so nothing fires accidentally, and resume without a time jump. The shared live draft stays on its server clock.
- Put Resume, Controls, Current Coin, Settings and Home or Back to Starting Five in the menu. Confirm if leaving loses match progress. Current Coin shows role, tier and attack in plain language. Start with settings the player will actually use: sound, camera and reduced effects if supported. Check the menu on keyboard and touch.

## Winning, recap and history

- Make the win feel earned. End on a clear result, score, and brief coin-of-the-match moment. Use actual match events to pick contributors, e.g. “$ELFONT secured the bag” for a completed plant or “$PMC shut the door” for a decisive hold with measurable defensive contribution. Give neutral copy when no event fits. Avoid price or profit language.
- Show round outcomes, eliminations, damage, plants/defuses and the standouts with their coin art. Add a lightweight recent Match History stored locally on that browser, including date, outcome, squad and recap. Keep it bounded and prevent duplicate entries from reopening a result or rematching. Skip accounts, ranked records and currency. If time remains, add one tiny optional easter egg in the result or homepage that never interrupts play.

## Bright homepage and readable site

- Replace the current split hero with the arena as a full-bleed backdrop. Use real game footage or a lightweight scripted scene plus a fast still fallback. Compose the layout around a single large Play Bag Breach action, a short hook and readable text over a light or translucent surface. Keep friend draft and Resume available with the existing solo arena disclosure. When Play is clicked, transition quickly from the arena into the draft, e.g. camera settles on five slots and the draft opens. Use a quick fade or instant navigation on reduced motion and allow the user to skip. Never delay room creation on media.
- Move the site toward bright daylight, warm whites and clean mint with dark readable type. Use tiny vibrant accents for critical actions only. Apply the palette consistently to Home, draft, pause, recap and history. Give the arena brighter lighting while preserving enemy and friendly separation, hit indicators and candle warning contrast. Use bigger plain-language labels for main actions, the current pick and objective. Check small phone screens and visually compare against V2. Keep the existing draft layout if it reads well.

## Bring your own contract address

- Add an optional Add a coin by CA action in draft setup, before the room starts and the clock runs. Accept a Solana mint only. The server validates it and looks it up through DexScreener using a fixed service endpoint. Confirm the chain and exact token mint, pick a suitable pair by liquidity, and show ticker, name, art, source and cap availability in a review card before the user confirms. Handle invalid addresses, duplicate mint, no pairs, missing data, wrong-chain results and rate limits clearly. Unknown cap is distinct from zero, and do not substitute FDV under a market-cap label.
- Include confirmed coins in that room's private draft pool. In a shared invite draft both players see the same frozen room board. Use existing role/tier policy with a documented fallback for missing cap, and cap custom additions modestly so the draft stays readable and fair. Keep the global board separate. Freeze the customized pool before the first pick, preserve CA identity through lineup, arena and recap, and keep normal draft creation working if Dex is down. Cache repeated lookups and sanitize metadata. No wallet connection or trading flow is needed.

## Review

Deliver one PR and an exact-build preview. Test a fresh player finding Attack on desktop and touch, range-bounded bag switching, pause/resume mid-round and during an objective, a complete match and recap, plus valid and invalid CA additions in solo and shared drafts. Show the new homepage and Play transition in a short clip, and report real-device versus emulated testing clearly. Run the suite and add focused tests for pause timing, bag switching and custom pool validation where appropriate. Keep merge and deploy pending Socio's review.
