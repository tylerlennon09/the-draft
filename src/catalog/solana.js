// Solana helpers: exact-mint validation (from MemeTeam src/lib/mint.ts), a rate-limited RPC client,
// and origin proof read from the Pump program's own instruction on chain. Origin is never inferred
// from a ticker or the "pump" mint suffix.

export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
/** Pump's mint authority. Every Pump create touches it, and ordinary trades do not, so its signature list is a narrow create index. */
export const PUMP_MINT_AUTHORITY = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);

// ---------- base58 / mint (adapted from MemeTeam) ----------
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));
export function base58Decode(s) {
  let n = 0n;
  for (const ch of s) { const v = MAP.get(ch); if (v === undefined) return null; n = n * 58n + BigInt(v); }
  const body = [];
  while (n > 0n) { body.unshift(Number(n & 0xffn)); n >>= 8n; }
  let zeros = 0; while (zeros < s.length && s[zeros] === '1') zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}
export function base58Encode(bytes) {
  let n = 0n; for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = ''; while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = '1' + out; else break; }
  return out;
}
/** A case-sensitive base58 Solana public key that decodes to exactly 32 bytes. */
export function isMint(raw) {
  if (typeof raw !== 'string' || raw.length < 32 || raw.length > 44) return false;
  const b = base58Decode(raw); return !!b && b.length === 32;
}
export const isSignature = (s) => typeof s === 'string' && s.length >= 64 && s.length <= 90 && (base58Decode(s)?.length === 64);

// ---------- Pump create instruction data ----------
/** Decode name / symbol / uri from a Pump create or createV2 instruction (8-byte discriminator, then Borsh strings). */
export function decodeCreateArgs(dataB58) {
  const b = base58Decode(dataB58 ?? ''); if (!b || b.length < 20) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 8; const out = [];
  for (let i = 0; i < 3; i++) {
    if (o + 4 > b.length) return null;
    const len = dv.getUint32(o, true); o += 4;
    if (len > 400 || o + len > b.length) return null;
    out.push(new TextDecoder().decode(b.subarray(o, o + len))); o += len;
  }
  const creator = o + 32 <= b.length ? base58Encode(b.subarray(o, o + 32)) : null;
  return { name: out[0], symbol: out[1], uri: out[2], creator };
}

// ---------- verification ----------
const allIx = (tx) => [
  ...tx.transaction.message.instructions.map((ix) => ({ ix, inner: false })),
  ...(tx.meta.innerInstructions ?? []).flatMap((g) => g.instructions.map((ix) => ({ ix, inner: true }))),
];
/** Instruction names the Pump program logged, in order. */
export function pumpLogInstructions(logs = []) {
  const names = []; const depth = [];
  for (const l of logs) {
    const inv = l.match(/^Program (\w+) invoke \[\d+\]$/); if (inv) { depth.push(inv[1]); continue; }
    if (/^Program \w+ (success|failed)/.test(l)) { depth.pop(); continue; }
    const m = l.match(/^Program log: Instruction: (\w+)$/);
    if (m && depth.at(-1) === PUMP_PROGRAM) names.push(m[1]);
  }
  return names;
}

/**
 * Prove a create: a successful tx in which the Pump program ran Create/CreateV2 on this exact mint,
 * with Pump's mint authority, and the token program initialized this exact mint.
 * @returns {{ ok: true, launchedAt: string, slot: number, name, symbol, uri, creator } | { ok: false, reason: string }}
 */
export function verifyCreateTx(tx, mint) {
  if (!tx) return { ok: false, reason: 'transaction not found' };
  if (tx.meta?.err) return { ok: false, reason: 'transaction failed' };
  const names = pumpLogInstructions(tx.meta.logMessages);
  if (!names.some((n) => /^Create(V[0-9]+)?$/.test(n))) return { ok: false, reason: 'no Pump create instruction' };
  const pumpIx = allIx(tx).map((x) => x.ix).find((ix) => ix.programId === PUMP_PROGRAM && ix.accounts?.[0] === mint && ix.accounts?.[1] === PUMP_MINT_AUTHORITY);
  if (!pumpIx) return { ok: false, reason: 'Pump create does not name this mint' };
  const init = allIx(tx).map((x) => x.ix).find((ix) => TOKEN_PROGRAMS.has(ix.programId) && /^initializeMint2?$/.test(ix.parsed?.type ?? '') && ix.parsed?.info?.mint === mint);
  if (!init) return { ok: false, reason: 'mint was not initialized in this transaction' };
  const args = decodeCreateArgs(pumpIx.data);
  return { ok: true, launchedAt: new Date(tx.blockTime * 1000).toISOString(), slot: tx.slot, name: args?.name ?? null, symbol: args?.symbol ?? null, uri: args?.uri ?? null, creator: args?.creator ?? null,
    supply: mintedSupply(tx, mint, init.parsed.info.decimals) };
}

/**
 * Whole tokens minted to this mint inside the create tx (sum of its mintTo instructions), as an exact decimal
 * string. Pump revokes the mint authority in the same tx, so this is the supply at launch: 1B normally, 2B in
 * mayhem mode. Quote providers assume 1B, so this is what their market cap and FDV are checked against.
 */
export function mintedSupply(tx, mint, decimals) {
  let raw = 0n; let seen = false;
  for (const { ix } of allIx(tx)) {
    if (!TOKEN_PROGRAMS.has(ix.programId) || !/^mintTo(Checked)?$/.test(ix.parsed?.type ?? '') || ix.parsed?.info?.mint !== mint) continue;
    const a = ix.parsed.info.amount ?? ix.parsed.info.tokenAmount?.amount; if (!/^[0-9]+$/.test(String(a))) continue;
    raw += BigInt(a); seen = true;
  }
  return seen ? rawToUi(raw, decimals) : null;
}
/** Integer base units -> exact decimal string in whole tokens. */
export function rawToUi(raw, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18 || !/^[0-9]+$/.test(String(raw))) return null;
  const r = BigInt(raw); const d = 10n ** BigInt(decimals); const whole = r / d; const frac = r % d;
  return frac ? `${whole}.${frac.toString().padStart(decimals, '0').replace(/0+$/, '')}` : String(whole);
}
/**
 * Identity and supply read from the mint account itself (Token-2022 metadata extension, which Pump's
 * CreateV2 coins carry). Used for graduates we only saw at migration. Legacy SPL mints return no identity.
 */
export function parseMintAccount(value, mint) {
  const info = value?.data?.parsed?.type === 'mint' ? value.data.parsed.info : null;
  if (!info || !TOKEN_PROGRAMS.has(value.owner)) return null;
  const md = (info.extensions ?? []).find((e) => e.extension === 'tokenMetadata')?.state;
  const own = md && md.mint === mint;
  return { supply: rawToUi(info.supply, info.decimals), name: own ? md.name ?? null : null, symbol: own ? md.symbol ?? null : null, uri: own ? md.uri ?? null : null };
}

/** Prove a graduation: a successful tx where the Pump program ran Migrate with this mint among its accounts. */
export function verifyMigrationTx(tx, mint) {
  if (!tx) return { ok: false, reason: 'transaction not found' };
  if (tx.meta?.err) return { ok: false, reason: 'transaction failed' };
  if (!pumpLogInstructions(tx.meta.logMessages).some((n) => /^Migrate(V[0-9]+)?$/.test(n))) return { ok: false, reason: 'no Pump migrate instruction' };
  const ix = allIx(tx).map((x) => x.ix).find((i) => i.programId === PUMP_PROGRAM && i.accounts?.includes(mint));
  if (!ix) return { ok: false, reason: 'Pump migrate does not name this mint' };
  return { ok: true, migratedAt: new Date(tx.blockTime * 1000).toISOString(), slot: tx.slot };
}

/** Mints a tx claims to create, read from Pump instructions that name the mint authority (accounts[0] is the mint). Proof is still verifyCreateTx. */
export function createMintsInTx(tx) {
  if (!tx?.transaction) return [];
  return [...new Set(allIx(tx).map((x) => x.ix).filter((ix) => ix.programId === PUMP_PROGRAM && ix.accounts?.[1] === PUMP_MINT_AUTHORITY && isMint(ix.accounts?.[0])).map((ix) => ix.accounts[0]))];
}
/** Mints a tx claims to migrate: Pump instructions naming the migration account (accounts[2] is the mint). Proof is still verifyMigrationTx. */
export function migrationMintsInTx(tx) {
  if (!tx?.transaction) return [];
  return [...new Set(allIx(tx).map((x) => x.ix).filter((ix) => ix.programId === PUMP_PROGRAM && ix.accounts?.[1] === PUMP_MIGRATION_ACCOUNT && isMint(ix.accounts?.[2])).map((ix) => ix.accounts[2]))];
}

/** Pump's migration index: account[1] of every Migrate / MigrateV2 instruction, so its signature list is a narrow graduation index. */
export const PUMP_MIGRATION_ACCOUNT = '39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg';

// ---------- RPC client ----------
// Credits per request. Helius bills getTransaction, getSignaturesForAddress and getAccountInfo at 1 credit
// each (standard RPC calls, historical included); every request sent counts, retries too.
const DEFAULT_CREDIT_WEIGHTS = { getTransaction: 1, getSignaturesForAddress: 1, getAccountInfo: 1 };
function creditWeights() {
  try { return { ...DEFAULT_CREDIT_WEIGHTS, ...JSON.parse(process.env.RPC_CREDIT_WEIGHTS || '{}') }; } catch { return DEFAULT_CREDIT_WEIGHTS; }
}

/**
 * Minimal JSON-RPC client with a request spacing floor and backoff on 429/5xx. The URL (may hold an API key)
 * stays server-side. Metered per method: first attempts, retries, final errors, rate-limit answers and credits.
 */
export function rpcClient({ url = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', minGapMs = Number(process.env.SOLANA_RPC_GAP_MS || 600), fetchImpl = fetch, weights = creditWeights() } = {}) {
  let next = 0; let chain = Promise.resolve();
  const slot = () => { const r = chain.then(async () => { const w = next - Date.now(); if (w > 0) await new Promise((s) => setTimeout(s, w)); next = Date.now() + minGapMs; }); chain = r; return r; };
  let stats = {}; const total = {};
  let hourKey = -1, hourCredits = 0;
  const bump = (method, k, n = 1) => {
    for (const s of [stats, total]) { const m = (s[method] ??= { calls: 0, retries: 0, errors: 0, limited: 0, credits: 0 }); m[k] += n; }
    if (k === 'credits') { const h = Math.floor(Date.now() / 3600_000); if (h !== hourKey) { hourKey = h; hourCredits = 0; } hourCredits += n; }
  };
  async function call(method, params, tries = 4) {
    bump(method, 'calls');
    for (let a = 0; ; a++) {
      await slot();
      if (a > 0) bump(method, 'retries');
      bump(method, 'credits', weights[method] ?? 1);
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
      try {
        const r = await fetchImpl(url, { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        if (r.status === 429) bump(method, 'limited');
        if ((r.status === 429 || r.status >= 500) && a < tries) { next = Date.now() + 1000 * 2 ** a; continue; }
        const j = await r.json();
        if (j.error) {
          const limited = j.error.code === 429 || /too many requests/i.test(j.error.message ?? '');
          if (limited) bump(method, 'limited');
          if (limited && a < tries) { next = Date.now() + 1000 * 2 ** a; continue; }
          throw Object.assign(new Error(`RPC ${method}: ${j.error.message}`), { fatal: true }); // a real answer: retrying will not change it
        }
        return j.result;
      } catch (e) {
        if (e.fatal || a >= tries) { bump(method, 'errors'); throw e.fatal ? e : new Error(`RPC ${method}: ${e.name === 'AbortError' ? 'timeout' : e.message}`); }
        next = Date.now() + 1000 * 2 ** a;
      } finally { clearTimeout(t); }
    }
  }
  return {
    url: url.replace(/(api[-_]?key=)[^&]+/i, '$1***'),
    keyed: url !== 'https://api.mainnet-beta.solana.com',
    /** Counts since the last takeStats() call, then reset. */
    takeStats() { const s = stats; stats = {}; return s; },
    /** Counts since the client was made. */
    totals: () => structuredClone(total),
    /** Credits sent in the current clock hour (the budget governor's input). */
    creditsThisHour: () => (hourKey === Math.floor(Date.now() / 3600_000) ? hourCredits : 0),
    // Pump now sends some transactions in the newer v1 format: ask for it, or those creates read as errors.
    getTransaction: (sig) => call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: Number(process.env.SOLANA_MAX_TX_VERSION ?? 1), commitment: 'confirmed' }]),
    getMintInfo: async (mint) => parseMintAccount((await call('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]))?.value, mint),
    getSignaturesForAddress: (addr, opts) => call('getSignaturesForAddress', [addr, { commitment: 'confirmed', ...opts }]),
  };
}
