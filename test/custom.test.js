// Add a coin by CA: address checks, DEX Screener pair choice, unknown cap, the room's private board and its freeze.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyAddress, pickPair, reviewFrom, boardRow, createCustomService, CUSTOM_LIMIT } from '../src/custom.js';
import { freezePool, withCustom, FROZEN_BOARD } from '../src/pool.js';
import { createRoom, createSoloRoom, joinRoom, addCustom, removeCustom, view } from '../src/room.js';

const MINT = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const MINT2 = 'So11111111111111111111111111111111111111112';
const pair = (o = {}) => ({ chainId: 'solana', dexId: 'pumpswap', pairAddress: 'P1', url: 'https://dexscreener.com/solana/p1', baseToken: { address: MINT, name: 'Test Coin', symbol: 'TST' }, quoteToken: { address: MINT2, symbol: 'SOL' }, priceUsd: '0.0012', liquidity: { usd: 50000 }, marketCap: 1200000, fdv: 9900000, info: { imageUrl: 'https://cdn.dexscreener.com/x.png' }, ...o });

test('addresses: Solana mints pass; EVM, junk and empty are refused before any request', () => {
  assert.equal(classifyAddress(` ${MINT} `).kind, 'solana');
  assert.equal(classifyAddress('0x' + 'a'.repeat(40)).kind, 'evm');
  assert.equal(classifyAddress('not-a-mint').kind, 'invalid');
  assert.equal(classifyAddress(MINT.slice(0, 30)).kind, 'invalid');
  assert.equal(classifyAddress('').kind, 'empty');
});

test('pair choice: exact base mint on Solana, deepest liquidity; wrong chain, quote-only and none are explained', () => {
  const deep = pair({ pairAddress: 'DEEP', liquidity: { usd: 90000 } });
  assert.equal(pickPair([pair(), deep, pair({ baseToken: { address: MINT2 } })], MINT).pair.pairAddress, 'DEEP');
  assert.equal(pickPair([pair({ chainId: 'base' })], MINT).error, 'wrong_chain');
  assert.equal(pickPair([pair({ baseToken: { address: MINT2 }, quoteToken: { address: MINT } })], MINT).error, 'quote_only');
  assert.equal(pickPair([], MINT).error, 'no_pairs');
  assert.equal(pickPair(null, MINT).error, 'no_pairs');
});

test('cap is DEX Screener market cap or unknown, never FDV and never zero; text is cleaned', () => {
  const r = reviewFrom(pair(), MINT, 0);
  assert.equal(r.capUsd, 1200000); assert.equal(r.capText, '$1.20M'); assert.equal(r.capSource, 'DEX Screener market cap');
  const none = reviewFrom(pair({ marketCap: undefined }), MINT, 0);
  assert.equal(none.capUsd, null); assert.equal(none.capText, null, 'FDV is not used in its place');
  assert.equal(reviewFrom(pair({ marketCap: 0 }), MINT, 0).capUsd, null);
  const dirty = reviewFrom(pair({ baseToken: { address: MINT, name: '<img src=x>Coin', symbol: '$TS"T' } }), MINT, 0);
  assert.equal(dirty.ticker, 'TST'); assert.ok(!/[<>]/.test(dirty.name));
  assert.equal(boardRow(none).marketCapUsd, null); assert.equal(boardRow(r).custom, true);
});

test('lookup service: caches hits, explains misses and rate limits, never fetches when adding to a room', async () => {
  let calls = 0; const answers = { [MINT]: [pair()], [MINT2]: [] };
  const http = { json: async (url) => { calls++; const m = url.split('/').pop(); if (m === 'LIMIT') throw new Error('api.dexscreener.com HTTP 429'); return answers[m]; } };
  const svc = createCustomService({ http, now: () => 1000 });
  const r = await svc.lookup(MINT); assert.equal(r.ticker, 'TST'); assert.equal(r.onBoard, false);
  await svc.lookup(MINT); assert.equal(calls, 1, 'cached');
  await assert.rejects(svc.lookup(MINT2), /no Solana pairs/);
  await assert.rejects(svc.lookup('0x' + 'b'.repeat(40)), /EVM/);
  assert.equal(calls, 2, 'the EVM address never reached DEX Screener');
  const limited = createCustomService({ http: { json: async () => { throw new Error('api.dexscreener.com HTTP 429'); } } });
  await assert.rejects(limited.lookup(MINT), (e) => e.status === 429 && /busy/.test(e.message));
  const down = createCustomService({ http: { json: async () => { throw new Error('timeout'); } } });
  await assert.rejects(down.lookup(MINT), (e) => e.status === 502);
  assert.equal(svc.reviewed(MINT).mint, MINT); assert.equal(svc.reviewed(MINT2), null);
});

test('a room board takes up to 2 custom coins in place of the lowest caps; unknown cap plays as Wick; the global board is untouched', () => {
  const known = boardRow(reviewFrom(pair(), MINT, 0));
  const unknown = boardRow(reviewFrom(pair({ baseToken: { address: MINT2, name: 'No Cap', symbol: 'NOCAP' }, marketCap: null }), MINT2, 0));
  const before = JSON.stringify(FROZEN_BOARD);
  const pool = freezePool('roomA', 0, FROZEN_BOARD, [known, unknown]);
  assert.equal(pool.cards.length, 16);
  const k = pool.cards.find((c) => c.ticker === 'TST'), u = pool.cards.find((c) => c.ticker === 'NOCAP');
  assert.equal(k.source, 'custom-ca'); assert.equal(k.live.mint, MINT); assert.equal(k.live.custom, true);
  assert.equal(u.tier, 'wick'); assert.equal(u.stats.cap, null, 'unknown cap stays unknown');
  assert.deepEqual(pool.custom.map((c) => c.ticker), ['TST', 'NOCAP']);
  assert.equal(JSON.stringify(FROZEN_BOARD), before);
  // a coin already on the board is not added twice; more than two are ignored
  const dupe = boardRow(reviewFrom(pair({ baseToken: { address: FROZEN_BOARD.cards[0].mint, symbol: 'DUP' } }), FROZEN_BOARD.cards[0].mint, 0));
  assert.equal(withCustom(FROZEN_BOARD, [dupe]), FROZEN_BOARD);
  assert.ok(Object.isFrozen(pool.cards[0]), 'frozen for the room');
});

test('solo and shared drafts: custom coins freeze before the first pick and both seats see the same board', () => {
  const coin = boardRow(reviewFrom(pair(), MINT, 0));
  const { room: solo, token } = createSoloRoom({ name: 'Socio', now: 0, custom: [coin] });
  assert.ok(view(solo, token, 0).pool.cards.some((c) => c.live?.mint === MINT));
  const { room, token: A } = createRoom({ name: 'Socio', now: 0 });
  addCustom(room, { token: A, coin });
  assert.throws(() => addCustom(room, { token: A, coin }), /already in this draft/);
  assert.throws(() => addCustom(room, { token: 'nope', coin }), /Only the host/);
  removeCustom(room, { token: A, mint: MINT }); addCustom(room, { token: A, coin });
  const { token: B } = joinRoom(room, { invite: room.invite, name: 'Cupsey', now: 1 });
  assert.deepEqual(view(room, A, 1).pool, view(room, B, 1).pool);
  assert.ok(view(room, B, 1).pool.cards.some((c) => c.live?.mint === MINT));
  assert.throws(() => addCustom(room, { token: A, coin: { ...coin, mint: MINT2 } }), /draft has started/);
  assert.equal(CUSTOM_LIMIT, 2);
});
