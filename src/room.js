// Draft Night room logic: pure state transitions, no I/O. `now` is injected for tests.
import { randomBytes } from 'node:crypto';
import { freezePool, LOCATIONS, STANCES } from './pool.js';
import { canDraftTier, TOP_TIER_LIMIT } from '../public/tiers.js';
import { newMatch, resolveExchange, finalize } from './match.js';
import { BOT, botPick, botMove } from './bot.js';
import { CUSTOM_LIMIT } from './custom.js';
export { power } from './match.js';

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

// Solo Bag Breach drafts: 25 s per pick, about a second of reveal, a short opening beat (tune here).
const SOLO_PREVIEW = Object.freeze({ ...PREVIEW, clockMs: 25_000, revealMs: 1_000, introMs: 1_500 });
const draftRules = (room) => room.solo ? SOLO_PREVIEW : PREVIEW;

export class GameError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const err = (s, c, m) => { throw new GameError(s, c, m); };
const tok = (n = 12) => randomBytes(n).toString('base64url');
const cleanName = (n, fallback) => (String(n ?? '').replace(/[^\p{L}\p{N} _.\-!]/gu, '').trim().slice(0, 18) || fallback);

export function createRoom({ name, now, custom = [] }) {
  const id = tok(6).replace(/[-_]/g, 'x');
  const room = {
    id, invite: tok(9), createdAt: now, expiresAt: now + PREVIEW.roomTtlMs,
    status: 'lobby',
    seats: [{ token: tok(), name: cleanName(name, 'Host') }, null],
    pool: null, picks: [], deadline: null, startsAt: null, lastPickAt: null,
    match: null, entered: [false, false], version: 1, custom: custom.slice(0, CUSTOM_LIMIT),
  };
  return { room, token: room.seats[0].token };
}

/** Solo practice: the human takes seat one, Bot 1 fills seat two, and the draft starts immediately. Same pool, snake, and match rules. */
export function createSoloRoom({ name, now, custom = [] }) {
  const { room, token } = createRoom({ name: name || 'Player', now, custom });
  room.solo = true;
  room.seats[0].name = cleanName(name, 'Player');
  room.seats[1] = { token: tok(), name: BOT.name, bot: true };
  room.status = 'drafting';
  room.pool = freezePool(room.id, now, undefined, room.custom);
  room.startsAt = now + draftRules(room).introMs;
  room.deadline = room.startsAt + draftRules(room).clockMs;
  room.entered[1] = true;
  return { room, token };
}

/**
 * Let Bot 1 act if it is due. Called by the server tick; pure apart from the injected now and rng.
 * Draft: picks after the previous stage reveal plus a short delay. Match: locks a move a moment after each exchange opens,
 * computed from public state only. Returns true when it acted. Safe to call any number of times.
 */
export function botAct(room, now, rng = Math.random) {
  const b = room.seats.findIndex((s) => s?.bot);
  if (b === -1) return false;
  if (room.status === 'drafting') {
    if (onClock(room) !== b) return false;
    const due = Math.max(room.startsAt, (room.lastPickAt ?? 0) + draftRules(room).revealMs) + BOT.pickDelayMs;
    if (now < due) return false;
    const id = botPick(room, rng);
    const card = room.pool.cards.find((c) => c.id === id);
    applyPick(room, b, card, now, false);
    return true;
  }
  const m = room.match;
  if (room.status !== 'complete' || !m || m.over || m.commits[b]) return false;
  if (now < (m.openedAt ?? 0) + BOT.commitDelayMs) return false;
  const mv = botMove(room, b, { card: cardFn(room), lineups: [lineup(room, 0), lineup(room, 1)], rng });
  commit(room, { token: room.seats[b].token, ...mv, now });
  return true;
}

export function seatOf(room, token) {
  if (!token) return null;
  return room.seats.findIndex((s) => s && s.token === token) === -1 ? null : room.seats.findIndex((s) => s && s.token === token);
}

/** Optional naming in room setup (the lobby), before or during the draft. */
export function rename(room, { token, name }) {
  const side = seatOf(room, token);
  if (side === null) err(403, 'not_seated', 'Only seated players can set a name.');
  if (room.seats[side].bot) err(403, 'bot', 'Bot 1 keeps its name.');
  room.seats[side].name = cleanName(name, side === 0 ? (room.solo ? 'Player' : 'Host') : 'Challenger');
  room.version++;
}

export function joinRoom(room, { invite, name, token, now }) {
  const existing = seatOf(room, token);
  if (existing !== null) return { token, seat: existing };          // rejoin from the same session
  if (invite !== room.invite) err(403, 'bad_invite', 'That invite link is not valid for this room.');
  if (room.seats[1]) err(409, 'room_full', 'This Draft Night already has two players. Seats are locked.');
  if (now > room.expiresAt) err(410, 'expired', 'This room has expired. Ask the host for a new invite.');
  room.seats[1] = { token: tok(), name: cleanName(name, 'Challenger') };
  // Draft starts now: freeze one pool + stat snapshot for the whole room, custom coins included.
  room.status = 'drafting';
  room.pool = freezePool(room.id, now, undefined, room.custom ?? []);
  room.startsAt = now + draftRules(room).introMs;
  room.deadline = room.startsAt + draftRules(room).clockMs;
  room.version++;
  return { token: room.seats[1].token, seat: 1 };
}

/** Draft setup in a shared room: the host adds a reviewed coin while the room waits for the second player. */
export function addCustom(room, { token, coin }) {
  const side = seatOf(room, token);
  if (side !== 0) err(403, 'host_only', 'Only the host can change the draft setup.');
  if (room.status !== 'lobby') err(409, 'draft_started', 'The draft has started. Coins can only be added before the first pick.');
  room.custom ??= [];
  if (room.custom.some((c) => c.mint === coin.mint)) err(409, 'duplicate', `${coin.ticker} is already in this draft.`);
  if (room.custom.length >= CUSTOM_LIMIT) err(409, 'custom_full', `A draft can add ${CUSTOM_LIMIT} coins by CA.`);
  room.custom.push(coin); room.version++;
}
export function removeCustom(room, { token, mint }) {
  if (seatOf(room, token) !== 0) err(403, 'host_only', 'Only the host can change the draft setup.');
  if (room.status !== 'lobby') err(409, 'draft_started', 'The draft has started.');
  room.custom = (room.custom ?? []).filter((c) => c.mint !== mint); room.version++;
}

export const onClock = (room) => (room.status === 'drafting' ? PREVIEW.order[room.picks.length] : null);

function applyPick(room, side, card, now, auto) {
  room.picks.push({ n: room.picks.length + 1, side, cardId: card.id, at: now, auto });
  room.lastPickAt = now;
  room.version++;
  if (room.picks.length === PREVIEW.order.length) {
    room.status = 'complete';
    room.deadline = null;
    room.match = newMatch(1, [lineup(room, 0), lineup(room, 1)]);
    room.match.openedAt = now;
  } else {
    room.deadline = now + draftRules(room).revealMs + draftRules(room).clockMs;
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
  if (!canDraftTier(tiersHeld(room, side), card.tier)) err(409, 'tier_limit', `A five can hold ${TOP_TIER_LIMIT} Red Sweep coins. Pick a Flush or Wick coin.`);
  applyPick(room, side, card, now, false);
}

/** Clock expiry: auto-draft the highest-ranked available coin for the player on the clock. */
export function tick(room, now) {
  if (room.status !== 'drafting' || now < room.deadline) return false;
  const taken = new Set(room.picks.map((p) => p.cardId));
  const held = tiersHeld(room, onClock(room));
  const best = room.pool.cards.filter((c) => !taken.has(c.id) && canDraftTier(held, c.tier)).sort((a, b) => a.rank - b.rank)[0];
  applyPick(room, onClock(room), best, now, true);
  return true;
}

/** Tiers a side has drafted so far (the top-tier limit reads this). */
export const tiersHeld = (room, side) => room.picks.filter((p) => p.side === side).map((p) => room.pool.cards.find((c) => c.id === p.cardId)?.tier);

export const lineup = (room, side) => room.picks.filter((p) => p.side === side).map((p) => ({ ...room.pool.cards.find((c) => c.id === p.cardId), pickNo: p.n }));


// ---------------- Attention Wars match ----------------
const names = (room) => room.seats.map((s) => s.name);
const cardFn = (room) => (id) => room.pool.cards.find((c) => c.id === id);

/** Players step from the lineup reveal into the arena; stored server-side so a refresh lands in the right phase. */
export function enterArena(room, { token }) {
  const side = seatOf(room, token);
  if (side === null) err(403, 'not_seated', 'Only seated players can enter.');
  if (room.status !== 'complete') err(409, 'no_arena', 'Attention Wars opens after both starting fives are set.');
  room.entered[side] = true; room.version++;
}

export function commit(room, { token, cardId, loc, stance, now }) {
  const side = seatOf(room, token);
  if (side === null) err(403, 'not_seated', 'Only the two seated players can commit.');
  if (room.status !== 'complete' || !room.match) err(409, 'no_arena', 'Attention Wars opens after both starting fives are set.');
  const m = room.match;
  if (m.over) err(409, 'over', 'This match is over. Start a rematch.');
  if (m.commits[side]) err(409, 'locked', 'Your commitment is already locked.');
  if (!lineup(room, side).some((c) => c.id === cardId)) err(400, 'not_yours', 'Commit a card from your own starting five.');
  if (m.used[side].includes(cardId)) err(409, 'used', 'That card has already been played this match.');
  if (!LOCATIONS.some((l) => l.id === loc)) err(400, 'bad_loc', 'Pick one of the three locations.');
  if (!STANCES.some((s) => s.id === stance)) err(400, 'bad_stance', 'Pick Momentum, Defend, or Counter.');
  m.commits[side] = { cardId, loc, stance, at: now };
  if (m.commits[0] && m.commits[1]) reveal(room, now);
  room.version++;
}

function reveal(room, now) {
  const m = room.match, before = { ...m.control };
  const r = resolveExchange({ card: cardFn(room), control: m.control, threat: m.threat, exchange: m.exchange, commits: m.commits, names: names(room) });
  m.log.push({ exchange: m.exchange, commits: m.commits, events: r.events, before, after: r.control, at: now });
  m.control = r.control;
  for (const s of [0, 1]) m.used[s].push(m.commits[s].cardId);
  m.commits = [null, null];
  if (m.exchange >= m.total) finalize(m, cardFn(room), room.picks, names(room));
  else { m.exchange++; m.openedAt = now; }
}

export function rematch(room, { token, now = Date.now() }) {
  if (seatOf(room, token) === null) err(403, 'not_seated', 'Only seated players can start a rematch.');
  if (!room.match?.over) err(409, 'not_over', 'Finish this match first.');
  room.match = newMatch(room.match.no + 1, [lineup(room, 0), lineup(room, 1)]);
  room.match.openedAt = now;
  room.version++;
}

/** The settled room phase. Clients render from this, never from stale animation state. */
export function phase(room) {
  if (room.status !== 'complete') return room.status;
  return room.match?.over ? 'final' : 'match';
}

// ---------------- per-viewer projection ----------------
export function view(room, token, now) {
  const side = seatOf(room, token);
  const m = room.match;
  const match = m && {
    no: m.no, exchange: m.exchange, total: m.total, control: m.control, used: m.used, threat: m.threat,
    over: m.over, winner: m.winner, recap: m.recap, log: m.log,
    // The opponent's commitment stays hidden until both lock (then it moves into the log).
    commits: m.commits.map((c, s) => (c && s === side ? c : c ? { locked: true } : null)),
  };
  return {
    id: room.id, status: room.status, phase: phase(room), version: room.version, side, serverNow: now,
    seats: room.seats.map((s) => (s ? { name: s.name, bot: !!s.bot } : null)), solo: !!room.solo,
    invite: side === 0 && !room.solo ? room.invite : undefined,
    pool: room.pool, picks: room.picks, onClock: onClock(room),
    startsAt: room.startsAt, deadline: room.deadline, lastPickAt: room.lastPickAt,
    preview: draftRules(room), entered: room.entered,
    custom: (room.custom ?? []).map(({ mint, ticker, name, capText, art }) => ({ mint, ticker, name, capText, art })),
    lineups: room.pool ? [lineup(room, 0), lineup(room, 1)] : null,
    match, locations: LOCATIONS, stances: STANCES,
  };
}
