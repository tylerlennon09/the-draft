import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoom, joinRoom, pick, tick, commit, rematch, enterArena, view, lineup, phase, PREVIEW } from '../src/room.js';

function setup() {
  let t = 1_000_000;
  const { room, token: A } = createRoom({ name: 'Socio', now: t });
  const { token: B } = joinRoom(room, { invite: room.invite, name: 'Cupsey', now: t });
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
  assert.deepEqual(room.match.threat, { side: 0, cardId: 'remix', loc: 'feed', exchange: 1 });
});

// Socio: remix, laserpup, moonloaf, pebble, chillguy   Cupsey: gigafrog, wagmiwhale, gmrooster, copecat, hodlhog
function drafted() {
  const s = setup();
  for (const id of ['remix', 'gigafrog', 'wagmiwhale', 'laserpup', 'moonloaf', 'gmrooster', 'copecat', 'pebble', 'chillguy', 'hodlhog'])
    pick(s.room, { token: PREVIEW.order[s.room.picks.length] === 0 ? s.A : s.B, cardId: id, now: s.t });
  return s;
}
const play = ({ room, A, B, t }, plan) => {
  for (const [a, b] of plan) {
    commit(room, { token: A, cardId: a[0], loc: a[1], stance: a[2], now: t });
    commit(room, { token: B, cardId: b[0], loc: b[1], stance: b[2], now: t });
  }
};
const ctl = (room) => room.match.control;

test('phase goes drafting -> match -> final -> match (rematch), and entering is stored server-side', () => {
  const s = drafted();
  assert.equal(phase(s.room), 'match');
  enterArena(s.room, { token: s.B });
  assert.deepEqual(view(s.room, s.B, s.t).entered, [false, true]);
  play(s, [[['chillguy', 'trenches', 'momentum'], ['wagmiwhale', 'feed', 'defend']], [['laserpup', 'groupchat', 'momentum'], ['gmrooster', 'trenches', 'defend']],
    [['moonloaf', 'trenches', 'momentum'], ['hodlhog', 'trenches', 'defend']], [['pebble', 'feed', 'defend'], ['gigafrog', 'feed', 'defend']], [['remix', 'groupchat', 'momentum'], ['copecat', 'groupchat', 'counter']]]);
  assert.equal(phase(s.room), 'final');
  assert.throws(() => commit(s.room, { token: s.A, cardId: 'remix', loc: 'feed', stance: 'defend', now: s.t }), /match is over/);
  rematch(s.room, { token: s.A });
  assert.equal(phase(s.room), 'match');
  assert.equal(s.room.match.no, 2);
  assert.deepEqual(s.room.match.used, [[], []]);
  assert.deepEqual(lineup(s.room, 0).map((c) => c.id), ['remix', 'laserpup', 'moonloaf', 'pebble', 'chillguy']);
});

test('each card plays once; the opening threat leaves Remix playable', () => {
  const s = drafted();
  play(s, [[['remix', 'groupchat', 'momentum'], ['wagmiwhale', 'trenches', 'defend']]]);
  assert.equal(ctl(s.room).feed, 0, 'unanswered threat claims The Feed');
  assert.throws(() => commit(s.room, { token: s.A, cardId: 'remix', loc: 'feed', stance: 'defend', now: s.t }), /already been played/);
  assert.throws(() => commit(s.room, { token: s.B, cardId: 'wagmiwhale', loc: 'feed', stance: 'defend', now: s.t }), /already been played/);
  play(s, [[['laserpup', 'trenches', 'momentum'], ['gigafrog', 'groupchat', 'momentum']]]);
  assert.equal(s.room.match.log[1].events.find((e) => e.loc === 'feed').kind, 'quiet', 'threat only applies on exchange 1');
});

test('commitments stay hidden until both lock', () => {
  const s = drafted();
  commit(s.room, { token: s.A, cardId: 'chillguy', loc: 'trenches', stance: 'momentum', now: s.t });
  assert.deepEqual(view(s.room, s.B, s.t).match.commits[0], { locked: true });
  assert.equal(view(s.room, s.A, s.t).match.commits[0].cardId, 'chillguy');
  assert.equal(JSON.stringify(view(s.room, s.B, s.t)).includes('"trenches","stance"'), false);
});

test('control persists: claims, flips, and a tied clash keeps the holder', () => {
  const s = drafted();
  play(s, [[['chillguy', 'trenches', 'momentum'], ['wagmiwhale', 'feed', 'defend']]]);
  assert.deepEqual(ctl(s.room), { feed: 1, trenches: 0, groupchat: null });
  play(s, [[['laserpup', 'groupchat', 'momentum'], ['gmrooster', 'trenches', 'defend']]]);
  assert.deepEqual(ctl(s.room), { feed: 1, trenches: 1, groupchat: 0 });
  play(s, [[['pebble', 'feed', 'defend'], ['gigafrog', 'feed', 'defend']]]); // 7-7
  const ev = s.room.match.log[2].events.find((e) => e.loc === 'feed');
  assert.equal(ev.kind, 'stall'); assert.equal(ctl(s.room).feed, 1);
  assert.equal(s.room.match.exchange, 4);
});

test('late swing: trailing player wins on the final exchange, recap names the card and a credible alternative', () => {
  const s = drafted();
  play(s, [
    [['chillguy', 'trenches', 'momentum'], ['wagmiwhale', 'feed', 'defend']],
    [['laserpup', 'feed', 'momentum'], ['hodlhog', 'groupchat', 'defend']],
    [['moonloaf', 'trenches', 'momentum'], ['gigafrog', 'trenches', 'momentum']],
    [['pebble', 'groupchat', 'defend'], ['gmrooster', 'feed', 'counter']],
    [['remix', 'trenches', 'momentum'], ['copecat', 'feed', 'counter']],
  ]);
  const m = s.room.match;
  assert.equal(m.winner, 0);
  assert.deepEqual(m.recap.score, [2, 1]);
  assert.equal(m.recap.swing, true);
  assert.equal(m.recap.decisive.ticker, 'REMIX');
  assert.equal(m.recap.decisive.exchange, 5);
  assert.ok(m.recap.alts.some((a) => a.loc === 'The Group Chat' && a.ticker === 'COPE'));
});

test('equal locations after five exchanges is an explicit draw', () => {
  const s = drafted();
  play(s, [
    [['chillguy', 'trenches', 'momentum'], ['wagmiwhale', 'feed', 'defend']],
    [['laserpup', 'trenches', 'momentum'], ['gigafrog', 'feed', 'momentum']],
    [['moonloaf', 'trenches', 'momentum'], ['gmrooster', 'feed', 'defend']],
    [['pebble', 'trenches', 'defend'], ['copecat', 'feed', 'counter']],
    [['remix', 'trenches', 'momentum'], ['hodlhog', 'feed', 'defend']],
  ]);
  assert.equal(s.room.match.winner, 'draw');
  assert.deepEqual(s.room.match.recap.score, [1, 1]);
  assert.equal(phase(s.room), 'final');
});
