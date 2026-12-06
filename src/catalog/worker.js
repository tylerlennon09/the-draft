// The always-on ingestion loops. Runs as its own process in production (worker.js at the repo root),
// or inside the web server for local development (CATALOG_INLINE=1). Browsers are never involved.
import { startFeed, pollChainCreates } from './feed.js';
import { verifyPending, refreshQuotes, refreshArt, prune, logRun } from './catalog.js';

export const LOOPS = Object.freeze({
  verifyMs: Number(process.env.VERIFY_EVERY_SEC || 5) * 1000,
  chainMs: Number(process.env.CHAIN_EVERY_SEC || 15) * 1000,      // fill-in from the chain create index
  quotesMs: Number(process.env.QUOTES_EVERY_SEC || 45) * 1000,   // inside the 30-60 s target
  artMs: Number(process.env.ART_EVERY_SEC || 20) * 1000,
  pruneMs: 3600_000,
});

export function startWorker(db, { rpc, provider, feed = true, log = console.log, WebSocketImpl } = {}) {
  const timers = [];
  const busy = new Set();
  // A loop never overlaps itself; a slow upstream just delays its own next run.
  const every = (name, ms, fn) => {
    const run = async () => {
      if (busy.has(name)) return; busy.add(name);
      try { await logRun(db, name, fn); } catch (e) { log(`[worker] ${name} failed: ${e.message}`); } finally { busy.delete(name); }
    };
    timers.push(setInterval(run, ms)); run();
  };
  const stream = feed ? startFeed(db, { rpc, log, WebSocketImpl }) : null;
  every('verify', LOOPS.verifyMs, () => verifyPending(db, rpc, { limit: 15 }));
  if (process.env.CHAIN_POLL !== '0') every('chain', LOOPS.chainMs, () => pollChainCreates(db, rpc));
  every('quotes', LOOPS.quotesMs, () => refreshQuotes(db, provider));
  every('art', LOOPS.artMs, () => refreshArt(db, { limit: 15 }));
  every('prune', LOOPS.pruneMs, () => prune(db));
  return {
    stream,
    stop() { for (const t of timers) clearInterval(t); stream?.stop(); },
  };
}
