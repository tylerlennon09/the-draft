// Live catalog, deterministic: in-memory Postgres (PGlite), recorded upstream shapes, fake clocks.
// No network. The one real transaction (test/fixtures/pump-create-tx.json) was captured from mainnet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/catalog/db.js';
import { verifyCreateTx, verifyMigrationTx, base58Encode, isMint, decodeCreateArgs, PUMP_MINT_AUTHORITY, parseMintAccount } from '../src/catalog/solana.js';
import { normalizeDexPairs, consistency } from '../src/catalog/dex.js';
import { sniffImage, hostAllowed, safeDestination, fetchImage } from '../src/catalog/art.js';
import { recordEvent, verifyPending, refreshQuotes, refreshArt, listCoins, buildRoomPool, freezeRoomSnapshot, readRoomSnapshot, health, logRun, CFG } from '../src/catalog/catalog.js';
import { parsePumpPortal, replayCreates, startFeed, readCheckpoint } from '../src/catalog/feed.js';
import { toRoomCards } from '../src/catalog/cards.js';
import { createSoloRoom } from '../src/room.js';

const TX = JSON.parse(readFileSync(new URL('./fixtures/pump-create-tx.json', import.meta.url), 'utf8'));
const REAL_MINT = 'FZMzcM4EprPXk7k9KaNaGDere1Rug5zhcGUYzYLApump';
const REAL_SIG = TX.transaction.signatures[0];
const LAUNCH = new Date(TX.blockTime * 1000);
const SOL = 'So11111111111111111111111111111111111111112';
const fakeMint = (seed) => base58Encode(createHash('sha256').update(`mint:${seed}`).digest());
const fakeSig = (seed) => base58Encode(Buffer.concat([createHash('sha256').update(`a${seed}`).digest(), createHash('sha256').update(`b${seed}`).digest()]));
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a0d5b1d70000000049454e44ae426082', 'hex');
const PNG2 = Buffer.concat([PNG, Buffer.from([0])]); // different bytes, different sha
const pair = (mint, o = {}) => ({ chainId: 'solana', dexId: 'pumpfun', url: `https://dexscreener.com/solana/p${mint.slice(0, 8)}`, pairAddress: `p${mint.slice(0, 8)}`,
  baseToken: { address: mint, name: o.name ?? 'Coin', symbol: o.symbol ?? 'COIN' }, quoteToken: { address: SOL, symbol: 'SOL' },
  priceUsd: o.price ?? '0.00003', marketCap: o.mc === undefined ? 30000 : o.mc, fdv: o.fdv === undefined ? 30000 : o.fdv, liquidity: { usd: o.liq ?? 9000 },
  volume: { h24: 1200 }, priceChange: { h24: 12.5 }, info: o.img === false ? undefined : { imageUrl: o.img ?? `https://dd.dexscreener.com/ds-data/tokens/solana/${mint}.png` }, ...o.extra });
const provider = (byMint) => ({ name: 'fixture', async quote(mints, { now } = {}) { return { quotes: normalizeDexPairs(mints.flatMap((m) => byMint[m] ?? []), new Set(mints), { observedAt: (now ?? new Date()).toISOString() }), errors: [] }; } });
const downProvider = { name: 'down', async quote(mints) { return { quotes: [], errors: [`tokens/v1 (${mints.length} mints): HTTP 503`] }; } };
const publicDns = async () => [{ address: '104.16.1.1', family: 4 }];
const fakeFetch = (map) => async (url) => {
  const body = map[url]; if (!body) return new Response('nope', { status: 404 });
  return new Response(body, { status: 200, headers: { 'content-type': typeof body === 'string' ? 'application/json' : 'image/png' } });
};
const rpcFor = (txs) => ({ async getTransaction(sig) { return txs[sig] ?? null; }, async getSignaturesForAddress() { return []; } });

const sym = (phase, i) => `${phase === 'graduated' ? 'GX' : 'FX'}${i}`;
/** Seed n verified, quoted, art-cached coins directly (pool-size tests). */
async function seedVerified(db, n, { now, phase = 'bonding', launchedAgoMs = 600_000 } = {}) {
  const mints = [];
  for (let i = 0; i < n; i++) {
    const mint = fakeMint(`${phase}${i}`); mints.push(mint);
    const t = new Date(now - launchedAgoMs - i * 1000).toISOString();
    await db.query(`INSERT INTO tokens (mint, name, symbol, origin, origin_status, origin_signature, launched_at, phase, migrated_at, detected_at, detected_via, updated_at)
      VALUES ($1,$2,$3,'pump','verified',$4,$5,$6,$7,$5,'fixture',$5)`, [mint, `Fixture ${phase} ${i}`, sym(phase, i), fakeSig(mint), t, phase, phase === 'graduated' ? new Date(now - 3600_000 - i * 1000).toISOString() : null]);
  }
  await refreshQuotes(db, provider(Object.fromEntries(mints.map((m, i) => [m, [pair(m, { symbol: sym(phase, i) })]]))), { now });
  return mints;
}

test('origin proof: the real Pump create tx verifies this exact mint and nothing else', () => {
  const v = verifyCreateTx(TX, REAL_MINT);
  assert.equal(v.ok, true);
  assert.equal(v.launchedAt, LAUNCH.toISOString());
  assert.deepEqual([v.name, v.symbol], ['Freaky ah', 'kittylick'], 'identity read from the on-chain instruction');
  assert.equal(v.supply, '2000000000', 'this launch is in mayhem mode: two 1B mintTo calls, matching getTokenSupply on chain');
  assert.equal(verifyCreateTx(TX, fakeMint('other')).ok, false);
  assert.equal(verifyCreateTx({ ...TX, meta: { ...TX.meta, err: { InstructionError: [0, 'Custom'] } } }, REAL_MINT).reason, 'transaction failed');
  assert.equal(verifyCreateTx(null, REAL_MINT).reason, 'transaction not found');
  // Same mint suffix "pump", no Pump program: never inferred from the address.
  const noPump = { ...TX, meta: { ...TX.meta, logMessages: TX.meta.logMessages.filter((l) => !l.includes('Instruction: Create')) } };
  assert.equal(verifyCreateTx(noPump, REAL_MINT).ok, false);
  assert.equal(verifyMigrationTx(TX, REAL_MINT).ok, false, 'a create is not a migration');
  assert.ok(isMint(REAL_MINT) && !isMint(REAL_MINT.replace('F', '0')));
  assert.equal(decodeCreateArgs('1'), null);
});

test('quotes: exact base mint, duplicate symbols kept apart, deterministic pool choice, FDV separate', () => {
  const a = fakeMint('a'), b = fakeMint('b');
  const pairs = [
    pair(a, { symbol: 'DUP', liq: 500, extra: { pairAddress: 'thinpool' } }),
    pair(a, { symbol: 'DUP', liq: 9000, extra: { pairAddress: 'zzz-liquid' } }),
    pair(a, { symbol: 'DUP', liq: 9000, extra: { pairAddress: 'aaa-liquid' } }),
    pair(b, { symbol: 'DUP', mc: null, fdv: 50000, price: '0.00005', liq: 4000 }),
    // Our mint as the QUOTE token of someone else's pair: must not be read as our price.
    { ...pair(fakeMint('x')), quoteToken: { address: a } },
    // Unknown quote token: ignored.
    { ...pair(a, { liq: 99999 }), quoteToken: { address: fakeMint('weird') }, pairAddress: 'weird' },
  ];
  const q = normalizeDexPairs(pairs, new Set([a, b]));
  const qa = q.find((x) => x.mint === a), qb = q.find((x) => x.mint === b);
  assert.equal(qa.pair_address, 'aaa-liquid', 'liquid first, then highest liquidity, then pair address');
  assert.equal(normalizeDexPairs([...pairs].reverse(), new Set([a, b])).find((x) => x.mint === a).pair_address, 'aaa-liquid', 'order-independent');
  assert.equal(qb.market_cap_usd, null); assert.equal(qb.fdv_usd, '50000'); assert.equal(qb.consistency, 'ok'); assert.match(qb.consistency_note, /FDV only/);
  assert.equal(q.length, 2);
});

test('quotes: a market cap that does not match price x 1B supply is flagged, not drafted', () => {
  assert.equal(consistency({ price_usd: '0.00003', market_cap_usd: '30000', fdv_usd: '30000' }).consistency, 'ok');
  const bad = consistency({ price_usd: '0.00003', market_cap_usd: '300000', fdv_usd: '300000' });
  assert.equal(bad.consistency, 'mismatch'); assert.match(bad.note, /not 1B/);
  assert.equal(consistency({ price_usd: null, market_cap_usd: '1', fdv_usd: '1' }).consistency, 'partial');
  // Mayhem mode: 2B minted on chain, but the provider priced it as 1B -> its FDV is half the real one.
  const mayhem = consistency({ price_usd: '0.0001274', market_cap_usd: '127471.58', fdv_usd: '127471.58' }, { supply: '2000000000' });
  assert.equal(mayhem.consistency, 'mismatch'); assert.match(mayhem.note, /not the 2,000,000,000 minted on chain/);
  assert.equal(consistency({ price_usd: '0.0001274', market_cap_usd: '127471.58', fdv_usd: '254943.16' }, { supply: '2000000000' }).consistency, 'ok');
});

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

test('pipeline: a fresh coin goes detected -> verified -> quoted with same-mint art -> selectable', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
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
  assert.equal(c.launched_at.toISOString(), LAUNCH.toISOString(), 'age comes from the launch tx, not a pair');

  const t1 = new Date(t0.getTime() + 60_000);
  const dexImg = `https://dd.dexscreener.com/ds-data/tokens/solana/${REAL_MINT}.png`;
  // This real launch minted 2B (mayhem mode). A provider FDV priced as 1B is caught, not drafted ...
  await refreshQuotes(db, provider({ [REAL_MINT]: [pair(REAL_MINT, { symbol: 'kittylick', img: dexImg })] }), { now: t0 });
  [c] = await listCoins(db, { now: t0 });
  assert.equal(c.status, 'flagged'); assert.match(c.why, /2,000,000,000 minted on chain/); assert.equal(c.selectable, false);
  // ... and a quote whose FDV matches the minted supply goes through.
  await refreshQuotes(db, provider({ [REAL_MINT]: [pair(REAL_MINT, { symbol: 'kittylick', img: dexImg, fdv: 60000 })] }), { now: t1 });
  await refreshArt(db, { now: t1, fetchOpts: { resolve: publicDns, fetchImpl: fakeFetch({ [dexImg]: PNG }) } });
  [c] = await listCoins(db, { now: t1 });
  assert.equal(c.status, 'quoted'); assert.equal(c.selectable, true);
  assert.equal(c.art_status, 'cached'); assert.equal(c.art_origin, 'dex');
  assert.equal(c.art_sha256, createHash('sha256').update(PNG).digest('hex'));
  assert.equal(c.price_usd, '0.00003'); assert.equal(c.market_cap_usd, '30000');

  // Freshness cutoff: the same quote six minutes later is stale and leaves the live draft.
  const late = (await listCoins(db, { now: new Date(t1.getTime() + CFG.freshMs + 60_000) }))[0];
  assert.equal(late.status, 'stale'); assert.equal(late.selectable, false);
  await db.close();
});

test('art fallback: no DEX image -> on-chain metadata image; nothing anywhere -> explicit missing', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  const [m1, m2] = await seedVerified(db, 2, { now });
  await db.query(`UPDATE tokens SET metadata_uri='https://ipfs.io/ipfs/meta1' WHERE mint=$1`, [m1]);
  await refreshQuotes(db, provider({ [m1]: [pair(m1, { img: false })], [m2]: [pair(m2, { img: false })] }), { now });
  await refreshArt(db, { now, fetchOpts: { resolve: publicDns, fetchImpl: fakeFetch({ 'https://ipfs.io/ipfs/meta1': JSON.stringify({ image: 'https://ipfs.io/ipfs/img1' }), 'https://ipfs.io/ipfs/img1': PNG }) } });
  const rows = Object.fromEntries((await listCoins(db, { now })).map((c) => [c.mint, c]));
  assert.equal(rows[m1].art_status, 'cached'); assert.equal(rows[m1].art_origin, 'metadata');
  assert.equal(rows[m2].art_status, 'missing'); assert.equal(rows[m2].selectable, true, 'missing art shows a placeholder, the coin stays playable');
  await db.close();
});

test('art: a rate-limited IPFS gateway fails over; an off-allowlist metadata host is rejected, not fetched', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  const [m1, m2] = await seedVerified(db, 2, { now });
  await db.query(`UPDATE tokens SET metadata_uri='https://ipfs.io/ipfs/meta1' WHERE mint=$1`, [m1]);
  await db.query(`UPDATE tokens SET metadata_uri='https://meta.example-launcher.io/data/1' WHERE mint=$1`, [m2]);
  await refreshQuotes(db, provider({ [m1]: [pair(m1, { img: false })], [m2]: [pair(m2, { img: false })] }), { now });
  const seen = [];
  const map = { 'https://gateway.pinata.cloud/ipfs/meta1': JSON.stringify({ image: 'ipfs://img1' }), 'https://gateway.pinata.cloud/ipfs/img1': PNG };
  const fetchImpl = async (url, init) => { seen.push(url); if (new URL(url).hostname === 'ipfs.io') return new Response('slow down', { status: 429 }); return fakeFetch(map)(url, init); };
  await refreshArt(db, { now, fetchOpts: { resolve: publicDns, fetchImpl } });
  const rows = Object.fromEntries((await listCoins(db, { now })).map((c) => [c.mint, c]));
  assert.equal(rows[m1].art_status, 'cached', 'ipfs.io 429 -> pinata gateway');
  assert.equal(rows[m2].art_status, 'rejected'); assert.match(rows[m2].art_error, /host not allowed/);
  assert.ok(!seen.some((u) => u.includes('example-launcher')), 'the off-allowlist host is never contacted');
  const { candidateUrls } = await import('../src/catalog/art.js');
  const cid = 'bafkreigatkqmeatabyrixhazccdktn6upvtlkpdleha3i6xbjfpkizby44';
  const viaUnlisted = candidateUrls(`https://ipfs.filebase.io/ipfs/${cid}`);
  assert.ok(viaUnlisted.length && viaUnlisted.every((u) => !u.includes('filebase')), 'an IPFS link on an unlisted gateway is fetched from ours instead');
  assert.equal(viaUnlisted[0], `https://pump.mypinata.cloud/ipfs/${cid}`);
  assert.deepEqual(candidateUrls('https://meta.example-launcher.io/ipfs/short'), ['https://meta.example-launcher.io/ipfs/short'], 'not a CID: left alone (and refused by the allowlist)');
  assert.equal(rows[m2].selectable, true, 'the coin stays playable with a placeholder');
  // A DEX image appearing later replaces the placeholder.
  await refreshQuotes(db, provider({ [m2]: [pair(m2)] }), { now });
  await refreshArt(db, { now, fetchOpts: { resolve: publicDns, fetchImpl: fakeFetch({ [`https://dd.dexscreener.com/ds-data/tokens/solana/${m2}.png`]: PNG }) } });
  const after = (await listCoins(db, { now })).find((c) => c.mint === m2);
  assert.equal(after.art_status, 'cached'); assert.equal(after.art_origin, 'dex');
  await db.close();
});

test('room snapshot: a started room keeps its exact values and art; the next room sees the change', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  const mints = await seedVerified(db, 18, { now });
  await refreshArt(db, { now, fetchOpts: { resolve: publicDns, fetchImpl: fakeFetch(Object.fromEntries(mints.map((m) => [`https://dd.dexscreener.com/ds-data/tokens/solana/${m}.png`, PNG]))) } });
  const p1 = await buildRoomPool(db, { now });
  assert.equal(p1.ok, true); assert.equal(p1.cards.length, 18);
  const { room: r1 } = createSoloRoom({ name: 'Socio', now: now.getTime(), live: { cards: toRoomCards('r1', p1.cards, { at: now }), window: p1.window } });
  await freezeRoomSnapshot(db, r1.id, r1.pool.cards, { now });
  const target = r1.pool.cards[0], before = JSON.stringify(r1.pool);

  // The coin moves and changes its art.
  const later = new Date(now.getTime() + 60_000);
  await refreshQuotes(db, provider(Object.fromEntries(mints.map((m) => [m, [pair(m, m === target.live.mint ? { price: '0.00006', mc: 60000, fdv: 60000 } : {})]]))), { now: later });
  await db.query(`DELETE FROM art WHERE mint=$1`, [target.live.mint]);
  await refreshArt(db, { now: later, fetchOpts: { resolve: publicDns, fetchImpl: fakeFetch({ [`https://dd.dexscreener.com/ds-data/tokens/solana/${target.live.mint}.png`]: PNG2 }) } });

  assert.equal(JSON.stringify(r1.pool), before, 'room 1 in memory unchanged');
  const stored = (await readRoomSnapshot(db, r1.id)).find((c) => c.live.mint === target.live.mint);
  assert.equal(stored.live.priceUsd, '0.00003'); assert.equal(stored.live.artSha256, target.live.artSha256);
  const p2 = await buildRoomPool(db, { now: later });
  const next = toRoomCards('r2', p2.cards, { at: later }).find((c) => c.live.mint === target.live.mint);
  assert.equal(next.live.priceUsd, '0.00006'); assert.equal(next.live.marketCapUsd, '60000');
  assert.notEqual(next.live.artSha256, target.live.artSha256, 'new room gets the new art');
  assert.ok((await db.query(`SELECT 1 FROM art_blobs WHERE sha256=$1`, [target.live.artSha256])).rows.length, 'old room art still served');
  await assert.rejects(freezeRoomSnapshot(db, r1.id, r1.pool.cards, { now }), 'a snapshot is written once');
  await db.close();
});

test('thin catalog: fewer than 16 eligible -> explicit reason, room falls back to the labeled sample', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  await seedVerified(db, 5, { now });
  const p = await buildRoomPool(db, { now });
  assert.equal(p.ok, false); assert.match(p.reason, /Only 5 verified/);
  const { room } = createSoloRoom({ name: 'Socio', now: now.getTime(), live: { reason: p.reason } });
  assert.equal(room.pool.mode, 'sample'); assert.match(room.pool.note, /Only 5/); assert.equal(room.pool.cards.length, 16);
  await db.close();
});

test('pool mix: 24h window first, recent graduates represented, widen to 72h only when thin', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  await seedVerified(db, 14, { now });
  await seedVerified(db, 6, { now, phase: 'graduated', launchedAgoMs: 40 * 3600_000 });
  const p = await buildRoomPool(db, { now });
  assert.equal(p.ok, true); assert.equal(p.window, '24h');
  assert.equal(p.cards.filter((c) => c.phase === 'graduated').length, 6);
  assert.equal(p.cards.length, 20);
  await db.close();
});

test('provider down: no new quotes, old ones age out, health says so, rooms fall back', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  await seedVerified(db, 18, { now });
  const r = await logRun(db, 'quotes', () => refreshQuotes(db, downProvider, { now: new Date(now.getTime() + 60_000) }));
  assert.equal(r.quoted, 0); assert.match(r.errors[0], /503/);
  assert.match((await health(db, { now })).failing.quotes.error, /HTTP 503/, 'health names the failing job and why');
  const later = new Date(now.getTime() + CFG.freshMs + 1000);
  const h = await health(db, { now: later });
  assert.equal(h.counts.selectable, 0); assert.equal(h.counts.stale, 18);
  assert.equal((await buildRoomPool(db, { now: later })).ok, false);
  await db.close();
});

test('feed: disconnect -> backoff reconnect -> bounded replay from the cursor, deduplicated, gap recorded', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const sockets = [];
  class FakeWS { constructor() { sockets.push(this); this.sent = []; setTimeout(() => this.onopen?.(), 0); } send(m) { this.sent.push(JSON.parse(m)); } close() { setTimeout(() => this.onclose?.(), 0); } emit(o) { return this.onmessage?.({ data: JSON.stringify(o) }); } }
  const missedMint = REAL_MINT, missedSig = REAL_SIG;
  const seenMint = fakeMint('seen'), seenSig = fakeSig('seen');
  const rpc = { calls: [], async getSignaturesForAddress(addr, opts) { this.calls.push({ addr, ...opts }); return [{ signature: missedSig, err: null }, { signature: seenSig, err: null }]; }, async getTransaction(sig) { return sig === missedSig ? TX : null; } };
  const feed = startFeed(db, { rpc, WebSocketImpl: FakeWS, log: () => {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(sockets[0].sent.map((m) => m.method), ['subscribeNewToken', 'subscribeMigration'], 'one stream: creates + migrations, no trade subscriptions');
  await sockets[0].emit({ txType: 'create', mint: seenMint, signature: seenSig, name: 'Seen', symbol: 'SEEN', uri: 'https://ipfs.io/ipfs/x' });
  await sockets[0].emit({ txType: 'create', mint: 'not-a-mint', signature: 'x' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await readCheckpoint(db)).last_signature, seenSig);
  sockets[0].close(); // provider drops us
  await new Promise((r) => setTimeout(r, 1700)); // first backoff is ~1 s
  assert.equal(sockets.length, 2, 'reconnected');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(rpc.calls[0].addr, PUMP_MINT_AUTHORITY); assert.equal(rpc.calls[0].until, seenSig, 'replay is anchored at the saved cursor');
  const evs = (await db.query(`SELECT signature, source FROM token_events ORDER BY received_at`)).rows;
  assert.deepEqual(evs.map((e) => e.source).sort(), ['pumpportal', 'replay']);
  const gap = (await db.query(`SELECT * FROM feed_gaps`)).rows[0];
  assert.equal(gap.status, 'replayed'); assert.equal(gap.replayed, 1); assert.match(gap.note, /migrations/);
  const [replayed] = (await listCoins(db, { now: new Date(LAUNCH.getTime() + 60_000) })).filter((c) => c.mint === missedMint);
  assert.equal(replayed.origin_status, 'verified', 'a replayed create is proven from the same tx');
  feed.stop(); await db.close();
});

test('replay without a cursor or with a failing RPC is reported as partial or unreplayed, never silent', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const r1 = await replayCreates(db, { async getSignaturesForAddress() { throw new Error('429 Too Many Requests'); } }, { untilSignature: fakeSig('c') });
  assert.equal(r1.complete, false); assert.match(r1.error, /429/);
  const r2 = await replayCreates(db, { async getSignaturesForAddress() { return []; }, async getTransaction() { return null; } }, { untilSignature: null });
  assert.equal(r2.complete, false, 'no cursor: we cannot know the gap was covered');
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
    assert.equal((await recordEvent(db, { signature: REAL_SIG, mint: REAL_MINT, kind: 'create', source: 'replay', payload: {}, at: now })).fresh, false);
    await verifyPending(db, rpcFor({ [REAL_SIG]: TX }), { now });
    await verifyPending(db, rpcFor({ [REAL_SIG]: TX }), { now }); // idempotent
    const rows = (await db.query(`SELECT origin_status, origin_attempts FROM tokens`)).rows;
    assert.equal(rows.length, 1); assert.equal(rows[0].origin_status, 'verified'); assert.equal(rows[0].origin_attempts, 1);
    await db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('graduation: a real Pump Migrate tx proves origin and phase for a mint we never saw created', async () => {
  const { mint, signature, tx } = JSON.parse(readFileSync(new URL('./fixtures/pump-migrate-tx.json', import.meta.url), 'utf8'));
  const MINT_ACCOUNT = JSON.parse(readFileSync(new URL('./fixtures/pump-mint-account.json', import.meta.url), 'utf8')).value; // real getAccountInfo for this mint
  assert.equal(verifyMigrationTx(tx, mint).ok, true);
  assert.equal(verifyMigrationTx(tx, fakeMint('nope')).ok, false);
  const db = await openDb({ url: '', dir: 'memory://' });
  await recordEvent(db, { ...parsePumpPortal({ txType: 'migrate', mint, signature, pool: 'pump-amm' }), source: 'pumpportal' });
  await verifyPending(db, { ...rpcFor({ [signature]: tx }), getMintInfo: async () => parseMintAccount(MINT_ACCOUNT, mint) });
  const [c] = await listCoins(db, { now: new Date(tx.blockTime * 1000 + 60_000) });
  assert.equal(c.supply, '2000000000', 'a graduate first seen at migration gets its supply from the chain (this one is a 2B mayhem coin)');
  assert.deepEqual([c.name, c.symbol], ['Zcash 40%', 'Zec'], '... and its name from the Token-2022 metadata on the mint');
  assert.equal(parseMintAccount({ ...MINT_ACCOUNT, owner: '11111111111111111111111111111111' }, mint), null, 'not a token program account');
  assert.equal(c.phase, 'graduated'); assert.equal(c.origin_status, 'verified'); assert.equal(c.launched_at, null, 'no launch evidence: age stays unknown, not guessed from a pair');
  await db.close();
});

test('chain poller: walks the create index from its own cursor; an RPC failure keeps the cursor', async () => {
  const { pollChainCreates } = await import('../src/catalog/feed.js');
  const db = await openDb({ url: '', dir: 'memory://' });
  const older = fakeSig('older');
  const ok = { calls: [], async getSignaturesForAddress(a, o) { this.calls.push(o); return [{ signature: REAL_SIG, err: null }, { signature: older, err: { x: 1 } }]; }, async getTransaction(s) { return s === REAL_SIG ? TX : null; } };
  const r1 = await pollChainCreates(db, ok);
  assert.equal(r1.replayed, 1); assert.equal(ok.calls[0].until, undefined);
  const cp = (await db.query(`SELECT last_signature FROM feed_checkpoints WHERE feed='chain-creates'`)).rows[0];
  assert.equal(cp.last_signature, REAL_SIG);
  const bad = { calls: [], async getSignaturesForAddress(a, o) { this.calls.push(o); throw new Error('429'); } };
  await pollChainCreates(db, bad);
  assert.equal(bad.calls[0].until, REAL_SIG, 'resumes from the cursor');
  assert.equal((await db.query(`SELECT last_signature FROM feed_checkpoints WHERE feed='chain-creates'`)).rows[0].last_signature, REAL_SIG, 'cursor not advanced on error');
  assert.equal((await pollChainCreates(db, ok)).replayed, 0, 'already known: no duplicate');
  await db.close();
});

test('timeline: one coin reads back detected -> verified -> quoted -> art from stored rows', async () => {
  const { coinTimeline } = await import('../src/catalog/catalog.js');
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  const [m] = await seedVerified(db, 1, { now });
  const tl = await coinTimeline(db, m);
  assert.equal(tl.token.origin_status, 'verified'); assert.equal(tl.quotes.count, 1); assert.equal(tl.now.status, 'quoted'); assert.equal(tl.now.selectable, true);
  assert.equal(await coinTimeline(db, fakeMint('nobody')), null);
  await db.close();
});

test('room pool: one card per ticker (largest cap wins) and filtered names stay out', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  const mints = await seedVerified(db, 20, { now });
  // Three copycats share a ticker; one coin has a slur for a ticker.
  await db.query(`UPDATE tokens SET symbol='KITTY', name='Copy' WHERE mint = ANY($1)`, [mints.slice(0, 3)]);
  await db.query(`UPDATE tokens SET symbol='FAG' WHERE mint=$1`, [mints[3]]);
  await refreshQuotes(db, provider(Object.fromEntries(mints.map((m, i) => [m, [pair(m, { symbol: i < 3 ? 'KITTY' : sym('bonding', i), extra: i === 1 ? { marketCap: 90000, fdv: 90000, priceUsd: '0.00009' } : {} })]]))), { now });
  const p = await buildRoomPool(db, { now });
  assert.equal(p.ok, true);
  const kitty = p.cards.filter((c) => c.symbol === 'KITTY');
  assert.equal(kitty.length, 1); assert.equal(kitty[0].mint, mints[1], 'the largest-cap copy is the one kept');
  assert.ok(!p.cards.some((c) => c.mint === mints[3]), 'a filtered name never reaches a room');
  assert.equal(p.cards.length, 17);
  await db.close();
});

test('hot set: the newest launches and the biggest older coins both keep getting quotes', async () => {
  const db = await openDb({ url: '', dir: 'memory://' });
  const now = new Date();
  const old = await seedVerified(db, 3, { now, launchedAgoMs: 6 * 3600_000 });
  // The biggest older coin has a large cap; then a flood of newer launches fills the "newest" half.
  await refreshQuotes(db, provider({ [old[0]]: [pair(old[0], { symbol: sym('bonding', 0), mc: 900000, fdv: 900000, price: '0.0009' })] }), { now });
  const fresh = [];
  for (let i = 0; i < CFG.hotLimit; i++) {
    const mint = fakeMint(`flood${i}`); fresh.push(mint);
    await db.query(`INSERT INTO tokens (mint, name, symbol, origin, origin_status, origin_signature, launched_at, detected_at, detected_via, updated_at) VALUES ($1,'F',$2,'pump','verified',$3,$4,$4,'fixture',$4)`,
      [mint, `FL${i}`, fakeSig(mint), new Date(now - i * 1000).toISOString()]);
  }
  const asked = [];
  await refreshQuotes(db, { name: 'spy', async quote(mints) { asked.push(...mints); return { quotes: [], errors: [] }; } }, { now });
  assert.equal(asked.length, CFG.hotLimit / 2 + 3, 'newest half, plus every older coin with a known cap (3 here)');
  assert.equal(new Set(asked).size, asked.length, 'no mint asked twice');
  assert.ok(asked.includes(old[0]), 'the largest older coin is still re-quoted');
  assert.ok(asked.includes(fresh[0]), 'the newest launch is quoted');
  await db.close();
});
