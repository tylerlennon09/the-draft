// Red-candle attacks: pure combat rules for each tier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TIERS } from '../public/tiers.js';
import { candleState, candleReady, startCandle, stepCandle, cancelCandle, candleSpeed, sweepDamage, clampAim, candleStatus } from '../public/candles.js';

const run = (s, L, secs, dt = 1 / 60) => { const ev = []; for (let t = 0; t < secs - 1e-9; t += dt) ev.push(...stepCandle(s, L, dt)); return ev; };

test('Wick fires at once, never slows, recharges in 4 s, never runs out', () => {
  const L = TIERS.wick.attack, s = candleState(L);
  assert.deepEqual(startCandle(s, L, { x: 1, z: 0 }), ['fire']);
  assert.equal(candleSpeed(s, L), 1);
  assert.ok(!candleReady(s)); run(s, L, 3.9); assert.ok(!candleReady(s)); run(s, L, .2); assert.ok(candleReady(s));
  for (let i = 0; i < 10; i++) { startCandle(s, L, { x: 0, z: 0 }); run(s, L, 4.1); }
  assert.ok(candleReady(s));
});

test('Flush: 0.3 s windup, three candles 0.16 s apart, half speed throughout, then 10 s recharge', () => {
  const L = TIERS.flush.attack, s = candleState(L);
  assert.deepEqual(startCandle(s, L, { x: 5, z: 0 }), ['windup']);
  assert.equal(candleSpeed(s, L), .5);
  assert.equal(run(s, L, .29).filter((e) => e === 'fire').length, 0);
  const ev = run(s, L, .5);
  assert.equal(ev.filter((e) => e === 'fire').length, 3); assert.ok(ev.includes('done'));
  assert.equal(candleSpeed(s, L), 1);
  run(s, L, 9.8); assert.ok(!candleReady(s)); run(s, L, .3); assert.ok(candleReady(s));
});

test('Red Sweep: rooted 1 s windup, one blast, recovery, and only 2 charges a round', () => {
  const L = TIERS.sweep.attack, s = candleState(L);
  startCandle(s, L, { x: 8, z: 0 });
  assert.equal(candleSpeed(s, L), 0, 'rooted through the windup');
  assert.equal(run(s, L, .98).filter((e) => e === 'fire').length, 0, 'no blast before the windup ends');
  assert.equal(run(s, L, .05).filter((e) => e === 'fire').length, 1);
  assert.equal(candleSpeed(s, L), 0, 'still rooted while recovering');
  run(s, L, L.recover + L.cooldown + .1); assert.ok(candleReady(s));
  startCandle(s, L, { x: 0, z: 0 }); run(s, L, 5);
  assert.equal(s.charges, 0); assert.ok(!candleReady(s)); assert.deepEqual(startCandle(s, L, { x: 0, z: 0 }), []);
  assert.match(candleStatus(s, L, 'Red Sweep').text, /spent/);
});

test('Red Sweep: a cancelled windup spends the charge and deals nothing', () => {
  const L = TIERS.sweep.attack, s = candleState(L);
  startCandle(s, L, { x: 0, z: 0 }); run(s, L, .5); cancelCandle(s, L);
  assert.equal(s.charges, 1); assert.equal(run(s, L, 2).filter((e) => e === 'fire').length, 0);
});

test('Red Sweep damage falls off from centre to rim and is 0 outside the ring (step out to dodge)', () => {
  const L = TIERS.sweep.attack;
  assert.equal(sweepDamage(L, 0), L.damage); assert.equal(sweepDamage(L, L.radius), L.edgeDamage);
  assert.ok(sweepDamage(L, 1.5) < L.damage && sweepDamage(L, 1.5) > L.edgeDamage);
  assert.equal(sweepDamage(L, L.radius + .01), 0);
});

test('tradeoffs: the bigger the candle, the longer you wait for the next one', () => {
  const per = (L) => (L.charges ?? Infinity);
  assert.ok(TIERS.sweep.attack.windup > TIERS.flush.attack.windup && TIERS.flush.attack.windup > TIERS.wick.attack.windup);
  assert.ok(TIERS.flush.attack.cooldown > TIERS.wick.attack.cooldown);
  assert.equal(per(TIERS.sweep.attack), 2); assert.equal(per(TIERS.wick.attack), Infinity);
  for (const t of Object.values(TIERS)) assert.ok(t.preview && t.tradeoff && t.short);
});

test('aim is clamped to range', () => {
  assert.deepEqual(clampAim({ x: 0, z: 0 }, { x: 30, z: 0 }, 14), { x: 14, z: 0 });
  assert.deepEqual(clampAim({ x: 0, z: 0 }, { x: 3, z: 4 }, 14), { x: 3, z: 4 });
});
