// Live coin catalog: detected -> verified -> quoted (+ art) -> eligible -> frozen into a room.
// Every job is idempotent and bounded, so a restart or a repeated run never double-counts, and every table
// is bounded by prune() below.
import { verifyCreateTx, verifyMigrationTx, isMint, isSignature } from './solana.js';
import { fetchImage, metadataImage } from './art.js';
import { withConsistency } from './dex.js';

const num = (k, d) => (process.env[k] == null || process.env[k] === '' ? d : Number(process.env[k]));
export const CFG = Object.freeze({
  freshMs: num('QUOTE_FRESH_MIN', 5) * 60_000,              // quote older than this = stale, not draftable
  windowMs: num('LAUNCH_WINDOW_H', 24) * 3600_000,          // preferred window (launch, or graduation for graduates)
  maxWindowMs: num('LAUNCH_WINDOW_MAX_H', 72) * 3600_000,   // widened when the preferred window is thin
  roomSize: num('ROOM_POOL_SIZE', 20),
  minRoom: num('ROOM_POOL_MIN', 16),
  // Board eligibility (applied in SQL, before anything is limited).
  gradMinLiq: num('GRAD_MIN_LIQ', 1000),                    // graduated pools: real liquidity in the pinned pool
  curveMinCap: num('CURVE_MIN_MCAP', 6000),                 // bonding-curve coins: market cap ...
  curveMinAgeMs: num('CURVE_MIN_AGE_MIN', 3) * 60_000,      // ... at least this old, and with cached art
  freshPicks: num('FRESH_PICKS', 3),                        // a few credible brand-new coins on every board
  freshMinCap: num('FRESH_MIN_MCAP', 4000),
  freshMaxAgeMs: num('FRESH_MAX_AGE_MIN', 60) * 60_000,
  // Hot set re-quoted each cycle: active board candidates, the newest launches, and a round-robin of the rest.
  hotActive: num('HOT_ACTIVE', 300), hotNewest: num('HOT_NEWEST', 200), hotRoundRobin: num('HOT_ROUND_ROBIN', 100),
  verifyAttempts: num('VERIFY_ATTEMPTS', 8),                // "not found yet" lookups before a tx is called unavailable (~10 min)
  artAttempts: 5,                                           // an error retries after 1, 2, 4, 8 min (gateways rate-limit in bursts)
  artConcurrency: 4,
  artPerHour: num('ART_MAX_PER_HOUR', 240),                 // cap on art acquisitions (each can be up to 3 MB)
  quoteSampleMs: num('QUOTE_SAMPLE_MIN', 15) * 60_000,      // one history row per coin per interval (plus first and pool switches)
  quoteHistoryMs: num('QUOTE_HISTORY_H', 24) * 3600_000,
  tokenKeepMs: num('TOKEN_KEEP_H', 96) * 3600_000,          // past the 72 h window plus a day
  deadCurveMs: num('DEAD_CURVE_H', 24) * 3600_000,          // a bonding coin this old that never reached the curve bar
  unprovenKeepMs: num('UNPROVEN_KEEP_H', 24) * 3600_000,
  snapshotKeepMs: num('SNAPSHOT_KEEP_H', 24) * 3600_000,    // after the room itself expires
});

// Coin names are untrusted. MemeTeam's featured/Draft filter, widened after the live run let a bare
// slur and a vulgar ticker through (a whole-name match for short slurs avoids hitting ordinary words).
const BLOCKED = /(n[i1!][g9]{2,}(a|er|uh)?|f+u+c+k|sh[i1]t|c+u+n+t|f[a@]gg|f[a@]gg?[o0]?t|^f[a@]gs?$|r[e3]t[a@]rd|k[i1]ke|sp[i1]c(?![ey])|ch[i1]nk|wh[o0]re|sl[u]t|nazi|hitler|porn|rape|(?<!pea|wood|stop|ship)c[o0]ck(?!a|roach)|d[i1]ck|pussy|p[e3]n[i1]s|tits)/i;
export const blockedName = (...parts) => parts.some((p) => !!p && BLOCKED.test(String(p).replace(/[\s._-]+/g, '')));
const iso = (d) => new Date(d).toISOString();
const ms = (d) => new Date(d).getTime();
const clip = (s, n) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, n) || null : null); // eslint-disable-line no-control-regex
const affected = (r) => r.rowCount ?? r.affectedRows ?? 0;
const backoffMs = (attempt) => Math.min(600_000, 5000 * 2 ** attempt); // 5 s, 10 s, 20 s ... capped at 10 min

// ---------------- 1. detection ----------------
/** Record one upstream event. Dedupes on signature; returns { fresh } so replays and reconnects are harmless. */
export async function recordEvent(db, { signature, mint, kind, source, payload = null, at = new Date() }) {
  if (!isSignature(signature) || !isMint(mint) || !['create', 'migrate'].includes(kind)) return { fresh: false, rejected: 'malformed event' };
  return db.tx(async (q) => {
    const ins = await q.query(`INSERT INTO token_events (signature, mint, kind, source, received_at, payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (signature) DO NOTHING RETURNING signature`,
      [signature, mint, kind, source, iso(at), payload]);
    if (!ins.rows.length) return { fresh: false };
    if (kind === 'create') {
      const name = clip(payload?.name, 60), symbol = clip(payload?.symbol, 24);
      await q.query(`INSERT INTO tokens (mint, name, symbol, name_blocked, metadata_uri, origin_signature, detected_at, detected_via, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$7)
        ON CONFLICT (chain, mint) DO UPDATE SET origin_signature = COALESCE(tokens.origin_signature, EXCLUDED.origin_signature)`,
      [mint, name, symbol, blockedName(name, symbol), clip(payload?.uri, 300), signature, iso(at), source]);
    } else {
      await q.query(`INSERT INTO tokens (mint, migration_signature, migration_status, detected_at, detected_via, updated_at) VALUES ($1,$2,'pending',$3,$4,$3)
        ON CONFLICT (chain, mint) DO UPDATE SET migration_signature = CASE WHEN tokens.migration_status = 'verified' THEN tokens.migration_signature ELSE EXCLUDED.migration_signature END,
          migration_status = CASE WHEN tokens.migration_status = 'verified' THEN 'verified' ELSE 'pending' END, updated_at = EXCLUDED.updated_at`,
      [mint, signature, iso(at), source]);
    }
    return { fresh: true };
  });
}

// ---------------- 2. origin proof (shared by the stream path and the chain index) ----------------
/** Store a proven create: identity and supply from the transaction itself, never from the stream's payload. */
export async function applyCreateProof(db, mint, v, signature, now = new Date()) {
  const name = clip(v.name, 60), symbol = clip(v.symbol, 24);
  await db.query(`UPDATE tokens SET origin='pump', origin_status='verified', origin_signature=$2, origin_slot=$3, launched_at=$4,
      name=COALESCE($5, name), symbol=COALESCE($6, symbol), metadata_uri=COALESCE($7, metadata_uri), creator=$8, supply=COALESCE($9, supply),
      name_blocked=$10, origin_checked_at=$11, origin_error=NULL, origin_next_at=NULL, updated_at=$11 WHERE mint=$1`,
  [mint, signature, v.slot, v.launchedAt, name, symbol, clip(v.uri, 300), v.creator, v.supply ?? null, blockedName(name, symbol), iso(now)]);
}
/**
 * Store a proven graduation. A Pump Migrate on this mint is itself origin evidence (only Pump curves migrate),
 * but if the create tx is still being looked up we let that finish so launch time and supply come from it.
 */
export async function applyMigrationProof(db, mint, v, signature, now = new Date()) {
  await db.query(`UPDATE tokens SET phase='graduated', migrated_at=$2, migration_signature=$3, migration_status='verified', origin=COALESCE(origin, 'pump'),
      origin_status = CASE WHEN origin_status='pending' AND origin_signature IS NOT NULL THEN 'pending' ELSE 'verified' END,
      origin_checked_at=$4, updated_at=$4 WHERE mint=$1`, [mint, v.migratedAt, signature, iso(now)]);
}
/** A graduate we never saw created has no identity or supply: read both from its mint account (one call). */
export async function fillMintInfo(db, rpc, mint) {
  const t = (await db.query(`SELECT supply, origin_signature, name, symbol FROM tokens WHERE mint=$1`, [mint])).rows[0];
  if (!t || t.supply != null || t.origin_signature || !rpc.getMintInfo) return false;
  const m = await rpc.getMintInfo(mint);
  if (!m) return false;
  const name = t.name ?? clip(m.name, 60), symbol = t.symbol ?? clip(m.symbol, 24);
  await db.query(`UPDATE tokens SET supply=COALESCE($2, supply), name=$3, symbol=$4, metadata_uri=COALESCE(metadata_uri, $5), name_blocked=$6 WHERE mint=$1`,
    [mint, m.supply, name, symbol, clip(m.uri, 300), blockedName(name, symbol)]);
  return true;
}

/**
 * Verify creates and migrations that arrived through the stream, newest first, bounded per call.
 * Three different outcomes are kept apart:
 *  - the tx says this is not a Pump create/migrate for the mint -> rejected (a confirmed answer);
 *  - the tx is not readable yet -> retried with backoff, then "unavailable" (never "rejected");
 *  - the RPC itself failed -> nothing changes except a short delay, and the pass stops.
 */
export async function verifyPending(db, rpc, { limit = 20, now = new Date(), budget = () => true } = {}) {
  const out = { verified: 0, rejected: 0, retry: 0, unavailable: 0, migrations: 0, errors: [], stoppedBy: null };
  const { rows } = await db.query(`SELECT mint, origin_status, origin_signature, migration_signature, migration_status, origin_attempts FROM tokens
    WHERE ((origin_status = 'pending' AND origin_signature IS NOT NULL) OR migration_status = 'pending') AND COALESCE(origin_next_at, 'epoch') <= $2
    ORDER BY detected_at DESC LIMIT $1`, [limit, iso(now)]);
  for (const t of rows) {
    if (!budget()) { out.stoppedBy = 'rpc budget'; break; }
    try {
      if (t.origin_status === 'pending' && t.origin_signature) {
        const tx = await rpc.getTransaction(t.origin_signature);
        const v = verifyCreateTx(tx, t.mint);
        if (v.ok) { await applyCreateProof(db, t.mint, v, t.origin_signature, now); out.verified++; }
        else if (!tx) await notYet(db, t, 'create tx not readable yet', now, out);
        else { await db.query(`UPDATE tokens SET origin_status='rejected', origin_error=$2, origin_checked_at=$3, origin_attempts=origin_attempts+1, updated_at=$3 WHERE mint=$1`, [t.mint, v.reason, iso(now)]); out.rejected++; }
      }
      if (t.migration_status === 'pending') {
        const tx = await rpc.getTransaction(t.migration_signature);
        const v = verifyMigrationTx(tx, t.mint);
        if (v.ok) {
          await applyMigrationProof(db, t.mint, v, t.migration_signature, now); out.migrations++;
          try { await fillMintInfo(db, rpc, t.mint); } catch { /* checked against 1B and shown without a name until known */ }
        } else if (!tx) await notYet(db, t, 'migration tx not readable yet', now, out, 'migration');
        else await db.query(`UPDATE tokens SET migration_status='rejected', origin_error=$2, updated_at=$3 WHERE mint=$1`, [t.mint, `migration: ${v.reason}`, iso(now)]);
      }
    } catch (e) {
      // The provider failed, not the coin: keep it pending, look again shortly, and stop this pass.
      out.errors.push(`${t.mint}: ${e.message}`); out.stoppedBy = 'rpc error';
      await db.query(`UPDATE tokens SET origin_error=$2, origin_next_at=$3 WHERE mint=$1`, [t.mint, e.message.slice(0, 300), iso(now.getTime() + 30_000)]);
      break;
    }
  }
  return out;
}
async function notYet(db, t, reason, now, out, which = 'origin') {
  const a = t.origin_attempts + 1;
  if (a < CFG.verifyAttempts) {
    await db.query(`UPDATE tokens SET origin_attempts=$2, origin_error=$3, origin_checked_at=$4, origin_next_at=$5 WHERE mint=$1`, [t.mint, a, reason, iso(now), iso(now.getTime() + backoffMs(a))]);
    out.retry++; return;
  }
  if (which === 'origin') {
    // A verified graduation still proves Pump origin; only the launch details stay unknown.
    await db.query(`UPDATE tokens SET origin_status = CASE WHEN migration_status='verified' THEN 'verified' ELSE 'unavailable' END, origin_attempts=$2, origin_error=$3, origin_checked_at=$4, updated_at=$4 WHERE mint=$1`, [t.mint, a, `${reason} after ${a} lookups`, iso(now)]);
  } else {
    await db.query(`UPDATE tokens SET migration_status='unavailable', origin_attempts=$2, origin_error=$3, updated_at=$4 WHERE mint=$1`, [t.mint, a, `${reason} after ${a} lookups`, iso(now)]);
  }
  out.unavailable++;
}

// ---------------- 3. quotes ----------------
const IN_WINDOW = `GREATEST(COALESCE(t.launched_at,'epoch'), COALESCE(t.migrated_at,'epoch'))`;
/**
 * Re-quote the hot set: coins that are (or nearly are) board candidates by cap or liquidity, the newest
 * launches, and a round-robin of everything else in the window (oldest-checked first). Candidates are chosen
 * by quality, not launch order, so a busy minute of new launches never pushes an active coin out.
 */
export async function hotSet(db, { now = new Date() } = {}) {
  const { rows } = await db.query(`WITH w AS (
      SELECT t.mint, t.supply, t.phase, t.quote_checked_at, ${IN_WINDOW} AS ts, q.pair_address,
        COALESCE(q.market_cap_usd, q.fdv_usd) AS cap, q.liquidity_usd AS liq
      FROM tokens t LEFT JOIN quote_latest q ON q.chain=t.chain AND q.mint=t.mint
      WHERE t.origin_status='verified' AND NOT t.name_blocked AND ${IN_WINDOW} >= $1),
    active AS (SELECT mint FROM w WHERE (phase='graduated' AND liq >= $2) OR (phase<>'graduated' AND cap >= $3) ORDER BY cap DESC NULLS LAST LIMIT $4),
    newest AS (SELECT mint FROM w WHERE mint NOT IN (SELECT mint FROM active) ORDER BY ts DESC LIMIT $5),
    rr AS (SELECT mint FROM w WHERE mint NOT IN (SELECT mint FROM active) AND mint NOT IN (SELECT mint FROM newest) ORDER BY quote_checked_at ASC NULLS FIRST LIMIT $6)
    SELECT w.mint, w.supply, w.pair_address,
      CASE WHEN w.mint IN (SELECT mint FROM active) THEN 'active' WHEN w.mint IN (SELECT mint FROM newest) THEN 'newest' ELSE 'rr' END AS why
    FROM w WHERE w.mint IN (SELECT mint FROM active) OR w.mint IN (SELECT mint FROM newest) OR w.mint IN (SELECT mint FROM rr)`,
  [iso(now.getTime() - CFG.maxWindowMs), CFG.gradMinLiq / 2, Math.min(CFG.curveMinCap, CFG.freshMinCap) / 2, CFG.hotActive, CFG.hotNewest, CFG.hotRoundRobin]);
  return rows;
}

export async function refreshQuotes(db, provider, { now = new Date() } = {}) {
  const rows = await hotSet(db, { now });
  const mints = rows.map((r) => r.mint);
  const pinned = new Map(rows.filter((r) => r.pair_address).map((r) => [r.mint, r.pair_address]));
  const { quotes, errors } = mints.length ? await provider.quote(mints, { now, pinned }) : { quotes: [], errors: [] };
  const supply = new Map(rows.map((r) => [r.mint, r.supply]));
  const lastHist = new Map((await db.query(`SELECT mint, max(observed_at) AS at FROM quotes WHERE mint = ANY($1) GROUP BY mint`, [mints])).rows.map((r) => [r.mint, ms(r.at)]));
  const out = { asked: mints.length, quoted: 0, unquoted: 0, history: 0, switches: 0, errors, mix: { active: 0, newest: 0, rr: 0 } };
  for (const r of rows) out.mix[r.why]++;
  for (const raw of quotes) {
    // Providers price everything as 1B tokens; re-check against the supply minted on chain when we have it.
    const qt = supply.get(raw.mint) ? withConsistency(raw, { supply: supply.get(raw.mint) }) : raw;
    const at = qt.observed_at ?? iso(now);
    const switched = !!qt.switched_from;
    await db.query(`INSERT INTO quote_latest (mint, source, source_url, pair_address, dex_id, quote_symbol, price_usd, market_cap_usd, fdv_usd, liquidity_usd, volume_h1_usd, volume_h24_usd,
        change_h1_pct, change_h24_pct, pair_created_at, consistency, consistency_note, image_url, candidates, pool_switches, switched_from, switch_reason, observed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,0,$20,$21,$22)
      ON CONFLICT (chain, mint) DO UPDATE SET source=$2, source_url=$3, pair_address=$4, dex_id=$5, quote_symbol=$6, price_usd=$7, market_cap_usd=$8, fdv_usd=$9, liquidity_usd=$10,
        volume_h1_usd=$11, volume_h24_usd=$12, change_h1_pct=$13, change_h24_pct=$14, pair_created_at=$15, consistency=$16, consistency_note=$17, image_url=$18, candidates=$19,
        pool_switches = quote_latest.pool_switches + (CASE WHEN $20::text IS NOT NULL THEN 1 ELSE 0 END),
        switched_from = COALESCE($20, quote_latest.switched_from), switch_reason = COALESCE($21, quote_latest.switch_reason), observed_at=$22`,
    [qt.mint, qt.source, qt.source_url, qt.pair_address, qt.dex_id, qt.quote_symbol, qt.price_usd, qt.market_cap_usd, qt.fdv_usd, qt.liquidity_usd, qt.volume_h1_usd, qt.volume_h24_usd,
      qt.change_h1_pct, qt.change_h24_pct, qt.pair_created_at, qt.consistency, qt.consistency_note, qt.image_url, qt.candidates ?? null, qt.switched_from ?? null, qt.switch_reason ?? null, at]);
    if (switched) out.switches++;
    const last = lastHist.get(qt.mint);
    const reason = last == null ? 'first' : switched ? 'pool_switch' : ms(at) - last >= CFG.quoteSampleMs ? 'sample' : null;
    if (reason) {
      await db.query(`INSERT INTO quotes (mint, pair_address, dex_id, price_usd, market_cap_usd, fdv_usd, liquidity_usd, volume_h24_usd, consistency, reason, observed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [qt.mint, qt.pair_address, qt.dex_id, qt.price_usd, qt.market_cap_usd, qt.fdv_usd, qt.liquidity_usd, qt.volume_h24_usd, qt.consistency, reason, at]);
      out.history++;
    }
    out.quoted++;
  }
  if (mints.length) await db.query(`UPDATE tokens SET quote_checked_at=$2 WHERE mint = ANY($1)`, [mints, iso(now)]);
  out.unquoted = mints.length - new Set(quotes.map((q) => q.mint)).size;
  return out;
}

// ---------------- 4. art (board candidates only) ----------------
/**
 * Cache art for coins that could make a board (eligible bar on cap or liquidity, fresh consistent quote, clean
 * name). Exact-mint DEX image first, then the image named in the on-chain metadata uri. Capped per hour.
 */
export async function refreshArt(db, { limit = 25, now = new Date(), fetchOpts = {}, perHour = CFG.artPerHour } = {}) {
  const used = Number((await db.query(`SELECT count(*)::int AS n FROM art WHERE fetched_at >= $1`, [iso(now.getTime() - 3600_000)])).rows[0].n);
  const room = Math.max(0, Math.min(limit, perHour - used));
  const out = { cached: 0, missing: 0, rejected: 0, error: 0, capped: room < limit };
  if (!room) return out;
  const { rows } = await db.query(`SELECT t.mint, t.metadata_uri, q.image_url FROM tokens t
    JOIN quote_latest q ON q.chain=t.chain AND q.mint=t.mint
    LEFT JOIN art a ON a.chain=t.chain AND a.mint=t.mint
    WHERE t.origin_status='verified' AND NOT t.name_blocked AND q.consistency='ok' AND q.observed_at >= $4
      AND ((t.phase='graduated' AND q.liquidity_usd >= $5) OR (t.phase<>'graduated' AND COALESCE(q.market_cap_usd, q.fdv_usd) >= $6))
      AND (a.mint IS NULL OR (a.status='error' AND a.attempts < $2 AND a.fetched_at < $3::timestamptz - interval '30 seconds' * power(2, a.attempts))
        OR (a.status IN ('missing','rejected') AND a.origin_kind IS NULL AND q.image_url IS NOT NULL AND a.attempts < $2 AND COALESCE(a.error, '') NOT LIKE 'dex:%'))
    ORDER BY COALESCE(q.market_cap_usd, q.fdv_usd) DESC NULLS LAST LIMIT $1`,
  [room, CFG.artAttempts, iso(now), iso(now.getTime() - CFG.freshMs), CFG.gradMinLiq, Math.min(CFG.curveMinCap, CFG.freshMinCap)]);
  // A few at a time: one slow gateway should not hold up the whole batch.
  const queue = [...rows];
  await Promise.all(Array.from({ length: CFG.artConcurrency }, async () => { for (let t; (t = queue.shift());) await artOne(t); }));
  return out;
  async function artOne(t) {
    const tries = [];
    if (t.image_url) tries.push({ kind: 'dex', url: t.image_url });
    if (t.metadata_uri) {
      const m = await metadataImage(t.metadata_uri, fetchOpts);
      if (m.ok) tries.push({ kind: 'metadata', url: m.image }); else tries.push({ kind: 'metadata', fail: m.reason });
    }
    let done = null; const reasons = [];
    for (const c of tries) {
      if (c.fail) { reasons.push(c.fail); continue; }
      const img = await fetchImage(c.url, fetchOpts);
      if (img.ok) { done = { ...img, kind: c.kind }; break; }
      reasons.push(`${c.kind}: ${img.reason}`);
    }
    if (done) {
      await db.tx(async (q) => {
        await q.query(`INSERT INTO art_blobs (sha256, content_type, data, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT (sha256) DO NOTHING`, [done.sha256, done.contentType, done.data, iso(now)]);
        await q.query(`INSERT INTO art (mint, origin_kind, origin_url, status, sha256, content_type, bytes, error, attempts, fetched_at) VALUES ($1,$2,$3,'cached',$4,$5,$6,NULL,1,$7)
          ON CONFLICT (chain, mint) DO UPDATE SET origin_kind=$2, origin_url=$3, status='cached', sha256=$4, content_type=$5, bytes=$6, error=NULL, attempts=art.attempts+1, fetched_at=$7`,
        [t.mint, done.kind, done.url, done.sha256, done.contentType, done.bytes, iso(now)]);
      });
      out.cached++;
    } else {
      // No source at all = explicit "missing"; only off-allowlist hosts = "rejected" (not fetched, never retried
      // unless a DEX image shows up); a source that failed = "error" (retried a few times).
      const real = reasons.filter((r) => !/no image|no metadata uri/.test(r));
      const status = !tries.length || !real.length ? 'missing' : real.every((r) => /host not allowed/.test(r)) ? 'rejected' : 'error';
      await db.query(`INSERT INTO art (mint, origin_kind, origin_url, status, error, attempts, fetched_at) VALUES ($1,NULL,NULL,$2,$3,1,$4)
        ON CONFLICT (chain, mint) DO UPDATE SET status=$2, error=$3, attempts=art.attempts+1, fetched_at=$4`, [t.mint, status, reasons.join(' | ').slice(0, 500) || 'no image source', iso(now)]);
      out[status]++;
    }
  }
}

// ---------------- 5. status and eligibility ----------------
const COLS = `t.*, q.source AS quote_source, q.source_url AS quote_url, q.pair_address, q.dex_id, q.quote_symbol, q.price_usd, q.market_cap_usd, q.fdv_usd,
    q.liquidity_usd, q.volume_h1_usd, q.volume_h24_usd, q.change_h1_pct, q.change_h24_pct, q.consistency, q.consistency_note, q.observed_at AS quoted_at,
    q.pool_switches, q.switched_from, q.switch_reason, q.candidates AS pool_candidates,
    a.status AS art_status, a.sha256 AS art_sha256, a.origin_kind AS art_origin, a.origin_url AS art_url, a.error AS art_error`;
const FROM = `FROM tokens t LEFT JOIN quote_latest q ON q.chain=t.chain AND q.mint=t.mint LEFT JOIN art a ON a.chain=t.chain AND a.mint=t.mint`;
const CAP = `COALESCE(q.market_cap_usd, q.fdv_usd)`;
const TICKER = `lower(COALESCE(NULLIF(t.symbol,''), t.name))`;

/**
 * The board rule, in SQL so it runs over every coin before anything is limited.
 * Params: $1 window start, $2 fresh-quote cutoff, $3 latest launch allowed for curve coins (min age), plus thresholds.
 *  - all: verified Pump origin, clean name, a name at all, fresh quote, consistent with the minted supply, a USD price;
 *  - graduates: graduated inside the window, pinned pool liquidity >= GRAD_MIN_LIQ;
 *  - curve coins: launched inside the window, at least CURVE_MIN_AGE old, cap >= CURVE_MIN_MCAP, art cached.
 */
const BASE_OK = `t.origin_status='verified' AND NOT t.name_blocked AND COALESCE(NULLIF(t.symbol,''), t.name) IS NOT NULL
  AND q.observed_at >= $2 AND q.consistency='ok' AND q.price_usd > 0`;
const GRAD_OK = `(t.phase='graduated' AND t.migrated_at >= $1 AND q.liquidity_usd >= $4)`;
const CURVE_OK = `(t.phase<>'graduated' AND t.launched_at >= $1 AND t.launched_at <= $3 AND ${CAP} >= $5 AND a.status='cached')`;
const eligParams = (now, windowMs) => [iso(now.getTime() - windowMs), iso(now.getTime() - CFG.freshMs), iso(now.getTime() - CFG.curveMinAgeMs), CFG.gradMinLiq, CFG.curveMinCap];

/** Eligible coins in a window, one per ticker (the largest cap keeps the ticker; copies stay in the catalog). */
export async function eligibleCoins(db, { now = new Date(), windowMs = CFG.windowMs } = {}) {
  const { rows } = await db.query(`SELECT * FROM (
      SELECT DISTINCT ON (${TICKER}) ${COLS} ${FROM}
      WHERE ${BASE_OK} AND (${GRAD_OK} OR ${CURVE_OK})
      ORDER BY ${TICKER}, (a.status='cached') DESC, ${CAP} DESC NULLS LAST, t.mint) e
    ORDER BY (art_status='cached') DESC, COALESCE(market_cap_usd, fdv_usd) DESC NULLS LAST, mint`, eligParams(now, windowMs));
  return rows;
}
/** A few credible brand-new curve coins (cached art, cap >= FRESH_MIN_MCAP), newest first, one per ticker. */
export async function freshPicks(db, { now = new Date(), n = CFG.freshPicks } = {}) {
  if (n <= 0) return [];
  const { rows } = await db.query(`SELECT * FROM (
      SELECT DISTINCT ON (${TICKER}) ${COLS} ${FROM}
      WHERE ${BASE_OK} AND t.phase<>'graduated' AND t.launched_at >= $1 AND t.launched_at <= $3 AND ${CAP} >= $4 AND a.status='cached'
      ORDER BY ${TICKER}, t.launched_at DESC) f
    ORDER BY launched_at DESC LIMIT $5`,
  [iso(now.getTime() - CFG.freshMaxAgeMs), iso(now.getTime() - CFG.freshMs), iso(now.getTime() - CFG.curveMinAgeMs), CFG.freshMinCap, n]);
  return rows;
}

/** Plain-language state of one coin and whether it meets the board rule now (display only; boards use the SQL above). */
export function classify(r, now = new Date()) {
  const t = now.getTime();
  const age = (d) => (d ? t - ms(d) : null);
  const quoteAge = age(r.quoted_at);
  const recent = (age(r.launched_at) ?? Infinity) <= CFG.maxWindowMs || (age(r.migrated_at) ?? Infinity) <= CFG.maxWindowMs;
  let status, why = null;
  if (r.origin_status === 'rejected') { status = 'rejected'; why = r.origin_error; }
  else if (r.origin_status === 'unavailable') { status = 'unavailable'; why = r.origin_error ?? 'Create transaction never became readable'; }
  else if (r.origin_status !== 'verified') { status = 'detected'; why = 'Waiting for on-chain origin proof'; }
  else if (!r.quoted_at) { status = 'verified'; why = 'Price pending: no exact-mint DEX pair yet'; }
  else if (quoteAge > CFG.freshMs) { status = 'stale'; why = `Last quote ${Math.round(quoteAge / 60000)} min old`; }
  else if (r.consistency !== 'ok') { status = 'flagged'; why = r.consistency_note; }
  else status = 'quoted';
  const blocked = !!r.name_blocked || blockedName(r.name, r.symbol);
  const named = !!(r.symbol || r.name);
  const cap = Number(r.market_cap_usd ?? r.fdv_usd ?? 0);
  let selectable = status === 'quoted' && recent && !blocked && named && Number(r.price_usd) > 0;
  if (selectable) {
    if (r.phase === 'graduated') { if (!(Number(r.liquidity_usd) >= CFG.gradMinLiq)) { selectable = false; why = `Pool liquidity under $${CFG.gradMinLiq}`; } }
    else if (!(cap >= CFG.curveMinCap)) { selectable = false; why = `Curve market cap under $${CFG.curveMinCap}`; }
    else if ((age(r.launched_at) ?? 0) < CFG.curveMinAgeMs) { selectable = false; why = 'Under 3 minutes old'; }
    else if (r.art_status !== 'cached') { selectable = false; why = 'No cached art yet'; }
  } else if (status === 'quoted') why = blocked ? 'Name filtered' : !named ? 'No on-chain name yet' : !recent ? 'Outside the launch window' : 'No USD price';
  return { status, why, selectable, quoteAgeMs: quoteAge, blocked, recent };
}

export async function listCoins(db, { now = new Date(), limit = 200 } = {}) {
  const { rows } = await db.query(`SELECT ${COLS} ${FROM} ORDER BY GREATEST(COALESCE(t.launched_at, t.detected_at), COALESCE(t.migrated_at, 'epoch')) DESC LIMIT $1`, [limit]);
  return rows.map((r) => ({ ...r, ...classify(r, now) }));
}

/**
 * Choose a room pool from the eligible set: ranked by cached art then cap (so active coins are never displaced by
 * raw launch traffic), at least a quarter graduates when there are that many, plus a few fresh picks. Widens to
 * 72 h only when 24 h is thin. Returns { ok, window, cards, mix } or { ok:false, reason, count }.
 */
export async function buildRoomPool(db, { now = new Date(), size = CFG.roomSize, min = CFG.minRoom } = {}) {
  let pool = await eligibleCoins(db, { now, windowMs: CFG.windowMs }), window = '24h';
  if (pool.length + CFG.freshPicks < min) { pool = await eligibleCoins(db, { now, windowMs: CFG.maxWindowMs }); window = '72h'; }
  const fresh = (await freshPicks(db, { now })).filter((f) => !pool.some((p) => tick(p) === tick(f)));
  const total = pool.length + fresh.length;
  if (total < min) return { ok: false, count: total, reason: `Only ${total} Pump coins meet the board rule in the last 72h (need ${min}).` };
  const nFresh = Math.min(fresh.length, CFG.freshPicks);
  const main = Math.min(pool.length, size - nFresh);
  const grads = pool.filter((c) => c.phase === 'graduated');
  const minGrads = Math.min(grads.length, Math.floor(main / 4));
  const picked = pool.slice(0, main);
  // Make room for the graduate quota by dropping the lowest-ranked curve coins.
  for (let have = picked.filter((c) => c.phase === 'graduated').length, gi = 0; have < minGrads; have++) {
    while (picked.includes(grads[gi])) gi++;
    const drop = picked.findLastIndex((c) => c.phase !== 'graduated');
    picked.splice(drop, 1, grads[gi++]);
  }
  const cards = [...picked, ...fresh.slice(0, nFresh)];
  return { ok: true, window, cards, mix: { graduated: cards.filter((c) => c.phase === 'graduated').length, curve: picked.filter((c) => c.phase !== 'graduated').length, fresh: nFresh, eligible: pool.length } };
}
const tick = (c) => String(c.symbol || c.name || c.mint).trim().toLowerCase();

/** Freeze a room's pool in one transaction: what players see never changes afterwards. */
export async function freezeRoomSnapshot(db, roomId, cards, { mode = 'live', now = new Date(), note = null, roomExpiresAt = now.getTime() + 12 * 3600_000 } = {}) {
  await db.tx(async (q) => {
    await q.query(`INSERT INTO room_snapshots (room_id, mode, created_at, expires_at, note) VALUES ($1,$2,$3,$4,$5)`, [roomId, mode, iso(now), iso(ms(roomExpiresAt) + CFG.snapshotKeepMs), note]);
    for (const c of cards) {
      await q.query(`INSERT INTO room_snapshot_cards (room_id, edition, mint, pair_address, quote_observed_at, art_sha256, frozen) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [roomId, c.edition, c.live?.mint ?? c.id, c.live?.pairAddress ?? null, c.live?.quotedAt ?? null, c.live?.artSha256 ?? null, JSON.stringify(c)]);
    }
  });
}
export async function readRoomSnapshot(db, roomId) {
  const { rows } = await db.query(`SELECT frozen FROM room_snapshot_cards WHERE room_id=$1 ORDER BY edition`, [roomId]);
  return rows.map((r) => (typeof r.frozen === 'string' ? JSON.parse(r.frozen) : r.frozen));
}
export async function artBlob(db, sha) {
  if (!/^[a-f0-9]{64}$/.test(sha)) return null;
  const { rows } = await db.query(`SELECT content_type, data FROM art_blobs WHERE sha256=$1`, [sha]);
  return rows[0] ?? null;
}

// ---------------- 6. rooms (so a restart or deploy keeps live games) ----------------
export async function saveRooms(db, rooms, now = new Date()) {
  for (const r of rooms) {
    await db.query(`INSERT INTO rooms (room_id, state, expires_at, updated_at) VALUES ($1,$2,$3,$4)
      ON CONFLICT (room_id) DO UPDATE SET state=$2, expires_at=$3, updated_at=$4`, [r.id, JSON.stringify(r), iso(r.expiresAt), iso(now)]);
  }
}
export async function loadRooms(db, now = new Date()) {
  const { rows } = await db.query(`SELECT state FROM rooms WHERE expires_at > $1`, [iso(now)]);
  return rows.map((r) => (typeof r.state === 'string' ? JSON.parse(r.state) : r.state));
}
export async function deleteRooms(db, ids) {
  if (ids.length) await db.query(`DELETE FROM rooms WHERE room_id = ANY($1)`, [ids]);
}

// ---------------- 7. jobs, metering, health, retention ----------------
/** Run one job and fold the result into its single job_state row (no row per run). */
export async function runJob(db, job, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    const failed = !!detail?.errors?.length && !((detail.quoted ?? detail.verified ?? detail.resolved ?? 1) > 0);
    await db.query(`INSERT INTO job_state (job, runs, failures, last_ok_at, last_fail_at, last_error, last_detail, last_ms, updated_at) VALUES ($1,1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (job) DO UPDATE SET runs=job_state.runs+1, failures=job_state.failures+$2, last_ok_at=COALESCE($3, job_state.last_ok_at), last_fail_at=COALESCE($4, job_state.last_fail_at),
        last_error=CASE WHEN $2=1 THEN $5 ELSE job_state.last_error END, last_detail=$6, last_ms=$7, updated_at=$8`,
    [job, failed ? 1 : 0, failed ? null : iso(new Date()), failed ? iso(new Date()) : null, failed ? String(detail.errors.slice(0, 2).join('; ')).slice(0, 300) : null, JSON.stringify(detail ?? {}), Date.now() - started, iso(new Date())]);
    return detail;
  } catch (e) {
    await db.query(`INSERT INTO job_state (job, runs, failures, last_fail_at, last_error, last_ms, updated_at) VALUES ($1,1,1,$2,$3,$4,$2)
      ON CONFLICT (job) DO UPDATE SET runs=job_state.runs+1, failures=job_state.failures+1, last_fail_at=$2, last_error=$3, last_ms=$4, updated_at=$2`,
    [job, iso(new Date()), e.message.slice(0, 300), Date.now() - started]).catch(() => {});
    throw e;
  }
}

/** Fold the RPC client's counters since the last flush into rpc_usage (hour x process x method). */
export async function flushRpcUsage(db, rpc, { process: proc = 'worker', now = new Date() } = {}) {
  const stats = rpc.takeStats?.() ?? {};
  const hour = iso(Math.floor(now.getTime() / 3600_000) * 3600_000);
  for (const [method, s] of Object.entries(stats)) {
    await db.query(`INSERT INTO rpc_usage (hour, process, method, calls, retries, errors, limited, credits) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (hour, process, method) DO UPDATE SET calls=rpc_usage.calls+$4, retries=rpc_usage.retries+$5, errors=rpc_usage.errors+$6, limited=rpc_usage.limited+$7, credits=rpc_usage.credits+$8`,
    [hour, proc, method, s.calls, s.retries, s.errors, s.limited, s.credits]);
  }
  return stats;
}

/** Postgres size of every catalog table: heap, indexes and total (bytes). */
export async function tableSizes(db) {
  const { rows } = await db.query(`SELECT c.relname AS table, pg_relation_size(c.oid)::bigint AS heap, pg_indexes_size(c.oid)::bigint AS indexes,
      pg_total_relation_size(c.oid)::bigint AS total, c.reltuples::bigint AS est_rows
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY total DESC`);
  return rows.map((r) => ({ table: r.table, heap: Number(r.heap), indexes: Number(r.indexes), total: Number(r.total), estRows: Number(r.est_rows) }));
}

export async function health(db, { now = new Date() } = {}) {
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await db.query(sql, p)).rows;
  const n = (v) => (v == null ? null : Number(v));
  const cp = await one(`SELECT * FROM feed_checkpoints WHERE feed='pumpportal'`);
  const heads = Object.fromEntries((await all(`SELECT feed, last_signature, last_event_at FROM feed_checkpoints WHERE feed LIKE 'chain-%'`)).map((r) => [r.feed.slice(6), { lastPassAt: r.last_event_at, cursor: r.last_signature }]));
  const since = iso(now.getTime() - CFG.maxWindowMs);
  const c = await one(`SELECT count(*)::int AS tokens,
      count(*) FILTER (WHERE origin_status='verified')::int AS verified, count(*) FILTER (WHERE origin_status='rejected')::int AS rejected,
      count(*) FILTER (WHERE origin_status='unavailable')::int AS unavailable, count(*) FILTER (WHERE origin_status='pending')::int AS pending,
      count(*) FILTER (WHERE phase='graduated')::int AS graduated, min(detected_at) FILTER (WHERE origin_status='pending') AS oldest_pending
    FROM tokens`);
  const inWin = await one(`SELECT count(*)::int AS verified, count(q.mint)::int AS quoted,
      count(*) FILTER (WHERE q.observed_at < $2)::int AS stale, count(*) FILTER (WHERE q.consistency='mismatch')::int AS flagged,
      count(a.mint) FILTER (WHERE a.status='cached')::int AS art_cached, count(a.mint) FILTER (WHERE a.status='missing')::int AS art_missing,
      count(a.mint) FILTER (WHERE a.status='error')::int AS art_errors, count(a.mint) FILTER (WHERE a.status='rejected')::int AS art_rejected,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ($3::timestamptz - q.observed_at))) AS median_age,
      max(extract(epoch FROM ($3::timestamptz - q.observed_at))) FILTER (WHERE q.observed_at >= $2) AS max_fresh_age
    ${FROM} WHERE t.origin_status='verified' AND ${IN_WINDOW} >= $1`, [since, iso(now.getTime() - CFG.freshMs), iso(now)]);
  const elig24 = (await eligibleCoins(db, { now, windowMs: CFG.windowMs })).length;
  const elig72 = (await eligibleCoins(db, { now, windowMs: CFG.maxWindowMs })).length;
  const fresh = (await freshPicks(db, { now })).length;
  const chain = Object.fromEntries(await Promise.all(['creates', 'migrations'].map(async (ix) => {
    const s = await one(`SELECT count(*) FILTER (WHERE status='pending')::int AS pending, min(block_time) FILTER (WHERE status='pending') AS oldest_pending,
        (SELECT count(*)::int FROM chain_ranges WHERE index_name=$1) AS ranges FROM chain_sigs WHERE index_name=$1`, [ix]);
    const cov = Object.fromEntries((await all(`SELECT status, count(*)::int AS n FROM chain_sigs WHERE index_name=$1 AND block_time >= $2 GROUP BY status`, [ix, iso(now.getTime() - 3600_000)])).map((r) => [r.status, r.n]));
    return [ix, { pending: s.pending, ranges: s.ranges, oldestPendingAt: s.oldest_pending, queueLagSec: s.oldest_pending ? Math.round((now - new Date(s.oldest_pending)) / 1000) : 0, lastHour: cov, head: heads[ix] ?? null }];
  })));
  const rpcHour = await all(`SELECT method, sum(calls)::int AS calls, sum(retries)::int AS retries, sum(errors)::int AS errors, sum(limited)::int AS limited, sum(credits)::int AS credits
    FROM rpc_usage WHERE hour >= $1 GROUP BY method ORDER BY method`, [iso(now.getTime() - 3600_000)]);
  const rpcDay = await one(`SELECT COALESCE(sum(credits),0)::bigint AS credits, count(DISTINCT hour)::int AS hours FROM rpc_usage WHERE hour >= $1`, [iso(now.getTime() - 24 * 3600_000)]);
  const perHour = rpcDay.hours ? Number(rpcDay.credits) / rpcDay.hours : 0;
  const jobs = Object.fromEntries((await all(`SELECT job, runs, failures, last_ok_at, last_fail_at, last_error, last_ms FROM job_state`)).map((j) => [j.job, { runs: n(j.runs), failures: n(j.failures), lastOkAt: j.last_ok_at, lastFailAt: j.last_fail_at, lastError: j.last_error, lastMs: j.last_ms }]));
  const failing = Object.fromEntries(Object.entries(jobs).filter(([, j]) => j.lastFailAt && (!j.lastOkAt || new Date(j.lastFailAt) > new Date(j.lastOkAt))).map(([k, j]) => [k, { at: j.lastFailAt, error: j.lastError }]));
  const gaps = await all(`SELECT feed, from_at, to_at, status, replayed, note FROM feed_gaps ORDER BY id DESC LIMIT 5`);
  return {
    now: iso(now),
    stream: { lastEventAt: cp?.last_event_at ?? null, connectedAt: cp?.connected_at ?? null },
    eventsBySource: Object.fromEntries((await all(`SELECT source, COUNT(*)::int AS n FROM token_events GROUP BY source`)).map((r) => [r.source, r.n])),
    chain,
    lastRefresh: Object.fromEntries(['quotes', 'verify', 'chain-head', 'chain-resolve', 'art'].map((j) => [j, jobs[j]?.lastOkAt ?? null])),
    failing,
    backlog: { awaitingOrigin: c.pending, oldestPendingAt: c.oldest_pending, awaitingQuote: inWin.verified - inWin.quoted },
    missing: { quote: inWin.verified - inWin.quoted, art: inWin.art_missing, artErrors: inWin.art_errors, artRejected: inWin.art_rejected },
    counts: { tokens: c.tokens, verified: c.verified, rejected: c.rejected, unavailable: c.unavailable, graduated: c.graduated, inWindow: inWin.verified, quoted: inWin.quoted,
      stale: inWin.stale, flagged: inWin.flagged, artCached: inWin.art_cached, eligible24h: elig24, eligible72h: elig72, freshPicks: fresh, selectable: elig72 },
    boards: { possible: Math.floor((elig24 + fresh) / CFG.roomSize), canFill: elig24 + fresh >= CFG.minRoom || elig72 + fresh >= CFG.minRoom },
    freshness: { medianQuoteAgeSec: inWin.median_age == null ? null : Math.round(inWin.median_age), maxFreshQuoteAgeSec: inWin.max_fresh_age == null ? null : Math.round(inWin.max_fresh_age), cutoffSec: CFG.freshMs / 1000 },
    rpc: { lastHour: rpcHour, creditsLast24h: Number(rpcDay.credits), hoursMetered: rpcDay.hours, monthlyForecast: Math.round(perHour * 730) },
    jobs,
    gaps,
  };
}

/**
 * Bounded retention. Every table has a rule:
 *  tokens        - outside the window plus a day; dead curve coins and unproven rows after a day
 *  events, quote_latest, quotes (history), art - with their token; quote history also after QUOTE_HISTORY_H
 *  chain_sigs    - a day after they were resolved; feed_gaps after 7 days; rpc_usage after 35 days
 *  rooms, room snapshots - when they expire (snapshots SNAPSHOT_KEEP_H after their room)
 *  art_blobs     - once no coin and no live room snapshot refers to them
 */
export async function prune(db, { now = new Date() } = {}) {
  const at = (msAgo) => iso(now.getTime() - msAgo);
  const del = async (sql, p) => affected(await db.query(sql, p));
  const out = {};
  out.tokens = await del(`DELETE FROM tokens t WHERE GREATEST(COALESCE(t.launched_at,'epoch'), COALESCE(t.migrated_at,'epoch'), t.detected_at) < $1`, [at(CFG.tokenKeepMs)]);
  out.unproven = await del(`DELETE FROM tokens WHERE origin_status IN ('pending','rejected','unavailable') AND COALESCE(migration_status,'') <> 'verified' AND detected_at < $1`, [at(CFG.unprovenKeepMs)]);
  out.deadCurve = await del(`DELETE FROM tokens t WHERE t.phase='bonding' AND t.launched_at < $1
      AND NOT EXISTS (SELECT 1 FROM quote_latest q WHERE q.chain=t.chain AND q.mint=t.mint AND COALESCE(q.market_cap_usd, q.fdv_usd) >= $2)`, [at(CFG.deadCurveMs), CFG.curveMinCap]);
  out.events = await del(`DELETE FROM token_events e WHERE NOT EXISTS (SELECT 1 FROM tokens t WHERE t.chain=e.chain AND t.mint=e.mint)`);
  out.quoteLatest = await del(`DELETE FROM quote_latest q WHERE NOT EXISTS (SELECT 1 FROM tokens t WHERE t.chain=q.chain AND t.mint=q.mint)`);
  out.quotes = await del(`DELETE FROM quotes q WHERE q.observed_at < $1 OR NOT EXISTS (SELECT 1 FROM tokens t WHERE t.chain=q.chain AND t.mint=q.mint)`, [at(CFG.quoteHistoryMs)]);
  out.art = await del(`DELETE FROM art a WHERE NOT EXISTS (SELECT 1 FROM tokens t WHERE t.chain=a.chain AND t.mint=a.mint)`);
  out.chainSigs = await del(`DELETE FROM chain_sigs WHERE status <> 'pending' AND resolved_at < $1`, [at(24 * 3600_000)]);
  out.gaps = await del(`DELETE FROM feed_gaps WHERE created_at < $1`, [at(7 * 86_400_000)]);
  out.rpcUsage = await del(`DELETE FROM rpc_usage WHERE hour < $1`, [at(35 * 86_400_000)]);
  out.rooms = await del(`DELETE FROM rooms WHERE expires_at < $1`, [iso(now)]);
  out.snapshots = await del(`DELETE FROM room_snapshots WHERE expires_at < $1`, [iso(now)]);
  out.artBlobs = await del(`DELETE FROM art_blobs b WHERE NOT EXISTS (SELECT 1 FROM art a WHERE a.sha256=b.sha256)
      AND NOT EXISTS (SELECT 1 FROM room_snapshot_cards c WHERE c.art_sha256=b.sha256)`);
  return out;
}

/** One coin's path through the catalog, read from what was stored: detection, origin proof, every event, quotes, art. */
export async function coinTimeline(db, mint) {
  const t = (await db.query(`SELECT mint, name, symbol, metadata_uri, supply, origin_status, origin_signature, origin_checked_at, origin_attempts, origin_error, launched_at, phase, migrated_at, migration_signature, migration_status, detected_at, detected_via FROM tokens WHERE mint=$1`, [mint])).rows[0];
  if (!t) return null;
  const events = (await db.query(`SELECT signature, kind, source, received_at FROM token_events WHERE mint=$1 ORDER BY received_at`, [mint])).rows;
  const q = (await db.query(`SELECT count(*)::int AS n, min(observed_at) AS first_at, max(observed_at) AS last_at FROM quotes WHERE mint=$1`, [mint])).rows[0];
  const first = (await db.query(`SELECT price_usd, market_cap_usd, fdv_usd, liquidity_usd, pair_address, dex_id, reason, observed_at FROM quotes WHERE mint=$1 ORDER BY observed_at, id LIMIT 1`, [mint])).rows[0] ?? null;
  const art = (await db.query(`SELECT status, origin_kind, origin_url, sha256, content_type, bytes, error, attempts, fetched_at FROM art WHERE mint=$1`, [mint])).rows[0] ?? null;
  const row = (await db.query(`SELECT ${COLS} ${FROM} WHERE t.mint=$1`, [mint])).rows[0];
  const coin = row ? classify(row) : null;
  return { token: t, events, quotes: { history: q.n, firstAt: q.first_at, lastAt: q.last_at, first, latest: row?.quoted_at ? { pair: row.pair_address, observedAt: row.quoted_at, switches: row.pool_switches, switchedFrom: row.switched_from, switchReason: row.switch_reason } : null },
    art, now: { status: coin?.status ?? null, selectable: !!coin?.selectable, why: coin?.why ?? null } };
}
