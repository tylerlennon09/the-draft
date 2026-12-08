// Network sources for the live draft board. All free, keyless endpoints; one request at a time, spaced out.
//   Discovery : GeckoTerminal pool lists for the pumpswap and pump-fun DEXes plus Solana trending pools.
//   Origin    : Solana RPC getMultipleAccounts on each mint's Pump bonding-curve PDA (owner must be the Pump program).
//   Supply    : the same RPC call on the mint accounts (supply + decimals).
//   Quotes    : DEX Screener /tokens/v1 by exact mint (never by ticker).
//   Art       : the coin's image from an allowlisted host, checked by magic bytes, cached by sha256.
// Nothing here logs a URL that could hold a key (SOLANA_RPC_URL may).
import { createHash } from 'node:crypto';
import { bondingCurveOf, isMint, PUMP_PROGRAM } from './solana.js';

export const UA = 'draft-night-preview/0.1';
const GT = 'https://api.geckoterminal.com/api/v2';
const DS = 'https://api.dexscreener.com/tokens/v1/solana/';
const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

export const DISCOVERY_PATHS = [
  '/networks/solana/dexes/pumpswap/pools?sort=h24_tx_count_desc&include=base_token&page=1',
  '/networks/solana/dexes/pumpswap/pools?sort=h24_tx_count_desc&include=base_token&page=2',
  '/networks/solana/dexes/pumpswap/pools?sort=h24_tx_count_desc&include=base_token&page=3',
  '/networks/solana/dexes/pumpswap/pools?sort=h24_volume_usd_desc&include=base_token&page=1',
  '/networks/solana/dexes/pumpswap/pools?sort=h24_tx_count_desc&include=base_token&page=4',
  '/networks/solana/dexes/pumpswap/pools?sort=h24_tx_count_desc&include=base_token&page=5',
  '/networks/solana/dexes/pumpswap/pools?sort=h24_volume_usd_desc&include=base_token&page=2',
  '/networks/solana/dexes/pumpswap/pools?sort=h24_volume_usd_desc&include=base_token&page=3',
  '/networks/solana/dexes/pump-fun/pools?sort=h24_tx_count_desc&include=base_token&page=1',
  '/networks/solana/trending_pools?include=base_token,dex&page=1',
  '/networks/solana/trending_pools?include=base_token,dex&page=2',
  '/networks/solana/trending_pools?include=base_token,dex&page=3',
];

export const DS_LISTS = ['https://api.dexscreener.com/token-profiles/latest/v1', 'https://api.dexscreener.com/token-boosts/top/v1', 'https://api.dexscreener.com/token-boosts/latest/v1'];

export const ART_HOSTS = new Set(['assets.geckoterminal.com', 'coin-images.coingecko.com', 'cdn.dexscreener.com', 'dd.dexscreener.com', 'pump.mypinata.cloud', 'ipfs.io']);

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

export function makeHttp({ fetchImpl = globalThis.fetch, timeoutMs = 10_000, gapMs = 2_200 } = {}) {
  let last = 0;
  const go = async (url, init = {}) => {
    const gap = last + gapMs - Date.now(); if (gap > 0) await wait(gap); last = Date.now();
    const res = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': UA, accept: 'application/json', ...(init.headers ?? {}) } });
    if (!res.ok) throw new Error(`${new URL(url).host} HTTP ${res.status}`);
    return res;
  };
  return { json: async (url, init) => (await go(url, init)).json(), raw: go };
}

/** Pump-DEX pools from GeckoTerminal: one candidate per base mint, keeping its deepest pool. */
export async function discover(http, paths = DISCOVERY_PATHS) {
  const out = new Map(); let failures = 0;
  for (const path of paths) {
    let j; try { j = await http.json(GT + path); } catch { failures++; continue; }
    const tokens = new Map((j.included ?? []).filter((x) => x.type === 'token').map((t) => [t.id, t.attributes]));
    for (const p of j.data ?? []) {
      const dex = p.relationships?.dex?.data?.id ?? (path.includes('/dexes/pumpswap') ? 'pumpswap' : path.includes('/dexes/pump-fun') ? 'pump-fun' : '');
      if (!/^pump/.test(dex)) continue; // trending lists every DEX; only Pump venues are candidates
      const id = p.relationships?.base_token?.data?.id ?? ''; const mint = id.replace(/^solana_/, '');
      if (!isMint(mint)) continue;
      const t = tokens.get(id) ?? {}; const liq = Number(p.attributes?.reserve_in_usd) || 0;
      const prev = out.get(mint);
      if (!prev || prev.gtLiquidity < liq) out.set(mint, { mint, gtName: t.name, gtSymbol: t.symbol, gtImage: t.image_url && t.image_url !== 'missing.png' ? t.image_url : null, gtLiquidity: liq, dex });
    }
  }
  if (failures === paths.length) throw new Error('discovery: every GeckoTerminal list failed');
  // DEX Screener's latest profiles and top boosts list Solana mints too (no venue): origin is checked on chain anyway.
  for (const url of DS_LISTS) {
    let list; try { list = await http.json(url); } catch { continue; }
    for (const x of Array.isArray(list) ? list : []) {
      if (x?.chainId !== 'solana' || !isMint(x.tokenAddress) || out.has(x.tokenAddress)) continue;
      out.set(x.tokenAddress, { mint: x.tokenAddress, gtName: null, gtSymbol: null, gtImage: null, gtLiquidity: 0, dex: 'listed' });
    }
  }
  return [...out.values()];
}

// The public mainnet endpoint rate-limits shared cloud addresses (Render's free instances get HTTP 429 on every call),
// so a second free, keyless endpoint backs it up. SOLANA_RPC_URL, when set, is tried first.
export const BACKUP_RPC = 'https://solana.publicnode.com';
export const rpcUrls = (env = process.env) => [...new Set([env.SOLANA_RPC_URL, PUBLIC_RPC, BACKUP_RPC].filter(Boolean))];
let rpcPreferred = 0; // the endpoint that answered last is tried first next time

async function rpcOnce(http, url, method, params) {
  const j = await http.json(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (j.error) throw new Error(`${new URL(url).host} rpc ${method}: ${j.error.message ?? 'error'}`);
  return j.result;
}

/** One RPC call, tried on each endpoint in turn. Errors name hosts only, never a URL that could hold a key. */
export async function rpc(http, urls, method, params) {
  const list = Array.isArray(urls) ? urls : [urls], errors = [];
  for (let k = 0; k < list.length; k++) {
    const i = (rpcPreferred + k) % list.length;
    try { const r = await rpcOnce(http, list[i], method, params); rpcPreferred = i; return r; }
    catch (e) { errors.push(String(e?.message ?? e).replace(/https?:\/\/\S+/g, '[rpc]').slice(0, 120)); }
  }
  throw new Error(`every Solana RPC failed: ${errors.join('; ')}`);
}

/**
 * Pump origin and supply for each mint. A mint is Pump-launched iff the account at its bonding-curve PDA is owned
 * by the Pump program. Byte 48 of that account is `complete` (1 once the coin graduated to a DEX pool).
 */
export async function verify(http, mints, rpcUrl = rpcUrls()) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    const curves = chunk.map(bondingCurveOf);
    const bc = await rpc(http, rpcUrl, 'getMultipleAccounts', [curves, { encoding: 'base64', dataSlice: { offset: 0, length: 49 } }]);
    const mi = await rpc(http, rpcUrl, 'getMultipleAccounts', [chunk, { encoding: 'base64', dataSlice: { offset: 36, length: 9 } }]);
    chunk.forEach((mint, k) => {
      const acct = bc?.value?.[k];
      if (acct?.owner !== PUMP_PROGRAM) return;
      const m = mi?.value?.[k]; if (!m?.data?.[0]) return;
      const b = Buffer.from(m.data[0], 'base64'); if (b.length < 9) return;
      const curve = Buffer.from(acct.data[0], 'base64');
      out.set(mint, { mint, bondingCurve: curves[k], graduated: curve[48] === 1, supply: Number(b.readBigUInt64LE(0)) / 10 ** b[8] });
    });
  }
  return out;
}

/** DEX Screener pairs by exact mint, the deepest SOL/USDC-quoted pair per mint. */
export async function quotes(http, mints) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 30) {
    const pairs = await http.json(DS + mints.slice(i, i + 30).join(','));
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const mint = p?.baseToken?.address; if (!mints.includes(mint)) continue;
      if (!['SOL', 'USDC'].includes(p.quoteToken?.symbol)) continue;
      const liq = Number(p.liquidity?.usd) || 0;
      if (!out.has(mint) || (out.get(mint).liquidityUsd ?? 0) < liq) {
        out.set(mint, { mint, name: p.baseToken.name, symbol: p.baseToken.symbol, priceUsd: Number(p.priceUsd) || null, liquidityUsd: liq || null,
          change24h: Number(p.priceChange?.h24), pairAddress: p.pairAddress, dex: p.dexId, pairCreatedAt: p.pairCreatedAt ?? null,
          image: p.info?.imageUrl ?? null, url: p.url ?? null });
      }
    }
  }
  return out;
}

const MAGIC = [['png', [0x89, 0x50, 0x4e, 0x47]], ['jpg', [0xff, 0xd8, 0xff]], ['gif', [0x47, 0x49, 0x46, 0x38]], ['webp', [0x52, 0x49, 0x46, 0x46], 8, [0x57, 0x45, 0x42, 0x50]]];
export function sniffImage(buf) {
  for (const [ext, head, at, tail] of MAGIC) {
    if (head.every((b, i) => buf[i] === b) && (!tail || tail.every((b, i) => buf[at + i] === b))) return ext;
  }
  return null;
}
export function artHostAllowed(raw) {
  try { const u = new URL(raw); return u.protocol === 'https:' && ART_HOSTS.has(u.hostname) && !u.username && !u.port; } catch { return false; }
}

/** Fetch one image: https, allowlisted host, no redirects, 3 MB cap, magic bytes. Returns { sha, ext, bytes } or null. */
export async function fetchArt(http, url, maxBytes = 3 * 1024 * 1024) {
  if (!artHostAllowed(url)) return null;
  const res = await http.raw(url, { headers: { accept: 'image/png,image/jpeg,image/webp,image/gif' } });
  if (Number(res.headers.get('content-length')) > maxBytes) return null;
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0 || bytes.length > maxBytes) return null;
  const ext = sniffImage(bytes); if (!ext) return null;
  return { sha: createHash('sha256').update(bytes).digest('hex'), ext, bytes };
}
