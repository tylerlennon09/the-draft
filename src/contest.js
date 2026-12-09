// Bag Breach 24-hour PvE leaderboard: event state, scored runs, standings, the cutoff freeze, organizer review
// and the payout ledger. Pure state transitions; `now` and the id source are injected so tests can drive it.
//
// Integrity: the server issues every scored run (bound to the event seed, the rules version, the entrant and the
// attempt number), enforces the attempt limit, single use, expiry and the cutoff, and works out each result itself by
// replaying the run's inputs through the shared arena simulation (src/verify.js). What the browser says happened is
// never scored; a disagreement only sends the run to organizer review.
//
// Prizes: a fixed SOL schedule in integer lamports (public/contest-rules.js), always shown. Entry opens only once the
// organizer has scheduled the event and approved the funded pool, the rules and eligibility (CONTEST_START and
// CONTEST_PRIZES_APPROVED=1; a preview server is always a practice event). Payouts are sent by hand outside the app;
// this file records them against the approved amount and the confirmed address.
import { randomBytes, createHash } from 'node:crypto';
import { RULES_VERSION, scoreRun, rankRows, PRIZE_LAMPORTS, PRIZE_POOL_LAMPORTS, solText, prizeRows } from '../public/contest-rules.js';
import { isMint, isSignature, isOnCurve, base58Decode, base58Encode } from './board/solana.js';
import { verifyRun, VerifyError } from './verify.js';
import { arenaRole } from '../public/roles.js';

export class ContestError extends Error { constructor(status, code, message) { super(message); this.name = 'ContestError'; this.status = status; this.code = code; } }
const err = (s, c, m) => { throw new ContestError(s, c, m); };
const tok = (n = 12) => randomBytes(n).toString('base64url');
const cleanName = (n) => String(n ?? '').replace(/[^\p{L}\p{N} _.\-!]/gu, '').trim().slice(0, 18);
const HOUR = 3600_000;
export const RUN_TTL_MS = 30 * 60_000;
export const PLACES = PRIZE_LAMPORTS.length;

/**
 * Event settings from the environment. Preview defaults: a 24-hour window starting at the top of the current UTC hour
 * and 5 scored runs.
 *   CONTEST_START (ISO, UTC)  CONTEST_HOURS (24)  CONTEST_ATTEMPTS (5)
 *   CONTEST_PRIZES_APPROVED=1: the organizer has funded the 2.5 SOL pool and approved the rules and eligibility.
 *   Both are needed to open entry. Approval is ignored in preview (CONTEST_PREVIEW=1), which is always a practice event.
 */
export function contestConfig(env = process.env, now = Date.now()) {
  const start = env.CONTEST_START ? Date.parse(env.CONTEST_START) : Math.floor(now / HOUR) * HOUR;
  const hours = Number(env.CONTEST_HOURS) > 0 ? Number(env.CONTEST_HOURS) : 24;
  const startsAt = Number.isFinite(start) ? start : Math.floor(now / HOUR) * HOUR;
  const id = `pve-${new Date(startsAt).toISOString().slice(0, 13).replace(/[-T:]/g, '')}`;
  return {
    id, name: 'Bag Breach 24-hour challenge', rulesVersion: RULES_VERSION,
    startsAt, endsAt: startsAt + hours * HOUR, attempts: Math.max(1, Math.min(20, Number(env.CONTEST_ATTEMPTS) || 5)),
    seed: createHash('sha256').update(`${id}:${RULES_VERSION}`).digest('hex').slice(0, 16),
    verification: 'replay', // every result comes from the server's replay of the run's inputs
    // an event exists only when the organizer schedules one and approves its funded pool (CONTEST_START and
    // CONTEST_PRIZES_APPROVED=1), or on a preview server. Otherwise the page shows the rules and the prize schedule, says
    // the challenge is not scheduled and keeps entry closed, instead of starting a new event at every restart
    scheduled: env.CONTEST_PREVIEW === '1' || (!!env.CONTEST_START && env.CONTEST_PRIZES_APPROVED === '1'),
    prizes: { places: PLACES, unit: 'sol', lamports: [...PRIZE_LAMPORTS], poolLamports: PRIZE_POOL_LAMPORTS, approved: env.CONTEST_PRIZES_APPROVED === '1' && env.CONTEST_PREVIEW !== '1' },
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
  return { ...config, lineups: challengeLineups(pool), entrants: [], runs: [], frozenAt: null, frozen: null, review: { flags: {}, dq: {}, confirmedAt: null, notes: [] }, payouts: [], audit: [] };
}
/** Every organizer decision and every recorded payout, in order, kept with the event. */
export function audit(c, now, action, detail = {}) { (c.audit ??= []).push({ at: now, action, ...detail }); }

export function statusOf(c, now) {
  if (c.scheduled === false) return 'unscheduled';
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
  if (st === 'unscheduled') err(409, 'not_scheduled', 'The 24-hour challenge is not scheduled yet. Practice any time from Play.');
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
  if (st === 'unscheduled') err(409, 'not_scheduled', 'The 24-hour challenge is not scheduled yet.');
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

/** A short fingerprint of a run's inputs: the same inputs submitted for two runs are flagged for review. */
export const logHash = (log) => createHash('sha256').update(JSON.stringify([log?.frames, log?.events])).digest('hex').slice(0, 24);

/**
 * Submit a finished run: its input log, and the browser's own read of the rounds (compared, never scored). The
 * server replays the log (verify, injectable for tests) and scores the replay. Scored once. A malformed or unfinished
 * log is refused and the run stays open until it expires; a log covering more match time than the run was open is void.
 */
export function finishRun(c, { token, runId, log, report, now, verify = verifyRun }) {
  expireRuns(c, now);
  const { r } = runFor(c, { token, runId });
  if (r.state === 'scored' || r.state === 'flagged') err(409, 'already_scored', 'This run is already scored.');
  if (r.state !== 'open') err(409, 'run_closed', { expired: 'This run expired before it finished, so it scored as a loss.', void: 'This run was not accepted, so it scored as a loss.' }[r.state] ?? 'This run was replaced by a newer one and scored as a loss.');
  if (r.seed !== c.seed || r.rulesVersion !== c.rulesVersion) err(409, 'run_closed', 'This run belongs to an earlier version of the challenge.');
  const elapsedSec = (now - r.issuedAt) / 1000;
  let v;
  try { v = verify({ lineups: c.lineups, seed: r.seed, log, elapsedSec }); }
  catch (e) {
    if (!(e instanceof VerifyError)) throw e;
    if (e.code !== 'too_fast') err(400, e.code, e.message);
    r.closedAt = now; r.state = 'void'; r.score = { win: 0, points: 0, errors: [e.message] };
    audit(c, now, 'void', { runId: r.id, reason: e.message }); return r;
  }
  const s = scoreRun(v.report, { elapsedSec });
  r.closedAt = now; r.verified = true; r.steps = v.steps;
  r.logHash = logHash(log);
  if (!s.ok) { r.state = 'void'; r.score = { win: 0, points: 0, errors: s.errors }; return r; }
  const flags = [...s.flags, ...v.anomalies];
  if (report && Number.isInteger(report.winner) && report.winner !== v.report.winner) flags.push('The browser reported a different winner than the replay.');
  const twin = c.runs.find((x) => x !== r && x.logHash === r.logHash);
  if (twin) flags.push(`Same inputs as run ${twin.id} (entrant ${twin.entrantId}).`);
  r.state = flags.length ? 'flagged' : 'scored';
  r.score = { win: s.win, points: s.points, rounds: s.rounds, flags };
  // a copy of an earlier run's inputs (this entrant's or anyone's) counts for nothing unless the organizer restores it
  if (flags.length) c.review.flags[r.id] = { reason: flags.join(' '), at: now, by: 'auto', ...(twin ? { excluded: true } : {}) };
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
  if (c.frozenAt || c.scheduled === false) return false;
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
  audit(c, now, exclude ? 'exclude' : 'flag', { runId: r.id, reason: c.review.flags[r.id].reason });
  refreeze(c); return r;
}
export function clearFlag(c, { runId, now }) {
  const r = c.runs.find((x) => x.id === runId) ?? err(404, 'no_run', 'No such run.');
  delete c.review.flags[r.id]; if (r.state === 'flagged') r.state = 'scored';
  c.review.notes.push({ at: now, text: `Cleared flag on run ${r.id}` }); audit(c, now, 'clear', { runId: r.id });
  refreeze(c); return r;
}
export function disqualify(c, { entrantId, reason, now }) {
  if (!c.entrants.some((e) => e.id === entrantId)) err(404, 'no_entrant', 'No such entrant.');
  if (c.review.confirmedAt) err(409, 'confirmed', 'Winners are already confirmed.');
  c.review.dq[entrantId] = { reason: String(reason || 'Organizer decision').slice(0, 200), at: now };
  audit(c, now, 'disqualify', { entrantId, reason: c.review.dq[entrantId].reason });
  refreeze(c);
}
export function reinstate(c, { entrantId, now = Date.now() }) {
  if (c.review.confirmedAt) err(409, 'confirmed', 'Winners are already confirmed.');
  delete c.review.dq[entrantId]; audit(c, now, 'reinstate', { entrantId }); refreeze(c);
}
// review decisions re-rank the frozen board from the same runs (no run after the cutoff can enter it)
function refreeze(c) { if (c.frozenAt && !c.review.confirmedAt) c.frozen = standings(c); }

/**
 * Confirm winners from the reviewed frozen standings: the top ten with at least one win, each with the approved
 * amount for the place in integer lamports. Places nobody qualifies for stay unpaid. Opens the payout ledger.
 */
export function confirmWinners(c, { now }) {
  if (!c.frozenAt) err(409, 'not_frozen', 'Standings freeze at the cutoff. Confirm winners after that.');
  if (c.review.confirmedAt) err(409, 'confirmed', 'Winners are already confirmed.');
  const open = Object.entries(c.review.flags).filter(([id, f]) => !f.excluded && c.runs.find((r) => r.id === id)?.state === 'flagged');
  if (open.length) err(409, 'flags_open', `Review ${open.length} flagged run${open.length > 1 ? 's' : ''} first: clear or exclude each one.`);
  c.frozen = standings(c);
  const winners = c.frozen.filter((r) => r.wins > 0).slice(0, PLACES);
  c.review.confirmedAt = now;
  c.payouts = winners.map((w, k) => ({
    place: k + 1, entrantId: w.id, name: w.name, unit: 'sol', lamports: c.prizes.lamports[k],
    wallet: c.entrants.find((e) => e.id === w.id)?.wallet ?? null, walletConfirmed: false, status: 'awaiting_wallet', tx: null, history: [{ at: now, status: 'awaiting_wallet' }],
    // a payout is real only when the prizes were approved and every result was replayed on the server
    test: c.verification !== 'replay' || !c.prizes.approved,
  }));
  for (const p of c.payouts) if (p.wallet) setStatus(p, 'wallet_submitted', now);
  audit(c, now, 'confirm', { places: c.payouts.map((p) => [p.place, p.entrantId, p.lamports]) });
  return c.payouts;
}
export function setStatus(p, status, now, extra = {}) { p.status = status; p.history.push({ at: now, status, ...extra }); }

/** A wallet address a payout can go to: a base58 public key on the ed25519 curve (a program-derived address is not a wallet). */
export function isWallet(a) { return isMint(a) && isOnCurve(base58Decode(a)); }

/** Preview only: a random wallet-shaped test address (on the curve, so it passes the same check as a real one). */
export function testWallet() { for (;;) { const a = base58Encode(randomBytes(32)); if (isWallet(a)) return a; } }

/** A winner submits the Solana address for the award. Entrants never sign or approve anything. */
export function submitWallet(c, { token, address, now }) {
  const e = entrantBy(c, token) ?? err(403, 'not_entered', 'Join the challenge first.');
  const a = String(address ?? '').trim();
  if (!isWallet(a)) err(400, 'bad_address', 'That is not a Solana wallet address. Paste the public address of your wallet.');
  const p = c.payouts.find((x) => x.entrantId === e.id) ?? err(409, 'not_winner', 'Addresses are collected from confirmed winners only.');
  if (p.status === 'sent') err(409, 'sent', 'This award is already sent.');
  if (p.auto) err(409, 'approved', 'This address is approved for payout and can no longer change. Contact the organizer.');
  // one wallet, one place: a second entry by the same person cannot collect twice
  if (c.payouts.some((x) => x !== p && x.wallet === a)) err(409, 'wallet_in_use', 'That address is already given for another place. Each wallet can collect one award.');
  e.wallet = a; p.wallet = a; p.walletConfirmed = false; setStatus(p, 'wallet_submitted', now);
  return p;
}
export function confirmWallet(c, { place, now }) {
  const p = c.payouts.find((x) => x.place === place) ?? err(404, 'no_payout', 'No such place.');
  if (!p.wallet) err(409, 'no_wallet', 'The winner has not sent an address yet.');
  if (p.status === 'sent') return p;
  if (c.payouts.some((x) => x !== p && x.wallet === p.wallet)) err(409, 'wallet_in_use', 'Another place has the same address. Disqualify the duplicate entry first.');
  p.walletConfirmed = true; setStatus(p, 'ready', now); audit(c, now, 'confirm-wallet', { place, wallet: p.wallet }); return p;
}
/**
 * Record a payout the organizer sent by hand. The organizer enters what was sent: the recipient, the amount in
 * lamports and the transaction signature. The recipient must be the confirmed address and the amount exactly the
 * approved amount for the place. Idempotent: the same signature again is a no-op; a signature already used for any
 * place, or a second signature for a sent place, is refused. This never sends anything.
 */
export function recordPayout(c, { place, tx, to, lamports, now }) {
  const p = c.payouts.find((x) => x.place === place) ?? err(404, 'no_payout', 'No such place.');
  const sig = String(tx ?? '').trim();
  if (p.status === 'sent') { if (p.tx === sig) return { payout: p, repeated: true }; err(409, 'already_sent', `Place ${place} is already recorded as sent with another signature.`); }
  // a place approved for automatic payout is recorded only by the sender, from the chain, so it can never be paid twice
  if (p.auto) err(409, 'auto', `Place ${place} is paid automatically. Pause payouts and check the ledger instead of recording it by hand.`);
  if (!p.walletConfirmed) err(409, 'wallet_unconfirmed', 'Confirm the winner\'s address first.');
  if (String(to ?? '').trim() !== p.wallet) err(400, 'wrong_recipient', 'The recipient is not the confirmed address for this place.');
  if (!Number.isSafeInteger(lamports) || lamports !== p.lamports) err(400, 'wrong_amount', `The amount must be exactly ${p.lamports} lamports (${solText(p.lamports)}).`);
  if (!isSignature(sig)) err(400, 'bad_signature', 'That is not a Solana transaction signature.');
  if (c.payouts.some((x) => x !== p && x.tx === sig)) err(409, 'sig_used', 'That signature is already recorded for another place.');
  p.tx = sig; setStatus(p, 'sent', now, { tx: sig, to: p.wallet, lamports });
  audit(c, now, 'payout', { place, tx: sig, to: p.wallet, lamports, test: p.test });
  return { payout: p, repeated: false };
}

// ---------------- what each viewer sees ----------------
export function prizeList(c) {
  return c.prizes.lamports.map((l, k) => ({ place: k + 1, lamports: l, sol: solText(l) }));
}

const prizesOut = (c) => ({ shown: true, list: prizeList(c), rows: prizeRows(c.prizes.lamports).map(({ place, prize, lamports }) => ({ place, prize, lamports })), unit: 'sol', poolLamports: c.prizes.poolLamports, pool: solText(c.prizes.poolLamports), approved: c.prizes.approved });
export function publicView(c, { token, now }) {
  const st = statusOf(c, now);
  const live = st === 'live' || st === 'upcoming';
  const rows = c.frozen ?? standings(c);
  const e = entrantBy(c, token);
  const mineRuns = e ? runsOf(c, e.id) : [];
  const meRow = e ? rows.find((r) => r.id === e.id) : null;
  return {
    id: c.id, name: c.name, status: st, serverNow: now, startsAt: c.startsAt, endsAt: c.endsAt, frozenAt: c.frozenAt, closeoutSimulated: !!c.closeoutSimulated,
    attempts: c.attempts, rulesVersion: c.rulesVersion, seed: c.seed, verification: c.verification, practice: !c.prizes.approved,
    // the SOL schedule is always shown; `approved` says whether this server pays it (never on a preview server)
    prizes: prizesOut(c),
    lineups: c.lineups.map((five) => five.map(({ id, ticker, name, art, role, tier, colors, glyph, live: l }) => ({ id, ticker, name, art, role, tier, colors, glyph, mint: l?.mint ?? null }))),
    board: rows.slice(0, 50).map(({ rank, name, wins, points, best, used, flagged, id }) => ({ rank, name, wins, points, best, used, flagged, me: !!e && id === e.id })),
    entrants: rows.length,
    me: e ? {
      id: e.id, name: e.name, rank: meRow?.rank ?? null, wins: meRow?.wins ?? 0, points: meRow?.points ?? 0, used: mineRuns.length, left: Math.max(0, c.attempts - mineRuns.length),
      open: mineRuns.find((r) => r.state === 'open')?.id ?? null,
      runs: mineRuns.map((r) => ({ id: r.id, n: r.n, state: r.state, win: r.score?.win ?? 0, points: r.score?.points ?? 0, closedAt: r.closedAt ?? null })),
      payout: c.payouts.find((p) => p.entrantId === e.id) ? (({ place, lamports, wallet, walletConfirmed, status, test, tx }) => ({ place, wallet, walletConfirmed, status, test, lamports, sol: solText(lamports), tx }))(c.payouts.find((p) => p.entrantId === e.id)) : null,
    } : null,
    // confirmed winners are public, with each sent payout's transaction signature so anyone can check it on chain
    explorer: c.autopay?.cluster === 'devnet' ? '?cluster=devnet' : '',
    winners: c.review.confirmedAt ? c.payouts.map(({ place, name, lamports, status, test, tx }) => ({ place, name, status, test, lamports, sol: solText(lamports), tx: tx ?? null })) : null,
    live,
  };
}

export function adminView(c, now) {
  return {
    ...publicView(c, { token: null, now }),
    prizes: prizesOut(c), // organizers see the test prize settings
    board: (c.frozen ?? standings(c)).map((r) => ({ ...r, dq: c.review.dq[r.id] ?? null })),
    disqualified: Object.entries(c.review.dq).map(([id, d]) => ({ id, name: c.entrants.find((e) => e.id === id)?.name, ...d })),
    runs: c.runs.map(({ id, entrantId, n, state, issuedAt, closedAt, score, verified, steps, logHash: h }) => ({ id, entrantId, name: c.entrants.find((e) => e.id === entrantId)?.name, n, state, issuedAt, closedAt, verified: !!verified, steps: steps ?? null, logHash: h ?? null, win: score?.win ?? 0, points: score?.points ?? 0, flags: score?.flags ?? [], errors: score?.errors ?? [], review: c.review.flags[id] ?? null })),
    // the signed bytes are left out: the ledger shows each attempt's signature and state
    payouts: c.payouts.map((p) => ({ ...p, sol: solText(p.lamports), auto: p.auto ? { ...p.auto, attempts: p.auto.attempts.map(({ wire, ...a }) => a) } : null })), review: { confirmedAt: c.review.confirmedAt, notes: c.review.notes }, audit: c.audit ?? [], prizesConfig: c.prizes,
  };
}
