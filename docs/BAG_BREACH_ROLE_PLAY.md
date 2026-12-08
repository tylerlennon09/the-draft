# Bag Breach: roles that play their job, play callouts, vertical camera

Implements docs/GAMEPLAY_FIX_HANDOFF.md and docs/BAG_BREACH_VISUAL_RESET.md. You still move the coin you control
directly and switch with 1–5. Your other four follow and fight on their own. Now each one also does its role's job.

## Role jobs (`public/breach.js`, ROLE JOBS)

The first coin of each role takes the job. A second coin of the same role escorts like before. Entry and Brawler
share the point job. Move and Hold orders always win over the job. Regroup and Escort put a coin back on its job.

| Role | Attack (on Escort) | Defence (starting posts) |
|---|---|---|
| Runner | Starts with the bag. Goes for a dropped bag first. Carrying as AI: runs the bag to the site once a teammate is within 7 m, then plants. With you carrying: stays beside you, ready to take a pass or pick the bag up. | Rotates to the site where the bag carrier was seen. |
| Entry / Brawler | Walks point about 4 m ahead of the bag. Pushes any enemy seen within 9 m of the bag. Keeps pressing (it slows less to shoot). | Holds the mid connector. Pushes the bag carrier inside 10 m. |
| Anchor | Rear guard on the push. Once the bag is on site or planted: holds the door the threat comes from (long-lane door or mid door) behind cover, feet planted. | Holds the threatened site's door. Takes the defuse unless someone is much closer (Anchors defuse 30% faster). |
| Marksman | Hangs 3.5–5.5 m behind the bag at a spot that sees the lane ahead. Post-plant: covers the long angle the Anchor isn't holding. | Covers the other site's long lane from deep. |

Fallbacks:
- Missing role: nobody does that job. A five without a Runner recovers a dropped bag with the nearest coin, as before.
- Duplicates escort, and take over the job when the first coin of that role goes down.

Bag rules are unchanged (pass range, switch transfer). The new parts:
- An AI coin carrying the bag hands it to the Runner when the Runner is in reach and no enemy is close.
- A bag you passed on purpose stays put for 10 s.

The roster shows each coin's job as it happens ("On point", "Holding A mid door", "Covering B long").

## Plays: callouts from real events

A takedown or objective is read for one play at most, from what just happened. Never from a guess about a route.

| Play | When |
|---|---|
| Saved the carrier | Your coin takes out an enemy within 10 m of your bag carrier with line of sight to it. |
| Stopped the bag | Defending: your coin takes out Bot 1's carrier. |
| Covered the plant | Attacking, bag planted: takedown within 10 m of the bag. |
| Cleared the bag | Retake: takedown within 9 m of Bot 1's planted bag. |
| Held the door | Your Anchor, on its hold, takes someone out. |
| Long-lane pick | A Marksman takedown from 10 m or more. |
| Won the first fight | Your side's first takedown of the round, by Entry or Brawler. |
| Recovered the bag | Your coin gets a dropped bag back while Bot 1 can see it, or your Runner goes and gets it. Once per coin per round. |
| Delivered the bag / Planted | Plant. "Delivered" when the planter is a Runner. |
| Defused | Defuse with the time left. |

Each play is recorded in three places:
- **On screen.** A short callout with the coin's art, its role and the reason (for your own coin, the takedown
  banner shows it instead).
- **In the feed.**
- **In the recap.** "Plays this round" after each round and "Plays that counted" at match end. There is a Plays
  column per coin, and plays weigh into the Coin of the Match. Match history keeps the count.

## Vertical camera

Up the screen points from your spawn toward the other side: +x when you attack, −x when you defend.
- It is set once at round start and held through switches, so the picture never flips mid-round.
- One basis (`camF`/`camR`) drives everything that depends on direction:
  - W/↑ and the stick pushed up;
  - the follow camera (pulled back and biased forward; on phones the coin stays at or above mid-screen, clear of the
    sticks);
  - the overhead Map view;
  - the minimap (now portrait, same orientation, and taps are inverted through it);
  - painted ground text;
  - the first-person starting yaw;
  - wall fading.
- Aim and order clicks use the ground raycast, so they need no change.

## Look

Saturated turf with mown stripes, painted-concrete lanes and site plazas, sand-coloured walls with teal caps, Site A
in orange and Site B in teal blue, and your side in bright teal.
- Home uses deep teal panels with light type over clear footage, with a local scrim under the text only.
- The footage was recorded with this camera via `?qa&film`, which hides the HUD.

## Playtest notes (this pass)

Run in the real site at normal speed, no QA helpers.
- The coin you control was driven by keyboard events only, by a simple driver that plays recklessly.
- Bot 1 won both matches.
- Two lineups:
  - **Runner / Anchor / Marksman / Brawler / Brawler.**
    - Attack: rear guard, lane cover and point all showed.
    - Defence: the Anchor held the B mid door and the Marksman covered A long.
    - Plays: two "Stopped the bag", long-lane picks at 17 m and 13 m.
    - Coin of the Match: the Marksman.
  - **Brawler / Brawler / Anchor / Anchor / Marksman (no Runner).**
    - The duplicate Brawler escorted, and the second Anchor took the door after the first went down.
    - Coin of the Match: the Anchor, with two "Stopped the bag" plays.
- A targeted run checked the bag hand-off:
  1. Switch to the Marksman; the bag transfers.
  2. Pass the bag to the Anchor. (Before the 10 s cooldown, it handed straight on to the Runner.)
  3. The AI Runner ran it to B with the squad, planted, and "Delivered the bag" fired while the Anchor held the mid
     door.
- Fixed after playing:
  - Bag recoveries at a teammate's feet no longer count as plays.
  - The round now starts with the Runner on the bag.
  - Point keeps its spot in tight lanes.
  - A deliberate pass sticks.
