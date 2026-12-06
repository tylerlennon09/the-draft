// DEX Screener quotes. Adapted from MemeTeam's normalizeDexPairs (src/lib/discovery.ts), tightened:
// exact base mint, known quote tokens, a deterministic pool choice, separate market cap and FDV,
// exact decimals kept as strings, and a consistency check against Pump's fixed 1B supply.
// Documented route: GET https://api.dexscreener.com/tokens/v1/solana/{up to 30 comma-separated mints}

const BASE = process.env.DEX_BASE_URL || 'https://api.dexscreener.com'; // override only to rehearse an outage
export const QUOTE_TOKENS = new Map([
  ['So11111111111111111111111111111111111111112', 'SOL'],
  ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC'],
  ['Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 'USDT'],
]);
const PUMP_SUPPLY = 1_000_000_000;
export const MIN_LIQUIDITY_USD = Number(process.env.MIN_LIQUIDITY_USD || 1000);

const clean = (v, max = 60) => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim(); // eslint-disable-line no-control-regex
  return s ? s.slice(0, max) : null;
};
/** Keep upstream decimals exact: a finite, non-negative number becomes its string form; anything else is null. */
export const dec = (v) => {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
  return typeof v === 'string' ? v.trim() : String(v);
};
const sgn = (v) => { const n = typeof v === 'string' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? String(v) : null; };

/** Check a quote against the coin's supply (1B unless the chain says otherwise). Returns ok | mismatch | partial and a note. */
export function consistency({ price_usd, market_cap_usd, fdv_usd }, { supply = PUMP_SUPPLY } = {}) {
  const S = Number(supply) > 0 ? Number(supply) : PUMP_SUPPLY; const sTxt = S === PUMP_SUPPLY ? '1B' : `the ${Math.round(S).toLocaleString('en-US')} minted on chain`;
  const p = Number(price_usd), mc = market_cap_usd == null ? null : Number(market_cap_usd), fdv = fdv_usd == null ? null : Number(fdv_usd);
  if (!price_usd || !(p > 0)) return { consistency: 'partial', note: 'no USD price' };
  if (mc == null && fdv == null) return { consistency: 'partial', note: 'no market cap or FDV' };
  const notes = [];
  if (fdv != null) { const supply = fdv / p; if (Math.abs(supply - S) / S > 0.05) notes.push(`FDV implies ${Math.round(supply).toLocaleString('en-US')} tokens, not ${sTxt}`); }
  if (mc != null) {
    const supply = mc / p;
    if (supply > S * 1.05) notes.push(`market cap implies ${Math.round(supply).toLocaleString('en-US')} circulating, above ${sTxt}`);
    if (fdv != null && mc > fdv * 1.01) notes.push('market cap above FDV');
  }
  return notes.length ? { consistency: 'mismatch', note: notes.join('; ') } : { consistency: 'ok', note: mc == null ? 'FDV only' : null };
}

// A pinned pool is only left on purpose: when it is gone from the response, when it is illiquid and a liquid
// pool exists, or when another pool is clearly bigger (both thresholds below). Small liquidity swings between
// two similar pools never flip the price source back and forth.
export const SWITCH_RATIO = Number(process.env.POOL_SWITCH_RATIO || 2);
export const SWITCH_MIN_GAIN_USD = Number(process.env.POOL_SWITCH_MIN_USD || 5000);

/** Pick the pool for one mint. Returns { chosen, switchedFrom, reason } (reason null when the pin holds or is new). */
export function choosePool(cands, pinned, { minLiquidity = MIN_LIQUIDITY_USD } = {}) {
  const liquid = cands.filter((c) => c.liq >= minLiquidity);
  const best = [...(liquid.length ? liquid : cands)].sort((a, b) => b.liq - a.liq || (a.pair < b.pair ? -1 : 1))[0];
  if (!pinned) return { chosen: best, switchedFrom: null, reason: null };
  const pin = cands.find((c) => c.pair === pinned);
  if (!pin) return { chosen: best, switchedFrom: pinned, reason: 'pinned pool missing from the response' };
  if (pin === best) return { chosen: pin, switchedFrom: null, reason: null };
  if (pin.liq < minLiquidity && best.liq >= minLiquidity) return { chosen: best, switchedFrom: pinned, reason: `pinned pool under USD ${minLiquidity} liquidity, another pool has USD ${Math.round(best.liq)}` };
  if (best.liq > pin.liq * SWITCH_RATIO && best.liq - pin.liq > SWITCH_MIN_GAIN_USD) return { chosen: best, switchedFrom: pinned, reason: `another pool has USD ${Math.round(best.liq)} liquidity vs USD ${Math.round(pin.liq)}` };
  return { chosen: pin, switchedFrom: null, reason: null };
}

/**
 * Normalize a /tokens/v1 response for the wanted mints. One quote per mint: exact base mint on Solana, a known
 * quote token, and the pool chosen by choosePool (the pinned pool when one is given and still sound; otherwise
 * liquid pools first, then by liquidity, then by pair address). Art comes only from a pair whose base mint is this mint.
 */
export function normalizeDexPairs(pairs, wanted, { observedAt = new Date().toISOString(), minLiquidity = MIN_LIQUIDITY_USD, pinned = new Map() } = {}) {
  const list = Array.isArray(pairs) ? pairs : Array.isArray(pairs?.pairs) ? pairs.pairs : [];
  const by = new Map();
  for (const p of list) {
    const mint = p?.baseToken?.address;
    if (p?.chainId !== 'solana' || !wanted.has(mint)) continue;
    const quote = QUOTE_TOKENS.get(p?.quoteToken?.address);
    if (!quote) continue;
    const pair = clean(p.pairAddress, 64); if (!pair) continue;
    (by.get(mint) ?? by.set(mint, []).get(mint)).push({ p, quote, pair, liq: Number(dec(p.liquidity?.usd) ?? 0) });
  }
  const out = [];
  for (const [mint, cands] of by) {
    const pick = choosePool(cands, pinned.get(mint) ?? null, { minLiquidity });
    const { p, quote, pair } = pick.chosen;
    const row = {
      mint, source: 'dexscreener', source_url: clean(p.url, 200) ?? `https://dexscreener.com/solana/${pair}`,
      pair_address: pair, dex_id: clean(p.dexId, 30), quote_symbol: quote,
      price_usd: dec(p.priceUsd), market_cap_usd: dec(p.marketCap), fdv_usd: dec(p.fdv), liquidity_usd: dec(p.liquidity?.usd),
      volume_h1_usd: dec(p.volume?.h1), volume_h24_usd: dec(p.volume?.h24), change_h1_pct: sgn(p.priceChange?.h1), change_h24_pct: sgn(p.priceChange?.h24),
      pair_created_at: Number.isFinite(p.pairCreatedAt) ? new Date(p.pairCreatedAt).toISOString() : null,
      name: clean(p.baseToken?.name, 60), symbol: clean(p.baseToken?.symbol, 24),
      image_url: clean(p.info?.imageUrl, 500), observed_at: observedAt, thin: pick.chosen.liq < minLiquidity, candidates: cands.length,
      switched_from: pick.switchedFrom, switch_reason: pick.reason,
    };
    out.push(withConsistency(row, { minLiquidity }));
  }
  return out;
}

/** A quote row with its consistency verdict, checked against the given supply (default 1B). */
export function withConsistency(row, { supply, minLiquidity = MIN_LIQUIDITY_USD } = {}) {
  const c = consistency(row, { supply });
  return { ...row, consistency: c.consistency, consistency_note: [c.note, row.thin ? `thin pool (under $${minLiquidity} liquidity)` : null].filter(Boolean).join('; ') || null };
}

/** Live provider: batches of 30 mints (pinned: Map mint -> pair kept from earlier refreshes), one request each, with a spacing floor to stay well under the documented limit. */
export function dexProvider({ fetchImpl = fetch, gapMs = Number(process.env.DEX_GAP_MS || 400) } = {}) {
  return {
    name: 'dexscreener',
    async quote(mints, { pinned } = {}) {
      const quotes = [], errors = [];
      for (let i = 0; i < mints.length; i += 30) {
        const batch = mints.slice(i, i + 30);
        if (i) await new Promise((r) => setTimeout(r, gapMs));
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
        try {
          const r = await fetchImpl(`${BASE}/tokens/v1/solana/${batch.join(',')}`, { signal: ctl.signal, headers: { accept: 'application/json' }, redirect: 'error' });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const text = await r.text(); if (text.length > 3_000_000) throw new Error('response too large');
          quotes.push(...normalizeDexPairs(JSON.parse(text), new Set(batch), { pinned }));
        } catch (e) { errors.push(`tokens/v1 (${batch.length} mints): ${e.name === 'AbortError' ? 'timeout' : e.message}`); }
        finally { clearTimeout(t); }
      }
      return { quotes, errors };
    },
  };
}
