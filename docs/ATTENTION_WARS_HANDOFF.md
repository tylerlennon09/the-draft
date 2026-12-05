# The Draft - preview pass before Cupsey

## Next task: solo practice from the homepage

The hosted build requires two people. Add a prominent **Play vs Bot** action alongside **Create private room** so a visitor can try Draft Night and Attention Wars immediately. Keep the live private-invite flow available.

- Start with the same frozen sample pool and snake draft. The bot fills seat two automatically, makes legal picks with a short delay, and goes through the same reveal UI. A solo player can choose a name or use a generic default. Use Bot 1 for the automated opponent. No real names in fixtures, assets, or clips.
- Carry both starting fives into the existing five-exchange Attention Wars match. On the server, have the bot choose one unused card, a location, and a stance using public state only. Let it contest held territories and use card abilities where useful. Compute and lock its move independently of the human's hidden commitment. Reuse the existing room, draft, and match transitions. Keep actions idempotent across reconnects and ensure a rematch resets bot state and works without another invite.
- Verify from the homepage in a single fresh browser session: join without an invite, complete ten picks, see both fives, finish all five exchanges, and rematch. Check 360px and desktop. Separately smoke-test the two-human invite flow. Add focused tests where existing coverage leaves gaps. Open a PR for review before deploying.

Reviewed December 5, 2026 on [Render](https://draft-night-n3zc.onrender.com). Start from the existing [repo](https://github.com/tylerlennon09/the-draft) and read docs/AI_HANDOFF.md and docs/PROJECT_BRIEF.md. The hosted section supersedes the older hosting blocker. Do this work on a feature branch for local review. Pushing main deploys automatically, so wait for Socio to approve that step.

## What I saw

I opened a private room in two tabs, joined by invite, drafted all ten picks, and resolved an exchange with the exact drafted cards. Both tabs reached 5/5 and Draft complete but stayed on an earlier pick reveal during rapid consecutive selections. Reloading each tab restored Starting Fives and Enter Attention Wars. Treat the exact cause as unverified. Reproduce with quick manual picks, normal pacing, final-pick expiry, and refresh during the reveal. The final lineup and entry button should always be reachable on both clients. Have the settled server phase win over stale presentation state, and ensure a refresh recovers the current phase.

The stage lights, pick clock, snake order, and shared board sell the event. The board has 16 sample cards with fixture art and stats. In the arena, three similar colored panels, a control strip, and the five-card hand make the experience feel like a rules screen. The result reads "Preview exchange only" and offers "Run another exchange." That is the main product gap. I tested desktop, and the previous handoff documents its own phone checks.

## Build the next playtest

1. Make Attention Wars a complete, short match. Proposed baseline to tune locally: five exchanges, each drafted card playable once (the visible opening REMIX threat must stay a legible telegraph and leave the card playable). Persistent control across exchanges. An uncontested commit claims a location, a won clash flips it, and a tied clash leaves prior control intact. After five exchanges, most locations controlled wins, with an explicit draw when equal. Keep current stances and ability math for this pass. Display held locations and remaining exchanges before every choice. Save the card recap so players can see which pick made the difference. Prefer a same-lineup rematch over resetting a single unrelated exchange.
2. Make the first turn playable without an explanation on a call. Show the objective and whose territory each location is at a glance. Give a clean pick-card  target-location  choose-stance flow with visible current selection and a one-line reason a card fits. Keep the opponent commitment hidden until both lock. At reveal, show each card arriving, stance/ability firing, and who took the location, in that order. Summarize the result in plain language and show the math on demand. This is the attack-feedback lesson from MemeTeam applied to control changes.
3. Give the arena a spatial identity. Compose one district with three recognizable destinations and depth, using a lightweight perspective scene or original layered art with animated ownership lighting. The Feed should read as a wall of social posts, The Trenches as a launch floor, and The Group Chat as a stack of incoming messages. Make the ownership change obvious on mute and with reduced motion. On phone, keep the active hand and lock button accessible while all three locations are reachable. Keep the stage, but bring the big pick reveal and full lineup reveal forward. Surface role/ability on the draft board so choices have a purpose.
4. Keep the existing fixture pool for game tuning. For the Cupsey candidate, use a dated frozen batch of verified recent Pump.fun launches if source data is available, with actual coin thumbnails and exact mint identity. If unavailable, label the pool once as a sample and prioritize shipping the gameplay pass. Market cap stays flavor. Full 24/7 ingestion and public matchmaking are follow-ups.

## Verify before sharing

- Two fresh browser sessions, one desktop and one phone-sized, go from invite to ten picks, lineup reveal, and a match result without reloading. Separately verify that refresh recovers the current room phase.
- Run a normal close match and a late-pick swing match. The player can explain why the game swung and why holding a different location was a credible option. Avoid tying the review to CHILLGUY specifically.
- Run npm test and cover the new phase transition, card reuse, persistent control, late win, and draw where existing tests leave gaps.
- Then record a short real gameplay clip: pick on stage  starting five  final exchange  territory flips and the result changes. Bring Socio the build and clip for review before deploying main or sending anything.


