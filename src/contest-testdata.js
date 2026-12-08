// Preview only: fill the leaderboard with test entrants and scored runs, so standings, the cutoff freeze, review
// and the payout ledger can be walked through without real players. Never loaded unless CONTEST_PREVIEW=1.
import { enter, startRun, finishRun, statusOf } from './contest.js';

const SIDE_ORDER = (n, kept) => (n === 1 ? 0 : n === 2 ? 1 : kept);

/** A plausible finished run: rounds that follow the match rules, with outcomes from a small seeded generator. */
export function testReport(rng) {
  const rounds = []; let score = [0, 0]; const kept = [0, 0];
  for (let n = 1; n <= 3; n++) {
    if (n === 3 && score[0] !== score[1]) break;
    const attack = n < 3 ? SIDE_ORDER(n) : kept[0] !== kept[1] ? (kept[0] > kept[1] ? 0 : 1) : rounds[0].winner;
    const winner = rng() < .55 ? 0 : 1;
    const def = 1 - attack;
    const kinds = winner === attack ? ['breached', 'defenders-out'] : ['attackers-out', 'time', 'defused'];
    const kind = kinds[Math.floor(rng() * kinds.length)];
    const s = [1 + Math.floor(rng() * 4), 1 + Math.floor(rng() * 4)];
    if (kind === 'defenders-out') s[def] = 0;
    if (kind === 'attackers-out') s[attack] = 0;
    const why = { breached: 'Site A breached. No defender finished the defuse.', 'defenders-out': 'Every defender is out before the plant.', 'attackers-out': 'Every attacker is out. No plant.', time: 'Time ran out before a plant.', defused: 'Bag defused at Site B.' }[kind];
    const clockLeft = kind === 'breached' || kind === 'time' ? 0 : Math.floor(rng() * (kind === 'defused' ? 20 : 50));
    rounds.push({ n, attack, deciding: n === 3, winner, why, survivors: s, clockLeft, duration: 40 + Math.floor(rng() * 50) });
    score[winner]++; kept[0] += s[0]; kept[1] += s[1];
  }
  return { rounds, winner: score[0] > score[1] ? 0 : 1 };
}

export function seedTestEntrants(c, now, count = 12) {
  if (statusOf(c, now) !== 'live') return 0;
  let seed = 7 + c.entrants.length; const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const names = ['Socio', 'Cupsey', 'Bot 1', 'Bot 2'];
  const span = Math.max(60_000, now - c.startsAt - 60_000);
  let made = 0;
  for (let k = 0; k < count; k++) {
    const t0 = c.startsAt + Math.floor((k + 1) / (count + 1) * span);
    const e = enter(c, { name: `${names[k] ?? `Test ${String(k + 1).padStart(2, '0')}`}`, now: Math.min(now, t0) });
    e.test = true;
    const runs = 1 + Math.floor(rng() * c.attempts);
    let t = Math.min(now - 1000, t0);
    for (let r = 0; r < runs; r++) {
      const run = startRun(c, { token: e.token, now: t });
      const rep = testReport(rng);
      // a few runs carry a round shorter than the rules allow, so the organizer review has flags to work through
      if (k % 4 === 2 && r === runs - 1) rep.rounds[0].duration = 8;
      t += rep.rounds.reduce((s, x) => s + x.duration, 0) * 1000 + 15_000;
      finishRun(c, { token: e.token, runId: run.id, report: rep, now: Math.min(t, now) });
    }
    made++;
  }
  return made;
}
