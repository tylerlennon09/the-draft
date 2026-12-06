// Durable chain index for Pump creates (the mint authority's signature list) and graduations (the migration
// account's signature list). Three passes, each safe to stop at any point:
//   head    - new signatures since the cursor are stored and the cursor moves in ONE transaction; when a page
//             is full, the older remainder is stored as a range to enumerate later, never skipped;
//   ranges  - pages through those older stretches until they meet the cursor they started from;
//   resolve - reads each stored signature's transaction, newest first, and judges it. A transaction that is
//             not readable yet is retried with backoff; an RPC failure leaves the signature pending.
// PumpPortal stays the fast path; this index is what makes a restart, a reconnect or an outage recoverable.
import { PUMP_MINT_AUTHORITY, PUMP_MIGRATION_ACCOUNT, verifyCreateTx, verifyMigrationTx, createMintsInTx, migrationMintsInTx } from './solana.js';
import { recordEvent, applyCreateProof, applyMigrationProof, fillMintInfo } from './catalog.js';

const num = (k, d) => (process.env[k] == null || process.env[k] === '' ? d : Number(process.env[k]));
export const INDEXES = Object.freeze({ creates: PUMP_MINT_AUTHORITY, migrations: PUMP_MIGRATION_ACCOUNT });
export const CHAIN = Object.freeze({
  pageLimit: num('CHAIN_PAGE_LIMIT', 1000),
  // First start: how far back to look. Graduates are board material for days, so their index backfills a day;
  // raw creates only matter while fresh.
  firstRunMs: { creates: num('CHAIN_FIRST_RUN_MIN', 30) * 60_000, migrations: num('CHAIN_MIGRATION_FIRST_RUN_H', 24) * 3600_000 },
  nullRetries: num('CHAIN_NULL_RETRIES', 8),                   // "tx not readable yet" lookups before unavailable
  ttlMs: { creates: num('CHAIN_CREATE_TTL_MIN', 180) * 60_000, migrations: num('CHAIN_MIGRATION_TTL_H', 48) * 3600_000 }, // unresolved older than this: expired (reported)
});
const iso = (d) => new Date(d).toISOString();
const feedOf = (index) => `chain-${index}`;
const backoffMs = (a) => Math.min(600_000, 5000 * 2 ** a);

async function insertSigs(q, index, sigs, now) {
  if (!sigs.length) return 0;
  const r = await q.query(`INSERT INTO chain_sigs (signature, index_name, slot, block_time, status, attempts, next_at, discovered_at, resolved_at)
    SELECT u.s, $1, u.sl, u.bt, u.st, 0, $2, $2, CASE WHEN u.st = 'pending' THEN NULL ELSE $2::timestamptz END
    FROM unnest($3::text[], $4::bigint[], $5::timestamptz[], $6::text[]) AS u(s, sl, bt, st)
    ON CONFLICT (signature) DO NOTHING`,
  [index, iso(now), sigs.map((s) => s.signature), sigs.map((s) => s.slot ?? null), sigs.map((s) => (s.blockTime ? iso(s.blockTime * 1000) : null)), sigs.map((s) => (s.err ? 'failed_tx' : 'pending'))]);
  return r.rowCount ?? r.affectedRows ?? sigs.length;
}

/** Head pass: store every signature newer than the cursor and move the cursor, atomically. */
export async function scanHead(db, rpc, index, { now = new Date(), pageLimit = CHAIN.pageLimit } = {}) {
  const feed = feedOf(index);
  const cursor = (await db.query(`SELECT last_signature FROM feed_checkpoints WHERE feed=$1`, [feed])).rows[0]?.last_signature ?? null;
  const page = await rpc.getSignaturesForAddress(INDEXES[index], { limit: pageLimit, until: cursor ?? undefined });
  const stopBefore = cursor ? null : now.getTime() - CHAIN.firstRunMs[index];
  const keep = stopBefore ? page.filter((s) => !s.blockTime || s.blockTime * 1000 >= stopBefore) : page;
  // Full page: there may be more between the oldest one we got and the cursor (or the first-run bound).
  const more = page.length === pageLimit && keep.length === page.length;
  let added = 0;
  await db.tx(async (q) => {
    added = await insertSigs(q, index, keep, now);
    if (more) await q.query(`INSERT INTO chain_ranges (index_name, before_sig, until_sig, stop_before, created_at) VALUES ($1,$2,$3,$4,$5)`,
      [index, page.at(-1).signature, cursor, stopBefore ? iso(stopBefore) : null, iso(now)]);
    await q.query(`INSERT INTO feed_checkpoints (feed, last_signature, last_event_at, updated_at) VALUES ($1,$2,$3,$3)
      ON CONFLICT (feed) DO UPDATE SET last_signature=COALESCE($2, feed_checkpoints.last_signature), last_event_at=$3, updated_at=$3`, [feed, page[0]?.signature ?? null, iso(now)]);
  });
  return { seen: page.length, added, range: more };
}

/** Range pass: walk stored older stretches, newest stretch first, a few pages per call. */
export async function scanRanges(db, rpc, index, { now = new Date(), maxPages = 2, pageLimit = CHAIN.pageLimit } = {}) {
  const out = { pages: 0, added: 0, closed: 0 };
  for (let i = 0; i < maxPages; i++) {
    const r = (await db.query(`SELECT * FROM chain_ranges WHERE index_name=$1 ORDER BY id DESC LIMIT 1`, [index])).rows[0];
    if (!r) break;
    const page = await rpc.getSignaturesForAddress(INDEXES[index], { limit: pageLimit, before: r.before_sig, until: r.until_sig ?? undefined });
    const sb = r.stop_before ? new Date(r.stop_before).getTime() : null;
    const keep = sb ? page.filter((s) => !s.blockTime || s.blockTime * 1000 >= sb) : page;
    const done = page.length < pageLimit || keep.length < page.length;
    await db.tx(async (q) => {
      out.added += await insertSigs(q, index, keep, now);
      if (done) await q.query(`DELETE FROM chain_ranges WHERE id=$1`, [r.id]);
      else await q.query(`UPDATE chain_ranges SET before_sig=$2, pages=pages+1 WHERE id=$1`, [r.id, page.at(-1).signature]);
    });
    out.pages++; if (done) out.closed++;
  }
  return out;
}

/** Resolve pass: read and judge stored signatures, newest first. Stops at the first RPC failure or when the budget says so. */
export async function resolvePending(db, rpc, index, { now = new Date(), limit = 40, budget = () => true } = {}) {
  const out = { resolved: 0, event: 0, known: 0, not_event: 0, failed_tx: 0, retry: 0, unavailable: 0, stoppedBy: null, errors: [] };
  const { rows } = await db.query(`SELECT c.signature, c.attempts, (e.signature IS NOT NULL) AS known FROM chain_sigs c LEFT JOIN token_events e ON e.signature=c.signature
    WHERE c.index_name=$1 AND c.status='pending' AND c.next_at <= $2 ORDER BY c.slot DESC NULLS LAST LIMIT $3`, [index, iso(now), limit]);
  const done = (sig, status, mint = null, error = null) => db.query(`UPDATE chain_sigs SET status=$2, mint=$3, error=$4, attempts=attempts+1, resolved_at=$5 WHERE signature=$1`, [sig, status, mint, error, iso(now)]);
  for (const s of rows) {
    // Already recorded through the stream: its own verification path owns it; no fetch needed.
    if (s.known) { await done(s.signature, 'known'); out.known++; out.resolved++; continue; }
    if (!budget()) { out.stoppedBy = 'rpc budget'; break; }
    let tx;
    try { tx = await rpc.getTransaction(s.signature); }
    catch (e) { out.stoppedBy = 'rpc error'; out.errors.push(e.message); break; } // stays pending, unchanged
    if (!tx) {
      const a = s.attempts + 1;
      if (a >= CHAIN.nullRetries) { await done(s.signature, 'unavailable', null, `not readable after ${a} lookups`); out.unavailable++; out.resolved++; }
      else { await db.query(`UPDATE chain_sigs SET attempts=$2, next_at=$3, error='not readable yet' WHERE signature=$1`, [s.signature, a, iso(now.getTime() + backoffMs(a))]); out.retry++; }
      continue;
    }
    if (tx.meta?.err) { await done(s.signature, 'failed_tx'); out.failed_tx++; out.resolved++; continue; }
    const mints = index === 'creates' ? createMintsInTx(tx) : migrationMintsInTx(tx);
    let hit = null; const reasons = [];
    for (const mint of mints) {
      const v = index === 'creates' ? verifyCreateTx(tx, mint) : verifyMigrationTx(tx, mint);
      if (!v.ok) { reasons.push(v.reason); continue; }
      if (index === 'creates') {
        await recordEvent(db, { signature: s.signature, mint, kind: 'create', source: 'chain', payload: { name: v.name, symbol: v.symbol, uri: v.uri }, at: now });
        await applyCreateProof(db, mint, v, s.signature, now);
      } else {
        await recordEvent(db, { signature: s.signature, mint, kind: 'migrate', source: 'chain', payload: null, at: now });
        await applyMigrationProof(db, mint, v, s.signature, now);
        try { await fillMintInfo(db, rpc, mint); } catch { /* identity read later from the stream or shown unnamed */ }
      }
      hit = mint; break;
    }
    if (hit) { await done(s.signature, 'event', hit); out.event++; }
    else { await done(s.signature, 'not_event', mints[0] ?? null, (reasons.join('; ') || `no Pump ${index === 'creates' ? 'create' : 'migrate'} instruction`).slice(0, 300)); out.not_event++; }
    out.resolved++;
  }
  return out;
}

/** Signatures still unresolved past their usefulness are marked expired (counted as missing coverage, not dropped silently). */
export async function expirePending(db, index, { now = new Date() } = {}) {
  const r = await db.query(`UPDATE chain_sigs SET status='expired', resolved_at=$3, error=COALESCE(error, 'not resolved in time') WHERE index_name=$1 AND status='pending' AND COALESCE(block_time, discovered_at) < $2`,
    [index, iso(now.getTime() - CHAIN.ttlMs[index]), iso(now)]);
  return r.rowCount ?? r.affectedRows ?? 0;
}

/**
 * Close stream gaps once the chain index has covered them: both heads have passed the gap's end, no older
 * stretch is still being enumerated, and nothing in the gap is still pending. Unreadable or expired signatures
 * inside the gap make it "partial", with the count.
 */
export async function reconcileGaps(db, { now = new Date() } = {}) {
  const gaps = (await db.query(`SELECT * FROM feed_gaps WHERE status='open' ORDER BY id`)).rows;
  let closed = 0;
  for (const g of gaps) {
    let ready = true; let events = 0; let missing = 0; const parts = [];
    for (const ix of Object.keys(INDEXES)) {
      const head = (await db.query(`SELECT last_event_at FROM feed_checkpoints WHERE feed=$1`, [feedOf(ix)])).rows[0];
      const ranges = Number((await db.query(`SELECT count(*)::int AS n FROM chain_ranges WHERE index_name=$1`, [ix])).rows[0].n);
      const s = Object.fromEntries((await db.query(`SELECT status, count(*)::int AS n FROM chain_sigs WHERE index_name=$1 AND block_time >= $2 AND block_time <= $3 GROUP BY status`, [ix, g.from_at, g.to_at])).rows.map((r) => [r.status, r.n]));
      if (!head?.last_event_at || new Date(head.last_event_at) < new Date(g.to_at) || ranges || s.pending) { ready = false; break; }
      events += s.event ?? 0; const m = (s.unavailable ?? 0) + (s.expired ?? 0); missing += m;
      parts.push(`${ix}: ${s.event ?? 0} new from chain, ${s.known ?? 0} already known${m ? `, ${m} unreadable or expired` : ''}`);
    }
    if (!ready) continue;
    await db.query(`UPDATE feed_gaps SET status=$2, replayed=$3, note=$4 WHERE id=$1`, [g.id, missing ? 'partial' : 'covered', events, parts.join('; ')]);
    closed++;
  }
  return { open: gaps.length - closed, closed, now: iso(now) };
}

/** Coverage over a stretch: how each index's signatures ended up (for the soak report). */
export async function coverage(db, { from, to = new Date() }) {
  const { rows } = await db.query(`SELECT index_name, status, count(*)::int AS n FROM chain_sigs WHERE block_time >= $1 AND block_time < $2 GROUP BY index_name, status ORDER BY 1, 2`, [iso(from), iso(to)]);
  const out = {};
  for (const r of rows) (out[r.index_name] ??= {})[r.status] = r.n;
  return out;
}
