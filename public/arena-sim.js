// Bag Breach match simulation, shared by the browser arena (public/breach.js) and the server (src/verify.js).
// Pure: no DOM, no three.js, no wall clock. The arena runs it in fixed 60 Hz steps and draws what it holds; everything a
// player does reaches it as a per-step input frame or a logged event, so the server can replay a scored run from the
// same inputs and work out the result itself. Anything for the screen or the speakers goes out through `fx` hooks.
//
// Determinism: scored runs roll every random number from the event seed (seededRng), the step is fixed, inputs are
// quantized to 1/1000 before they touch the state, and no screen setting changes the outcome.
import { Vec3, v3 } from './vec3.js';
import { dexp, dsin, dcos, dhypot } from './dmath.js';
import { arenaRole } from './roles.js';
import { TIMING, newRound, stepRound, newMatch, recordRound, nextRound, SIM_STEP, seededRng, bagOnSwitch, BAG_HANDOFF_RANGE } from './breach-rules.js';
import { loadoutOf } from './tiers.js';
import { candleState, candleReady, startCandle, stepCandle, cancelCandle, candleSpeed, sweepDamage, clampAim } from './candles.js';

export const SIM_VERSION = 2;

// ======================= MAP =======================
// x runs west (attack spawn) to east (defender spawn); z runs north (Site A) to south (Site B).
export const MAP = { minX: -24, maxX: 24, minZ: -17, maxZ: 17 };
const TALL = 3, WAIST = 1.1;
// [centre x, centre z, size x, size z, height]
export const BOXES = [
  // attack spawn: three exits (north flank, mid, south flank)
  [-15, -7.5, 1, 7, TALL], [-15, 7.5, 1, 7, TALL],
  // mid corridor walls
  [-1, -5, 18, 1, TALL], [-1, 5, 18, 1, TALL],
  // flank buildings break the long lanes
  [-6, -12, 5, 4, TALL], [-6, 12, 5, 4, TALL],
  // site entrances: a lane door and a mid door into each site
  [11, -11, 1, 6, TALL], [11, 11, 1, 6, TALL],
  // the block between the sites; defenders rotate behind it
  [16.5, 0, 5, 4, TALL],
  // waist-high cover: sites
  [15, -12.5, 2.4, .8, WAIST], [19.5, -9, .8, 2.4, WAIST], [14.5, -7.5, 1.6, .8, WAIST], [20.5, -14.5, 1.6, .8, WAIST],
  [15, 12.5, 2.4, .8, WAIST], [19.5, 9, .8, 2.4, WAIST], [14.5, 7.5, 1.6, .8, WAIST], [20.5, 14.5, 1.6, .8, WAIST],
  // mid and connector
  [0, 0, 2.4, 1, WAIST], [4.5, -2.5, 1, 1.6, WAIST], [-5, 2.5, 1, 1.6, WAIST], [9.5, 0, 1, 2.2, WAIST],
  // flank lanes
  [3, -11, 1.6, 1, WAIST], [3, 11, 1.6, 1, WAIST], [6.5, -15.9, 1.2, 1.2, WAIST], [6.5, 15.9, 1.2, 1.2, WAIST], [-10.5, -14.5, 1, 1.4, WAIST], [-10.5, 14.5, 1, 1.4, WAIST],
  // spawns
  [-19, -3, 1, 1.4, WAIST], [-19, 3, 1, 1.4, WAIST], [21.5, -3.5, 1.4, 1, WAIST], [21.5, 3.5, 1.4, 1, WAIST],
].map(([x, z, w, d, h], i) => ({ i, x, z, w, d, h, minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, tall: h >= 2 }));
export const SITES = { A: new Vec3(17.5, 0, -11.5), B: new Vec3(17.5, 0, 11.5) };
export const SITE_R = 3.1;
export const SPAWN = {
  attack: [[-21.5, 0], [-21, -2.4], [-21, 2.4], [-22.5, -4.6], [-22.5, 4.6]],
  defend: [[18, -9.5], [21.5, -12], [18, 9.5], [21.5, 12], [22.5, 0]],
};
export const R = 0.42; // unit radius
export const COL = { mint: 0x4fe3d2, sand: 0xffa24a, bad: 0xff6a4d, out: 0x4b514a, candle: 0xd11f3a };

// navigation grid, half-metre cells, inflated by the unit radius
const CELL = .5, GW = (MAP.maxX - MAP.minX) / CELL, GD = (MAP.maxZ - MAP.minZ) / CELL;
const blocked = new Uint8Array(GW * GD);
for (let j = 0; j < GD; j++) for (let i = 0; i < GW; i++) {
  const x = MAP.minX + (i + .5) * CELL, z = MAP.minZ + (j + .5) * CELL;
  const edge = x < MAP.minX + R + .1 || x > MAP.maxX - R - .1 || z < MAP.minZ + R + .1 || z > MAP.maxZ - R - .1;
  if (edge || BOXES.some((b) => x > b.minX - R - .08 && x < b.maxX + R + .08 && z > b.minZ - R - .08 && z < b.maxZ + R + .08)) blocked[j * GW + i] = 1;
}
export const toCell = (x, z) => [Math.max(0, Math.min(GW - 1, Math.floor((x - MAP.minX) / CELL))), Math.max(0, Math.min(GD - 1, Math.floor((z - MAP.minZ) / CELL)))];
const cellPos = (i, j) => new Vec3(MAP.minX + (i + .5) * CELL, 0, MAP.minZ + (j + .5) * CELL);
export const open = (i, j) => i >= 0 && j >= 0 && i < GW && j < GD && !blocked[j * GW + i];
function nearestOpen(i, j) {
  if (open(i, j)) return [i, j];
  for (let r = 1; r < 30; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if ((Math.abs(di) === r || Math.abs(dj) === r) && open(i + di, j + dj)) return [i + di, j + dj];
  return [i, j];
}
/** A* with a binary heap; returns world waypoints after string-pulling with line-of-movement checks. */
export function findPath(from, to) {
  const [si, sj] = nearestOpen(...toCell(from.x, from.z)), [gi, gj] = nearestOpen(...toCell(to.x, to.z));
  const N = GW * GD, g = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
  const heap = []; const push = (f, k) => { heap.push([f, k]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  const s = sj * GW + si, goal = gj * GW + gi; g[s] = 0; push(0, s);
  while (heap.length) {
    const [, k] = pop(); if (closed[k]) continue; closed[k] = 1;
    if (k === goal) break;
    const i = k % GW, j = (k / GW) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue; const ni = i + di, nj = j + dj;
      if (!open(ni, nj) || (di && dj && (!open(i + di, j) || !open(i, j + dj)))) continue;
      const nk = nj * GW + ni, ng = g[k] + (di && dj ? 1.4142 : 1);
      if (ng < g[nk]) { g[nk] = ng; came[nk] = k; const dx = Math.abs(ni - gi), dz = Math.abs(nj - gj); push(ng + Math.max(dx, dz) + .4142 * Math.min(dx, dz), nk); }
    }
  }
  if (came[goal] === -1 && goal !== s) return [to.clone()];
  const cells = []; for (let k = goal; k !== -1; k = came[k]) cells.push(k); cells.reverse();
  const pts = cells.map((k) => cellPos(k % GW, (k / GW) | 0));
  const out = []; let anchor = from.clone();
  for (let n = 1; n < pts.length; n++) if (!walkable(anchor, pts[n])) { out.push(pts[n - 1]); anchor = pts[n - 1]; }
  out.push(to.clone().setY(0));
  return out;
}
export function walkable(a, b) { const n = Math.ceil(a.distanceTo(b) / (CELL * .5)); for (let s = 1; s <= n; s++) { const t = s / n; const [i, j] = toCell(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t); if (!open(i, j)) return false; } return true; }

// segment vs box (2D slab test); used for sight (tall boxes) and cover (waist boxes near the target)
/** Entry point (0..1 along a→b) of the segment into box b, or -1 when it misses. */
export function segT(ax, az, bx, bz, b, pad = 0) {
  let t0 = 0, t1 = 1; const dx = bx - ax, dz = bz - az;
  for (const [p, d, lo, hi] of [[ax, dx, b.minX - pad, b.maxX + pad], [az, dz, b.minZ - pad, b.maxZ + pad]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return -1; continue; }
    let ta = (lo - p) / d, tb = (hi - p) / d; if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); if (t0 > t1) return -1;
  }
  return t0;
}
export const segHits = (ax, az, bx, bz, b, pad = 0) => segT(ax, az, bx, bz, b, pad) >= 0;
export const TALLS = BOXES.filter((b) => b.tall), WAISTS = BOXES.filter((b) => !b.tall);
export const sees = (a, b) => !TALLS.some((box) => segHits(a.x, a.z, b.x, b.z, box));
/** Waist-high cover between shooter and target, within 2.2 m of the target. */
export function inCover(target, shooter) {
  const d = shooter.distanceTo(target); if (d < 1.5) return false;
  const t = Math.max(0, 1 - 2.2 / d), ax = target.x + (shooter.x - target.x) * (1 - t), az = target.z + (shooter.z - target.z) * (1 - t);
  return WAISTS.some((box) => segHits(target.x, target.z, ax, az, box, .05));
}
export function collide(p) {
  for (let pass = 0; pass < 2; pass++) for (const b of BOXES) {
    const cx = Math.max(b.minX, Math.min(p.x, b.maxX)), cz = Math.max(b.minZ, Math.min(p.z, b.maxZ));
    const dx = p.x - cx, dz = p.z - cz, d2 = dx * dx + dz * dz;
    if (d2 < R * R) {
      if (d2 > 1e-8) { const d = Math.sqrt(d2); p.x = cx + dx / d * R; p.z = cz + dz / d * R; }
      else { const opts = [[b.minX - R - p.x, 0], [b.maxX + R - p.x, 0], [0, b.minZ - R - p.z], [0, b.maxZ + R - p.z]].sort((u, v) => dhypot(...u) - dhypot(...v))[0]; p.x += opts[0]; p.z += opts[1]; }
    }
  }
  p.x = Math.max(MAP.minX + R, Math.min(MAP.maxX - R, p.x)); p.z = Math.max(MAP.minZ + R, Math.min(MAP.maxZ - R, p.z));
}
// spots tucked behind waist-high cover, for holding positions
const COVER_SPOTS = WAISTS.flatMap((b) => [[b.minX - .75, b.z], [b.maxX + .75, b.z], [b.x, b.minZ - .75], [b.x, b.maxZ + .75]])
  .map(([x, z]) => new Vec3(x, 0, z)).filter((p) => open(...toCell(p.x, p.z)));
export function coverNear(point, enemyFrom, used = []) {
  let best = null, score = Infinity;
  for (const c of COVER_SPOTS) {
    const d = c.distanceTo(point); if (d > 4.5 || used.some((u) => u && u.distanceTo(c) < 1.2)) continue;
    const s = d - (enemyFrom && inCover(c, enemyFrom) ? 3 : 0);
    if (s < score) { score = s; best = c; }
  }
  return best ? best.clone() : point.clone();
}
export const nearestSite = (p) => (p.distanceTo(SITES.A) < p.distanceTo(SITES.B) ? 'A' : 'B');
export const inSite = (p) => Object.keys(SITES).find((k) => p.distanceTo(SITES[k]) < SITE_R);
export function slot(center, k, n, r = 2.4) { const a = k / Math.max(1, n) * Math.PI * 2 + .6; return center.clone().add(new Vec3(dcos(a) * r, 0, dsin(a) * r)); }
const LANE = { A: new Vec3(3, 0, -14.5), B: new Vec3(3, 0, 14.5), mid: new Vec3(6, 0, 0) };
const DEFEND_POSTS = (k) => (k === 'A' ? [new Vec3(18.5, 0, -10.5), new Vec3(14.5, 0, -14)] : [new Vec3(18.5, 0, 10.5), new Vec3(14.5, 0, 14)]);
// each site's two ways in (the long-lane door and the mid door), where an Anchor stands to hold each one, and the
// Marksman's long post that covers the other
const DOORS = { A: { lane: v3(10.5, -15.6), mid: v3(12.6, -5) }, B: { lane: v3(10.5, 15.6), mid: v3(12.6, 5) } };
const HOLDS = { A: { lane: v3(13.6, -15.4), mid: v3(14.6, -8.6) }, B: { lane: v3(13.6, 15.4), mid: v3(14.6, 8.6) } };
const LONG_POST = { A: { lane: v3(19.2, -15.6), mid: v3(20.6, -6.8) }, B: { lane: v3(19.2, 15.6), mid: v3(20.6, 6.8) } };
const DOOR_WORD = { lane: 'long', mid: 'mid' };
const otherDoor = (d) => (d === 'lane' ? 'mid' : 'lane');
const JOB_OF = { Runner: 'runner', Entry: 'point', Brawler: 'point', Anchor: 'anchor', Marksman: 'marksman' };
// escort shape around the anchor, turned with its heading: two beside and a little ahead, two behind
const ESCORT_SHAPE = [[-1.8, 1], [1.8, 1], [-1.3, -1.9], [1.3, -1.9]];
// while the carrier stands on a site, escorts step in front of it toward the threat, where they can see and trade
const SCREEN_SHAPE = [[-1.6, 1.5], [1.6, 1.5], [-2.6, .2], [2.6, .2]];
export const PASS_R = BAG_HANDOFF_RANGE; // one reach for passing, taking and switching with the bag
const T = (u) => `$${u.card.ticker}`;
const fmtClock = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// ======================= INPUT =======================
/** Inputs are quantized before they touch the state, in the browser and in the replay alike. */
export const q3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
/** Aim modes: 0 none (aim follows movement), 1 a ground point (mouse), 2 a direction (first person). */
export const AIM = { none: 0, point: 1, dir: 2 };
/** [mx, mz, aimMode, ax, az, fire, act] → a clean frame. */
export function cleanFrame(f) {
  const a = Array.isArray(f) ? f : [];
  let mx = q3(a[0]), mz = q3(a[1]); const L = dhypot(mx, mz); if (L > 1.001) { mx = q3(mx / L); mz = q3(mz / L); }
  const mode = [0, 1, 2].includes(a[2]) ? a[2] : 0;
  // a ground point to 5 cm (the mouse moves all the time; finer would only grow the log), a direction to 1/1000
  const qa = mode === 1 ? (v) => Math.round((Number(v) || 0) * 20) / 20 : q3;
  return [mx, mz, mode, mode ? qa(a[3]) : 0, mode ? qa(a[4]) : 0, a[5] ? 1 : 0, a[6] ? 1 : 0];
}
const EVENTS = new Set(['sw', 'ord', 'pass', 'drop', 'tap', 'candle', 'next']);
/** A logged event, quantized and checked: ['sw', i] · ['ord', kind, x, z, all, regroup] · ['pass'] · ['drop'] · ['tap'] · ['candle'] · ['next']. */
export function cleanEvent(e) {
  if (!Array.isArray(e) || !EVENTS.has(e[0])) return null;
  if (e[0] === 'sw') return Number.isInteger(e[1]) && e[1] >= 0 && e[1] < 5 ? ['sw', e[1]] : null;
  if (e[0] === 'ord') {
    if (!['move', 'hold', 'escort'].includes(e[1])) return null;
    const x = q3(e[2]), z = q3(e[3]);
    if (e[1] === 'move' && (x < MAP.minX - 1 || x > MAP.maxX + 1 || z < MAP.minZ - 1 || z > MAP.maxZ + 1)) return null;
    return ['ord', e[1], e[1] === 'move' ? x : 0, e[1] === 'move' ? z : 0, e[4] ? 1 : 0, e[5] ? 1 : 0];
  }
  return [e[0]];
}

/**
 * One match between two fives. opts: { teams: [five, five], seed (scored runs: every roll comes from it), lead (start the
 * player on the lead coin in normal attack rounds), touch (touch aim assist), record (keep the input log), fx (hooks) }.
 */
export function createArena(opts = {}) {
  const teams = opts.teams, touch = !!opts.touch, seeded = opts.seed != null, leadOpening = opts.lead !== false && !seeded;
  const fx = new Proxy(opts.fx ?? {}, { get: (t, k) => (typeof t[k] === 'function' ? t[k] : () => undefined) });
  let rand = Math.random;
  // ---------------- state ----------------
  let units = [], match = newMatch(), round = null, bag = null, me = null, now = 0, roundT = 0, halted = true, decisive = '', plantLine = '';
  let pendingSwitch = null, botAt = 0, allyAt = 0, sightAt = 0, lastTick = 0, steps = 0;
  let roundPlays = [], mstats = new Map();
  const memory = [new Map(), new Map()]; // per side: enemy unit -> { pos, t }
  const bot = { site: 'A', switched: false, think: 0 };
  const you = { shots: 0, hits: 0, kills: 0, dmg: 0, plants: 0, defuses: 0 };
  const shotStats = [{ shots: 0, aimed: 0, hits: 0, dmg: 0 }, { shots: 0, aimed: 0, hits: 0, dmg: 0 }];
  const sweepPlays = [];
  const qa = { oldEscort: false, noScreen: false, noRoles: false, noCandles: false };
  // player intent that lives across steps: a tapped attack waits for the cooldown; E is one action per press
  const pin = { tap: false, candle: false, actUsed: false, frame: cleanFrame([]) };
  // the input log a scored run sends: frames only when they change, events with the step they happened before
  const log = opts.record ? { v: SIM_VERSION, touch: touch ? 1 : 0, frames: [], events: [], checks: [] } : null;
  let lastFrameKey = '';

  const living = (side) => units.filter((u) => u.side === side && u.alive);
  const enemiesOf = (u) => units.filter((e) => e.side !== u.side && e.alive);
  const isAttack = (u) => u.side === round.attack;
  const markedBy = (e, side) => e.alive && e.markSide === side && e.markedUntil > now;
  const known = (side, maxAge = 3) => [...memory[side]].filter(([, v]) => now - v.t <= maxAge).map(([e, v]) => ({ e, pos: v.pos }));

  function makeUnit(card, side, i) {
    const role = arenaRole(card.role), ally = side === 0;
    return {
      card, side, i, role, hp: role.hp, maxHp: role.hp, alive: true, view: null,
      pos: new Vec3(), vel: new Vec3(), aim: new Vec3(1, 0, 0), path: [], pathGoal: null, repath: 0,
      order: { kind: ally ? 'escort' : 'hold', point: null }, goal: null, cd: rand() * .3, focus: null, seenAt: -99, react: 0,
      acting: null, flash: 0, still: 0, lastHitBy: null,
      loadout: loadoutOf(card), candle: candleState(loadoutOf(card)), candleAim: null, telegraphAt: -99, markedUntil: -99, markSide: null, markedBy: null, dodge: 0,
      stats: { dmg: 0, kills: 0, candleHits: 0, where: null, plants: 0, defuses: 0, plays: [] }, punch: 0, job: null, jobNow: null, holding: false, jobLag: 0,
    };
  }

  // ======================= ROUND FLOW =======================
  function startRound(spec) {
    fx.clearUnits(units); units = [];
    memory[0].clear(); memory[1].clear(); decisive = ''; plantLine = ''; roundPlays = []; pendingSwitch = null; roundT = 0; sweepPlays.length = 0;
    // scored runs: every roll this round comes from the event seed, so everyone faces the same Bot 1 choices
    if (seeded) rand = seededRng(`${opts.seed}:${spec.n}`);
    if (spec.n === 1) resetMatchStats();
    round = newRound(spec);
    units = [0, 1].flatMap((side) => teams[side].map((card, i) => makeUnit(card, side, i)));
    for (const u of units) {
      const spots = SPAWN[u.side === round.attack ? 'attack' : 'defend']; const [x, z] = spots[u.i];
      u.pos.set(x, 0, z); u.aim.set(u.side === round.attack ? 1 : -1, 0, 0);
      // defending, your coins start on their role posts (auto); any order you give replaces that
      u.order = { kind: u.side === 0 ? (u.side === round.attack ? 'escort' : 'hold') : 'hold', point: u.side === 0 && u.side !== round.attack ? u.pos.clone() : null, auto: u.side === 0 && u.side !== round.attack };
      u.view = fx.makeUnit(u) ?? null;
    }
    // the bag starts with the attackers' Runner when there is one (your first Runner; Bot 1's fastest coin), else your first pick
    const attackers = units.filter((u) => u.side === round.attack);
    const carrier = round.attack === 0 ? attackers.find((u) => u.role.key === 'Runner') ?? attackers[0] : [...attackers].sort((a, b) => b.role.speed - a.role.speed)[0];
    bag = { state: 'carried', carrier, pos: carrier.pos.clone(), droppedAt: 0, handTo: null };
    bot.site = rand() < .5 ? 'A' : 'B'; bot.switched = false; bot.think = 0;
    // in a normal attack round with a Runner, you start on the lead coin (Entry or Brawler) and the Runner carries
    const lead = round.attack === 0 && leadOpening && carrier.role.key === 'Runner' ? attackers.find((u) => u.role.key === 'Entry' || u.role.key === 'Brawler') : null;
    const openingCoin = round.attack === 0 ? lead ?? carrier : units.find((u) => u.side === 0 && u.i === 0);
    me = null; setControlled(openingCoin, false);
    halted = false; pin.tap = pin.candle = false; pin.actUsed = true;
    fx.roundStart({ round, spec, lead, carrier });
  }
  function resetMatchStats() { mstats = new Map(); Object.assign(you, { shots: 0, hits: 0, kills: 0, dmg: 0, plants: 0, defuses: 0 }); }
  function addRoundStats() {
    for (const u of units) {
      const k = `${u.side}:${u.i}`;
      const m = mstats.get(k) ?? { side: u.side, i: u.i, card: u.card, role: u.role, kills: 0, dmg: 0, plants: 0, defuses: 0, candleHits: 0, holdKills: 0, outs: 0, plays: [] };
      m.plays.push(...u.stats.plays);
      m.kills += u.stats.kills; m.dmg += u.stats.dmg; m.plants += u.stats.plants; m.defuses += u.stats.defuses; m.candleHits += u.stats.candleHits;
      if (u.side !== round.attack) m.holdKills += u.stats.kills;
      if (!u.alive) m.outs++;
      mstats.set(k, m);
    }
  }
  function endRound() {
    halted = true; pin.tap = pin.candle = false; pin.actUsed = true;
    const survivors = [living(0).length, living(1).length];
    // a clutch: the round won by your side's last coin standing
    if (round.winner === 0 && survivors[0] === 1 && units.filter((u) => u.side === 0).length === 5) {
      const last = living(0)[0];
      if (last && (round.planter === last.card.ticker || round.defuser === last.card.ticker || last.stats.kills >= 1)) credit(last, 'Last coin standing', `${T(last)} closed it out alone. Diamond hands.`);
    }
    recordRound(match, round, survivors);
    addRoundStats();
    const last = match.rounds.at(-1); last.play = decisive; last.summary = playSummary();
    Object.assign(last, { site: round.site, planter: round.planter, planterSide: round.planterSide, defuser: round.defuser, defuserSide: round.defuserSide, clockLeft: Math.max(0, round.clock), duration: +roundT.toFixed(1), steps, check: checksum() });
    last.plays = roundPlays.slice();
    if (log) log.checks.push([steps, last.check]);
    fx.roundOver({ round, last, next: nextRound(match), won: round.winner === 0 });
  }
  /** One or two sentences on how the round was won: who did the objective, who held which part of the map, any big candle. */
  function playSummary() {
    const w = round.winner, team = units.filter((u) => u.side === w);
    const top = (list) => [...list].sort((a, b) => b.stats.dmg - a.stats.dmg)[0];
    const say = (u) => `${T(u)}`, held = (u) => (u.stats.where ? ` held ${u.stats.where}` : ' covered');
    let line = '';
    if (/planted|breached/.test(round.why) && plantLine) {
      const planter = units.find((u) => plantLine.startsWith(T(u))), help = top(team.filter((u) => u !== planter && u.stats.dmg > 0));
      line = help ? `${say(planter)} planted at Site ${round.site} while ${say(help)}${held(help)}.` : `${say(planter)} planted at Site ${round.site}.`;
    } else if (/defused/i.test(round.why)) {
      const d = units.find((u) => decisive.startsWith(T(u))), help = top(team.filter((u) => u !== d && u.stats.dmg > 0));
      line = d ? (help ? `${say(d)} defused at Site ${round.site} while ${say(help)}${held(help)}.` : `${say(d)} defused at Site ${round.site}.`) : '';
    } else {
      const best = top(team.filter((u) => u.stats.kills > 0));
      if (best) line = `${say(best)}${best.stats.where ? ` won ${best.stats.where}` : ''} with ${best.stats.kills} takedown${best.stats.kills > 1 ? 's' : ''}.`;
      if (/Time ran out/.test(round.why)) line = (w === round.defend ? 'The defence held until time ran out. ' : '') + line;
    }
    const sw = [...sweepPlays].sort((a, b) => b.hits - a.hits)[0];
    if (sw) line += ` ${T(sw.u)}'s Red Sweep caught ${sw.hits} at ${sw.where}.`;
    return line.trim();
  }
  /** The coin of the match, from what actually happened: who secured the bag, who shut the door, else who led. */
  function coinOfMatch() {
    const ours = [...mstats.values()].filter((m) => m.side === 0), won = match.winner === 0;
    const by = (t) => ours.find((m) => m.card.ticker === t);
    const lastWon = [...match.rounds].reverse().find((r) => r.winner === 0);
    if (won && lastWon) {
      if (lastWon.attack === 0 && lastWon.planterSide === 0 && by(lastWon.planter)) { const m = by(lastWon.planter); return { m, line: `$${m.card.ticker} secured the bag`, why: `Planted at Site ${lastWon.site}${m.kills ? ` and took out ${m.kills}` : ''}${m.plays.length > 1 ? ` · ${m.plays.length} plays that counted` : ''}.` }; }
      if (lastWon.attack === 1 && lastWon.defuserSide === 0 && by(lastWon.defuser)) { const m = by(lastWon.defuser); return { m, line: `$${m.card.ticker} shut the door`, why: `Defused the bag at Site ${lastWon.site}.` }; }
      if (lastWon.attack === 1) { const m = [...ours].sort((x, y) => y.holdKills - x.holdKills || y.dmg - x.dmg)[0]; if (m?.holdKills >= 2) return { m, line: `$${m.card.ticker} shut the door`, why: `${m.holdKills} takedowns holding the sites.` }; }
    }
    const worth = (m) => m.plays.length * 1.5 + m.kills + m.dmg / 120;
    const best = [...ours].sort((x, y) => worth(y) - worth(x))[0];
    if (best && best.plays.length) return { m: best, line: won ? `$${best.card.ticker} made the plays` : `$${best.card.ticker} kept it close`, why: `${best.plays.length} play${best.plays.length === 1 ? '' : 's'} that counted: ${best.plays.slice(-1)[0].title.toLowerCase()}${best.kills ? `, ${best.kills} takedown${best.kills === 1 ? '' : 's'}` : ''}.` };
    if (best && (best.kills || best.dmg >= 40)) return { m: best, line: won ? `$${best.card.ticker} led the squad` : `$${best.card.ticker} kept it close`, why: `${best.kills} takedown${best.kills === 1 ? '' : 's'} and ${Math.round(best.dmg)} damage.` };
    return { m: null, line: won ? 'A squad win' : 'Bot 1 took this one', why: 'No standout this time. Run it back.' };
  }
  /** A short fingerprint of the field, compared between the browser and the server replay at the end of each round. */
  function checksum() {
    let h = 2166136261;
    const mix = (n) => { const s = String(Math.round(n * 100)); for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; };
    for (const u of units) { mix(u.pos.x); mix(u.pos.z); mix(u.hp); mix(u.alive ? 1 : 0); }
    mix(round.clock); mix(round.winner ?? -1); mix(steps);
    return h.toString(36);
  }

  // ======================= CONTROL =======================
  function setControlled(u, announce = true) {
    if (!u || !u.alive) return;
    if (me) {
      if (me.alive && me.side === 0) {
        const others = living(0).filter((x) => x !== me && x !== u), kinds = new Set(others.map((x) => x.order.kind)), kind = kinds.size === 1 ? [...kinds][0] : 'hold';
        me.order = others.length && others.every((x) => x.order.auto) ? { kind: 'hold', point: me.pos.clone(), auto: true } : kind === 'escort' ? { kind, point: null } : kind === 'move' && others[0].order.point ? { kind, point: coverNear(slot(others[0].order.point, others.length, others.length + 1, 1.8), null) } : { kind: 'hold', point: me.pos.clone() };
        me.path = []; me.goal = me.order.point ?? me.pos.clone();
      }
    }
    if (bag) bag.handTo = null;
    me = u; me.path = []; me.acting = null;
    if (announce) fx.feed(`Now controlling ${T(u)} · ${u.role.label}`, 'mine');
    fx.controlled(u);
  }
  /**
   * A deliberate switch (1–5, the roster). A plant or defuse in progress stops. If your side carries the bag it goes
   * with you under the pass rule (breach-rules bagOnSwitch): within 4.5 m and in sight it changes hands at once;
   * otherwise the carrier walks it over and Take bag lights up when it is close. Planted and dropped bags stay put.
   */
  function switchTo(i) {
    const u = units.find((x) => x.side === 0 && x.i === i && x.alive); if (!u || u === me) return;
    if (me) me.acting = null;
    u.acting = null;
    setControlled(u);
    if (!round || round.phase === 'over' || round.attack !== 0) return;
    const c = bag.carrier;
    const rule = bagOnSwitch({ state: bag.state, carrierSide: c?.side, carrierAlive: !!c?.alive, nextIsCarrier: c === u, nextAlive: u.alive, dist: c ? c.pos.distanceTo(u.pos) : Infinity, sight: c ? sees(c.pos, u.pos) : false });
    if (rule === 'transfer') giveBag(c, u, 'handed the bag to');
    else if (rule === 'bring') { bag.handTo = u; c.path = []; c.acting = null; allyAt = 0; fx.feed(`${T(c)} is bringing you the bag · ${Math.round(c.pos.distanceTo(u.pos))} m away`, 'mine key'); }
    fx.changed();
  }
  /** Move sends a pair (the two teammates nearest the mark, never the coin with the bag); all sends everyone. */
  function moveSpots(point) {
    const others = living(0).filter((u) => u !== me), used = [];
    const spots = others.map((u, k) => { const s = coverNear(slot(point, k, others.length, 1.8), null, used); used.push(s); return [u, s]; });
    const pair = [...spots].sort((a, b) => (a[0].pos.distanceTo(point) + (a[0] === bag.carrier ? 99 : 0)) - (b[0].pos.distanceTo(point) + (b[0] === bag.carrier ? 99 : 0))).slice(0, 2).map((x) => x[0]);
    // each entry carries the route that teammate would really walk, so the preview shows a flank as a flank
    return spots.map(([u, s]) => [u, s, pair.includes(u), [u.pos.clone(), ...findPath(u.pos, s)]]);
  }
  function orderOthers(kind, point, all = false, regroup = false) {
    const others = living(0).filter((u) => u !== me); if (!others.length) return;
    const list = kind === 'move' ? moveSpots(point).filter((x) => all || x[2]) : null, spots = list && new Map(list.map(([u, s]) => [u, s]));
    others.forEach((u) => {
      if (spots && !spots.has(u)) return;
      u.path = []; u.pathGoal = null; u.acting = null;
      if (kind === 'move') u.order = { kind, point: spots.get(u) };
      else if (kind === 'hold') u.order = { kind, point: u.pos.clone() };
      else u.order = { kind: 'escort', point: null };
      u.goal = u.order.point;
    });
    if (kind === 'move') fx.ping(point, COL.mint);
    const anchorName = bag.carrier?.side === 0 && bag.carrier !== me ? `${bag.carrier.card.ticker} (the bag)` : 'you';
    fx.feed(kind === 'move' ? (list.length === others.length && others.length > 2 ? 'All four · moving to the marks' : `${list.map((x) => T(x[0])).join(' and ')} · moving to the marks`) : kind === 'hold' ? 'Squad · holding position' : regroup ? `Regroup · the other ${others.length} follow ${anchorName}` : `Squad · escorting ${anchorName}`, 'mine');
    if (kind === 'escort') for (const u of others) fx.ping(u.pos, COL.mint, 'soft');
    allyAt = 0; fx.ordered(kind);
  }

  // ======================= BAG =======================
  function dropBag(by, why) {
    if (bag.state !== 'carried') return;
    bag.state = 'dropped'; bag.pos.copy(by.pos).setY(0); bag.carrier = null; bag.droppedAt = now; bag.dropper = by; by.acting = null;
    fx.feed(`Bag dropped · ${why}`, 'key'); fx.sfx('interrupt'); fx.ping(bag.pos, COL.sand);
    fx.changed();
  }
  function pickBag(u) {
    const lost = bag.state === 'dropped' ? now - bag.droppedAt : null;
    bag.state = 'carried'; bag.carrier = u;
    fx.feed(`${T(u)} picked up the bag`, u.side === 0 ? 'mine key' : 'theirs key'); fx.sfx('bag');
    // a recovery counts as a play when it was contested (a defender in sight of the bag) or the Runner went and got it,
    // not when the bag simply fell at a teammate's feet
    if (u.side === 0 && lost !== null && bag.dropper?.side === 0 && round.attack === 0) {
      const contested = enemiesOf(u).some((e) => e.pos.distanceTo(u.pos) < 12 && sees(e.pos, u.pos)), ran = u.job === 'runner' && (bag.dropper.pos.distanceTo(u.pos) < 12) && lost > .6;
      if ((contested || ran) && !u.stats.plays.some((p) => p.title === 'Recovered the bag')) credit(u, 'Recovered the bag', `${T(u)} got the bag back ${lost.toFixed(1)} s after it dropped${contested ? ' with Bot 1 in sight' : ''}`);
    }
    fx.changed();
  }
  function giveBag(from, to, verb) {
    from.acting = null;
    bag.state = 'carried'; bag.carrier = to; bag.handTo = null;
    fx.bagPass(from.pos, to.pos);
    fx.feed(`${T(from)} ${verb} ${T(to)}${to === me ? ' · you have the bag' : ''}`, 'mine key'); fx.sfx('bag');
    allyAt = 0; fx.changed();
  }
  /** The teammate a pass from the coin you control would reach: in reach and in sight, nearest your aim. */
  function passTarget() {
    if (!me?.alive) return null;
    return living(0).filter((u) => u !== me && u.pos.distanceTo(me.pos) < PASS_R && sees(u.pos, me.pos))
      .map((u) => ({ u, s: u.pos.distanceTo(me.pos) + u.pos.clone().sub(me.pos).normalize().angleTo(me.aim) * 1.5 }))
      .sort((a, b) => a.s - b.s)[0]?.u ?? null;
  }
  /** F / Pass bag. Carrying: hand it to the nearest teammate. Not carrying: take it from a teammate in reach, or call them over. */
  function passAction() {
    if (!me?.alive || !round || round.attack !== 0 || round.phase !== 'live') return;
    if (bag.carrier === me) {
      const t = passTarget();
      if (t) { giveBag(me, t, 'passed the bag to'); bag.passedAt = now; } else fx.feed(`No teammate within ${PASS_R} m to pass to`, 'mine');
      return;
    }
    const c = bag.carrier;
    if (c?.side !== 0) return;
    if (c.pos.distanceTo(me.pos) < PASS_R && sees(c.pos, me.pos)) giveBag(c, me, 'handed the bag to');
    else { bag.handTo = me; c.path = []; fx.feed(`${T(c)} is bringing you the bag`, 'mine'); allyAt = 0; }
  }

  // ======================= COMBAT =======================
  /** Choose what a shot at `aim` should hit: the visible enemy nearest the aim line, within range. */
  function assistTarget(u, aimDir, cone) {
    let best = null, bestScore = Infinity;
    for (const e of enemiesOf(u)) {
      const to = e.pos.clone().sub(u.pos); const d = to.length(); if (d > u.role.range * 1.08 || !sees(u.pos, e.pos)) continue;
      const ang = aimDir ? to.normalize().angleTo(aimDir) : 0; if (ang > cone) continue;
      const s = ang * 6 + d * .15 - (markedBy(e, u.side) ? 2 : 0); if (s < bestScore) { bestScore = s; best = e; }
    }
    return best;
  }
  /** The aim assist the coin you control gets with this frame: [aim direction or null, cone]. */
  const assistFor = (f = pin.frame) => (touch ? [null, Math.PI] : [me.aim, f[2] === AIM.dir ? .2 : f[2] === AIM.point ? .42 : 1.1]);
  /** First point where a shot from a to b would meet a box from `list`, or null. */
  function firstBlock(a, b, list) {
    let best = null;
    for (const box of list) { const t = segT(a.x, a.z, b.x, b.z, box); if (t >= 0 && (best === null || t < best)) best = t; }
    return best === null ? null : a.clone().lerp(b, best);
  }
  function shoot(u, target, aimDir) {
    u.cd = u.role.fireEvery; shotStats[u.side].shots++; if (target) shotStats[u.side].aimed++;
    if (u === me) { fx.sfx('fire'); fx.coach('fired'); }
    fx.muzzle(u.pos.clone().addScaledVector(aimDir, .6), u === me);
    const atMe = target === me, mine = u === me;
    if (!target) {
      // fired at nothing: the shot stops on the first wall
      const far = u.pos.clone().addScaledVector(aimDir, u.role.range), wall = firstBlock(u.pos, far, TALLS);
      fx.shot(u, wall ?? far, { kind: wall ? 'wall' : 'air', atMe, mine });
      if (u === me) {
        if (wall) fx.attackWhy('Blocked by a wall', 'wall', wall);
        else { const far2 = enemiesOf(me).filter((e) => now - e.seenAt < .35).sort((a, b) => a.pos.distanceTo(me.pos) - b.pos.distanceTo(me.pos))[0]; fx.attackWhy(far2 ? `Out of range · ${T(far2)} is ${Math.round(far2.pos.distanceTo(me.pos))} m, you reach ${me.role.range} m` : 'No enemy in sight', far2 ? 'range' : 'none', far2?.pos ?? null); }
      }
      return;
    }
    const d = u.pos.distanceTo(target.pos), pace = Math.min(1, u.vel.length() / u.role.speed);
    let acc = .9 - (d / u.role.range) * .3 - u.role.spread - pace * ((u.role.movingSpread ?? u.role.spread * 1.5) - u.role.spread + .12);
    const covered = inCover(target.pos, u.pos);
    if (covered) acc -= .22;
    const hit = rand() < Math.max(.12, acc);
    if (target === me) fx.underFire(u.pos, hit);
    if (!hit) {
      // a miss on a coin behind cover reads as the cover taking the shot
      const block = covered ? firstBlock(u.pos, target.pos, WAISTS) : null;
      const end = block ?? target.pos.clone().add(new Vec3((rand() - .5) * 1.6, 0, (rand() - .5) * 1.6));
      fx.shot(u, end, { kind: block ? 'cover' : 'miss', atMe, mine, target });
      if (block && u === me) fx.attackWhy(`${target.card.ticker} is behind cover`, 'cover', block);
      else if (u === me) fx.attackWhy(pace > .35 ? 'Missed · stop moving to aim steadier' : 'Missed', 'miss', null);
      return;
    }
    fx.shot(u, target.pos, { kind: 'hit', atMe, mine, target });
    let dmg = u.role.damage;
    if (u.role.opener && u.focus !== target) dmg *= u.role.opener;
    if (u.role.closeBonus && d < 5) dmg *= u.role.closeBonus;
    if (target.role.holdArmor && target.vel.length() < .3) dmg *= target.role.holdArmor;
    u.focus = target; shotStats[u.side].hits++; shotStats[u.side].dmg += dmg;
    if (u === me) { you.hits++; fx.learned('attack'); fx.attackWhy(''); }
    target.punch = .16;
    damage(target, dmg, u);
  }
  function damage(t, dmg, by) {
    if (!t.alive) return;
    by.stats.dmg += Math.min(dmg, t.hp); by.stats.where = areaName(by.pos); if (by === me) you.dmg += Math.min(dmg, t.hp);
    t.hp -= dmg; t.flash = .12; t.lastHitBy = by;
    // knockback is part of the match, the same with reduced effects on or off
    t.pos.addScaledVector(t.pos.clone().sub(by.pos).setY(0).normalize(), .12); collide(t.pos);
    fx.hurt(t, by, dmg, t === me, by === me);
    // being hit interrupts a plant or defuse
    if (t.acting) { fx.feed(`${T(t)} was hit · ${t.acting === 'plant' ? 'plant' : 'defuse'} interrupted`, 'key'); fx.sfx('interrupt'); t.acting = null; t.actBlock = .5; }
    if (t.hp <= 0) eliminate(t, by);
  }
  function eliminate(t, by) {
    const carried = bag.carrier;
    t.alive = false; t.hp = 0; t.path = []; t.acting = null; by.stats.kills++;
    cancelCandle(t.candle, t.loadout);
    fx.sfx('out'); fx.eliminated(t, by);
    if (by === me) { you.kills++; fx.knockout('Takedown', `${T(t)} is out`); fx.sfx('ko'); } // a play read below replaces this callout
    else if (t === me) fx.knockout('You were taken out', `${T(by)} got ${T(t)}`, 'down');
    const lastOne = living(t.side).length === 0;
    decisive = `${T(by)} took out ${T(t)}${lastOne ? `, the last ${t.side === round.attack ? 'attacker' : 'defender'}` : ''}.`;
    fx.feed(by === me ? `You took out ${T(t)} with ${T(by)}` : `${T(by)} took out ${T(t)}`, by === me ? 'mine key' : by.side === 0 ? 'mine' : 'theirs');
    readTakedown(t, by, carried);
    if (bag.carrier === t) dropBag(t, `${T(t)} went down`);
    if (t === me) {
      const next = living(0).sort((a, b) => a.pos.distanceTo(t.pos) - b.pos.distanceTo(t.pos))[0];
      if (next) pendingSwitch = { at: now + .55, from: t, next };
    }
  }

  // ======================= RED CANDLES =======================
  /** Where your candle goes: the enemy nearest your aim (mouse) or the nearest in sight (touch), else straight ahead. */
  function candlePoint(f) {
    const L = me.loadout, pt = aimPoint(f), dir = touch || !pt ? null : pt.clone().sub(me.pos).setY(0).normalize();
    let best = null, sc = Infinity;
    for (const e of enemiesOf(me)) {
      const to = e.pos.clone().sub(me.pos), d = to.length(); if (d > L.range + 1 || !sees(me.pos, e.pos) || now - e.seenAt > .5) continue;
      const ang = dir ? to.normalize().angleTo(dir) : 0; if (ang > (dir ? .45 : Math.PI)) continue;
      const v = ang * 6 + d * .15; if (v < sc) { sc = v; best = e; }
    }
    if (best) return best.pos.clone();
    if (!touch && pt && L.kind === 'sweep') return pt.clone();
    return me.pos.clone().addScaledVector(me.aim, Math.min(8, L.range));
  }
  /** The ground point the player aims at this frame: the mouse point, a point ahead in first person, or none. */
  function aimPoint(f) {
    if (f[2] === AIM.point) return new Vec3(f[3], 0, f[4]);
    if (f[2] === AIM.dir) return me.pos.clone().addScaledVector(me.aim, 9);
    return null;
  }
  /** Start this coin's candle at a ground point. Returns false if it is not ready. */
  function castCandle(u, point) {
    if (!u.alive || u.acting || qa.noCandles) return false;
    const L = u.loadout, aim = clampAim(u.pos, point, L.range), ev = startCandle(u.candle, L, aim);
    if (!ev.length) return false;
    u.candleAim = new Vec3(aim.x, 0, aim.z); u.aim.copy(u.candleAim.clone().sub(u.pos).setY(0).normalize());
    if (u === me) fx.coach('candle');
    if (L.kind === 'sweep') {
      u.telegraphAt = now;
      if (u.side === 0 || now - u.seenAt < 1) fx.feed(`${T(u)} winds up a Red Sweep · get out of the ring`, u.side === 0 ? 'mine' : 'theirs key');
      if (u === me || u.side === 1) fx.sfx('windup');
      fx.windup(u);
    }
    if (ev.includes('fire')) candleFire(u);
    return true;
  }
  function candleFire(u) {
    const L = u.loadout, dir = u.candleAim.clone().sub(u.pos).setY(0); if (dir.lengthSq() < .01) dir.copy(u.aim); dir.normalize();
    if (u === me || u.side === 0) fx.sfx('candle');
    if (L.kind === 'sweep') {
      const c = u.candleAim; let hits = 0;
      fx.sweep(c, L.radius);
      for (const e of enemiesOf(u)) {
        const d = e.pos.distanceTo(c), dmg = sweepDamage(L, d);
        if (!dmg || !sees(c, e.pos)) continue; // walls stop a sweep; waist cover does not
        hits++; damage(e, dmg, u);
      }
      u.stats.candleHits += hits;
      if (hits >= 2 || (hits && u.side === 0)) fx.feed(`${T(u)}'s Red Sweep caught ${hits}`, u.side === 0 ? 'mine key' : 'theirs key');
      if (hits >= 2) sweepPlays.push({ u, hits, where: areaName(c) });
      return;
    }
    // Wick and Flush: a candle at the enemy nearest the aim line, in range and in sight
    const cone = L.kind === 'flush' ? L.cone * 2 : .5;
    let target = null, best = Infinity;
    for (const e of enemiesOf(u)) {
      const to = e.pos.clone().sub(u.pos), d = to.length(); if (d > L.range || !sees(u.pos, e.pos)) continue;
      const ang = to.normalize().angleTo(dir); if (ang > cone) continue;
      const sc = ang * 6 + d * .12 - (markedBy(e, u.side) ? 1.5 : 0); if (sc < best) { best = sc; target = e; }
    }
    const end = target ? target.pos.clone() : (firstBlock(u.pos, u.pos.clone().addScaledVector(dir, L.range), TALLS) ?? u.pos.clone().addScaledVector(dir, L.range));
    const covered = target && inCover(target.pos, u.pos);
    const lands = target && rand() < (L.kind === 'wick' ? (covered ? .5 : 1) : (covered ? .6 : .88));
    fx.candleShot(u, end, { kind: L.kind, lands: !!lands, covered: !!covered, block: !lands && covered ? firstBlock(u.pos, target.pos, WAISTS) : null });
    if (!lands) return;
    let dmg = L.damage; if (target.role.holdArmor && target.vel.length() < .3) dmg *= target.role.holdArmor;
    u.stats.candleHits++;
    if (L.kind === 'wick') {
      target.markedUntil = now + L.mark; target.markSide = u.side; target.markedBy = u; memory[u.side].set(target, { pos: target.pos.clone(), t: now });
      if (u.side === 0) { target.seenAt = now; if (u === me) fx.feed(`${T(target)} is marked · your squad focuses it`, 'mine'); }
    }
    damage(target, dmg, u);
  }
  /** A Red Sweep ring this coin stands in, if any (the enemy's, mid-windup). */
  function sweepThreat(u) {
    for (const e of units) if (e.side !== u.side && e.alive && e.candle.phase === 'windup' && e.loadout.kind === 'sweep' && e.candleAim && u.pos.distanceTo(e.candleAim) < e.loadout.radius + .5) return e;
    return null;
  }
  /** Bots and teammates read a target and decide whether to spend the candle on it. */
  function aiCandle(u, target) {
    if (!candleReady(u.candle) || u.acting || u.react < .5) return;
    const L = u.loadout, d = u.pos.distanceTo(target.pos);
    if (d > L.range) return;
    if (L.kind === 'wick') { if (!markedBy(target, u.side)) castCandle(u, target.pos); return; }
    if (L.kind === 'flush') { if (d < L.range * .85) castCandle(u, target.pos); return; }
    // Red Sweep: worth a charge on two or more, on the bag, or on a coin planting/defusing or parked in cover
    const crowd = enemiesOf(u).filter((e) => e.pos.distanceTo(target.pos) < L.radius && sees(u.pos, e.pos)).length;
    if (crowd >= 2 || target === bag.carrier || target.acting || (target.vel.length() < .3 && inCover(target.pos, u.pos))) castCandle(u, target.pos);
  }
  function stepCandles(dt) {
    for (const u of units) {
      if (!u.alive) continue;
      for (const ev of stepCandle(u.candle, u.loadout, dt)) if (ev === 'fire') candleFire(u);
    }
  }
  /** Where a coin is, in the words the HUD and the play summary use. */
  function areaName(p) {
    const site = Object.keys(SITES).find((k) => p.distanceTo(SITES[k]) < SITE_R + 2.5);
    if (site) return `Site ${site}`;
    if (p.x < -15) return round?.attack === 0 ? 'the attack spawn' : 'their spawn';
    if (p.z < -8) return 'A Long'; if (p.z > 8) return 'B Long';
    return 'Mid';
  }

  // ======================= MOVEMENT =======================
  function steer(u, dir, dt, speedScale = 1) {
    speedScale *= candleSpeed(u.candle, u.loadout);
    const max = u.role.speed * speedScale * (bag.carrier === u ? .9 : 1) * (u.acting ? 0 : 1);
    const want = dir.lengthSq() > 1e-4 ? dir.clone().setY(0).normalize().multiplyScalar(max * Math.min(1, dir.length())) : new Vec3();
    const accel = want.lengthSq() > u.vel.lengthSq() ? 34 : 26;
    u.vel.lerp(want, 1 - dexp(-accel * dt / Math.max(1, max)));
    u.pos.addScaledVector(u.vel, dt); collide(u.pos);
  }
  function followPath(u, dt, speedScale = 1) {
    if (!u.goal) { steer(u, new Vec3(), dt); return; }
    if (!u.pathGoal || u.pathGoal.distanceTo(u.goal) > .6 || (u.repath -= dt) <= 0) { u.path = findPath(u.pos, u.goal); u.pathGoal = u.goal.clone(); u.repath = .9 + rand() * .4; }
    while (u.path.length && u.path[0].distanceTo(u.pos) < .35) u.path.shift();
    const next = u.path[0];
    if (!next || u.pos.distanceTo(u.goal) < .4) { steer(u, new Vec3(), dt); return; }
    const to = next.clone().sub(u.pos); const slow = u.path.length === 1 ? Math.min(1, to.length() / 1.2) : 1;
    steer(u, to.normalize().multiplyScalar(slow), dt, speedScale);
  }
  function separate() {
    const alive = units.filter((u) => u.alive);
    for (let a = 0; a < alive.length; a++) for (let b = a + 1; b < alive.length; b++) {
      const A = alive[a], B = alive[b], d = A.pos.distanceTo(B.pos);
      if (d < R * 2 && d > 1e-4) { const push = B.pos.clone().sub(A.pos).multiplyScalar((R * 2 - d) / d / 2); if (A !== me) A.pos.sub(push); if (B !== me) B.pos.add(push); if (A === me) B.pos.add(push); if (B === me) A.pos.sub(push); collide(A.pos); collide(B.pos); }
    }
  }

  // ======================= SIGHT / MEMORY =======================
  function updateSight() {
    for (const u of units) if (u.alive) {
      for (const e of enemiesOf(u)) {
        if (u.pos.distanceTo(e.pos) < 24 && sees(u.pos, e.pos)) { memory[u.side].set(e, { pos: e.pos.clone(), t: now }); if (u.side === 0) e.seenAt = now; }
      }
    }
    for (const e of units) if (markedBy(e, 0) || markedBy(e, 1)) { memory[e.markSide].set(e, { pos: e.pos.clone(), t: now }); if (e.markSide === 0) e.seenAt = now; }
    for (const m of memory) for (const [e, v] of m) if (!e.alive || now - v.t > 6) m.delete(e);
  }

  // ======================= AI =======================
  /** Bot 1's squad. Shares what any of its coins saw in the last few seconds, commits to a site, reacts to the carrier, a flank or a plant. */
  function botBrain() {
    const side = 1, squad = living(side); if (!squad.length) return;
    const seen = known(side, 4);
    if (round.attack === side) {
      if (bag.state === 'planted') {
        squad.forEach((u, k) => { u.goal = coverNear(slot(bag.pos, k, squad.length, 3.4), null); u.acting = null; });
        return;
      }
      if (bag.state === 'dropped') {
        const runner = [...squad].sort((a, b) => a.pos.distanceTo(bag.pos) - b.pos.distanceTo(bag.pos))[0];
        squad.forEach((u, k) => { u.goal = u === runner ? bag.pos.clone() : slot(bag.pos, k, squad.length, 3); });
        return;
      }
      const carrier = bag.carrier;
      // switch sites once if the chosen site is visibly stacked and the other is not
      if (!bot.switched && carrier && carrier.pos.x < 7) {
        const at = (k) => seen.filter(({ pos }) => pos.distanceTo(SITES[k]) < 8).length;
        const other = bot.site === 'A' ? 'B' : 'A';
        if (at(bot.site) >= 2 && at(other) <= 1) { bot.site = other; bot.switched = true; fx.feed('Bot 1 rotates toward the open site', 'theirs'); }
      }
      const site = SITES[bot.site];
      const escorts = squad.filter((u) => u !== carrier).sort((a, b) => a.pos.distanceTo(carrier.pos) - b.pos.distanceTo(carrier.pos));
      if (inSite(carrier.pos) === bot.site || inSite(carrier.pos)) {
        carrier.goal = carrier.pos.clone(); carrier.acting = carrier.actBlock > 0 ? null : 'plant';
      } else {
        const via = carrier.pos.x < 2 ? LANE[escorts.length > 2 ? 'mid' : bot.site] : site;
        carrier.goal = carrier.pos.distanceTo(via) < 2 ? site.clone() : via.clone();
      }
      escorts.forEach((u, k) => {
        if (k < 2) u.goal = slot(carrier.pos, k, 2, 2.2);
        else u.goal = (u.pos.x < 4 ? LANE.mid : site).clone().add(new Vec3(0, 0, k % 2 ? 2 : -2)); // pincer from mid
      });
      return;
    }
    // defending
    if (bag.state === 'planted') {
      const attackersNear = seen.filter(({ pos }) => pos.distanceTo(bag.pos) < 9).length;
      const defuser = [...squad].sort((a, b) => a.pos.distanceTo(bag.pos) - b.pos.distanceTo(bag.pos))[0];
      squad.forEach((u, k) => {
        if (u === defuser && (attackersNear === 0 || !living(round.attack).length)) {
          u.goal = bag.pos.clone(); u.acting = u.pos.distanceTo(bag.pos) < 1.4 && u.actBlock <= 0 ? 'defuse' : null;
        } else { u.acting = null; u.goal = coverNear(slot(bag.pos, k, squad.length, 4), null); }
      });
      return;
    }
    const threat = bag.state === 'carried' ? seen.find(({ e }) => e === bag.carrier) : (bag.state === 'dropped' ? { pos: bag.pos } : null);
    const hot = threat ? nearestSite(threat.pos) : null;
    squad.forEach((u) => {
      u.acting = null;
      const home = u.i < 2 ? 'A' : u.i < 4 ? 'B' : 'mid';
      let goal;
      if (hot && threat.pos.x > -4 && (home === 'mid' || (home !== hot && u.i % 2 === 0))) goal = DEFEND_POSTS(hot)[u.i % 2];
      else if (home === 'mid') goal = new Vec3(9.5, 0, seen.length ? 1.8 : 0);
      else goal = DEFEND_POSTS(home)[u.i % 2];
      u.goal = coverNear(goal, threat?.pos ?? new Vec3(0, 0, 0));
    });
  }
  // ======================= ROLE JOBS =======================
  // What a drafted role does on its own while its coin is on Escort (attack) or on its post (defence). The first coin of
  // each role takes the job; a second coin of the same role escorts like any other. Move and Hold orders always win.
  function assignJobs() {
    const taken = new Set();
    for (const u of units) if (u.side === 0) u.job = null;
    for (const u of living(0).sort((a, b) => a.i - b.i)) {
      const j = JOB_OF[u.role.key];
      if (u === me || !j || taken.has(j)) continue;
      taken.add(j); u.job = j;
    }
  }
  /** The door a threat would come through: nearest the closest enemy seen lately, else the mid door. Sticks for 4 s. */
  function holdDoor(u, site) {
    if (u.door && u.doorSite === site && now - u.doorAt < 4) return u.door;
    const foes = known(0, 5).sort((a, b) => a.pos.distanceTo(SITES[site]) - b.pos.distanceTo(SITES[site]));
    const f = foes[0]?.pos, door = !f ? 'mid' : f.distanceTo(DOORS[site].lane) < f.distanceTo(DOORS[site].mid) ? 'lane' : 'mid';
    if (door !== u.door || site !== u.doorSite) { u.door = door; u.doorSite = site; u.doorAt = now; }
    return door;
  }
  /** Where the push is going: the planted or occupied site, else the site the anchor is heading toward. */
  function pushSite(anchor) {
    if (bag.state === 'planted' && round.site) return round.site;
    const s = inSite(anchor.pos); if (s) return s;
    const fwd = (anchor.vel.lengthSq() > .25 ? anchor.vel : anchor.aim).clone().setY(0);
    if (fwd.lengthSq() < .01) fwd.set(1, 0, 0);
    return nearestSite(anchor.pos.clone().addScaledVector(fwd.normalize(), 8));
  }
  const headingOf = (a) => { const f = (a.vel.lengthSq() > .25 ? a.vel : a.aim).clone().setY(0); return f.lengthSq() < .01 ? v3(1, 0) : f.normalize(); };
  /** A spot near `ideal` that is open and reachable in a straight line from `from`, or null. */
  function openNear(ideal, from, used = []) {
    const ok = (p) => open(...toCell(p.x, p.z)) && walkable(from, p) && used.every((g) => !g || g.distanceTo(p) > 1.1);
    if (ok(ideal)) return ideal;
    for (const r of [.6, 1.2, 1.8, 2.6]) for (let a = 0; a < 8; a++) { const p = ideal.clone().add(v3(dcos(a * Math.PI / 4) * r, dsin(a * Math.PI / 4) * r)); if (ok(p)) return p; }
    return null;
  }
  const nearFoe = (p, r) => known(0, 2).filter(({ e }) => e.alive && e.pos.distanceTo(p) < r).sort((a, b) => a.pos.distanceTo(p) - b.pos.distanceTo(p))[0];
  /** Attack: the role's job around the escort anchor. Returns true when it set a goal. */
  function attackJob(u, anchor) {
    u.holding = false; u.jobLag = 0;
    const site = pushSite(anchor), onSite = bag.state === 'planted' || (bag.carrier?.side === 0 && !!inSite(bag.carrier.pos));
    const others = living(0).filter((x) => x !== u && x !== me).map((x) => x.goal);
    if (u.job === 'anchor' && onSite) {
      const door = holdDoor(u, site); u.goal = coverNear(HOLDS[site][door], DOORS[site][door], others);
      u.holding = u.pos.distanceTo(u.goal) < 1.2; u.jobNow = `Holding ${DOOR_WORD[door]} door`; u.jobLag = 99; return true;
    }
    if (u.job === 'marksman' && onSite) {
      const anchorCoin = living(0).find((x) => x.job === 'anchor'), door = anchorCoin?.door && anchorCoin.doorSite === site ? otherDoor(anchorCoin.door) : 'lane';
      u.goal = LONG_POST[site][door].clone(); u.holding = u.pos.distanceTo(u.goal) < 1.2; u.jobNow = `Covering ${DOOR_WORD[door]} angle`; u.jobLag = 99; return true;
    }
    if (onSite) return false; // point and Runner screen the planter with the escort shape
    const fwd = headingOf(anchor);
    if (u.job === 'point') {
      const foe = nearFoe(anchor.pos, 9);
      if (foe) { const to = foe.pos.clone().sub(u.pos).setY(0); u.goal = foe.pos.clone().addScaledVector(to.normalize(), -2.2); u.jobNow = 'Taking the fight'; u.jobLag = 99; return true; }
      // ahead of the anchor; in a tight lane any open spot ahead will do (the path finder walks it there)
      let p = openNear(anchor.pos.clone().addScaledVector(fwd, 3.8), anchor.pos, others);
      for (const ahead of [3, 2.2]) if (!p) { const q = anchor.pos.clone().addScaledVector(fwd, ahead); if (open(...toCell(q.x, q.z))) p = q; }
      if (p) { u.goal = p; u.jobNow = 'On point'; u.jobLag = 2.5; return true; }
    }
    if (u.job === 'marksman') {
      const watch = anchor.pos.clone().addScaledVector(fwd, 7);
      for (const back of [5.5, 4.5, 3.5]) {
        const p = openNear(anchor.pos.clone().addScaledVector(fwd, -back), anchor.pos, others);
        if (p && sees(p, watch)) { u.goal = p; u.jobNow = 'Covering the lane'; u.jobLag = back; return true; }
      }
    }
    if (u.job === 'anchor') {
      const p = openNear(anchor.pos.clone().addScaledVector(fwd, -2.6), anchor.pos, others);
      if (p) { u.goal = p; u.jobNow = 'Rear guard'; u.jobLag = 1.5; return true; }
    }
    if (u.job === 'runner' && bag.carrier === me) {
      // beside the carrier, ready to take a pass or pick the bag up if you go down
      const right = v3(-fwd.z, fwd.x), side = right.clone().multiplyScalar(u.i % 2 ? 1.5 : -1.5);
      const p = openNear(anchor.pos.clone().add(side).addScaledVector(fwd, .6), anchor.pos, others);
      if (p) { u.goal = p; u.jobNow = 'Covering the bag'; u.jobLag = 0; return true; }
    }
    return false;
  }
  /** Defence posts. Anchor holds the threatened site's door, Marksman covers the other site's long lane, Runner rotates. */
  function defendJob(u) {
    u.holding = false; u.jobLag = 99;
    const seen = known(0, 4), carrier = bag.state === 'carried' ? seen.find(({ e }) => e === bag.carrier) : null;
    const threat = carrier ?? (bag.state === 'dropped' ? { pos: bag.pos } : null);
    const hot = threat && threat.pos.x > -4 ? nearestSite(threat.pos) : null;
    const homeSite = SPAWN.defend[u.i][1] < 0 ? 'A' : 'B';
    if (u.job === 'anchor') {
      const site = hot ?? u.doorSite ?? homeSite, door = holdDoor(u, site);
      u.goal = coverNear(HOLDS[site][door], DOORS[site][door]); u.holding = u.pos.distanceTo(u.goal) < 1.2; u.jobNow = `Holding ${site} ${DOOR_WORD[door]} door`; return true;
    }
    if (u.job === 'marksman') {
      const a = living(0).find((x) => x.job === 'anchor'), site = a?.doorSite ? (a.doorSite === 'A' ? 'B' : 'A') : hot ?? homeSite;
      u.goal = LONG_POST[site].lane.clone(); u.holding = u.pos.distanceTo(u.goal) < 1.2; u.jobNow = `Covering ${site} long`; return true;
    }
    if (u.job === 'runner' && hot) { u.goal = coverNear(slot(SITES[hot], u.i, 5, 2.2), threat.pos); u.jobNow = `Rotating to ${hot}`; return true; }
    if (u.job === 'point') {
      if (carrier && carrier.pos.distanceTo(u.pos) < 10) { u.goal = carrier.pos.clone(); u.jobNow = 'Pushing the bag'; return true; }
      u.goal = coverNear(v3(12.8, hot === 'A' ? -1.5 : hot === 'B' ? 1.5 : 0), threat?.pos ?? v3(0, 0)); u.jobNow = 'Holding mid'; return true;
    }
    return false;
  }
  /** The player's four other coins follow their last order, react to the bag, and do their role's job. */
  function allyThink(u) {
    const squadAttacks = round.attack === 0;
    u.acting = u.acting === 'plant' || u.acting === 'defuse' ? u.acting : null;
    u.jobNow = null; u.holding = false; u.jobLag = 0;
    const free = u.order.kind === 'escort' || u.order.auto;
    // react to the objective first: the Runner goes for a dropped bag first, else the nearest coin does
    if (squadAttacks && bag.state === 'dropped' && u.order.kind !== 'hold') {
      const runner = living(0).find((x) => x.job === 'runner' && x.order.kind === 'escort');
      const nearest = living(0).filter((x) => x !== me).sort((a, b) => a.pos.distanceTo(bag.pos) - b.pos.distanceTo(bag.pos))[0];
      const meClose = me && me.alive && me.pos.distanceTo(bag.pos) < 3;
      if (u === runner && !meClose) { u.goal = bag.pos.clone(); u.jobNow = 'Getting the bag'; return; }
      if (!runner && nearest === u && (!me || me.pos.distanceTo(bag.pos) > 6)) { u.goal = bag.pos.clone(); return; }
    }
    if (squadAttacks && bag.carrier === u && inSite(u.pos)) { u.goal = u.pos.clone(); u.jobNow = 'Planting'; if (u.actBlock <= 0 && !enemiesOf(u).some((e) => e.pos.distanceTo(u.pos) < 6 && sees(u.pos, e.pos))) u.acting = 'plant'; return; }
    if (!squadAttacks && bag.state === 'planted') {
      const near = known(0, 2).filter(({ pos }) => pos.distanceTo(bag.pos) < 8).length;
      const byDist = living(0).filter((x) => x !== me).sort((a, b) => a.pos.distanceTo(bag.pos) - b.pos.distanceTo(bag.pos));
      // an Anchor defuses 30% faster, so it takes the defuse unless someone else is much closer
      const anchorCoin = byDist.find((x) => x.job === 'anchor'), defuser = anchorCoin && anchorCoin.pos.distanceTo(bag.pos) < byDist[0].pos.distanceTo(bag.pos) + 6 ? anchorCoin : byDist[0];
      if (u === defuser && (near === 0 || !living(1).length) && !(me && me.acting === 'defuse')) { u.goal = bag.pos.clone(); u.jobNow = 'Defusing'; if (u.pos.distanceTo(bag.pos) < 1.4 && u.actBlock <= 0) u.acting = 'defuse'; return; }
      if (u.order.kind !== 'hold' || u.order.auto) { u.goal = coverNear(slot(bag.pos, u.i, 5, 4), null); u.jobNow = 'Retaking'; return; }
    }
    if (squadAttacks && bag.carrier === u && bag.handTo === me && me?.alive) { u.goal = me.pos.clone(); return; }
    // an AI coin carrying the bag: the Runner runs it to a site with the squad; anyone else hands it to the Runner
    if (squadAttacks && bag.carrier === u && free) {
      const runner = living(0).find((x) => x.job === 'runner' && x !== u && x.order.kind === 'escort');
      if (u.job === 'runner') {
        const crew = living(0).filter((x) => x !== u && x.pos.distanceTo(u.pos) < 7).length;
        const site = pushSite(me?.alive ? me : u);
        if (crew >= 1 || !living(1).length) { u.goal = SITES[site].clone(); u.jobNow = `Running the bag to ${site}`; return; }
        u.goal = (me?.alive ? me.pos : u.pos).clone(); u.jobNow = 'Waiting for cover'; return;
      }
      // a bag you passed on purpose stays where you put it for a while
      if (runner && now - (bag.passedAt ?? -99) > 10 && runner.pos.distanceTo(u.pos) < PASS_R && sees(runner.pos, u.pos) && !enemiesOf(u).some((e) => e.pos.distanceTo(u.pos) < 8 && sees(u.pos, e.pos))) { giveBag(u, runner, 'handed the bag to the Runner,'); return; }
    }
    if (u.order.kind === 'hold' && !u.order.auto) { u.goal = u.order.point ?? u.pos.clone(); return; }
    if (u.order.kind === 'move') { u.goal = u.order.point; return; }
    if (u.order.auto) { if (!defendJob(u)) u.goal = u.order.point ?? u.pos.clone(); return; }
    // escort: the bag carrier on our side, else the coin you control
    const anchor = escortAnchor(u);
    if (!anchor || anchor === u) { u.goal = u.pos.clone(); return; }
    if (qa.oldEscort) { const k = living(0).filter((x) => x !== anchor).indexOf(u), s = slot(anchor.pos, k, 4, 2.3); if (!u.goal || u.goal.distanceTo(s) > 1.3) u.goal = open(...toCell(s.x, s.z)) ? s : anchor.pos.clone(); return; }
    if (squadAttacks && !qa.noRoles && u.job) {
      const prev = u.goal; if (attackJob(u, anchor)) { if (prev && prev.distanceTo(u.goal) < .8) u.goal = prev; return; }
    }
    const s = escortSlot(u, anchor);
    if (!u.goal || u.goal.distanceTo(s) > .8) u.goal = s;
  }
  function escortSlot(u, anchor) {
    // only the coins actually escorting share the shape, so with a pair sent ahead the two escorts take the front slots
    const crew = living(0).filter((x) => x !== anchor && x !== me && x.order.kind === 'escort'), n = Math.max(0, crew.indexOf(u)), k = n % 4;
    const moving = anchor.vel.lengthSq() > .25, site = !qa.noScreen && !moving && bag.carrier === anchor && inSite(anchor.pos);
    let fwd = (moving ? anchor.vel : anchor.aim).clone().setY(0);
    if (site) {
      const foe = known(0, 3).filter(({ e }) => e.alive && e.pos.distanceTo(anchor.pos) < 14).sort((a, b) => a.pos.distanceTo(anchor.pos) - b.pos.distanceTo(anchor.pos))[0];
      const to = (foe ? foe.pos : SITES[nearestSite(anchor.pos)]).clone().sub(anchor.pos).setY(0);
      if (to.lengthSq() > .25) fwd = to;
    }
    fwd.normalize();
    const right = new Vec3(-fwd.z, 0, fwd.x), [sx, sf] = (site ? SCREEN_SHAPE : ESCORT_SHAPE)[k];
    const ideal = anchor.pos.clone().addScaledVector(right, sx).addScaledVector(fwd, sf + (moving ? .5 : 0));
    // squeezed (a door, a wall): take the nearest open spot the anchor can reach in a straight line, a body apart from
    // the anchor and from the escorts placed before this one, so the squad files through instead of piling onto the bag
    const taken = crew.slice(0, n).map((x) => x.goal).filter(Boolean);
    const ok = (p) => open(...toCell(p.x, p.z)) && p.distanceTo(anchor.pos) > 1 && taken.every((g) => g.distanceTo(p) > 1.1) && walkable(anchor.pos, p);
    if (ok(ideal)) return ideal;
    for (const r of [.5, 1, 1.5, 2, 2.6]) for (let a = 0; a < 8; a++) {
      const p = ideal.clone().add(new Vec3(dcos(a * Math.PI / 4) * r, 0, dsin(a * Math.PI / 4) * r));
      if (ok(p)) return p;
    }
    return anchor.pos.clone().addScaledVector(fwd, -1.2 - k * .9);
  }
  /** Escorts that fall behind sprint to catch up and stop pausing to trade shots; returns the pace multiplier. */
  function catchUp(u, pace) {
    if (qa.oldEscort || u.side !== 0 || round.attack !== 0 || u.order.kind !== 'escort') return pace;
    if (u.holding || (u.jobLag ?? 0) >= 99) return pace;
    const anchor = escortAnchor(u); if (!anchor || anchor === u || !anchor.alive) return pace;
    const d = u.pos.distanceTo(anchor.pos) - (u.jobLag ?? 0); if (d < 3.5) return pace;
    return Math.max(pace, d > 6 ? .9 : .6) * (1 + Math.min(.4, (d - 3.5) * .12));
  }
  /** Escorts within 6 m of the bag carrier you control, out of those escorting. */
  function squadWith() {
    const crew = living(0).filter((x) => x !== me && x.order.kind === 'escort');
    return { n: crew.filter((x) => x.pos.distanceTo(me.pos) < 6).length, of: crew.length };
  }
  /** Who Escort follows: the bag carrier on your side; the carrier itself (and everyone when nobody on your side has it) follows you. */
  function escortAnchor(u) { return bag.carrier?.side === 0 && bag.carrier !== u ? bag.carrier : me; }
  function aiCombat(u, dt) {
    // fire at a visible enemy in range after a short reaction time; Marksmen stop to shoot
    const target = assistTarget(u, null, Math.PI);
    if (!target) { u.react = 0; u.focus = null; return 1; }
    const dir = target.pos.clone().sub(u.pos).normalize(); u.aim.copy(dir);
    u.react += dt;
    aiCandle(u, target);
    if (u.react > .35 && u.cd <= 0 && !u.acting && u.candle.phase === 'ready') shoot(u, target, dir);
    // slow to fire instead of shooting at a run; Marksmen plant their feet; a Move order keeps them moving
    if (u.acting || u.order.kind === 'move') return 1;
    if (u === bag.carrier) return .75;
    if (u.holding) return 0; // an Anchor or Marksman on its post plants its feet
    if (u.side === 0 && u.job === 'point') return .7; // point keeps pressing the fight
    return u.role.key === 'Marksman' ? 0 : .3;
  }
  function interactState(u) {
    if (!u?.alive) return { label: 'Out', can: false };
    if (isAttack(u)) {
      if (bag.carrier === u) { const s = inSite(u.pos); return s ? { label: `Plant · Site ${s}`, can: true, kind: 'plant' } : { label: 'Plant at A or B', can: false }; }
      if (bag.state === 'dropped' && u.pos.distanceTo(bag.pos) < 1.6) return { label: 'Pick up bag', can: true, kind: 'pickup' };
      if (bag.state === 'planted') return { label: 'Guard the bag', can: false };
      return { label: bag.state === 'dropped' ? 'Recover the bag' : 'Escort the bag', can: false };
    }
    if (bag.state === 'planted') return u.pos.distanceTo(bag.pos) < 1.6 ? { label: 'Defuse', can: true, kind: 'defuse' } : { label: `Defuse at ${round.site}`, can: false };
    return { label: 'Stop the plant', can: false };
  }

  // ======================= PLAYS =======================
  // A play is a moment a coin of yours actually helped, read from what just happened (never from a guess about a route):
  // it shows as a short callout, goes in the feed, and is credited to the coin for the recap and the coin of the match.
  function credit(u, title, text) {
    if (!u || u.side !== 0 || !round) return;
    const p = { t: u.card.ticker, role: u.role.label, title, text, n: round.n };
    roundPlays.push(p); u.stats.plays.push(p);
    fx.feed(`${title} · ${text}`, 'mine key play');
    fx.play(u, title, text);
  }
  /** Read a takedown by your side for a play: who it protected or what it held. One play per takedown at most. */
  function readTakedown(t, by, carrier) {
    if (by.side !== 0) return;
    const dist = by.pos.distanceTo(t.pos), firstBlood = !units.some((x) => x.side === 0 && x !== by && x.stats.kills > 0) && by.stats.kills === 1;
    if (round.attack === 1 && carrier === t) return credit(by, 'Stopped the bag', `${T(by)} took out ${T(t)} while it carried the bag`);
    const c = bag.carrier;
    if (round.attack === 0 && c?.side === 0 && c !== by && c.alive && t.pos.distanceTo(c.pos) < 10 && sees(t.pos, c.pos))
      return credit(by, 'Saved the carrier', `${T(by)} took out ${T(t)} · it had a shot at ${T(c)} with the bag`);
    if (bag.state === 'planted' && round.attack === 0 && t.pos.distanceTo(bag.pos) < 10)
      return credit(by, 'Covered the plant', `${T(by)} took out ${T(t)} ${Math.round(t.pos.distanceTo(bag.pos))} m from the bag`);
    if (bag.state === 'planted' && round.attack === 1 && t.pos.distanceTo(bag.pos) < 9)
      return credit(by, 'Cleared the bag', `${T(by)} took out ${T(t)} guarding the bag`);
    // the coin that Bot 1 lit up with a Wick, or hit with a candle, takes out the coin that cast it
    if (by.markSide === 1 && by.markedBy === t && by.markedUntil > now - 3)
      return credit(by, 'Return to sender', `${T(by)} took out ${T(t)} · that wick had a return address`);
    if (by.job === 'anchor' && by.holding && by.doorSite)
      return credit(by, 'Held the door', `${T(by)} held the ${by.doorSite} ${DOOR_WORD[by.door]} door · took out ${T(t)}`);
    if (by.role.key === 'Marksman' && dist >= 10)
      return credit(by, 'Long-lane pick', `${T(by)} picked ${T(t)} from ${Math.round(dist)} m`);
    if ((by.job === 'point' || by.role.key === 'Entry' || by.role.key === 'Brawler') && firstBlood)
      return credit(by, 'Won the first fight', `${T(by)} took out ${T(t)} first`);
  }

  // ======================= STEP =======================
  /** One fixed step with this frame of player input: [mx, mz, aimMode, ax, az, fire, act]. */
  function step(frameIn) {
    if (halted || !round) return;
    const f = cleanFrame(frameIn), dt = SIM_STEP;
    if (log) { const key = f.join(','); if (key !== lastFrameKey) { log.frames.push([steps, ...f]); lastFrameKey = key; } }
    pin.frame = f; steps++;
    if (!f[6]) pin.actUsed = false;
    now += dt; roundT += dt;
    if (round.phase === 'prep') {
      const ev = stepRound(round, dt, { alive: [5, 5] });
      fx.prep(Math.max(1, Math.ceil(round.prep)));
      if (ev.includes('live')) { fx.live(round); fx.sfx('tick'); }
      return;
    }
    if (pendingSwitch && now >= pendingSwitch.at) {
      const { from, next } = pendingSwitch; pendingSwitch = null;
      const pick = next.alive ? next : living(0).sort((a, b) => a.pos.distanceTo(from.pos) - b.pos.distanceTo(from.pos))[0];
      if (pick && (!me || !me.alive)) { setControlled(pick, false); fx.feed(`${T(from)} is out · now controlling ${T(pick)}`, 'mine key'); }
    }
    for (const u of units) { u.cd = Math.max(0, u.cd - dt); u.flash = Math.max(0, u.flash - dt); u.punch = Math.max(0, (u.punch ?? 0) - dt); u.actBlock = Math.max(0, (u.actBlock ?? 0) - dt); }
    stepCandles(dt);
    if ((sightAt -= dt) <= 0) { updateSight(); sightAt = .12; }
    if ((botAt -= dt) <= 0) { botBrain(); botAt = .35; }
    if ((allyAt -= dt) <= 0) { assignJobs(); for (const u of living(0)) if (u !== me) allyThink(u); allyAt = .3; }

    // the coin you control
    if (me?.alive) {
      const dir = new Vec3(f[0], 0, f[1]);
      const act = f[6] && !pin.actUsed;
      const ia = interactState(me);
      if (act && ia.can && ia.kind === 'pickup') { pickBag(me); pin.actUsed = true; }
      const holding = act && ia.can && (ia.kind === 'plant' || ia.kind === 'defuse') && me.actBlock <= 0;
      if (holding && dir.lengthSq() > .04) { me.acting = null; } else me.acting = holding ? ia.kind : null;
      steer(me, dir, dt);
      // aim: the mouse point, the first-person direction, else the way you move
      if (f[2] === AIM.dir) { const a = new Vec3(f[3], 0, f[4]); if (a.lengthSq() > .01) me.aim.copy(a.normalize()); }
      else if (f[2] === AIM.point && !touch) { const a = new Vec3(f[3], 0, f[4]).sub(me.pos).setY(0); if (a.lengthSq() > .01) me.aim.copy(a.normalize()); }
      else if (dir.lengthSq() > .02) me.aim.copy(dir.clone().normalize());
      // a quick tap still fires once, even when it lands between two simulation steps
      if (pin.candle) { pin.candle = false; castCandle(me, candlePoint(f)); }
      if (pin.tap && (me.acting || me.candle.phase !== 'ready')) { pin.tap = false; fx.attackWhy(me.acting ? `Can't attack while ${me.acting === 'plant' ? 'planting' : 'defusing'}` : 'Candle in progress', 'busy', null); }
      if ((f[5] || pin.tap) && me.cd <= 0 && !me.acting && me.candle.phase === 'ready') {
        you.shots++;
        pin.tap = false;
        const [aimDir, cone] = assistFor(f);
        const t = assistTarget(me, aimDir, cone);
        shoot(me, t, t ? t.pos.clone().sub(me.pos).normalize() : me.aim.clone());
        if (t && f[2] !== AIM.dir) me.aim.copy(t.pos.clone().sub(me.pos).setY(0).normalize());
      }
    }
    // everyone else
    for (const u of units) {
      if (!u.alive || u === me) continue;
      const pace = aiCombat(u, dt);
      // a Red Sweep ring is the counterplay cue: step out after a short read (a plant or defuse nearly done stays)
      const ring = sweepThreat(u);
      if (ring && (u.dodge += dt) > .2 + (u.i % 3) * .1 && !(u.acting && Math.max(round.plant, round.defuse) > .7)) {
        u.acting = null; const away = u.pos.clone().sub(ring.candleAim).setY(0); if (away.lengthSq() < .01) away.set(1, 0, 0);
        steer(u, away.normalize(), dt); continue;
      } else if (!ring) u.dodge = 0;
      if (u.acting) { steer(u, new Vec3(), dt); continue; }
      const p2 = catchUp(u, pace);
      if (p2 === 0) steer(u, new Vec3(), dt); else followPath(u, dt, p2);
      if (!u.focus && u.vel.lengthSq() > .2) u.aim.copy(u.vel.clone().normalize());
    }
    separate();

    // bag pickup by walking over it (attackers only)
    if (bag.state === 'dropped') {
      const taker = living(round.attack).find((u) => u.pos.distanceTo(bag.pos) < .85 && (u !== bag.dropper || now - bag.droppedAt > 1.5));
      if (taker) pickBag(taker);
    }
    if (bag.state === 'carried' && bag.carrier) bag.pos.copy(bag.carrier.pos);
    if (bag.handTo && (!bag.handTo.alive || bag.carrier?.side !== 0 || bag.handTo !== me)) bag.handTo = null;
    if (bag.handTo && bag.carrier.pos.distanceTo(bag.handTo.pos) < 1.8) giveBag(bag.carrier, bag.handTo, 'handed the bag to');

    // who is planting / defusing right now
    const planter = living(round.attack).find((u) => u.acting === 'plant' && bag.carrier === u && inSite(u.pos) && u.vel.length() < .8);
    const defuser = bag.state === 'planted' ? living(round.defend).find((u) => u.acting === 'defuse' && u.pos.distanceTo(bag.pos) < 1.6 && u.vel.length() < .8) : null;
    const wasPlant = round.plant, wasDefuse = round.defuse;
    const ev = stepRound(round, dt, { alive: [living(0).length, living(1).length], planting: planter ? inSite(planter.pos) : null, plantRate: planter?.role.plantRate, defusing: !!defuser, defuseRate: defuser?.role.defuseRate });
    if (wasPlant > .12 && round.plant === 0 && round.phase === 'live') { fx.feed('Plant interrupted', 'key'); fx.sfx('interrupt'); }
    if (wasDefuse > .12 && round.defuse === 0 && round.phase === 'planted') { fx.feed('Defuse interrupted', 'key'); fx.sfx('interrupt'); }
    if (planter && Math.floor(round.plant * 6) !== Math.floor(wasPlant * 6)) fx.sfx('plant');
    if (defuser && Math.floor(round.defuse * 6) !== Math.floor(wasDefuse * 6)) fx.sfx('plant');
    if (ev.includes('planted')) {
      bag.state = 'planted'; bag.pos.copy(planter.pos).setY(0); bag.carrier = null; planter.acting = null;
      decisive = plantLine = `${T(planter)} planted the bag at Site ${round.site}.`; planter.stats.plants++; round.planter = planter.card.ticker; round.planterSide = planter.side; if (planter === me) you.plants++;
      fx.feed(`${T(planter)} planted the bag at Site ${round.site} · ${TIMING.postplant} s to ${planter.side === 0 ? 'hold it' : 'defuse it'}`, `${planter.side === 0 ? 'mine' : 'theirs'} key`);
      if (planter.side === 0) credit(planter, planter.role.key === 'Runner' ? 'Delivered the bag' : 'Bag secured', `${T(planter)} planted at Site ${round.site}${planter.role.key === 'Runner' ? ' · Runners plant 35% faster' : ''}`);
      fx.sfx('bag'); fx.planted(bag.pos, planter.side);
    }
    if (ev.includes('defused')) { decisive = `${T(defuser)} defused the bag at Site ${round.site} with ${round.clock.toFixed(1)} s left.`; if (defuser.side === 0) credit(defuser, 'Defused', `${T(defuser)} defused with ${round.clock.toFixed(1)} s left${defuser.role.key === 'Anchor' ? ' · Anchors defuse 30% faster' : ''}`); defuser.stats.defuses++; round.defuser = defuser.card.ticker; round.defuserSide = defuser.side; if (defuser === me) you.defuses++; }
    if (ev.includes('over')) {
      if (/breached/.test(round.why)) decisive = `${plantLine} The bag held for the full ${TIMING.postplant} seconds.`;
      if (/Time ran out/.test(round.why)) decisive = round.attack === 0 ? 'Bot 1 kept you off both sites until time ran out.' : 'Your squad kept Bot 1 off both sites until time ran out.';
      endRound();
      return;
    }
    // last-seconds cue
    const sec = Math.ceil(round.clock);
    if (sec <= 10 && sec !== lastTick) { lastTick = sec; fx.sfx('tick'); fx.lastSeconds(sec, round.phase); }
  }

  /** Something the player did between steps. Logged with the step it happened before, then applied. */
  function event(raw) {
    const e = cleanEvent(raw); if (!e) return false;
    if (log) log.events.push([steps, ...e]);
    const live = round && !halted;
    switch (e[0]) {
      case 'sw': if (round) switchTo(e[1]); break;
      case 'ord': if (live && me) orderOthers(e[1], e[1] === 'move' ? new Vec3(e[2], 0, e[3]) : null, !!e[4], !!e[5]); break;
      case 'pass': if (live) passAction(); break;
      case 'drop': if (live && bag.carrier === me && me?.alive) dropBag(me, `${T(me)} dropped it`); break;
      case 'tap': if (live) pin.tap = true; break;
      case 'candle': if (live) pin.candle = true; break;
      case 'next': { if (!round || !halted || match.over) break; const n = nextRound(match); if (n) startRound(n); break; }
    }
    return true;
  }

  const A = {
    get units() { return units; }, get me() { return me; }, get bag() { return bag; }, get round() { return round; }, get match() { return match; },
    get now() { return now; }, get roundT() { return roundT; }, get halted() { return halted; }, get steps() { return steps; },
    get decisive() { return decisive; }, get mstats() { return mstats; }, get roundPlays() { return roundPlays; },
    memory, bot, you, shotStats, qa, log, touch,
    start() { match = newMatch(); startRound(nextRound(match)); },
    rematch() { match = newMatch(); startRound(nextRound(match)); },
    step, event,
    living, enemiesOf, markedBy, known, interactState, passTarget, squadWith, escortAnchor, moveSpots, coinOfMatch, areaName, assistTarget, assistFor, sweepThreat,
    // QA helpers (the arena exposes them only outside scored runs)
    teleport(side, i, x, z) { const u = units.find((w) => w.side === side && w.i === i); u.pos.set(x, 0, z); collide(u.pos); u.path = []; },
    setHp(side, i, v) { const u = units.find((w) => w.side === side && w.i === i); if (v <= 0) eliminate(u, units.find((w) => w.side !== side && w.alive)); else u.hp = v; },
    setClock(v) { round.clock = v; },
    botSite(k) { bot.site = k; bot.switched = true; },
    castAt(side, i, x, z) { const u = units.find((w) => w.side === side && w.i === i); return castCandle(u, new Vec3(x, 0, z)); },
  };
  return A;
}

// ======================= SERVER REPLAY =======================
/**
 * Replay a scored run from its input log. Returns the rounds the way the browser reports them, worked out here, plus
 * the step-by-step parity checks. Throws on a malformed log. maxSteps bounds the work (a full match is ~25k steps).
 */
export function replayRun({ teams, seed, log, maxSteps = 60 * 60 * 12 }) {
  if (!log || log.v !== SIM_VERSION || !Array.isArray(log.frames) || !Array.isArray(log.events)) throw new Error('bad_log');
  const sim = createArena({ teams, seed, touch: !!log.touch });
  const frames = log.frames, events = log.events;
  let fi = 0, ei = 0, frame = cleanFrame([]);
  for (let i = 1; i < frames.length; i++) if (!(frames[i][0] > frames[i - 1][0])) throw new Error('bad_log');
  for (let i = 1; i < events.length; i++) if (!(events[i][0] >= events[i - 1][0])) throw new Error('bad_log');
  sim.start();
  for (let k = 0; k <= maxSteps; k++) {
    while (ei < events.length && events[ei][0] === k) sim.event(events[ei++].slice(1));
    if (sim.match.over) break;
    if (sim.halted) {
      // between rounds the only thing that moves the match on is a logged 'next'
      if (ei >= events.length) break;
      if (events[ei][0] !== k) throw new Error('bad_log'); // nothing else can happen while the result is up
      continue;
    }
    while (fi < frames.length && frames[fi][0] === k) frame = frames[fi++].slice(1);
    if (fi < frames.length && frames[fi][0] < k) throw new Error('bad_log');
    sim.step(frame);
  }
  return { match: sim.match, steps: sim.steps, checks: sim.match.rounds.map((r) => [r.steps, r.check]), finished: sim.match.over };
}
