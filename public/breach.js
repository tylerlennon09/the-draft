// Bag Breach: a solo search-and-destroy round for the two drafted fives. Three.js, no build step.
// The rules (timers, win conditions, side swap, deciding round) live in breach-rules.js; roles in roles.js.
import * as THREE from 'three';
import { arenaRole } from './roles.js';
import { TIMING, newRound, stepRound, newMatch, recordRound, nextRound } from './breach-rules.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const touchUI = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('touch');

// ======================= MAP =======================
// x runs west (attack spawn) to east (defender spawn); z runs north (Site A) to south (Site B).
const MAP = { minX: -24, maxX: 24, minZ: -17, maxZ: 17 };
const TALL = 3, WAIST = 1.1;
// [centre x, centre z, size x, size z, height]
const BOXES = [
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
  [3, -11, 1.6, 1, WAIST], [3, 11, 1.6, 1, WAIST], [-10.5, -14.5, 1, 1.4, WAIST], [-10.5, 14.5, 1, 1.4, WAIST],
  // spawns
  [-19, -3, 1, 1.4, WAIST], [-19, 3, 1, 1.4, WAIST], [21.5, -3.5, 1.4, 1, WAIST], [21.5, 3.5, 1.4, 1, WAIST],
].map(([x, z, w, d, h], i) => ({ i, x, z, w, d, h, minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, tall: h >= 2 }));
const SITES = { A: new THREE.Vector3(17.5, 0, -11.5), B: new THREE.Vector3(17.5, 0, 11.5) };
const SITE_R = 3.1;
const SPAWN = {
  attack: [[-21.5, 0], [-21, -2.4], [-21, 2.4], [-22.5, -4.6], [-22.5, 4.6]],
  defend: [[18, -9.5], [21.5, -12], [18, 9.5], [21.5, 12], [22.5, 0]],
};
const R = 0.42; // unit radius

// navigation grid, half-metre cells, inflated by the unit radius
const CELL = .5, GW = (MAP.maxX - MAP.minX) / CELL, GD = (MAP.maxZ - MAP.minZ) / CELL;
const blocked = new Uint8Array(GW * GD);
for (let j = 0; j < GD; j++) for (let i = 0; i < GW; i++) {
  const x = MAP.minX + (i + .5) * CELL, z = MAP.minZ + (j + .5) * CELL;
  const edge = x < MAP.minX + R + .1 || x > MAP.maxX - R - .1 || z < MAP.minZ + R + .1 || z > MAP.maxZ - R - .1;
  if (edge || BOXES.some((b) => x > b.minX - R - .08 && x < b.maxX + R + .08 && z > b.minZ - R - .08 && z < b.maxZ + R + .08)) blocked[j * GW + i] = 1;
}
const toCell = (x, z) => [Math.max(0, Math.min(GW - 1, Math.floor((x - MAP.minX) / CELL))), Math.max(0, Math.min(GD - 1, Math.floor((z - MAP.minZ) / CELL)))];
const cellPos = (i, j) => new THREE.Vector3(MAP.minX + (i + .5) * CELL, 0, MAP.minZ + (j + .5) * CELL);
const open = (i, j) => i >= 0 && j >= 0 && i < GW && j < GD && !blocked[j * GW + i];
function nearestOpen(i, j) {
  if (open(i, j)) return [i, j];
  for (let r = 1; r < 30; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if ((Math.abs(di) === r || Math.abs(dj) === r) && open(i + di, j + dj)) return [i + di, j + dj];
  return [i, j];
}
/** A* with a binary heap; returns world waypoints after string-pulling with line-of-movement checks. */
function findPath(from, to) {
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
function walkable(a, b) { const n = Math.ceil(a.distanceTo(b) / (CELL * .5)); for (let s = 1; s <= n; s++) { const t = s / n; const [i, j] = toCell(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t); if (!open(i, j)) return false; } return true; }

// segment vs box (2D slab test); used for sight (tall boxes) and cover (waist boxes near the target)
function segHits(ax, az, bx, bz, b, pad = 0) {
  let t0 = 0, t1 = 1; const dx = bx - ax, dz = bz - az;
  for (const [p, d, lo, hi] of [[ax, dx, b.minX - pad, b.maxX + pad], [az, dz, b.minZ - pad, b.maxZ + pad]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return false; continue; }
    let ta = (lo - p) / d, tb = (hi - p) / d; if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); if (t0 > t1) return false;
  }
  return true;
}
const TALLS = BOXES.filter((b) => b.tall), WAISTS = BOXES.filter((b) => !b.tall);
const sees = (a, b) => !TALLS.some((box) => segHits(a.x, a.z, b.x, b.z, box));
/** Waist-high cover between shooter and target, within 2.2 m of the target. */
function inCover(target, shooter) {
  const d = shooter.distanceTo(target); if (d < 1.5) return false;
  const t = Math.max(0, 1 - 2.2 / d), ax = target.x + (shooter.x - target.x) * (1 - t), az = target.z + (shooter.z - target.z) * (1 - t);
  return WAISTS.some((box) => segHits(target.x, target.z, ax, az, box, .05));
}
function collide(p) {
  for (let pass = 0; pass < 2; pass++) for (const b of BOXES) {
    const cx = Math.max(b.minX, Math.min(p.x, b.maxX)), cz = Math.max(b.minZ, Math.min(p.z, b.maxZ));
    const dx = p.x - cx, dz = p.z - cz, d2 = dx * dx + dz * dz;
    if (d2 < R * R) {
      if (d2 > 1e-8) { const d = Math.sqrt(d2); p.x = cx + dx / d * R; p.z = cz + dz / d * R; }
      else { const opts = [[b.minX - R - p.x, 0], [b.maxX + R - p.x, 0], [0, b.minZ - R - p.z], [0, b.maxZ + R - p.z]].sort((u, v) => Math.hypot(...u) - Math.hypot(...v))[0]; p.x += opts[0]; p.z += opts[1]; }
    }
  }
  p.x = Math.max(MAP.minX + R, Math.min(MAP.maxX - R, p.x)); p.z = Math.max(MAP.minZ + R, Math.min(MAP.maxZ - R, p.z));
}
// spots tucked behind waist-high cover, for holding positions
const COVER_SPOTS = WAISTS.flatMap((b) => [[b.minX - .75, b.z], [b.maxX + .75, b.z], [b.x, b.minZ - .75], [b.x, b.maxZ + .75]])
  .map(([x, z]) => new THREE.Vector3(x, 0, z)).filter((p) => open(...toCell(p.x, p.z)));
function coverNear(point, enemyFrom, used = []) {
  let best = null, score = Infinity;
  for (const c of COVER_SPOTS) {
    const d = c.distanceTo(point); if (d > 4.5 || used.some((u) => u.distanceTo(c) < 1.2)) continue;
    const s = d - (enemyFrom && inCover(c, enemyFrom) ? 3 : 0);
    if (s < score) { score = s; best = c; }
  }
  return best ? best.clone() : point.clone();
}

// ======================= SCENE =======================
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, touchUI ? 1.5 : 2));
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x141814); scene.fog = new THREE.Fog(0x141814, 40, 80);
const camera = new THREE.PerspectiveCamera(48, 1, .1, 200);
scene.add(new THREE.HemisphereLight(0xe8efe2, 0x2c2a22, .9));
const sun = new THREE.DirectionalLight(0xfff3dd, 2.1); sun.position.set(-14, 26, 10); sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 22, bottom: -22, near: 1, far: 70 }); sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0005; sun.shadow.normalBias = .02;
scene.add(sun);

const COL = { mint: 0xa7d9b5, sand: 0xe6ba87, bad: 0xff6a4d, out: 0x4b514a };
function groundTexture() {
  const c = document.createElement('canvas'); c.width = 1536; c.height = 1088; const g = c.getContext('2d');
  const sx = c.width / (MAP.maxX - MAP.minX), sz = c.height / (MAP.maxZ - MAP.minZ), X = (x) => (x - MAP.minX) * sx, Z = (z) => (z - MAP.minZ) * sz;
  g.fillStyle = '#2b312a'; g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '255,255,255' : '0,0,0'},${Math.random() * .035})`; g.fillRect(Math.random() * c.width, Math.random() * c.height, 3 + Math.random() * 14, 3 + Math.random() * 14); }
  g.strokeStyle = 'rgba(255,255,255,.05)'; g.lineWidth = 2;
  for (let x = MAP.minX; x <= MAP.maxX; x += 2) { g.beginPath(); g.moveTo(X(x), 0); g.lineTo(X(x), c.height); g.stroke(); }
  for (let z = MAP.minZ; z <= MAP.maxZ; z += 2) { g.beginPath(); g.moveTo(0, Z(z)); g.lineTo(c.width, Z(z)); g.stroke(); }
  // lanes and zones
  g.fillStyle = 'rgba(167,217,181,.06)'; g.fillRect(X(-24), Z(-5), X(-15) - X(-24), Z(5) - Z(-5));
  g.fillStyle = 'rgba(230,186,135,.06)'; g.fillRect(X(20.5), Z(-5), X(24) - X(20.5), Z(5) - Z(-5));
  for (const [k, s] of Object.entries(SITES)) {
    g.fillStyle = 'rgba(230,186,135,.13)'; g.beginPath(); g.arc(X(s.x), Z(s.z), SITE_R * sx, 0, 7); g.fill();
    g.strokeStyle = 'rgba(230,186,135,.75)'; g.lineWidth = 6; g.setLineDash([22, 14]); g.beginPath(); g.arc(X(s.x), Z(s.z), SITE_R * sx, 0, 7); g.stroke(); g.setLineDash([]);
    g.fillStyle = 'rgba(244,239,228,.55)'; g.font = `900 ${Math.round(4 * sx)}px Arial Black, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(k, X(s.x), Z(s.z));
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
const ground = new THREE.Mesh(new THREE.PlaneGeometry(MAP.maxX - MAP.minX, MAP.maxZ - MAP.minZ), new THREE.MeshStandardMaterial({ map: groundTexture(), roughness: .95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
const skirt = new THREE.Mesh(new THREE.PlaneGeometry(140, 120), new THREE.MeshStandardMaterial({ color: 0x1a1e19 })); skirt.rotation.x = -Math.PI / 2; skirt.position.y = -.02; scene.add(skirt);
const boxMeshes = [];
for (const b of BOXES) {
  const mat = new THREE.MeshStandardMaterial({ color: b.tall ? 0x59615a : 0x8a6f4c, roughness: .85, transparent: true, opacity: 1 });
  const m = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), mat); m.position.set(b.x, b.h / 2, b.z); m.castShadow = m.receiveShadow = true; scene.add(m);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(b.w + .04, .08, b.d + .04), new THREE.MeshStandardMaterial({ color: b.tall ? 0x7d877e : 0xb08f63, transparent: true })); cap.position.set(b.x, b.h + .04, b.z); scene.add(cap);
  boxMeshes.push({ b, mats: [mat, cap.material] });
}
const rim = new THREE.MeshStandardMaterial({ color: 0x3a413a });
for (const [x, z, w, d] of [[0, MAP.minZ - .3, 49.2, .6], [0, MAP.maxZ + .3, 49.2, .6], [MAP.minX - .3, 0, .6, 34.6], [MAP.maxX + .3, 0, .6, 34.6]]) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 1.4, d), rim); m.position.set(x, .7, z); m.receiveShadow = true; scene.add(m); }
// site beacons
for (const [k, s] of Object.entries(SITES)) {
  const post = new THREE.Mesh(new THREE.CylinderGeometry(.12, .12, 3.2, 8), new THREE.MeshStandardMaterial({ color: 0xe6ba87, emissive: 0x5a3a12 })); post.position.set(s.x + (k === 'A' ? 2.6 : 2.6), 1.6, s.z + (k === 'A' ? -2 : 2)); post.castShadow = true; scene.add(post);
}

// ======================= UNITS =======================
const texLoader = new THREE.TextureLoader(); const texCache = new Map();
function artTexture(card) {
  const key = card.art || `glyph:${card.ticker}`;
  if (texCache.has(key)) return texCache.get(key);
  let t;
  if (card.art) { t = texLoader.load(card.art); }
  else { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); g.fillStyle = card.colors?.[0] ?? '#a7d9b5'; g.fillRect(0, 0, 128, 128); g.fillStyle = '#13201a'; g.font = '900 40px Arial Black, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(card.ticker.slice(0, 4), 64, 66); t = new THREE.CanvasTexture(c); }
  t.colorSpace = THREE.SRGBColorSpace; t.center.set(.5, .5); texCache.set(key, t); return t;
}
const geo = {
  body: new THREE.CapsuleGeometry(.36, .62, 6, 14), coin: new THREE.CylinderGeometry(.56, .56, .16, 40), rimGeo: new THREE.TorusGeometry(.56, .045, 8, 40),
  ring: new THREE.RingGeometry(.62, .8, 40), diamond: new THREE.RingGeometry(.6, .82, 4), shadow: new THREE.CircleGeometry(.62, 24), nose: new THREE.ConeGeometry(.13, .34, 10),
  chevron: new THREE.ConeGeometry(.22, .38, 3), bag: new THREE.BoxGeometry(.5, .42, .3), strap: new THREE.BoxGeometry(.52, .08, .32),
};
const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: .38, depthWrite: false });
let units = [];
function makeUnit(card, side, i) {
  const role = arenaRole(card.role), ally = side === 0, color = ally ? COL.mint : COL.sand;
  const g = new THREE.Group();
  const shadow = new THREE.Mesh(geo.shadow, shadowMat); shadow.rotation.x = -Math.PI / 2; shadow.position.y = .02;
  const base = new THREE.Mesh(ally ? geo.ring : geo.diamond, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: .9 }));
  base.rotation.x = -Math.PI / 2; base.position.y = .04; if (!ally) base.rotation.z = Math.PI / 4;
  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: .55, metalness: .05 });
  const body = new THREE.Mesh(geo.body, bodyMat); body.position.y = .72; body.castShadow = true;
  const coinGroup = new THREE.Group(); coinGroup.position.y = 1.72;
  const art = new THREE.MeshStandardMaterial({ map: artTexture(card), roughness: .5 });
  const edge = new THREE.MeshStandardMaterial({ color: 0xc9a14a, metalness: .6, roughness: .35 });
  const coin = new THREE.Mesh(geo.coin, [edge, art, art]); coin.rotation.x = Math.PI / 2; coin.castShadow = true;
  const rimM = new THREE.Mesh(geo.rimGeo, new THREE.MeshStandardMaterial({ color: ally ? 0x7fc79a : 0xd39a5c, metalness: .4, roughness: .4 }));
  coinGroup.add(coin, rimM);
  const nose = new THREE.Mesh(geo.nose, bodyMat); nose.rotation.x = Math.PI / 2; nose.position.set(0, .9, .46);
  const facing = new THREE.Group(); facing.add(nose);
  const bag = new THREE.Group(); const bagBox = new THREE.Mesh(geo.bag, new THREE.MeshStandardMaterial({ color: 0xd8a24a, roughness: .7 })); const strap = new THREE.Mesh(geo.strap, new THREE.MeshStandardMaterial({ color: 0x3b2a14 }));
  strap.position.y = .05; bag.add(bagBox, strap); bag.position.set(0, .95, -.42); bag.visible = false; bagBox.castShadow = true; facing.add(bag);
  const chevron = new THREE.Mesh(geo.chevron, new THREE.MeshBasicMaterial({ color: COL.mint })); chevron.rotation.x = Math.PI; chevron.position.y = 2.65; chevron.visible = false;
  g.add(shadow, base, body, facing, coinGroup, chevron);
  scene.add(g);
  const tag = document.createElement('div'); tag.className = `bb-tag ${ally ? 'ally' : 'enemy'}`;
  tag.innerHTML = `<span class="act"></span><span class="bag" hidden>BAG</span><b>$${esc(card.ticker)}</b><span class="hp"><i></i></span>`;
  $('#labels').append(tag);
  return {
    card, side, i, role, hp: role.hp, maxHp: role.hp, alive: true, g, body, bodyMat, base, coinGroup, facing, bag, chevron, tag,
    pos: g.position, vel: new THREE.Vector3(), aim: new THREE.Vector3(1, 0, 0), path: [], pathGoal: null, repath: 0,
    order: { kind: ally ? 'escort' : 'hold', point: null }, goal: null, cd: Math.random() * .3, focus: null, seenAt: -99, react: 0,
    acting: null, flash: 0, still: 0, lastHitBy: null,
  };
}

// ======================= STATE =======================
let teams = null, names = ['You', 'Bot 1'], roomId = null, practice = false;
let plantLine = '', match, round, bag, me = null, clock = 0, mode = 'follow', moveArmed = false, paused = true, decisive = '';
const memory = [new Map(), new Map()]; // per side: enemy unit -> { pos, t }
const input = { keys: new Set(), stick: new THREE.Vector2(), aim: new THREE.Vector3(5, 0, 0), aimValid: false, fire: false, act: false, mouseFire: false };
const living = (side) => units.filter((u) => u.side === side && u.alive);
const enemiesOf = (u) => units.filter((e) => e.side !== u.side && e.alive);
const isAttack = (u) => u.side === round.attack;
const fmt = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const T = (u) => `$${u.card.ticker}`;

// ======================= AUDIO =======================
let audio = null, muted = localStorage.getItem('bb:mute') === '1';
function sfx(kind) {
  if (muted) return;
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
    const spec = { fire: [520, 220, .06, 'square', .05], hit: [880, 600, .07, 'triangle', .08], out: [300, 90, .35, 'sawtooth', .09], bag: [660, 990, .18, 'sine', .1],
      plant: [740, 740, .09, 'square', .06], tick: [1200, 1200, .05, 'sine', .05], win: [520, 1040, .5, 'triangle', .12], lose: [400, 160, .5, 'triangle', .1], interrupt: [300, 200, .15, 'square', .07] }[kind];
    if (!spec) return;
    const [f0, f1, dur, type, vol] = spec; o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur); o.connect(g).connect(audio.destination); o.start(t); o.stop(t + dur + .02);
  } catch { /* audio is optional */ }
}
function setMute(v) { muted = v; localStorage.setItem('bb:mute', v ? '1' : '0'); $('#mute').textContent = v ? 'Sound off' : 'Sound on'; $('#mute').setAttribute('aria-pressed', String(v)); }

// ======================= FEED / UI =======================
function feed(text, cls = '') {
  const li = document.createElement('li'); li.textContent = text; li.className = cls;
  const f = $('#feed'); f.prepend(li); while (f.children.length > 4) f.lastChild.remove();
  setTimeout(() => li.remove(), 7000);
}
function banner(kicker, title, body, count = '') {
  $('#banner').hidden = !title; $('#banner-kicker').textContent = kicker; $('#banner-title').textContent = title; $('#banner-body').textContent = body; $('#banner-count').textContent = count;
}
function buildRoster() {
  $('#roster').replaceChildren(...units.filter((u) => u.side === 0).map((u) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'bb-unit'; b.dataset.i = u.i;
    b.innerHTML = `${u.card.art ? `<img src="${esc(u.card.art)}" alt="">` : '<span class="art"></span>'}<b>$${esc(u.card.ticker)}</b><small><kbd>${u.i + 1}</kbd> ${esc(u.role.label)}</small><span class="hpbar"><i></i></span>`;
    b.title = `${u.card.ticker} · ${u.role.label}: ${u.role.trait}`;
    return b;
  }));
}
function paintUI() {
  for (const b of $('#roster').children) {
    const u = units.find((x) => x.side === 0 && x.i === Number(b.dataset.i)); if (!u) continue;
    b.disabled = !u.alive; b.setAttribute('aria-pressed', String(u === me));
    b.querySelector('.hpbar i').style.width = `${Math.max(0, u.hp / u.maxHp * 100)}%`;
    b.querySelector('small').innerHTML = `<kbd>${u.i + 1}</kbd> ${u.alive ? esc(u === me ? 'You' : orderLabel(u)) : 'Out'}`;
  }
  if (me) {
    $('#me').innerHTML = `${me.card.art ? `<img src="${esc(me.card.art)}" alt="">` : '<span class="art"></span>'}<b>$${esc(me.card.ticker)} · ${esc(me.role.label)}</b><small>${esc(me.role.short)} · ${Math.ceil(me.hp)}/${me.maxHp} HP</small><span class="hpbar"><i style="width:${me.hp / me.maxHp * 100}%"></i></span>`;
  }
  $('#drop').hidden = !(bag?.carrier === me && me?.alive);
  const kinds = new Set(units.filter((u) => u.side === 0 && u.alive && u !== me).map((u) => u.order.kind));
  for (const b of document.querySelectorAll('[data-order]')) b.setAttribute('aria-pressed', String(b.dataset.order === 'move' ? moveArmed || (kinds.size === 1 && kinds.has('move')) : kinds.size === 1 && kinds.has(b.dataset.order)));
}
const orderLabel = (u) => ({ escort: 'Escort', hold: 'Hold', move: 'Move' })[u.order.kind] ?? '';

// ======================= ROUND FLOW =======================
function clearUnits() {
  for (const u of units) { scene.remove(u.g); u.tag.remove(); u.g.traverse((o) => { if (o.material && !Array.isArray(o.material) && o.material !== shadowMat) o.material.dispose?.(); }); }
  units = [];
}
function startRound(spec) {
  clearUnits(); memory[0].clear(); memory[1].clear(); decisive = '';
  round = newRound(spec);
  units = [0, 1].flatMap((side) => teams[side].map((card, i) => makeUnit(card, side, i)));
  for (const u of units) {
    const spots = SPAWN[u.side === round.attack ? 'attack' : 'defend']; const [x, z] = spots[u.i];
    u.pos.set(x, 0, z); u.aim.set(u.side === round.attack ? 1 : -1, 0, 0);
    u.order = { kind: u.side === 0 ? (u.side === round.attack ? 'escort' : 'hold') : 'hold', point: u.side === 0 && u.side !== round.attack ? u.pos.clone() : null };
  }
  // the bag starts with the attackers' fastest coin
  const attackers = units.filter((u) => u.side === round.attack);
  const carrier = round.attack === 0 ? attackers[0] : [...attackers].sort((a, b) => b.role.speed - a.role.speed)[0];
  bag = { state: 'carried', carrier, pos: carrier.pos.clone(), droppedAt: 0 };
  bot.site = Math.random() < .5 ? 'A' : 'B'; bot.switched = false; bot.think = 0;
  me = null; setControlled(units.find((u) => u.side === 0 && u.i === (round.attack === 0 ? carrier.i : 0)), false);
  buildRoster(); paintUI(); $('#feed').replaceChildren();
  if (practice) feed(`Practice · Bot 1 plays ${names.opponent}'s five. Not shared, not scored.`, 'key');
  const sideText = round.attack === 0 ? 'You attack · plant the bag' : 'You defend · stop the plant';
  $('#round-label').textContent = (round.deciding ? 'Deciding round' : `Round ${round.n}`) + (practice ? ' · Practice' : ''); $('#round-side').textContent = sideText;
  $('#clock').textContent = fmt(round.clock);
  banner(round.deciding ? 'Deciding round' : `Round ${round.n}`, round.attack === 0 ? 'You attack' : 'You defend', spec.explain, '3');
  paused = false;
  if (!localStorage.getItem('bb:help')) { localStorage.setItem('bb:help', '1'); openDialog($('#help')); }
}
function setControlled(u, announce = true) {
  if (!u || !u.alive) return;
  if (me) { me.chevron.visible = false; me.tag.classList.remove('me'); if (me.alive && me.side === 0) { me.order = { kind: 'hold', point: me.pos.clone() }; me.path = []; } }
  me = u; me.chevron.visible = true; me.tag.classList.add('me'); me.path = []; me.acting = null;
  if (announce) feed(`Now controlling ${T(u)} · ${u.role.label}`, 'mine');
  paintUI();
}
function switchTo(i) { const u = units.find((x) => x.side === 0 && x.i === i && x.alive); if (u && u !== me) setControlled(u); }

function endRound() {
  paused = true; input.act = false;
  const survivors = [living(0).length, living(1).length];
  recordRound(match, round, survivors);
  const won = round.winner === 0;
  sfx(won ? 'win' : 'lose');
  const last = match.rounds.at(-1); last.play = decisive;
  const next = nextRound(match);
  $('#result-kicker').textContent = (practice ? 'Practice · ' : '') + (match.over ? 'Match over' : round.deciding ? 'Deciding round' : `Round ${round.n} result`);
  $('#result-title').textContent = match.over ? (match.winner === 0 ? 'You win Bag Breach' : 'Bot 1 wins Bag Breach') : (won ? `You take round ${round.n}` : `Bot 1 takes round ${round.n}`);
  $('#result-why').textContent = round.why;
  $('#result-play').textContent = decisive ? `${match.over ? 'Deciding play' : 'Key play'}: ${decisive}` : '';
  $('#result-rounds').innerHTML = match.rounds.map((r) => `<li>${r.deciding ? 'Deciding round' : `Round ${r.n}`} · ${r.attack === 0 ? 'you attacked' : 'you defended'} · ${r.winner === 0 ? 'won' : 'lost'}: ${esc(r.why)}</li>`).join('');
  const actions = $('#result-actions'); actions.replaceChildren();
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = `btn ${cls}`; b.textContent = label; b.onclick = fn; actions.append(b); return b; };
  if (next) {
    $('#result-why').textContent += ` Score: You ${match.score[0]}–${match.score[1]} Bot 1.`;
    document.querySelectorAll('#result [data-temp]').forEach((x) => x.remove());
    const p = document.createElement('p'); p.className = 'muted'; p.textContent = next.explain; $('#result-rounds').after(p); p.dataset.temp = '1';
    btn('Back to Lineup', '', () => leave());
    btn(next.deciding ? 'Play deciding round' : `Start round ${next.n}`, 'primary', () => { closeDialog($('#result')); startRound(next); }).focus();
  } else {
    document.querySelectorAll('#result [data-temp]').forEach((x) => x.remove());
    btn('Back to Lineup', '', () => leave());
    btn('Draft Again', '', () => draftAgain());
    btn('Rematch', 'primary', () => { closeDialog($('#result')); match = newMatch(); score(); startRound(nextRound(match)); }).focus();
  }
  score();
  openDialog($('#result'));
}
function score() {
  const el = $('#score');
  el.innerHTML = `<span>${esc(names[0])}</span> <b>${match.score[0]}</b><i>–</i><b>${match.score[1]}</b> <span>${esc(names[1])}</span>`;
  el.setAttribute('aria-label', `Score: ${names[0]} ${match.score[0]}, ${names[1]} ${match.score[1]}`);
}

// ======================= BAG =======================
function dropBag(by, why) {
  if (bag.state !== 'carried') return;
  bag.state = 'dropped'; bag.pos.copy(by.pos).setY(0); bag.carrier = null; bag.droppedAt = now; bag.dropper = by; by.bag.visible = false; by.acting = null;
  feed(`Bag dropped · ${why}`, 'key'); sfx('interrupt'); ping(bag.pos, COL.sand);
}
function pickBag(u) {
  bag.state = 'carried'; bag.carrier = u; u.bag.visible = true;
  feed(`${T(u)} picked up the bag`, u.side === 0 ? 'mine key' : 'theirs key'); sfx('bag');
}

// ======================= COMBAT =======================
const tracers = []; const sparks = [];
const tracerMat = [new THREE.LineBasicMaterial({ color: 0xcff5da, transparent: true }), new THREE.LineBasicMaterial({ color: 0xffd9a8, transparent: true })];
function tracer(a, b, side) {
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a.clone().setY(1.05), b.clone().setY(1.0)]), tracerMat[side].clone());
  scene.add(line); tracers.push({ line, t: .12 });
}
function spark(at, color) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(.16, 8, 6), new THREE.MeshBasicMaterial({ color, transparent: true }));
  m.position.copy(at).setY(1); scene.add(m); sparks.push({ m, t: .22 });
}
const pings = [];
function ping(at, color) {
  const m = new THREE.Mesh(new THREE.RingGeometry(.5, .7, 40), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true }));
  m.rotation.x = -Math.PI / 2; m.position.copy(at).setY(.06); scene.add(m); pings.push({ m, t: 1.2 });
}
/** Choose what a shot at `aim` should hit: the visible enemy nearest the aim line, within range. */
function assistTarget(u, aimDir, cone) {
  let best = null, bestScore = Infinity;
  for (const e of enemiesOf(u)) {
    const to = e.pos.clone().sub(u.pos); const d = to.length(); if (d > u.role.range * 1.08 || !sees(u.pos, e.pos)) continue;
    const ang = aimDir ? to.normalize().angleTo(aimDir) : 0; if (ang > cone) continue;
    const s = ang * 6 + d * .15; if (s < bestScore) { bestScore = s; best = e; }
  }
  return best;
}
const shotStats = [{ shots: 0, aimed: 0, hits: 0, dmg: 0 }, { shots: 0, aimed: 0, hits: 0, dmg: 0 }];
function shoot(u, target, aimDir) {
  u.cd = u.role.fireEvery; shotStats[u.side].shots++; if (target) shotStats[u.side].aimed++;
  if (!target) { tracer(u.pos, u.pos.clone().addScaledVector(aimDir, u.role.range), u.side); if (u === me) sfx('fire'); return; }
  const d = u.pos.distanceTo(target.pos), pace = Math.min(1, u.vel.length() / u.role.speed);
  let acc = .9 - (d / u.role.range) * .3 - u.role.spread - pace * ((u.role.movingSpread ?? u.role.spread * 1.5) - u.role.spread + .12);
  if (inCover(target.pos, u.pos)) acc -= .22;
  const hit = Math.random() < Math.max(.12, acc);
  const end = hit ? target.pos.clone() : target.pos.clone().add(new THREE.Vector3((Math.random() - .5) * 1.6, 0, (Math.random() - .5) * 1.6));
  tracer(u.pos, end, u.side); if (u === me) sfx('fire');
  if (!hit) return;
  let dmg = u.role.damage;
  if (u.role.opener && u.focus !== target) dmg *= u.role.opener;
  if (u.role.closeBonus && d < 5) dmg *= u.role.closeBonus;
  if (target.role.holdArmor && target.vel.length() < .3) dmg *= target.role.holdArmor;
  u.focus = target; shotStats[u.side].hits++; shotStats[u.side].dmg += dmg;
  damage(target, dmg, u);
}
function damage(t, dmg, by) {
  if (!t.alive) return;
  t.hp -= dmg; t.flash = .12; t.lastHitBy = by;
  if (!reduced) t.pos.addScaledVector(t.pos.clone().sub(by.pos).setY(0).normalize(), .12); collide(t.pos);
  spark(t.pos, t.side === 0 ? 0xffd0a0 : 0xd8ffe4); if (t === me || by === me) sfx('hit');
  // being hit interrupts a plant or defuse
  if (t.acting) { feed(`${T(t)} was hit · ${t.acting === 'plant' ? 'plant' : 'defuse'} interrupted`, 'key'); sfx('interrupt'); t.acting = null; t.actBlock = .5; }
  if (t.hp <= 0) eliminate(t, by);
}
function eliminate(t, by) {
  t.alive = false; t.hp = 0; t.path = []; t.acting = null;
  t.bodyMat.color.setHex(COL.out); t.coinGroup.position.y = .12; t.coinGroup.rotation.set(-Math.PI / 2, 0, 0); t.body.visible = false; t.facing.visible = false; t.base.material.opacity = .25; t.chevron.visible = false;
  t.tag.classList.add('out');
  sfx('out');
  const lastOne = living(t.side).length === 0;
  decisive = `${T(by)} took out ${T(t)}${lastOne ? `, the last ${t.side === round.attack ? 'attacker' : 'defender'}` : ''}.`;
  feed(`${T(by)} took out ${T(t)}`, by.side === 0 ? 'mine' : 'theirs');
  if (bag.carrier === t) dropBag(t, `${T(t)} went down`);
  if (t === me) {
    const next = living(0).sort((a, b) => a.pos.distanceTo(t.pos) - b.pos.distanceTo(t.pos))[0];
    if (next) setTimeout(() => { if (!paused && (!me || !me.alive)) { setControlled(next, false); feed(`${T(t)} is out · now controlling ${T(next)}`, 'mine key'); } }, 550);
  }
}

// ======================= MOVEMENT =======================
let now = 0;
function steer(u, dir, dt, speedScale = 1) {
  const max = u.role.speed * speedScale * (bag.carrier === u ? .9 : 1) * (u.acting ? 0 : 1);
  const want = dir.lengthSq() > 1e-4 ? dir.clone().setY(0).normalize().multiplyScalar(max * Math.min(1, dir.length())) : new THREE.Vector3();
  const accel = want.lengthSq() > u.vel.lengthSq() ? 34 : 26;
  u.vel.lerp(want, 1 - Math.exp(-accel * dt / Math.max(1, max)));
  u.pos.addScaledVector(u.vel, dt); collide(u.pos);
}
function followPath(u, dt, speedScale = 1) {
  if (!u.goal) { steer(u, new THREE.Vector3(), dt); return; }
  if (!u.pathGoal || u.pathGoal.distanceTo(u.goal) > .6 || (u.repath -= dt) <= 0) { u.path = findPath(u.pos, u.goal); u.pathGoal = u.goal.clone(); u.repath = .9 + Math.random() * .4; }
  while (u.path.length && u.path[0].distanceTo(u.pos) < .35) u.path.shift();
  const next = u.path[0];
  if (!next || u.pos.distanceTo(u.goal) < .4) { steer(u, new THREE.Vector3(), dt); return; }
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
  for (const m of memory) for (const [e, v] of m) if (!e.alive || now - v.t > 6) m.delete(e);
}
const known = (side, maxAge = 3) => [...memory[side]].filter(([, v]) => now - v.t <= maxAge).map(([e, v]) => ({ e, pos: v.pos }));

// ======================= AI =======================
const bot = { site: 'A', switched: false, think: 0 };
const nearestSite = (p) => (p.distanceTo(SITES.A) < p.distanceTo(SITES.B) ? 'A' : 'B');
const inSite = (p) => Object.keys(SITES).find((k) => p.distanceTo(SITES[k]) < SITE_R);
function slot(center, k, n, r = 2.4) { const a = k / Math.max(1, n) * Math.PI * 2 + .6; return center.clone().add(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r)); }
const LANE = { A: new THREE.Vector3(3, 0, -14.5), B: new THREE.Vector3(3, 0, 14.5), mid: new THREE.Vector3(6, 0, 0) };
const DEFEND_POSTS = (k) => (k === 'A' ? [new THREE.Vector3(18.5, 0, -10.5), new THREE.Vector3(14.5, 0, -14)] : [new THREE.Vector3(18.5, 0, 10.5), new THREE.Vector3(14.5, 0, 14)]);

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
      if (at(bot.site) >= 2 && at(other) <= 1) { bot.site = other; bot.switched = true; feed('Bot 1 rotates toward the open site', 'theirs'); }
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
      else u.goal = (u.pos.x < 4 ? LANE[bot.site === 'A' ? 'mid' : 'mid'] : site).clone().add(new THREE.Vector3(0, 0, k % 2 ? 2 : -2)); // pincer from mid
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
    else if (home === 'mid') goal = new THREE.Vector3(9.5, 0, seen.length ? 1.8 : 0);
    else goal = DEFEND_POSTS(home)[u.i % 2];
    u.goal = coverNear(goal, threat?.pos ?? new THREE.Vector3(0, 0, 0));
  });
}
/** The player's four other coins follow their last order and react to the bag. */
function allyThink(u) {
  const squadAttacks = round.attack === 0;
  u.acting = u.acting === 'plant' || u.acting === 'defuse' ? u.acting : null;
  // react to the objective first
  if (squadAttacks && bag.state === 'dropped' && u.order.kind !== 'hold') {
    const nearest = living(0).filter((x) => x !== me).sort((a, b) => a.pos.distanceTo(bag.pos) - b.pos.distanceTo(bag.pos))[0];
    if (nearest === u && (!me || me.pos.distanceTo(bag.pos) > 6)) { u.goal = bag.pos.clone(); return; }
  }
  if (squadAttacks && bag.carrier === u && inSite(u.pos)) { u.goal = u.pos.clone(); if (u.actBlock <= 0 && !enemiesOf(u).some((e) => e.pos.distanceTo(u.pos) < 6 && sees(u.pos, e.pos))) u.acting = 'plant'; return; }
  if (!squadAttacks && bag.state === 'planted') {
    const near = known(0, 2).filter(({ pos }) => pos.distanceTo(bag.pos) < 8).length;
    const defuser = living(0).filter((x) => x !== me).sort((a, b) => a.pos.distanceTo(bag.pos) - b.pos.distanceTo(bag.pos))[0];
    if (u === defuser && (near === 0 || !living(1).length) && !(me && me.acting === 'defuse')) { u.goal = bag.pos.clone(); if (u.pos.distanceTo(bag.pos) < 1.4 && u.actBlock <= 0) u.acting = 'defuse'; return; }
    if (u.order.kind !== 'hold') { u.goal = coverNear(slot(bag.pos, u.i, 5, 4), null); return; }
  }
  if (u.order.kind === 'hold') { u.goal = u.order.point ?? u.pos.clone(); return; }
  if (u.order.kind === 'move') { u.goal = u.order.point; return; }
  // escort: the bag carrier on our side, else the coin you control
  const anchor = bag.carrier?.side === 0 ? bag.carrier : me;
  if (!anchor || anchor === u) { u.goal = u.pos.clone(); return; }
  const k = living(0).filter((x) => x !== anchor).indexOf(u);
  const s = slot(anchor.pos, k, 4, 2.3);
  if (!u.goal || u.goal.distanceTo(s) > 1.3) u.goal = open(...toCell(s.x, s.z)) ? s : anchor.pos.clone();
}
function aiCombat(u, dt) {
  // fire at a visible enemy in range after a short reaction time; Marksmen stop to shoot
  const target = assistTarget(u, null, Math.PI);
  if (!target) { u.react = 0; u.focus = null; return 1; }
  const dir = target.pos.clone().sub(u.pos).normalize(); u.aim.copy(dir);
  u.react += dt;
  if (u.react > .35 && u.cd <= 0 && !u.acting) shoot(u, target, dir);
  // slow to fire instead of shooting at a run; Marksmen plant their feet; a Move order keeps them moving
  if (u.acting || u.order.kind === 'move') return 1;
  if (u === bag.carrier) return .75;
  return u.role.key === 'Marksman' ? 0 : .3;
}

// ======================= INTERACTION =======================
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

// ======================= STEP =======================
let uiAt = 0, lastTick = 0, botAt = 0, allyAt = 0, sightAt = 0;
function step(dt) {
  now += dt;
  if (paused || !round || document.querySelector('dialog[open]')) return;
  const prep = round.phase === 'prep';
  if (prep) {
    const ev = stepRound(round, dt, { alive: [5, 5] });
    $('#banner-count').textContent = String(Math.max(1, Math.ceil(round.prep)));
    if (ev.includes('live')) { banner('', '', ''); feed(round.attack === 0 ? 'Go · carry the bag to Site A or B' : 'Go · hold both sites', 'key'); sfx('tick'); }
    return;
  }
  for (const u of units) { u.cd = Math.max(0, u.cd - dt); u.flash = Math.max(0, u.flash - dt); u.actBlock = Math.max(0, (u.actBlock ?? 0) - dt); }
  if ((sightAt -= dt) <= 0) { updateSight(); sightAt = .12; }
  if ((botAt -= dt) <= 0) { botBrain(); botAt = .35; }
  if ((allyAt -= dt) <= 0) { for (const u of living(0)) if (u !== me) allyThink(u); allyAt = .3; }

  // the coin you control
  if (me?.alive) {
    const dir = new THREE.Vector3();
    if (input.keys.has('w') || input.keys.has('arrowup')) dir.z -= 1;
    if (input.keys.has('s') || input.keys.has('arrowdown')) dir.z += 1;
    if (input.keys.has('a') || input.keys.has('arrowleft')) dir.x -= 1;
    if (input.keys.has('d') || input.keys.has('arrowright')) dir.x += 1;
    if (dir.lengthSq()) dir.normalize(); dir.x += input.stick.x; dir.z += input.stick.y; if (dir.length() > 1) dir.normalize();
    const ia = interactState(me);
    if (input.act && ia.can && ia.kind === 'pickup') { pickBag(me); input.act = false; }
    const holding = input.act && ia.can && (ia.kind === 'plant' || ia.kind === 'defuse') && me.actBlock <= 0;
    if (holding && dir.lengthSq() > .04) { me.acting = null; } else me.acting = holding ? ia.kind : null;
    steer(me, dir, dt);
    // aim: mouse point on desktop, movement direction or nearest enemy on touch
    if (input.aimValid && !touchUI) { const a = input.aim.clone().sub(me.pos).setY(0); if (a.lengthSq() > .01) me.aim.copy(a.normalize()); }
    else if (dir.lengthSq() > .02) me.aim.copy(dir.clone().normalize());
    if ((input.fire || input.mouseFire) && me.cd <= 0 && !me.acting) {
      const t = assistTarget(me, touchUI ? null : me.aim, touchUI ? Math.PI : input.aimValid ? .42 : 1.1);
      shoot(me, t, t ? t.pos.clone().sub(me.pos).normalize() : me.aim.clone());
      if (t) me.aim.copy(t.pos.clone().sub(me.pos).setY(0).normalize());
    }
  }
  // everyone else
  for (const u of units) {
    if (!u.alive || u === me) continue;
    const pace = aiCombat(u, dt);
    if (u.acting) { steer(u, new THREE.Vector3(), dt); continue; }
    if (pace === 0) steer(u, new THREE.Vector3(), dt); else followPath(u, dt, pace);
    if (!u.focus && u.vel.lengthSq() > .2) u.aim.copy(u.vel.clone().normalize());
  }
  separate();

  // bag pickup by walking over it (attackers only)
  if (bag.state === 'dropped') {
    const taker = living(round.attack).find((u) => u.pos.distanceTo(bag.pos) < .85 && (u !== bag.dropper || now - bag.droppedAt > 1.5));
    if (taker) pickBag(taker);
  }
  if (bag.state === 'carried' && bag.carrier) bag.pos.copy(bag.carrier.pos);

  // who is planting / defusing right now
  const planter = living(round.attack).find((u) => u.acting === 'plant' && bag.carrier === u && inSite(u.pos) && u.vel.length() < .8);
  const defuser = bag.state === 'planted' ? living(round.defend).find((u) => u.acting === 'defuse' && u.pos.distanceTo(bag.pos) < 1.6 && u.vel.length() < .8) : null;
  const wasPlant = round.plant, wasDefuse = round.defuse;
  const ev = stepRound(round, dt, { alive: [living(0).length, living(1).length], planting: planter ? inSite(planter.pos) : null, plantRate: planter?.role.plantRate, defusing: !!defuser, defuseRate: defuser?.role.defuseRate });
  if (wasPlant > .12 && round.plant === 0 && round.phase === 'live') { feed('Plant interrupted', 'key'); sfx('interrupt'); }
  if (wasDefuse > .12 && round.defuse === 0 && round.phase === 'planted') { feed('Defuse interrupted', 'key'); sfx('interrupt'); }
  if (planter && Math.floor(round.plant * 6) !== Math.floor(wasPlant * 6)) sfx('plant');
  if (defuser && Math.floor(round.defuse * 6) !== Math.floor(wasDefuse * 6)) sfx('plant');
  if (ev.includes('planted')) {
    bag.state = 'planted'; bag.pos.copy(planter.pos).setY(0); planter.bag.visible = false; bag.carrier = null; planter.acting = null;
    decisive = plantLine = `${T(planter)} planted the bag at Site ${round.site}.`;
    feed(`${T(planter)} planted the bag at Site ${round.site}`, `${planter.side === 0 ? 'mine' : 'theirs'} key`); sfx('bag'); ping(bag.pos, COL.bad);
  }
  if (ev.includes('defused')) decisive = `${T(defuser)} defused the bag at Site ${round.site} with ${round.clock.toFixed(1)} s left.`;
  if (ev.includes('over')) {
    if (/breached/.test(round.why)) decisive = `${plantLine} The bag held for the full ${TIMING.postplant} seconds.`;
    if (/Time ran out/.test(round.why)) decisive = round.attack === 0 ? 'Bot 1 kept you off both sites until time ran out.' : 'Your squad kept Bot 1 off both sites until time ran out.';
    endRound();
  }
  // last-seconds cue
  const sec = Math.ceil(round.clock);
  if (round.phase !== 'over' && sec <= 10 && sec !== lastTick) { lastTick = sec; sfx('tick'); }
}

// ======================= RENDER =======================
const camTarget = new THREE.Vector3(), camPos = new THREE.Vector3(-10, 20, 20);
let camInit = false;
function placeCamera(dt) {
  const aspect = camera.aspect;
  if (mode === 'overhead') {
    const d = Math.max(27 / Math.tan(Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * aspect)), 19 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    camTarget.set(0, 0, 0); camPos.set(0, d * .97, d * .25);
  } else {
    const focus = me?.alive ? me.pos : (living(0)[0]?.pos ?? new THREE.Vector3());
    const portrait = aspect < .9, k = portrait ? 1.55 : aspect < 1.3 ? 1.2 : 1;
    const want = focus.clone().add(new THREE.Vector3(0, 15 * k, 12.5 * k));
    const lookAhead = me?.alive ? me.aim.clone().multiplyScalar(portrait ? 1.2 : 2.2) : new THREE.Vector3();
    const tgt = focus.clone().add(lookAhead).add(new THREE.Vector3(0, 0, portrait ? -1.2 : -.6));
    const s = camInit ? 1 - Math.exp(-dt * 6) : 1; camInit = true;
    camPos.lerp(want, s); camTarget.lerp(tgt, s);
  }
  camera.position.copy(camPos); camera.lookAt(camTarget);
}
function fadeWalls() {
  const focus = me?.alive ? me.pos : null;
  for (const { b, mats } of boxMeshes) {
    let fade = false;
    if (focus && mode === 'follow' && b.tall) fade = segHits(camera.position.x, camera.position.z, focus.x, focus.z, b, .3) && b.z > focus.z - .5;
    const target = fade ? .22 : 1;
    for (const m of mats) { m.opacity += (target - m.opacity) * .25; m.depthWrite = m.opacity > .95; }
  }
}
const labelOf = (u, v, w, h) => { u.tag.style.left = `${(v.x * .5 + .5) * w}px`; u.tag.style.top = `${(-v.y * .5 + .5) * h}px`; };
function drawUnits(dt) {
  const w = canvas.clientWidth, h = canvas.clientHeight, camYaw = Math.atan2(camera.position.x - camTarget.x, camera.position.z - camTarget.z);
  for (const u of units) {
    const visible = u.side === 0 || !u.alive || now - u.seenAt < .35 || mode === 'debug';
    u.g.visible = visible;
    u.facing.rotation.y = Math.atan2(u.aim.x, u.aim.z);
    if (u.alive) { u.coinGroup.rotation.set(0, camYaw, 0); u.coinGroup.position.y = 1.72 + (reduced ? 0 : Math.sin(now * 7 + u.i) * (u.vel.length() > .5 ? .05 : .015)); }
    u.bodyMat.emissive?.setHex(u.flash > 0 ? 0x666666 : 0x000000);
    u.base.scale.setScalar(u === me ? 1.25 : 1);
    if (u === me && u.alive) u.chevron.position.y = 2.65 + (reduced ? 0 : Math.sin(now * 4) * .08);
    u.bag.visible = bag.carrier === u;
    const v = u.pos.clone().setY(u.alive ? 2.55 : .9).project(camera);
    const onScreen = visible && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
    u.tag.style.display = onScreen ? '' : 'none';
    if (onScreen) {
      labelOf(u, v, w, h);
      u.tag.querySelector('.hp i').style.width = `${Math.max(0, u.hp / u.maxHp * 100)}%`;
      u.tag.querySelector('.bag').hidden = bag.carrier !== u;
      const act = u.acting === 'plant' ? `Planting ${Math.floor(round.plant * 100)}%` : u.acting === 'defuse' ? `Defusing ${Math.floor(round.defuse * 100)}%` : '';
      const a = u.tag.querySelector('.act'); if (a.textContent !== act) a.textContent = act;
    }
  }
}
// bag on the ground / planted
const bagGround = new THREE.Group();
{ const box = new THREE.Mesh(geo.bag, new THREE.MeshStandardMaterial({ color: 0xd8a24a, emissive: 0x3a2400 })); box.position.y = .25; box.castShadow = true; const strap = new THREE.Mesh(geo.strap, new THREE.MeshStandardMaterial({ color: 0x3b2a14 })); strap.position.y = .3; bagGround.add(box, strap); }
const bagBeam = new THREE.Mesh(new THREE.CylinderGeometry(.06, .06, 5, 8), new THREE.MeshBasicMaterial({ color: 0xe6ba87, transparent: true, opacity: .55 })); bagBeam.position.y = 2.5; bagGround.add(bagBeam);
const bagLight = new THREE.Mesh(new THREE.SphereGeometry(.1, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff6a4d })); bagLight.position.y = .55; bagGround.add(bagLight);
const ringGeo = (p) => new THREE.RingGeometry(.9, 1.15, 48, 1, 0, Math.max(.001, p * Math.PI * 2));
const actRing = new THREE.Mesh(ringGeo(0), new THREE.MeshBasicMaterial({ color: 0xe6ba87, side: THREE.DoubleSide, transparent: true, opacity: .95 })); actRing.rotation.x = -Math.PI / 2; actRing.position.y = .07; scene.add(actRing, bagGround);
let lastRing = -1;
function drawObjective() {
  bagGround.visible = bag.state !== 'carried';
  bagGround.position.copy(bag.pos);
  bagLight.visible = bag.state === 'planted' && Math.sin(now * (round.phase === 'planted' ? 6 + (TIMING.postplant - round.clock) : 6)) > 0;
  bagBeam.material.color.setHex(bag.state === 'planted' ? 0xff6a4d : 0xe6ba87);
  const p = round.phase === 'planted' ? round.defuse : round.plant;
  const who = units.find((u) => u.acting && u.alive);
  actRing.visible = p > 0 && !!who; if (who) actRing.position.set(who.pos.x, .07, who.pos.z);
  const q = Math.round(p * 60) / 60; if (q !== lastRing) { lastRing = q; actRing.geometry.dispose(); actRing.geometry = ringGeo(q); }
  actRing.material.color.setHex(round.phase === 'planted' ? 0xa7d9b5 : 0xe6ba87);
}
function drawFx(dt) {
  for (let k = tracers.length - 1; k >= 0; k--) { const t = tracers[k]; t.t -= dt; t.line.material.opacity = Math.max(0, t.t / .12); if (t.t <= 0) { scene.remove(t.line); t.line.geometry.dispose(); t.line.material.dispose(); tracers.splice(k, 1); } }
  for (let k = sparks.length - 1; k >= 0; k--) { const s = sparks[k]; s.t -= dt; s.m.scale.setScalar(1 + (.22 - s.t) * 6); s.m.material.opacity = s.t / .22; if (s.t <= 0) { scene.remove(s.m); s.m.geometry.dispose(); s.m.material.dispose(); sparks.splice(k, 1); } }
  for (let k = pings.length - 1; k >= 0; k--) { const p = pings[k]; p.t -= dt; p.m.scale.setScalar(1 + (1.2 - p.t) * 3); p.m.material.opacity = p.t / 1.2; if (p.t <= 0) { scene.remove(p.m); p.m.geometry.dispose(); p.m.material.dispose(); pings.splice(k, 1); } }
}
// minimap
const mini = $('#mini'), mg = mini.getContext('2d');
function drawMini() {
  const W = mini.width, H = mini.height, sx = W / (MAP.maxX - MAP.minX), sz = H / (MAP.maxZ - MAP.minZ), X = (x) => (x - MAP.minX) * sx, Z = (z) => (z - MAP.minZ) * sz;
  mg.fillStyle = '#1b201a'; mg.fillRect(0, 0, W, H);
  for (const [k, s] of Object.entries(SITES)) { mg.fillStyle = '#e6ba8733'; mg.beginPath(); mg.arc(X(s.x), Z(s.z), SITE_R * sx, 0, 7); mg.fill(); mg.fillStyle = '#e6ba87'; mg.font = '800 12px system-ui'; mg.fillText(k, X(s.x) - 4, Z(s.z) + 4); }
  for (const b of BOXES) { mg.fillStyle = b.tall ? '#6b746c' : '#8a6f4c'; mg.fillRect(X(b.minX), Z(b.minZ), b.w * sx, b.d * sz); }
  for (const u of units) {
    if (u.side === 1 && u.alive && now - u.seenAt > .35) { const m = memory[0].get(u); if (m) { mg.strokeStyle = '#e6ba8777'; mg.strokeRect(X(m.pos.x) - 3, Z(m.pos.z) - 3, 6, 6); } continue; }
    const x = X(u.pos.x), z = Z(u.pos.z);
    mg.fillStyle = !u.alive ? '#555' : u.side === 0 ? '#a7d9b5' : '#e6ba87';
    if (u.side === 0) { mg.beginPath(); mg.arc(x, z, u === me ? 5 : 3.5, 0, 7); mg.fill(); if (u === me) { mg.strokeStyle = '#fff'; mg.stroke(); } }
    else { mg.save(); mg.translate(x, z); mg.rotate(Math.PI / 4); mg.fillRect(-3.5, -3.5, 7, 7); mg.restore(); }
  }
  if (bag.state !== 'carried' || bag.carrier?.side === 0 || now - (bag.carrier?.seenAt ?? -9) < .35) { mg.fillStyle = bag.state === 'planted' ? '#ff6a4d' : '#ffd27a'; mg.fillRect(X(bag.pos.x) - 3, Z(bag.pos.z) - 3, 6, 6); }
  if (me?.alive) { mg.strokeStyle = '#a7d9b5aa'; mg.beginPath(); mg.moveTo(X(me.pos.x), Z(me.pos.z)); mg.lineTo(X(me.pos.x + me.aim.x * 4), Z(me.pos.z + me.aim.z * 4)); mg.stroke(); }
}
function paintHud() {
  const c = $('#clock'); c.textContent = fmt(round.clock);
  c.classList.toggle('planted', round.phase === 'planted'); c.classList.toggle('low', round.phase !== 'over' && round.phase !== 'prep' && round.clock <= 10);
  const line = $('#bag-line'); line.className = bag.state;
  line.textContent = bag.state === 'planted' ? `Bag planted at Site ${round.site} · ${round.attack === 0 ? 'hold it' : 'defuse it'}`
    : bag.state === 'dropped' ? `Bag dropped · ${round.attack === 0 ? 'pick it up' : 'keep them off it'}`
      : bag.carrier?.side === 0 ? `Bag · carried by $${bag.carrier.card.ticker}` : now - (bag.carrier?.seenAt ?? -9) < 2 ? `Bag · spotted with $${bag.carrier.card.ticker}` : 'Bag · location unknown';
  const p = round.phase === 'planted' ? round.defuse : round.phase === 'over' ? 0 : round.plant;
  $('#progress').hidden = !(p > 0); $('#progress').classList.toggle('bad', round.phase === 'planted' && round.attack === 0);
  $('#progress-bar').style.width = `${p * 100}%`; $('#progress-text').textContent = round.phase === 'planted' ? `Defusing ${Math.floor(p * 100)}%` : `Planting ${Math.floor(p * 100)}%`;
  const ia = interactState(me); const act = $('#act'); act.textContent = ia.label; act.disabled = !ia.can; act.classList.toggle('ready', ia.can);
  paintUI();
}
let last = performance.now(), fpsAcc = 0, fpsN = 0;
function frame(t) {
  const dtReal = Math.min(.1, (t - last) / 1000); last = t; fpsAcc += dtReal; fpsN++;
  // fixed-ish sim steps keep collisions stable even on a slow frame
  let dt = dtReal; while (dt > 0) { const s = Math.min(1 / 60, dt); step(s); dt -= s; }
  if (round) {
    placeCamera(dtReal); fadeWalls(); drawUnits(dtReal); drawObjective(); drawFx(dtReal);
    if ((uiAt -= dtReal) <= 0) { paintHud(); drawMini(); uiAt = .1; }
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  const scale = innerWidth < 760 ? .5 : 1; mini.width = 240 * scale * 2; mini.height = 170 * scale * 2;
}
new ResizeObserver(resize).observe(canvas);

// ======================= INPUT =======================
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
function groundPoint(clientX, clientY) {
  const r = canvas.getBoundingClientRect(); ndc.set((clientX - r.left) / r.width * 2 - 1, -(clientY - r.top) / r.height * 2 + 1);
  ray.setFromCamera(ndc, camera); const p = new THREE.Vector3(); return ray.ray.intersectPlane(plane, p) ? p : null;
}
function orderOthers(kind, point) {
  const others = living(0).filter((u) => u !== me); if (!others.length) return;
  const used = [];
  others.forEach((u, k) => {
    u.path = []; u.pathGoal = null; u.acting = null;
    if (kind === 'move') { const spot = coverNear(slot(point, k, others.length, 1.8), null, used); used.push(spot); u.order = { kind, point: spot }; }
    else if (kind === 'hold') u.order = { kind, point: u.pos.clone() };
    else u.order = { kind: 'escort', point: null };
    u.goal = u.order.point;
  });
  if (kind === 'move') ping(point, COL.mint);
  feed(kind === 'move' ? 'Squad · moving to your mark' : kind === 'hold' ? 'Squad · holding position' : `Squad · escorting ${bag.carrier?.side === 0 ? `$${bag.carrier.card.ticker}` : 'you'}`, 'mine');
  moveArmed = false; allyAt = 0; paintUI();
}
canvas.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { const p = groundPoint(e.clientX, e.clientY); if (p) { input.aim.copy(p); input.aimValid = true; } } });
canvas.addEventListener('pointerdown', (e) => {
  canvas.focus();
  const p = groundPoint(e.clientX, e.clientY);
  if (moveArmed && p) { orderOthers('move', p); return; }
  if (e.pointerType === 'mouse' && e.button === 0) { input.mouseFire = true; if (p) { input.aim.copy(p); input.aimValid = true; } }
  if (e.pointerType === 'mouse' && e.button === 2 && p) orderOthers('move', p);
});
addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') input.mouseFire = false; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
mini.addEventListener('pointerdown', (e) => {
  const r = mini.getBoundingClientRect(); const x = MAP.minX + (e.clientX - r.left) / r.width * (MAP.maxX - MAP.minX), z = MAP.minZ + (e.clientY - r.top) / r.height * (MAP.maxZ - MAP.minZ);
  orderOthers('move', new THREE.Vector3(x, 0, z));
});
const typing = () => document.activeElement?.tagName === 'INPUT' || [...document.querySelectorAll('dialog')].some((d) => d.open);
addEventListener('keydown', (e) => {
  if (typing()) return;
  const k = e.key.toLowerCase();
  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  input.keys.add(k);
  if (k === ' ') input.fire = true;
  if (k === 'e') input.act = true;
  if (/^[1-5]$/.test(k)) switchTo(Number(k) - 1);
  if (k === 'z' && !e.repeat) orderOthers('move', input.aimValid ? input.aim.clone() : me.pos.clone().addScaledVector(me.aim, 6));
  if (k === 'x' && !e.repeat) orderOthers('hold');
  if (k === 'c' && !e.repeat) orderOthers('escort');
  if (k === 'g' && !e.repeat && bag.carrier === me) dropBag(me, `${T(me)} dropped it`);
  if (k === 'v' && !e.repeat) toggleView();
  if (k === 'm' && !e.repeat) setMute(!muted);
  if (k === 'h' && !e.repeat) openDialog($('#help'));
  if (k === 'escape') askLeave();
});
addEventListener('keyup', (e) => { const k = e.key.toLowerCase(); input.keys.delete(k); if (k === ' ') input.fire = false; if (k === 'e') input.act = false; });
addEventListener('blur', () => { input.keys.clear(); input.fire = input.act = input.mouseFire = false; });
$('#roster').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) switchTo(Number(b.dataset.i)); });
document.querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => {
  const kind = b.dataset.order;
  if (kind === 'move') { moveArmed = !moveArmed; if (moveArmed) feed('Tap the field or minimap to send the other four', 'mine'); paintUI(); return; }
  orderOthers(kind);
}));
$('#drop').onclick = () => { if (bag.carrier === me) dropBag(me, `${T(me)} dropped it`); };
function toggleView() { mode = mode === 'follow' ? 'overhead' : 'follow'; $('#view-toggle').setAttribute('aria-pressed', String(mode === 'overhead')); $('#view-toggle').textContent = mode === 'overhead' ? 'Follow' : 'Map'; }
$('#view-toggle').onclick = toggleView;
$('#mute').onclick = () => setMute(!muted);
$('#help-open').onclick = () => openDialog($('#help'));
// touch: thumbstick + fire + action
if (touchUI) {
  $('#touch').hidden = false; document.body.classList.add('touch');
  const stick = $('#stick'), knob = $('#stick-knob'); let sid = null, c0 = null;
  stick.addEventListener('pointerdown', (e) => { sid = e.pointerId; stick.setPointerCapture(sid); const r = stick.getBoundingClientRect(); c0 = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; move(e); });
  const move = (e) => { if (e.pointerId !== sid) return; const dx = e.clientX - c0.x, dy = e.clientY - c0.y, m = Math.min(1, Math.hypot(dx, dy) / 52), a = Math.atan2(dy, dx); input.stick.set(Math.cos(a) * m, Math.sin(a) * m); knob.style.transform = `translate(${Math.cos(a) * m * 40}px, ${Math.sin(a) * m * 40}px)`; };
  stick.addEventListener('pointermove', move);
  const up = (e) => { if (e.pointerId !== sid) return; sid = null; input.stick.set(0, 0); knob.style.transform = ''; };
  stick.addEventListener('pointerup', up); stick.addEventListener('pointercancel', up);
  const hold = (el, key) => { el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.setPointerCapture(e.pointerId); input[key] = true; el.classList.add('on'); }); const off = () => { input[key] = false; el.classList.remove('on'); }; el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); };
  hold($('#fire'), 'fire'); hold($('#act'), 'act');
}

// ======================= DIALOGS / NAV =======================
let returnFocus = null;
function openDialog(d) { if (d.open) return; returnFocus = document.activeElement; input.keys.clear(); input.fire = input.act = input.mouseFire = false; d.showModal(); }
function closeDialog(d) { if (!d.open) return; d.close(); (returnFocus && document.contains(returnFocus) ? returnFocus : canvas).focus?.(); }
document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(b.closest('dialog'))));
$('#result').addEventListener('cancel', (e) => e.preventDefault());
const lineupUrl = () => (roomId ? `/r/${encodeURIComponent(roomId)}` : '/');
function askLeave() { if (round && round.phase !== 'over' && !match.over) openDialog($('#leave')); else leave(); }
function leave() { location.href = lineupUrl(); }
$('#back').onclick = askLeave;
$('#leave-go').onclick = leave;
async function draftAgain() {
  try {
    const r = await fetch('/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ solo: true, name: names[0] === 'You' ? '' : names[0] }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.message);
    sessionStorage.setItem(`dn:seat:${j.roomId}`, j.token); location.href = `/r/${j.roomId}`;
  } catch { location.href = '/'; }
}
$('#missing-solo').onclick = draftAgain;

// ======================= LOAD =======================
async function load() {
  const q = new URLSearchParams(location.search);
  roomId = q.get('room');
  const token = roomId && sessionStorage.getItem(`dn:seat:${roomId}`);
  if (!roomId || !token) throw new Error('Bag Breach plays the Starting Five from a finished draft. Start a solo draft, or open the room you drafted in from this browser tab.');
  const r = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/state?${new URLSearchParams({ token })}`);
  const s = await r.json().catch(() => ({}));
  if (r.status === 404) throw new Error('That room has expired. Start a new solo draft to play Bag Breach.');
  if (!r.ok) throw new Error(s.message || 'Could not load your Starting Five.');
  if (!s.lineups?.every((l) => l.length === 5)) { location.replace(`/r/${encodeURIComponent(roomId)}`); throw new Error('Finish the draft first.'); }
  const mine = s.side, theirs = 1 - mine;
  teams = [s.lineups[mine], s.lineups[theirs]];
  practice = !s.solo;
  names = [s.seats[mine]?.name || 'You', practice ? 'Bot 1' : (s.seats[theirs]?.name || 'Bot 1')];
  names[0] = 'You';
  names.opponent = s.seats[theirs]?.name ?? 'your opponent';
}
setMute(muted);
try {
  await load();
  canvas.tabIndex = 0; resize();
  match = newMatch(); score();
  startRound(nextRound(match));
  requestAnimationFrame(frame);
} catch (e) {
  $('#missing-body').textContent = e.message; openDialog($('#missing'));
}

// QA hooks (read-only state plus a few test helpers used by the playthrough scripts)
window.__bb = {
  get round() { return round; }, get match() { return match; }, get bag() { return { state: bag?.state, carrier: bag?.carrier?.card.ticker, pos: bag?.pos }; },
  get me() { return me && { ticker: me.card.ticker, role: me.role.key, hp: me.hp, pos: me.pos.clone(), alive: me.alive }; },
  get units() { return units.map((u) => ({ side: u.side, i: u.i, ticker: u.card.ticker, role: u.role.key, hp: Math.round(u.hp), alive: u.alive, x: +u.pos.x.toFixed(2), z: +u.pos.z.toFixed(2), order: u.order.kind, acting: u.acting })); },
  get fps() { const v = fpsN / Math.max(.001, fpsAcc); fpsAcc = 0; fpsN = 0; return Math.round(v); },
  get shots() { return shotStats; },
  sites: SITES, sees: (a, b) => sees(new THREE.Vector3(a[0], 0, a[1]), new THREE.Vector3(b[0], 0, b[1])),
  qa: new URLSearchParams(location.search).has('qa') ? {
    teleport(side, i, x, z) { const u = units.find((v) => v.side === side && v.i === i); u.pos.set(x, 0, z); collide(u.pos); u.path = []; },
    hp(side, i, v) { const u = units.find((w) => w.side === side && w.i === i); if (v <= 0) eliminate(u, units.find((w) => w.side !== side && w.alive)); else u.hp = v; },
    freezeBots(on = true, side = 1) { for (const u of units) if (u.side === side) u.role = { ...u.role, speed: on ? 0 : arenaRole(u.card.role).speed, range: on ? 0 : arenaRole(u.card.role).range }; },
    clock(v) { round.clock = v; },
  } : undefined,
};
