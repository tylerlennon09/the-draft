// One server-side PumpPortal stream for create + migration events (no per-token trade subscriptions).
// On every (re)connect after the first, the stretch we were offline is a gap: we replay creates in it
// from the chain through Pump's mint authority (a create-only index), bounded, deduplicated by signature,
// and record what we could not cover. Migrations inside a gap are not replayable this way and are flagged.
import { recordEvent } from './catalog.js';
import { PUMP_MINT_AUTHORITY, verifyCreateTx, isMint, isSignature } from './solana.js';

const FEED = 'pumpportal';
const iso = (d) => new Date(d).toISOString();

export async function readCheckpoint(db) {
  return (await db.query(`SELECT * FROM feed_checkpoints WHERE feed=$1`, [FEED])).rows[0] ?? null;
}
async function saveCheckpoint(db, patch) {
  const now = iso(new Date());
  await db.query(`INSERT INTO feed_checkpoints (feed, last_signature, last_event_at, connected_at, updated_at) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (feed) DO UPDATE SET last_signature=COALESCE($2, feed_checkpoints.last_signature), last_event_at=COALESCE($3, feed_checkpoints.last_event_at),
    connected_at=COALESCE($4, feed_checkpoints.connected_at), updated_at=$5`, [FEED, patch.lastSignature ?? null, patch.lastEventAt ?? null, patch.connectedAt ?? null, now]);
}

/** Map one PumpPortal message to our event shape, or null. Untrusted input: validated, nothing else kept. */
export function parsePumpPortal(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const kind = msg.txType === 'create' ? 'create' : msg.txType === 'migrate' ? 'migrate' : null;
  if (!kind || !isMint(msg.mint) || !isSignature(msg.signature)) return null;
  const payload = kind === 'create' ? { name: msg.name, symbol: msg.symbol, uri: msg.uri, pool: msg.pool, trader: msg.traderPublicKey } : { pool: msg.pool };
  return { kind, mint: msg.mint, signature: msg.signature, payload };
}

/**
 * Replay creates since `untilSignature` (the last create we stored) from the chain. Bounded by maxSigs.
 * Returns { replayed, scanned, complete, error? }.
 */
export async function replayCreates(db, rpc, { untilSignature, maxSigs = Number(process.env.REPLAY_MAX_SIGS || 400), source = 'replay' }) {
  let before; const sigs = []; let complete = false;
  try {
    while (sigs.length < maxSigs) {
      const page = await rpc.getSignaturesForAddress(PUMP_MINT_AUTHORITY, { limit: Math.min(1000, maxSigs - sigs.length), until: untilSignature ?? undefined, before });
      if (!page?.length) { complete = true; break; }
      sigs.push(...page.filter((s) => !s.err));
      before = page.at(-1).signature;
      if (page.length < 1000 && sigs.length < maxSigs) { complete = true; break; }
    }
  } catch (e) { return { replayed: 0, scanned: sigs.length, complete: false, error: e.message }; }
  if (!untilSignature) complete = false; // nothing to anchor to: we cannot know how far back the gap goes
  let replayed = 0;
  const newest = sigs[0]?.signature ?? null;
  const known = new Set((await db.query(`SELECT signature FROM token_events WHERE signature = ANY($1)`, [sigs.map((s) => s.signature)])).rows.map((r) => r.signature));
  for (const s of sigs.reverse()) {
    if (known.has(s.signature)) continue;
    try {
      const tx = await rpc.getTransaction(s.signature);
      const pumpIx = tx?.transaction.message.instructions.find((ix) => ix.accounts?.[1] === PUMP_MINT_AUTHORITY);
      const mint = pumpIx?.accounts?.[0];
      if (!mint) continue;
      const v = verifyCreateTx(tx, mint);
      if (!v.ok) continue;
      const r = await recordEvent(db, { signature: s.signature, mint, kind: 'create', source, payload: { name: v.name, symbol: v.symbol, uri: v.uri } });
      if (r.fresh) {
        // We already hold the proven transaction: mark verified now instead of fetching it again.
        await db.query(`UPDATE tokens SET origin='pump', origin_status='verified', origin_slot=$2, launched_at=$3, creator=$4, origin_checked_at=$5, updated_at=$5 WHERE mint=$1`,
          [mint, v.slot, v.launchedAt, v.creator, iso(new Date())]);
        replayed++;
      }
    } catch (e) { return { replayed, scanned: sigs.length, complete: false, error: e.message, newest }; }
  }
  return { replayed, scanned: sigs.length, complete, newest };
}

/**
 * Continuous fill-in from the chain: PumpPortal's free stream delivered about a fifth of on-chain creates
 * in our sample, so the worker also walks Pump's create index (the mint authority) from its own cursor.
 * The cursor only advances when a pass finishes without an RPC error, so nothing is skipped silently;
 * a backlog larger than maxSigs is recorded as a gap.
 */
export async function pollChainCreates(db, rpc, { maxSigs = Number(process.env.CHAIN_POLL_MAX || 120) } = {}) {
  const cp = (await db.query(`SELECT last_signature FROM feed_checkpoints WHERE feed='chain-creates'`)).rows[0];
  const r = await replayCreates(db, rpc, { untilSignature: cp?.last_signature ?? null, maxSigs, source: 'chain' });
  const now = iso(new Date());
  if (!r.error && r.newest) {
    await db.query(`INSERT INTO feed_checkpoints (feed, last_signature, last_event_at, updated_at) VALUES ('chain-creates',$1,$2,$2)
      ON CONFLICT (feed) DO UPDATE SET last_signature=$1, last_event_at=$2, updated_at=$2`, [r.newest, now]);
    if (cp?.last_signature && !r.complete) {
      await db.query(`INSERT INTO feed_gaps (feed, from_at, to_at, replayed, status, note, created_at) VALUES ('chain-creates',$1,$1,$2,'partial',$3,$1)`,
        [now, r.replayed, `backlog above ${maxSigs} creates in one pass; older ones in this pass were skipped`]);
    }
  }
  return r;
}

/**
 * Run the stream forever (until stop()). Reconnects with exponential backoff (1 s .. 60 s).
 * `WebSocketImpl` and `rpc` are injectable for tests.
 */
export function startFeed(db, { rpc, url = 'wss://pumpportal.fun/api/data', WebSocketImpl = globalThis.WebSocket, log = console.log, onEvent } = {}) {
  let ws = null, stopped = false, attempt = 0, timer = null, firstConnect = true;
  const state = { connected: false, events: 0, reconnects: 0, lastError: null };
  const connect = () => {
    if (stopped) return;
    ws = new WebSocketImpl(url);
    ws.onopen = async () => {
      attempt = 0; state.connected = true;
      ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
      ws.send(JSON.stringify({ method: 'subscribeMigration' }));
      const cp = await readCheckpoint(db);
      const now = new Date();
      await saveCheckpoint(db, { connectedAt: iso(now) });
      // Any restart or reconnect with a saved cursor = a stretch we may have missed.
      if (cp?.last_event_at && rpc) {
        const from = cp.last_event_at;
        const r = await replayCreates(db, rpc, { untilSignature: cp.last_signature });
        const status = r.error ? (r.replayed ? 'partial' : 'unreplayed') : r.complete ? 'replayed' : 'partial';
        await db.query(`INSERT INTO feed_gaps (feed, from_at, to_at, replayed, status, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$3)`,
          [FEED, iso(from), iso(now), r.replayed, status, [r.error && `replay error: ${r.error}`, !r.complete && !r.error && `scan stopped at ${r.scanned} signatures`, 'migrations in this window are not replayed'].filter(Boolean).join('; ')]);
        log(`[feed] ${firstConnect ? 'restart' : 'reconnect'}: gap since ${iso(from)}, replayed ${r.replayed} creates (${status})`);
      }
      firstConnect = false;
    };
    ws.onmessage = async (m) => {
      let msg; try { msg = JSON.parse(typeof m.data === 'string' ? m.data : m.data.toString()); } catch { return; }
      const ev = parsePumpPortal(msg); if (!ev) return;
      try {
        const r = await recordEvent(db, { ...ev, source: 'pumpportal' });
        state.events++;
        await saveCheckpoint(db, { lastEventAt: iso(new Date()), lastSignature: ev.kind === 'create' ? ev.signature : null });
        onEvent?.(ev, r);
      } catch (e) { state.lastError = e.message; }
    };
    ws.onerror = (e) => { state.lastError = e?.message ?? 'socket error'; };
    ws.onclose = () => {
      state.connected = false;
      if (stopped) return;
      state.reconnects++;
      const wait = Math.min(60_000, 1000 * 2 ** attempt++) + Math.floor(Math.random() * 500);
      log(`[feed] disconnected, retrying in ${Math.round(wait / 1000)}s`);
      timer = setTimeout(connect, wait);
    };
  };
  connect();
  return { state, stop() { stopped = true; clearTimeout(timer); try { ws?.close(); } catch {} }, drop() { try { ws?.close(); } catch {} } };
}
