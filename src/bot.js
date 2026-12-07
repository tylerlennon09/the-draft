// Bot 1: the automated opponent for solo practice.
// It reads public state only (pool, picks, lineups, used cards, control, the opening threat).
// It never reads the human's hidden commitment, so its move is the same whatever the human locked.
import { LOCATIONS, STANCES } from './pool.js';
import { resolveExchange, holds } from './match.js';
import { arenaRole } from '../public/roles.js';
import { canDraftTier } from '../public/tiers.js';

export const BOT = Object.freeze({
  name: 'Bot 1',
  pickDelayMs: 250,   // after the previous pick's stage reveal
  commitDelayMs: 2_500, // after an exchange opens, so the human sees "Bot 1 is choosing…"
});

/**
 * Draft: best available by rank with a little noise, steered toward a Bag Breach squad:
 * a repeated arena role costs rank, and the last picks look for a Marksman and an Anchor if missing.
 */
export function botPick(room, rng = Math.random) {
  const taken = new Set(room.picks.map((p) => p.cardId));
  const side = room.seats.findIndex((x) => x?.bot);
  const held = room.picks.filter((p) => p.side === side).map((p) => room.pool.cards.find((c) => c.id === p.cardId).tier);
  const open = room.pool.cards.filter((c) => !taken.has(c.id) && canDraftTier(held, c.tier));
  const have = room.picks.filter((p) => p.side === side).map((p) => arenaRole(room.pool.cards.find((c) => c.id === p.cardId).role).key);
  const late = have.length >= 3;
  const cost = (c) => {
    const k = arenaRole(c.role).key, dup = have.filter((h) => h === k).length;
    const need = late && (k === 'Marksman' || k === 'Anchor') && !have.includes(k) ? -3 : 0;
    return c.rank + dup * 3.5 + need + rng() * 4;
  };
  return open.map((c) => ({ c, s: cost(c) })).sort((a, b) => a.s - b.s)[0].c.id;
}

const score = (control, side) => holds(control, side) - holds(control, 1 - side);

/**
 * Match move: try every legal (card, location, stance) against every legal opponent reply,
 * resolve each pair with the real rules, and keep the move with the best average outcome.
 * On the last exchange it maximizes wins instead. Small cost for spending strong cards early.
 */
export function botMove(room, side, { card, lineups, rng = Math.random } = {}) {
  const m = room.match, opp = 1 - side;
  const mine = lineups[side].filter((c) => !m.used[side].includes(c.id));
  const theirs = lineups[opp].filter((c) => !m.used[opp].includes(c.id));
  const moves = (hand) => hand.flatMap((c) => LOCATIONS.flatMap((L) => STANCES.map((s) => ({ cardId: c.id, loc: L.id, stance: s.id }))));
  const replies = moves(theirs);
  const last = m.exchange >= m.total;
  const names = ['Bot', 'Bot'];
  const scored = moves(mine).map((mv) => {
    let total = 0;
    for (const r of replies) {
      const commits = side === 0 ? [mv, r] : [r, mv];
      const { control } = resolveExchange({ card, control: m.control, threat: m.threat, exchange: m.exchange, commits, names });
      const d = score(control, side);
      total += last ? (d > 0 ? 1 : d === 0 ? 0.4 : 0) : d;
    }
    const c = card(mv.cardId);
    const spend = last ? 0 : 0.04 * c.hype * (m.total - m.exchange) / m.total;
    return { mv, v: total / replies.length - spend };
  }).sort((a, b) => b.v - a.v);
  const top = scored.filter((x) => x.v >= scored[0].v - 0.03);
  return top[Math.floor(rng() * top.length)].mv;
}
