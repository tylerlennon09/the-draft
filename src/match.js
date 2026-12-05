// Attention Wars: a short match on the exact drafted lineups.
// Preview baseline (tune locally): 5 exchanges, each drafted card plays once, control persists.
import { LOCATIONS, STANCES } from './pool.js';

export const MATCH = Object.freeze({ exchanges: 5, stanceEdge: 3, threatExchange: 1 });

/**
 * Rule switches, so the simulator can compare variants.
 * - breach: a lone card at a location the opponent holds only breaks the hold (it goes open); taking it needs a won clash or a later walk-in.
 * - unbothered: 'held'  = CHILLGUY gets its bonus in a clash at The Trenches while the opponent holds it.
 *               'empty' = legacy preview: CHILLGUY was only flavored for claiming an empty Trenches (no real edge).
 */
export const RULES = Object.freeze({ breach: 'open', homeBonus: 0, unbothered: 'held' });
export const LEGACY_RULES = Object.freeze({ breach: false, homeBonus: 0, unbothered: 'empty' });

/** Strength of one committed card at a location, with a readable breakdown. */
export function power(c, loc, stance, vsStance, ctx = {}) {
  const rules = ctx.rules ?? RULES;
  const parts = [{ label: `${c.ticker} Hype`, v: c.hype }];
  if (c.ability.kind === 'turf' && c.ability.loc === loc) parts.push({ label: c.ability.name, v: c.ability.bonus, ability: true });
  if (c.ability.kind === 'stance' && c.ability.stance === stance) parts.push({ label: c.ability.name, v: c.ability.bonus, ability: true });
  if (c.ability.kind === 'unbothered' && rules.unbothered === 'held' && c.ability.loc === loc && ctx.oppHolds) parts.push({ label: `${c.ability.name} (they hold it)`, v: c.ability.bonus, ability: true, edge: true });
  if (rules.homeBonus && ctx.home) parts.push({ label: 'Home ground', v: rules.homeBonus, ability: true });
  const s = STANCES.find((x) => x.id === stance);
  if (vsStance && s.beats === vsStance) parts.push({ label: `${s.name} beats ${STANCES.find((x) => x.id === vsStance).name}`, v: MATCH.stanceEdge, stance: true });
  return { p: parts.reduce((n, x) => n + x.v, 0), parts };
}

export function newMatch(no, lineups) {
  // The opening threat is a public telegraph for exchange 1 only. The card itself stays playable.
  let threat = null;
  for (const side of [0, 1]) for (const c of lineups[side]) if (c.ability.kind === 'opener-threat') threat = { side, cardId: c.id, loc: c.ability.loc, exchange: MATCH.threatExchange };
  return { no, exchange: 1, total: MATCH.exchanges, control: Object.fromEntries(LOCATIONS.map((l) => [l.id, null])), used: [[], []], threat, commits: [null, null], log: [], over: false, winner: null, recap: null };
}

export const holds = (control, side) => Object.values(control).filter((v) => v === side).length;

/**
 * Resolve one simultaneous exchange. Pure: returns per-location events and the new control map.
 * - Both sides at a location: higher power wins it (flip if needed); a tie leaves prior control intact.
 * - One side alone: claims an open location or keeps its own. At an opponent-held location it only breaks the hold (breach rule).
 * - Nobody there: control stays, except an unanswered opening threat claims its location for its owner.
 */
export function resolveExchange({ card, control, threat, exchange, commits, names, rules = RULES }) {
  const next = { ...control };
  const events = [];
  for (const L of LOCATIONS) {
    const here = [0, 1].filter((s) => commits[s].loc === L.id).map((s) => ({ side: s, ...commits[s], card: card(commits[s].cardId) }));
    const t = threat && threat.exchange === exchange && threat.loc === L.id ? { ...threat, card: card(threat.cardId) } : null;
    const from = control[L.id];
    const ev = { loc: L.id, name: L.name, from, to: from, kind: 'quiet', winner: null, arrivals: here.map((h) => ({ side: h.side, cardId: h.cardId, stance: h.stance })), tags: [], text: '', math: null };
    if (here.length === 2) {
      const [a, b] = here;
      const pa = power(a.card, L.id, a.stance, b.stance, { oppHolds: from === b.side, home: from === a.side, rules });
      const pb = power(b.card, L.id, b.stance, a.stance, { oppHolds: from === a.side, home: from === b.side, rules });
      ev.math = { [a.side]: pa, [b.side]: pb };
      if (pa.p === pb.p) {
        ev.kind = 'stall';
        ev.text = `${a.card.ticker} and ${b.card.ticker} stall ${pa.p}–${pb.p} at ${L.name}. ${from === null ? 'It stays open.' : `${names[from]} keeps it.`}`;
      } else {
        const w = pa.p > pb.p ? a : b, l = w === a ? b : a, wp = Math.max(pa.p, pb.p), lp = Math.min(pa.p, pb.p);
        ev.kind = 'clash'; ev.winner = w.side; ev.to = w.side;
        ev.text = `${w.card.ticker} beats ${l.card.ticker} ${wp}–${lp}${from === w.side ? ` and ${names[w.side]} holds ${L.name}` : from === null ? ` and ${names[w.side]} takes ${L.name}` : ` and flips ${L.name} to ${names[w.side]}`}.`;
        const edge = (w === a ? pa : pb).parts.find((p) => p.edge);
        if (edge && wp - edge.v <= lp) {
          ev.tags.push('specialist-payoff');
          ev.text = `${w.card.ticker} is ${w.card.ability.name} in ${names[l.side]}'s ${L.name}: ${wp}–${lp}, flipping it to ${names[w.side]}. Without the edge it was ${wp - edge.v}–${lp}, ${wp - edge.v < lp ? 'a loss' : 'a stall'}.`;
        }
        if (l.card.ability.kind === 'unbothered') ev.tags.push('specialist-covered');
      }
    } else if (here.length === 1) {
      const [a] = here;
      if (rules.breach === 'hold' && from === 1 - a.side) {
        ev.kind = 'repelled'; ev.tags.push('repelled');
        ev.text = `${a.card.ticker} walks into ${names[from]}'s ${L.name} but nobody is there to beat. ${names[from]} keeps it.`;
      } else if (rules.breach === 'open' && from === 1 - a.side) {
        ev.kind = 'breach'; ev.to = null; ev.tags.push('breach');
        ev.text = `${a.card.ticker} walks into ${names[from]}'s ${L.name} unopposed and breaks the hold. It is open again.`;
      } else {
        ev.kind = 'claim'; ev.winner = a.side; ev.to = a.side;
        if (t && t.side !== a.side) { ev.tags.push('threat-answered'); ev.text = `${names[a.side]} answers ${t.card.ticker}'s threat: ${a.card.ticker} walks into ${L.name} unopposed and ${from === a.side ? 'holds' : 'claims'} it.`; }
        else if (rules.unbothered === 'empty' && a.card.ability.kind === 'unbothered' && a.card.ability.loc === L.id) { ev.tags.push('specialist-payoff'); ev.text = `Nobody covered ${L.name}. ${a.card.ticker} is ${a.card.ability.name} and ${from === a.side ? 'holds' : from === null ? 'takes' : 'flips'} it for ${names[a.side]}.`; }
        else ev.text = `${a.card.ticker} meets no one at ${L.name}, so ${names[a.side]} ${from === a.side ? 'keeps' : from === null ? 'claims' : 'flips'} it.`;
      }
    } else if (t) {
      ev.kind = 'threat'; ev.winner = t.side; ev.to = t.side; ev.tags.push('threat-unanswered');
      ev.text = `${L.name} was left unguarded, so ${t.card.ticker}'s ${t.card.ability.name} claims it for ${names[t.side]}.`;
    } else ev.text = from === null ? `${L.name} stays open.` : `Nobody came to ${L.name}. ${names[from]} keeps it.`;
    ev.flipped = ev.to !== from;
    next[L.id] = ev.to;
    events.push(ev);
  }
  return { events, control: next };
}

export function finalize(m, card, picks, names) {
  const score = [holds(m.control, 0), holds(m.control, 1)];
  m.over = true;
  m.winner = score[0] === score[1] ? 'draw' : score[0] > score[1] ? 0 : 1;
  const pickNo = (id) => picks.find((p) => p.cardId === id)?.n;
  // Who secured each location at the end.
  const owners = LOCATIONS.map((L) => {
    const owner = m.control[L.id];
    let by = null;
    for (const entry of m.log) { const ev = entry.events.find((e) => e.loc === L.id); if (ev.to === owner && owner !== null && (ev.flipped || ev.kind !== 'quiet')) by = { exchange: entry.exchange, cardId: ev.arrivals.find((x) => x.side === owner)?.cardId ?? m.threat?.cardId, kind: ev.kind }; }
    return { loc: L.id, name: L.name, owner, by: by && { ...by, pickNo: pickNo(by.cardId), ticker: card(by.cardId)?.ticker } };
  });
  // Decisive moment: the latest flip that the winner kept.
  let decisive = null;
  if (m.winner !== 'draw') {
    for (const o of owners) if (o.owner === m.winner && o.by && (!decisive || o.by.exchange >= decisive.exchange)) decisive = { ...o.by, loc: o.name };
  }
  // Was the result decided late? Compare standings before the final exchange.
  const prev = m.log.at(-1).before; const before = [holds(prev, 0), holds(prev, 1)];
  const leaderBefore = before[0] === before[1] ? 'level' : before[0] > before[1] ? 0 : 1;
  const swing = leaderBefore !== m.winner;
  // Credible alternative: could the other player have changed the result in the final exchange?
  const alts = [];
  const last = m.log.at(-1);
  for (const side of m.winner === 'draw' ? [0, 1] : [1 - m.winner]) {
    const mine = last.commits[side];
    for (const L of LOCATIONS) {
      if (L.id === mine.loc) continue;
      const commits = last.commits.map((c, s) => (s === side ? { ...c, loc: L.id } : c));
      const r = resolveExchange({ card, control: prev, threat: m.threat, exchange: last.exchange, commits, names });
      const sc = [holds(r.control, 0), holds(r.control, 1)];
      const w = sc[0] === sc[1] ? 'draw' : sc[0] > sc[1] ? 0 : 1;
      const better = w === side || (w === 'draw' && m.winner !== 'draw');
      if (better) alts.push({ side, ticker: card(mine.cardId).ticker, loc: L.name, result: w === 'draw' ? `a ${sc[0]}–${sc[1]} draw` : `a ${Math.max(...sc)}–${Math.min(...sc)} win` });
    }
  }
  m.recap = { score, owners, decisive, swing, leaderBefore, before, alts: alts.slice(0, 2) };
}
