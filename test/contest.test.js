// 24-hour PvE leaderboard: scoring, attempts, cutoff freeze, review and the payout ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreRun, rankRows, SCORING, PRIZE_LAMPORTS, PRIZE_POOL_LAMPORTS, solText } from '../public/contest-rules.js';
import { adminView, contestConfig, newContest, enter, startRun, finishRun, standings, freeze, simulateCloseout, statusOf, flagRun, clearFlag, disqualify,
  confirmWinners, submitWallet, confirmWallet, recordPayout, publicView, expireRuns, challengeLineups, isWallet, logHash } from '../src/contest.js';
import { freezePool, FROZEN_BOARD } from '../src/pool.js';
import { arenaRole } from '../public/roles.js';

const H = 3600_000, T0 = Date.parse('2026-12-08T00:00:00Z');
const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const OTHER = 'GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL';
const PDA = 'GwZBHKZ9r8eDypoMex2REbujYyGddxuf63nDPxASx4q2'; // a bonding-curve PDA: off the ed25519 curve
const SIG = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
// the server's replay is stubbed here (test/verify.test.js covers it): each call stands for a run whose replay gave `rep`
let logN = 0;
const ran = (rep) => ({ log: { frames: [[++logN]], events: [] }, verify: () => ({ report: rep, anomalies: [], checksMatch: true, steps: 1 }) });
const win2 = () => ({ winner: 0, rounds: [
  { n: 1, attack: 0, deciding: false, winner: 0, why: 'Site A breached. No defender finished the defuse.', survivors: [3, 2], clockLeft: 0, duration: 70 },
  { n: 2, attack: 1, deciding: false, winner: 0, why: 'Every attacker is out. No plant.', survivors: [2, 0], clockLeft: 30, duration: 60 },
] });
const loss2 = () => ({ winner: 1, rounds: [
  { n: 1, attack: 0, deciding: false, winner: 1, why: 'Every attacker is out. No plant.', survivors: [0, 4], clockLeft: 40, duration: 50 },
  { n: 2, attack: 1, deciding: false, winner: 1, why: 'Site B breached. No defender finished the defuse.', survivors: [1, 3], clockLeft: 0, duration: 80 },
] });
function event(env = {}) {
  // a production event needs a start time and the organizer's approval of the funded pool
  const cfg = contestConfig({ CONTEST_START: new Date(T0).toISOString(), CONTEST_PRIZES_APPROVED: '1', ...env }, T0);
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
  finishRun(c, { token: a.token, runId: r1.id, ...ran(win2()), now: t += 200_000 });
  assert.throws(() => finishRun(c, { token: a.token, runId: r1.id, ...ran(win2()), now: t + 1 }), /already scored/);
  const r2 = startRun(c, { token: a.token, now: t += 1000 });
  const r3 = startRun(c, { token: a.token, now: t += 1000 }); // walked away from r2
  assert.equal(r2.state, 'forfeit');
  assert.throws(() => finishRun(c, { token: a.token, runId: r2.id, ...ran(win2()), now: t + 5 }), /replaced/);
  finishRun(c, { token: a.token, runId: r3.id, ...ran(loss2()), now: t += 200_000 });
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
  assert.throws(() => finishRun(c, { token: a.token, runId: rb.id, ...ran(win2()), now: t + 1 }), /not yours/);
  // a malformed report is void and still uses the attempt
  const v = finishRun(c, { token: b.token, runId: rb.id, ...ran({ rounds: [] }), now: t + 100_000 });
  assert.equal(v.state, 'void'); assert.equal(standings(c).find((x) => x.name === 'Cupsey').used, 1);
});

test('the cutoff freezes standings: no entries, starts or submissions after it, open runs do not count', () => {
  const c = event();
  const a = enter(c, { name: 'Socio', now: T0 });
  const b = enter(c, { name: 'Cupsey', now: T0 });
  const ra = startRun(c, { token: a.token, now: c.endsAt - 300_000 });
  const rb = startRun(c, { token: b.token, now: c.endsAt - 1000 });
  finishRun(c, { token: a.token, runId: ra.id, ...ran(win2()), now: c.endsAt - 10_000 });
  assert.equal(statusOf(c, c.endsAt), 'closing');
  assert.ok(freeze(c, c.endsAt + 5)); assert.ok(!freeze(c, c.endsAt + 9));
  assert.equal(statusOf(c, c.endsAt + 10), 'frozen');
  assert.equal(rb.state, 'expired');
  assert.throws(() => finishRun(c, { token: b.token, runId: rb.id, ...ran(win2()), now: c.endsAt + 20 }), /expired/);
  assert.throws(() => enter(c, { name: 'Late', now: c.endsAt + 20 }), /closed/);
  assert.throws(() => startRun(c, { token: a.token, now: c.endsAt + 20 }), /closed/);
  assert.deepEqual(c.frozen.map((r) => [r.name, r.wins]), [['Socio', 1], ['Cupsey', 0]]);
});

test('review: flagged runs block confirmation until cleared or excluded; DQ re-ranks; confirmed winners get the lamport schedule', () => {
  const c = event();
  let t = T0 + 1000; const people = ['Socio', 'Cupsey', 'Bot 1', 'Bot 2'].map((name) => enter(c, { name, now: t }));
  const play = (e, report, secs = 200) => { const r = startRun(c, { token: e.token, now: t += 10 }); return finishRun(c, { token: e.token, runId: r.id, ...ran(report), now: t += secs * 1000 }); };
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
  // three qualified: places 1 to 3 are filled, 4 to 10 stay unpaid
  assert.deepEqual(pays.map((p) => p.name), ['Socio', 'Bot 2', 'Bot 1']);
  assert.deepEqual(pays.map((p) => p.lamports), [1_000_000_000, 500_000_000, 300_000_000]);
  assert.ok(pays.every((p) => !p.test && p.unit === 'sol' && p.status === 'awaiting_wallet'), 'approved prizes record real payouts');
  assert.throws(() => disqualify(c, { entrantId: people[2].id, now: t }), /confirmed/);
  // wallet: only winners, only real wallet addresses
  assert.throws(() => submitWallet(c, { token: people[1].token, address: WALLET, now: t }), /confirmed winners/);
  assert.throws(() => submitWallet(c, { token: people[0].token, address: '0xabc', now: t }), /not a Solana wallet/);
  submitWallet(c, { token: people[0].token, address: WALLET, now: t });
  const pay = (o) => recordPayout(c, { place: 1, tx: SIG, to: WALLET, lamports: 1_000_000_000, now: t, ...o });
  assert.throws(() => pay(), /Confirm the winner/);
  confirmWallet(c, { place: 1, now: t });
  assert.throws(() => pay({ tx: 'nope' }), /signature/);
  assert.throws(() => pay({ to: OTHER }), /confirmed address/);
  assert.throws(() => pay({ lamports: 999_999_999 }), /exactly 1000000000 lamports \(1 SOL\)/);
  assert.throws(() => pay({ lamports: 1 }), /exactly/);
  assert.throws(() => pay({ lamports: 1e9 + .5 }), /exactly/);
  const first = pay();
  assert.equal(first.repeated, false); assert.equal(first.payout.status, 'sent');
  assert.equal(pay({ now: t + 5 }).repeated, true, 'same signature again is a no-op');
  assert.throws(() => pay({ tx: SIG.replace('5V', '4V') }), /already recorded/);
  // the same signature cannot be recorded for a second place
  // one wallet collects one place
  assert.throws(() => submitWallet(c, { token: people[3].token, address: WALLET, now: t }), /another place/);
  submitWallet(c, { token: people[3].token, address: OTHER, now: t }); confirmWallet(c, { place: 2, now: t });
  assert.throws(() => recordPayout(c, { place: 2, tx: SIG, to: OTHER, lamports: 500_000_000, now: t }), /another place/);
  assert.equal(c.payouts[0].history.filter((h) => h.status === 'sent').length, 1);
  clearFlag(c, { runId: quick.id, now: t });
  // every decision is in the audit log, in order
  assert.deepEqual(c.audit.map((a) => a.action), ['exclude', 'disqualify', 'confirm', 'confirm-wallet', 'payout', 'confirm-wallet', 'clear']);
  const pv = publicView(c, { token: people[0].token, now: t });
  assert.equal(pv.status, 'confirmed'); assert.equal(pv.me.payout.place, 1); assert.equal(pv.verification, 'replay'); assert.equal(pv.practice, false);
  assert.equal(pv.prizes.shown, true); assert.equal(pv.me.payout.lamports, 1_000_000_000); assert.equal(pv.me.payout.sol, '1 SOL');
  assert.equal(pv.winners[0].tx, SIG, 'a sent payout is public with its signature'); assert.equal(pv.winners[1].tx, null);
  const av = adminView(c, t); assert.equal(av.prizes.list.length, 10); assert.equal(av.prizes.list[0].sol, '1 SOL'); assert.equal(av.prizes.pool, '2.5 SOL');
});

test('prize schedule: integer lamports, 2.5 SOL in all, always shown, paid only once approved and never in preview', () => {
  assert.deepEqual(PRIZE_LAMPORTS, [1e9, 5e8, 3e8, 1e8, 1e8, 1e8, 1e8, 1e8, 1e8, 1e8]);
  assert.ok(PRIZE_LAMPORTS.every(Number.isSafeInteger));
  assert.equal(PRIZE_POOL_LAMPORTS, 2_500_000_000);
  assert.deepEqual([1e9, 5e8, 2.5e8, 1e8, 1, 0].map(solText), ['1 SOL', '0.5 SOL', '0.25 SOL', '0.1 SOL', '0.000000001 SOL', '0 SOL']);
  assert.equal(event({ CONTEST_PRIZES_APPROVED: '' }).prizes.approved, false);
  assert.equal(event({ CONTEST_PRIZES_APPROVED: '1', CONTEST_PREVIEW: '1' }).prizes.approved, false, 'preview is always practice');
  const live = event();
  assert.equal(live.prizes.approved, true);
  const pv = publicView(live, { now: T0 + 1 });
  assert.equal(pv.prizes.shown, true); assert.equal(pv.practice, false); assert.equal(pv.prizes.pool, '2.5 SOL');
  assert.deepEqual(pv.prizes.rows.map((r) => `${r.place} ${r.prize}`), ['1st 1 SOL', '2nd 0.5 SOL', '3rd 0.3 SOL', '4th–10th 0.1 SOL each']);
  // not scheduled yet: the schedule is still shown, and entry is closed
  const waiting = event({ CONTEST_START: '', CONTEST_PRIZES_APPROVED: '' }), wv = publicView(waiting, { now: T0 + 1 });
  assert.equal(wv.status, 'unscheduled'); assert.equal(wv.prizes.shown, true); assert.equal(wv.prizes.pool, '2.5 SOL'); assert.equal(wv.prizes.rows.length, 4);
  assert.throws(() => enter(waiting, { name: 'Socio', now: T0 + 1 }), /not scheduled/);
});

test('wallets: a program-derived address is not a wallet', () => {
  assert.ok(isWallet(WALLET)); assert.ok(isWallet(OTHER));
  // the Pump bonding-curve style PDA for a mint is off the curve
  assert.ok(!isWallet(PDA)); assert.ok(!isWallet('not-an-address'));
});

test('runs are bound to the event: same inputs twice are flagged, a run from an older challenge is refused', () => {
  const c = event(); let t = T0 + 1000;
  const a = enter(c, { name: 'Socio', now: t }), b = enter(c, { name: 'Cupsey', now: t });
  const log = { frames: [[0, 1, 0, 0, 0, 0, 0, 0]], events: [] }, verify = () => ({ report: win2(), anomalies: [], checksMatch: true, steps: 1 });
  const ra = startRun(c, { token: a.token, now: t }); finishRun(c, { token: a.token, runId: ra.id, log, verify, now: t += 200_000 });
  const rb = startRun(c, { token: b.token, now: t }); const fb = finishRun(c, { token: b.token, runId: rb.id, log, verify, now: t += 200_000 });
  assert.equal(fb.state, 'flagged'); assert.match(fb.score.flags.join(), /Same inputs as run/); assert.equal(fb.logHash, logHash(log));
  // a copied win counts for nothing until the organizer restores it
  const wins = (who) => standings(c).find((r) => r.id === who.id)?.wins;
  assert.equal(wins(a), 1); assert.equal(wins(b), 0); assert.equal(c.review.flags[rb.id].excluded, true);
  const ra2 = startRun(c, { token: a.token, now: t }); finishRun(c, { token: a.token, runId: ra2.id, log, verify, now: t += 200_000 });
  assert.equal(wins(a), 1, 'the same entrant re-sending its own winning inputs on a new run adds nothing');
  assert.throws(() => finishRun(c, { token: a.token, runId: ra.id, log, verify, now: t }), /already scored/);
  clearFlag(c, { runId: rb.id, now: t }); assert.equal(wins(b), 1, 'the organizer can restore it');
  // the browser's own winner is compared, never scored
  const rc = startRun(c, { token: a.token, now: t }); const fc = finishRun(c, { token: a.token, runId: rc.id, log: { frames: [[1]], events: [] }, report: { winner: 1 }, verify, now: t += 200_000 });
  assert.equal(fc.score.win, 1); assert.match(fc.score.flags.join(), /different winner/);
  const rd = startRun(c, { token: a.token, now: t }); rd.seed = 'older';
  assert.throws(() => finishRun(c, { token: a.token, runId: rd.id, log, verify, now: t + 1 }), /earlier version/);
});

test('a server with no scheduled event says so instead of starting one at every restart', () => {
  const cfg = contestConfig({}, T0);
  assert.equal(cfg.scheduled, false);
  const c = newContest(cfg, freezePool(cfg.id, cfg.startsAt, FROZEN_BOARD));
  assert.equal(statusOf(c, T0 + 1), 'unscheduled');
  assert.throws(() => enter(c, { name: 'Socio', now: T0 + 1 }), /not scheduled/);
  assert.equal(freeze(c, T0 + 48 * 3_600_000), false, 'an unscheduled event never freezes');
  assert.equal(contestConfig({ CONTEST_START: '2026-12-08T04:00:00Z' }, T0).scheduled, false, 'a start time alone does not open entry');
  assert.equal(contestConfig({ CONTEST_PRIZES_APPROVED: '1' }, T0).scheduled, false, 'approval alone does not open entry');
  assert.equal(contestConfig({ CONTEST_START: '2026-12-08T04:00:00Z', CONTEST_PRIZES_APPROVED: '1' }, T0).scheduled, true);
  assert.equal(contestConfig({ CONTEST_PREVIEW: '1' }, T0).scheduled, true);
});
