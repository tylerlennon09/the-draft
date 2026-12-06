# Catalog soak: evidence, RPC credits, storage and expected bill (2026-12-06)

This is the evidence for the fixes in `docs/CATALOG_RELEASE_REVIEW.md`, measured against real upstreams. **The soak is short.** The planned three-hour run was stopped at the owner's request, so these numbers come from about 35 minutes of worker time:

- **smoke2** (8 min): web and worker as separate processes, a worker outage and recovery, then one inline process.
- **full** (10 min): split processes.
- **backfill** (12 min): worker only, with `RPC_CREDITS_PER_HOUR=6000`.

All three ran on Postgres 17 (embedded, standard build) and the public Solana RPC. Each request sent was metered as one credit, as it would be on a keyed endpoint. Read the steady-state figures below as estimates with their assumptions stated, not as a sustained measurement.

## Replay, gaps and supply (review item 1)

- **Worker outage, about 70 s and 60 s:** both PumpPortal gaps were recorded and later closed from the chain index.
  - First gap: 14 new creates recovered, 1 already known.
  - Second gap: 13 new creates recovered, 1 already known.
  - Neither gap missed anything.
- **Coverage (smoke2 creates):** 108 signatures.
  - Resolved: 79 events, 11 already known, 8 failed transactions, 1 not an event.
  - Still pending at the end, retrying with backoff: 9 (8.3%). None were lost to a cursor advance.
- **Migrations:** 4 of 4 covered.
- **Events by source (smoke2):** 263 from the chain, 17 from the stream.
- **Tests:** null-then-found transactions, gaps larger than one page, reconnects, creates found only by chain replay, and supply persisted on both verification paths are covered in `test/catalog.test.js`. All 64 tests pass.

## RPC credits

**Measured.** About 22 minutes of worker time, including the backfill, used 1,561 credits:

| Method | Calls | Retries | Credits |
|---|---|---|---|
| getTransaction | 848 | 428 | 1,274 |
| getAccountInfo | 223 | 0 | 223 |
| getSignaturesForAddress | 64 | 0 | 64 |

The public RPC rate-limited about half of the getTransaction attempts (496 limited), and every retry is metered. A keyed endpoint should remove most of those retries.

**Steady-state estimate, verifying every Pump create:**

| Item | Rate | Basis |
|---|---|---|
| Creates | ~750/h | gap replays: 14 in 70 s and 13 in 61 s |
| Migrations | ~30/h | 24–39 per hour over the last 8 h |
| getTransaction | ~820/h | creates plus migrations, plus about 5% retries |
| getAccountInfo | ~265/h | about 0.34 per token |
| getSignaturesForAddress | ~150/h | |
| **Total** | **~1,235 credits/h** | about **900k a month** (730 h) |

That is above the paced default budget of 1,095/h (about 800k a month). It fits under Helius Free's 1M credits a month only with little headroom, and none for catching up after downtime. Under the default budget, about 11% of creates would expire unverified.

**Recommendation, not yet implemented.** Verify origin only for coins that reach a quote threshold (for example $4k cap, or a graduation). Most creates die before that, so getTransaction would fall to roughly 60–100/h. The total would be about 300–400 credits/h, or 220–300k a month, which leaves wide headroom on the free keyed tier. This change needs approval.

## Storage growth (review item 2)

**Measured.** The database grew from 9.4 MB to 27.3 MB, ending with 663 tokens, 815 quote rows, 2,253 chain signatures and 40 art blobs. Art blobs are the largest table: 13.8 MB, averaging 338 KB each with a maximum of 2.3 MB. Every other table is under 1.2 MB. Every table has a prune rule (see `prune()` in `src/catalog/catalog.js`).

**Steady-state estimate, under current retention:**

- **Art candidates:** about 64 per hour.
  - About 14/h from graduates with at least $1k liquidity (104 of 214 measured).
  - About 50/h from curve coins with at least $4k cap (26 of 354 in 31 min).
  - That is well under the 240/h cap.
- **Art cached:** about 45% of candidates succeed (41 cached against 53 rejected), so about 29 blobs per hour, or about 10 MB/h.
- **Art kept:** blobs live as long as their token, up to 96 h. That is about 2,800 blobs, or **about 0.5–1 GB**. The low end assumes curve coins under $6k are pruned at 24 h.
- **Everything else:**
  - Quote history (about 600 hot coins × 96 samples): about 25 MB.
  - Tokens, events and latest quotes (about 20k rows): about 50–100 MB.
  - Chain signatures, kept a day: about 10 MB.
- **Total: about 0.6–1.2 GB, flat once retention is reached.**

**Recommendation.** Downscale cached art to a 256 px WebP (about 20–40 KB). That would cut the total to under 200 MB. This change needs approval.

## Memory, CPU and latency: room for an inline worker (review item 4)

| Setup | RSS avg / max | CPU (one core, this machine) | New live room p50 / p95 |
|---|---|---|---|
| Web process alone | 64 / 68 MB | | |
| Worker process alone | 79 / 85 MB | | |
| **Inline (web + worker)** | **76 / 82 MB** | ~1% | 9 / 11 ms |

Other latency in the inline run: `/healthz` 2/3 ms, coins API 14/18 ms.

A Render Starter instance has 512 MB and 0.5 CPU, so the inline worker has about 6× memory headroom. Two caveats:

- Art fetches of up to 3 MB each, with 4 concurrent, are the burst risk.
- The database was small during this run.

**Plan: one Starter service running the worker inline**, with `/api/catalog/health` and RSS watched for the first week. A separate worker ($7) is only needed if RSS passes about 300 MB.

## Expected monthly bill

Not provisioned. Prices are as checked during this work on 2026-12-06.

| Setup | Monthly |
|---|---|
| Render Starter web service, worker inline | $7 |
| Render Postgres Basic-256mb | $6 |
| Postgres storage, 1–5 GB at $0.30/GB | $0.30–$1.50 |
| Helius Free keyed RPC (1M credits) | $0 |
| **Total** | **about $13–15** |
| If full-create verification is kept and Helius Developer is needed | +$49, about **$62–64** |
| If a separate worker is needed | +$7 |

The free Render web service spins down when idle, so it cannot run the worker loops. That is why the plan starts at Starter.

## Real boards

- **Shipped tonight.** PR #4 put a frozen board of 16 coins exported from this database on main. It has cached art and DEX Screener quotes from 09:54:12–09:54:20Z. Every image was reviewed by eye, and six coins were left out (a real-company name, real-person likenesses, crude or sexual images, a copied comic cover).
- **Board-rule counts.** At the end of the full run, 26 coins met the rule in 24 h. After the backfill, 52 met it in 72 h.
- **Still owed.** More timed sample boards need a longer run.

## Still open

- A sustained multi-hour run on a keyed RPC.
- The two recommendations above: lazy origin verification and art downscaling.
- Timed sample boards.
- Provisioning, deployment and Phase 2 remain on hold.
