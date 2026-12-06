// Draft Night preview server: node:http + Server-Sent Events. The live coin catalog (Postgres) is optional: CATALOG_MODE=live.
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoom, createSoloRoom, botAct, joinRoom, pick, tick, commit, rematch, enterArena, view, GameError, seatOf } from './src/room.js';
import { openCatalog, securePool as secure } from './src/catalog/service.js';
import { catalogPage } from './src/catalog/page.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');
const DATA = process.env.DATA_DIR || join(ROOT, 'data');
const PORT = Number(process.env.PORT || 5180);
const now = () => Date.now();
const catalog = await openCatalog().catch((e) => { console.error('[catalog] disabled:', e.message); return null; });
/** Live pool for a room about to start (or a reason for the labeled sample), then the snapshot write. */
const livePool = async () => (catalog ? catalog.poolForRoom('new', new Date()) : null);
/** Store a live room's frozen pool before publishing it; on failure the room is downgraded to the labeled sample, with the reason. */
const securePool = (room) => (catalog ? secure(room, (r) => catalog.snapshot(r)) : null);

const rooms = new Map();
const streams = new Map(); // roomId -> Set<{res, token}>

// Rooms survive a restart or deploy: in Postgres when the catalog is on (the full room state, not just the
// card snapshot), otherwise in data/rooms.json for local previews.
const STORE = join(DATA, 'rooms.json');
const dirty = new Set();
if (catalog) {
  try { for (const r of await catalog.rooms.load()) rooms.set(r.id, r); console.log(`[rooms] restored ${rooms.size} from ${catalog.db.kind}`); }
  catch (e) { console.error('[rooms] restore failed', e.message); }
} else if (existsSync(STORE)) {
  try { for (const r of JSON.parse(readFileSync(STORE, 'utf8'))) if (r.expiresAt > now() && r.entered) rooms.set(r.id, r); } catch {}
}
let saveTimer = null;
const persist = (room) => {
  if (room) dirty.add(room.id);
  clearTimeout(saveTimer); saveTimer = setTimeout(async () => {
    try {
      if (catalog) {
        const ids = [...dirty]; dirty.clear();
        try { await catalog.rooms.save(ids.map((id) => rooms.get(id)).filter(Boolean)); } catch (e) { for (const id of ids) dirty.add(id); throw e; }
      }
      else { await mkdir(DATA, { recursive: true }); await writeFile(STORE, JSON.stringify([...rooms.values()])); }
    } catch (e) { console.error('[rooms] save failed', e.message); }
  }, 250);
};

function broadcast(room) {
  for (const s of streams.get(room.id) ?? []) s.res.write(`data: ${JSON.stringify(view(room, s.token, now()))}\n\n`);
  persist(room);
}

setInterval(() => {
  for (const r of rooms.values()) {
    if (tick(r, now())) broadcast(r);
    if (botAct(r, now())) broadcast(r);
    if (r.expiresAt < now() - 3600_000) { rooms.delete(r.id); catalog?.rooms.remove([r.id]).catch(() => {}); }
  }
}, 250);
setInterval(() => { for (const set of streams.values()) for (const s of set) s.res.write(': ka\n\n'); }, 15000);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const body = (req) => new Promise((ok, bad) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > 8192) req.destroy(); }); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { bad(new GameError(400, 'bad_json', 'Bad request body.')); } }); });
const getRoom = (id) => rooms.get(id) ?? (() => { throw new GameError(404, 'no_room', 'Room not found. It may have expired.'); })();

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // api, rooms, :id, action
  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'rooms') {
    const b = await body(req);
    const live = b.solo ? await livePool() : null;
    const { room, token } = (b.solo ? createSoloRoom : createRoom)({ name: b.name, now: now(), live });
    await securePool(room); // before the room exists for anyone
    rooms.set(room.id, room); persist(room);
    return send(res, 201, { roomId: room.id, token, invite: room.solo ? undefined : room.invite, solo: !!room.solo });
  }
  if (parts[1] !== 'rooms' || !parts[2]) return send(res, 404, { error: 'not_found' });
  const room = getRoom(parts[2]); const action = parts[3];
  const token = url.searchParams.get('token') ?? undefined;

  if (req.method === 'GET' && action === 'peek') {
    const seated = seatOf(room, token);
    return send(res, 200, { status: room.status, host: room.seats[0].name, full: !!room.seats[1], seated: seated !== null, validInvite: url.searchParams.get('i') === room.invite });
  }
  if (req.method === 'GET' && action === 'state') {
    if (seatOf(room, token) === null) throw new GameError(403, 'not_seated', 'You do not have a seat in this room.');
    return send(res, 200, view(room, token, now()));
  }
  if (req.method === 'GET' && action === 'stream') {
    if (seatOf(room, token) === null) throw new GameError(403, 'not_seated', 'You do not have a seat in this room.');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const entry = { res, token };
    if (!streams.has(room.id)) streams.set(room.id, new Set());
    streams.get(room.id).add(entry);
    res.write(`retry: 1500\ndata: ${JSON.stringify(view(room, token, now()))}\n\n`);
    req.on('close', () => streams.get(room.id)?.delete(entry));
    return;
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  const b = await body(req); const t = b.token;
  if (action === 'join') {
    const starting = !room.seats[1] && seatOf(room, t) === null && b.invite === room.invite;
    const live = starting ? await livePool() : null;
    const r = joinRoom(room, { invite: b.invite, name: b.name, token: t, now: now(), live });
    if (starting) await securePool(room); // picks cannot start before the intro ends; nothing is broadcast until this settles
    broadcast(room); return send(res, 200, r);
  }
  if (action === 'pick') { pick(room, { token: t, cardId: b.cardId, pickNo: b.pickNo, now: now() }); broadcast(room); return send(res, 200, view(room, t, now())); }
  if (action === 'commit') { commit(room, { token: t, cardId: b.cardId, loc: b.loc, stance: b.stance, now: now() }); broadcast(room); return send(res, 200, view(room, t, now())); }
  if (action === 'rematch') { rematch(room, { token: t, now: now() }); broadcast(room); return send(res, 200, view(room, t, now())); }
  if (action === 'enter') { enterArena(room, { token: t }); broadcast(room); return send(res, 200, view(room, t, now())); }
  return send(res, 404, { error: 'not_found' });
}

/** Catalog row for the public JSON route: no internal error strings beyond the reason shown in the UI. */
function publicCoin(c) {
  return { mint: c.mint, name: c.name, symbol: c.symbol, status: c.status, why: c.why, selectable: c.selectable, phase: c.phase, launchedAt: c.launched_at, migratedAt: c.migrated_at,
    origin: c.origin_status, originSignature: c.origin_signature, migrationSignature: c.migration_signature ?? null, supply: c.supply ?? null, priceUsd: c.price_usd, marketCapUsd: c.market_cap_usd, fdvUsd: c.fdv_usd, liquidityUsd: c.liquidity_usd,
    quotedAt: c.quoted_at, quoteAgeSec: c.quoteAgeMs == null ? null : Math.round(c.quoteAgeMs / 1000), consistency: c.consistency, consistencyNote: c.consistency_note,
    pair: c.pair_address, dex: c.dex_id, dexUrl: c.quote_url, art: c.art_status === 'cached' ? `/art/${c.art_sha256}` : null, artStatus: c.art_status ?? 'pending', artOrigin: c.art_origin, artNote: c.art_status === 'cached' ? null : c.art_error ?? null };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, rooms: rooms.size, commit: (process.env.RENDER_GIT_COMMIT || 'local').slice(0, 7), catalog: catalog ? catalog.db.kind : 'off' });
    if (url.pathname.startsWith('/art/')) {
      const blob = catalog && (await catalog.art(url.pathname.slice(5)));
      if (!blob) return send(res, 404, { error: 'no_art' });
      // Content-addressed and already type-checked: immutable, and never interpreted as anything but an image.
      res.writeHead(200, { 'content-type': blob.content_type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" });
      return res.end(Buffer.from(blob.data));
    }
    if (url.pathname === '/api/catalog/health') return send(res, catalog ? 200 : 503, catalog ? await catalog.health() : { error: 'catalog_off' });
    const tl = url.pathname.match(/^\/api\/catalog\/coins\/([1-9A-HJ-NP-Za-km-z]{32,44})\/timeline$/);
    if (tl) { if (!catalog) return send(res, 503, { error: 'catalog_off' }); const t = await catalog.timeline(tl[1]); return send(res, t ? 200 : 404, t ?? { error: 'not_found' }); }
    if (url.pathname === '/api/catalog/coins') return send(res, catalog ? 200 : 503, catalog ? (await catalog.coins({ limit: 300 })).map(publicCoin) : { error: 'catalog_off' });
    if (url.pathname === '/catalog') {
      if (!catalog) return send(res, 503, { error: 'catalog_off' });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(catalogPage({ coins: await catalog.coins({ limit: 300 }), health: await catalog.health() }));
    }
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (!p || p.startsWith('r/') || p.startsWith('r\\')) p = 'index.html';
    const file = join(PUBLIC, p);
    if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
    const data = await readFile(file).catch(() => null);
    if (!data) return send(res, 404, { error: 'not_found' });
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch (e) {
    if (e instanceof GameError) return send(res, e.status, { error: e.code, message: e.message });
    console.error(e); send(res, 500, { error: 'server', message: 'Something broke on the server.' });
  }
});
server.listen(PORT, () => console.log(`Draft Night preview on http://localhost:${PORT}`));
