# Draft Night 24-hour leaderboard

> Superseded for the prize terms by docs/BAG_BREACH_RELEASE_HANDOFF.md: the pilot pays a fixed SOL schedule (1 / 0.5 / 0.25 / 0.1 ×7, 2.45 SOL) instead of project tokens. See docs/BAG_BREACH_LEADERBOARD.md for the rules as built.

Read alongside BAG_BREACH_PLAYER_FEEDBACK.md. This replaces the previous dollar bounty and wager prototype. Build a free-entry, sponsor-funded PvE leaderboard. The core reward is a fixed amount of the official project token from an existing organizer allocation. SOL is a separate configurable prize alternative or fee budget. Use round unit amounts with no USD conversion. Do not mint new supply or promise token appreciation.

## Pilot

Run a single 24-hour event with explicit UTC start and end, one common lineup and Bot 1 challenge, and the same maximum number of scored runs for every player. Rank by verified wins, then total objective points on counted runs, then a published deterministic tie-break. Show a countdown, verified leaderboard and personal progress. Normal practice remains available. At cutoff freeze standings, review flagged results and confirm winners. A proposal to test in preview is three equal token awards of 100,000 tokens each to the top three, with five scored attempts per entrant. These are mock values; operator must approve mint, available inventory and allocation before advertising. A future variant can reward each verified player who hits a win threshold only with an explicit limit on eligible awards and a pre-funded reserve. Prefer the fixed top-three liabilities for the pilot.

## Integrity and payout

Do not trust local match history, browser-submitted win summaries or QA hooks. Implement server-verified scoring or verified deterministic replay, versioned seeds and rules, duplicate-run and replay protections, and entrant identity suitable for the approved event. Label mock standings in preview. If verification is not feasible in this pass, show the prototype and report the blocker. Add organizer review, wallet address confirmation, payout ledger, transaction signature and idempotent payout status. Use existing organizer-owned inventory, no new token issuance. Manual organizer payout after review is sufficient. Do not hold player funds or request transaction approval from entrants.

## Before public announcement

Get approval for the official mint, token amount, inventory reserved, event window, eligibility, attempts, ranking, ties, anti-cheat and disqualification, verification and payout timing. Keep entry free with no token purchase or holding requirement for this pilot. Review the final promotion and rules with qualified counsel for the intended jurisdictions before public launch. Describe the exact token count and mint after funding, without implying a guaranteed dollar value. FTC truth-in-advertising guidance https://www.ftc.gov/news-events/topics/truth-advertising. Colorado gaming background https://sbg.colorado.gov/sites/sbg/files/Illegal%20Gambling%20Activities%20News%20Release.pdf.

Use test balances and a simulated closeout in a separate preview. Keep the existing V2 tunnel running. Return the PR, exact-build link, and a clip of a scored run through provisional rank and winner review. Leave funding, payout, merge and deploy pending Socio's approval.
