// Frozen Pump.fun board for the preview.
// src/frozen-board.json holds 16 real Pump.fun coins exported from the verified catalog (PR #3): Pump origin
// proven from Solana transactions, art cached from the coin's own image, and price, cap and liquidity from one
// DEX Screener quote each, with that quote's time. Nothing here updates: every room shows the same frozen,
// timestamped values. Gameplay traits (role, Hype, ability, home turf, auto-pick rank) are borrowed from the
// 16 preview archetypes, so draft and match rules are unchanged. Market values never feed strength.
import { readFileSync } from 'node:fs';

export function loadFrozenBoard(env = process.env) {
  if (env.FROZEN_BOARD === '0') return null;
  try {
    const b = JSON.parse(readFileSync(new URL('./frozen-board.json', import.meta.url), 'utf8'));
    return Array.isArray(b?.cards) && b.cards.length >= 16 ? Object.freeze(b) : null;
  } catch { return null; }
}

const hue = (mint) => { let h = 0; for (const ch of mint) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One frozen coin wearing one archetype's gameplay traits. The card id stays the archetype's id. */
export function frozenCard(base, coin) {
  const h = hue(coin.mint);
  const rename = (t) => t.replace(new RegExp(`\\b(${escRe(base.name)}|${escRe(base.ticker)})\\b`, 'gi'), coin.ticker);
  return {
    ...JSON.parse(JSON.stringify(base)),
    name: coin.name, ticker: coin.ticker, source: 'pump-frozen', glyph: '🪙',
    colors: [`hsl(${h} 70% 60%)`, `hsl(${(h + 40) % 360} 60% 30%)`],
    ability: { ...base.ability, text: rename(base.ability.text) },
    lore: `Real Pump.fun coin (${coin.phase === 'graduated' ? 'graduated to a DEX pool' : 'still on the bonding curve'}). Gameplay traits are borrowed from the ${base.name} archetype; price never affects strength.`,
    stats: { cap: coin.capText, holders: null, age: coin.ageAtQuote, change: coin.change24hText, price: coin.priceText, liquidity: coin.liquidityText },
    art: coin.art,
    live: {
      mint: coin.mint, phase: coin.phase, quotedAt: coin.quotedAt, quoteSource: coin.quoteSource, pairAddress: coin.pairAddress, dex: coin.dex,
      priceUsd: coin.priceUsd, marketCapUsd: coin.marketCapUsd, fdvUsd: coin.fdvUsd, liquidityUsd: coin.liquidityUsd, supply: coin.supply,
      artSha256: coin.artSha256, originProof: coin.originProof, links: coin.links,
    },
  };
}

/** The 16 cards for one room: biggest coin wears the earliest auto-pick archetype, and so on down. */
export function frozenCards(bases, board) {
  const byRank = [...bases].sort((x, y) => x.rank - y.rank);
  const coins = [...board.cards].sort((x, y) => Number(y.marketCapUsd ?? y.fdvUsd ?? 0) - Number(x.marketCapUsd ?? x.fdvUsd ?? 0));
  return byRank.map((b, i) => frozenCard(b, coins[i]));
}
