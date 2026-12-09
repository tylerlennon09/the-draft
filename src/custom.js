// Add a coin by contract address (CA). A Solana mint is looked up on DEX Screener's fixed tokens endpoint, shown to
// the player as a review card, and on confirm goes into one room's private board, frozen with the rest before the
// first pick. The global board never changes. No wallet connection, no trading.
//
//   identity : the exact mint (base58, 32 bytes). EVM addresses and anything else are refused before any request.
//   pair     : DEX Screener pairs where this mint is the base token on Solana; the deepest by USD liquidity wins.
//   cap      : DEX Screener's marketCap for that pair. Missing = unknown (null), never 0, and FDV is never used.
//   art      : the pair's image, only from the board's allowlisted hosts, checked and cached like board art.
//   cache    : a reviewed coin stays usable for 2 h; lookups are cached 10 min, misses 1 min.
import { isMint } from './board/solana.js';
import { makeHttp } from './board/sources.js';
import { money } from './board/board.js';

export const CUSTOM_LIMIT = 2;
export const DS_TOKENS = 'https://api.dexscreener.com/tokens/v1/solana/';
const LOOKUP_TTL = 10 * 60_000, REVIEW_TTL = 2 * 3600_000, MISS_TTL = 60_000;
const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>"'`]/g, '').trim().slice(0, max);
const BLOCK = /(nigg|fag|retard|rape|nazi|hitler|porn|cum\b|dick|cock|pussy|tits|whore|slut)/i;

export class CustomError extends Error { constructor(status, code, message) { super(message); this.name = 'CustomError'; this.status = status; this.code = code; } }
const fail = (s, c, m) => { throw new CustomError(s, c, m); };

/** What kind of address was pasted. */
export function classifyAddress(raw) {
  const a = String(raw ?? '').trim();
  if (!a) return { kind: 'empty', address: a };
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return { kind: 'evm', address: a };
  if (isMint(a)) return { kind: 'solana', address: a };
  return { kind: 'invalid', address: a };
}

/** Pure: choose the pair for this mint, or explain why there is none. */
export function pickPair(pairs, mint) {
  const list = Array.isArray(pairs) ? pairs : [];
  const sol = list.filter((p) => p?.chainId === 'solana' && p?.baseToken?.address === mint);
  if (!sol.length) {
    if (list.some((p) => p?.chainId && p.chainId !== 'solana')) return { error: 'wrong_chain' };
    if (list.some((p) => p?.quoteToken?.address === mint)) return { error: 'quote_only' };
    return { error: 'no_pairs' };
  }
  return { pair: [...sol].sort((a, b) => (Number(b.liquidity?.usd) || 0) - (Number(a.liquidity?.usd) || 0))[0] };
}

/** Pure: the review card for a pair. Cap is DEX Screener's market cap or unknown; FDV is never used. */
export function reviewFrom(pair, mint, at) {
  const cap = Number(pair.marketCap), price = Number(pair.priceUsd), liq = Number(pair.liquidity?.usd);
  const ticker = cleanText(pair.baseToken?.symbol, 12).replace(/^\$/, '') || mint.slice(0, 4).toUpperCase();
  const name = cleanText(pair.baseToken?.name, 40) || ticker;
  return {
    mint, ticker, name, flagged: BLOCK.test(ticker) || BLOCK.test(name),
    capUsd: Number.isFinite(cap) && cap > 0 ? cap : null,
    capText: Number.isFinite(cap) && cap > 0 ? money(cap) : null,
    capSource: Number.isFinite(cap) && cap > 0 ? 'DEX Screener market cap' : null,
    priceUsd: Number.isFinite(price) && price > 0 ? price : null, liquidityUsd: Number.isFinite(liq) ? liq : null,
    pairAddress: cleanText(pair.pairAddress, 64), dex: cleanText(pair.dexId, 24), quote: cleanText(pair.quoteToken?.symbol, 12),
    url: /^https:\/\/dexscreener\.com\//.test(pair.url ?? '') ? pair.url : `https://dexscreener.com/solana/${encodeURIComponent(cleanText(pair.pairAddress, 64))}`,
    image: typeof pair.info?.imageUrl === 'string' ? pair.info.imageUrl : null,
    quotedAt: new Date(at).toISOString(), source: 'DEX Screener', chain: 'solana',
  };
}

/** The board row a reviewed coin wears in a room's pool (same fields as src/frozen-board.json). */
export function boardRow(r) {
  return {
    mint: r.mint, name: r.name, ticker: r.ticker, phase: 'custom', custom: true,
    marketCapUsd: r.capUsd == null ? null : String(Math.round(r.capUsd)), fdvUsd: null, priceUsd: r.priceUsd == null ? null : String(r.priceUsd),
    liquidityUsd: r.liquidityUsd == null ? null : String(Math.round(r.liquidityUsd)), supply: null,
    capText: r.capText, priceText: r.priceUsd == null ? null : money(r.priceUsd), liquidityText: r.liquidityUsd == null ? null : money(r.liquidityUsd), change24hText: null,
    ageAtQuote: null, quotedAt: r.quotedAt, quoteSource: r.capSource ? 'DEX Screener market cap' : 'DEX Screener (no market cap)', pairAddress: r.pairAddress, dex: r.dex,
    art: r.art ?? null, artSha256: r.artSha256 ?? null,
    originProof: { method: 'custom-ca', note: 'Added by contract address for this room. Pump origin not checked.' },
    links: { dexscreener: r.url, solscan: `https://solscan.io/token/${r.mint}` },
  };
}

const MESSAGES = {
  empty: 'Paste a Solana token mint address.',
  evm: 'That is an EVM (0x…) address. Only Solana token mints work here.',
  invalid: 'That is not a Solana mint address. Check for missing or extra characters.',
  wrong_chain: 'DEX Screener lists that address on another chain, not Solana.',
  quote_only: 'That mint only shows up as the quote side of pairs (like SOL or USDC). Pick a coin, not a base currency.',
  no_pairs: 'DEX Screener has no Solana pairs for that mint yet.',
  rate_limited: 'DEX Screener is busy right now. Try again in a minute.',
  source_down: 'DEX Screener did not answer. Try again, or start the draft without it.',
  blocked: 'That coin\'s name is not allowed on the board.',
};

export function createCustomService({ http = makeHttp({ gapMs: 300, timeoutMs: 8000 }), storeArt = async () => null, now = Date.now, onBoard = () => false, hidden = new Set() } = {}) {
  const cache = new Map(); // mint -> { at, review } | { at, error }
  async function lookup(raw) {
    const a = classifyAddress(raw);
    if (a.kind !== 'solana') fail(400, a.kind, MESSAGES[a.kind]);
    const mint = a.address, t = now(), hit = cache.get(mint);
    if (hidden.has(mint)) fail(404, 'hidden', 'This coin is not available in Bag Breach.');
    if (hit?.review && t - hit.at < LOOKUP_TTL) return { ...hit.review, onBoard: onBoard(mint), cached: true };
    if (hit?.error && t - hit.at < MISS_TTL) fail(hit.status, hit.error, MESSAGES[hit.error]);
    let pairs;
    try { pairs = await http.json(DS_TOKENS + mint); }
    catch (e) { const limited = /HTTP 429/.test(String(e.message)); fail(limited ? 429 : 502, limited ? 'rate_limited' : 'source_down', MESSAGES[limited ? 'rate_limited' : 'source_down']); }
    const { pair, error } = pickPair(pairs, mint);
    if (error) { cache.set(mint, { at: t, error, status: 404 }); fail(404, error, MESSAGES[error]); }
    const review = reviewFrom(pair, mint, t);
    if (review.flagged) { cache.set(mint, { at: t, error: 'blocked', status: 422 }); fail(422, 'blocked', MESSAGES.blocked); }
    try { const art = review.image ? await storeArt(review.image) : null; if (art) Object.assign(review, art); } catch { /* art is optional for a custom coin */ }
    delete review.image;
    cache.set(mint, { at: t, review });
    return { ...review, onBoard: onBoard(mint) };
  }
  /** A coin the player reviewed recently, for adding to a room. Never fetches: room creation never waits on DEX Screener. */
  function reviewed(mint) { const hit = cache.get(mint); return hit?.review && now() - hit.at < REVIEW_TTL ? hit.review : null; }
  return { lookup, reviewed, MESSAGES };
}
