// Catalog ingestion worker: `node worker.js`. Needs DATABASE_URL (Postgres) in production.
// Optional: SOLANA_RPC_URL (a keyed provider for production volume), QUOTES_EVERY_SEC, QUOTE_FRESH_MIN.
import { openDb } from './src/catalog/db.js';
import { startWorker } from './src/catalog/worker.js';
import { rpcClient } from './src/catalog/solana.js';
import { dexProvider } from './src/catalog/dex.js';
import { health } from './src/catalog/catalog.js';

const db = await openDb();
const rpc = rpcClient();
console.log(`[worker] catalog db: ${db.kind}; rpc: ${rpc.url}`);
const w = startWorker(db, { rpc, provider: dexProvider() });
const report = setInterval(async () => {
  try { const h = await health(db); console.log(`[worker] tokens=${h.counts.tokens} verified=${h.counts.verified} selectable=${h.counts.selectable} backlog=${JSON.stringify(h.backlog)} medianQuoteAge=${h.freshness.medianQuoteAgeSec}s`); } catch (e) { console.log('[worker] health failed', e.message); }
}, 60_000);
const stop = async () => { clearInterval(report); w.stop(); await db.close(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
