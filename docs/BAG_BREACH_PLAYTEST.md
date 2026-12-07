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
