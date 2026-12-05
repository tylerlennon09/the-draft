// Strategy simulator for Attention Wars tuning. Usage: node scripts/sim.js [matches]
// Plays random snake drafts from the sample pool, then scripted bots, under the legacy and current rules.
import { BASE_POOL, LOCATIONS, STANCES } from '../src/pool.js';
import { resolveExchange, power, holds, RULES, LEGACY_RULES, MATCH } from '../src/match.js';

const N = Number(process.argv[2] ?? 4000);
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pickOf = (arr) => arr[Math.floor(rnd() * arr.length)];
const ORDER = [0, 1, 1, 0, 0, 1, 1, 0, 0, 1];
const card = (id) => BASE_POOL.find((c) => c.id === id);
const names = ['Bot 1', 'Bot 2'];

function draft() {
  const board = [...BASE_POOL].sort((a, b) => (a.rank + rnd() * 6) - (b.rank + rnd() * 6));
  const lineups = [[], []], pickNo = {};
  ORDER.forEach((side, i) => { const c = board.shift(); lineups[side].push(c.id); pickNo[c.id] = i + 1; });
  return { lineups, pickNo };
}
const bestStance = (c) => (c.ability.kind === 'stance' ? c.ability.stance : pickOf(STANCES).id);
function strongest(hand, loc, ctx) {
  return hand.map((id) => { const c = card(id), st = bestStance(c); return { id, st, p: power(c, loc, st, null, ctx).p }; }).sort((a, b) => b.p - a.p)[0];
}
// Where a spreader goes: open first, then enemy-held, never its own while anything else exists.
function spreadTarget(control, side) {
  const open = LOCATIONS.filter((l) => control[l.id] === null).map((l) => l.id);
  const enemy = LOCATIONS.filter((l) => control[l.id] === 1 - side).map((l) => l.id);
  return open.length ? pickOf(open) : enemy.length ? pickOf(enemy) : pickOf(LOCATIONS).id;
}
const POLICY = {
  // Avoid the opponent: claim open ground, walk into their territory.
  spread(st, side, rules) { const loc = spreadTarget(st.control, side); const c = strongest(st.hand[side], loc, { oppHolds: st.control[loc] === 1 - side, rules }); return { cardId: c.id, loc, stance: c.st }; },
  // Read the spreader: go where they are likely to go (defend home if they will breach it), with the strongest card.
  force(st, side, rules) {
    const opp = 1 - side, loc = spreadTarget(st.control, opp); // predict the spreader: open ground first, else our territory
    const c = strongest(st.hand[side], loc, { oppHolds: st.control[loc] === opp, rules });
    return { cardId: c.id, loc, stance: card(c.id).ability.kind === 'stance' ? c.st : pickOf(['defend', 'counter']) };
  },
  // Spread while level or ahead; force clashes when trailing.
  adaptive(st, side, rules) { return holds(st.control, side) < holds(st.control, 1 - side) ? POLICY.force(st, side, rules) : POLICY.spread(st, side, rules); },
};

function play(p0, p1, rules) {
  const { lineups, pickNo } = draft();
  const st = { control: { feed: null, trenches: null, groupchat: null }, hand: lineups.map((l) => [...l]) };
  let threat = null; lineups.forEach((l, s) => { if (l.includes('remix')) threat = { side: s, cardId: 'remix', loc: 'feed', exchange: 1 }; });
  let clashes = 0, before = null, chill = 0;
  for (let ex = 1; ex <= MATCH.exchanges; ex++) {
    if (ex === MATCH.exchanges) before = { ...st.control };
    const commits = [POLICY[p0](st, 0, rules), POLICY[p1](st, 1, rules)];
    const r = resolveExchange({ card, control: st.control, threat, exchange: ex, commits, names, rules });
    clashes += r.events.filter((e) => e.kind === 'clash' || e.kind === 'stall').length;
    chill += r.events.filter((e) => e.tags.includes('specialist-payoff') && rules.unbothered === 'held').length;
    st.control = r.control;
    commits.forEach((c, s) => st.hand[s].splice(st.hand[s].indexOf(c.cardId), 1));
  }
  const sc = [holds(st.control, 0), holds(st.control, 1)];
  const w = sc[0] === sc[1] ? 'draw' : sc[0] > sc[1] ? 0 : 1;
  const b = [holds(before, 0), holds(before, 1)], lead = b[0] === b[1] ? 'level' : b[0] > b[1] ? 0 : 1;
  return { w, clashes, swing: lead !== 'level' && lead !== w, chill };
}

function run(p0, p1, rules) {
  const t = { w0: 0, w1: 0, d: 0, clashes: 0, swing: 0, chill: 0 };
  for (let i = 0; i < N; i++) { const r = play(p0, p1, rules); r.w === 'draw' ? t.d++ : r.w === 0 ? t.w0++ : t.w1++; t.clashes += r.clashes; t.swing += r.swing; t.chill += r.chill; }
  const pct = (x) => `${((100 * x) / N).toFixed(0)}%`;
  return { matchup: `${p0} vs ${p1}`, [p0 === p1 ? 'Bot 1 wins' : `${p0} wins`]: pct(t.w0), [p0 === p1 ? 'Bot 2 wins' : `${p1} wins`]: pct(t.w1), draws: pct(t.d), 'clashes/match': (t.clashes / N).toFixed(2), 'late swings': pct(t.swing), 'CHILLGUY edge wins': t.chill };
}

const VARIANTS = [
  ['LEGACY: walk-ins flip, CHILLGUY flavor only', LEGACY_RULES],
  ['A: walk-in breaks an enemy hold (goes open)', { ...RULES, breach: 'open' }],
  ['B: walk-in cannot touch an enemy hold', { ...RULES, breach: 'hold' }],
  ['C: walk-ins flip, holder +2 in a home clash', { ...RULES, breach: false, homeBonus: 2 }],
];
for (const [label, rules] of VARIANTS) {
  console.log(`\n== ${label} · ${N} random drafts per matchup ==`);
  console.table([run('spread', 'spread', rules), run('force', 'spread', rules), run('adaptive', 'spread', rules), run('spread', 'adaptive', rules)]);
}
