// Catalog ingestion worker: `node worker.js`. Needs DATABASE_URL (Postgres) in production.
// Optional: SOLANA_RPC_URL (a keyed provider; stays server-side), RPC_MONTHLY_CREDITS / RPC_BUDGET_SHARE
// (the hourly RPC budget), QUOTES_EVERY_SEC, QUOTE_FRESH_MIN. See docs/CATALOG.md.
import { openDb } from './src/catalog/db.js';
import { startWorker } from './src/catalog/worker.js';
import { rpcClient } from './src/catalog/solana.js';
import { dexProvider } from './src/catalog/dex.js';
import { health } from './src/catalog/catalog.js';

const db = await openDb();
const rpc = rpcClient();
const w = startWorker(db, { rpc, provider: dexProvider(), processName: 'worker' });
console.log(`[worker] catalog db: ${db.kind}; rpc: ${rpc.url}; budget ${w.budgetPerHour} credits/hour`);
const report = setInterval(async () => {
  try {
    const h = await health(db);
    console.log(`[worker] tokens=${h.counts.tokens} verified=${h.counts.verified} eligible24h=${h.counts.eligible24h} creates.pending=${h.chain.creates.pending} migrations.pending=${h.chain.migrations.pending} medianQuoteAge=${h.freshness.medianQuoteAgeSec}s rpcForecast=${h.rpc.monthlyForecast}/mo`);
  } catch (e) { console.log('[worker] health failed', e.message); }
}, 60_000);
const stop = async () => { clearInterval(report); await w.stop(); await db.close(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
