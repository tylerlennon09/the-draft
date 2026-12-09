// The live Pump.fun draft board: one shared server-side cache, refreshed on a timer.
//
//   refresh: discover -> Pump origin + supply (RPC) -> quote by mint (DEX Screener) -> filter -> top 16 by cap -> art
//   cache  : the last good board stays in memory and on disk (DATA_DIR/board-live.json) and serves every new draft.
//   failure: the last good board keeps serving, retries back off (1, 2, 4 ... min, capped at the refresh interval);
//            once it is older than the stale window, new drafts get the frozen board, labeled as such.
//
// Market cap = DEX Screener priceUsd of the deepest SOL/USDC pair × on-chain mint supply. A coin whose price or
// supply is unknown has an unknown cap (null, never 0) and does not go on the live board.
// Identity is the mint. Tickers can collide: the board keeps one coin per ticker (the one with deeper liquidity).
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { makeHttp, discover, verify, quotes, fetchArt } from './sources.js';

export const BOARD_SIZE = 16;
export const DEFAULTS = Object.freeze({
  intervalMs: 12 * 60_000,       // BOARD_REFRESH_MIN
  staleMs: 3 * 60 * 60_000,      // BOARD_STALE_MIN: past this, new drafts fall back to the frozen board
  minLiquidityUsd: 10_000,       // BOARD_MIN_LIQUIDITY: thin pools are mostly wash-traded lookalikes
  firstRetryMs: 60_000,
});

const MAJORS = new Set(['SOL', 'WSOL', 'USDC', 'USDT', 'BTC', 'WBTC', 'ETH', 'WETH', 'JUP', 'BONK', 'WIF']);
// Names the board will not show, whatever their cap. Kept short and literal on purpose.
const BLOCK = /(nigg|fag|retard|rape|nazi|hitler|porn|cum\b|dick|cock|pussy|tits|whore|slut)/i;

export const money = (v) => {
  if (v == null || !Number.isFinite(v)) return 'Unknown';
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toPrecision(3)}`;
};
const pct = (v) => (Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(1)}%` : null);
const age = (ms) => { const m = Math.round(ms / 60_000); return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);

/** Mints never shown on the live board or accepted by Add a coin by CA (BOARD_HIDE_MINTS, comma or space separated). */
export const hiddenMints = (env = process.env) => new Set(String(env.BOARD_HIDE_MINTS ?? '').split(/[\s,]+/).filter(Boolean));

/**
 * Pure: turn source results into ranked board rows. Returns { coins, rejected } where coins are sorted by cap,
 * deduped by mint and by ticker, and every coin has a mint, a Pump origin proof, a quote and a known cap.
 */
export function rankCoins({ candidates, verified, quoted, at, minLiquidityUsd = DEFAULTS.minLiquidityUsd, hidden = new Set() }) {
  const rejected = { hidden: 0, notPump: 0, noQuote: 0, unknownCap: 0, thin: 0, name: 0, ticker: 0, noArtSource: 0 };
  const rows = [];
  const seenMint = new Set();
  for (const c of candidates) {
    if (seenMint.has(c.mint)) continue; seenMint.add(c.mint);
    if (hidden.has(c.mint)) { rejected.hidden++; continue; }
    const v = verified.get(c.mint); if (!v) { rejected.notPump++; continue; }
    const q = quoted.get(c.mint); if (!q || !q.priceUsd) { rejected.noQuote++; continue; }
    const cap = Number.isFinite(v.supply) && v.supply > 0 ? q.priceUsd * v.supply : null;
    if (cap == null) { rejected.unknownCap++; continue; }
    if ((q.liquidityUsd ?? 0) < minLiquidityUsd) { rejected.thin++; continue; }
    const ticker = cleanText(q.symbol || c.gtSymbol, 12).replace(/^\$/, ''), name = cleanText(q.name || c.gtName, 40);
    if (!ticker || BLOCK.test(ticker) || BLOCK.test(name) || MAJORS.has(ticker.toUpperCase())) { rejected.name++; continue; }
    const image = q.image || c.gtImage; if (!image) { rejected.noArtSource++; continue; }
    rows.push({
      mint: c.mint, name: name || ticker, ticker, phase: v.graduated ? 'graduated' : 'bonding',
      priceUsd: q.priceUsd, marketCapUsd: cap, liquidityUsd: q.liquidityUsd, supply: v.supply, change24hPct: Number.isFinite(q.change24h) ? q.change24h : null,
      pairAddress: q.pairAddress, dex: q.dex, pairCreatedAt: q.pairCreatedAt, quotedAt: new Date(at).toISOString(), quoteSource: 'dexscreener',
      imageUrl: image, bondingCurve: v.bondingCurve,
    });
  }
  rows.sort((a, b) => b.marketCapUsd - a.marketCapUsd);
  const byTicker = new Map();
  for (const r of rows) {
    const k = r.ticker.toUpperCase(), prev = byTicker.get(k);
    if (!prev) byTicker.set(k, r);
    else { rejected.ticker++; if ((r.liquidityUsd ?? 0) > (prev.liquidityUsd ?? 0)) byTicker.set(k, r); }
  }
  const coins = [...byTicker.values()].sort((a, b) => b.marketCapUsd - a.marketCapUsd);
  return { coins, rejected };
}

/** Pure: the board object (same card fields as src/frozen-board.json) for a list of ranked coins with art. */
export function boardFrom(coins, { at, version = 'dn-live-pump-v1' }) {
  const iso = new Date(at).toISOString();
  return {
    version, mode: 'live', fetchedAt: iso, pricesFrom: iso, pricesTo: iso,
    note: 'Real Pump.fun coins, origin verified on Solana by mint. Market cap is price × on-chain supply at the time shown, frozen for each room at its first pick.',
    capMetric: 'DEX Screener priceUsd (deepest SOL/USDC pair) × on-chain mint supply',
    cards: coins.map((c) => ({
      mint: c.mint, name: c.name, ticker: c.ticker, phase: c.phase,
      ageAtQuote: c.pairCreatedAt ? age(at - c.pairCreatedAt) : null,
      priceUsd: String(c.priceUsd), marketCapUsd: String(Math.round(c.marketCapUsd)), fdvUsd: null, liquidityUsd: String(Math.round(c.liquidityUsd ?? 0)),
      change24hPct: c.change24hPct == null ? null : String(c.change24hPct), supply: c.supply,
      capText: money(c.marketCapUsd), liquidityText: money(c.liquidityUsd), priceText: money(c.priceUsd), change24hText: pct(c.change24hPct),
      quotedAt: c.quotedAt, quoteSource: c.quoteSource, pairAddress: c.pairAddress, dex: c.dex,
      art: c.art, artSha256: c.artSha256,
      originProof: { method: 'pump-bonding-curve-owner', bondingCurve: c.bondingCurve },
      links: { dexscreener: `https://dexscreener.com/solana/${c.pairAddress}`, solscan: `https://solscan.io/token/${c.mint}`, origin: `https://solscan.io/account/${c.bondingCurve}` },
    })),
  };
}

/**
 * The shared board cache. `current()` is what a new draft freezes. `http` and `now` are injectable for tests.
 * status: 'live' (last refresh worked), 'stale' (refresh failing, last good board still inside the stale window),
 * 'fallback' (no good board inside the window: the frozen board, labeled).
 */
export function createBoardService({ dataDir, frozen = null, http = makeHttp(), now = Date.now, log = console.log, env = process.env, ...opt } = {}) {
  const cfg = {
    ...DEFAULTS,
    ...(env.BOARD_REFRESH_MIN ? { intervalMs: Math.max(5, Number(env.BOARD_REFRESH_MIN)) * 60_000 } : {}),
    ...(env.BOARD_STALE_MIN ? { staleMs: Math.max(15, Number(env.BOARD_STALE_MIN)) * 60_000 } : {}),
    ...(env.BOARD_MIN_LIQUIDITY ? { minLiquidityUsd: Number(env.BOARD_MIN_LIQUIDITY) } : {}),
    ...opt,
  };
  const enabled = env.BOARD_LIVE !== '0';
  // coins kept off the live board by mint (BOARD_HIDE_MINTS), e.g. a retired launch of our own token
  const hidden = hiddenMints(env);
  const artDir = dataDir ? join(dataDir, 'board-art') : null;
  const file = dataDir ? join(dataDir, 'board-live.json') : null;
  const s = { good: null, lastAttemptAt: null, lastError: null, fails: 0, timer: null, running: null };
  if (file && existsSync(file)) {
    try { const b = JSON.parse(readFileSync(file, 'utf8')); if (b?.mode === 'live' && b.cards?.length >= BOARD_SIZE && !b.cards.some((c) => hidden.has(c.mint))) s.good = b; } catch { /* ignore a bad cache file */ }
  }

  async function storeArt(url) {
    const a = await fetchArt(http, url); if (!a) return null;
    const name = `${a.sha.slice(0, 16)}.${a.ext}`;
    if (artDir) { mkdirSync(artDir, { recursive: true }); const p = join(artDir, name); if (!existsSync(p)) writeFileSync(p, a.bytes); }
    return { art: `/board-art/${name}`, artSha256: a.sha };
  }

  async function refresh() {
    if (s.running) return s.running;
    s.running = (async () => {
      const t0 = now(); s.lastAttemptAt = t0;
      try {
        const candidates = await discover(http);
        const verified = await verify(http, candidates.map((c) => c.mint));
        const quoted = await quotes(http, [...verified.keys()]);
        const { coins, rejected } = rankCoins({ candidates, verified, quoted, at: t0, minLiquidityUsd: cfg.minLiquidityUsd, hidden });
        const picked = [];
        for (const c of coins) {
          if (picked.length === BOARD_SIZE) break;
          let a = null; try { a = await storeArt(c.imageUrl); } catch { a = null; }
          if (a) picked.push({ ...c, ...a }); else rejected.noArt = (rejected.noArt ?? 0) + 1;
        }
        if (picked.length < BOARD_SIZE) throw new Error(`only ${picked.length} coins passed (${coins.length} ranked of ${candidates.length} found; rejected ${JSON.stringify(rejected)})`);
        s.good = boardFrom(picked, { at: t0 }); s.lastError = null; s.fails = 0;
        if (file) { mkdirSync(dataDir, { recursive: true }); writeFileSync(file + '.tmp', JSON.stringify(s.good)); renameSync(file + '.tmp', file); }
        log(`[board] refreshed: ${picked.length} coins from ${candidates.length} found, ${verified.size} Pump-verified, in ${now() - t0} ms; rejected ${JSON.stringify(rejected)}`);
      } catch (e) {
        s.fails++; s.lastError = String(e?.message ?? e).slice(0, 300);
        log(`[board] refresh failed (${s.fails} in a row): ${s.lastError}`);
      } finally { s.running = null; }
    })();
    return s.running;
  }

  const nextDelay = () => (s.fails ? Math.min(cfg.intervalMs, cfg.firstRetryMs * 2 ** (s.fails - 1)) : cfg.intervalMs);
  function schedule() { s.timer = setTimeout(async () => { await refresh(); schedule(); }, nextDelay()); s.timer.unref?.(); }

  function current() {
    const t = now();
    const fresh = s.good && t - Date.parse(s.good.fetchedAt) <= cfg.staleMs;
    if (enabled && fresh) return { board: s.good, status: s.lastError ? 'stale' : 'live', updatedAt: s.good.fetchedAt, lastAttemptAt: s.lastAttemptAt, lastError: s.lastError };
    return { board: frozen, status: 'fallback', updatedAt: null, lastAttemptAt: s.lastAttemptAt, lastError: enabled ? s.lastError : 'live board disabled (BOARD_LIVE=0)' };
  }

  return {
    current, refresh, cfg, enabled,
    start() { if (!enabled || s.timer) return; const due = s.good ? Math.max(0, Date.parse(s.good.fetchedAt) + cfg.intervalMs - now()) : 0; s.timer = setTimeout(async () => { await refresh(); schedule(); }, due); s.timer.unref?.(); },
    stop() { clearTimeout(s.timer); s.timer = null; },
    artDir,
    // custom coins (src/custom.js) store their art the same way: allowlisted host, magic bytes, sha256 name
    storeArt,
  };
}
