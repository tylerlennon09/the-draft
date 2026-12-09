// HTTP routes for the 24-hour PvE leaderboard. State lives in src/contest.js; this file loads and saves it,
// limits entries per address, and guards the organizer routes with CONTEST_ADMIN_KEY (unset = no organizer routes).
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, openSync, writeSync, fsyncSync, closeSync } from 'node:fs';
import { payoutConfig, payoutEngine } from './payouts/engine.js';
import { LIMITS } from './verify.js';
import { join } from 'node:path';
import { timingSafeEqual, createHash } from 'node:crypto';
import * as C from './contest.js';
import { freezePool } from './pool.js';
import { seedTestEntrants } from './contest-testdata.js';

const ENTRIES_PER_IP_PER_DAY = 3;

export function contestApi({ dataDir, frozenBoard, now, env = process.env, rpc }) {
  const file = join(dataDir, 'contest.json');
  const preview = env.CONTEST_PREVIEW === '1';
  const cfg = C.contestConfig(env, now());
  let c = null;
  if (existsSync(file)) {
    let saved = null; try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch {}
    if (saved?.id === cfg.id && saved.rulesVersion === cfg.rulesVersion) c = saved;
    // a saved event that does not match the settings (CONTEST_START or the rules changed) is never overwritten: it is
    // kept beside, with its entries, runs and payout ledger, before a new event is started
    else if (saved?.entrants?.length || saved?.payouts?.length) { renameSync(file, join(dataDir, `contest-archive-${String(saved.id).replace(/[^\w-]/g, '')}-${Date.now()}.json`)); console.error(`[contest] saved event ${saved.id} does not match the settings (${cfg.id}); archived it`); }
  }
  // the challenge lineups come from the saved frozen board, so every run in the event plays the same coins
  c ??= C.newContest(cfg, freezePool(cfg.id, cfg.startsAt, frozenBoard));
  // prize settings follow the environment until winners are confirmed
  if (!c.review.confirmedAt) c.prizes = cfg.prizes;
  c.scheduled = cfg.scheduled;
  // written to a temporary file and renamed over the old one, so a crash mid-write never leaves half a file: a restart
  // picks up entries, runs, review decisions, the audit log and payout records exactly as last saved
  // flushed to disk before the rename: the payout sender relies on a save having reached the disk before it
  // broadcasts a transfer
  const save = () => {
    if (!cfg.scheduled) return;
    mkdirSync(dataDir, { recursive: true }); const tmp = `${file}.tmp`;
    const fd = openSync(tmp, 'w'); try { writeSync(fd, JSON.stringify(c)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, file);
    try { const d = openSync(dataDir, 'r'); try { fsyncSync(d); } finally { closeSync(d); } } catch {} // a folder sync is not supported on Windows
  };
  // automatic payouts (src/payouts/engine.js): off unless PAYOUT_MODE=auto with a dedicated prize wallet
  const payCfg = payoutConfig(env);
  const pay = payoutEngine({ cfg: payCfg, rpc, save, now, crash: testCrash(payCfg, dataDir, env) });
  let payAt = 0;
  // what the public rules say about sending: automatic only once this server can actually send
  const payMode = () => (pay.sending() ? "auto" : "manual");
  // each scored run's input log is kept beside the event, so any result can be replayed again during review
  const runsDir = join(dataDir, 'contest-runs');
  const keepLog = (runId, log) => { try { mkdirSync(runsDir, { recursive: true }); writeFileSync(join(runsDir, `${String(runId).replace(/[^\w-]/g, '')}.json`), JSON.stringify(log)); } catch {} };
  const LOG_BYTES = LIMITS.frames * 60 + LIMITS.events * 80 + 4096;
  const entries = new Map(); // ip hash -> timestamps
  const adminKey = env.CONTEST_ADMIN_KEY || '';
  const isAdmin = (req) => {
    if (!adminKey) return false;
    const got = Buffer.from(String(req.headers['x-admin-key'] ?? '')), want = Buffer.from(adminKey);
    return got.length === want.length && timingSafeEqual(got, want);
  };

  return {
    get state() { return c; },
    tick() {
      const t = now(); if (C.freeze(c, t) | C.expireRuns(c, t)) save();
      if (t - payAt >= 3000) { payAt = t; pay.step(c).catch(() => {}); }
    },
    payouts: pay,
    status: () => C.statusOf(c, now()),
    // for /healthz: no addresses or keys, only whether payouts are on, on which cluster, and whether this server can send
    payoutStatus: () => ({ mode: payCfg.mode, cluster: payCfg.cluster || null, sending: pay.sending(), problems: payCfg.problems.length }),
    async handle(req, res, url, { send, body, ip }) {
      const parts = url.pathname.split('/').filter(Boolean).slice(2); // after api/contest
      const t = now();
      C.expireRuns(c, t); if (C.freeze(c, t)) save();
      const token = url.searchParams.get('token') || undefined;
      if (req.method === 'GET' && !parts.length) return send(res, 200, { ...C.publicView(c, { token, now: t }), preview, payouts: payMode() });
      if (req.method === 'GET' && parts[0] === 'runs' && parts[1]) {
        const { r } = C.runFor(c, { token, runId: parts[1] });
        return send(res, 200, { run: { id: r.id, n: r.n, of: c.attempts, state: r.state, seed: r.seed, rulesVersion: r.rulesVersion, issuedAt: r.issuedAt, expiresAt: r.expiresAt, score: r.score }, lineups: c.lineups, names: ['You', 'Bot 1'], contest: { id: c.id, name: c.name, endsAt: c.endsAt, verification: c.verification, practice: !c.prizes.approved } });
      }
      if (parts[0] === 'admin') return admin(req, res, parts.slice(1), { send, body, t });
      if (req.method !== 'POST') return send(res, 405, { error: 'method' });
      const finishing = parts[0] === 'runs' && parts[2] === 'finish';
      const b = await body(req, finishing ? LOG_BYTES : undefined);
      if (parts[0] === 'enter') {
        const key = createHash('sha256').update(ip).digest('hex').slice(0, 16), day = 86_400_000;
        const recent = (entries.get(key) ?? []).filter((x) => t - x < day);
        if (recent.length >= ENTRIES_PER_IP_PER_DAY && !preview) return send(res, 429, { error: 'too_many', message: 'Too many entries from this connection today.' });
        const e = C.enter(c, { name: b.name, now: t }); recent.push(t); entries.set(key, recent); save();
        return send(res, 201, { token: e.token, view: ({ ...C.publicView(c, { token: e.token, now: t }), preview, payouts: payMode() }) });
      }
      if (parts[0] === 'name') { C.rename(c, { token: b.token, name: b.name }); save(); return send(res, 200, ({ ...C.publicView(c, { token: b.token, now: t }), preview, payouts: payMode() })); }
      if (parts[0] === 'runs' && !parts[1]) { const r = C.startRun(c, { token: b.token, now: t }); save(); return send(res, 201, { runId: r.id, n: r.n, of: c.attempts }); }
      if (parts[0] === 'runs' && parts[2] === 'finish') {
        const r = C.finishRun(c, { token: b.token, runId: parts[1], log: b.log, report: b.report, now: t });
        if (r.verified) keepLog(r.id, b.log);
        save();
        return send(res, 200, { run: { id: r.id, n: r.n, state: r.state, score: r.score, verified: !!r.verified }, view: ({ ...C.publicView(c, { token: b.token, now: t }), preview, payouts: payMode() }) });
      }
      if (parts[0] === 'wallet') { C.submitWallet(c, { token: b.token, address: b.address, now: t }); save(); return send(res, 200, ({ ...C.publicView(c, { token: b.token, now: t }), preview, payouts: payMode() })); }
      return send(res, 404, { error: 'not_found' });
    },
  };

  async function admin(req, res, parts, { send, body, t }) {
    if (!isAdmin(req)) return send(res, adminKey ? 403 : 404, { error: 'forbidden', message: adminKey ? 'Organizer key required.' : 'Organizer review is off on this server.' });
    const view = () => ({ ...C.adminView(c, t), autopay: pay.view(c), preview });
    if (req.method === 'GET') return send(res, 200, view());
    const b = await body(req);
    const act = parts[0];
    if (act === 'flag') C.flagRun(c, { runId: b.runId, reason: b.reason, exclude: !!b.exclude, now: t });
    else if (act === 'clear') C.clearFlag(c, { runId: b.runId, now: t });
    else if (act === 'dq') C.disqualify(c, { entrantId: b.entrantId, reason: b.reason, now: t });
    else if (act === 'reinstate') C.reinstate(c, { entrantId: b.entrantId, now: t });
    else if (act === 'confirm') C.confirmWinners(c, { now: t });
    else if (act === 'confirm-wallet') C.confirmWallet(c, { place: b.place, now: t });
    else if (act === 'payout') { const r = C.recordPayout(c, { place: b.place, tx: b.tx, to: b.to, lamports: b.lamports, now: t }); save(); return send(res, 200, { ...view(), repeated: r.repeated }); }
    else if (act === 'approve-payouts') { await pay.approve(c, { hash: String(b.hash ?? ''), now: t }); pay.step(c).catch(() => {}); return send(res, 200, view()); }
    else if (act === 'pause-payouts') { pay.pause(c, true, t); return send(res, 200, view()); }
    else if (act === 'resume-payouts') { pay.pause(c, false, t); return send(res, 200, view()); }
    else if (act === 'check-payouts') { await pay.probe(c, t); return send(res, 200, view()); }
    else if (act === 'retry-payout') { pay.retry(c, Number(b.place), t); return send(res, 200, view()); }
    else if (preview && act === 'seed') seedTestEntrants(c, t, Math.min(30, Number(b.count) || 12));
    else if (preview && act === 'closeout') C.simulateCloseout(c, t);
    else if (preview && act === 'test-wallet') { const p = c.payouts.find((x) => x.place === b.place); const e = p && c.entrants.find((x) => x.id === p.entrantId); if (!e) return send(res, 404, { error: 'no_payout' }); C.submitWallet(c, { token: e.token, address: C.testWallet(), now: t }); }
    else if (preview && act === 'reset') { c = C.newContest(C.contestConfig(env, t), freezePool(cfg.id, cfg.startsAt, frozenBoard)); }
    else return send(res, 404, { error: 'not_found' });
    save();
    return send(res, 200, view());
  }
}

/**
 * Devnet-only crash and network-loss hooks for testing interrupted payouts end to end:
 *   PAYOUT_TEST_CRASH=after-prepare:2,after-send:4,before-mark-sent:6  exit the process at that point for that place
 *   PAYOUT_TEST_DROP=3                                                  lose every broadcast of place 3's first attempt
 * Each crash happens once (a marker file in the data folder records it). Ignored on any other cluster.
 */
function testCrash(cfg, dataDir, env) {
  if (cfg.cluster !== 'devnet' || !(env.PAYOUT_TEST_CRASH || env.PAYOUT_TEST_DROP)) return () => {};
  const crashes = String(env.PAYOUT_TEST_CRASH ?? '').split(',').filter(Boolean).map((x) => x.split(':'));
  const drops = String(env.PAYOUT_TEST_DROP ?? '').split(',').filter(Boolean).map(Number);
  return (point, p) => {
    if (point === 'drop-send') return drops.includes(p.place) && p.auto.attempts.length === 1 ? 'drop' : undefined;
    if (!crashes.some(([pt, pl]) => pt === point && Number(pl) === p.place)) return;
    const mark = join(dataDir, `test-crash-${point}-${p.place}`);
    if (existsSync(mark)) return;
    writeFileSync(mark, String(Date.now()));
    console.error(`[payout test] simulated crash at ${point} for place ${p.place}`);
    process.exit(75);
  };
}
