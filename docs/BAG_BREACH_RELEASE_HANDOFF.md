# Bag Breach final release pass

Start from this branch, based on PR #14 head ff28ede. Check for newer approved work before branching and preserve the full stacked feature diff. Deliver the work in the real site and one reviewable PR. Preserve Bag Breach's vertical arena, current visual identity, five-coin draft, auto-entry, and Home scoreboard. This is a finishing pass across feel, accessibility, challenge integrity and launch readiness.

## Compare, measure, then improve

Record a baseline of Home, draft, first contact, first plant, side swap and recap. Compare the same tasks after changes. Use Pudgy World for immediate play and the first-screen hook, and audit BONK and another established meme-coin site for CTA hierarchy, share previews and brand voice. Use public audience metrics if claiming rankings; visual examples alone do not establish performance. Use Riot's beginner guide for first-round clarity and Valve's Counter-Strike 2 materials for responsive input and distinct shot, hit and objective cues. Inspect actual public surfaces. Document one actionable observation and one Bag Breach adaptation per reference, plus what was measured vs. subjective. Use original assets, layouts and game rules.

- https://www.pudgyworld.com/
- https://bonkcoin.com/
- https://playvalorant.com/en-us/news/announcements/beginners-guide/
- https://www.counter-strike.net/cs2

## Make the existing game feel finished

- Keep the full-screen gameplay Home, orange Play, right-side challenge and current palette. Tighten alignment, spacing and type, mobile stacking, button states, layout shift, media loading and reduced-motion fallback. Keep the play route clear at a glance and readable over gameplay. Keep real entrants only.
- Preserve short automatic entry with Stay to review and no re-entry loop. In the draft, put role and attack tradeoff where a pick needs them. Keep CA lookup and shared draft working. Check keyboard focus, contrast, touch targets, safe areas, errors, empty state and return paths.
- Prioritize first contact: coherent reticle and lock feedback, distinct hit/cover/out-of-range reads, responsive movement, readable candle warnings, and clear attacker/defender language. Use brief effects and audio. Tune aim assist, camera lookahead and bot targeting only when a reproduced playtest issue calls for it. Verify HUD/map aiming, ordering and movement after the side swap. Keep one hint at a time and honor mute and reduced motion.
- Make the clutch, plant/defuse and round result readable at a glance. Add up to two tiny lines tied to real match events, e.g. “Bag secured” or “That wick had a return address” for an actual counter. Keep repeated feedback concise. No detours, new modes, or extended animations.
- Collect actual test data: first-time players finding Play/Attack, time to enter arena/first intentional attack, camera or control confusion, and replay intent. Record device, build and sample size. If human testers aren't available, label scripted results accordingly. Compare Home load and arena performance on desktop plus narrow touch, and exercise a real phone if available.

## First 24-hour SOL event

Fixed sponsor-funded, free-entry split in SOL. 1st: 1; 2nd: 0.5; 3rd: 0.25; 4th–10th: 0.1 each. Total: 2.45 SOL before fees. Use integer lamports. Unfilled places remain unpaid. Keep the same seeded challenge and five scored attempts per entrant, public ranking and tiebreak rules, clear cutoff, and a verified final standings snapshot after organizer review. Regular play stays open. Keep the event in practice mode until scoring, durable storage, funding and rules are approved.

- Treat PR #12 browser-reported results as practice data. For prize runs, use a server-owned simulation or extract shared deterministic match logic and replay tick-indexed inputs server-side. Bind runs to a server-issued seed, lineup, rules version, player and attempt. The server derives the result. Verify parity across supported browsers, restart recovery, one-time scoring, cutoff edge cases, malformed input rejection, and duplicate protection. Flag anomalous runs for review. Choose a clearly documented identity approach appropriate to a small cash-value event.
- Persist entries, runs, final placements, audit decisions and payout records through restarts. Validate recipient address and exact approved amount, show the organizer a review list, allow manual payouts external to the app, and record confirmed transaction signatures with duplicate protection. Use test data only in the preview. No live transfers or paid services are authorized by this handoff.
- Surface the actual approved prize schedule only after the funded pool, event rules and eligibility are approved and verification is live. Clearly disclose free entry, eligible places/players, attempts, ranking, tie handling, cutoff and payout timing. Offer draft rules for jurisdiction-specific review. Never imply a payout for practice standings.

## Launch assets and signoff

- Prepare a domain/hosting recommendation and cost, stable HTTPS preview, share-card metadata, favicon and a suggested X bio and launch post. The homepage URL is the link for Cupsey. Avoid placeholder contract addresses and unfunded prize claims. Domain purchase, X account creation/posting, funding and deployment need separate approval.
- Run the suite and test Home → draft → auto-entry → attack/defend → recap, shared draft, custom CA, mobile and keyboard. Check empty/offline/closed challenge states, verification and simulated closeout/payout review. Test preview from another network or device if possible. Return the PR, exact-build root link, before/after clip, test evidence and unresolved launch blockers. Preserve current previews. Leave production merge and launch pending Socio's review.

## Permanent launch URL

Socio selected https://bagbreach.com/ and the registrar screenshot shows initial order setup pending. This supersedes the domain recommendation task. Once active, identify the production hosting service and verify its DNS ownership and intended release commit. If using Render, add the domain in the production service settings and use the precise DNS records that service shows. Reference https://render.com/docs/custom-domains. Prepare the change and show Socio the target and records before production DNS cutover or deployment. Preserve unrelated DNS, especially email. Keep existing temporary previews working for QA, and never use a temporary tunnel as the public destination.

Use https://bagbreach.com/ as the canonical home. Verify HTTPS and that www and HTTP resolve to the canonical HTTPS URL while preserving paths and query strings. Verify the homepage, a fresh draft, friend invite, 24-hour challenge and expected production commit from a fresh browser after approved cutover. Check copy-link and share flows, canonical metadata, Open Graph and X card URLs and artwork, and use the root URL in the X website field, bio if needed, and pinned launch post. If launch materials include a direct challenge link, test that route on the same domain. Prepare X display name, avatar/banner, bio and a pinned launch post for Socio to review. Public prize copy stays conditional on the approved funded event and verified scoring. Do not create or post to X without authorization.
