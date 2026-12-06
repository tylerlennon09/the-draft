// The always-on ingestion loops. Runs as its own process (worker.js at the repo root), or inside the web
// server (CATALOG_INLINE=1) when one instance has the headroom. Browsers are never involved.
import { startFeed } from './feed.js';
import { scanHead, scanRanges, resolvePending, expirePending, reconcileGaps } from './chain.js';
import { verifyPending, refreshQuotes, refreshArt, prune, runJob, flushRpcUsage } from './catalog.js';

const num = (k, d) => (process.env[k] == null || process.env[k] === '' ? d : Number(process.env[k]));
export const LOOPS = Object.freeze({
  verifyMs: num('VERIFY_EVERY_SEC', 5) * 1000,
  createsHeadMs: num('CHAIN_CREATES_EVERY_SEC', 30) * 1000,   // ~19 creates/min: a 30 s page holds ~600 of 1000
  migrationsHeadMs: num('CHAIN_MIGRATIONS_EVERY_SEC', 60) * 1000,
  rangesMs: num('CHAIN_RANGES_EVERY_SEC', 30) * 1000,
  resolveMs: num('CHAIN_RESOLVE_EVERY_SEC', 5) * 1000,
  quotesMs: num('QUOTES_EVERY_SEC', 45) * 1000,               // inside the 30-60 s target
  artMs: num('ART_EVERY_SEC', 20) * 1000,
  meterMs: 60_000,
  pruneMs: 3600_000,
});

/**
 * RPC budget: credits per clock hour the worker may spend. Defaults to 80% of a 1M-credit free plan spread
 * evenly over a month (about 1,095 an hour), so a keyed free plan keeps headroom. Head scans always run (cheap,
 * and they are what makes the backlog durable); lookups stop for the hour when the budget is spent, and the
 * signatures stay pending.
 */
export function hourlyBudget(env = process.env) {
  if (env.RPC_CREDITS_PER_HOUR) return Number(env.RPC_CREDITS_PER_HOUR);
  return Math.floor((Number(env.RPC_MONTHLY_CREDITS || 1_000_000) * Number(env.RPC_BUDGET_SHARE || 0.8)) / 730);
}

export function startWorker(db, { rpc, provider, feed = true, log = console.log, WebSocketImpl, processName = 'worker' } = {}) {
  const timers = [];
  const busy = new Set();
  const perHour = hourlyBudget();
  // Paced through the hour (what has accrued so far, plus a 10% burst), so the hour's credits are not spent in
  // its first minutes. Migrations and stream verification get the full allowance; creates found only on chain
  // stop a little earlier, which keeps room for the graduations that matter most to boards.
  const budget = (share = 1) => () => {
    const into = (Date.now() % 3600_000) / 3600_000;
    return (rpc.creditsThisHour?.() ?? 0) < perHour * (into + 0.1) * share;
  };
  // A loop never overlaps itself; a slow upstream just delays its own next run.
  const every = (name, ms, fn) => {
    const run = async () => {
      if (busy.has(name)) return; busy.add(name);
      try { await runJob(db, name, fn); } catch (e) { log(`[worker] ${name} failed: ${e.message}`); } finally { busy.delete(name); }
    };
    timers.push(setInterval(run, ms)); run();
  };
  const stream = feed ? startFeed(db, { log, WebSocketImpl }) : null;
  const chainOn = process.env.CHAIN_POLL !== '0';
  every('verify', LOOPS.verifyMs, () => verifyPending(db, rpc, { limit: 15, budget: budget(1) }));
  if (chainOn) {
    every('chain-head', LOOPS.createsHeadMs, () => scanHead(db, rpc, 'creates'));
    every('chain-head-migrations', LOOPS.migrationsHeadMs, () => scanHead(db, rpc, 'migrations'));
    every('chain-ranges', LOOPS.rangesMs, async () => ({ migrations: await scanRanges(db, rpc, 'migrations'), creates: await scanRanges(db, rpc, 'creates') }));
    every('chain-resolve', LOOPS.resolveMs, async () => {
      const m = await resolvePending(db, rpc, 'migrations', { limit: 20, budget: budget(1) });
      const c = m.stoppedBy === 'rpc error' ? null : await resolvePending(db, rpc, 'creates', { limit: 40, budget: budget(0.95) });
      const expired = { creates: await expirePending(db, 'creates'), migrations: await expirePending(db, 'migrations') };
      const gaps = await reconcileGaps(db);
      return { migrations: m, creates: c, expired, gaps, resolved: m.resolved + (c?.resolved ?? 0), errors: [...m.errors, ...(c?.errors ?? [])] };
    });
  }
  every('quotes', LOOPS.quotesMs, () => refreshQuotes(db, provider));
  every('art', LOOPS.artMs, () => refreshArt(db, { limit: 15 }));
  every('meter', LOOPS.meterMs, () => flushRpcUsage(db, rpc, { process: processName }));
  every('prune', LOOPS.pruneMs, () => prune(db));
  return {
    stream, budgetPerHour: perHour,
    async stop() { for (const t of timers) clearInterval(t); stream?.stop(); await flushRpcUsage(db, rpc, { process: processName }).catch(() => {}); },
  };
}
