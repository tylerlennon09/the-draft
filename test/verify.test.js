// Server replay of scored runs: the shared simulation gives the same match from the same inputs, the replay is the
// result that counts, and bad, short or too-fast logs are refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SIM_VERSION } from '../public/arena-sim.js';
import { playScripted as play } from '../src/contest-testdata.js';
import { verifyRun, checkLog, VerifyError } from '../src/verify.js';
import { challengeLineups } from '../src/contest.js';
import { freezePool, FROZEN_BOARD } from '../src/pool.js';

const LINEUPS = challengeLineups(freezePool('pve-test', Date.parse('2026-12-08T00:00:00Z'), FROZEN_BOARD));
const SEED = 'a1b2c3d4e5f60718';

const playScripted = (o = {}) => play({ lineups: LINEUPS, seed: SEED, ...o });

test('the replay gives the same match as the play, round by round', () => {
  for (const inputSeed of ['p1', 'p2', 'p3']) {
    const { sim, log } = playScripted({ inputSeed });
    assert.ok(sim.match.over, 'the scripted match finishes');
    const v = verifyRun({ lineups: LINEUPS, seed: SEED, log, elapsedSec: 3600 });
    assert.ok(v.checksMatch, `checks match for ${inputSeed}`);
    assert.equal(v.report.winner, sim.match.winner);
    assert.deepEqual(v.report.rounds.map((x) => [x.winner, x.why, x.survivors]), sim.match.rounds.map((x) => [x.winner, x.why, x.survivors]));
  }
});

test('touch aim is part of the run: the replay plays it the same way', () => {
  const { sim, log } = playScripted({ inputSeed: 't1', touch: true });
  assert.equal(log.touch, 1);
  const v = verifyRun({ lineups: LINEUPS, seed: SEED, log, elapsedSec: 3600 });
  assert.ok(v.checksMatch); assert.equal(v.report.winner, sim.match.winner);
});

test('the result comes from the replay, not from what the browser says', () => {
  const { log } = playScripted({ inputSeed: 'p2' });
  const honest = verifyRun({ lineups: LINEUPS, seed: SEED, log, elapsedSec: 3600 });
  // a browser that edits its fingerprints (or its own result) gets the replay's result and a review flag
  const lied = { ...log, checks: log.checks.map(([s]) => [s, 'zzzz']) };
  const v = verifyRun({ lineups: LINEUPS, seed: SEED, log: lied, elapsedSec: 3600 });
  assert.equal(v.checksMatch, false); assert.ok(v.anomalies.length);
  assert.deepEqual(v.report, honest.report);
  // a different seed is a different match
  const other = (() => { try { return verifyRun({ lineups: LINEUPS, seed: 'ffffffffffffffff', log, elapsedSec: 3600 }); } catch (e) { return e; } })();
  assert.ok(other instanceof VerifyError || !other.checksMatch);
});

test('malformed, short and too-fast logs are refused', () => {
  const { log } = playScripted({ inputSeed: 'p1' });
  const code = (l, sec = 3600) => { try { verifyRun({ lineups: LINEUPS, seed: SEED, log: l, elapsedSec: sec }); return 'ok'; } catch (e) { return e.code; } };
  assert.equal(code(null), 'bad_log');
  assert.equal(code({ ...log, v: SIM_VERSION + 1 }), 'bad_log');
  assert.equal(code({ ...log, frames: [[0, 'x', 0, 0, 0, 0, 0, 0]] }), 'bad_log');
  assert.equal(code({ ...log, frames: [[-1, 0, 0, 0, 0, 0, 0, 0]] }), 'bad_log');
  assert.equal(code({ ...log, events: [[0, 'sw', 1, 2, 3, 4, 5, 6]] }), 'bad_log');
  assert.equal(code({ ...log, frames: new Array(70_000).fill([0, 0, 0, 0, 0, 0, 0, 0]) }), 'bad_log');
  // frames out of order
  assert.equal(code({ ...log, frames: [...log.frames].reverse() }), 'bad_log');
  // the inputs stop before the match ends
  const end1 = log.checks[0][0];
  assert.equal(code({ ...log, frames: log.frames.filter((f) => f[0] < end1), events: log.events.filter((e) => e[0] < end1) }), 'not_finished');
  // anything but 'next' while a round result is up cannot happen in the arena
  assert.equal(code({ ...log, events: log.events.filter((e) => e[1] !== 'next') }), 'bad_log');
  // a match cannot take longer than the run was open
  assert.equal(code(log, 30), 'too_fast');
  assert.doesNotThrow(() => checkLog(log));
});

test('cover search skips squadmates that have no goal yet (it used to crash the match)', async () => {
  const { coverNear } = await import('../public/arena-sim.js');
  const { v3 } = await import('../public/vec3.js');
  assert.doesNotThrow(() => coverNear(v3(0, 0), v3(10, 0), [null, v3(1, 1)]));
});
