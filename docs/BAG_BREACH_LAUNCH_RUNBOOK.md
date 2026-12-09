# Bag Breach launch runbook

Launch includes the confirmed token CA, the 24-hour scored challenge, and automatic SOL payouts after organizer approval. Start production prep now. Use the PR #19 branch for this runbook and stage any launch changes before the go-ahead.

## 1. Prepare production before the mint is confirmed

- Review PR #19 and its devnet evidence. Confirm checks are green on the release revision. The reported devnet run paid ten winners once despite three crashes and an expired transfer. Verify the evidence is attached and keep the test hooks off in production.
- Confirm the Render service for https://bagbreach.com, its deployed commit via /healthz, the deploy lead time and the rollback revision. Verify the persistent disk and DATA_DIR configuration. Keep a single active payout worker and preserve contest data across deploys and rollbacks.
- Prepare and deploy the payout code with real transfers disabled. Keep scored entry closed. Verify the organizer page loads with authenticated access and that unauthenticated access stays blocked. Report any missing organizer key or storage dependency immediately.
- Stage the CA label, copy button, token links, and public copy. Get the expected mint privately from Socio. Keep it out of player-facing output until Socio confirms the actual mint. Prepare the public rules change from manual sending to automatic SOL payouts after organizer review.
- Stage the event configuration and rehearse the final publish step. The event starts when scored entry actually opens and should run for 24 hours. Inspect how CONTEST_START is read and how Render activation timing affects the schedule. If deploy delay could shorten entry, resolve that before opening and report the actual deploy lead time. Do not reset the event, seed, or timing after real entries arrive.

## 2. Prepare the dedicated prize wallet and organizer tools

- Get the dedicated prize-only mainnet public address from Socio. Confirm it matches the configured signer before asking for launch approval. Reserve the wallet for this pool and use the checked-in payout documentation to calculate the funding requirement. Current code documents 2.5 SOL in awards, 50,000 lamports for ten base fees, and a 890,880-lamport reserve, for a minimum of 2.50094088 SOL under those assumptions. Recheck against the release revision and return the actual deposit amount and verified public address before Socio funds it.
- Socio enters sensitive values directly in Render, including CONTEST_ADMIN_KEY and PAYOUT_SECRET_KEY as needed. Never request keys in chat, print them, commit them, or return them from the app.
- Verify PAYOUT_MODE, PAYOUT_CLUSTER, PAYOUT_FROM, and PAYOUT_ALLOW_MAINNET against docs/BAG_BREACH_LEADERBOARD.md. Check the RPC cluster and finalized balance. Keep mainnet sending disabled until Socio gives the go-ahead. Do not issue a live transfer as a smoke test.
- Confirm winners supply destination addresses, standings and addresses can be reviewed before payout, and the organizer has explicit control to approve the final list and stop sending. Keep the existing retry and chain reconciliation behavior. Verify contest and payout ledger persistence before accepting scored entries.

## 3. Open only on Socio's go-ahead

1. Wait for the actual mint and an explicit go-live instruction. Compare it to the privately supplied expected mint and verify the actual Solana mainnet mint before publishing.
2. Enable approval-gated payouts and publish the CA and current public rules. Confirm the organizer payout screen shows the correct network, wallet, funding and ready status. Set CONTEST_START, CONTEST_HOURS=24 and CONTEST_ATTEMPTS=5. Set CONTEST_PRIZES_APPROVED=1 only after the pool and rules are confirmed. Make sure CONTEST_PREVIEW and payout test hooks are off.
3. Confirm the production homepage and leaderboard agree on the window and show the correct CA and challenge state. Check the copy button and links. Verify that a player can enter and start a scored run without a wallet or purchase. Use a non-counting check where available and avoid inserting fake scores or test winners into the production standings.
4. Reply with live links, deployed SHA, actual opening and closing times in Mountain Time, and the payout readiness result. If readiness is incomplete, hold scored entry closed and report the exact blocker and the smallest fix.

## 4. After launch

- Once Claude confirms live, Socio posts the pinned CA and intro MP4, then gameplay, then the 2.5 SOL challenge announcement.
- At cutoff, freeze standings, review flagged runs, verify eligible winners and their destinations, and show Socio the full payout list before approval. The schedule is 1 SOL, 0.5 SOL, 0.3 SOL, and 0.1 SOL each for fourth through tenth. Eligible prize places require at least one won run.
- After approval, monitor finalization and report the ledger and recorded signatures. If a send is uncertain or failed, pause and reconcile it against chain records before retrying. Preserve the existing ledger throughout recovery.

References: [PR #19](https://github.com/tylerlennon09/the-draft/pull/19) and [leaderboard and payout configuration](BAG_BREACH_LEADERBOARD.md).
