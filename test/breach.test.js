// Bag Breach: round outcomes, side swap and the deciding round, plus the solo draft clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TIMING, newRound, stepRound, newMatch, recordRound, nextRound } from '../public/breach-rules.js';
import { arenaRole, ARENA_ROLES } from '../public/roles.js';
import { createSoloRoom, createRoom, joinRoom, pick, tick, botAct, view, PREVIEW } from '../src/room.js';
import { BOT } from '../src/bot.js';

const live = (opts = {}) => { const r = newRound({ n: 1, attack: 0, ...opts }); stepRound(r, TIMING.prep, { alive: [5, 5] }); assert.equal(r.phase, 'live'); return r; };
const run = (r, seconds, field, dt = .05) => { for (let t = 0; t < seconds - 1e-9 && r.phase !== 'over'; t += dt) stepRound(r, dt, field); return r; };

test('round: a plant that completes just before time expires starts the breach timer', () => {
  const r = live();
  run(r, TIMING.preplant - TIMING.plant - .2, { alive: [5, 5] });
  run(r, TIMING.plant + .05, { alive: [5, 5], planting: 'B' });
  assert.equal(r.phase, 'planted'); assert.equal(r.site, 'B'); assert.ok(r.clock > TIMING.postplant - .1);
});

test('round: time expiring mid-plant goes to the defenders', () => {
  const r = live();
  run(r, TIMING.preplant - 1, { alive: [5, 5] });
  run(r, 2, { alive: [5, 5], planting: 'A' });
  assert.equal(r.phase, 'over'); assert.equal(r.winner, 1); assert.match(r.why, /Time ran out/);
});

test('round: releasing Plant resets progress; a faster role plants sooner', () => {
  const r = live();
  run(r, 2, { alive: [5, 5], planting: 'A' }); assert.ok(r.plant > .6);
  run(r, .1, { alive: [5, 5] }); assert.equal(r.plant, 0);
  const fast = live();
  run(fast, TIMING.plant / ARENA_ROLES.Runner.plantRate + .1, { alive: [5, 5], planting: 'A', plantRate: ARENA_ROLES.Runner.plantRate });
  assert.equal(fast.phase, 'planted');
});

test('round: eliminations before a plant decide it either way', () => {
  const a = run(live(), 1, { alive: [0, 3] });
  assert.deepEqual([a.winner, a.why], [1, 'Every attacker is out. No plant.']);
  const d = run(live(), 1, { alive: [2, 0] });
  assert.deepEqual([d.winner, d.why], [0, 'Every defender is out before the plant.']);
});

test('round: after a plant the bag stays live; defusing after every attacker is out still has to happen', () => {
  const r = live();
  run(r, TIMING.plant + .1, { alive: [5, 5], planting: 'A' });
  run(r, 3, { alive: [0, 2] });
  assert.equal(r.phase, 'planted', 'attackers being out does not end a planted round');
  run(r, TIMING.defuse + .1, { alive: [0, 2], defusing: true });
  assert.equal(r.winner, 1); assert.match(r.why, /defused at Site A/);
});

test('round: a planted bag nobody defuses breaches; losing every defender after the plant also breaches', () => {
  const r = live();
  run(r, TIMING.plant + .1, { alive: [5, 5], planting: 'B' });
  run(r, TIMING.postplant + 1, { alive: [3, 3], defusing: false });
  assert.equal(r.winner, 0); assert.match(r.why, /breached/);
  const k = live();
  run(k, TIMING.plant + .1, { alive: [5, 5], planting: 'B' });
  run(k, .5, { alive: [1, 0] });
  assert.equal(k.winner, 0); assert.match(k.why, /No defenders left/);
});

test('round: an interrupted defuse resets and the breach can still win', () => {
  const r = live();
  run(r, TIMING.plant + .1, { alive: [5, 5], planting: 'A' });
  run(r, TIMING.defuse - .5, { alive: [1, 2], defusing: true });
  run(r, .05, { alive: [1, 2] }); assert.equal(r.defuse, 0);
  run(r, TIMING.postplant, { alive: [1, 2] });
  assert.equal(r.winner, 0);
});

test('match: round 1 attack, round 2 swap with the same squads, 2–0 ends it', () => {
  const m = newMatch();
  assert.equal(nextRound(m).attack, 0);
  recordRound(m, { n: 1, attack: 0, winner: 0, why: '' }, [3, 0]);
  const r2 = nextRound(m); assert.equal(r2.attack, 1); assert.match(r2.explain, /Sides swap/);
  recordRound(m, { n: 2, attack: 1, winner: 0, why: '' }, [2, 0]);
  assert.equal(m.over, true); assert.equal(m.winner, 0); assert.equal(nextRound(m), null);
});

test('match: a 1–1 split plays one short deciding round, sides explained by coins standing', () => {
  const m = newMatch();
  recordRound(m, { n: 1, attack: 0, winner: 1, why: '' }, [0, 2]);
  recordRound(m, { n: 2, attack: 1, winner: 0, why: '' }, [4, 0]);
  const d = nextRound(m);
  assert.equal(d.deciding, true); assert.equal(d.attack, 0); assert.match(d.explain, /4 to 2/);
  const r = newRound(d); assert.equal(r.clock, TIMING.decidingPreplant);
  recordRound(m, { n: 3, attack: 0, winner: 1, why: '' }, [0, 1]);
  assert.equal(m.over, true); assert.equal(m.winner, 1);
  const tie = newMatch();
  recordRound(tie, { n: 1, attack: 0, winner: 0, why: '' }, [1, 0]);
  recordRound(tie, { n: 2, attack: 1, winner: 1, why: '' }, [0, 1]);
  assert.equal(nextRound(tie).attack, 0, 'tied survivors: round 1 winner attacks');
});

test('roles: every draft role maps to an arena role, and the five roles differ in speed, toughness and range', () => {
  for (const role of ['Caller', 'Sleeper', 'Threat', 'Scrapper', 'Bruiser', 'Counter', 'Anchor', 'Wall', 'Striker', 'Specialist']) assert.ok(arenaRole(role).label);
  const speeds = new Set(Object.values(ARENA_ROLES).map((r) => r.speed)), hp = new Set(Object.values(ARENA_ROLES).map((r) => r.hp));
  assert.equal(speeds.size, 5); assert.equal(hp.size, 5);
});

test('solo draft: 25 s pick clock, ~1 s reveal, short opening; deadlines never extend on a stale pick', () => {
  const { room, token } = createSoloRoom({ name: 'Socio', now: 0 });
  const v = view(room, token, 0);
  assert.equal(v.preview.clockMs, 25_000); assert.ok(v.preview.revealMs <= 1_200); assert.ok(v.preview.introMs <= 2_000);
  assert.equal(room.deadline, room.startsAt + 25_000);
  const c = room.pool.cards[0];
  pick(room, { token, cardId: c.id, pickNo: 1, now: room.startsAt + 3_000 });
  const deadline = room.deadline;
  assert.equal(deadline, room.startsAt + 3_000 + v.preview.revealMs + 25_000);
  assert.throws(() => pick(room, { token, cardId: room.pool.cards[1].id, pickNo: 1, now: room.startsAt + 3_100 }), /already been used/);
  assert.equal(room.deadline, deadline, 'a duplicate submit does not move the deadline');
  assert.equal(botAct(room, room.lastPickAt + v.preview.revealMs + BOT.pickDelayMs), true, 'Bot 1 picks briskly after the reveal');
  // Autopick on expiry, once.
  const before = room.picks.length;
  while (room.status === 'drafting' && PREVIEW.order[room.picks.length] === 1) botAct(room, room.lastPickAt + 10_000);
  assert.equal(tick(room, room.deadline - 1), false);
  assert.equal(tick(room, room.deadline), true); assert.equal(room.picks.at(-1).auto, true);
  assert.ok(room.picks.length > before);
});

test('private rooms keep the existing 40 s clock', () => {
  const { room } = createRoom({ name: 'Socio', now: 0 });
  joinRoom(room, { invite: room.invite, name: 'Cupsey', now: 10 });
  assert.equal(room.deadline - room.startsAt, PREVIEW.clockMs);
  assert.equal(PREVIEW.clockMs, 40_000);
});

test('solo draft: the clock-expiry pick is the best-ranked coin left (the coin the board warns about)', () => {
  const { room, token } = createSoloRoom({ name: 'Socio', now: 0 });
  const taken = () => new Set(room.picks.map((p) => p.cardId));
  const best = room.pool.cards.filter((c) => !taken().has(c.id)).sort((a, b) => a.rank - b.rank)[0];
  assert.equal(tick(room, room.deadline), true);
  assert.equal(room.picks[0].cardId, best.id); assert.equal(room.picks[0].auto, true);
  assert.equal(view(room, token, room.deadline).picks.length, 1);
});

test('Bot 1 drafts a mixed squad: no arena role three times, and at least three different roles', () => {
  for (let seed = 1; seed <= 25; seed++) {
    let x = seed; const rng = () => ((x = (x * 16807) % 2147483647) / 2147483647);
    const { room } = createSoloRoom({ name: 'Socio', now: 0 });
    let t = room.startsAt;
    while (room.status === 'drafting') { t += 30_000; if (!botAct(room, t, rng)) tick(room, t); }
    const roles = room.picks.filter((p) => p.side === 1).map((p) => arenaRole(room.pool.cards.find((c) => c.id === p.cardId).role).key);
    const counts = Object.values(roles.reduce((m, r) => ({ ...m, [r]: (m[r] ?? 0) + 1 }), {}));
    assert.ok(Math.max(...counts) <= 2, `seed ${seed}: ${roles}`);
    assert.ok(counts.length >= 3, `seed ${seed}: ${roles}`);
  }
});

import { simClock, SIM_STEP, seededRng, bagOnSwitch, BAG_HANDOFF_RANGE } from '../public/breach-rules.js';

test('pause stops every timer together and resumes without a jump', () => {
  const clk = simClock(), r = newRound({ n: 1, attack: 0 });
  const run = (secs, fps = 60) => { for (let k = 0; k < secs * fps; k++) { const n = clk.frame(1 / fps); for (let i = 0; i < n; i++) stepRound(r, SIM_STEP, { alive: [5, 5], planting: r.phase === 'live' ? 'A' : null, plantRate: .2 }); } };
  run(4); const t = clk.t, clock = r.clock, plant = r.plant;
  assert.ok(r.phase === 'live' && plant > 0);
  clk.paused = true; run(30); // half a minute in the pause menu
  assert.equal(clk.t, t); assert.equal(r.clock, clock); assert.equal(r.plant, plant);
  clk.paused = false;
  // the first frame back is a normal frame even if the browser reports a long gap
  const n = clk.frame(12); assert.ok(n <= 6, `ran ${n} steps after resume`);
  run(1); assert.ok(r.clock < clock && r.clock > clock - 1.2);
});

test('fixed steps: the same real time gives the same sim time at 30, 60 or 144 fps', () => {
  for (const fps of [30, 60, 144]) { const c = simClock(); let steps = 0; for (let k = 0; k < fps * 3; k++) steps += c.frame(1 / fps); assert.ok(Math.abs(steps - 180) <= 1, `${fps} fps -> ${steps}`); }
});

test('the seeded generator repeats per seed', () => {
  const a = seededRng('pve:1'), b = seededRng('pve:1'), c = seededRng('pve:2');
  const xs = [a(), a(), a()]; assert.deepEqual(xs, [b(), b(), b()]); assert.notDeepEqual(xs, [c(), c(), c()]);
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

test('bag on a deliberate switch: close hands it over, far or blocked walks it over, planted/dropped/enemy stay put', () => {
  const base = { state: 'carried', carrierSide: 0, carrierAlive: true, nextIsCarrier: false, nextAlive: true, dist: 2, sight: true };
  assert.equal(bagOnSwitch(base), 'transfer', 'close');
  assert.equal(bagOnSwitch({ ...base, dist: BAG_HANDOFF_RANGE }), 'transfer', 'at the edge of reach');
  assert.equal(bagOnSwitch({ ...base, dist: 12 }), 'bring', 'distant');
  assert.equal(bagOnSwitch({ ...base, sight: false }), 'bring', 'a wall between them');
  assert.equal(bagOnSwitch({ ...base, state: 'planted' }), 'none', 'planted stays planted');
  assert.equal(bagOnSwitch({ ...base, state: 'dropped' }), 'none', 'dropped stays where it fell');
  assert.equal(bagOnSwitch({ ...base, carrierAlive: false }), 'none', 'eliminated carrier: recover it');
  assert.equal(bagOnSwitch({ ...base, carrierSide: 1 }), 'none', 'enemy carrier');
  assert.equal(bagOnSwitch({ ...base, nextIsCarrier: true }), 'none', 'switching to the carrier');
});

test('every arena role names its in-match job in one concrete line for the draft card', () => {
  for (const [key, r] of Object.entries(ARENA_ROLES)) {
    assert.equal(typeof r.job, 'string', `${key} has a job line`);
    assert.ok(r.job.length > 20 && r.job.length <= 80, `${key} job line is one short sentence`);
    assert.ok(!/prize|token|\$/i.test(r.job), `${key} job line is about play, not money`);
  }
  assert.match(ARENA_ROLES.Runner.job, /bag/); assert.match(ARENA_ROLES.Anchor.job, /door/); assert.match(ARENA_ROLES.Marksman.job, /long lane/);
});

test('the public site shows the real SOL schedule and no placeholder prize text', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const f of ['public/index.html', 'public/leaderboard.html', 'public/leaderboard.js', 'public/home-challenge.js', 'public/app.js', 'public/breach.js', 'public/contest-rules.js']) {
    const text = await readFile(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.ok(!/project tokens?|mock prize|Prizes are mock|100,000|no live prizes/i.test(text), `${f} has no placeholder prize text`);
  }
  // the payout list in the page matches the lamport schedule the server pays
  const { prizeRows } = await import('../public/contest-rules.js');
  const html = await readFile(new URL('../public/leaderboard.html', import.meta.url), 'utf8');
  const shown = [...html.matchAll(/<tr><th scope="row">([^<]+)<\/th><td>([^<]+)<\/td><\/tr>/g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(shown, prizeRows().map((r) => `${r.place} ${r.prize}`));
});
