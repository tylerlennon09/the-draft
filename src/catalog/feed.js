// One server-side PumpPortal stream for create + migration events (no per-token trade subscriptions).
// It is the fast path only. On every (re)connect after the first, the stretch we were offline is recorded as
// an open gap; the durable chain index (chain.js) covers creates AND migrations in it, and reconcileGaps()
// closes the gap as covered or partial once the index has caught up past its end.
import { recordEvent } from './catalog.js';
import { isMint, isSignature } from './solana.js';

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

/** Record the offline stretch since the last event as an open gap for the chain index to cover. */
export async function recordGap(db, { from, to = new Date(), why }) {
  await db.query(`INSERT INTO feed_gaps (feed, from_at, to_at, replayed, status, note, created_at) VALUES ($1,$2,$3,0,'open',$4,$3)`, [FEED, iso(from), iso(to), why]);
}

/**
 * Run the stream forever (until stop()). Reconnects with exponential backoff (1 s .. 60 s).
 * `WebSocketImpl` is injectable for tests.
 */
export function startFeed(db, { url = 'wss://pumpportal.fun/api/data', WebSocketImpl = globalThis.WebSocket, log = console.log, onEvent } = {}) {
  let ws = null, stopped = false, attempt = 0, timer = null, firstConnect = true;
  const state = { connected: false, events: 0, reconnects: 0, lastError: null };
  const connect = () => {
    if (stopped) return;
    ws = new WebSocketImpl(url);
    ws.onopen = async () => {
      attempt = 0; state.connected = true;
      ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
      ws.send(JSON.stringify({ method: 'subscribeMigration' }));
      try {
        const cp = await readCheckpoint(db);
        const now = new Date();
        await saveCheckpoint(db, { connectedAt: iso(now) });
        // Any restart or reconnect with a saved position = a stretch the stream may have missed.
        if (cp?.last_event_at) {
          await recordGap(db, { from: cp.last_event_at, to: now, why: firstConnect ? 'process restart' : 'stream reconnect' });
          log(`[feed] ${firstConnect ? 'restart' : 'reconnect'}: gap since ${iso(cp.last_event_at)} left to the chain index`);
        }
      } catch (e) { state.lastError = e.message; }
      firstConnect = false;
    };
    ws.onmessage = async (m) => {
      let msg; try { msg = JSON.parse(typeof m.data === 'string' ? m.data : m.data.toString()); } catch { return; }
      const ev = parsePumpPortal(msg); if (!ev) return;
      try {
        const r = await recordEvent(db, { ...ev, source: 'pumpportal' });
        state.events++;
        await saveCheckpoint(db, { lastEventAt: iso(new Date()), lastSignature: ev.signature });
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
