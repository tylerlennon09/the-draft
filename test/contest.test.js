// 24-hour PvE leaderboard: scoring, attempts, cutoff freeze, review and the payout ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreRun, rankRows, SCORING } from '../public/contest-rules.js';
import { adminView, contestConfig, newContest, enter, startRun, finishRun, standings, freeze, simulateCloseout, statusOf, flagRun, clearFlag, disqualify,
  confirmWinners, submitWallet, confirmWallet, recordPayout, setUnit, publicView, expireRuns, challengeLineups } from '../src/contest.js';
import { freezePool, FROZEN_BOARD } from '../src/pool.js';
import { arenaRole } from '../public/roles.js';

const H = 3600_000, T0 = Date.parse('2026-12-08T00:00:00Z');
const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const SIG = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
const win2 = () => ({ winner: 0, rounds: [
  { n: 1, attack: 0, deciding: false, winner: 0, why: 'Site A breached. No defender finished the defuse.', survivors: [3, 2], clockLeft: 0, duration: 70 },
  { n: 2, attack: 1, deciding: false, winner: 0, why: 'Every attacker is out. No plant.', survivors: [2, 0], clockLeft: 30, duration: 60 },
] });
const loss2 = () => ({ winner: 1, rounds: [
  { n: 1, attack: 0, deciding: false, winner: 1, why: 'Every attacker is out. No plant.', survivors: [0, 4], clockLeft: 40, duration: 50 },
  { n: 2, attack: 1, deciding: false, winner: 1, why: 'Site B breached. No defender finished the defuse.', survivors: [1, 3], clockLeft: 0, duration: 80 },
] });
function event(env = {}) {
  const cfg = contestConfig({ CONTEST_START: new Date(T0).toISOString(), ...env }, T0);
  return newContest(cfg, freezePool(cfg.id, T0, FROZEN_BOARD));
}

test('the server scores a run from the rounds alone: wins, plants, defuses, takedowns and clock', () => {
  const s = scoreRun(win2(), { elapsedSec: 200 });
  assert.ok(s.ok, s.errors.join());
  assert.equal(s.win, 1);
  const r1 = SCORING.roundWin + SCORING.plant + 3 * SCORING.takedown, r2 = SCORING.roundWin + 30 + 5 * SCORING.takedown;
  assert.equal(s.points, r1 + r2);
  const l = scoreRun(loss2(), { elapsedSec: 200 });
  assert.equal(l.win, 0); assert.equal(l.points, 1 * SCORING.takedown + 2 * SCORING.takedown);
  // a defuse on defence scores the defuse bonus
  const d = scoreRun({ rounds: [win2().rounds[0], { n: 2, attack: 1, deciding: false, winner: 0, why: 'Bag defused at Site A.', survivors: [1, 2], clockLeft: 6.7, duration: 95 }] }, { elapsedSec: 300 });
  assert.ok(d.ok); assert.equal(d.rounds[1].points, SCORING.roundWin + 6 + SCORING.defuse + 3 * SCORING.takedown);
});

test('impossible reports are rejected and odd ones flagged', () => {
  const bad = (mut) => { const r = win2(); mut(r); return scoreRun(r, { elapsedSec: 999 }); };
  assert.ok(!bad((r) => { r.rounds[0].winner = 1; }).ok, 'winner disagrees with a breach');
  assert.ok(!bad((r) => { r.rounds[1].survivors = [2, 1]; }).ok, 'attackers-out with an attacker standing');
  assert.ok(!bad((r) => { r.rounds[1].attack = 0; }).ok, 'wrong side order');
  assert.ok(!bad((r) => { r.rounds[0].clockLeft = 400; }).ok, 'clock out of range');
  assert.ok(!bad((r) => { r.rounds.pop(); }).ok, 'unfinished match');
  assert.ok(!bad((r) => { r.winner = 1; }).ok, 'reported winner does not match');
  assert.ok(!scoreRun({ rounds: [...win2().rounds, win2().rounds[0]] }).ok, 'a round after the match ended');
  assert.ok(!scoreRun({ rounds: [{ ...win2().rounds[0], survivors: [9, 0] }, win2().rounds[1]] }).ok);
  // a 1–1 split needs the deciding round with the right attacker
  const split = { rounds: [win2().rounds[0], loss2().rounds[1]] };
  assert.ok(!scoreRun(split).ok);
  // coins kept across both rounds: you 4, Bot 1 5, so Bot 1 attacks the decider
  split.rounds.push({ n: 3, attack: 1, deciding: true, winner: 0, why: 'Every attacker is out. No plant.', survivors: [2, 0], clockLeft: 20, duration: 40 });
  assert.ok(scoreRun(split, { elapsedSec: 999 }).ok, scoreRun(split).errors.join());
  const fast = scoreRun({ ...win2(), rounds: [{ ...win2().rounds[0], duration: 5 }, win2().rounds[1]] }, { elapsedSec: 999 });
  assert.ok(fast.ok); assert.match(fast.flags.join(), /lasted 5/);
  assert.match(scoreRun(win2(), { elapsedSec: 40 }).flags.join(), /open 40 s/);
});

test('ranking: wins, then points, then best run, then who got there first, then entry order', () => {
  const rows = rankRows([
    { id: 'a', n: 1, wins: 2, points: 500, best: 300, reachedAt: 50 },
    { id: 'b', n: 2, wins: 3, points: 100, best: 60, reachedAt: 90 },
    { id: 'c', n: 3, wins: 2, points: 500, best: 300, reachedAt: 40 },
    { id: 'd', n: 4, wins: 2, points: 500, best: 320, reachedAt: 99 },
    { id: 'e', n: 5, wins: 2, points: 600, best: 300, reachedAt: 99 },
  ]);
  assert.deepEqual(rows.map((r) => r.id), ['b', 'e', 'd', 'c', 'a']);
  assert.deepEqual(rows.map((r) => r.rank), [1, 2, 3, 4, 5]);
});

test('everyone gets the same fixed lineups, seed and number of scored runs', () => {
  const c = event();
  assert.equal(c.attempts, 5); assert.equal(c.endsAt - c.startsAt, 24 * H);
  assert.equal(c.lineups.length, 2); assert.equal(c.lineups[0].length, 5);
  for (const five of c.lineups) assert.deepEqual(five.map((x) => arenaRole(x.role).key).sort(), ['Anchor', 'Brawler', 'Entry', 'Marksman', 'Runner']);
  assert.equal(c.lineups[0].filter((x) => x.tier === 'sweep').length, 1);
  assert.deepEqual(challengeLineups(freezePool('other', T0, FROZEN_BOARD)).map((f) => f.map((x) => x.id)), c.lineups.map((f) => f.map((x) => x.id)), 'same board, same challenge');
  const a = enter(c, { name: 'Socio', now: T0 + 1 }), b = enter(c, { name: 'Cupsey', now: T0 + 2 });
  const ra = startRun(c, { token: a.token, now: T0 + 10 }), rb = startRun(c, { token: b.token, now: T0 + 10 });
  assert.equal(ra.seed, rb.seed); assert.equal(ra.rulesVersion, rb.rulesVersion);
});

test('attempts: a started run counts, a new start forfeits the open one, the limit holds, no double submit', () => {
  const c = event();
  const a = enter(c, { name: 'Socio', now: T0 });
  let t = T0 + 1000;
  const r1 = startRun(c, { token: a.token, now: t });
  finishRun(c, { token: a.token, runId: r1.id, report: win2(), now: t += 200_000 });
  assert.throws(() => finishRun(c, { token: a.token, runId: r1.id, report: win2(), now: t + 1 }), /already scored/);
  const r2 = startRun(c, { token: a.token, now: t += 1000 });
  const r3 = startRun(c, { token: a.token, now: t += 1000 }); // walked away from r2
  assert.equal(r2.state, 'forfeit');
  assert.throws(() => finishRun(c, { token: a.token, runId: r2.id, report: win2(), now: t + 5 }), /replaced/);
  finishRun(c, { token: a.token, runId: r3.id, report: loss2(), now: t += 200_000 });
  startRun(c, { token: a.token, now: t += 1 });
  const r5 = startRun(c, { token: a.token, now: t += 1 });
  assert.throws(() => startRun(c, { token: a.token, now: t += 1 }), /all 5/);
  // an open run expires after 30 minutes and scores as a loss
  expireRuns(c, r5.issuedAt + 31 * 60_000); assert.equal(r5.state, 'expired');
  const row = standings(c)[0];
  assert.equal(row.used, 5); assert.equal(row.wins, 1);
  // a run that is not yours cannot be submitted
  const b = enter(c, { name: 'Cupsey', now: t });
  const rb = startRun(c, { token: b.token, now: t });
  assert.throws(() => finishRun(c, { token: a.token, runId: rb.id, report: win2(), now: t + 1 }), /not yours/);
  // a malformed report is void and still uses the attempt
  const v = finishRun(c, { token: b.token, runId: rb.id, report: { rounds: [] }, now: t + 100_000 });
  assert.equal(v.state, 'void'); assert.equal(standings(c).find((x) => x.name === 'Cupsey').used, 1);
});

test('the cutoff freezes standings: no entries, starts or submissions after it, open runs do not count', () => {
  const c = event();
  const a = enter(c, { name: 'Socio', now: T0 });
  const b = enter(c, { name: 'Cupsey', now: T0 });
  const ra = startRun(c, { token: a.token, now: c.endsAt - 300_000 });
  const rb = startRun(c, { token: b.token, now: c.endsAt - 1000 });
  finishRun(c, { token: a.token, runId: ra.id, report: win2(), now: c.endsAt - 10_000 });
  assert.equal(statusOf(c, c.endsAt), 'closing');
  assert.ok(freeze(c, c.endsAt + 5)); assert.ok(!freeze(c, c.endsAt + 9));
  assert.equal(statusOf(c, c.endsAt + 10), 'frozen');
  assert.equal(rb.state, 'expired');
  assert.throws(() => finishRun(c, { token: b.token, runId: rb.id, report: win2(), now: c.endsAt + 20 }), /expired/);
  assert.throws(() => enter(c, { name: 'Late', now: c.endsAt + 20 }), /closed/);
  assert.throws(() => startRun(c, { token: a.token, now: c.endsAt + 20 }), /closed/);
  assert.deepEqual(c.frozen.map((r) => [r.name, r.wins]), [['Socio', 1], ['Cupsey', 0]]);
});

test('review: flagged runs block confirmation until cleared or excluded; DQ re-ranks; confirmed top three get test payouts', () => {
  const c = event({ CONTEST_TOKEN_AMOUNT: '100000', CONTEST_TOKEN_SYMBOL: 'TEST', CONTEST_SOL_AMOUNT: '0.5' }); // organizer test prize settings
  let t = T0 + 1000; const people = ['Socio', 'Cupsey', 'Bot 1', 'Bot 2'].map((name) => enter(c, { name, now: t }));
  const play = (e, report, secs = 200) => { const r = startRun(c, { token: e.token, now: t += 10 }); return finishRun(c, { token: e.token, runId: r.id, report, now: t += secs * 1000 }); };
  play(people[0], win2()); play(people[0], win2());
  play(people[1], win2());
  play(people[2], win2());
  const quick = play(people[3], win2(), 30); // rounds claim 130 s in a run open 30 s
  play(people[3], win2()); play(people[3], win2());
  assert.equal(quick.state, 'flagged');
  simulateCloseout(c, t += 1000);
  assert.equal(statusOf(c, t), 'frozen');
  assert.equal(c.frozen[0].name, 'Bot 2');
  assert.throws(() => confirmWinners(c, { now: t }), /flagged run/);
  flagRun(c, { runId: quick.id, reason: 'Run time does not add up', exclude: true, now: t });
  assert.equal(c.frozen[0].name, 'Socio', 'excluding the flagged run re-ranks');
  disqualify(c, { entrantId: people[1].id, reason: 'Second entry', now: t });
  const pays = confirmWinners(c, { now: t += 1 });
  assert.deepEqual(pays.map((p) => p.name), ['Socio', 'Bot 2', 'Bot 1']);
  assert.ok(pays.every((p) => p.test && p.unit === 'token' && p.amount === 100000 && p.status === 'awaiting_wallet'));
  assert.throws(() => disqualify(c, { entrantId: people[2].id, now: t }), /confirmed/);
  // wallet: only winners, only valid addresses; payout needs a confirmed address and a real-shaped signature
  assert.throws(() => submitWallet(c, { token: people[1].token, address: WALLET, now: t }), /confirmed winners/);
  assert.throws(() => submitWallet(c, { token: people[0].token, address: '0xabc', now: t }), /not a Solana address/);
  submitWallet(c, { token: people[0].token, address: WALLET, now: t });
  assert.throws(() => recordPayout(c, { place: 1, tx: SIG, now: t }), /Confirm the winner/);
  confirmWallet(c, { place: 1, now: t });
  assert.throws(() => recordPayout(c, { place: 1, tx: 'nope', now: t }), /signature/);
  setUnit(c, { place: 1, unit: 'sol', now: t });
  assert.equal(c.payouts[0].amount, 0.5);
  const first = recordPayout(c, { place: 1, tx: SIG, now: t });
  assert.equal(first.repeated, false); assert.equal(first.payout.status, 'sent');
  assert.equal(recordPayout(c, { place: 1, tx: SIG, now: t + 5 }).repeated, true, 'same signature again is a no-op');
  assert.throws(() => recordPayout(c, { place: 1, tx: SIG.replace('5V', '4V'), now: t }), /already recorded/);
  assert.throws(() => setUnit(c, { place: 1, unit: 'token', now: t }), /Already sent/);
  assert.equal(c.payouts[0].history.filter((h) => h.status === 'sent').length, 1);
  clearFlag(c, { runId: quick.id, now: t });
  const pv = publicView(c, { token: people[0].token, now: t });
  assert.equal(pv.status, 'confirmed'); assert.equal(pv.me.payout.place, 1); assert.equal(pv.verification, 'simulated');
  assert.equal(pv.prizes.shown, false, 'players never see unapproved prizes'); assert.equal(pv.prizes.list, undefined); assert.equal(pv.me.payout.amount, undefined); assert.equal(pv.winners[0].amount, undefined);
  const av = adminView(c, t); assert.equal(av.prizes.list.length, 3); assert.match(av.prizes.list[0].token, /100,000 TEST/); assert.equal(adminView(event(), t).prizes.list[0].token, 'Not set', 'no amount or denomination by default');
});

test('prize settings: token count and symbol are configurable, SOL can be the unit or switched off, mint stays unapproved', () => {
  const c = event({ CONTEST_TOKEN_AMOUNT: '250000', CONTEST_TOKEN_SYMBOL: 'TEST', CONTEST_SOL_AMOUNT: '0' });
  assert.equal(c.prizes.token.amountEach, 250000); assert.equal(c.prizes.sol, null); assert.equal(c.prizes.token.mock, true);
  assert.match(adminView(c, T0).prizes.list[2].token, /250,000 TEST/); assert.equal(publicView(c, { now: T0 }).prizes.shown, false);
  const s = event({ CONTEST_PRIZE_UNIT: 'sol', CONTEST_SOL_AMOUNT: '1.25' });
  assert.equal(s.prizes.unit, 'sol'); assert.equal(adminView(s, T0).prizes.list[0].sol, '1.25 SOL');
  assert.equal(s.prizes.approved, false); assert.equal(s.verification, 'simulated');
});
