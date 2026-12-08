# Bag Breach release pass: report

What this pass changed, how it was tested, the launch materials, and what still blocks a prized launch. The brief is
docs/BAG_BREACH_RELEASE_HANDOFF.md; the challenge rules are docs/BAG_BREACH_LEADERBOARD.md. Names used here and in
every screenshot: Socio, Cupsey, Bot 1, Bot 2 (test entrants are "Test NN").

## 1. References: one observation and one adaptation each

"Measured" means read from the page or timed by a script. "Subjective" means judgement.

| Reference | Observation | Adaptation in Bag Breach |
|---|---|---|
| **Pudgy World** (pudgyworld.com, read via fetch, model-extracted) | One primary action, "Play Now", in the hero and again at the bottom. Free, no download and all ages are said right under the title. No wallet or login is required to start. (Measured: copy and order. Subjective: that it works.) | Kept "Play Bag Breach" as the single primary button, with "free, no wallet" in the kicker. Play is 4 Tab presses from load with a visible 2 px focus ring, and a script reaches the draft 1.3 s after clicking (measured, Chromium). |
| **BONK** (bonkcoin.com, read via fetch) | The hero CTA is community ("Join the pack"), not buying. A game link sits in a top banner. Heavy legal disclaimers. Socials live in the footer. (Measured: copy.) | No contract address and no buy link anywhere (none exists yet). The challenge panel says "Practice event · no live prizes" until funded, and the rules carry the legal-review draft. The share card is the game, not a ticker. |
| **dogwifhat** (dogwifcoin.org) | Not read: the site failed TLS from the fetcher (SSL error). No observation is claimed. | — |
| **VALORANT beginner's guide** (playvalorant.com/en-us/news/announcements/beginners-guide/) | The guide teaches roles first, then rounds, then the Spike objective, and leans on short tips such as "stop moving before shooting". The homepage states the stakes in one phrase, one life per round. (Measured: section order and tips. Subjective: that the order helps.) | The miss reason "Missed · stop moving to aim steadier" already existed. It now takes priority over the how-to tip, which used to cover it. The draft keeps roles first (pick by role), and the round result says in one line why the round ended. |
| **Counter-Strike 2** (counter-strike.net/cs2, read in the built-in browser) | "What you see is what you get": the server knows the exact instant a shot happens. Gameplay visuals were redesigned for readability (bullet impacts visible at a distance, fading directional blood), and the HUD communicates game state. (Measured: page copy.) | Two adaptations. First, the server now replays your exact inputs step by step, so the result you saw is the result that counts. Second, threats read at a glance: a Red Sweep windup shows its seconds left on the ring and says "Move" when you are inside it. |

## 2. What changed

**Challenge (server-decided results)**

- Shared simulation `public/arena-sim.js`: the arena's game logic, moved out of `breach.js`, with no DOM and no 3D. The browser and the server run the same code. `public/dmath.js` and `public/vec3.js` make the math identical across engines.
- `src/verify.js`: replays a scored run's input log on the server. It refuses malformed, short or impossible logs and flags anomalies. Only the replay is scored.
- SOL schedule in integer lamports: 1 / 0.5 / 0.25 / 0.1 ×7, 2.45 SOL. It is shown only once approved and never in preview. Unfilled places stay unpaid.
- Organizer flow:
  - audit log;
  - lamport ledger, where recording checks recipient, exact amount and signature, and repeats are idempotent;
  - one wallet per place;
  - program-derived addresses refused;
  - test-value helpers in preview only.
- Preview test entrants now play real scripted matches through the same replay. The new scripted player stays with the squad and wins some runs, so the ledger can be exercised.
- **Bug fix:** cover search crashed the whole match when a squadmate had no goal yet. This was already on the base branch, and scripted matches found it. A regression test was added.

**Match and pages**

- Red Sweep windup: a seconds-left label on the ring, red "Move · 0.6 s" when you are inside it.
- Round result: green or red top band and score colour for a win or a loss; repeated plays collapse into one line ("Recovered the bag ×2 … +1 more like it").
- Funny lines tied to real plays:
  - "Return to sender": you take out the coin that marked you;
  - "Last coin standing · Diamond hands": a clutch;
  - "Bag secured": the plant credit.
- The Attack tip text is cleaned up, and a miss reason replaces it instead of hiding under it.
- Share card (Open Graph and X) captured from the homepage. The server writes absolute URLs from `PUBLIC_URL` or the request host, sanitized.
- New Bag Breach favicon and touch icon, replacing the old pink "D".
- Every tap target on Home and the leaderboard is now at least 44 px.

Kept as they were: the homepage, the vertical arena, the five-coin draft, auto-entry and the right-side leaderboard panel.

## 3. Tests: what kind each one was

No human testers took part in this pass. Every result below is scripted or emulated. "How quickly a new player finds Play and Attack", "where they get confused" and "do they want another run" still need real people (see §6).

| Check | Kind | Result |
|---|---|---|
| Unit and integration (`npm test`) | scripted (Node) | 80/80 pass |
| Server replay equals browser play, desktop | scripted in real Chromium (keyboard and mouse) | run state "scored", verified, no flags |
| Server replay equals browser play, touch | emulated phone, 390×844, touch | scored, verified, no flags |
| Replay parity across three input seeds and touch | scripted (Node) | per-round fingerprints match |
| Malformed, short, too-fast, out-of-order and old-version logs | scripted | refused with `bad_log` / `not_finished` / `too_fast` |
| Full match: draft, first contact, sweep countdown, plant, result | scripted in Chromium, with QA hooks after first contact | captured in `docs/release/`; no page errors |
| Organizer flow in the admin UI: seed, closeout, confirm, test wallets, wrong amount, wrong recipient, three payouts, repeat | scripted in Chromium | wrong amount and wrong recipient refused; 8 of 10 places filled (9th and 10th unpaid); repeat is a no-op |
| Restart recovery | scripted (server killed and restarted) | event, runs, confirmed state, ledger, signatures and audit all persist; a repeat payout after restart is still a no-op |
| Cutoff | scripted (Node) | entries, starts and submissions after the cutoff are refused; open runs do not count |
| Friend draft (two browsers) | scripted, Chromium | each lands in its own practice arena exactly once |
| Return paths: Back from arena, Review, reload, Stay | scripted, desktop and emulated phone | no bounce back into the arena; manual Enter still works |
| Tap targets and overflow at 390 px; keyboard path to Play | emulated phone; scripted keyboard | no target under 40 px, no horizontal overflow; Play is 4 Tabs in |
| Firefox and Safari | not run | not installed here; same code path, untested |

Measured win rates, from scripted players over 20–40 matches:

| Player | Matches won |
|---|---|
| Stands still and shoots | 0% |
| Walks off alone to a site | 0% |
| Sticks with the squad | 18–50%, depending on sample and noise |

The bot is beatable with sensible play, but "one won run to place" could leave places empty if real players struggle. Check this with humans before setting the eligibility rule (§6).

Footage, all in `docs/release/`:

- `before-after.webm`: same script on the PR #14 build and on this build, side by side. It shows four moments: draft, first contact, plant, result.
- `sweep-countdown.png`, `round-result.png`, `organizer-ledger.png`, `home-390.png`.

The two builds drew different coins because the pool is random per room, but the roles picked and the path driven are the same.

## 4. bagbreach.com

**Canonical URL.** `<link rel="canonical">` and `og:url` are `https://bagbreach.com/` (and `/leaderboard.html`). The
server writes them from `PUBLIC_URL`, which defaults to `https://bagbreach.com`. The share image URL uses the host the page
was asked for, so the onrender URL and every test link still preview with their own copy. `twitter:site` is `@BagBreach`.

**Share image slot.**
- File: `public/media/share-card.jpg`. It replaces the current homepage capture.
- Size: **1200 × 630 px** (1.91:1), JPEG, sRGB, under 1 MB (X's limit is 5 MB).
- Keep logos and text inside the centre 1080 × 560: X and Discord crop the edges a little, and some clients show it at 2:1.
- After replacing it, raise `?v=1` to `?v=2` in `public/index.html` and `public/leaderboard.html`, so X and Discord fetch it again.
- To use PNG instead, rename the file to `share-card.png` and update the four image tags and `og:image:type`.
- Touch icon: `public/media/icon-180.png` (180 × 180). Favicon: `public/favicon.svg`.

**Production host.** Render web service `draft-night` (`render.yaml`): Oregon, Node, health check `/healthz`
(it reports the deployed commit), auto-deploys from `main`. DNS for the apex is an A record to `216.24.57.1` (or
ALIAS/ANAME to the onrender host), and `www` is a CNAME to the onrender host. Remove any AAAA records. Render issues TLS and
redirects `www` to the apex. The onrender URL keeps working.

## 5. Launch materials (drafts, nothing bought or posted)

**Permanent URL.**

- Domain: `bagbreach.com` (registered by Socio).
- Typical registrar list prices, to confirm at checkout:

| TLD | Price |
|---|---|
| `.gg` | about $60–90 a year |
| `.com` | about $10–15 a year |
| `.xyz` | about $2–15 first year, about $13 to renew |

- Hosting: keep Render, which already auto-deploys from main.
  - Move the web service to the Starter plan (about $7 a month), which is always on with no cold starts.
  - Add a 1 GB persistent disk for `DATA_DIR` (about $0.25 a month).
  - Point the domain with a CNAME; HTTPS is automatic.
  - Set `PUBLIC_URL=https://bagbreach.gg`.
- Total: about $7.25 a month plus the domain.
- The current `onrender.com` URL keeps working after the domain is added.

**Share preview.** `public/media/share-card.jpg` (1200×630) and the tags in `public/index.html`. Title "Bag Breach · Draft five coins. Plant the bag." Description: free, no wallet needed. Once the domain is live, check it with X's and Discord's link previews.

**X bio (draft):**

> Draft five real meme coins. Plant the bag. A quick 5v5 browser game. Free, no wallet. 🎒

**Launch post (draft):**

> Bag Breach is live 🎒
>
> Draft five real Pump.fun coins, then lead the push: switch teammates, dodge the red candles, plant the bag on Bot 1.
>
> Free in your browser. No wallet, no download.
>
> [link]

**Challenge post (only after the pool is funded and the rules are approved; do not use before):**

> 24-hour Bag Breach challenge: same seeded match for everyone, 5 scored runs, free entry. Results are replayed on the server.
>
> Top 10 split 2.45 SOL: 1 / 0.5 / 0.25, then 0.1 for 4th–10th. Rules: [link]/leaderboard.html

Neither post includes a contract address, a buy link or a price claim.

## 6. Where everything is

- PR: this branch, `claude/bag-breach-release`, into `codex/bag-breach-release-handoff`.
- Exact-build preview: a cloudflared quick tunnel to this commit, practice mode. Its URL is temporary and changes if the tunnel restarts.

## 7. Still blocking a prized launch

1. **Socio's approvals:**
   - fund the 2.45 SOL pool plus fees in an organizer wallet;
   - approve the rules and eligibility, in particular "one won run to place";
   - approve the payout window (72 h is proposed);
   - get counsel review for the intended jurisdictions.

   Then set `CONTEST_PRIZES_APPROVED=1` in production only.
2. **Persistent storage in production.** Render free has no disk, so a deploy or restart wipes standings and the ledger. This needs a paid instance plus a disk (about $7.25 a month), approved before the event.
3. **Human playtest.** At least three people who have not seen the game, timed to Play and to their first Attack. Note where they hesitate and whether they start a second run. Nothing here replaces that.
4. **Offline-optimized inputs.** A public seed plus a deterministic bot means someone could script a perfect run. Flags and review catch the obvious cases, not all of them. Decide whether to accept that risk for a 2.45 SOL pilot, or to add a stronger identity check (X sign-in or a wallet signature).
5. **Firefox and Safari parity.** Play one scored run in each before launch. A replay mismatch would show up as a flag, not as a wrong score.
6. **Domain and hosting purchase, X account and posts, merge to main and deployment:** all wait for Socio.
