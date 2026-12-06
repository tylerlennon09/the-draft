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

test('control persists: claims, breaches, and a tied clash keeps the holder', () => {
  const s = drafted();
  play(s, [[['chillguy', 'trenches', 'momentum'], ['wagmiwhale', 'feed', 'defend']]]);
  assert.deepEqual(ctl(s.room), { feed: 1, trenches: 0, groupchat: null });
  play(s, [[['laserpup', 'groupchat', 'momentum'], ['gmrooster', 'trenches', 'defend']]]);
  assert.deepEqual(ctl(s.room), { feed: 1, trenches: null, groupchat: 0 }, 'a lone walk-in only breaks the hold');
  assert.equal(s.room.match.log[1].events.find((e) => e.loc === 'trenches').kind, 'breach');
  play(s, [[['pebble', 'feed', 'defend'], ['gigafrog', 'feed', 'defend']]]); // 7-7
  const ev = s.room.match.log[2].events.find((e) => e.loc === 'feed');
  assert.equal(ev.kind, 'stall'); assert.equal(ctl(s.room).feed, 1);
  assert.equal(s.room.match.exchange, 4);
});

test('late swing: CHILLGUY wins a held Trenches an ordinary card would have lost', () => {
  const s = drafted();
  play(s, [
    [['laserpup', 'groupchat', 'momentum'], ['wagmiwhale', 'trenches', 'defend']], // threat takes The Feed for Socio
    [['pebble', 'trenches', 'defend'], ['gigafrog', 'groupchat', 'momentum']], // two breaches: both go open
    [['moonloaf', 'groupchat', 'momentum'], ['gmrooster', 'groupchat', 'defend']], // GMGM 10 beats LOAF 6
    [['remix', 'feed', 'defend'], ['hodlhog', 'trenches', 'defend']], // Cupsey leads 2-1 holding The Trenches
    [['chillguy', 'trenches', 'counter'], ['copecat', 'trenches', 'counter']], // CHILLGUY 4+4 = 8 vs COPE 7
  ]);
  const m = s.room.match;
  assert.deepEqual(m.recap.before, [1, 2]);
  const ev = m.log[4].events.find((e) => e.loc === 'trenches');
  assert.equal(ev.kind, 'clash'); assert.equal(ev.winner, 0);
  assert.ok(ev.tags.includes('specialist-payoff'));
  assert.equal(ev.math[0].p, 8); assert.equal(ev.math[1].p, 7);
  assert.equal(m.winner, 0);
  assert.deepEqual(m.recap.score, [2, 1]);
  assert.equal(m.recap.swing, true);
  assert.equal(m.recap.decisive.ticker, s.room.pool.cards.find((c) => c.id === 'chillguy').ticker); // display ticker of the chillguy card (a real coin on the frozen board)
  assert.equal(m.recap.decisive.exchange, 5);
  assert.ok(m.recap.alts.length > 0, 'the recap offers Cupsey a credible alternative');
});

test('CHILLGUY edge is counterable and never fires on an empty claim', () => {
  const s = drafted();
  play(s, [[['chillguy', 'trenches', 'momentum'], ['wagmiwhale', 'feed', 'defend']]]);
  const ev = s.room.match.log[0].events.find((e) => e.loc === 'trenches');
  assert.equal(ev.kind, 'claim'); assert.deepEqual(ev.tags, []);
  const t = drafted();
  play(t, [
    [['laserpup', 'groupchat', 'momentum'], ['wagmiwhale', 'trenches', 'defend']],
    [['chillguy', 'trenches', 'counter'], ['copecat', 'trenches', 'momentum']], // Momentum beats Counter: 5+3 = 8 vs 4+4 = 8 stall, Cupsey keeps it
  ]);
  const e2 = t.room.match.log[1].events.find((e) => e.loc === 'trenches');
  assert.equal(e2.kind, 'stall'); assert.equal(ctl(t.room).trenches, 1);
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

// ---------------- solo practice (Bot 1) ----------------
import { createSoloRoom, botAct } from '../src/room.js';
import { BOT } from '../src/bot.js';

const seeded = (n = 5) => () => ((n = (n * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
function solo() {
  const { room, token } = createSoloRoom({ name: '', now: 1_000_000 });
  return { room, token, t: room.startsAt };
}
const humanPick = (room, token, t) => {
  const taken = new Set(room.picks.map((p) => p.cardId));
  const c = room.pool.cards.filter((x) => !taken.has(x.id)).sort((a, b) => a.rank - b.rank)[0];
  pick(room, { token, cardId: c.id, pickNo: room.picks.length + 1, now: t });
};
function draftSolo() {
  const s = solo(); const rng = seeded();
  while (s.room.status === 'drafting') {
    if (PREVIEW.order[s.room.picks.length] === 0) humanPick(s.room, s.token, s.t);
    s.t += PREVIEW.revealMs + BOT.pickDelayMs; botAct(s.room, s.t, rng);
  }
  s.rng = rng; return s;
}

test('solo room: Bot 1 takes seat two, draft starts without an invite, and nobody else can join', () => {
  const { room, token } = solo();
  assert.equal(room.status, 'drafting');
  assert.deepEqual(room.seats.map((x) => x.name), ['Player', 'Bot 1']);
  assert.equal(view(room, token, 0).invite, undefined);
  assert.equal(view(room, token, 0).solo, true);
  assert.throws(() => joinRoom(room, { invite: room.invite, name: 'X', now: 0 }), /two players/);
});

test('Bot 1 waits for its turn and the stage reveal, picks once, and never picks for the player', () => {
  const { room, token, t } = solo();
  assert.equal(botAct(room, t + 60_000), false, 'pick 1 belongs to the player');
  humanPick(room, token, t);
  assert.equal(botAct(room, t + view(room, token, t).preview.revealMs), false, 'waits for the reveal plus its delay');
  const due = t + view(room, token, t).preview.revealMs + BOT.pickDelayMs;
  assert.equal(botAct(room, due), true);
  assert.equal(botAct(room, due), false, 'pick 3 waits for the pick 2 reveal');
  assert.equal(botAct(room, due + view(room, token, t).preview.revealMs + BOT.pickDelayMs), true, 'snake: Bot 1 also has pick 3');
  assert.equal(botAct(room, due + 60_000), false, 'pick 4 is the player\'s again');
  assert.equal(room.picks.length, 3);
  assert.deepEqual(room.picks.map((p) => p.side), [0, 1, 1]);
});

test('Bot 1 move uses public state only: the same move whatever the player locked', () => {
  const moves = [['laserpup', 'feed', 'defend'], ['moonloaf', 'trenches', 'counter']].map(([c, loc, stance]) => {
    const s = draftSolo(); const mine = lineup(s.room, 0).map((x) => x.id);
    const cardId = mine.includes(c) ? c : mine[0];
    commit(s.room, { token: s.token, cardId, loc, stance, now: s.t });
    botAct(s.room, s.t + BOT.commitDelayMs, seeded(9));
    return s.room.match.log[0].commits[1];
  });
  assert.deepEqual({ ...moves[0], at: 0 }, { ...moves[1], at: 0 });
});

test('solo match: five legal bot moves, a result, and a rematch that resets Bot 1 without another invite', () => {
  const s = draftSolo(); const { room, token } = s;
  assert.equal(phase(room), 'match');
  for (let n = 1; n <= 2; n++) {
    for (let ex = 1; ex <= 5; ex++) {
      s.t += BOT.commitDelayMs;
      assert.equal(botAct(room, s.t, s.rng), true, `bot locks exchange ${ex}`);
      assert.equal(botAct(room, s.t, s.rng), false, 'only once per exchange');
      const card = lineup(room, 0).find((c) => !room.match.used[0].includes(c.id));
      commit(room, { token, cardId: card.id, loc: 'feed', stance: 'defend', now: s.t });
    }
    assert.equal(phase(room), 'final');
    assert.equal(new Set(room.match.log.map((e) => e.commits[1].cardId)).size, 5, 'Bot 1 played each card once');
    assert.ok(room.match.log.every((e) => lineup(room, 1).some((c) => c.id === e.commits[1].cardId)));
    rematch(room, { token, now: s.t });
    assert.equal(room.match.no, n + 1);
    assert.deepEqual(room.match.used, [[], []]);
    assert.equal(room.match.commits[1], null);
  }
});
