// Live catalog, deterministic: in-memory Postgres (PGlite), recorded upstream shapes, fake clocks.
// No network. The real transactions (test/fixtures/*.json) were captured from mainnet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/catalog/db.js';
import { verifyCreateTx, verifyMigrationTx, base58Encode, isMint, decodeCreateArgs, PUMP_MINT_AUTHORITY, PUMP_MIGRATION_ACCOUNT, parseMintAccount, createMintsInTx, migrationMintsInTx, rpcClient } from '../src/catalog/solana.js';
import { normalizeDexPairs, consistency, choosePool } from '../src/catalog/dex.js';
import { sniffImage, hostAllowed, safeDestination, fetchImage } from '../src/catalog/art.js';
import { recordEvent, verifyPending, refreshQuotes, refreshArt, listCoins, buildRoomPool, eligibleCoins, hotSet, freezeRoomSnapshot, readRoomSnapshot, health, runJob, prune, saveRooms, loadRooms, flushRpcUsage, blockedName, coinTimeline, CFG } from '../src/catalog/catalog.js';
import { scanHead, scanRanges, resolvePending, reconcileGaps, expirePending, CHAIN } from '../src/catalog/chain.js';
import { parsePumpPortal, startFeed, readCheckpoint } from '../src/catalog/feed.js';
import { securePool } from '../src/catalog/service.js';
import { hourlyBudget } from '../src/catalog/worker.js';
import { toRoomCards } from '../src/catalog/cards.js';
import { createSoloRoom } from '../src/room.js';

const TX = JSON.parse(readFileSync(new URL('./fixtures/pump-create-tx.json', import.meta.url), 'utf8'));
const MIG = JSON.parse(readFileSync(new URL('./fixtures/pump-migrate-tx.json', import.meta.url), 'utf8'));
const MINT_ACCOUNT = JSON.parse(readFileSync(new URL('./fixtures/pump-mint-account.json', import.meta.url), 'utf8')).value; // real getAccountInfo for MIG.mint
const REAL_MINT = 'FZMzcM4EprPXk7k9KaNaGDere1Rug5zhcGUYzYLApump';
const REAL_SIG = TX.transaction.signatures[0];
const LAUNCH = new Date(TX.blockTime * 1000);
const SOL = 'So11111111111111111111111111111111111111112';
const fakeMint = (seed) => base58Encode(createHash('sha256').update(`mint:${seed}`).digest());
const fakeSig = (seed) => base58Encode(Buffer.concat([createHash('sha256').update(`a${seed}`).digest(), createHash('sha256').update(`b${seed}`).digest()]));
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a0d5b1d70000000049454e44ae426082', 'hex');
const PNG2 = Buffer.concat([PNG, Buffer.from([0])]); // different bytes, different sha
const dexImg = (mint) => `https://dd.dexscreener.com/ds-data/tokens/solana/${mint}.png`;
const pair = (mint, o = {}) => ({ chainId: 'solana', dexId: o.dex ?? 'pumpfun', url: `https://dexscreener.com/solana/p${mint.slice(0, 8)}`, pairAddress: o.pairAddress ?? `p${mint.slice(0, 8)}`,
  baseToken: { address: mint, name: o.name ?? 'Coin', symbol: o.symbol ?? 'COIN' }, quoteToken: { address: SOL, symbol: 'SOL' },
  priceUsd: o.price ?? '0.00003', marketCap: o.mc === undefined ? 30000 : o.mc, fdv: o.fdv === undefined ? 30000 : o.fdv, liquidity: { usd: o.liq ?? 9000 },
  volume: { h24: 1200 }, priceChange: { h24: 12.5 }, info: o.img === false ? undefined : { imageUrl: o.img ?? dexImg(mint) }, ...o.extra });
const provider = (byMint) => ({ name: 'fixture', async quote(mints, { now, pinned } = {}) { return { quotes: normalizeDexPairs(mints.flatMap((m) => byMint[m] ?? []), new Set(mints), { observedAt: (now ?? new Date()).toISOString(), pinned }), errors: [] }; } });
const downProvider = { name: 'down', async quote(mints) { return { quotes: [], errors: [`tokens/v1 (${mints.length} mints): HTTP 503`] }; } };
const publicDns = async () => [{ address: '104.16.1.1', family: 4 }];
const fakeFetch = (map) => async (url) => {
  const body = map[url]; if (!body) return new Response('nope', { status: 404 });
  return new Response(body, { status: 200, headers: { 'content-type': typeof body === 'string' ? 'application/json' : 'image/png' } });
};
const artFor = (mints, bytes = PNG) => ({ resolve: publicDns, fetchImpl: fakeFetch(Object.fromEntries(mints.map((m) => [dexImg(m), bytes]))) });
const rpcFor = (txs) => ({ async getTransaction(sig) { return txs[sig] ?? null; }, async getSignaturesForAddress() { return []; } });
/** A signature list for one index, newest first, that pages like getSignaturesForAddress (before / until / limit). */
const sigList = (list) => ({
  calls: [],
  async getSignaturesForAddress(addr, { limit = 1000, before, until } = {}) {
    this.calls.push({ addr, limit, before, until });
    const l = list[addr] ?? [];
    let i = before ? l.findIndex((s) => s.signature === before) + 1 : 0;
    const out = [];
    for (; i < l.length && out.length < limit; i++) { if (l[i].signature === until) break; out.push(l[i]); }
    return out;
  },
});
const mem = () => openDb({ url: '', dir: 'memory://' });

const sym = (phase, i) => `${phase === 'graduated' ? 'GX' : 'FX'}${i}`;
/** Seed n verified coins with quotes and (by default) cached art. */
async function seedVerified(db, n, { now, phase = 'bonding', launchedAgoMs = 600_000, migratedAgoMs = 3600_000, art = true, prefix = phase, quote = {} } = {}) {
  const mints = [];
  for (let i = 0; i < n; i++) {
    const mint = fakeMint(`${prefix}${i}`); mints.push(mint);
    const t = new Date(now - launchedAgoMs - i * 1000).toISOString();
    await db.query(`INSERT INTO tokens (mint, name, symbol, origin, origin_status, origin_signature, launched_at, phase, migrated_at, detected_at, detected_via, updated_at)
      VALUES ($1,$2,$3,'pump','verified',$4,$5,$6,$7,$5,'fixture',$5)`, [mint, `Fixture ${prefix} ${i}`, sym(phase, i) + (prefix === phase ? '' : prefix), fakeSig(mint), t, phase, phase === 'graduated' ? new Date(now - migratedAgoMs - i * 1000).toISOString() : null]);
  }
  await refreshQuotes(db, provider(Object.fromEntries(mints.map((m, i) => [m, [pair(m, { symbol: sym(phase, i), ...(typeof quote === 'function' ? quote(i) : quote) })]]))), { now });
  if (art) await refreshArt(db, { now, limit: n, perHour: 10_000, fetchOpts: artFor(mints) });
  return mints;
}

// ---------------- proof ----------------
test('origin proof: the real Pump create tx verifies this exact mint and nothing else', () => {
  const v = verifyCreateTx(TX, REAL_MINT);
  assert.equal(v.ok, true);
  assert.equal(v.launchedAt, LAUNCH.toISOString());
  assert.deepEqual([v.name, v.symbol], ['Freaky ah', 'kittylick'], 'identity read from the on-chain instruction');
  assert.equal(v.supply, '2000000000', 'this launch is in mayhem mode: two 1B mintTo calls, matching getTokenSupply on chain');
  assert.equal(verifyCreateTx(TX, fakeMint('other')).ok, false);
  assert.equal(verifyCreateTx({ ...TX, meta: { ...TX.meta, err: { InstructionError: [0, 'Custom'] } } }, REAL_MINT).reason, 'transaction failed');
  assert.equal(verifyCreateTx(null, REAL_MINT).reason, 'transaction not found');
  const noPump = { ...TX, meta: { ...TX.meta, logMessages: TX.meta.logMessages.filter((l) => !l.includes('Instruction: Create')) } };
  assert.equal(verifyCreateTx(noPump, REAL_MINT).ok, false, 'never inferred from the "pump" mint suffix');
  assert.equal(verifyMigrationTx(TX, REAL_MINT).ok, false, 'a create is not a migration');
  assert.deepEqual(createMintsInTx(TX), [REAL_MINT], 'the chain index reads the mint from the create instruction');
  assert.deepEqual(migrationMintsInTx(MIG.tx), [MIG.mint], '... and from the migrate instruction (account 2, next to the migration account)');
  assert.equal(MIG.tx.transaction.message.instructions.concat((MIG.tx.meta.innerInstructions ?? []).flatMap((g) => g.instructions)).some((ix) => ix.accounts?.[1] === PUMP_MIGRATION_ACCOUNT), true);
  assert.ok(isMint(REAL_MINT) && !isMint(REAL_MINT.replace('F', '0')));
  assert.equal(decodeCreateArgs('1'), null);
});

// ---------------- RPC metering ----------------
test('rpc metering: first attempts, retries, rate limits, final errors and credits per method', async () => {
  let n = 0;
  const fetchImpl = async (url, init) => {
    const { method } = JSON.parse(init.body);
    if (method === 'getTransaction' && n++ === 0) return new Response('busy', { status: 429 });
    if (method === 'getAccountInfo') return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Invalid param' } });
    return Response.json({ jsonrpc: '2.0', id: 1, result: method === 'getSignaturesForAddress' ? [] : null });
  };
  const rpc = rpcClient({ url: 'https://rpc.example/?api-key=secret', minGapMs: 0, fetchImpl, weights: { getTransaction: 1, getSignaturesForAddress: 1, getAccountInfo: 1 } });
  assert.equal(rpc.url, 'https://rpc.example/?api-key=***', 'the key never leaves the server, not even in logs');
  await rpc.getTransaction(REAL_SIG);
  await rpc.getSignaturesForAddress(PUMP_MINT_AUTHORITY, { limit: 10 });
  await assert.rejects(rpc.getMintInfo(REAL_MINT), /Invalid param/);
  const s = rpc.takeStats();
  assert.deepEqual(s.getTransaction, { calls: 1, retries: 1, errors: 0, limited: 1, credits: 2 }, 'a retried call costs two credits');
  assert.deepEqual(s.getSignaturesForAddress, { calls: 1, retries: 0, errors: 0, limited: 0, credits: 1 });
  assert.deepEqual(s.getAccountInfo, { calls: 1, retries: 0, errors: 1, limited: 0, credits: 1 }, 'a real error answer is not retried');
  assert.deepEqual(rpc.takeStats(), {}, 'takeStats returns the delta and resets');
  assert.equal(rpc.creditsThisHour(), 4);
  const db = await mem();
  await rpc.getSignaturesForAddress(PUMP_MINT_AUTHORITY, {});
  await flushRpcUsage(db, rpc, { process: 'worker' });
  const row = (await db.query(`SELECT method, calls, credits FROM rpc_usage`)).rows[0];
  assert.deepEqual([row.method, Number(row.calls), Number(row.credits)], ['getSignaturesForAddress', 1, 1]);
  assert.equal(hourlyBudget({}), 1095, 'default budget: 80% of a 1M-credit month, per hour');
  assert.equal(hourlyBudget({ RPC_MONTHLY_CREDITS: '10000000', RPC_BUDGET_SHARE: '0.5' }), 6849);
  await db.close();
});

// ---------------- quotes ----------------
test('quotes: exact base mint, duplicate symbols kept apart, deterministic pool choice, FDV separate', () => {
  const a = fakeMint('a'), b = fakeMint('b');
  const pairs = [
    pair(a, { symbol: 'DUP', liq: 500, pairAddress: 'thinpool' }),
    pair(a, { symbol: 'DUP', liq: 9000, pairAddress: 'zzz-liquid' }),
    pair(a, { symbol: 'DUP', liq: 9000, pairAddress: 'aaa-liquid' }),
    pair(b, { symbol: 'DUP', mc: null, fdv: 50000, price: '0.00005', liq: 4000 }),
    { ...pair(fakeMint('x')), quoteToken: { address: a } }, // our mint as someone else's quote token
    { ...pair(a, { liq: 99999 }), quoteToken: { address: fakeMint('weird') }, pairAddress: 'weird' }, // unknown quote token
  ];
  const q = normalizeDexPairs(pairs, new Set([a, b]));
  const qa = q.find((x) => x.mint === a), qb = q.find((x) => x.mint === b);
  assert.equal(qa.pair_address, 'aaa-liquid', 'liquid first, then highest liquidity, then pair address');
  assert.equal(normalizeDexPairs([...pairs].reverse(), new Set([a, b])).find((x) => x.mint === a).pair_address, 'aaa-liquid', 'order-independent');
  assert.equal(qb.market_cap_usd, null); assert.equal(qb.fdv_usd, '50000'); assert.equal(qb.consistency, 'ok'); assert.match(qb.consistency_note, /FDV only/);
  assert.equal(q.length, 2);
});

test('quotes: a market cap that does not match the minted supply is flagged, not drafted (mayhem 2B)', () => {
  assert.equal(consistency({ price_usd: '0.00003', market_cap_usd: '30000', fdv_usd: '30000' }).consistency, 'ok');
  const bad = consistency({ price_usd: '0.00003', market_cap_usd: '300000', fdv_usd: '300000' });
  assert.equal(bad.consistency, 'mismatch'); assert.match(bad.note, /not 1B/);
  assert.equal(consistency({ price_usd: null, market_cap_usd: '1', fdv_usd: '1' }).consistency, 'partial');
  const mayhem = consistency({ price_usd: '0.0001274', market_cap_usd: '127471.58', fdv_usd: '127471.58' }, { supply: '2000000000' });
  assert.equal(mayhem.consistency, 'mismatch'); assert.match(mayhem.note, /not the 2,000,000,000 minted on chain/);
  assert.equal(consistency({ price_usd: '0.0001274', market_cap_usd: '127471.58', fdv_usd: '254943.16' }, { supply: '2000000000' }).consistency, 'ok');
});

test('pool pinning: the pinned pool holds through small swings and is only left on purpose, with the reason', () => {
  const c = (pair, liq) => ({ pair, liq });
  assert.equal(choosePool([c('A', 9000), c('B', 12000)], null).chosen.pair, 'B', 'first refresh: the most liquid pool');
  assert.deepEqual(choosePool([c('A', 20000), c('B', 12000)], 'B').chosen.pair, 'B', 'under 2x: kept');
  const big = choosePool([c('A', 40000), c('B', 12000)], 'B');
  assert.equal(big.chosen.pair, 'A'); assert.equal(big.switchedFrom, 'B'); assert.match(big.reason, /USD 40000 liquidity vs USD 12000/);
  assert.equal(choosePool([c('A', 3000), c('B', 2000)], 'B').chosen.pair, 'B', 'over 2x but under +$5k: kept');
  const thin = choosePool([c('curve', 400), c('amm', 1500)], 'curve');
  assert.equal(thin.chosen.pair, 'amm'); assert.match(thin.reason, /under USD 1000/);
  const gone = choosePool([c('amm', 30000)], 'curve');
  assert.equal(gone.chosen.pair, 'amm'); assert.match(gone.reason, /missing/);
});

test('quote history is sampled: first quote, pool switches, then one row per interval; latest is one row per coin', async () => {
  const db = await mem();
  const now = new Date();
  const [m] = await seedVerified(db, 1, { now, art: false, quote: { pairAddress: 'B', liq: 12000 } });
  const at = (min) => new Date(now.getTime() + min * 60_000);
  const run = (min, pools) => refreshQuotes(db, provider({ [m]: pools.map(([p, liq]) => pair(m, { pairAddress: p, liq })) }), { now: at(min) });
  await run(1, [['A', 20000], ['B', 12000]]);
  let r = await run(2, [['A', 40000], ['B', 12000]]);
  assert.equal(r.switches, 1);
  await run(3, [['A', 41000], ['B', 12000]]);
  await run(20, [['A', 41000], ['B', 12000]]);
  const hist = (await db.query(`SELECT reason, pair_address FROM quotes WHERE mint=$1 ORDER BY observed_at`, [m])).rows;
  assert.deepEqual(hist.map((h) => `${h.reason}:${h.pair_address}`), ['first:B', 'pool_switch:A', 'sample:A']);
  const latest = (await db.query(`SELECT pair_address, pool_switches, switched_from, switch_reason FROM quote_latest WHERE mint=$1`, [m])).rows;
  assert.equal(latest.length, 1); assert.equal(latest[0].pair_address, 'A'); assert.equal(latest[0].pool_switches, 1); assert.equal(latest[0].switched_from, 'B');
  r = await run(21, [['A', 41000], ['B', 12000]]);
  assert.equal(r.history, 0);
  await db.close();
});

// ---------------- art ----------------
test('art: allowlisted https only, public DNS only, real image bytes only, size-capped', async () => {
  assert.equal(sniffImage(PNG), 'image/png');
  assert.equal(sniffImage(Buffer.from('<html>')), null);
  assert.ok(hostAllowed('https://ipfs.io/ipfs/x') && !hostAllowed('http://ipfs.io/x') && !hostAllowed('https://evil.example/x.png') && !hostAllowed('https://ipfs.io:8443/x'));
  assert.equal((await safeDestination('https://ipfs.io/x', { resolve: async () => [{ address: '10.0.0.5' }] })).ok, false, 'rebinding to a private address is refused');
  const url = 'https://ipfs.io/ipfs/img';
  assert.equal((await fetchImage(url, { resolve: publicDns, fetchImpl: fakeFetch({ [url]: PNG }) })).ok, true);
  assert.match((await fetchImage(url, { resolve: publicDns, fetchImpl: fakeFetch({ [url]: '<svg onload=alert(1)>' }) })).reason, /not a png/);
  const huge = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
  assert.match((await fetchImage(url, { resolve: publicDns, fetchImpl: fakeFetch({ [url]: huge }) })).reason, /too large/);
  assert.match((await fetchImage(url, { resolve: publicDns, fetchImpl: async () => { throw new TypeError('redirect mode is set to error'); } })).reason, /redirect/);
});

test('art: only board candidates are fetched, capped per hour; metadata fallback; missing is explicit', async () => {
  const db = await mem();
  const now = new Date();
  const [m1, m2] = await seedVerified(db, 2, { now, art: false, quote: { img: false } });
  const [small] = await seedVerified(db, 1, { now, art: false, prefix: 'small', quote: { mc: 1500, fdv: 1500, price: '0.0000015' } });
  await db.query(`UPDATE tokens SET metadata_uri='https://ipfs.io/ipfs/meta1' WHERE mint=$1`, [m1]);
  const seen = [];
  const map = { 'https://pump.mypinata.cloud/ipfs/meta1': JSON.stringify({ image: 'https://ipfs.io/ipfs/img1' }), 'https://pump.mypinata.cloud/ipfs/img1': PNG };
  const r = await refreshArt(db, { now, fetchOpts: { resolve: publicDns, fetchImpl: async (u, i) => { seen.push(u); return fakeFetch(map)(u, i); } } });
  assert.equal(r.cached + r.missing, 2, 'the $1.5k coin is below every board bar: its art is never fetched');
  const rows = Object.fromEntries((await listCoins(db, { now })).map((c) => [c.mint, c]));
  assert.equal(rows[m1].art_status, 'cached'); assert.equal(rows[m1].art_origin, 'metadata');
  assert.equal(rows[m2].art_status, 'missing'); assert.equal(rows[m2].selectable, false); assert.match(rows[m2].why, /No cached art/, 'a curve coin needs real art to be drafted');
  assert.equal(rows[small].art_status, null);
  const capped = await refreshArt(db, { now, perHour: 2 });
  assert.equal(capped.capped, true, 'the hourly cap is enforced from stored attempts');
  await db.close();
});

test('art: a rate-limited IPFS gateway fails over; an off-allowlist metadata host is rejected, not fetched', async () => {
  const db = await mem();
  const now = new Date();
  const [m1, m2] = await seedVerified(db, 2, { now, art: false, quote: { img: false } });
  await db.query(`UPDATE tokens SET metadata_uri='https://ipfs.io/ipfs/meta1' WHERE mint=$1`, [m1]);
  await db.query(`UPDATE tokens SET metadata_uri='https://meta.example-launcher.io/data/1' WHERE mint=$1`, [m2]);
  const seen = [];
  const map = { 'https://gateway.pinata.cloud/ipfs/meta1': JSON.stringify({ image: 'ipfs://img1' }), 'https://gateway.pinata.cloud/ipfs/img1': PNG };
  const fetchImpl = async (url, init) => { seen.push(url); if (/ipfs\.io|mypinata/.test(new URL(url).hostname)) return new Response('slow down', { status: 429 }); return fakeFetch(map)(url, init); };
  await refreshArt(db, { now, fetchOpts: { resolve: publicDns, fetchImpl } });
  const rows = Object.fromEntries((await listCoins(db, { now })).map((c) => [c.mint, c]));
  assert.equal(rows[m1].art_status, 'cached', '429s -> next gateway');
  assert.equal(rows[m2].art_status, 'rejected'); assert.match(rows[m2].art_error, /host not allowed/);
  assert.ok(!seen.some((u) => u.includes('example-launcher')), 'the off-allowlist host is never contacted');
  const { candidateUrls } = await import('../src/catalog/art.js');
  const cid = 'bafkreigatkqmeatabyrixhazccdktn6upvtlkpdleha3i6xbjfpkizby44';
  const viaUnlisted = candidateUrls(`https://ipfs.filebase.io/ipfs/${cid}`);
  assert.ok(viaUnlisted.length && viaUnlisted.every((u) => !u.includes('filebase')), 'an IPFS link on an unlisted gateway is fetched from ours instead');
  assert.deepEqual(candidateUrls('https://meta.example-launcher.io/ipfs/short'), ['https://meta.example-launcher.io/ipfs/short']);
  // A DEX image appearing later replaces the placeholder.
  await refreshQuotes(db, provider({ [m2]: [pair(m2)] }), { now });
  await refreshArt(db, { now, fetchOpts: artFor([m2]) });
  const after = (await listCoins(db, { now })).find((c) => c.mint === m2);
  assert.equal(after.art_status, 'cached'); assert.equal(after.art_origin, 'dex');
  await db.close();
});

// ---------------- pipeline ----------------
test('pipeline: a fresh coin goes detected -> verified -> quoted with same-mint art -> board-eligible', async () => {
  const db = await mem();
  const t0 = new Date(LAUNCH.getTime() + 5_000);
  const ev = parsePumpPortal({ txType: 'create', mint: REAL_MINT, signature: REAL_SIG, name: 'spoofed', symbol: 'SPOOF', uri: 'https://ipfs.io/ipfs/meta' });
  assert.equal((await recordEvent(db, { ...ev, source: 'pumpportal', at: t0 })).fresh, true);
  assert.equal((await recordEvent(db, { ...ev, source: 'pumpportal', at: t0 })).fresh, false, 'the same signature twice is one event');
  let [c] = await listCoins(db, { now: t0 });
  assert.equal(c.status, 'detected'); assert.equal(c.selectable, false);

  await verifyPending(db, rpcFor({ [REAL_SIG]: TX }), { now: t0 });
  [c] = await listCoins(db, { now: t0 });
  assert.equal(c.status, 'verified'); assert.match(c.why, /Price pending/);
  assert.equal(c.symbol, 'kittylick', 'chain identity replaces the stream payload');
  assert.equal(c.supply, '2000000000');
  assert.equal(c.launched_at.toISOString(), LAUNCH.toISOString(), 'age comes from the launch tx, not a pair');

  // This real launch minted 2B (mayhem mode). A provider FDV priced as 1B is caught, not drafted ...
  await refreshQuotes(db, provider({ [REAL_MINT]: [pair(REAL_MINT, { symbol: 'kittylick' })] }), { now: t0 });
  [c] = await listCoins(db, { now: t0 });
  assert.equal(c.status, 'flagged'); assert.match(c.why, /2,000,000,000 minted on chain/); assert.equal(c.selectable, false);
  // ... and a quote whose FDV matches the minted supply goes through, once the coin is 3 minutes old with real art.
  const t1 = new Date(LAUNCH.getTime() + 4 * 60_000);
  await refreshQuotes(db, provider({ [REAL_MINT]: [pair(REAL_MINT, { symbol: 'kittylick', fdv: 60000 })] }), { now: t1 });
  await refreshArt(db, { now: t1, fetchOpts: artFor([REAL_MINT]) });
  [c] = await listCoins(db, { now: t1 });
  assert.equal(c.status, 'quoted'); assert.equal(c.selectable, true);
  assert.equal(c.art_status, 'cached'); assert.equal(c.art_origin, 'dex');
  assert.equal(c.art_sha256, createHash('sha256').update(PNG).digest('hex'));
  assert.deepEqual((await eligibleCoins(db, { now: t1 })).map((e) => e.mint), [REAL_MINT], 'the SQL board rule agrees');

  const late = (await listCoins(db, { now: new Date(t1.getTime() + CFG.freshMs + 60_000) }))[0];
  assert.equal(late.status, 'stale'); assert.equal(late.selectable, false);
  await db.close();
});

test('verification: a tx not readable yet is retried with backoff then "unavailable"; a wrong tx is "rejected"; an RPC error changes nothing', async () => {
  const db = await mem();
  const now = new Date();
  const slow = fakeMint('slow'), wrong = fakeMint('wrong'), flaky = fakeMint('flaky');
  await recordEvent(db, { signature: fakeSig('slow'), mint: slow, kind: 'create', source: 'pumpportal', at: now });
  await recordEvent(db, { signature: REAL_SIG, mint: wrong, kind: 'create', source: 'pumpportal', at: now }); // real tx, but it does not create this mint
  await verifyPending(db, rpcFor({ [REAL_SIG]: TX }), { now });
  const st = async (m) => (await db.query(`SELECT origin_status, origin_attempts, origin_next_at, origin_error FROM tokens WHERE mint=$1`, [m])).rows[0];
  assert.equal((await st(wrong)).origin_status, 'rejected'); assert.match((await st(wrong)).origin_error, /does not name this mint/);
  let s = await st(slow);
  assert.equal(s.origin_status, 'pending'); assert.equal(s.origin_attempts, 1); assert.ok(new Date(s.origin_next_at) > now, 'backed off');
  const r = await verifyPending(db, rpcFor({}), { now }); // too early: not looked up again
  assert.equal(r.retry, 0);
  let t = now.getTime();
  for (let i = 0; i < CFG.verifyAttempts; i++) { t += 11 * 60_000; await verifyPending(db, rpcFor({}), { now: new Date(t) }); }
  s = await st(slow);
  assert.equal(s.origin_status, 'unavailable', 'a delayed lookup is never reported as "not Pump"'); assert.match(s.origin_error, /not readable yet after 8 lookups/);

  await recordEvent(db, { signature: fakeSig('flaky'), mint: flaky, kind: 'create', source: 'pumpportal', at: now });
  const out = await verifyPending(db, { async getTransaction() { throw new Error('RPC getTransaction: timeout'); } }, { now: new Date(t) });
  assert.equal(out.stoppedBy, 'rpc error');
  s = await st(flaky);
  assert.equal(s.origin_status, 'pending'); assert.equal(s.origin_attempts, 0, 'a provider failure is not counted against the coin');
  await db.close();
});

// ---------------- chain index ----------------
test('chain index: a 2B create seen only on chain is proven from its own tx, supply and name included', async () => {
  const db = await mem();
  const now = new Date(LAUNCH.getTime() + 30_000);
  const rpc = { ...sigList({ [PUMP_MINT_AUTHORITY]: [{ signature: REAL_SIG, slot: TX.slot, blockTime: TX.blockTime, err: null }] }), async getTransaction(s) { return s === REAL_SIG ? TX : null; } };
  assert.equal((await scanHead(db, rpc, 'creates', { now })).added, 1);
  const r = await resolvePending(db, rpc, 'creates', { now });
  assert.equal(r.event, 1);
  const t = (await db.query(`SELECT * FROM tokens WHERE mint=$1`, [REAL_MINT])).rows[0];
  assert.equal(t.origin_status, 'verified'); assert.equal(t.detected_via, 'chain');
  assert.equal(t.supply, '2000000000', 'the chain path stores the minted supply too (it used to drop it)');
  assert.deepEqual([t.name, t.symbol, t.name_blocked], ['Freaky ah', 'kittylick', false]);
  await refreshQuotes(db, provider({ [REAL_MINT]: [pair(REAL_MINT, { symbol: 'kittylick' })] }), { now: new Date(now.getTime() + 300_000) });
  assert.equal((await listCoins(db, { now: new Date(now.getTime() + 300_000) }))[0].status, 'flagged', 'so the 1B-priced quote is caught');
  assert.equal((await db.query(`SELECT status, mint FROM chain_sigs`)).rows[0].status, 'event');
  await db.close();
});

test('chain index: a tx that is not readable yet stays pending and is picked up when it appears; an RPC error keeps it', async () => {
  const db = await mem();
  const now = new Date(LAUNCH.getTime() + 2_000);
  let visible = false;
  const rpc = { ...sigList({ [PUMP_MINT_AUTHORITY]: [{ signature: REAL_SIG, slot: TX.slot, blockTime: TX.blockTime, err: null }] }), async getTransaction() { return visible ? TX : null; } };
  await scanHead(db, rpc, 'creates', { now });
  let r = await resolvePending(db, rpc, 'creates', { now });
  assert.equal(r.retry, 1);
  const cp = (await db.query(`SELECT last_signature FROM feed_checkpoints WHERE feed='chain-creates'`)).rows[0];
  assert.equal(cp.last_signature, REAL_SIG, 'the cursor moved, but the signature is stored, not skipped');
  assert.equal((await resolvePending(db, rpc, 'creates', { now })).retry, 0, 'backoff: not looked up again at once');
  const later = new Date(now.getTime() + 11_000);
  r = await resolvePending(db, { async getTransaction() { throw new Error('RPC getTransaction: HTTP 503'); } }, 'creates', { now: later });
  assert.equal(r.stoppedBy, 'rpc error');
  assert.equal((await db.query(`SELECT status, attempts FROM chain_sigs`)).rows[0].status, 'pending');
  visible = true;
  r = await resolvePending(db, rpc, 'creates', { now: later });
  assert.equal(r.event, 1);
  assert.equal((await db.query(`SELECT origin_status FROM tokens WHERE mint=$1`, [REAL_MINT])).rows[0].origin_status, 'verified');
  // One that never becomes readable ends as unavailable, counted.
  const ghost = fakeSig('ghost');
  await db.query(`INSERT INTO chain_sigs (signature, index_name, status, next_at, discovered_at) VALUES ($1,'creates','pending',$2,$2)`, [ghost, later.toISOString()]);
  let t = later.getTime();
  for (let i = 0; i < CHAIN.nullRetries; i++) { t += 11 * 60_000; await resolvePending(db, { async getTransaction() { return null; } }, 'creates', { now: new Date(t) }); }
  assert.equal((await db.query(`SELECT status FROM chain_sigs WHERE signature=$1`, [ghost])).rows[0].status, 'unavailable');
  await db.close();
});

test('chain index: a gap larger than one page is enumerated through stored ranges, never skipped', async () => {
  const db = await mem();
  const now = new Date();
  const bt = Math.floor(now / 1000);
  const mk = (i) => ({ signature: fakeSig(`s${i}`), slot: 1000 + i, blockTime: bt - 100 + i, err: null });
  const list = [mk(1), mk(0)]; // newest first
  const rpc = sigList({ [PUMP_MINT_AUTHORITY]: list });
  await scanHead(db, rpc, 'creates', { now, pageLimit: 3 });
  list.unshift(...[9, 8, 7, 6, 5, 4, 3, 2].map(mk)); // eight more arrive while we were away
  const h = await scanHead(db, rpc, 'creates', { now, pageLimit: 3 });
  assert.equal(h.added, 3); assert.equal(h.range, true);
  assert.equal(rpc.calls.at(-1).until, mk(1).signature, 'head pass anchored at the cursor');
  let ranges = (await db.query(`SELECT * FROM chain_ranges`)).rows;
  assert.equal(ranges.length, 1); assert.equal(ranges[0].until_sig, mk(1).signature);
  let r;
  do { r = await scanRanges(db, rpc, 'creates', { now, maxPages: 1, pageLimit: 3 }); } while (r.closed === 0 && r.pages);
  ranges = (await db.query(`SELECT * FROM chain_ranges`)).rows;
  assert.equal(ranges.length, 0, 'range closed when it met the old cursor');
  const n = (await db.query(`SELECT count(*)::int AS n FROM chain_sigs`)).rows[0].n;
  assert.equal(n, 10, 'all ten signatures stored exactly once');
  // First run on a fresh index only looks back CHAIN_FIRST_RUN_MIN.
  const db2 = await mem();
  const old = [{ signature: fakeSig('new'), slot: 5, blockTime: bt, err: null }, { signature: fakeSig('older'), slot: 4, blockTime: bt - 60, err: null }, { signature: fakeSig('ancient'), slot: 3, blockTime: bt - CHAIN.firstRunMs.creates / 1000 - 600, err: null }, { signature: fakeSig('ancient2'), slot: 2, blockTime: bt - CHAIN.firstRunMs.creates / 1000 - 900, err: { x: 1 } }];
  await scanHead(db2, sigList({ [PUMP_MINT_AUTHORITY]: old }), 'creates', { now, pageLimit: 2 });
  await scanRanges(db2, sigList({ [PUMP_MINT_AUTHORITY]: old }), 'creates', { now, pageLimit: 2 });
  assert.equal((await db2.query(`SELECT count(*)::int AS n FROM chain_sigs`)).rows[0].n, 2, 'nothing older than the first-run bound');
  assert.equal((await db2.query(`SELECT count(*)::int AS n FROM chain_ranges`)).rows[0].n, 0);
  await db.close(); await db2.close();
});

test('chain index: migrations are indexed too, and a graduate never seen created gets supply and name from its mint', async () => {
  const { mint, signature, tx } = MIG;
  const db = await mem();
  const now = new Date(tx.blockTime * 1000 + 20_000);
  const rpc = { ...sigList({ [PUMP_MIGRATION_ACCOUNT]: [{ signature, slot: tx.slot, blockTime: tx.blockTime, err: null }] }),
    async getTransaction(s) { return s === signature ? tx : null; }, async getMintInfo(m) { return parseMintAccount(MINT_ACCOUNT, m); } };
  await scanHead(db, rpc, 'migrations', { now });
  const r = await resolvePending(db, rpc, 'migrations', { now });
  assert.equal(r.event, 1);
  const [c] = await listCoins(db, { now });
  assert.equal(c.phase, 'graduated'); assert.equal(c.origin_status, 'verified'); assert.equal(c.migration_signature, signature);
  assert.equal(c.supply, '2000000000'); assert.deepEqual([c.name, c.symbol], ['Zcash 40%', 'Zec']);
  assert.equal(c.launched_at, null, 'no launch evidence: not guessed');
  const card = toRoomCards('r', [{ ...c, price_usd: '0.0001', market_cap_usd: '100000', liquidity_usd: '20000' }], { at: new Date(now.getTime() + 2 * 3600_000) })[0];
  assert.equal(card.live.ageBasis, 'graduation'); assert.match(card.stats.age, /since graduation/, 'the age label says what it measures');
  await db.close();
});

test('reconnect: the stream records the gap; the chain index covers creates in it and closes the gap', async () => {
  const db = await mem();
  const sockets = [];
  class FakeWS { constructor() { sockets.push(this); this.sent = []; setTimeout(() => this.onopen?.(), 0); } send(m) { this.sent.push(JSON.parse(m)); } close() { setTimeout(() => this.onclose?.(), 0); } emit(o) { return this.onmessage?.({ data: JSON.stringify(o) }); } }
  const seenMint = fakeMint('seen'), seenSig = fakeSig('seen');
  const feed = startFeed(db, { WebSocketImpl: FakeWS, log: () => {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(sockets[0].sent.map((m) => m.method), ['subscribeNewToken', 'subscribeMigration'], 'one stream: creates + migrations, no trade subscriptions');
  await sockets[0].emit({ txType: 'create', mint: seenMint, signature: seenSig, name: 'Seen', symbol: 'SEEN', uri: 'https://ipfs.io/ipfs/x' });
  await sockets[0].emit({ txType: 'create', mint: 'not-a-mint', signature: 'x' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await readCheckpoint(db)).last_signature, seenSig);
  sockets[0].close();
  await new Promise((r) => setTimeout(r, 1700)); // first backoff is ~1 s
  assert.equal(sockets.length, 2, 'reconnected');
  await new Promise((r) => setTimeout(r, 50));
  let gap = (await db.query(`SELECT * FROM feed_gaps`)).rows[0];
  assert.equal(gap.status, 'open', 'recorded, not claimed covered');
  const dropAt = Math.ceil(new Date(gap.from_at).getTime() / 1000); // a block time inside the gap
  assert.ok(dropAt * 1000 <= new Date(gap.to_at).getTime());
  // The chain index sees both: the one the stream had, and one it missed during the drop.
  const missed = { ...TX, blockTime: dropAt };
  const rpc = { ...sigList({ [PUMP_MINT_AUTHORITY]: [{ signature: REAL_SIG, slot: 9, blockTime: dropAt, err: null }, { signature: seenSig, slot: 8, blockTime: dropAt, err: null }], [PUMP_MIGRATION_ACCOUNT]: [] }),
    async getTransaction(s) { return s === REAL_SIG ? missed : null; } };
  const after = new Date(Date.now() + 1000);
  await scanHead(db, rpc, 'creates', { now: after });
  assert.equal((await reconcileGaps(db, { now: after })).closed, 0, 'not closed while the migration index has not passed the gap');
  await scanHead(db, rpc, 'migrations', { now: after });
  assert.equal((await reconcileGaps(db, { now: after })).closed, 0, 'not closed while signatures in it are pending');
  const r = await resolvePending(db, rpc, 'creates', { now: after });
  assert.equal(r.event, 1); assert.equal(r.known, 1, 'the one the stream already had is not fetched again');
  assert.equal((await reconcileGaps(db, { now: after })).closed, 1);
  gap = (await db.query(`SELECT * FROM feed_gaps`)).rows[0];
  assert.equal(gap.status, 'covered'); assert.equal(gap.replayed, 1); assert.match(gap.note, /creates: 1 new from chain, 1 already known/);
  const evs = (await db.query(`SELECT source FROM token_events ORDER BY source`)).rows.map((e) => e.source);
  assert.deepEqual(evs, ['chain', 'pumpportal']);
  feed.stop(); await db.close();
});

test('chain index: the RPC budget stops lookups (signatures stay pending), and stale pending ones expire visibly', async () => {
  const db = await mem();
  const now = new Date();
  await db.query(`INSERT INTO chain_sigs (signature, index_name, status, block_time, next_at, discovered_at) VALUES ($1,'creates','pending',$2,$2,$2)`, [fakeSig('b1'), now.toISOString()]);
  let fetched = 0;
  const r = await resolvePending(db, { async getTransaction() { fetched++; return null; } }, 'creates', { now, budget: () => false });
  assert.equal(r.stoppedBy, 'rpc budget'); assert.equal(fetched, 0);
  assert.equal(await expirePending(db, 'creates', { now: new Date(now.getTime() + CHAIN.ttlMs.creates + 1000) }), 1);
  const h = await health(db, { now });
  assert.equal(typeof h.chain.creates.queueLagSec, 'number');
  await db.close();
});

// ---------------- boards ----------------
test('eligibility: graduates need $1k pool liquidity, curve coins need cap, age and real art; mayhem mismatches stay out', async () => {
  const db = await mem();
  const now = new Date();
  const ok = await seedVerified(db, 2, { now });
  const [thinGrad] = await seedVerified(db, 1, { now, phase: 'graduated', prefix: 'thin', quote: { liq: 600 } });
  const [grad] = await seedVerified(db, 1, { now, phase: 'graduated', prefix: 'grad', art: false, quote: { liq: 1500 } });
  const [lowCap] = await seedVerified(db, 1, { now, prefix: 'low', quote: { mc: 5000, fdv: 5000, price: '0.000005' } });
  const [baby] = await seedVerified(db, 1, { now, prefix: 'baby', launchedAgoMs: 60_000 });
  const [noArt] = await seedVerified(db, 1, { now, prefix: 'noart', art: false });
  const [mayhem] = await seedVerified(db, 1, { now, prefix: 'mayhem' });
  await db.query(`UPDATE tokens SET supply='2000000000' WHERE mint=$1`, [mayhem]);
  await refreshQuotes(db, provider({ [mayhem]: [pair(mayhem, { symbol: 'MH' })] }), { now });
  const e = (await eligibleCoins(db, { now })).map((c) => c.mint);
  assert.deepEqual(new Set(e), new Set([...ok, grad]), 'graduates need no art (ranked lower), the rest are excluded');
  assert.ok(!e.includes(thinGrad) && !e.includes(lowCap) && !e.includes(baby) && !e.includes(noArt) && !e.includes(mayhem));
  assert.equal(e.at(-1), grad, 'coins with cached art rank first');
  await db.close();
});

test('hot set: active candidates are never displaced by a flood of new launches; the rest rotate', async () => {
  const db = await mem();
  const now = new Date();
  const old = await seedVerified(db, 3, { now, launchedAgoMs: 6 * 3600_000, art: false });
  const fresh = [];
  for (let i = 0; i < CFG.hotNewest + CFG.hotRoundRobin + 150; i++) {
    const mint = fakeMint(`flood${i}`); fresh.push(mint);
    await db.query(`INSERT INTO tokens (mint, name, symbol, origin, origin_status, origin_signature, launched_at, detected_at, detected_via, updated_at) VALUES ($1,'F',$2,'pump','verified',$3,$4,$4,'fixture',$4)`,
      [mint, `FL${i}`, fakeSig(mint), new Date(now - i * 1000).toISOString()]);
  }
  const asked = [];
  const spy = { name: 'spy', async quote(mints) { asked.push(mints); return { quotes: [], errors: [] }; } };
  await refreshQuotes(db, spy, { now });
  assert.equal(asked[0].length, 3 + CFG.hotNewest + CFG.hotRoundRobin);
  assert.equal(new Set(asked[0]).size, asked[0].length, 'no mint asked twice');
  assert.ok(old.every((m) => asked[0].includes(m)), 'older active coins are still re-quoted');
  assert.ok(asked[0].includes(fresh[0]), 'the newest launch is quoted');
  await refreshQuotes(db, spy, { now: new Date(now.getTime() + 45_000) });
  const rr = (s) => s.filter((m) => !old.includes(m) && fresh.indexOf(m) >= CFG.hotNewest);
  assert.equal(rr(asked[1]).filter((m) => rr(asked[0]).includes(m)).length, 0, 'the round-robin moves on to coins not checked yet');
  assert.ok((await hotSet(db, { now })).some((r) => r.why === 'active'));
  await db.close();
});

test('board: one card per ticker (largest cap wins), filtered names stay out', async () => {
  const db = await mem();
  const now = new Date();
  const mints = await seedVerified(db, 20, { now, quote: (i) => (i === 1 ? { mc: 90000, fdv: 90000, price: '0.00009' } : {}) });
  await db.query(`UPDATE tokens SET symbol='KITTY', name='Copy' WHERE mint = ANY($1)`, [mints.slice(0, 3)]);
  await db.query(`UPDATE tokens SET symbol='FAG', name_blocked=$2 WHERE mint=$1`, [mints[3], blockedName('FAG')]);
  const p = await buildRoomPool(db, { now });
  assert.equal(p.ok, true);
  const kitty = p.cards.filter((c) => c.symbol === 'KITTY');
  assert.equal(kitty.length, 1); assert.equal(kitty[0].mint, mints[1], 'the largest-cap copy is the one kept');
  assert.ok(!p.cards.some((c) => c.mint === mints[3]), 'a filtered name never reaches a room');
  assert.equal(p.cards.length, 17);
  await db.close();
});

test('board mix: graduates guaranteed a quarter, fresh picks included, 24h first and 72h only when thin', async () => {
  const db = await mem();
  const now = new Date();
  await seedVerified(db, 30, { now, quote: { mc: 200000, fdv: 200000, price: '0.0002' } });
  await seedVerified(db, 6, { now, phase: 'graduated', launchedAgoMs: 40 * 3600_000 });
  await seedVerified(db, 2, { now, prefix: 'new', launchedAgoMs: 4 * 60_000, quote: { mc: 4500, fdv: 4500, price: '0.0000045' } });
  const p = await buildRoomPool(db, { now });
  assert.equal(p.ok, true); assert.equal(p.window, '24h'); assert.equal(p.cards.length, 20);
  assert.equal(p.mix.graduated, 4, 'a quarter of the main 18 (floor) even though every curve coin has a larger cap');
  assert.equal(p.mix.fresh, 2, 'credible brand-new coins under the curve bar still appear');
  const db2 = await mem();
  await seedVerified(db2, 10, { now });
  await seedVerified(db2, 8, { now, phase: 'graduated', launchedAgoMs: 50 * 3600_000, migratedAgoMs: 30 * 3600_000 });
  const p2 = await buildRoomPool(db2, { now });
  assert.equal(p2.window, '72h'); assert.equal(p2.cards.length, 18);
  await db.close(); await db2.close();
});

test('thin catalog: fewer than 16 eligible -> explicit reason, room falls back to the labeled sample', async () => {
  const db = await mem();
  const now = new Date();
  await seedVerified(db, 5, { now });
  const p = await buildRoomPool(db, { now });
  assert.equal(p.ok, false); assert.match(p.reason, /Only 5 Pump coins meet the board rule/);
  const { room } = createSoloRoom({ name: 'Socio', now: now.getTime(), live: { reason: p.reason } });
  assert.equal(room.pool.mode, 'sample'); assert.match(room.pool.note, /Only 5/); assert.equal(room.pool.cards.length, 16);
  await db.close();
});

// ---------------- rooms ----------------
test('room snapshot: a started room keeps its exact values, pool and art; the next room sees the change', async () => {
  const db = await mem();
  const now = new Date();
  const mints = await seedVerified(db, 18, { now });
  const p1 = await buildRoomPool(db, { now });
  assert.equal(p1.ok, true); assert.equal(p1.cards.length, 18);
  const { room: r1 } = createSoloRoom({ name: 'Socio', now: now.getTime(), live: { cards: toRoomCards('r1', p1.cards, { at: now }), window: p1.window } });
  await freezeRoomSnapshot(db, r1.id, r1.pool.cards, { now, roomExpiresAt: r1.expiresAt });
  const target = r1.pool.cards[0], before = JSON.stringify(r1.pool);
  const row = (await db.query(`SELECT pair_address, quote_observed_at, art_sha256, expires_at FROM room_snapshot_cards c JOIN room_snapshots s USING (room_id) WHERE c.room_id=$1 AND c.mint=$2`, [r1.id, target.live.mint])).rows[0];
  assert.equal(row.pair_address, target.live.pairAddress, 'the snapshot records the exact pool the price came from');
  assert.equal(new Date(row.quote_observed_at).toISOString(), target.live.quotedAt);
  assert.equal(new Date(row.expires_at).getTime(), r1.expiresAt + CFG.snapshotKeepMs);

  const later = new Date(now.getTime() + 60_000);
  await refreshQuotes(db, provider(Object.fromEntries(mints.map((m) => [m, [pair(m, m === target.live.mint ? { price: '0.00006', mc: 60000, fdv: 60000 } : {})]]))), { now: later });
  await db.query(`DELETE FROM art WHERE mint=$1`, [target.live.mint]);
  await refreshArt(db, { now: later, fetchOpts: artFor([target.live.mint], PNG2) });

  assert.equal(JSON.stringify(r1.pool), before, 'room 1 in memory unchanged');
  const stored = (await readRoomSnapshot(db, r1.id)).find((c) => c.live.mint === target.live.mint);
  assert.equal(stored.live.priceUsd, '0.00003'); assert.equal(stored.live.artSha256, target.live.artSha256);
  const p2 = await buildRoomPool(db, { now: later });
  const next = toRoomCards('r2', p2.cards, { at: later }).find((c) => c.live.mint === target.live.mint);
  assert.equal(next.live.priceUsd, '0.00006'); assert.equal(next.live.marketCapUsd, '60000');
  assert.notEqual(next.live.artSha256, target.live.artSha256, 'new room gets the new art');
  await prune(db, { now: later });
  assert.ok((await db.query(`SELECT 1 FROM art_blobs WHERE sha256=$1`, [target.live.artSha256])).rows.length, 'the old art is kept while a live snapshot uses it');
  await assert.rejects(freezeRoomSnapshot(db, r1.id, r1.pool.cards, { now }), 'a snapshot is written once');
  await db.close();
});

test('snapshot write failure: the room is downgraded to the labeled sample, with the reason, before it is published', async () => {
  const now = Date.now();
  const cards = toRoomCards('x', Array.from({ length: 16 }, (_, i) => ({ mint: fakeMint(`c${i}`), symbol: `C${i}`, name: `C${i}`, phase: 'bonding', launched_at: new Date(now - 600_000).toISOString(), price_usd: '0.00003', market_cap_usd: '30000' })), { at: new Date(now) });
  const { room } = createSoloRoom({ name: 'Socio', now, live: { cards, window: '24h' } });
  assert.equal(room.pool.mode, 'live');
  const err = await securePool(room, async () => { throw new Error('connection terminated'); }, () => {});
  assert.equal(err, 'connection terminated');
  assert.equal(room.pool.mode, 'sample'); assert.match(room.pool.note, /could not be saved/); assert.equal(room.pool.cards.length, 16);
  const { room: ok } = createSoloRoom({ name: 'Cupsey', now, live: { cards, window: '24h' } });
  assert.equal(await securePool(ok, async () => {}), null); assert.equal(ok.pool.mode, 'live');
});

test('room store: full room state survives a restart from Postgres; expired rooms are not restored', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-rooms-'));
  try {
    let db = await openDb({ url: '', dir });
    const now = Date.now();
    const { room } = createSoloRoom({ name: 'Socio', now });
    room.picks.push({ n: 1, side: 0, cardId: room.pool.cards[0].id, at: now });
    const { room: dead } = createSoloRoom({ name: 'Cupsey', now: now - 13 * 3600_000 });
    await saveRooms(db, [room, dead]);
    await db.close();
    db = await openDb({ url: '', dir }); // restart
    const back = await loadRooms(db);
    assert.equal(back.length, 1);
    assert.deepEqual(back[0], JSON.parse(JSON.stringify(room)), 'seats, tokens, picks, clock and the frozen pool all come back');
    await prune(db);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM rooms`)).rows[0].n, 1, 'the expired room row is pruned');
    await db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------- retention ----------------
test('prune: every table is bounded; art pinned by a live snapshot survives until that snapshot expires', async () => {
  const db = await mem();
  const now = new Date();
  const [oldCoin] = await seedVerified(db, 1, { now: new Date(now.getTime() - 5 * 86_400_000), prefix: 'old' });
  const [pinned] = await seedVerified(db, 1, { now: new Date(now.getTime() - 5 * 86_400_000), prefix: 'pinned', quote: { img: dexImg(fakeMint('pinned0')) } });
  await db.query(`UPDATE art SET sha256=$2 WHERE mint=$1`, [pinned, 'f'.repeat(64)]);
  await db.query(`INSERT INTO art_blobs (sha256, content_type, data, created_at) VALUES ($1,'image/png',$2,$3)`, ['f'.repeat(64), PNG, now.toISOString()]);
  const [live] = await seedVerified(db, 1, { now, prefix: 'live' });
  await recordEvent(db, { signature: fakeSig('ev-old'), mint: oldCoin, kind: 'create', source: 'fixture', at: new Date(now - 5 * 86_400_000) });
  await recordEvent(db, { signature: fakeSig('unproven'), mint: fakeMint('unproven'), kind: 'create', source: 'pumpportal', at: new Date(now - 2 * 86_400_000) });
  await db.query(`INSERT INTO room_snapshots (room_id, mode, created_at, expires_at) VALUES ('r1','live',$1,$2)`, [now.toISOString(), new Date(now.getTime() + 3600_000).toISOString()]);
  await db.query(`INSERT INTO room_snapshot_cards (room_id, edition, mint, art_sha256, frozen) VALUES ('r1','E1',$1,$2,'{}')`, [pinned, 'f'.repeat(64)]);
  await db.query(`INSERT INTO quotes (mint, pair_address, consistency, reason, observed_at) VALUES ($1,'p','ok','sample',$2)`, [live, new Date(now - 2 * 86_400_000).toISOString()]);
  await db.query(`INSERT INTO chain_sigs (signature, index_name, status, next_at, discovered_at, resolved_at) VALUES ($1,'creates','event',$2,$2,$2), ($3,'creates','pending',$2,$2,NULL)`, [fakeSig('done'), new Date(now - 2 * 86_400_000).toISOString(), fakeSig('open')]);
  await db.query(`INSERT INTO feed_gaps (feed, from_at, to_at, status, created_at) VALUES ('pumpportal',$1,$1,'covered',$1)`, [new Date(now - 8 * 86_400_000).toISOString()]);
  const r = await prune(db, { now });
  const count = async (t) => (await db.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
  assert.equal(r.tokens, 2); assert.equal(r.unproven, 1);
  assert.deepEqual((await db.query(`SELECT mint FROM tokens`)).rows.map((x) => x.mint), [live]);
  assert.equal(await count('quote_latest'), 1); assert.equal(await count('art'), 1);
  assert.equal(await count('token_events'), 0, 'events go with their token');
  assert.deepEqual((await db.query(`SELECT reason FROM quotes`)).rows.map((x) => x.reason), ['first'], 'history older than QUOTE_HISTORY_H goes');
  assert.equal(await count('chain_sigs'), 1, 'resolved signatures go after a day; pending ones stay');
  assert.equal(await count('feed_gaps'), 0);
  const blobs = (await db.query(`SELECT sha256 FROM art_blobs ORDER BY sha256`)).rows.map((x) => x.sha256);
  assert.equal(blobs.length, 2, 'the live coin art and the snapshot-pinned art remain; the old coin art is gone');
  assert.ok(blobs.includes('f'.repeat(64)));
  await prune(db, { now: new Date(now.getTime() + 2 * 3600_000) });
  assert.equal(await count('room_snapshots'), 0, 'an expired snapshot goes ...');
  assert.equal(await count('room_snapshot_cards'), 0);
  assert.ok(!(await db.query(`SELECT sha256 FROM art_blobs`)).rows.some((x) => x.sha256 === 'f'.repeat(64)), '... and then its art is collected');
  await db.close();
});

test('dead curve coins are pruned after a day; coins that reached the curve bar stay for the full window', async () => {
  const db = await mem();
  const now = new Date();
  const [dead] = await seedVerified(db, 1, { now, prefix: 'dead', launchedAgoMs: 30 * 3600_000, art: false, quote: { mc: 2000, fdv: 2000, price: '0.000002' } });
  const [alive] = await seedVerified(db, 1, { now, prefix: 'alive', launchedAgoMs: 30 * 3600_000, art: false });
  const r = await prune(db, { now });
  assert.equal(r.deadCurve, 1);
  assert.deepEqual((await db.query(`SELECT mint FROM tokens`)).rows.map((x) => x.mint), [alive]);
  assert.ok(dead);
  await db.close();
});

// ---------------- ops ----------------
test('provider down: no new quotes, old ones age out, health says so, rooms fall back', async () => {
  const db = await mem();
  const now = new Date();
  await seedVerified(db, 18, { now });
  const r = await runJob(db, 'quotes', () => refreshQuotes(db, downProvider, { now: new Date(now.getTime() + 60_000) }));
  assert.equal(r.quoted, 0); assert.match(r.errors[0], /503/);
  assert.match((await health(db, { now })).failing.quotes.error, /HTTP 503/, 'health names the failing job and why');
  const js = (await db.query(`SELECT runs, failures FROM job_state WHERE job='quotes'`)).rows[0];
  assert.deepEqual([Number(js.runs), Number(js.failures)], [1, 1], 'one row per job, not a row per run');
  const later = new Date(now.getTime() + CFG.freshMs + 1000);
  const h = await health(db, { now: later });
  assert.equal(h.counts.eligible24h, 0); assert.equal(h.counts.stale, 18);
  assert.equal((await buildRoomPool(db, { now: later })).ok, false);
  await db.close();
});

test('restart: state, cursor and snapshots survive; jobs re-run without duplicates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-cat-'));
  try {
    let db = await openDb({ url: '', dir });
    const now = new Date();
    await recordEvent(db, { signature: REAL_SIG, mint: REAL_MINT, kind: 'create', source: 'pumpportal', payload: {}, at: now });
    await db.query(`INSERT INTO feed_checkpoints (feed, last_signature, last_event_at, updated_at) VALUES ('pumpportal',$1,$2,$2)`, [REAL_SIG, now.toISOString()]);
    await db.close();
    db = await openDb({ url: '', dir }); // process restart
    assert.equal((await readCheckpoint(db)).last_signature, REAL_SIG);
    assert.equal((await recordEvent(db, { signature: REAL_SIG, mint: REAL_MINT, kind: 'create', source: 'chain', payload: {}, at: now })).fresh, false);
    await verifyPending(db, rpcFor({ [REAL_SIG]: TX }), { now });
    await verifyPending(db, rpcFor({ [REAL_SIG]: TX }), { now }); // idempotent
    const rows = (await db.query(`SELECT origin_status, supply FROM tokens`)).rows;
    assert.equal(rows.length, 1); assert.equal(rows[0].origin_status, 'verified'); assert.equal(rows[0].supply, '2000000000');
    await db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('graduation via the stream: a real Pump Migrate tx proves origin and phase for a mint we never saw created', async () => {
  const { mint, signature, tx } = MIG;
  assert.equal(verifyMigrationTx(tx, mint).ok, true);
  assert.equal(verifyMigrationTx(tx, fakeMint('nope')).ok, false);
  const db = await mem();
  await recordEvent(db, { ...parsePumpPortal({ txType: 'migrate', mint, signature, pool: 'pump-amm' }), source: 'pumpportal' });
  await verifyPending(db, { ...rpcFor({ [signature]: tx }), getMintInfo: async () => parseMintAccount(MINT_ACCOUNT, mint) });
  const [c] = await listCoins(db, { now: new Date(tx.blockTime * 1000 + 60_000) });
  assert.equal(c.supply, '2000000000'); assert.deepEqual([c.name, c.symbol], ['Zcash 40%', 'Zec']);
  assert.equal(parseMintAccount({ ...MINT_ACCOUNT, owner: '11111111111111111111111111111111' }, mint), null, 'not a token program account');
  assert.equal(c.phase, 'graduated'); assert.equal(c.origin_status, 'verified'); assert.equal(c.launched_at, null);
  await db.close();
});

test('timeline and health: one coin reads back from stored rows; health reports RPC forecast and coverage', async () => {
  const db = await mem();
  const now = new Date();
  const [m] = await seedVerified(db, 1, { now });
  const tl = await coinTimeline(db, m);
  assert.equal(tl.token.origin_status, 'verified'); assert.equal(tl.quotes.history, 1); assert.equal(tl.now.status, 'quoted'); assert.equal(tl.now.selectable, true);
  assert.ok(tl.quotes.latest.pair);
  assert.equal(await coinTimeline(db, fakeMint('nobody')), null);
  const hour = new Date(Math.floor(now / 3600_000) * 3600_000);
  await db.query(`INSERT INTO rpc_usage (hour, process, method, calls, credits) VALUES ($1,'worker','getTransaction',900,950), ($2,'worker','getTransaction',800,850)`, [hour.toISOString(), new Date(hour - 3600_000).toISOString()]);
  const h = await health(db, { now });
  assert.equal(h.rpc.creditsLast24h, 1800); assert.equal(h.rpc.monthlyForecast, 900 * 730);
  await db.close();
});
