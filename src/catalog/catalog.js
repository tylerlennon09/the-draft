// Live coin catalog: detected -> verified -> quoted (+ art) -> selectable -> frozen into a room.
// Every job is idempotent and bounded, so a restart or a repeated run never double-counts.
import { verifyCreateTx, verifyMigrationTx, isMint, isSignature } from './solana.js';
import { fetchImage, metadataImage } from './art.js';
import { withConsistency } from './dex.js';

export const CFG = Object.freeze({
  freshMs: Number(process.env.QUOTE_FRESH_MIN || 5) * 60_000,     // quote older than this = stale, not draftable
  windowMs: Number(process.env.LAUNCH_WINDOW_H || 24) * 3600_000,  // preferred launch window
  maxWindowMs: Number(process.env.LAUNCH_WINDOW_MAX_H || 72) * 3600_000, // widened when thin
  roomSize: Number(process.env.ROOM_POOL_SIZE || 20),
  minRoom: Number(process.env.ROOM_POOL_MIN || 16),
  hotLimit: Number(process.env.HOT_LIMIT || 600),                  // mints re-quoted per cycle: half newest, half largest known cap
  verifyAttempts: 6,
  artAttempts: 5, // an error retries after 1, 2, 4, 8 min (gateways rate-limit in bursts)
  artConcurrency: 4,
  retentionMs: Number(process.env.RETENTION_DAYS || 7) * 86_400_000,
});

// Coin names are untrusted. MemeTeam's featured/Draft filter, widened after the live run let a bare
// slur and a vulgar ticker through (a whole-name match for short slurs avoids hitting ordinary words).
const BLOCKED = /(n[i1!][g9]{2,}(a|er|uh)?|f+u+c+k|sh[i1]t|c+u+n+t|f[a@]gg|f[a@]gg?[o0]?t|^f[a@]gs?$|r[e3]t[a@]rd|k[i1]ke|sp[i1]c(?![ey])|ch[i1]nk|wh[o0]re|sl[u]t|nazi|hitler|porn|rape|(?<!pea|wood|stop|ship)c[o0]ck(?!a|roach)|d[i1]ck|pussy|p[e3]n[i1]s|tits)/i;
export const blockedName = (...parts) => parts.some((p) => !!p && BLOCKED.test(String(p).replace(/[\s._-]+/g, '')));
const iso = (d) => new Date(d).toISOString();
const clip = (s, n) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, n) || null : null); // eslint-disable-line no-control-regex

// ---------------- 1. detection ----------------
/** Record one upstream event. Dedupes on signature; returns { fresh } so replays and reconnects are harmless. */
export async function recordEvent(db, { signature, mint, kind, source, payload = null, at = new Date() }) {
  if (!isSignature(signature) || !isMint(mint) || !['create', 'migrate'].includes(kind)) return { fresh: false, rejected: 'malformed event' };
  return db.tx(async (q) => {
    const ins = await q.query(`INSERT INTO token_events (signature, mint, kind, source, received_at, payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (signature) DO NOTHING RETURNING signature`,
      [signature, mint, kind, source, iso(at), payload]);
    if (!ins.rows.length) return { fresh: false };
    if (kind === 'create') {
      await q.query(`INSERT INTO tokens (mint, name, symbol, metadata_uri, origin_signature, detected_at, detected_via, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$6)
        ON CONFLICT (chain, mint) DO UPDATE SET origin_signature = COALESCE(tokens.origin_signature, EXCLUDED.origin_signature)`,
        [mint, clip(payload?.name, 60), clip(payload?.symbol, 24), clip(payload?.uri, 300), signature, iso(at), source]);
    } else {
      await q.query(`INSERT INTO tokens (mint, migration_signature, migration_status, detected_at, detected_via, updated_at) VALUES ($1,$2,'pending',$3,$4,$3)
        ON CONFLICT (chain, mint) DO UPDATE SET migration_signature = EXCLUDED.migration_signature, migration_status = CASE WHEN tokens.migration_status = 'verified' THEN 'verified' ELSE 'pending' END, updated_at = EXCLUDED.updated_at`,
        [mint, signature, iso(at), source]);
    }
    return { fresh: true };
  });
}

// ---------------- 2. origin proof ----------------
/** Verify pending creates and migrations against the chain, newest first. Bounded per call. */
export async function verifyPending(db, rpc, { limit = 20, now = new Date() } = {}) {
  const out = { verified: 0, rejected: 0, retry: 0, migrations: 0, errors: [] };
  const { rows } = await db.query(`SELECT mint, origin_status, origin_signature, migration_signature, migration_status, origin_attempts, supply FROM tokens
    WHERE (origin_status = 'pending' AND origin_signature IS NOT NULL) OR migration_status = 'pending'
    ORDER BY detected_at DESC LIMIT $1`, [limit]);
  for (const t of rows) {
    try {
      if (t.origin_status === 'pending' && t.origin_signature) {
        const v = verifyCreateTx(await rpc.getTransaction(t.origin_signature), t.mint);
        if (v.ok) {
          await db.query(`UPDATE tokens SET origin='pump', origin_status='verified', origin_slot=$2, launched_at=$3, name=$4, symbol=$5, metadata_uri=$6, creator=$7,
            origin_checked_at=$8, origin_error=NULL, origin_attempts=origin_attempts+1, updated_at=$8, supply=$9 WHERE mint=$1`,
          [t.mint, v.slot, v.launchedAt, clip(v.name, 60), clip(v.symbol, 24), clip(v.uri, 300), v.creator, iso(now), v.supply ?? null]);
          out.verified++;
        } else await failOrRetry(db, t, v.reason, now, out);
      }
      if (t.migration_status === 'pending') {
        const v = verifyMigrationTx(await rpc.getTransaction(t.migration_signature), t.mint);
        if (v.ok) {
          // A Pump Migrate on this mint is itself authoritative origin evidence (only Pump bonding curves migrate).
          await db.query(`UPDATE tokens SET phase='graduated', migrated_at=$2, migration_status='verified',
            origin = COALESCE(origin, 'pump'), origin_status = CASE WHEN origin_status='pending' AND origin_signature IS NULL THEN 'verified' ELSE origin_status END,
            origin_checked_at=$3, updated_at=$3 WHERE mint=$1`, [t.mint, v.migratedAt, iso(now)]);
          out.migrations++;
          // A graduate we never saw created has no identity or supply yet: read both from its mint account once.
          if (t.supply == null && !t.origin_signature && rpc.getMintInfo) {
            try {
              const m = await rpc.getMintInfo(t.mint);
              if (m) await db.query(`UPDATE tokens SET supply=COALESCE($2, supply), name=COALESCE(name, $3), symbol=COALESCE(symbol, $4), metadata_uri=COALESCE(metadata_uri, $5) WHERE mint=$1`,
                [t.mint, m.supply, clip(m.name, 60), clip(m.symbol, 24), clip(m.uri, 300)]);
            } catch { /* checked against 1B and shown without a name until known */ }
          }
        } else if (t.origin_attempts + 1 >= CFG.verifyAttempts || v.reason !== 'transaction not found') {
          await db.query(`UPDATE tokens SET migration_status='rejected', origin_error=$2, updated_at=$3 WHERE mint=$1`, [t.mint, `migration: ${v.reason}`, iso(now)]);
        }
      }
    } catch (e) { out.errors.push(`${t.mint}: ${e.message}`); await db.query(`UPDATE tokens SET origin_attempts=origin_attempts+1, origin_error=$2 WHERE mint=$1`, [t.mint, e.message.slice(0, 300)]); }
  }
  return out;
}
async function failOrRetry(db, t, reason, now, out) {
  // A brand-new tx may not be readable yet: retry "not found" a few times, reject anything else at once.
  if (reason === 'transaction not found' && t.origin_attempts + 1 < CFG.verifyAttempts) {
    await db.query(`UPDATE tokens SET origin_attempts=origin_attempts+1, origin_error=$2, origin_checked_at=$3 WHERE mint=$1`, [t.mint, reason, iso(now)]); out.retry++;
  } else {
    await db.query(`UPDATE tokens SET origin_status='rejected', origin_error=$2, origin_checked_at=$3, origin_attempts=origin_attempts+1, updated_at=$3 WHERE mint=$1`, [t.mint, reason, iso(now)]); out.rejected++;
  }
}

// ---------------- 3. quotes ----------------
/**
 * Re-quote the hot set inside the max window: the newest half by launch/graduation, plus the largest known caps.
 * About 19 coins launch a minute, so "newest only" would stop re-quoting a coin about 15 minutes after launch,
 * and the coins that took off would go stale while still inside the 24 h window.
 */
export async function refreshQuotes(db, provider, { now = new Date() } = {}) {
  const since = iso(now.getTime() - CFG.maxWindowMs);
  const half = Math.ceil(CFG.hotLimit / 2);
  const { rows } = await db.query(`WITH w AS (
      SELECT t.mint, t.supply, GREATEST(COALESCE(t.launched_at,'epoch'), COALESCE(t.migrated_at,'epoch')) AS ts,
        (SELECT COALESCE(q.market_cap_usd, q.fdv_usd) FROM quotes q WHERE q.mint=t.mint ORDER BY q.observed_at DESC, q.id DESC LIMIT 1) AS cap
      FROM tokens t WHERE t.origin_status='verified' AND (t.launched_at >= $1 OR t.migrated_at >= $1)),
    newest AS (SELECT mint, supply FROM w ORDER BY ts DESC LIMIT $2),
    biggest AS (SELECT mint, supply FROM w WHERE cap IS NOT NULL AND mint NOT IN (SELECT mint FROM newest) ORDER BY cap DESC LIMIT $2)
    SELECT mint, supply FROM newest UNION ALL SELECT mint, supply FROM biggest`, [since, half]);
  const mints = rows.map((r) => r.mint);
  const { quotes, errors } = mints.length ? await provider.quote(mints, { now }) : { quotes: [], errors: [] };
  const supply = new Map(rows.map((r) => [r.mint, r.supply]));
  for (const raw of quotes) {
    // Providers price everything as 1B tokens; re-check against the supply minted on chain when we have it.
    const qt = supply.get(raw.mint) ? withConsistency(raw, { supply: supply.get(raw.mint) }) : raw;
    await db.query(`INSERT INTO quotes (mint, source, source_url, pair_address, dex_id, quote_symbol, price_usd, market_cap_usd, fdv_usd, liquidity_usd, volume_h1_usd, volume_h24_usd,
      change_h1_pct, change_h24_pct, pair_created_at, consistency, consistency_note, name, symbol, image_url, observed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [qt.mint, qt.source, qt.source_url, qt.pair_address, qt.dex_id, qt.quote_symbol, qt.price_usd, qt.market_cap_usd, qt.fdv_usd, qt.liquidity_usd, qt.volume_h1_usd, qt.volume_h24_usd,
      qt.change_h1_pct, qt.change_h24_pct, qt.pair_created_at, qt.consistency, qt.consistency_note, qt.name, qt.symbol, qt.image_url, qt.observed_at ?? iso(now)]);
  }
  return { asked: mints.length, quoted: quotes.length, unquoted: mints.length - new Set(quotes.map((q) => q.mint)).size, errors };
}

// ---------------- 4. art ----------------
/** Cache art for quoted coins that have none yet: exact-mint DEX image first, then the on-chain metadata uri's image. */
export async function refreshArt(db, { limit = 25, now = new Date(), fetchOpts = {} } = {}) {
  const { rows } = await db.query(`SELECT t.mint, t.metadata_uri, q.image_url FROM tokens t
    LEFT JOIN LATERAL (SELECT image_url FROM quotes WHERE mint=t.mint ORDER BY observed_at DESC, id DESC LIMIT 1) q ON true
    LEFT JOIN art a ON a.mint=t.mint
    WHERE t.origin_status='verified' AND (a.mint IS NULL OR (a.status='error' AND a.attempts < $2 AND a.fetched_at < $3::timestamptz - interval '30 seconds' * power(2, a.attempts)) OR (a.status IN ('missing','rejected') AND a.origin_kind IS NULL AND q.image_url IS NOT NULL AND a.attempts < $2))
    ORDER BY t.detected_at DESC LIMIT $1`, [limit, CFG.artAttempts, iso(now)]);
  const out = { cached: 0, missing: 0, rejected: 0, error: 0 };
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
const LIST_SQL = `SELECT t.*, q.id AS quote_id, q.source AS quote_source, q.source_url AS quote_url, q.pair_address, q.dex_id, q.quote_symbol, q.price_usd, q.market_cap_usd, q.fdv_usd,
    q.liquidity_usd, q.volume_h1_usd, q.volume_h24_usd, q.change_h1_pct, q.change_h24_pct, q.consistency, q.consistency_note, q.observed_at AS quoted_at,
    a.status AS art_status, a.sha256 AS art_sha256, a.origin_kind AS art_origin, a.origin_url AS art_url, a.error AS art_error
  FROM tokens t
  LEFT JOIN LATERAL (SELECT * FROM quotes WHERE mint=t.mint ORDER BY observed_at DESC, id DESC LIMIT 1) q ON true
  LEFT JOIN art a ON a.mint=t.mint`;

/** Plain-language state of one coin and whether it may enter a live draft right now. */
export function classify(r, now = new Date()) {
  const t = now.getTime();
  const age = (d) => (d ? t - new Date(d).getTime() : null);
  const quoteAge = age(r.quoted_at);
  const recent = (age(r.launched_at) ?? Infinity) <= CFG.maxWindowMs || (age(r.migrated_at) ?? Infinity) <= CFG.maxWindowMs;
  let status, why = null;
  if (r.origin_status === 'rejected') { status = 'rejected'; why = r.origin_error; }
  else if (r.origin_status !== 'verified') { status = 'detected'; why = 'Waiting for on-chain origin proof'; }
  else if (!r.quote_id) { status = 'verified'; why = 'Price pending: no exact-mint DEX pair yet'; }
  else if (quoteAge > CFG.freshMs) { status = 'stale'; why = `Last quote ${Math.round(quoteAge / 60000)} min old`; }
  else if (r.consistency !== 'ok') { status = 'flagged'; why = r.consistency_note; }
  else status = 'quoted';
  const blocked = blockedName(r.name, r.symbol);
  const named = !!(r.symbol || r.name);
  const selectable = status === 'quoted' && recent && !blocked && named && !!r.price_usd;
  if (status === 'quoted' && !selectable) why = blocked ? 'Name filtered' : !named ? 'No on-chain name yet' : !recent ? 'Outside the launch window' : 'No USD price';
  return { status, why, selectable, quoteAgeMs: quoteAge, blocked, recent };
}

export async function listCoins(db, { now = new Date(), limit = 200 } = {}) {
  const { rows } = await db.query(`${LIST_SQL} ORDER BY GREATEST(COALESCE(t.launched_at, t.detected_at), COALESCE(t.migrated_at, 'epoch')) DESC LIMIT $1`, [limit]);
  return rows.map((r) => ({ ...r, ...classify(r, now) }));
}

/**
 * Choose a room pool: newest selectable launches inside 24h, plus recent verified graduates,
 * widening to 72h only if needed. Returns { ok, cards } or { ok:false, reason, count }.
 */
export async function buildRoomPool(db, { now = new Date(), size = CFG.roomSize, min = CFG.minRoom } = {}) {
  // One card per ticker: copycat launches reuse a hot ticker many times a minute, and a board of identical
  // tickers is unplayable. The copy with the largest cap stays; the rest remain in the catalog, just not in this room.
  const capOf = (c) => Number(c.market_cap_usd ?? c.fdv_usd ?? 0);
  const best = new Map();
  for (const c of (await listCoins(db, { now, limit: 2000 })).filter((x) => x.selectable)) {
    const k = String(c.symbol ?? c.mint).trim().toLowerCase();
    if (!best.has(k) || capOf(c) > capOf(best.get(k))) best.set(k, c);
  }
  const all = [...best.values()];
  const within = (ms) => all.filter((c) => (now - new Date(c.launched_at ?? 0)) <= ms || (c.migrated_at && now - new Date(c.migrated_at) <= ms));
  let pool = within(CFG.windowMs), window = '24h';
  if (pool.length < min) { pool = within(CFG.maxWindowMs); window = '72h'; }
  if (pool.length < min) return { ok: false, count: pool.length, reason: `Only ${pool.length} verified, freshly quoted Pump coins in the last 72h (need ${min}).` };
  const grads = pool.filter((c) => c.phase === 'graduated').sort((a, b) => new Date(b.migrated_at) - new Date(a.migrated_at));
  const fresh = pool.filter((c) => c.phase !== 'graduated').sort((a, b) => new Date(b.launched_at) - new Date(a.launched_at));
  const g = Math.min(grads.length, Math.max(Math.floor(size / 4), size - fresh.length));
  const picked = [...grads.slice(0, g), ...fresh.slice(0, size - g)];
  return { ok: true, window, cards: picked.slice(0, size) };
}

/** Freeze a room's pool in one transaction: what players see never changes afterwards. */
export async function freezeRoomSnapshot(db, roomId, cards, { mode = 'live', now = new Date(), note = null } = {}) {
  await db.tx(async (q) => {
    await q.query(`INSERT INTO room_snapshots (room_id, mode, created_at, note) VALUES ($1,$2,$3,$4)`, [roomId, mode, iso(now), note]);
    for (const c of cards) {
      await q.query(`INSERT INTO room_snapshot_cards (room_id, edition, mint, quote_id, art_sha256, frozen) VALUES ($1,$2,$3,$4,$5,$6)`,
        [roomId, c.edition, c.live?.mint ?? c.id, c.live?.quoteId ?? null, c.live?.artSha256 ?? null, JSON.stringify(c)]);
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

// ---------------- 6. runs, health, retention ----------------
export async function logRun(db, job, fn) {
  const started = new Date();
  const { rows } = await db.query(`INSERT INTO ingest_runs (job, started_at) VALUES ($1,$2) RETURNING id`, [job, iso(started)]);
  try {
    const detail = await fn();
    const ok = !(detail?.errors?.length) || (detail.quoted ?? detail.verified ?? 1) > 0;
    await db.query(`UPDATE ingest_runs SET finished_at=$2, ok=$3, detail=$4 WHERE id=$1`, [rows[0].id, iso(new Date()), ok, JSON.stringify(detail ?? {})]);
    return detail;
  } catch (e) {
    await db.query(`UPDATE ingest_runs SET finished_at=$2, ok=false, detail=$3 WHERE id=$1`, [rows[0].id, iso(new Date()), JSON.stringify({ error: e.message })]);
    throw e;
  }
}

export async function health(db, { now = new Date() } = {}) {
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const cp = await one(`SELECT * FROM feed_checkpoints WHERE feed='pumpportal'`);
  const chain = await one(`SELECT * FROM feed_checkpoints WHERE feed='chain-creates'`);
  const bySource = Object.fromEntries((await db.query(`SELECT source, COUNT(*)::int AS n FROM token_events GROUP BY source`)).rows.map((r) => [r.source, r.n]));
  const lastOk = async (job) => (await one(`SELECT finished_at, detail FROM ingest_runs WHERE job=$1 AND ok ORDER BY id DESC LIMIT 1`, [job])) ?? null;
  const coins = await listCoins(db, { now, limit: 5000 });
  const count = (f) => coins.filter(f).length;
  const ages = coins.filter((c) => c.quoteAgeMs != null && c.status !== 'rejected' && c.recent).map((c) => c.quoteAgeMs).sort((a, b) => a - b);
  const gaps = (await db.query(`SELECT feed, from_at, to_at, status, replayed, note FROM feed_gaps ORDER BY id DESC LIMIT 5`)).rows;
  return {
    now: iso(now),
    stream: { lastEventAt: cp?.last_event_at ?? null, connectedAt: cp?.connected_at ?? null, lastSignature: cp?.last_signature ?? null },
    chainIndex: { lastPassAt: chain?.last_event_at ?? null, cursor: chain?.last_signature ?? null },
    eventsBySource: bySource,
    lastRefresh: { quotes: (await lastOk('quotes'))?.finished_at ?? null, verify: (await lastOk('verify'))?.finished_at ?? null, chain: (await lastOk('chain'))?.finished_at ?? null, art: (await lastOk('art'))?.finished_at ?? null },
    // A job whose most recent run failed, with why: "quotes stopped" is visible here before coins go stale.
    failing: Object.fromEntries((await Promise.all(['quotes', 'verify', 'chain', 'art'].map(async (job) => {
      const r = await one(`SELECT finished_at, ok, detail FROM ingest_runs WHERE job=$1 AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`, [job]);
      if (!r || r.ok) return null;
      const d = typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail ?? {};
      return [job, { at: r.finished_at, error: String(d.error ?? (d.errors ?? []).slice(0, 2).join('; ')).slice(0, 300) }];
    }))).filter(Boolean)),
    backlog: { awaitingOrigin: count((c) => c.status === 'detected'), awaitingQuote: count((c) => c.status === 'verified' && c.recent), awaitingArt: count((c) => c.origin_status === 'verified' && !c.art_status && c.recent) },
    missing: { quote: count((c) => c.origin_status === 'verified' && c.recent && !c.quote_id), art: count((c) => c.art_status === 'missing'), artErrors: count((c) => c.art_status === 'error'), artRejected: count((c) => c.art_status === 'rejected') },
    counts: { tokens: coins.length, verified: count((c) => c.origin_status === 'verified'), rejected: count((c) => c.status === 'rejected'), selectable: count((c) => c.selectable), stale: count((c) => c.status === 'stale'), flagged: count((c) => c.status === 'flagged') },
    freshness: { medianQuoteAgeSec: ages.length ? Math.round(ages[Math.floor(ages.length / 2)] / 1000) : null, maxQuoteAgeSec: ages.length ? Math.round(ages.at(-1) / 1000) : null, cutoffSec: CFG.freshMs / 1000 },
    gaps,
  };
}

/** Bounded retention: old quotes (unless a room snapshot points at them), old events, and long-dead unverified rows. */
export async function prune(db, { now = new Date() } = {}) {
  const cut = iso(now.getTime() - CFG.retentionMs);
  const q1 = await db.query(`DELETE FROM quotes WHERE observed_at < $1 AND id NOT IN (SELECT quote_id FROM room_snapshot_cards WHERE quote_id IS NOT NULL)`, [cut]);
  const q2 = await db.query(`DELETE FROM token_events WHERE received_at < $1`, [cut]);
  const q3 = await db.query(`DELETE FROM ingest_runs WHERE started_at < $1`, [cut]);
  return { quotes: q1.rowCount ?? q1.affectedRows ?? 0, events: q2.rowCount ?? q2.affectedRows ?? 0, runs: q3.rowCount ?? q3.affectedRows ?? 0 };
}

/** One coin's path through the catalog, read from what was stored: detection, origin proof, every event, quotes, art. */
export async function coinTimeline(db, mint) {
  const t = (await db.query(`SELECT mint, name, symbol, metadata_uri, origin_status, origin_signature, origin_checked_at, origin_attempts, launched_at, phase, migrated_at, migration_signature, detected_at, detected_via FROM tokens WHERE mint=$1`, [mint])).rows[0];
  if (!t) return null;
  const events = (await db.query(`SELECT signature, kind, source, received_at FROM token_events WHERE mint=$1 ORDER BY received_at`, [mint])).rows;
  const q = (await db.query(`SELECT count(*)::int AS n, min(observed_at) AS first_at, max(observed_at) AS last_at FROM quotes WHERE mint=$1`, [mint])).rows[0];
  const first = (await db.query(`SELECT id, price_usd, market_cap_usd, fdv_usd, liquidity_usd, pair_address, dex_id, source_url, observed_at FROM quotes WHERE mint=$1 ORDER BY observed_at, id LIMIT 1`, [mint])).rows[0] ?? null;
  const art = (await db.query(`SELECT status, origin_kind, origin_url, sha256, content_type, bytes, error, attempts, fetched_at FROM art WHERE mint=$1`, [mint])).rows[0] ?? null;
  const row = (await db.query(`${LIST_SQL} WHERE t.mint=$1`, [mint])).rows[0];
  const coin = row ? classify(row) : null;
  return { token: t, events, quotes: { count: q.n, firstAt: q.first_at, lastAt: q.last_at, first }, art, now: { status: coin?.status ?? null, selectable: !!coin?.selectable, why: coin?.why ?? null } };
}
