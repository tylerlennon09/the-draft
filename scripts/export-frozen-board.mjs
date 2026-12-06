// Export a frozen board from a catalog database: board-eligible, origin-verified Pump.fun coins with cached art,
// re-quoted just before export, written as one JSON file plus the art files. For a static preview build that
// has no database. Usage: node scripts/export-frozen-board.mjs <pgDataDir> <outDir> [cards=16]
// Look at every exported image before publishing: coin art is user-supplied. Leave out real-person likenesses,
// sexual or gross-out art, copied published artwork and coins named after real companies via EXCLUDE_TICKERS,
// then delete the dropped coins' files from <outDir>/public/art. Each run re-quotes, so the lineup can shift.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const [pgDir, outDir, nArg] = process.argv.slice(2);
const N = Number(nArg || 16);
const PORT = 54331;
const pg = new EmbeddedPostgres({ databaseDir: resolve(pgDir), user: 'postgres', password: 'soak', port: PORT, persistent: true, onLog: () => {}, onError: () => {} });
await pg.start();
const url = `postgres://postgres:soak@127.0.0.1:${PORT}/catalog`;
const { openDb } = await import('../src/catalog/db.js');
const { refreshQuotes, refreshArt, eligibleCoins, artBlob, CFG } = await import('../src/catalog/catalog.js');
const { dexProvider } = await import('../src/catalog/dex.js');
const { usd, ageText } = await import('../src/catalog/cards.js');
const db = await openDb({ url });
try {
  const now = new Date();
  const q = await refreshQuotes(db, dexProvider(), { now });
  console.error(`re-quoted ${q.quoted}/${q.asked} (${q.errors.length} errors)`);
  const a = await refreshArt(db, { now, limit: 80, perHour: 10_000 });
  console.error(`art pass: ${JSON.stringify(a)}`);
  // EXCLUDE_TICKERS: comma-separated tickers left off by hand (for example a coin named after a real company).
  const exclude = new Set((process.env.EXCLUDE_TICKERS || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean));
  const elig = (await eligibleCoins(db, { now, windowMs: CFG.maxWindowMs })).filter((c) => c.art_status === 'cached' && !exclude.has(String(c.symbol ?? '').toLowerCase()));
  // Graduates first (a quarter at least), then curve coins, both by cap.
  const grads = elig.filter((c) => c.phase === 'graduated'), curve = elig.filter((c) => c.phase !== 'graduated');
  const nG = Math.min(grads.length, Math.max(Math.floor(N / 4), N - curve.length));
  const picked = [...grads.slice(0, nG), ...curve.slice(0, N - nG)];
  if (picked.length < N) throw new Error(`only ${picked.length} eligible coins with art`);
  mkdirSync(join(outDir, 'public', 'art'), { recursive: true });
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  const cards = [];
  for (const c of picked) {
    const blob = await artBlob(db, c.art_sha256);
    const file = `${c.art_sha256.slice(0, 16)}.${ext[blob.content_type]}`;
    writeFileSync(join(outDir, 'public', 'art', file), Buffer.from(blob.data));
    const quotedAt = new Date(c.quoted_at);
    const ageMs = c.launched_at ? quotedAt - new Date(c.launched_at) : quotedAt - new Date(c.migrated_at);
    cards.push({
      mint: c.mint, name: c.name, ticker: (c.symbol || c.name).replace(/^\$/, '').slice(0, 12).toUpperCase(), phase: c.phase,
      launchedAt: c.launched_at, migratedAt: c.migrated_at, ageAtQuote: c.launched_at ? ageText(ageMs) : `${ageText(ageMs)} since graduation`,
      priceUsd: c.price_usd, marketCapUsd: c.market_cap_usd, fdvUsd: c.fdv_usd, liquidityUsd: c.liquidity_usd, change24hPct: c.change_h24_pct,
      capText: usd(c.market_cap_usd ?? c.fdv_usd), liquidityText: usd(c.liquidity_usd), priceText: usd(c.price_usd),
      change24hText: c.change_h24_pct != null ? `${Number(c.change_h24_pct) > 0 ? '+' : ''}${Number(c.change_h24_pct).toFixed(1)}%` : 'n/a',
      quotedAt: quotedAt.toISOString(), quoteSource: 'DEX Screener', pairAddress: c.pair_address, dex: c.dex_id, supply: c.supply,
      art: `/art/${file}`, artSha256: c.art_sha256, artOrigin: c.art_origin,
      links: { dex: c.quote_url ?? `https://dexscreener.com/solana/${c.pair_address}`, pump: `https://pump.fun/coin/${c.mint}`, origin: c.origin_signature ? `https://solscan.io/tx/${c.origin_signature}` : `https://solscan.io/tx/${c.migration_signature}` },
      originProof: c.origin_signature ? 'create tx' : 'migration tx',
    });
  }
  const times = cards.map((c) => c.quotedAt).sort();
  const board = { version: 'dn-frozen-pump-v1', exportedAt: now.toISOString(), pricesFrom: times[0], pricesTo: times.at(-1),
    note: 'Real Pump.fun coins, origin verified on Solana, frozen at export. Prices are as of the time shown and never update.', cards };
  writeFileSync(join(outDir, 'src', 'frozen-board.json'), JSON.stringify(board, null, 2) + '\n');
  for (const c of cards) console.log(c.phase.padEnd(10), c.ticker.padEnd(12), c.capText.padEnd(8), 'liq', String(c.liquidityText).padEnd(8), c.ageAtQuote.padEnd(22), c.quotedAt, c.art);
} finally { await db.close(); await pg.stop(); }
