// Draft Night room logic: pure state transitions, no I/O. `now` is injected for tests.
import { randomBytes } from 'node:crypto';
import { freezePool, LOCATIONS, STANCES } from './pool.js';

// ---- Preview defaults (recorded in docs/AI_HANDOFF.md) ----
export const PREVIEW = Object.freeze({
  picksPerPlayer: 5,
  // Snake order: A B | B A | A B | B A | A B
  order: [0, 1, 1, 0, 0, 1, 1, 0, 0, 1],
  clockMs: 40_000,          // per pick
  revealMs: 3_000,          // stage reveal time added before the next clock starts
  introMs: 4_000,           // "lights up" intro before pick 1
  expiry: 'auto-pick',      // clock expiry drafts the highest-ranked available coin
  roomTtlMs: 12 * 3600_000,
});

export class GameError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const err = (s, c, m) => { throw new GameError(s, c, m); };
const tok = (n = 12) => randomBytes(n).toString('base64url');
const cleanName = (n, fallback) => (String(n ?? '').replace(/[^\p{L}\p{N} _.\-!]/gu, '').trim().slice(0, 18) || fallback);

export function createRoom({ name, now }) {
  const id = tok(6).replace(/[-_]/g, 'x');
  const room = {
    id, invite: tok(9), createdAt: now, expiresAt: now + PREVIEW.roomTtlMs,
    status: 'lobby',
    seats: [{ token: tok(), name: cleanName(name, 'Host') }, null],
    pool: null, picks: [], deadline: null, startsAt: null, lastPickAt: null,
    arena: null, version: 1,
  };
  return { room, token: room.seats[0].token };
}

export function seatOf(room, token) {
  if (!token) return null;
  return room.seats.findIndex((s) => s && s.token === token) === -1 ? null : room.seats.findIndex((s) => s && s.token === token);
}

export function joinRoom(room, { invite, name, token, now }) {
  const existing = seatOf(room, token);
  if (existing !== null) return { token, seat: existing };          // rejoin from the same session
  if (invite !== room.invite) err(403, 'bad_invite', 'That invite link is not valid for this room.');
  if (room.seats[1]) err(409, 'room_full', 'This Draft Night already has two players. Seats are locked.');
  if (now > room.expiresAt) err(410, 'expired', 'This room has expired. Ask the host for a new invite.');
  room.seats[1] = { token: tok(), name: cleanName(name, 'Challenger') };
  // Draft starts now: freeze one pool + stat snapshot for the whole room.
  room.status = 'drafting';
  room.pool = freezePool(room.id, now);
  room.startsAt = now + PREVIEW.introMs;
  room.deadline = room.startsAt + PREVIEW.clockMs;
  room.version++;
  return { token: room.seats[1].token, seat: 1 };
}

export const onClock = (room) => (room.status === 'drafting' ? PREVIEW.order[room.picks.length] : null);

function applyPick(room, side, card, now, auto) {
  room.picks.push({ n: room.picks.length + 1, side, cardId: card.id, at: now, auto });
  room.lastPickAt = now;
  room.version++;
  if (room.picks.length === PREVIEW.order.length) {
    room.status = 'complete';
    room.deadline = null;
    room.arena = newArena(room);
  } else {
    room.deadline = now + PREVIEW.revealMs + PREVIEW.clockMs;
  }
}

export function pick(room, { token, cardId, pickNo, now }) {
  const side = seatOf(room, token);
  if (side === null) err(403, 'not_seated', 'Only the two seated players can pick.');
  if (room.status !== 'drafting') err(409, 'not_drafting', 'The draft is not open.');
  if (now < room.startsAt) err(409, 'not_started', 'Draft Night has not gone live yet.');
  if (pickNo !== undefined && pickNo !== room.picks.length + 1) err(409, 'stale_pick', 'That pick slot has already been used.');
  if (onClock(room) !== side) err(409, 'not_your_turn', 'It is not your pick.');
  const card = room.pool.cards.find((c) => c.id === cardId);
  if (!card) err(400, 'unknown_card', 'That coin is not in this room\'s pool.');
  if (room.picks.some((p) => p.cardId === cardId)) err(409, 'taken', `${card.ticker} has already been drafted.`);
  applyPick(room, side, card, now, false);
}

/** Clock expiry: auto-draft the highest-ranked available coin for the player on the clock. */
export function tick(room, now) {
  if (room.status !== 'drafting' || now < room.deadline) return false;
  const taken = new Set(room.picks.map((p) => p.cardId));
  const best = room.pool.cards.filter((c) => !taken.has(c.id)).sort((a, b) => a.rank - b.rank)[0];
  applyPick(room, onClock(room), best, now, true);
  return true;
}

export const lineup = (room, side) => room.picks.filter((p) => p.side === side).map((p) => ({ ...room.pool.cards.find((c) => c.id === p.cardId), pickNo: p.n }));

// ---------------- Attention Wars (preview exchange) ----------------
function newArena(room) {
  const threats = [];
  for (const side of [0, 1]) for (const c of lineup(room, side)) if (c.ability.kind === 'opener-threat') threats.push({ side, cardId: c.id, loc: c.ability.loc });
  return { exchange: 1, threats, commits: [null, null], result: null, revealedAt: null, history: [] };
}

export function commit(room, { token, cardId, loc, stance, now }) {
  const side = seatOf(room, token);
  if (side === null) err(403, 'not_seated', 'Only the two seated players can commit.');
  if (room.status !== 'complete' || !room.arena) err(409, 'no_arena', 'Attention Wars opens after both starting fives are set.');
  const a = room.arena;
  if (a.result) err(409, 'revealed', 'This exchange has already been revealed.');
  if (a.commits[side]) err(409, 'locked', 'Your commitment is already locked.');
  const mine = lineup(room, side);
  if (!mine.some((c) => c.id === cardId)) err(400, 'not_yours', 'Commit a card from your own starting five.');
  if (a.threats.some((t) => t.cardId === cardId)) err(400, 'on_board', 'That card is already on the board.');
  if (!LOCATIONS.some((l) => l.id === loc)) err(400, 'bad_loc', 'Pick one of the three locations.');
  if (!STANCES.some((s) => s.id === stance)) err(400, 'bad_stance', 'Pick Momentum, Defend, or Counter.');
  a.commits[side] = { cardId, loc, stance, at: now };
  if (a.commits[0] && a.commits[1]) { a.result = resolve(room); a.revealedAt = now; }
  room.version++;
}

export function nextExchange(room, { token }) {
  if (seatOf(room, token) === null) err(403, 'not_seated', 'Only seated players can reset the exchange.');
  const a = room.arena;
  if (!a?.result) err(409, 'not_revealed', 'Finish this exchange first.');
  a.history.push({ exchange: a.exchange, commits: a.commits, result: a.result });
  a.exchange++; a.commits = [null, null]; a.result = null; a.revealedAt = null;
  room.version++;
}

const card = (room, id) => room.pool.cards.find((c) => c.id === id);
const nameOf = (room, side) => room.seats[side].name;

export function power(c, loc, stance, vsStance) {
  let p = c.hype; const notes = [];
  if (c.ability.kind === 'turf' && c.ability.loc === loc) { p += c.ability.bonus; notes.push(`${c.ability.name} +${c.ability.bonus}`); }
  if (c.ability.kind === 'stance' && c.ability.stance === stance) { p += c.ability.bonus; notes.push(`${c.ability.name} +${c.ability.bonus}`); }
  const s = STANCES.find((x) => x.id === stance);
  if (vsStance && s.beats === vsStance) { p += 3; notes.push(`${s.name} beats ${STANCES.find((x) => x.id === vsStance).name} +3`); }
  return { p, notes };
}

/**
 * Preview resolution for one exchange. Produces a per-location outcome only.
 * Match scoring, full balance, and tie handling are deliberately left open.
 */
export function resolve(room) {
  const a = room.arena;
  const out = [];
  for (const L of LOCATIONS) {
    const commits = [0, 1].filter((s) => a.commits[s].loc === L.id).map((s) => ({ side: s, ...a.commits[s], card: card(room, a.commits[s].cardId) }));
    const threats = a.threats.filter((t) => t.loc === L.id).map((t) => ({ ...t, card: card(room, t.cardId) }));
    const r = { loc: L.id, name: L.name, kind: 'quiet', winner: null, text: 'Nobody showed up.', tags: [] };
    if (commits.length === 2) {
      const [x, y] = commits;
      const px = power(x.card, L.id, x.stance, y.stance), py = power(y.card, L.id, y.stance, x.stance);
      r.kind = 'duel'; r.power = { [x.side]: px, [y.side]: py };
      if (px.p === py.p) { r.winner = null; r.text = `${x.card.ticker} and ${y.card.ticker} stall at ${px.p}–${py.p}. Contested (tie handling open).`; }
      else { const w = px.p > py.p ? x : y, l = w === x ? y : x; r.winner = w.side;
        r.text = `${w.card.ticker} beats ${l.card.ticker} ${Math.max(px.p, py.p)}–${Math.min(px.p, py.p)} and takes ${L.name}.`; }
      if (commits.some((c) => c.card.ability.kind === 'unbothered')) r.tags.push('chill-covered');
    } else if (commits.length === 1) {
      const [x] = commits; const enemyThreat = threats.find((t) => t.side !== x.side);
      if (enemyThreat) {
        r.kind = 'held'; r.winner = x.side; r.tags.push('threat-answered');
        r.text = `${nameOf(room, x.side)} stays home: ${x.card.ticker} answers ${enemyThreat.card.ticker}'s threat and holds ${L.name}.`;
      } else if (x.card.ability.kind === 'unbothered' && x.card.ability.loc === L.id) {
        r.kind = 'take'; r.winner = x.side; r.tags.push('chill-payoff');
        r.text = `Nobody covered ${L.name}. ${x.card.ticker} is ${x.card.ability.name} and takes ${L.name} outright.`;
      } else {
        r.kind = 'momentum'; r.winner = x.side;
        r.text = `${x.card.ticker} walks into an empty ${L.name} and builds momentum there.`;
      }
    }
    for (const t of threats) {
      if (commits.some((c) => c.side !== t.side)) continue;          // answered
      if (commits.length) continue;                                  // own card is here too; threat stands behind it
      r.kind = 'threat-take'; r.winner = t.side; r.tags.push('threat-unanswered');
      r.text = `${L.name} was left unguarded. ${t.card.ticker} lands ${t.card.ability.name} and takes ${L.name}.`;
    }
    out.push(r);
  }
  const chill = out.find((r) => r.tags.includes('chill-payoff'));
  let headline = 'Exchange revealed.';
  if (chill) {
    const p = room.picks.find((x) => x.cardId === 'chillguy');
    headline = `The late pick pays off: CHILLGUY (pick #${p.n}) takes The Trenches while the defense stayed home.`;
  } else if (out.some((r) => r.tags.includes('chill-covered'))) headline = 'The read was right: The Trenches were covered, so CHILLGUY lost its opening.';
  return { locations: out, headline, note: 'Preview exchange only. Match scoring, balance and ties are still open.' };
}

// ---------------- per-viewer projection ----------------
export function view(room, token, now) {
  const side = seatOf(room, token);
  const a = room.arena;
  let arena = null;
  if (a) {
    arena = {
      exchange: a.exchange, threats: a.threats, result: a.result, revealedAt: a.revealedAt,
      // The opponent's commitment stays hidden until both sides lock.
      commits: a.commits.map((c, s) => (c && (a.result || s === side) ? c : c ? { locked: true } : null)),
      historyCount: a.history.length,
    };
  }
  return {
    id: room.id, status: room.status, version: room.version, side, serverNow: now,
    seats: room.seats.map((s) => (s ? { name: s.name } : null)),
    invite: side === 0 ? room.invite : undefined,
    pool: room.pool, picks: room.picks, onClock: onClock(room),
    startsAt: room.startsAt, deadline: room.deadline, lastPickAt: room.lastPickAt,
    preview: PREVIEW,
    lineups: room.pool ? [lineup(room, 0), lineup(room, 1)] : null,
    arena, locations: LOCATIONS, stances: STANCES,
  };
}
