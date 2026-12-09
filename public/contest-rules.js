// Bag Breach 24-hour PvE leaderboard: the published rules. Pure, shared by the server (which replays every run's
// inputs and scores the rounds it gets) and the pages (which show the same numbers). Tune here, nowhere else.
//
// A scored run is one full Bag Breach match against Bot 1 with the event's fixed lineups and seed: round 1 you
// attack, round 2 you defend, and a split plays one short deciding round (public/breach-rules.js).
import { newMatch, recordRound, nextRound, TIMING } from './breach-rules.js';

export const RULES_VERSION = 'bag-breach-pve-2';

/**
 * The SOL schedule, in integer lamports (1 SOL = 1,000,000,000 lamports): 1st 1 SOL, 2nd 0.5, 3rd 0.3, 4th to 10th
 * 0.1 each, 2.5 SOL in all before network fees. Places nobody qualifies for stay unpaid. The schedule is always shown;
 * entry opens only once the organizer schedules the event and approves the funded pool (src/contest.js).
 */
export const PRIZE_LAMPORTS = Object.freeze([1_000_000_000, 500_000_000, 300_000_000, ...Array(7).fill(100_000_000)]);
export const PRIZE_POOL_LAMPORTS = PRIZE_LAMPORTS.reduce((a, b) => a + b, 0);
/** Lamports as SOL text without floating point, for example 300000000 → "0.3 SOL". */
export function solText(lamports) {
  if (!Number.isSafeInteger(lamports) || lamports < 0) return 'Not set';
  const whole = Math.floor(lamports / 1e9), frac = String(lamports % 1e9).padStart(9, '0').replace(/0+$/, '');
  return `${whole}${frac ? `.${frac}` : ''} SOL`;
}
const ORD = ['1st', '2nd', '3rd'];
export const placeName = (n) => ORD[n - 1] ?? `${n}th`;
/** The payout list as players read it: consecutive places with the same amount share a row ("4th–10th", "0.1 SOL each"). */
export function prizeRows(lamports = PRIZE_LAMPORTS) {
  const rows = [];
  lamports.forEach((l, k) => { const last = rows.at(-1); if (last && last.lamports === l) last.to = k + 1; else rows.push({ from: k + 1, to: k + 1, lamports: l }); });
  return rows.map((r) => ({ ...r, place: r.from === r.to ? placeName(r.from) : `${placeName(r.from)}–${placeName(r.to)}`, prize: solText(r.lamports) + (r.from === r.to ? '' : ' each') }));
}

/** The one-line challenge status shown on Home and on the challenge page, from GET /api/contest. */
export function statusPill(view) {
  if (view.preview) return 'Test server · nothing is paid here';
  return {
    unscheduled: 'Not scheduled yet · entry closed', upcoming: 'Opens soon · entry closed', live: 'Live · free entry',
    closing: 'Closing · last runs finishing', frozen: 'Closed · results under review', confirmed: 'Winners confirmed',
  }[view.status] ?? 'Entry closed';
}

export const SCORING = Object.freeze({
  roundWin: 100,      // each round your squad wins
  plant: 50,          // your squad completed a plant (attack rounds)
  defuse: 50,         // your squad defused Bot 1's plant (defence rounds)
  takedown: 10,       // each Bot 1 coin your squad took out
  clockPerSecond: 1,  // whole seconds left on the round clock when you win a round
});

export const RANKING_TEXT = [
  "Wins (most first). The server works out every result by replaying the run's inputs; nothing the browser reports is scored",
  'Objective points across your scored runs (most first)',
  'Best single run (most points first)',
  'Earliest time you reached your final total',
  'Earliest entry',
];

export const RULE_LINES = [
  'Free entry. No purchase, deposit or token holding is needed.',
  'Everyone plays the same lineups against the same seeded Bot 1 challenge.',
  'Every entrant gets the same number of scored runs. A run counts the moment it starts: leaving, closing the tab or letting it expire scores it as a loss with 0 points.',
  'Runs must finish before the cutoff. A run still open at the cutoff does not count.',
  'Practice in a normal draft any time. Practice never touches the leaderboard.',
  'At the cutoff the standings freeze. The organizer reviews flagged results (runs the replay disagreed with, inputs that look scripted, the same inputs on two entries) before confirming the final standings. A run that repeats the inputs of an earlier run counts as 0 wins and 0 points unless the organizer restores it.',
  'One entry per person. An entry is a display name and a token kept in this browser; the organizer may disqualify duplicate or shared entries. Each wallet can collect one award.',
  'To place you need at least one won run. Places nobody qualifies for stay empty.',
  "Prizes are paid in SOL by hand from the organizer's prize wallet after the cutoff, once the final standings are reviewed and confirmed. Each payout is published with its transaction signature.",
];
/** The "Prizes" paragraph on the challenge page, by how this server pays (same switch as PAYOUT_RULE). */
export const PRIZES_TEXT = Object.freeze({
  manual: '2.5 SOL in all, before network fees: 1st 1 SOL, 2nd 0.5 SOL, 3rd 0.3 SOL, 4th to 10th 0.1 SOL each. After the cutoff the organizer reviews flagged runs, confirms the final standings, and sends each award by hand from the prize wallet to the address the winner submits. Each sent payout is listed with its transaction signature. Nobody will ask you to sign, connect or approve anything.',
  auto: '2.5 SOL in all, before network fees: 1st 1 SOL, 2nd 0.5 SOL, 3rd 0.3 SOL, 4th to 10th 0.1 SOL each. After the cutoff the organizer reviews flagged runs, confirms the final standings and approves each winner\'s address. The awards are then sent automatically from the prize wallet, and each one is listed with its transaction signature once it is final on chain. Nobody will ask you to sign, connect or approve anything.',
});
/** The last rule line, by how this server pays (`payouts` in /api/contest): by hand, or sent automatically after approval. */
export const PAYOUT_RULE = Object.freeze({
  manual: RULE_LINES.at(-1),
  auto: "Prizes are paid in SOL from the organizer's prize wallet after the cutoff. The organizer reviews flagged runs, confirms the final standings and approves each winner's address; the payouts are then sent automatically. Each payout is published with its transaction signature once it is final on chain.",
});

/** Why a round ended, from the arena's own wording (breach-rules.js). */
export function roundKind(why) {
  const w = String(why ?? '');
  if (/^Bag defused/.test(w)) return 'defused';
  if (/breached|planted\. No defenders/.test(w)) return 'breached';
  if (/^Every defender is out/.test(w)) return 'defenders-out';
  if (/^Every attacker is out/.test(w)) return 'attackers-out';
  if (/^Time ran out/.test(w)) return 'time';
  return null;
}

const int = (v) => Number.isInteger(v);

/**
 * Check one run's round results against the match rules and score it. Never trusts points from the browser:
 * points come only from who won each round, how it ended, the coins left standing and the clock.
 * report: { rounds: [{ n, attack, deciding, winner, why, survivors: [mine, bot], clockLeft, duration }] }
 * elapsedSec: server time between issuing the run and receiving the result.
 * Returns { ok, errors, flags, win, points, rounds }. errors = impossible report (rejected); flags = for review.
 */
export function scoreRun(report, { elapsedSec = Infinity } = {}) {
  const errors = [], flags = [];
  const rounds = Array.isArray(report?.rounds) ? report.rounds : null;
  if (!rounds || rounds.length < 2 || rounds.length > 3) return { ok: false, errors: ['A run has two or three rounds.'], flags, win: 0, points: 0, rounds: [] };
  const m = newMatch(); const scored = []; let total = 0, duration = 0;
  for (const [k, r] of rounds.entries()) {
    const want = nextRound(m);
    if (!want) { errors.push(`Round ${k + 1} was played after the match ended.`); break; }
    const kind = roundKind(r?.why);
    const s = r?.survivors;
    if (r?.n !== want.n || r?.attack !== want.attack || !!r?.deciding !== want.deciding) errors.push(`Round ${k + 1} does not follow the side order.`);
    if (r?.winner !== 0 && r?.winner !== 1) errors.push(`Round ${k + 1} has no winner.`);
    if (!kind) errors.push(`Round ${k + 1} ended for an unknown reason.`);
    if (!Array.isArray(s) || s.length !== 2 || !s.every((x) => int(x) && x >= 0 && x <= 5)) { errors.push(`Round ${k + 1} has bad survivor counts.`); break; }
    const atk = want.attack, def = 1 - atk;
    // how the round ended has to agree with who won and who was left standing
    const expectWinner = { defused: def, breached: atk, 'defenders-out': atk, 'attackers-out': def, time: def }[kind];
    if (kind && r.winner !== expectWinner) errors.push(`Round ${k + 1}: the winner does not match how it ended.`);
    if (kind === 'defenders-out' && s[def] !== 0) errors.push(`Round ${k + 1}: defenders still standing.`);
    if (kind === 'attackers-out' && s[atk] !== 0) errors.push(`Round ${k + 1}: attackers still standing.`);
    if (s[0] === 0 && s[1] === 0) errors.push(`Round ${k + 1}: both squads cannot be out.`);
    const planted = kind === 'defused' || kind === 'breached';
    const limit = planted ? TIMING.postplant : want.deciding ? TIMING.decidingPreplant : TIMING.preplant;
    const clockLeft = Number(r.clockLeft);
    if (!Number.isFinite(clockLeft) || clockLeft < 0 || clockLeft > limit + .01) errors.push(`Round ${k + 1}: the clock is out of range.`);
    const dur = Number(r.duration);
    if (!Number.isFinite(dur) || dur < 0 || dur > 600) errors.push(`Round ${k + 1}: bad round length.`);
    else { duration += dur; if (dur < 12) flags.push(`Round ${k + 1} lasted ${dur.toFixed(1)} s.`); }
    if (errors.length) break;
    recordRound(m, { n: want.n, attack: atk, winner: r.winner, why: r.why, deciding: want.deciding }, s);
    const won = r.winner === 0, takedowns = 5 - s[1];
    const pts = (won ? SCORING.roundWin + Math.floor(clockLeft) * SCORING.clockPerSecond : 0)
      + (planted && atk === 0 ? SCORING.plant : 0) + (kind === 'defused' && def === 0 ? SCORING.defuse : 0)
      + takedowns * SCORING.takedown;
    total += pts;
    scored.push({ n: want.n, attack: atk, deciding: want.deciding, winner: r.winner, kind, why: String(r.why).slice(0, 120), survivors: [...s], clockLeft: Math.floor(clockLeft), duration: Math.round(dur), points: pts });
  }
  if (!errors.length && !m.over) errors.push('The match did not finish.');
  if (!errors.length && report.winner !== undefined && report.winner !== m.winner) errors.push('The reported winner does not match the rounds.');
  if (!errors.length && duration > elapsedSec + 20) flags.push(`Rounds add up to ${Math.round(duration)} s but the run was open ${Math.round(elapsedSec)} s.`);
  if (errors.length) return { ok: false, errors, flags, win: 0, points: 0, rounds: scored };
  return { ok: true, errors, flags, win: m.winner === 0 ? 1 : 0, points: total, rounds: scored };
}

/** Sort leaderboard rows by the published order. rows: { id, n (entry order), wins, points, best, reachedAt }. */
export function rankRows(rows) {
  const out = [...rows].sort((a, b) => b.wins - a.wins || b.points - a.points || b.best - a.best || (a.reachedAt ?? Infinity) - (b.reachedAt ?? Infinity) || a.n - b.n);
  out.forEach((r, i) => { r.rank = i + 1; });
  return out;
}

