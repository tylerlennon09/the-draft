// Turn selectable catalog coins into frozen room cards.
// Market values (price, cap, liquidity) are copied as observed and shown as information only.
// Gameplay traits are NOT derived from price: Phase 1 lends each live coin one of the 16 preview
// archetypes by its position in the pool, so the existing draft and Attention Wars keep working.
// Phase 2 replaces this with the role mapping the redesign calls for.
import { BASE_POOL } from '../pool.js';

export function usd(v) {
  if (v == null || v === '') return null;
  const n = Number(v); if (!Number.isFinite(n)) return null;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  // tiny prices: keep significant digits, never round to $0.00
  return `$${n.toPrecision(3).replace(/(\.\d*?)0+(e|$)/, '$1$2')}`;
}
export function ageText(ms) {
  if (ms == null || !Number.isFinite(ms)) return 'unknown';
  const m = Math.max(0, Math.floor(ms / 60000));
  return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d`;
}
const hue = (mint) => { let h = 0; for (const c of mint) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };

/** Build frozen game cards for one room from buildRoomPool() rows. Deterministic for the same rows and time. */
export function toRoomCards(roomId, coins, { at = new Date() } = {}) {
  return coins.map((c, i) => {
    const tpl = BASE_POOL[i % BASE_POOL.length];
    const h = hue(c.mint);
    const capType = c.market_cap_usd != null ? 'market_cap' : c.fdv_usd != null ? 'fdv' : 'none';
    const ticker = (c.symbol || c.name || 'COIN').replace(/^\$/, '').slice(0, 12).toUpperCase();
    const launchedMs = c.launched_at ? at - new Date(c.launched_at) : null;
    // A graduate seen only at migration has no proven launch time: its age is time since graduation, and says so.
    const ageBasis = launchedMs != null ? 'launch' : c.migrated_at ? 'graduation' : null;
    const ageMs = launchedMs ?? (c.migrated_at ? at - new Date(c.migrated_at) : null);
    return {
      id: `c${c.mint}`, name: (c.name || ticker).slice(0, 40), ticker, source: 'pump-live', role: tpl.role, hype: tpl.hype, rank: i + 1,
      glyph: '🪙', colors: [`hsl(${h} 70% 60%)`, `hsl(${(h + 40) % 360} 60% 30%)`], homeTurf: tpl.homeTurf, ability: tpl.ability,
      lore: `Live Pump.fun coin. Gameplay traits are on loan from the ${tpl.ticker} preview archetype and do not come from price.`,
      // Old fields kept so existing screens still render; holders are never invented.
      stats: { cap: usd(capType === 'fdv' ? c.fdv_usd : c.market_cap_usd) ?? 'n/a', holders: null, age: ageBasis === 'graduation' ? `${ageText(ageMs)} since graduation` : ageText(ageMs), change: c.change_h24_pct != null ? `${Number(c.change_h24_pct) > 0 ? '+' : ''}${Number(c.change_h24_pct).toFixed(1)}%` : 'n/a' },
      live: {
        mint: c.mint, chain: 'solana', phase: c.phase, launchedAt: c.launched_at, migratedAt: c.migrated_at ?? null,
        originSignature: c.origin_signature, migrationSignature: c.migration_signature ?? null,
        priceUsd: c.price_usd, marketCapUsd: c.market_cap_usd, fdvUsd: c.fdv_usd, capType, supply: c.supply ?? null, liquidityUsd: c.liquidity_usd,
        volumeH24Usd: c.volume_h24_usd, changeH24Pct: c.change_h24_pct, quoteSource: c.quote_source, ageBasis,
        quotedAt: c.quoted_at instanceof Date ? c.quoted_at.toISOString() : c.quoted_at, pairAddress: c.pair_address, dexId: c.dex_id, quoteSymbol: c.quote_symbol, poolSwitches: Number(c.pool_switches ?? 0),
        artSha256: c.art_status === 'cached' ? c.art_sha256 : null, artOrigin: c.art_status === 'cached' ? c.art_origin : null, artStatus: c.art_status ?? 'pending',
        links: {
          dex: c.quote_url ?? `https://dexscreener.com/solana/${c.pair_address}`,
          pump: `https://pump.fun/coin/${c.mint}`,
          solscan: `https://solscan.io/token/${c.mint}`,
          origin: c.origin_signature ? `https://solscan.io/tx/${c.origin_signature}` : c.migration_signature ? `https://solscan.io/tx/${c.migration_signature}` : null,
        },
        frozenAt: at.toISOString(),
      },
    };
  });
}
