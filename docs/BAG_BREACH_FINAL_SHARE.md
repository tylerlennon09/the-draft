# Final playtest handoff

Build on this branch, which includes PR #13 and the opening-pass edits. Keep this tight. Socio likes the current game and wants a final polish pass before sharing the root URL with Cupsey.

## Homepage

Keep the existing orange Play button and left-hand intro over actual gameplay. Use the open space on the right for a compact 24-hour challenge panel: countdown or event status, top five current entrants (rank, display name, wins and points), and one action to view/join or resume the challenge. On narrow screens place it directly below the Play panel. Keep the center lane of the footage visible. Use the site's teal/orange styling.

Use the existing public contest API and real practice-event data. Update in the background, respect page visibility and avoid overlapping polls. Show useful loading, empty, offline and closed states; zero scored runs should not look like a winning result. Keep “Practice event · no live prizes” clear. Do not show mock prizes, sample names or public wallet data. Signing up for the challenge is what adds someone to the event; opening Home or playing a normal draft should not enroll them implicitly. Link to the full standings.

## Draft to match

After the final pick locks, show both Starting Fives and a short, visible countdown (about three seconds), then enter Bag Breach automatically. No extra required click. A Play now action is optional. Provide a way to stay on Starting Five for review. Arm once on the live completion transition, handle duplicate updates, and cancel on Leaving or Stay. Returning from the arena, opening history or revisiting a completed draft must not restart the countdown or trap the player. For shared drafts, each player goes to their own solo practice arena after the shared draft completes, with the existing disclosure visible. Preserve fallback manual entry when loading an already completed room.

This branch also contains the local opening changes: in normal attack rounds with a Runner plus an Entry/Brawler, start the player on the lead coin with the Runner carrying. It separates the movement and Attack hints and shortens the Home hook. These passed the local suite but need browser playtesting.

## Before sharing

Test two fresh browser sessions for live leaderboard updates, an empty/closed board, desktop and narrow mobile layout, completing a solo and friend draft, auto entry exactly once, returning from the arena, and staying to inspect the lineup. Play the opening and side swap. Return the PR, test results and exact-build root preview URL. Preserve the existing previews. Leave production merge/deploy and payouts pending review.
