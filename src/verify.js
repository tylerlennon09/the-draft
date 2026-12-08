// Server check of a scored Bag Breach run. The browser sends the inputs it fed the match (a frame per change, plus the
// switches, orders, passes and taps, each with the step it happened before). The server replays them through the same
// simulation (public/arena-sim.js) with the event's lineups and seed, and the round results it gets are the only ones
// scored. What the browser says happened is used for one thing: if its per-round fingerprints differ from the replay's,
// the run is held for review (the replay's result still stands).
import { replayRun, SIM_VERSION } from '../public/arena-sim.js';
import { SIM_STEP } from '../public/breach-rules.js';

export class VerifyError extends Error { constructor(code, message) { super(message); this.name = 'VerifyError'; this.code = code; } }
const bad = (m) => { throw new VerifyError('bad_log', m); };

// a full match is at most ~3 rounds of 2:40 plus prep; these bound the work and the request size
export const LIMITS = Object.freeze({ frames: 60_000, events: 6_000, checks: 3, maxMatchSteps: Math.ceil(30 * 60 / SIM_STEP) });
const num = (x) => typeof x === 'number' && Number.isFinite(x);
const step = (x) => Number.isInteger(x) && x >= 0 && x <= LIMITS.maxMatchSteps;

/** Shape check, before any replay: a malformed log is refused outright. */
export function checkLog(log) {
  if (!log || typeof log !== 'object' || Array.isArray(log)) bad('The run did not include its inputs.');
  if (log.v !== SIM_VERSION) bad('This run was played on an older version of the arena. Reload and start a new run.');
  if (log.touch !== 0 && log.touch !== 1) bad('Bad input log.');
  const { frames, events, checks } = log;
  if (!Array.isArray(frames) || !Array.isArray(events) || !Array.isArray(checks)) bad('Bad input log.');
  if (frames.length > LIMITS.frames || events.length > LIMITS.events || checks.length > LIMITS.checks) bad('The input log is too long.');
  for (const f of frames) if (!Array.isArray(f) || f.length !== 8 || !step(f[0]) || !f.slice(1).every(num)) bad('Bad input frame.');
  for (const e of events) if (!Array.isArray(e) || e.length < 2 || e.length > 7 || !step(e[0]) || typeof e[1] !== 'string' || !e.slice(2).every((x) => num(x) || typeof x === 'string')) bad('Bad input event.');
  for (const c of checks) if (!Array.isArray(c) || c.length !== 2 || !step(c[0]) || typeof c[1] !== 'string' || c[1].length > 16) bad('Bad round check.');
}

/**
 * Replay a run. lineups: the event's two fives; seed: the event seed; elapsedSec: how long the run was open on the
 * server clock (a log cannot cover more match time than that). Returns { report, steps, checksMatch, anomalies }.
 * Throws VerifyError for a malformed or impossible log.
 */
export function verifyRun({ lineups, seed, log, elapsedSec = Infinity }) {
  checkLog(log);
  const realSteps = Number.isFinite(elapsedSec) ? Math.ceil((elapsedSec + 5) / SIM_STEP) : LIMITS.maxMatchSteps;
  const maxSteps = Math.min(LIMITS.maxMatchSteps, realSteps);
  let out;
  try { out = replayRun({ teams: lineups, seed, log, maxSteps }); }
  catch (e) { if (e instanceof VerifyError) throw e; bad('The inputs do not replay into a match.'); }
  if (!out.finished) {
    if (out.steps >= maxSteps - 1 && maxSteps === realSteps) throw new VerifyError('too_fast', 'The inputs cover more match time than the run was open.');
    throw new VerifyError('not_finished', 'The inputs end before the match does.');
  }
  const m = out.match;
  const report = { winner: m.winner, rounds: m.rounds.map(({ n, attack, deciding, winner, why, survivors, clockLeft, duration }) => ({ n, attack, deciding, winner, why, survivors, clockLeft, duration })) };
  const checksMatch = log.checks.length === out.checks.length && log.checks.every((c, k) => c[0] === out.checks[k][0] && c[1] === out.checks[k][1]);
  const anomalies = [];
  if (!checksMatch) anomalies.push('The browser and the server replay disagree on the field at the end of a round.');
  const secs = out.steps * SIM_STEP;
  // pressing and releasing attack or the action key: people manage a few times a second, a script every step
  let toggles = 0; for (let k = 1; k < log.frames.length; k++) { const p = log.frames[k - 1], f = log.frames[k]; if (p[6] !== f[6]) toggles++; if (p[7] !== f[7]) toggles++; }
  const rate = toggles / Math.max(1, secs);
  if (rate > 14) anomalies.push(`Attack or action pressed and released ${rate.toFixed(0)} times a second on average.`);
  const taps = log.events.filter((e) => e[1] === 'tap').length / Math.max(1, secs);
  if (taps > 9) anomalies.push(`${taps.toFixed(1)} attack taps a second on average.`);
  return { report, steps: out.steps, checksMatch, anomalies, serverChecks: out.checks };
}
