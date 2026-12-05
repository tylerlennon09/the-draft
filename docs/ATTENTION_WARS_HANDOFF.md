# The Draft - preview pass before Cupsey

## Next implementation pass for Claude

Start from this branch's five-exchange implementation. The rest of this document records the original pass. Use the alias rule in AI_HANDOFF.md across all files and media.

**Verified deployment state:** Render /healthz reported 662b376. That commit on main reverted the five-exchange pass (402a14e). A normal merge of this branch cannot restore the reverted files. Build and test on this branch. When approval comes, prepare a fresh branch from then-current main that restores the reverted feature and applies the tuning commits. Check the resulting diff and verify /healthz after deployment. Preserve branch work and do not force-push or deploy during development.

### Make the draft matter in a full match

- Start from the existing five-card, five-exchange game, simultaneous commitments, persistent control, and stance resolution. In the current rules an unattended enemy-held location flips to any card, so trading uncontested claims can preserve a leader's margin while most draft abilities never fire. CHILLGUY's current payoff message is cosmetic in that situation.
- Implement a small, provisional tuning rule: when a card attacks an enemy-held location alone, compare its existing power calculation (with its own applicable ability, without a stance matchup bonus) against that location's standing defense. Try defense 5 as the initial value against the sample pool. It takes strictly more than defense to flip; a tie holds. Neutral locations are still freely claimable. With two arrivals, use the existing clash rules. Preserve the opening REMIX threat rules independently.
- Give CHILLGUY a narrow exception or bonus at The Trenches against unattended standing defense. A 4-Hype ordinary card should fail there; CHILLGUY should succeed. An opposing commitment there removes that edge and sends it through the normal clash. Update the same ability description on the draft board, hand, projected power, reveal, and recap. Show which number or ability decided a takeover; represent a blocked raid visibly too.
- Treat those numbers as initial tuning, not settled balance. Test a spread-out match and a match where a trailing player actively contests. Avoid a defense so large that a low-Hype draft becomes doomed. Keep the opening information readable: ownership, standing defense for held targets, and whether your current card can beat it if nobody arrives.

### Check these before handing back

1. An ordinary low-power card can claim a neutral location; the same card cannot flip an unattended enemy-held location. A strong card can. A tie holds. Verify CHILLGUY's conditional win and a counterplay where an opponent shows up and wins. Match recap should credit the actual takeover card and exchange, even if a later card simply defends that location.
2. Play a full two-seat draft and match on desktop and at 360 CSS pixels, using Socio and Cupsey or Bot 1 and Bot 2. Check the last pick reliably reaches Starting Fives without a reload, the sticky dock keeps the lock button reachable, commitments stay hidden, and final result and rematch work. Run npm test. Report the exact matches played, scores, clashes, and what the losing player could have done.
3. Keep the sample pool for this tuning pass. The public-facing vision remains fresh Pump.fun launches with real thumbnails. If a verified fresh batch is already available, use it for the candidate; otherwise leave it labeled and keep live ingestion for later. No extra Grok pass needed.
4. Re-record only after the mechanic works. Show Draft Night's pick reveal, the five lineup cards carrying into the arena, and a late card winning a spot another card would have failed to take. Keep the clip readable at real speed for the deciding move. Return the tested branch and clip for review before changing main.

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


