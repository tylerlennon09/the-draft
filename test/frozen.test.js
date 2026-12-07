// Frozen Pump.fun board: real coins on the 16 gameplay archetypes, timestamped, never updated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { FROZEN_BOARD, BASE_POOL, freezePool } from '../src/pool.js';
import { createSoloRoom, createRoom, joinRoom } from '../src/room.js';

test('frozen board: 16 real Pump.fun coins, each with cached art on disk, a quote time and source links', () => {
  assert.ok(FROZEN_BOARD, 'src/frozen-board.json is present and valid');
  assert.equal(FROZEN_BOARD.cards.length, 16);
  for (const c of FROZEN_BOARD.cards) {
    assert.match(c.mint, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    assert.ok(!Number.isNaN(Date.parse(c.quotedAt)), 'every price has its quote time');
    assert.match(c.art, /^\/art\/[a-f0-9]{16}\.(png|jpg|webp|gif)$/);
    const file = new URL(`../public${c.art}`, import.meta.url);
    assert.ok(existsSync(file) && statSync(file).size > 0, `art file for ${c.ticker}`);
    assert.match(c.links.origin, /^https:\/\/solscan\.io\/tx\//, 'origin proof link');
    assert.ok(c.priceText && c.capText);
  }
  assert.equal(new Set(FROZEN_BOARD.cards.map((c) => c.ticker.toLowerCase())).size, 16, 'one card per ticker');
});

test('frozen board: both room types draft it as the labeled fallback; card ids and gameplay traits are the archetypes', () => {
  const { room: solo } = createSoloRoom({ name: 'Socio', now: 1_000 });
  assert.equal(solo.pool.mode, 'frozen'); assert.equal(solo.pool.status, 'fallback');
  assert.match(solo.pool.note, /not current/);
  assert.equal(solo.pool.cards.length, 16);
  const byId = new Map(BASE_POOL.map((b) => [b.id, b]));
  for (const c of solo.pool.cards) {
    const b = byId.get(c.id);
    assert.ok(b, 'card id is an archetype id, so draft, bot and match rules are unchanged');
    assert.deepEqual([c.role, c.hype, c.homeTurf, c.ability.kind], [b.role, b.hype, b.homeTurf, b.ability.kind]);
    assert.ok(c.live.mint && c.art && c.tier && c.loadout);
    assert.ok(!c.ability.text.includes(b.name), 'ability text names the real coin, not the archetype');
  }
  assert.equal(new Set(solo.pool.cards.map((c) => c.id)).size, 16, 'every archetype used once');
  const { room, token } = createRoom({ name: 'Socio', now: 1_000 });
  joinRoom(room, { invite: room.invite, name: 'Cupsey', now: 2_000 });
  assert.equal(room.pool.mode, 'frozen');
  assert.deepEqual(room.pool.cards.map((c) => [c.live.mint, c.tier, c.id]), solo.pool.cards.map((c) => [c.live.mint, c.tier, c.id]), 'same board, same tiers and roles');
  assert.ok(token);
});

test('without the board file the sample pool is used, ranked, with tiers', () => {
  const p = freezePool('abcd', 0, null);
  assert.equal(p.mode, 'sample'); assert.equal(p.cards[0].rank, 1); assert.equal(p.cards[0].art, undefined);
  assert.equal(p.cards[0].tier, 'sweep'); assert.equal(p.cards[15].tier, 'wick');
});
