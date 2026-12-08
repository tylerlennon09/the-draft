// Bag Breach 24-hour PvE leaderboard: event state, scored runs, standings, the cutoff freeze, organizer review
// and the payout ledger. Pure state transitions; `now` and the id source are injected so tests can drive it.
//
// Integrity, stated plainly: the server issues every scored run, enforces the attempt limit, single use, expiry
// and the cutoff, and scores each run itself from the round results. The round results still come from the
// player's browser, so until the arena is replayed on the server (docs/BAG_BREACH_LEADERBOARD.md) the event runs
// with verification 'simulated': standings are labelled simulated and the ledger only records test payouts.
import { randomBytes, createHash } from 'node:crypto';
import { RULES_VERSION, scoreRun, rankRows, prizeText } from '../public/contest-rules.js';
import { isMint, isSignature } from './board/solana.js';
import { arenaRole } from '../public/roles.js';

export class ContestError extends Error { constructor(status, code, message) { super(message); this.name = 'ContestError'; this.status = status; this.code = code; } }
const err = (s, c, m) => { throw new ContestError(s, c, m); };
const tok = (n = 12) => randomBytes(n).toString('base64url');
const cleanName = (n) => String(n ?? '').replace(/[^\p{L}\p{N} _.\-!]/gu, '').trim().slice(0, 18);
const HOUR = 3600_000;
export const RUN_TTL_MS = 30 * 60_000;
export const PLACES = 3;

/**
 * Event settings from the environment. Preview defaults: a 24-hour window starting at the top of the current
 * UTC hour, 5 scored runs, three equal mock awards of 100,000 project tokens, SOL as a separate mock option.
 *   CONTEST_START (ISO, UTC)  CONTEST_HOURS (24)  CONTEST_ATTEMPTS (5)
 *   Test prize settings for organizers only (players never see them while prizes are unapproved, which is always, in code):
 *   CONTEST_TOKEN_AMOUNT (unset = none)  CONTEST_TOKEN_SYMBOL (unset = no unit chosen)  CONTEST_TOKEN_MINT (unset = not approved)
 *   CONTEST_SOL_AMOUNT (unset/0 = off)  CONTEST_PRIZE_UNIT ('token' | 'sol')
 *   (verification is always 'simulated' until server replay exists: there is no switch to turn it on)
 */
export function contestConfig(env = process.env, now = Date.now()) {
  const start = env.CONTEST_START ? Date.parse(env.CONTEST_START) : Math.floor(now / HOUR) * HOUR;
  const hours = Number(env.CONTEST_HOURS) > 0 ? Number(env.CONTEST_HOURS) : 24;
  const startsAt = Number.isFinite(start) ? start : Math.floor(now / HOUR) * HOUR;
  const id = `pve-${new Date(startsAt).toISOString().slice(0, 13).replace(/[-T:]/g, '')}`;
  const tokenAmount = Number(env.CONTEST_TOKEN_AMOUNT ?? 0) || 0, solAmount = Number(env.CONTEST_SOL_AMOUNT ?? 0) || 0;
  const mint = isMint(env.CONTEST_TOKEN_MINT) ? env.CONTEST_TOKEN_MINT : null;
  return {
    id, name: 'Bag Breach 24-hour challenge', rulesVersion: RULES_VERSION,
    startsAt, endsAt: startsAt + hours * HOUR, attempts: Math.max(1, Math.min(20, Number(env.CONTEST_ATTEMPTS) || 5)),
    seed: createHash('sha256').update(`${id}:${RULES_VERSION}`).digest('hex').slice(0, 16),
    verification: 'simulated', // results are browser-reported; see docs/BAG_BREACH_LEADERBOARD.md
    prizes: {
      places: PLACES, unit: env.CONTEST_PRIZE_UNIT === 'sol' && solAmount > 0 ? 'sol' : 'token',
      token: { amountEach: tokenAmount, symbol: String(env.CONTEST_TOKEN_SYMBOL || '').slice(0, 24), mint, mock: !mint },
      sol: solAmount > 0 ? { amountEach: solAmount, mock: true } : null,
      // amounts stay mock until the organizer approves the mint and the funded pool (docs/BAG_BREACH_PVE_REWARDS.md)
      approved: false,
    },
  };
}

/**
 * The one challenge everyone plays: a fixed five for the player and one for Bot 1, both taken from a frozen
 * board so every run in the event is identical. Each five covers all five arena roles and mixes tiers.
 */
export function challengeLineups(pool) {
  const cards = [...pool.cards].sort((a, b) => a.rank - b.rank);
  const roles = ['Runner', 'Entry', 'Brawler', 'Anchor', 'Marksman'];
  const used = new Set();
  // the player gets one top-tier coin, the rest from the cheaper tiers; Bot 1 gets the mirror
  const take = (prefs) => roles.map((role, k) => {
    const want = prefs[k];
    const c = cards.find((x) => !used.has(x.id) && arenaRole(x.role).key === role && x.tier === want)
      ?? cards.find((x) => !used.has(x.id) && arenaRole(x.role).key === role)
      ?? cards.find((x) => !used.has(x.id));
    used.add(c.id); return c;
  });
  const mine = take(['wick', 'flush', 'sweep', 'wick', 'flush']);
  const bot = take(['flush', 'sweep', 'flush', 'wick', 'wick']);
  return [mine, bot].map((five) => five.map((c, i) => ({ ...JSON.parse(JSON.stringify(c)), pickNo: i + 1 })));
}

export function newContest(config, pool) {
  return { ...config, lineups: challengeLineups(pool), entrants: [], runs: [], frozenAt: null, frozen: null, review: { flags: {}, dq: {}, confirmedAt: null, notes: [] }, payouts: [] };
}

export function statusOf(c, now) {
  if (c.review.confirmedAt) return 'confirmed';
  if (c.frozenAt) return 'frozen';
  if (now < c.startsAt) return 'upcoming';
  if (now >= c.endsAt) return 'closing';
  return 'live';
}

const entrantBy = (c, token) => (token ? c.entrants.find((e) => e.token === token) : null);
const runsOf = (c, entrantId) => c.runs.filter((r) => r.entrantId === entrantId);

export function enter(c, { name, now }) {
  const st = statusOf(c, now);
  if (st === 'upcoming') err(409, 'not_open', 'The challenge has not opened yet.');
  if (st !== 'live') err(409, 'closed', 'The challenge is closed. Standings are frozen.');
  const n = c.entrants.length + 1;
  const e = { id: `E${String(n).padStart(4, '0')}`, n, token: tok(), name: cleanName(name) || `Player ${n}`, joinedAt: now, wallet: null };
  c.entrants.push(e);
  return e;
}

export function rename(c, { token, name }) {
  const e = entrantBy(c, token) ?? err(403, 'not_entered', 'Join the challenge first.');
  if (c.frozenAt) err(409, 'closed', 'Names lock at the cutoff.');
  e.name = cleanName(name) || e.name;
  return e;
}

/** Close open runs that ran out of time: they count as a loss with 0 points. */
export function expireRuns(c, now) {
  let n = 0;
  for (const r of c.runs) if (r.state === 'open' && (now > r.expiresAt || (c.frozenAt && r.issuedAt <= c.frozenAt) || now >= c.endsAt)) { r.state = 'expired'; r.closedAt = Math.min(now, r.expiresAt); n++; }
  return n;
}

/** Start a scored run. Every started run counts toward the limit; starting another forfeits one still open. */
export function startRun(c, { token, now, idFn = () => tok(9) }) {
  expireRuns(c, now);
  const e = entrantBy(c, token) ?? err(403, 'not_entered', 'Join the challenge first.');
  const st = statusOf(c, now);
  if (st !== 'live') err(409, st === 'upcoming' ? 'not_open' : 'closed', st === 'upcoming' ? 'The challenge has not opened yet.' : 'The challenge is closed.');
  const mine = runsOf(c, e.id);
  if (mine.length >= c.attempts) err(409, 'no_attempts', `You have used all ${c.attempts} scored runs.`);
  for (const r of mine) if (r.state === 'open') { r.state = 'forfeit'; r.closedAt = now; }
  const run = { id: idFn(), entrantId: e.id, n: mine.length + 1, seed: c.seed, rulesVersion: c.rulesVersion, issuedAt: now, expiresAt: Math.min(now + RUN_TTL_MS, c.endsAt), state: 'open', score: null };
  c.runs.push(run);
  return run;
}

export function runFor(c, { token, runId }) {
  const e = entrantBy(c, token) ?? err(403, 'not_entered', 'Join the challenge first.');
  const r = c.runs.find((x) => x.id === runId && x.entrantId === e.id) ?? err(404, 'no_run', 'That scored run is not yours or does not exist.');
  return { e, r };
}

/** Submit a finished run. Scored once; a second submission of the same run is rejected. */
export function finishRun(c, { token, runId, report, now }) {
  expireRuns(c, now);
  const { r } = runFor(c, { token, runId });
  if (r.state === 'scored' || r.state === 'flagged') err(409, 'already_scored', 'This run is already scored.');
  if (r.state !== 'open') err(409, 'run_closed', r.state === 'expired' ? 'This run expired before it finished, so it scored as a loss.' : 'This run was replaced by a newer one and scored as a loss.');
  const s = scoreRun(report, { elapsedSec: (now - r.issuedAt) / 1000 });
  r.closedAt = now;
  if (!s.ok) { r.state = 'void'; r.score = { win: 0, points: 0, errors: s.errors }; return r; }
  r.state = s.flags.length ? 'flagged' : 'scored';
  r.score = { win: s.win, points: s.points, rounds: s.rounds, flags: s.flags };
  if (s.flags.length) c.review.flags[r.id] = { reason: s.flags.join(' '), at: now, by: 'auto' };
  return r;
}

/** Leaderboard rows from the runs as they stand. DQ'd entrants are left out; flagged runs count until reviewed. */
export function standings(c) {
  const rows = [];
  for (const e of c.entrants) {
    if (c.review.dq[e.id]) continue;
    const mine = runsOf(c, e.id);
    if (!mine.length) continue;
    let wins = 0, points = 0, best = 0, reachedAt = null, flagged = false;
    for (const r of [...mine].sort((a, b) => (a.closedAt ?? a.issuedAt) - (b.closedAt ?? b.issuedAt))) {
      if (r.state === 'flagged' && !c.review.flags[r.id]?.excluded) flagged = true;
      if (!['scored', 'flagged'].includes(r.state) || (r.state === 'flagged' && c.review.flags[r.id]?.excluded)) continue;
      wins += r.score.win; points += r.score.points; best = Math.max(best, r.score.points);
      if (r.score.win || r.score.points) reachedAt = r.closedAt;
    }
    rows.push({ id: e.id, n: e.n, name: e.name, wins, points, best, reachedAt, used: mine.length, open: mine.some((r) => r.state === 'open'), flagged });
  }
  return rankRows(rows);
}

/** Freeze the standings at the cutoff (or at a simulated closeout in preview). Safe to call repeatedly. */
export function freeze(c, now) {
  if (c.frozenAt) return false;
  if (now < c.endsAt) return false;
  expireRuns(c, now);
  c.frozenAt = now;
  c.frozen = standings(c);
  return true;
}

/** Preview only: move the cutoff to now and freeze, so the review flow can be walked through with test data. */
export function simulateCloseout(c, now) {
  if (c.frozenAt) err(409, 'frozen', 'Already frozen.');
  c.endsAt = now; c.closeoutSimulated = true;
  freeze(c, now);
}

// ---------------- organizer review ----------------
export function flagRun(c, { runId, reason, exclude = false, now }) {
  const r = c.runs.find((x) => x.id === runId) ?? err(404, 'no_run', 'No such run.');
  c.review.flags[r.id] = { reason: String(reason || 'Organizer review').slice(0, 200), at: now, by: 'organizer', excluded: !!exclude };
  if (r.state === 'scored') r.state = 'flagged';
  refreeze(c); return r;
}
export function clearFlag(c, { runId, now }) {
  const r = c.runs.find((x) => x.id === runId) ?? err(404, 'no_run', 'No such run.');
  delete c.review.flags[r.id]; if (r.state === 'flagged') r.state = 'scored';
  c.review.notes.push({ at: now, text: `Cleared flag on run ${r.id}` });
  refreeze(c); return r;
}
export function disqualify(c, { entrantId, reason, now }) {
  if (!c.entrants.some((e) => e.id === entrantId)) err(404, 'no_entrant', 'No such entrant.');
  if (c.review.confirmedAt) err(409, 'confirmed', 'Winners are already confirmed.');
  c.review.dq[entrantId] = { reason: String(reason || 'Organizer decision').slice(0, 200), at: now };
  refreeze(c);
}
export function reinstate(c, { entrantId }) {
  if (c.review.confirmedAt) err(409, 'confirmed', 'Winners are already confirmed.');
  delete c.review.dq[entrantId]; refreeze(c);
}
// review decisions re-rank the frozen board from the same runs (no run after the cutoff can enter it)
function refreeze(c) { if (c.frozenAt && !c.review.confirmedAt) c.frozen = standings(c); }

/** Confirm winners from the reviewed frozen standings: the top three with at least one win. Opens the ledger. */
export function confirmWinners(c, { now }) {
  if (!c.frozenAt) err(409, 'not_frozen', 'Standings freeze at the cutoff. Confirm winners after that.');
  if (c.review.confirmedAt) err(409, 'confirmed', 'Winners are already confirmed.');
  const open = Object.entries(c.review.flags).filter(([id, f]) => !f.excluded && c.runs.find((r) => r.id === id)?.state === 'flagged');
  if (open.length) err(409, 'flags_open', `Review ${open.length} flagged run${open.length > 1 ? 's' : ''} first: clear or exclude each one.`);
  c.frozen = standings(c);
  const winners = c.frozen.filter((r) => r.wins > 0).slice(0, PLACES);
  c.review.confirmedAt = now;
  const unit = c.prizes.unit;
  c.payouts = winners.map((w, k) => ({
    place: k + 1, entrantId: w.id, name: w.name, unit, amount: unit === 'sol' ? c.prizes.sol.amountEach : c.prizes.token.amountEach,
    wallet: c.entrants.find((e) => e.id === w.id)?.wallet ?? null, walletConfirmed: false, status: 'awaiting_wallet', tx: null, history: [{ at: now, status: 'awaiting_wallet' }],
    test: c.verification !== 'verified' || !c.prizes.approved,
  }));
  for (const p of c.payouts) if (p.wallet) setStatus(p, 'wallet_submitted', now);
  return c.payouts;
}
function setStatus(p, status, now, extra = {}) { p.status = status; p.history.push({ at: now, status, ...extra }); }

/** A winner submits the Solana address for the award. Entrants never sign or approve anything. */
export function submitWallet(c, { token, address, now }) {
  const e = entrantBy(c, token) ?? err(403, 'not_entered', 'Join the challenge first.');
  const a = String(address ?? '').trim();
  if (!isMint(a)) err(400, 'bad_address', 'That is not a Solana address. Paste the public address of your wallet.');
  const p = c.payouts.find((x) => x.entrantId === e.id) ?? err(409, 'not_winner', 'Addresses are collected from confirmed winners only.');
  if (p.status === 'sent') err(409, 'sent', 'This award is already sent.');
  e.wallet = a; p.wallet = a; p.walletConfirmed = false; setStatus(p, 'wallet_submitted', now);
  return p;
}
export function confirmWallet(c, { place, now }) {
  const p = c.payouts.find((x) => x.place === place) ?? err(404, 'no_payout', 'No such place.');
  if (!p.wallet) err(409, 'no_wallet', 'The winner has not sent an address yet.');
  if (p.status === 'sent') return p;
  p.walletConfirmed = true; setStatus(p, 'ready', now); return p;
}
export function setUnit(c, { place, unit, now }) {
  const p = c.payouts.find((x) => x.place === place) ?? err(404, 'no_payout', 'No such place.');
  if (p.status === 'sent') err(409, 'sent', 'Already sent.');
  if (unit === 'sol' && !c.prizes.sol) err(400, 'no_sol', 'The SOL option is off for this event.');
  if (unit !== 'sol' && unit !== 'token') err(400, 'bad_unit', 'Unit is token or sol.');
  p.unit = unit; p.amount = unit === 'sol' ? c.prizes.sol.amountEach : c.prizes.token.amountEach; p.history.push({ at: now, status: p.status, unit });
  return p;
}
/**
 * Record a payout the organizer sent by hand from organizer-held inventory. Idempotent: the same signature again
 * is a no-op; a different signature for a sent award is refused. In a simulated event only test signatures are
 * recorded and the row stays marked as a test.
 */
export function recordPayout(c, { place, tx, now }) {
  const p = c.payouts.find((x) => x.place === place) ?? err(404, 'no_payout', 'No such place.');
  const sig = String(tx ?? '').trim();
  if (p.status === 'sent') { if (p.tx === sig) return { payout: p, repeated: true }; err(409, 'already_sent', `Place ${place} is already recorded as sent with another signature.`); }
  if (!p.walletConfirmed) err(409, 'wallet_unconfirmed', 'Confirm the winner\'s address first.');
  if (!isSignature(sig)) err(400, 'bad_signature', 'That is not a Solana transaction signature.');
  if (c.payouts.some((x) => x !== p && x.tx === sig)) err(409, 'sig_used', 'That signature is already recorded for another place.');
  p.tx = sig; setStatus(p, 'sent', now, { tx: sig });
  return { payout: p, repeated: false };
}

// ---------------- what each viewer sees ----------------
export function prizeList(c) {
  const t = c.prizes.token, s = c.prizes.sol;
  return Array.from({ length: c.prizes.places }, (_, k) => ({
    place: k + 1, token: prizeText('token', t.amountEach, t.symbol), sol: s ? prizeText('sol', s.amountEach) : null,
  }));
}

const prizesOut = (c) => ({ shown: true, list: prizeList(c), unit: c.prizes.unit, tokenMint: c.prizes.token.mint, tokenMock: c.prizes.token.mock, approved: c.prizes.approved, solOption: !!c.prizes.sol });
export function publicView(c, { token, now }) {
  const st = statusOf(c, now);
  const live = st === 'live' || st === 'upcoming';
  const rows = c.frozen ?? standings(c);
  const e = entrantBy(c, token);
  const mineRuns = e ? runsOf(c, e.id) : [];
  const meRow = e ? rows.find((r) => r.id === e.id) : null;
  return {
    id: c.id, name: c.name, status: st, serverNow: now, startsAt: c.startsAt, endsAt: c.endsAt, frozenAt: c.frozenAt, closeoutSimulated: !!c.closeoutSimulated,
    attempts: c.attempts, rulesVersion: c.rulesVersion, seed: c.seed, verification: c.verification,
    // players see prizes only once they are approved (never, in this build): until then it is a practice event
    prizes: c.prizes.approved ? prizesOut(c) : { shown: false, approved: false },
    lineups: c.lineups.map((five) => five.map(({ id, ticker, name, art, role, tier, colors, glyph, live: l }) => ({ id, ticker, name, art, role, tier, colors, glyph, mint: l?.mint ?? null }))),
    board: rows.slice(0, 50).map(({ rank, name, wins, points, best, used, flagged, id }) => ({ rank, name, wins, points, best, used, flagged, me: !!e && id === e.id })),
    entrants: rows.length,
    me: e ? {
      id: e.id, name: e.name, rank: meRow?.rank ?? null, wins: meRow?.wins ?? 0, points: meRow?.points ?? 0, used: mineRuns.length, left: Math.max(0, c.attempts - mineRuns.length),
      open: mineRuns.find((r) => r.state === 'open')?.id ?? null,
      runs: mineRuns.map((r) => ({ id: r.id, n: r.n, state: r.state, win: r.score?.win ?? 0, points: r.score?.points ?? 0, closedAt: r.closedAt ?? null })),
      payout: c.payouts.find((p) => p.entrantId === e.id) ? (({ place, unit, amount, wallet, walletConfirmed, status, test }) => ({ place, wallet, walletConfirmed, status, test, ...(c.prizes.approved ? { unit, amount } : {}) }))(c.payouts.find((p) => p.entrantId === e.id)) : null,
    } : null,
    winners: c.review.confirmedAt ? c.payouts.map(({ place, name, unit, amount, status, test }) => ({ place, name, status, test, ...(c.prizes.approved ? { unit, amount } : {}) })) : null,
    live,
  };
}

export function adminView(c, now) {
  return {
    ...publicView(c, { token: null, now }),
    prizes: prizesOut(c), // organizers see the test prize settings
    board: (c.frozen ?? standings(c)).map((r) => ({ ...r, dq: c.review.dq[r.id] ?? null })),
    disqualified: Object.entries(c.review.dq).map(([id, d]) => ({ id, name: c.entrants.find((e) => e.id === id)?.name, ...d })),
    runs: c.runs.map(({ id, entrantId, n, state, issuedAt, closedAt, score }) => ({ id, entrantId, name: c.entrants.find((e) => e.id === entrantId)?.name, n, state, issuedAt, closedAt, win: score?.win ?? 0, points: score?.points ?? 0, flags: score?.flags ?? [], errors: score?.errors ?? [], review: c.review.flags[id] ?? null })),
    payouts: c.payouts, review: { confirmedAt: c.review.confirmedAt, notes: c.review.notes }, prizesConfig: c.prizes,
  };
}
