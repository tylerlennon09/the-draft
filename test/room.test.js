import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoom, joinRoom, pick, tick, commit, view, lineup, PREVIEW } from '../src/room.js';

function setup() {
  let t = 1_000_000;
  const { room, token: A } = createRoom({ name: 'Tyler', now: t });
  const { token: B } = joinRoom(room, { invite: room.invite, name: 'Izak', now: t });
  t = room.startsAt;
  return { room, A, B, t };
}

test('third seat and bad invite are rejected', () => {
  const { room } = setup();
  assert.throws(() => joinRoom(room, { invite: room.invite, name: 'X', now: 0 }), /two players/);
  const { room: r2 } = createRoom({ name: 'H', now: 0 });
  assert.throws(() => joinRoom(r2, { invite: 'nope', name: 'X', now: 0 }), /not valid/);
});

test('pool is frozen at draft start and identical for both views', () => {
  const { room, A, B, t } = setup();
  assert.deepEqual(view(room, A, t).pool, view(room, B, t).pool);
  assert.equal(room.pool.cards.length, 16);
  assert.ok(room.pool.cards.some((c) => c.id === 'chillguy') && room.pool.cards.some((c) => c.id === 'remix'));
});

test('out-of-turn, duplicate and stale picks leave the board unchanged', () => {
  const { room, A, B, t } = setup();
  assert.throws(() => pick(room, { token: B, cardId: 'remix', now: t }), /not your pick/);
  pick(room, { token: A, cardId: 'remix', pickNo: 1, now: t });
  const before = JSON.stringify(room.picks);
  assert.throws(() => pick(room, { token: B, cardId: 'remix', pickNo: 2, now: t }), /already been drafted/);
  assert.throws(() => pick(room, { token: B, cardId: 'gigafrog', pickNo: 1, now: t }), /already been used/);
  assert.throws(() => pick(room, { token: A, cardId: 'gigafrog', pickNo: 2, now: t }), /not your pick/);
  assert.equal(JSON.stringify(room.picks), before);
});

test('snake order, clock auto-pick, and exact lineups carry into the arena', () => {
  const { room, A, B, t } = setup();
  const plan = ['remix', 'gigafrog', 'wagmiwhale', 'laserpup', 'moonloaf', 'gmrooster', 'copecat', 'pebble', 'chillguy'];
  for (const id of plan) pick(room, { token: room.picks.length % 4 === 1 || room.picks.length % 4 === 2 ? B : A, cardId: id, now: t });
  assert.equal(room.picks.length, 9);
  assert.equal(tick(room, room.deadline - 1), false);
  assert.equal(tick(room, room.deadline), true); // B auto-picks highest-ranked available
  assert.equal(room.status, 'complete');
  assert.equal(room.picks[9].auto, true);
  assert.deepEqual(lineup(room, 0).map((c) => c.id), ['remix', 'laserpup', 'moonloaf', 'pebble', 'chillguy']);
  assert.equal(lineup(room, 1).length, 5);
  assert.deepEqual(room.arena.threats, [{ side: 0, cardId: 'remix', loc: 'feed' }]);
});

function drafted() {
  const s = setup();
  for (const id of ['remix', 'gigafrog', 'wagmiwhale', 'laserpup', 'moonloaf', 'gmrooster', 'copecat', 'pebble', 'chillguy', 'hodlhog'])
    pick(s.room, { token: PREVIEW.order[s.room.picks.length] === 0 ? s.A : s.B, cardId: id, now: s.t });
  return s;
}

test('commitments stay hidden until both lock; CHILLGUY takes The Trenches when the defender stays home', () => {
  const { room, A, B, t } = drafted();
  commit(room, { token: A, cardId: 'chillguy', loc: 'trenches', stance: 'momentum', now: t });
  assert.deepEqual(view(room, B, t).arena.commits[0], { locked: true });
  assert.equal(view(room, A, t).arena.commits[0].cardId, 'chillguy');
  commit(room, { token: B, cardId: 'wagmiwhale', loc: 'feed', stance: 'defend', now: t });
  const r = room.arena.result;
  assert.equal(r.locations.find((l) => l.loc === 'trenches').winner, 0);
  assert.ok(r.locations.find((l) => l.loc === 'trenches').tags.includes('chill-payoff'));
  assert.equal(r.locations.find((l) => l.loc === 'feed').kind, 'held');
  assert.match(r.headline, /late pick pays off/);
});

test('covering The Trenches leaves The Feed open to Remix', () => {
  const { room, A, B, t } = drafted();
  commit(room, { token: A, cardId: 'chillguy', loc: 'trenches', stance: 'momentum', now: t });
  commit(room, { token: B, cardId: 'hodlhog', loc: 'trenches', stance: 'defend', now: t });
  const r = room.arena.result;
  assert.equal(r.locations.find((l) => l.loc === 'feed').kind, 'threat-take');
  assert.equal(r.locations.find((l) => l.loc === 'trenches').winner, 1);
});
