// Preview only: fill the leaderboard with test entrants whose scored runs are real matches, played here by a small
// scripted player through the same arena simulation and replayed by the server like any other run. Lets the
// standings, the cutoff freeze, review and the payout ledger be walked through without real players. Never loaded
// unless CONTEST_PREVIEW=1 (and by the tests).
import { createArena, cleanFrame } from '../public/arena-sim.js';
import { seededRng, SIM_STEP } from '../public/breach-rules.js';
import { enter, startRun, finishRun, statusOf } from './contest.js';

/**
 * A scripted player: stays with the squad, shoots the nearest enemy in range, carries the bag to Site A and holds the
 * action key on it, defuses a planted bag, and now and then switches coins, gives an order, taps attack, casts its
 * candle or passes. Wins about half its matches. Returns the finished arena and its log.
 */
export function playScripted({ lineups, seed, inputSeed = 'p1', touch = false, maxSteps = 60 * 60 * 20 }) {
  const sim = createArena({ teams: lineups, seed, touch, record: true });
  const r = seededRng(inputSeed);
  sim.start();
  let held = cleanFrame([]), steps = 0;
  const A = { x: 17.5, z: r() < .5 ? -11.5 : 11.5 };
  while (!sim.match.over && steps < maxSteps) {
    if (sim.halted) { sim.event(['next']); continue; }
    const me = sim.me;
    if (steps % 6 === 0 && me?.alive) {
      const foe = sim.enemiesOf(me).filter((e) => e.alive).sort((a, b) => a.pos.distanceTo(me.pos) - b.pos.distanceTo(me.pos))[0];
      const fight = foe && foe.pos.distanceTo(me.pos) < 9 ? foe : null;
      const ally = sim.living(0).filter((u) => u !== me).sort((a, b) => a.pos.distanceTo(me.pos) - b.pos.distanceTo(me.pos))[0];
      const bag = sim.bag, carrying = sim.round.attack === 0 && bag.carrier === me, defusing = sim.round.attack === 1 && bag.state === 'planted';
      const goal = carrying ? A : defusing ? bag.pos : ally && ally.pos.distanceTo(me.pos) > 2.5 ? ally.pos : null;
      const d = goal ? Math.hypot(goal.x - me.pos.x, goal.z - me.pos.z) : 0;
      const act = (carrying && d < 2) || (defusing && d < 1.2);
      const go = goal && !act && !fight && d > 1.2;
      held = [go ? (goal.x - me.pos.x) / d : 0, go ? (goal.z - me.pos.z) / d : 0, fight ? 1 : 0, fight ? fight.pos.x : 0, fight ? fight.pos.z : 0, fight ? 1 : 0, act ? 1 : 0];
      if (r() < .003) sim.event(['sw', Math.floor(r() * 5)]);
      if (r() < .005) sim.event(['ord', 'escort', me.pos.x + 4, me.pos.z, r() < .5 ? 1 : 0, 0]);
      if (fight && r() < .1) sim.event(['tap']);
      if (fight && r() < .03) sim.event(['candle']);
      if (r() < .002) sim.event(['pass']);
    }
    sim.step(held); steps++;
  }
  return { sim, log: JSON.parse(JSON.stringify(sim.log)), seconds: sim.steps * SIM_STEP };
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
    for (let n = 0; n < runs; n++) {
      const run = startRun(c, { token: e.token, now: t });
      const { log, seconds } = playScripted({ lineups: c.lineups, seed: run.seed, inputSeed: `${c.id}:${e.id}:${n}` });
      t += Math.ceil(seconds + 15) * 1000;
      try { finishRun(c, { token: e.token, runId: run.id, log, now: Math.max(run.issuedAt + Math.ceil(seconds + 5) * 1000, Math.min(t, now)) }); } catch { /* an unfinished scripted match stays open and expires */ }
    }
    made++;
  }
  return made;
}
