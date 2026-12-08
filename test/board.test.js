// Live draft board: Pump origin by PDA, mint identity, ranking, freshness and failure, tiers, room snapshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base58Encode, bondingCurveOf, isMint, isOnCurve, base58Decode, PUMP_PROGRAM } from '../src/board/solana.js';
import { rankCoins, boardFrom, createBoardService, BOARD_SIZE, money } from '../src/board/board.js';
import { sniffImage, artHostAllowed } from '../src/board/sources.js';
import { freezePool, FROZEN_BOARD, useBoardSource } from '../src/pool.js';
import { createSoloRoom, createRoom, joinRoom, pick, tick } from '../src/room.js';
import { TIERS, TIER_SLOTS, TOP_TIER_LIMIT, tierAt, loadoutOf } from '../public/tiers.js';
import { arenaRole } from '../public/roles.js';

// Real mainnet fixtures (checked against the public RPC on 2026-12-07): GORF's bonding curve is owned by Pump.
const GORF = 'JAjjRZ83YPtFF1VsR5g8UY7aYnXZdQi32Yzk1GVZpump';
const GORF_CURVE = '7zBJErFwbh2SPQJfNzcpzptbkrZAVVqWuUTK8BiJh2Ct';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

test('solana: the Pump bonding-curve PDA is derived exactly, and it is off the ed25519 curve', () => {
  assert.equal(bondingCurveOf(GORF), GORF_CURVE);
  assert.equal(isOnCurve(base58Decode(GORF_CURVE)), false);
  assert.ok(isMint(GORF) && isMint(USDC));
  assert.ok(!isMint('GORF') && !isMint(GORF + 'x') && !isMint('0OIl' + GORF.slice(4)));
});

// ---------- fake sources ----------
const mintOf = (i) => base58Encode(createHash('sha256').update('coin' + i).digest());
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function fakeMarket(n = 24, { pumpEvery = () => true, cap = (i) => 5e6 / (i + 1), liq = () => 50_000, ticker = (i) => `C${i}`, imageFor = (i) => `https://assets.geckoterminal.com/c${i}.png`, down = false } = {}) {
  const coins = Array.from({ length: n }, (_, i) => ({ i, mint: mintOf(i), pump: pumpEvery(i) }));
  const supply = 1e9, decimals = 6;
  const calls = { gt: 0, rpc: 0, ds: 0, art: 0 };
  const json = async (url, init) => {
    if (down) throw new Error('network down');
    if (url.includes('geckoterminal')) {
      calls.gt++;
      if (!url.includes('pumpswap') || !url.includes('tx_count') || !url.endsWith('page=1')) return { data: [], included: [] };
      return {
        data: coins.map((c) => ({ attributes: { reserve_in_usd: String(liq(c.i)) }, relationships: { dex: { data: { id: 'pumpswap' } }, base_token: { data: { id: 'solana_' + c.mint } } } })),
        included: coins.map((c) => ({ type: 'token', id: 'solana_' + c.mint, attributes: { name: 'Coin ' + c.i, symbol: ticker(c.i), image_url: imageFor(c.i) } })),
      };
    }
    if (url.includes('dexscreener')) {
      calls.ds++;
      const mints = url.split('/').pop().split(',');
      return mints.map((m) => { const c = coins.find((x) => x.mint === m); return { baseToken: { address: m, name: 'Coin ' + c.i, symbol: ticker(c.i) }, quoteToken: { symbol: 'SOL' }, priceUsd: String(cap(c.i) / supply), liquidity: { usd: liq(c.i) }, pairAddress: 'pair' + c.i, dexId: 'pumpswap', info: { imageUrl: imageFor(c.i) } }; });
    }
    calls.rpc++;
    const [keys] = JSON.parse(init.body).params;
    const value = keys.map((k) => {
      const byCurve = coins.find((c) => bondingCurveOf(c.mint) === k);
      if (byCurve) { if (!byCurve.pump) return null; const d = Buffer.alloc(49); d[48] = 1; return { owner: PUMP_PROGRAM, data: [d.toString('base64'), 'base64'] }; }
      const b = Buffer.alloc(9); b.writeBigUInt64LE(BigInt(supply * 10 ** decimals)); b[8] = decimals; return { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: [b.toString('base64'), 'base64'] };
    });
    return { result: { value } };
  };
  const raw = async () => { calls.art++; if (down) throw new Error('down'); return { headers: new Map([['content-length', String(PNG.length)]]), arrayBuffer: async () => PNG }; };
  return { http: { json, raw }, calls, coins };
}

const quiet = () => {};

test('board: Pump-verified coins by mint, top 16 by cap, art cached, caps from price × supply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dn-board-'));
  const m = fakeMarket(24, { pumpEvery: (i) => i !== 0 }); // the biggest "coin" is not Pump-launched
  let t = Date.parse('2026-12-07T12:00:00Z');
  const svc = createBoardService({ dataDir: dir, http: m.http, now: () => t, log: quiet, env: {} });
  assert.equal(svc.current().status, 'fallback', 'before any refresh new drafts get the labeled frozen board');
  await svc.refresh();
  const cur = svc.current();
  assert.equal(cur.status, 'live'); assert.equal(cur.board.cards.length, BOARD_SIZE);
  assert.ok(!cur.board.cards.some((c) => c.mint === mintOf(0)), 'non-Pump mint never reaches the board');
  assert.equal(cur.board.cards[0].mint, mintOf(1));
  assert.equal(Number(cur.board.cards[0].marketCapUsd), Math.round(5e6 / 2));
  for (const c of cur.board.cards) {
    assert.match(c.art, /^\/board-art\/[a-f0-9]{16}\.png$/);
    assert.ok(existsSync(join(dir, 'board-art', c.art.split('/').pop())));
    assert.equal(c.originProof.bondingCurve, bondingCurveOf(c.mint));
  }
  // A restart reads the last good board from disk.
  const again = createBoardService({ dataDir: dir, http: fakeMarket(0, { down: true }).http, now: () => t, log: quiet, env: {} });
  assert.equal(again.current().status, 'live');
});

test('board: ticker collisions keep one coin (deeper liquidity); thin pools, unknown caps and majors are rejected', () => {
  const at = 0;
  const mk = (i, o = {}) => ({ mint: mintOf(i), gtSymbol: o.t ?? `C${i}`, gtImage: 'https://assets.geckoterminal.com/x.png' });
  const candidates = [mk(1), mk(2), mk(3), mk(4), mk(5), mk(1)];
  const verified = new Map([1, 2, 3, 4, 5].map((i) => [mintOf(i), { supply: i === 4 ? NaN : 1e9, graduated: true, bondingCurve: 'x' }]));
  const q = (i, sym, price, liq) => [mintOf(i), { symbol: sym, name: sym, priceUsd: price, liquidityUsd: liq, image: null }];
  const quoted = new Map([q(1, 'DUPE', 1e-3, 40_000), q(2, 'DUPE', 2e-3, 90_000), q(3, 'THIN', 1e-3, 500), q(4, 'NOSUP', 1e-3, 50_000), q(5, 'USDC', 1e-3, 50_000)]);
  const { coins, rejected } = rankCoins({ candidates, verified, quoted, at, minLiquidityUsd: 10_000 });
  assert.deepEqual(coins.map((c) => c.mint), [mintOf(2)], 'one $DUPE, the deeper one; mint is the identity');
  assert.equal(rejected.ticker, 1); assert.equal(rejected.thin, 1); assert.equal(rejected.unknownCap, 1); assert.equal(rejected.name, 1);
  assert.equal(money(null), 'Unknown', 'unknown cap is never shown as $0');
});

test('board: a failed refresh keeps the last good board (stale), backs off, and falls back past the stale window', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dn-board-'));
  let t = Date.parse('2026-12-07T12:00:00Z'); const logs = [];
  const ok = fakeMarket(20);
  const svc = createBoardService({ dataDir: dir, http: ok.http, now: () => t, log: (l) => logs.push(l), env: { BOARD_STALE_MIN: '60' } });
  await svc.refresh();
  const first = svc.current().board;
  ok.http.json = async () => { throw new Error('GeckoTerminal HTTP 429'); };
  t += 20 * 60_000; await svc.refresh();
  let cur = svc.current();
  assert.equal(cur.status, 'stale'); assert.equal(cur.board, first, 'same board keeps serving'); assert.equal(cur.updatedAt, first.fetchedAt, '"updated" stays at the real refresh time');
  assert.match(cur.lastError, /every GeckoTerminal list failed|429/);
  t += 50 * 60_000; cur = svc.current();
  assert.equal(cur.status, 'fallback'); assert.equal(cur.board, null, 'no frozen board passed in this test');
  assert.ok(logs.some((l) => l.includes('refresh failed')) && !logs.some((l) => /api-key|token=/i.test(l)));
});

test('board: fewer than 16 valid coins is a failed refresh, never a short board', async () => {
  const svc = createBoardService({ dataDir: mkdtempSync(join(tmpdir(), 'dn-board-')), http: fakeMarket(20, { liq: (i) => (i < 10 ? 50_000 : 100) }).http, log: quiet, env: {} });
  await svc.refresh();
  assert.equal(svc.current().status, 'fallback'); assert.match(svc.current().lastError, /only 10 coins/);
});

test('board: BOARD_LIVE=0 serves the frozen board and makes no requests', async () => {
  const m = fakeMarket(20);
  const svc = createBoardService({ dataDir: null, frozen: FROZEN_BOARD, http: m.http, log: quiet, env: { BOARD_LIVE: '0' } });
  svc.start(); svc.stop();
  assert.equal(svc.current().status, 'fallback'); assert.equal(svc.current().board, FROZEN_BOARD);
  assert.equal(m.calls.gt + m.calls.rpc + m.calls.ds, 0);
});

test('art: magic bytes and the host allowlist decide, not the URL extension', () => {
  assert.equal(sniffImage(PNG), 'png');
  assert.equal(sniffImage(Buffer.from('<svg onload=alert(1)>')), null);
  assert.ok(artHostAllowed('https://assets.geckoterminal.com/a.png'));
  for (const bad of ['http://assets.geckoterminal.com/a.png', 'https://evil.example/a.png', 'https://user@cdn.dexscreener.com/a', 'https://127.0.0.1/a.png', 'https://cdn.dexscreener.com:8443/a']) assert.ok(!artHostAllowed(bad), bad);
});

// ---------- tiers ----------
test('tiers: cutoffs by cap rank (4 Red Sweep, 6 Flush, 6 Wick) and every tier mixes roles', () => {
  assert.deepEqual([0, 3, 4, 9, 10, 15].map(tierAt), ['sweep', 'sweep', 'flush', 'flush', 'wick', 'wick']);
  assert.equal(TIER_SLOTS.sweep + TIER_SLOTS.flush + TIER_SLOTS.wick, 16);
  const pool = freezePool('tier', 0, FROZEN_BOARD);
  const caps = pool.cards.map((c) => Number(c.live.marketCapUsd));
  assert.deepEqual(caps, [...caps].sort((a, b) => b - a), 'board order is cap order');
  pool.cards.forEach((c, i) => {
    assert.equal(c.tier, tierAt(i)); assert.equal(c.rank, i + 1);
    assert.deepEqual(c.loadout, { ...TIERS[c.tier].attack }, 'the loadout the arena equips is the tier table');
    assert.deepEqual(loadoutOf(c), { tier: c.tier, name: TIERS[c.tier].name, ...TIERS[c.tier].attack });
  });
  for (const t of ['sweep', 'flush', 'wick']) assert.ok(new Set(pool.cards.filter((c) => c.tier === t).map((c) => arenaRole(c.role).key)).size >= 4, t);
  const lowRoles = pool.cards.filter((c) => c.tier === 'wick').map((c) => arenaRole(c.role).key);
  assert.ok(lowRoles.includes('Runner') && lowRoles.includes('Anchor'), 'cheap coins include a Runner and an Anchor');
});

// ---------- rooms ----------
test('rooms: each room freezes the board at creation; later refreshes never change it', async () => {
  const m = fakeMarket(24);
  let t = Date.parse('2026-12-07T12:00:00Z');
  const svc = createBoardService({ dataDir: mkdtempSync(join(tmpdir(), 'dn-board-')), http: m.http, now: () => t, log: quiet, env: {} });
  await svc.refresh();
  useBoardSource(() => svc.current());
  try {
    const { room: a } = createSoloRoom({ name: 'Socio', now: t });
    assert.equal(a.pool.mode, 'live'); assert.equal(a.pool.status, 'live');
    const before = JSON.stringify(a.pool);
    assert.throws(() => { a.pool.cards[0].tier = 'wick'; }, TypeError, 'room snapshot is immutable');
    assert.throws(() => { a.pool.cards[0].loadout.damage = 999; }, TypeError);
    // The market moves: the next refresh reorders caps.
    const moved = fakeMarket(24, { cap: (i) => 1e5 * (i + 1) });
    svc.stop(); const svc2 = createBoardService({ dataDir: mkdtempSync(join(tmpdir(), 'dn-board-')), http: moved.http, now: () => t, log: quiet, env: {} });
    await svc2.refresh(); useBoardSource(() => svc2.current());
    const { room: b } = createSoloRoom({ name: 'Socio', now: t });
    assert.notEqual(b.pool.cards[0].live.mint, a.pool.cards[0].live.mint, 'a new draft gets the latest board');
    assert.equal(JSON.stringify(a.pool), before, 'the earlier room keeps its coins, caps, tiers and loadouts');
    // Two-player rooms freeze at the join (draft start).
    const { room: c } = createRoom({ name: 'Socio', now: t });
    assert.equal(c.pool, null);
    joinRoom(c, { invite: c.invite, name: 'Cupsey', now: t });
    assert.equal(c.pool.cards[0].live.mint, b.pool.cards[0].live.mint);
  } finally { useBoardSource(null); }
});

test(`rooms: a five holds at most ${TOP_TIER_LIMIT} Red Sweep coins (picks, clock auto-picks)`, () => {
  let t = 1_000_000;
  const { room, token: A } = createRoom({ name: 'Socio', now: t });
  const { token: B } = joinRoom(room, { invite: room.invite, name: 'Cupsey', now: t });
  t = room.startsAt;
  const sweeps = room.pool.cards.filter((c) => c.tier === 'sweep');
  const other = room.pool.cards.filter((c) => c.tier !== 'sweep');
  pick(room, { token: A, cardId: sweeps[0].id, now: t });               // 1 A
  pick(room, { token: B, cardId: other[0].id, now: t });                // 2 B
  pick(room, { token: B, cardId: other[1].id, now: t });                // 3 B
  pick(room, { token: A, cardId: sweeps[1].id, now: t });               // 4 A (2 sweeps)
  assert.throws(() => pick(room, { token: A, cardId: sweeps[2].id, now: t }), /2 Red Sweep/);
  tick(room, room.deadline);                                            // 5 A: clock auto-pick skips the last sweeps
  assert.notEqual(room.pool.cards.find((c) => c.id === room.picks[4].cardId).tier, 'sweep');
});

test('a rate-limited Solana RPC falls through to the next endpoint, and errors name hosts only', async () => {
  const { rpc, rpcUrls, BACKUP_RPC } = await import('../src/board/sources.js');
  assert.deepEqual(rpcUrls({}), ['https://api.mainnet-beta.solana.com', BACKUP_RPC]);
  assert.equal(rpcUrls({ SOLANA_RPC_URL: 'https://rpc.example/?api-key=SECRET' })[0], 'https://rpc.example/?api-key=SECRET');
  const calls = [];
  const http = { json: async (url) => { calls.push(new URL(url).host); if (url.includes('mainnet-beta')) throw new Error('api.mainnet-beta.solana.com HTTP 429'); return { result: { value: ['ok'] } }; } };
  const r = await rpc(http, rpcUrls({}), 'getMultipleAccounts', [[]]);
  assert.deepEqual(r, { value: ['ok'] }); assert.deepEqual(calls, ['api.mainnet-beta.solana.com', 'solana.publicnode.com']);
  const down = { json: async (url) => { throw new Error(`${new URL(url).host} HTTP 503`); } };
  await assert.rejects(rpc(down, ['https://rpc.example/?api-key=SECRET', BACKUP_RPC], 'getMultipleAccounts', [[]]), (e) => /every Solana RPC failed/.test(e.message) && !/SECRET/.test(e.message));
});
