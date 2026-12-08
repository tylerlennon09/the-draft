// Draft Night preview server. Zero dependencies: node:http + Server-Sent Events.
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoom, createSoloRoom, botAct, joinRoom, rename, pick, tick, commit, rematch, enterArena, view, GameError, seatOf } from './src/room.js';

import { freezePool, useBoardSource, FROZEN_BOARD } from './src/pool.js';
import { createBoardService } from './src/board/board.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');
const DATA = process.env.DATA_DIR || join(ROOT, 'data');
const PORT = Number(process.env.PORT || 5180);
const now = () => Date.now();

// One shared live board for every new draft (src/board). Rooms freeze it at creation; see docs/DRAFT_POOL.md.
const board = createBoardService({ dataDir: DATA, frozen: FROZEN_BOARD });
useBoardSource(() => board.current());
board.start();

const rooms = new Map();
const streams = new Map(); // roomId -> Set<{res, token}>

// Light persistence so a restart mid-preview doesn't drop rooms.
const STORE = join(DATA, 'rooms.json');
if (existsSync(STORE)) {
  try { for (const r of JSON.parse(readFileSync(STORE, 'utf8'))) if (r.expiresAt > now() && r.entered) rooms.set(r.id, r); } catch {}
}
let saveTimer = null;
const persist = () => { clearTimeout(saveTimer); saveTimer = setTimeout(async () => {
  await mkdir(DATA, { recursive: true }); await writeFile(STORE, JSON.stringify([...rooms.values()]));
}, 250); };

function broadcast(room) {
  for (const s of streams.get(room.id) ?? []) s.res.write(`data: ${JSON.stringify(view(room, s.token, now()))}\n\n`);
  persist();
}

setInterval(() => {
  for (const r of rooms.values()) {
    if (tick(r, now())) broadcast(r);
    if (botAct(r, now())) broadcast(r);
    if (r.expiresAt < now() - 3600_000) rooms.delete(r.id);
  }
}, 250);
setInterval(() => { for (const set of streams.values()) for (const s of set) s.res.write(': ka\n\n'); }, 15000);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.webm': 'video/webm','.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const body = (req) => new Promise((ok, bad) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > 8192) req.destroy(); }); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { bad(new GameError(400, 'bad_json', 'Bad request body.')); } }); });
const getRoom = (id) => rooms.get(id) ?? (() => { throw new GameError(404, 'no_room', 'Room not found. It may have expired.'); })();

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // api, rooms, :id, action
  if (req.method === 'GET' && url.pathname === '/api/board') {
    const { mode, status, updatedAt, version, pricesFrom, pricesTo, capMetric, cards } = freezePool('home', now());
    return send(res, 200, {
      mode, status, updatedAt, version, pricesFrom, pricesTo, capMetric,
      cards: cards.map(({ id, name, ticker, art, hype, role, tier, homeTurf, ability, stats, live, colors, glyph }) => ({
        id, name, ticker, art, hype, role, tier, homeTurf, ability, stats, quotedAt: live?.quotedAt, mint: live?.mint, colors, glyph,
      })),
    });
  }
  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'rooms') {
    const b = await body(req); const { room, token } = (b.solo ? createSoloRoom : createRoom)({ name: b.name, now: now() });
    rooms.set(room.id, room); persist();
    return send(res, 201, { roomId: room.id, token, invite: room.solo ? undefined : room.invite, solo: !!room.solo });
  }
  if (parts[1] !== 'rooms' || !parts[2]) return send(res, 404, { error: 'not_found' });
  const room = getRoom(parts[2]); const action = parts[3];
  const token = url.searchParams.get('token') ?? undefined;

  if (req.method === 'GET' && action === 'peek') {
    const seated = seatOf(room, token);
    return send(res, 200, { status: room.status, host: room.seats[0].name, full: !!room.seats[1], seated: seated !== null, active: room.expiresAt > now(), validInvite: url.searchParams.get('i') === room.invite });
  }
  if (req.method === 'GET' && action === 'state') {
    if (seatOf(room, token) === null) throw new GameError(403, 'not_seated', 'You do not have a seat in this room.');
    return send(res, 200, view(room, token, now()));
  }
  if (req.method === 'GET' && action === 'stream') {
    if (seatOf(room, token) === null) throw new GameError(403, 'not_seated', 'You do not have a seat in this room.');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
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
    const r = joinRoom(room, { invite: b.invite, name: b.name, token: t, now: now() });
    broadcast(room); return send(res, 200, r);
  }
  if (action === 'pick') { pick(room, { token: t, cardId: b.cardId, pickNo: b.pickNo, now: now() }); broadcast(room); return send(res, 200, view(room, t, now())); }
  if (action === 'commit') { commit(room, { token: t, cardId: b.cardId, loc: b.loc, stance: b.stance, now: now() }); broadcast(room); return send(res, 200, view(room, t, now())); }
  if (action === 'rematch') { rematch(room, { token: t, now: now() }); broadcast(room); return send(res, 200, view(room, t, now())); }
  if (action === 'name') { rename(room, { token: t, name: b.name }); broadcast(room); return send(res, 200, view(room, t, now())); }
  if (action === 'enter') { enterArena(room, { token: t }); broadcast(room); return send(res, 200, view(room, t, now())); }
  return send(res, 404, { error: 'not_found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/healthz') { const b = board.current(); return send(res, 200, { ok: true, rooms: rooms.size, commit: (process.env.RENDER_GIT_COMMIT || 'local').slice(0, 7), board: { status: b.status, updatedAt: b.updatedAt, lastAttemptAt: b.lastAttemptAt && new Date(b.lastAttemptAt).toISOString() } }); }
    if (url.pathname.startsWith('/board-art/')) {
      const name = url.pathname.slice('/board-art/'.length);
      if (!/^[a-f0-9]{16}.(png|jpg|webp|gif)$/.test(name) || !board.artDir) return send(res, 404, { error: 'not_found' });
      const data = await readFile(join(board.artDir, name)).catch(() => null);
      if (!data) return send(res, 404, { error: 'not_found' });
      res.writeHead(200, { 'content-type': TYPES[extname(name)], 'cache-control': 'public, max-age=604800, immutable', 'x-content-type-options': 'nosniff' });
      return res.end(data);
    }
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (!p || p.startsWith('r/') || p.startsWith('r\\')) p = 'index.html';
    const file = join(PUBLIC, p);
    if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
    const data = await readFile(file).catch(() => null);
    if (!data) return send(res, 404, { error: 'not_found' });
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(data);
  } catch (e) {
    if (e instanceof GameError) return send(res, e.status, { error: e.code, message: e.message });
    console.error(e); send(res, 500, { error: 'server', message: 'Something broke on the server.' });
  }
});
server.listen(PORT, () => console.log(`Draft Night preview on http://localhost:${PORT}`));
