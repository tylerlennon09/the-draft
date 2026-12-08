// Frozen Pump.fun board, and the card mapping shared with the live board (src/board).
// src/frozen-board.json holds 16 real Pump.fun coins exported from the verified catalog (PR #3): Pump origin
// proven from Solana transactions, art cached from the coin's own image, and price, cap and liquidity from one
// DEX Screener quote each, with that quote's time. Nothing in it updates. It is the labeled fallback when the
// live board is unavailable or stale.
// Gameplay traits (role, Hype, ability, home turf) are borrowed from the 16 preview archetypes; market cap sets
// the tier, which only changes the coin's red-candle attack (public/tiers.js).
import { readFileSync } from 'node:fs';
import { arenaRole } from '../public/roles.js';
import { TIERS, TIER_ORDER, tierAt } from '../public/tiers.js';

export function loadFrozenBoard(env = process.env) {
  if (env.FROZEN_BOARD === '0') return null;
  try {
    const b = JSON.parse(readFileSync(new URL('./frozen-board.json', import.meta.url), 'utf8'));
    return Array.isArray(b?.cards) && b.cards.length >= 16 ? Object.freeze(b) : null;
  } catch { return null; }
}

const hue = (mint) => { let h = 0; for (const ch of mint) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
const mix = (s) => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h; };
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One real coin wearing one archetype's gameplay traits, plus its market-cap tier and red-candle loadout. */
export function frozenCard(base, coin, { tier = 'wick', rank = base.rank, source = 'pump-frozen' } = {}) {
  const h = hue(coin.mint);
  const rename = (t) => t.replace(new RegExp(`\\b(${escRe(base.name)}|${escRe(base.ticker)})\\b`, 'gi'), coin.ticker);
  return {
    ...JSON.parse(JSON.stringify(base)),
    rank, tier, loadout: { ...TIERS[tier].attack },
    name: coin.name, ticker: coin.ticker, source: coin.custom ? 'custom-ca' : source, glyph: '🪙',
    colors: [`hsl(${h} 70% 60%)`, `hsl(${(h + 40) % 360} 60% 30%)`],
    ability: { ...base.ability, text: rename(base.ability.text) },
    lore: coin.custom ? `Added by contract address for this room. ${coin.capText ? `Its DEX Screener market cap sets its tier (${TIERS[tier].name})` : `Its market cap is unknown, so it plays as ${TIERS[tier].name}`}; its role sets how it plays.`
      : `Real Pump.fun coin (${coin.phase === 'graduated' ? 'graduated to a DEX pool' : 'still on the bonding curve'}). Its market cap sets its tier (${TIERS[tier].name}); its role sets how it plays.`,
    stats: { cap: coin.capText, holders: null, age: coin.ageAtQuote, change: coin.change24hText, price: coin.priceText, liquidity: coin.liquidityText },
    art: coin.art,
    live: {
      mint: coin.mint, phase: coin.phase, quotedAt: coin.quotedAt, quoteSource: coin.quoteSource, pairAddress: coin.pairAddress, dex: coin.dex,
      priceUsd: coin.priceUsd, marketCapUsd: coin.marketCapUsd, fdvUsd: coin.fdvUsd, liquidityUsd: coin.liquidityUsd, supply: coin.supply,
      artSha256: coin.artSha256, originProof: coin.originProof, links: coin.links, custom: !!coin.custom,
    },
  };
}

// Arena roles each tier holds on a 16-coin board. Every tier mixes roles, and the low-cap tier carries Runners
// and Anchors a squad needs, so cheap picks have a job. Totals match the 16 archetypes
// (Runner 3, Entry 2, Brawler 4, Anchor 3, Marksman 4).
export const ROLE_SLOTS = Object.freeze({
  sweep: ['Brawler', 'Marksman', 'Entry', 'Runner'],
  flush: ['Brawler', 'Marksman', 'Anchor', 'Runner', 'Entry', 'Brawler'],
  wick: ['Anchor', 'Runner', 'Marksman', 'Brawler', 'Anchor', 'Marksman'],
});

const capOf = (c) => { const v = Number(c.marketCapUsd ?? c.fdvUsd); return c.marketCapUsd == null && c.fdvUsd == null ? -1 : Number.isFinite(v) ? v : -1; };

/**
 * The 16 cards for one room. Coins rank by market cap; the rank sets the tier, a stable mint hash spreads each
 * tier's role slots over its coins, and each coin wears an archetype of that role (bigger coins take earlier
 * archetypes). Card ids stay archetype ids, so draft and match rules are unchanged.
 */
export function frozenCards(bases, board, source = 'pump-frozen') {
  const coins = [...board.cards].sort((x, y) => capOf(y) - capOf(x)).slice(0, 16);
  const byRole = new Map();
  for (const b of [...bases].sort((x, y) => x.rank - y.rank)) {
    const k = arenaRole(b.role).key; if (!byRole.has(k)) byRole.set(k, []); byRole.get(k).push(b);
  }
  const slotted = coins.map((coin, i) => ({ coin, i, tier: tierAt(i) }));
  for (const t of TIER_ORDER) {
    slotted.filter((x) => x.tier === t).sort((a, b) => mix(a.coin.mint) - mix(b.coin.mint)).forEach((x, k) => { x.role = ROLE_SLOTS[t][k]; });
  }
  return slotted.map(({ coin, i, tier, role }) => frozenCard(byRole.get(role).shift(), coin, { tier, rank: i + 1, source }));
}
