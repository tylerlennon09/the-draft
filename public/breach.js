// Bag Breach: a solo search-and-destroy round for the two drafted fives. Three.js, no build step.
// The rules (timers, win conditions, side swap, deciding round) live in breach-rules.js; roles in roles.js.
import * as THREE from 'three';
import { arenaRole } from './roles.js';
import { TIMING, newRound, stepRound, newMatch, recordRound, nextRound, simClock, SIM_STEP, seededRng, bagOnSwitch, BAG_HANDOFF_RANGE } from './breach-rules.js';
import { TIERS, loadoutOf } from './tiers.js';
import { candleState, candleReady, startCandle, stepCandle, cancelCandle, candleSpeed, sweepDamage, clampAim, candleStatus } from './candles.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
// reduced effects: the system setting, or the pause-menu switch (stored on this browser)
let reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || localStorage.getItem('bb:fx') === 'low';
const touchUI = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('touch');
if (new URLSearchParams(location.search).has('qa') && new URLSearchParams(location.search).has('film')) document.body.classList.add('film'); // QA footage: arena and play callouts only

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
  [3, -11, 1.6, 1, WAIST], [3, 11, 1.6, 1, WAIST], [6.5, -15.9, 1.2, 1.2, WAIST], [6.5, 15.9, 1.2, 1.2, WAIST], [-10.5, -14.5, 1, 1.4, WAIST], [-10.5, 14.5, 1, 1.4, WAIST],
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
/** Entry point (0..1 along a→b) of the segment into box b, or -1 when it misses. */
function segT(ax, az, bx, bz, b, pad = 0) {
  let t0 = 0, t1 = 1; const dx = bx - ax, dz = bz - az;
  for (const [p, d, lo, hi] of [[ax, dx, b.minX - pad, b.maxX + pad], [az, dz, b.minZ - pad, b.maxZ + pad]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return -1; continue; }
    let ta = (lo - p) / d, tb = (hi - p) / d; if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); if (t0 > t1) return -1;
  }
  return t0;
}
const segHits = (ax, az, bx, bz, b, pad = 0) => segT(ax, az, bx, bz, b, pad) >= 0;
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
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x8fd6cf); scene.fog = new THREE.Fog(0x8fd6cf, 52, 110);
const camera = new THREE.PerspectiveCamera(48, 1, .1, 200);
scene.add(new THREE.HemisphereLight(0xffffff, 0x5f8a55, 1.4));
const sun = new THREE.DirectionalLight(0xfff6e6, 2.4); sun.position.set(-14, 26, 10); sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 22, bottom: -22, near: 1, far: 70 }); sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0005; sun.shadow.normalBias = .02;
scene.add(sun);

const COL = { mint: 0x4fe3d2, sand: 0xffa24a, bad: 0xff6a4d, out: 0x4b514a };
const landmarkBlink = [];
const SITE_COL = { A: { hex: 0xf28a2e, css: '#d8620e' }, B: { hex: 0x33b8d0, css: '#0f7f99' } };
const groundCache = new Map();
function groundTexture(fx = 1) {
  if (groundCache.has(fx)) return groundCache.get(fx);
  const turn = fx > 0 ? Math.PI / 2 : -Math.PI / 2; // text reads left to right on screen, top toward the far side
  const c = document.createElement('canvas'); c.width = 1536; c.height = 1088; const g = c.getContext('2d');
  const sx = c.width / (MAP.maxX - MAP.minX), sz = c.height / (MAP.maxZ - MAP.minZ), X = (x) => (x - MAP.minX) * sx, Z = (z) => (z - MAP.minZ) * sz;
  g.fillStyle = '#79bd5a'; g.fillRect(0, 0, c.width, c.height);
  // mown stripes across the turf
  for (let x = MAP.minX, n = 0; x < MAP.maxX; x += 3, n++) if (n % 2) { g.fillStyle = 'rgba(255,255,255,.07)'; g.fillRect(X(x), 0, 3 * sx, c.height); }
  for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '255,255,255' : '0,0,0'},${Math.random() * .035})`; g.fillRect(Math.random() * c.width, Math.random() * c.height, 3 + Math.random() * 14, 3 + Math.random() * 14); }
  g.strokeStyle = 'rgba(30,44,36,.07)'; g.lineWidth = 2;
  for (let x = MAP.minX; x <= MAP.maxX; x += 2) { g.beginPath(); g.moveTo(X(x), 0); g.lineTo(X(x), c.height); g.stroke(); }
  for (let z = MAP.minZ; z <= MAP.maxZ; z += 2) { g.beginPath(); g.moveTo(0, Z(z)); g.lineTo(c.width, Z(z)); g.stroke(); }
  // lanes and zones
  g.fillStyle = 'rgba(14,124,128,.42)'; g.fillRect(X(-24), Z(-5), X(-15) - X(-24), Z(5) - Z(-5));
  g.fillStyle = 'rgba(232,118,24,.38)'; g.fillRect(X(20.5), Z(-5), X(24) - X(20.5), Z(5) - Z(-5));
  // sites: A is warm (sand, hazard stripes), B is cool (sage, tiles)
  g.fillStyle = '#e6dcc2'; for (const s of Object.values(SITES)) { g.beginPath(); g.arc(X(s.x), Z(s.z), (SITE_R + 2.2) * sx, 0, 7); g.fill(); }
  for (const [k, s] of Object.entries(SITES)) {
    const col = SITE_COL[k];
    g.save(); g.beginPath(); g.arc(X(s.x), Z(s.z), SITE_R * sx, 0, 7); g.clip();
    if (k === 'A') { g.fillStyle = 'rgba(242,138,46,.28)'; g.fillRect(0, 0, c.width, c.height); g.strokeStyle = 'rgba(216,98,14,.3)'; g.lineWidth = 10; for (let d = -c.height; d < c.width; d += 30) { g.beginPath(); g.moveTo(d, 0); g.lineTo(d + c.height, c.height); g.stroke(); } }
    else { g.fillStyle = 'rgba(51,184,208,.30)'; g.fillRect(0, 0, c.width, c.height); g.strokeStyle = 'rgba(15,127,153,.28)'; g.lineWidth = 3; for (let x = 0; x < c.width; x += sx) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, c.height); g.stroke(); } for (let z = 0; z < c.height; z += sz) { g.beginPath(); g.moveTo(0, z); g.lineTo(c.width, z); g.stroke(); } }
    g.restore();
    g.strokeStyle = col.css; g.lineWidth = 8; g.setLineDash([22, 14]); g.beginPath(); g.arc(X(s.x), Z(s.z), SITE_R * sx, 0, 7); g.stroke(); g.setLineDash([]);
    g.fillStyle = col.css; g.globalAlpha = .7; g.font = `900 ${Math.round(4 * sx)}px Arial Black, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.save(); g.translate(X(s.x), Z(s.z)); g.rotate(turn); g.fillText(k, 0, 0); g.restore(); g.globalAlpha = 1;
  }
  // painted routes out of the attack spawn: A long, mid (splitting to A and B), B long
  const route = (pts, css, label, at = 0) => {
    g.strokeStyle = 'rgba(232,222,196,.9)'; g.lineWidth = 2.8 * sx; g.lineJoin = g.lineCap = 'round'; g.beginPath(); pts.forEach(([x, z], n) => (n ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z)))); g.stroke();
    g.strokeStyle = css; g.lineWidth = 7; g.globalAlpha = .55; g.setLineDash([26, 18]); g.lineCap = 'round';
    g.beginPath(); pts.forEach(([x, z], n) => (n ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z)))); g.stroke(); g.setLineDash([]);
    g.globalAlpha = .8; g.fillStyle = css;
    for (let n = 1; n < pts.length; n++) {
      const [ax, az] = pts[n - 1], [bx, bz] = pts[n], len = Math.hypot(bx - ax, bz - az), a = Math.atan2(Z(bz) - Z(az), X(bx) - X(ax));
      for (let d = 2.2; d < len - .6; d += 4.5) { const t = d / len; g.save(); g.translate(X(ax + (bx - ax) * t), Z(az + (bz - az) * t)); g.rotate(a); g.beginPath(); g.moveTo(16, 0); g.lineTo(-10, -14); g.lineTo(-4, 0); g.lineTo(-10, 14); g.closePath(); g.fill(); g.restore(); }
    }
    if (label) { const [x, z] = pts[at]; g.globalAlpha = .9; g.font = `900 ${Math.round(1.15 * sx)}px Arial Black, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 6; g.strokeStyle = 'rgba(255,255,255,.9)'; g.save(); g.translate(X(x) + 1.6 * sx, Z(z)); g.rotate(turn); g.strokeText(label, 0, 0); g.fillText(label, 0, 0); g.restore(); }
    g.globalAlpha = 1; g.lineCap = 'butt';
  };
  for (const [k, sgn] of [['A', -1], ['B', 1]]) {
    const css = SITE_COL[k].css;
    route([[-19.6, 5.2 * sgn], [-17, 11.6 * sgn], [-13.6, 13.6 * sgn], [-9.6, 16 * sgn], [-3, 15.6 * sgn], [8, 15.5 * sgn], [12.5, 15.5 * sgn], [14.9, 13.9 * sgn]], css, `${k} LONG`, 1);
    route([[8, 0], [11.4, 3.8 * sgn], [13, 7.2 * sgn], [14.8, 9.2 * sgn]], css, `${k}`, 1);
  }
  route([[-19.4, 0], [-13.6, 0], [-3, -1.5], [3, -1.5], [8, 0]], 'rgba(36,52,42,.85)', 'MID', 1);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; groundCache.set(fx, t); return t;
}
const ground = new THREE.Mesh(new THREE.PlaneGeometry(MAP.maxX - MAP.minX, MAP.maxZ - MAP.minZ), new THREE.MeshStandardMaterial({ map: groundTexture(), roughness: .95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
const skirt = new THREE.Mesh(new THREE.PlaneGeometry(160, 140), new THREE.MeshStandardMaterial({ color: 0x3f8f5a })); skirt.rotation.x = -Math.PI / 2; skirt.position.y = -.02; scene.add(skirt);
// Walls are pale concrete with a dark footing and a light cap; waist cover takes a shape by where it sits
// (crates on Site A, sandbags on Site B, barriers in mid, barrels on the connector). Collision is always the box.
const boxMeshes = [];
const mesh = (geom, mat, x, y, z, parent) => { const m = new THREE.Mesh(geom, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m; };
const stdMat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: .85, transparent: true, opacity: 1, ...extra });
const edgeMat = new THREE.LineBasicMaterial({ color: 0x141814, transparent: true, opacity: .55 });
function coverKind(b) {
  const site = Object.keys(SITES).find((k) => Math.hypot(b.x - SITES[k].x, b.z - SITES[k].z) < 5.2);
  if (site === 'A') return 'crates';
  if (site === 'B') return 'sandbags';
  if (b.x > 8 && Math.abs(b.z) < 2) return 'barrels';
  if (Math.max(b.w, b.d) >= 2.2) return 'barrier';
  return Math.abs(b.z) > 10 ? 'crates' : 'barrier';
}
for (const b of BOXES) {
  const grp = new THREE.Group(); grp.position.set(b.x, 0, b.z); scene.add(grp); const mats = [];
  if (b.tall) {
    // site entrance walls carry the site's colour band
    const site = Math.abs(b.x - 11) < .1 ? (b.z < 0 ? 'A' : 'B') : null;
    const wall = stdMat(0xe3d6b6); mats.push(wall);
    const body = mesh(new THREE.BoxGeometry(b.w, b.h, b.d), wall, 0, b.h / 2, 0, grp);
    const foot = stdMat(0x1c6b68); mats.push(foot); mesh(new THREE.BoxGeometry(b.w + .06, .35, b.d + .06), foot, 0, .175, 0, grp);
    const cap = stdMat(site ? SITE_COL[site].hex : 0x2aa79a); mats.push(cap); mesh(new THREE.BoxGeometry(b.w + .1, site ? .3 : .12, b.d + .1), cap, 0, b.h + (site ? .15 : .06), 0, grp);
    const lines = new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry), edgeMat); lines.position.y = b.h / 2; grp.add(lines);
  } else {
    const kind = coverKind(b), long = b.w >= b.d, L = Math.max(b.w, b.d), S = Math.min(b.w, b.d), rot = long ? 0 : Math.PI / 2;
    const inner = new THREE.Group(); inner.rotation.y = rot; grp.add(inner);
    if (kind === 'crates') {
      const wood = stdMat(0x9a7647), dark = stdMat(0x5e472a); mats.push(wood, dark);
      const n = Math.max(1, Math.round(L / S));
      for (let i = 0; i < n; i++) { const x = (i + .5) * L / n - L / 2; mesh(new THREE.BoxGeometry(L / n - .06, b.h, S), wood, x, b.h / 2, 0, inner); mesh(new THREE.BoxGeometry(L / n - .02, .1, S + .04), dark, x, b.h * .5, 0, inner); mesh(new THREE.BoxGeometry(L / n - .02, .08, S + .04), dark, x, b.h - .04, 0, inner); }
      if (L < 1.7) { mesh(new THREE.BoxGeometry(S * .7, .5, S * .7), wood, 0, b.h + .25, 0, inner).rotation.y = .5; }
    } else if (kind === 'sandbags') {
      const bagM = stdMat(0xb8a27a, { roughness: .95 }); mats.push(bagM);
      const rows = 3, per = Math.max(2, Math.round(L / .55));
      for (let r = 0; r < rows; r++) for (let i = 0; i < per - (r % 2); i++) { const s = mesh(new THREE.SphereGeometry(.5, 10, 6), bagM, (i + .5 + (r % 2) * .5) * L / per - L / 2, .2 + r * .34, 0, inner); s.scale.set(L / per * 1.05, .42, S * 1.1); }
    } else if (kind === 'barrels') {
      const steel = stdMat(0x667b6a, { metalness: .3, roughness: .5 }), ringM = stdMat(0x3c4a3f); mats.push(steel, ringM);
      const n = Math.max(1, Math.round(L / S));
      for (let i = 0; i < n; i++) { const x = (i + .5) * L / n - L / 2; mesh(new THREE.CylinderGeometry(S * .48, S * .48, b.h, 16), steel, x, b.h / 2, 0, inner); mesh(new THREE.TorusGeometry(S * .48, .03, 6, 20), ringM, x, b.h * .7, 0, inner).rotation.x = Math.PI / 2; }
    } else {
      // jersey barrier: a tapered concrete profile
      const shape = new THREE.Shape(); const w0 = S / 2, w1 = S * .22;
      shape.moveTo(-w0, 0); shape.lineTo(w0, 0); shape.lineTo(w0 * .8, .3); shape.lineTo(w1, b.h); shape.lineTo(-w1, b.h); shape.lineTo(-w0 * .8, .3); shape.closePath();
      const geom = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false }); geom.translate(0, 0, -L / 2); geom.rotateY(Math.PI / 2);
      const conc = stdMat(0xdcd4c0); mats.push(conc); mesh(geom, conc, 0, 0, 0, inner);
      const stripe = stdMat(0xff8a1f); mats.push(stripe); mesh(new THREE.BoxGeometry(L * .3, .12, S * .5), stripe, 0, b.h - .06, 0, inner);
    }
  }
  boxMeshes.push({ b, mats });
}
const rim = new THREE.MeshStandardMaterial({ color: 0x1c6b68 });
for (const [x, z, w, d] of [[0, MAP.minZ - .3, 49.2, .6], [0, MAP.maxZ + .3, 49.2, .6], [MAP.minX - .3, 0, .6, 34.6], [MAP.maxX + .3, 0, .6, 34.6]]) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 1.4, d), rim); m.position.set(x, .7, z); m.receiveShadow = true; scene.add(m); }

// Landmarks: a water tower behind Site A, a radio mast behind Site B, and lettered signboards on each site's entrance wall.
function letterTexture(text, bg, fg) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256; const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, 256, 256); g.strokeStyle = fg; g.lineWidth = 14; g.strokeRect(10, 10, 236, 236);
  g.fillStyle = fg; g.font = `900 ${text.length > 1 ? 70 : 190}px Arial Black, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 140);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function signboard(k, x, z, size, y) {
  const s = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: letterTexture(k, '#1b201a', SITE_COL[k].css), side: THREE.DoubleSide }));
  s.position.set(x, y, z); s.rotation.x = -.55; scene.add(s); return s;
}
{
  // Site A: water tower (sand), past the north-east corner
  const A = new THREE.Group(); A.position.set(26.4, 0, -14.2); scene.add(A);
  const legM = new THREE.MeshStandardMaterial({ color: 0x59615a, roughness: .7 }), tankM = new THREE.MeshStandardMaterial({ color: 0xe6ba87, roughness: .6 });
  for (const [dx, dz] of [[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]]) mesh(new THREE.CylinderGeometry(.12, .16, 6, 8), legM, dx, 3, dz, A);
  mesh(new THREE.CylinderGeometry(1.9, 1.9, 2.4, 24), tankM, 0, 7.2, 0, A); mesh(new THREE.ConeGeometry(2.1, 1.1, 24), legM, 0, 8.95, 0, A);
  signboard('A', 26.4, -12.1, 2.2, 7.2);
  // Site B: radio mast (sage) with a blinking top light, past the south-east corner
  const B = new THREE.Group(); B.position.set(26.4, 0, 14.2); scene.add(B);
  const mastM = new THREE.MeshStandardMaterial({ color: 0xb9dcc4, roughness: .5, metalness: .2 });
  for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2; const leg = mesh(new THREE.CylinderGeometry(.07, .12, 10, 6), mastM, Math.cos(a) * .55, 5, Math.sin(a) * .55, B); leg.rotation.set(Math.sin(a) * .05, 0, -Math.cos(a) * .05); }
  for (let y = 1; y < 10; y += 1.6) mesh(new THREE.TorusGeometry(.6 - y * .03, .04, 4, 3), mastM, 0, y, 0, B).rotation.x = Math.PI / 2;
  mesh(new THREE.BoxGeometry(2.2, .5, .5), new THREE.MeshStandardMaterial({ color: 0x667b6a }), 0, 6.5, .2, B);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(.25, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff6a4d })); beacon.position.y = 10.2; B.add(beacon); landmarkBlink.push(beacon);
  signboard('B', 26.4, 12.1, 2.2, 5.2);
  // lettered boards on the site entrance walls, readable from the lanes and mid
  signboard('A', 11, -11, 1.5, 3.9); signboard('B', 11, 11, 1.5, 3.9);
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
  chevron: new THREE.ConeGeometry(.22, .38, 3), halo: new THREE.RingGeometry(.92, 1.12, 6), bag: new THREE.BoxGeometry(.5, .42, .3), strap: new THREE.BoxGeometry(.52, .08, .32),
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
  const coinGroup = new THREE.Group(); coinGroup.position.y = 1.72; coinGroup.rotation.order = 'YXZ'; coinGroup.scale.setScalar(1.2);
  const art = new THREE.MeshStandardMaterial({ map: artTexture(card), roughness: .5 });
  const edge = new THREE.MeshStandardMaterial({ color: 0xc9a14a, metalness: .6, roughness: .35 });
  const coin = new THREE.Mesh(geo.coin, [edge, art, art]); coin.rotation.x = Math.PI / 2; coin.castShadow = true;
  const rimM = new THREE.Mesh(geo.rimGeo, new THREE.MeshStandardMaterial({ color: ally ? 0x2fc9b8 : 0xf08a2c, metalness: .4, roughness: .4 }));
  coinGroup.add(coin, rimM);
  const nose = new THREE.Mesh(geo.nose, bodyMat); nose.rotation.x = Math.PI / 2; nose.position.set(0, .9, .46);
  const facing = new THREE.Group(); facing.add(nose);
  const bag = new THREE.Group(); const bagBox = new THREE.Mesh(geo.bag, new THREE.MeshStandardMaterial({ color: 0xd8a24a, roughness: .7 })); const strap = new THREE.Mesh(geo.strap, new THREE.MeshStandardMaterial({ color: 0x3b2a14 }));
  strap.position.y = .05; bag.add(bagBox, strap); bag.position.set(0, .95, -.42); bag.visible = false; bagBox.castShadow = true; facing.add(bag);
  const chevron = new THREE.Mesh(geo.chevron, new THREE.MeshBasicMaterial({ color: 0xf4efe4 })); chevron.rotation.x = Math.PI; chevron.position.y = 2.75; chevron.scale.setScalar(1.35); chevron.visible = false;
  const halo = new THREE.Mesh(geo.halo, new THREE.MeshBasicMaterial({ color: COL.sand, side: THREE.DoubleSide, transparent: true, opacity: .9, depthWrite: false })); halo.rotation.x = -Math.PI / 2; halo.position.y = .05; halo.visible = false;
  g.add(shadow, base, halo, body, facing, coinGroup, chevron);
  scene.add(g);
  const tag = document.createElement('div'); tag.className = `bb-tag ${ally ? 'ally' : 'enemy'}`;
  tag.innerHTML = `<span class="act"></span><span class="flags"><span class="you" hidden>YOU</span><span class="bag" hidden>BAG</span></span><b>$${esc(card.ticker)}</b><span class="hp"><i></i></span>`;
  $('#labels').append(tag);
  return {
    card, side, i, role, hp: role.hp, maxHp: role.hp, alive: true, g, body, bodyMat, base, coinGroup, facing, bag, chevron, halo, tag,
    pos: g.position, vel: new THREE.Vector3(), aim: new THREE.Vector3(1, 0, 0), path: [], pathGoal: null, repath: 0,
    order: { kind: ally ? 'escort' : 'hold', point: null }, goal: null, cd: rand() * .3, focus: null, seenAt: -99, react: 0,
    acting: null, flash: 0, still: 0, lastHitBy: null,
    loadout: loadoutOf(card), candle: candleState(loadoutOf(card)), candleAim: null, telegraph: null, markedUntil: -99, markSide: null, dodge: 0,
    stats: { dmg: 0, kills: 0, candleHits: 0, where: null, plants: 0, defuses: 0, plays: [] }, punch: 0, job: null, jobNow: null, holding: false, jobLag: 0,
  };
}

// ======================= STATE =======================
let teams = null, names = ['You', 'Bot 1'], roomId = null, practice = false;
// a scored leaderboard run (?run=): fixed lineups, seeded rolls, results go to the server at the end of the match
let contest = null, rand = Math.random, matchNo = 1;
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
      plant: [740, 740, .09, 'square', .06], tick: [1200, 1200, .05, 'sine', .05], win: [520, 1040, .5, 'triangle', .12], lose: [400, 160, .5, 'triangle', .1], interrupt: [300, 200, .15, 'square', .07], ko: [980, 240, .32, 'square', .09], candle: [180, 90, .22, 'sawtooth', .09], windup: [140, 320, .9, 'sine', .07] }[kind];
    if (!spec) return;
    const [f0, f1, dur, type, vol] = spec; o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur); o.connect(g).connect(audio.destination); o.start(t); o.stop(t + dur + .02);
  } catch { /* audio is optional */ }
}
function setMute(v) { muted = v; localStorage.setItem('bb:mute', v ? '1' : '0'); const box = $('#set-sound'); if (box) box.checked = !v; }

// ======================= FEED / UI =======================
const feedLog = [];
function feed(text, cls = '') {
  if (round) { feedLog.push(`${round.n}:${fmt(round.clock)} ${text}`); if (feedLog.length > 300) feedLog.shift(); }
  const li = document.createElement('li'); li.textContent = text; li.className = cls;
  const f = $('#feed'); f.prepend(li); while (f.children.length > 3) f.lastChild.remove();
  setTimeout(() => li.remove(), 5000);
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
    $('#me').innerHTML = `${me.card.art ? `<img src="${esc(me.card.art)}" alt="">` : '<span class="art"></span>'}<b>You · $${esc(me.card.ticker)} · ${esc(me.role.label)}</b><small>${bag?.carrier === me ? '<span class="has-bag">Carrying the bag</span> · ' : ''}${esc(me.role.short)} · ${Math.ceil(me.hp)}/${me.maxHp} HP</small><span class="hpbar"><i style="width:${me.hp / me.maxHp * 100}%"></i></span>`;
  }
  $('#drop').hidden = !(bag?.carrier === me && me?.alive);
  // phones get a short label (the Next line names the teammate); desktop names them and shows the key
  const pl = passLabel(), pass = $('#pass'); pass.hidden = !pl;
  if (pl) { const short = innerWidth < 761 ? pl.replace(/ (to|from) \$\S+$/, '').replace(/^\$\S+ is coming$/, 'Bag coming') : pl; const html = `${esc(short)} ${touchUI ? '' : '<kbd>F</kbd>'}`; if (pass.innerHTML !== html) pass.innerHTML = html; pass.title = pl; }
  const anchor = bag?.carrier?.side === 0 && bag.carrier !== me ? `$${bag.carrier.card.ticker}` : 'you';
  $('#escort-who').textContent = round?.attack === 0 ? anchor : 'you';
  for (const b of $('#roster').children) b.classList.toggle('carrier', bag?.carrier?.side === 0 && bag.carrier.i === Number(b.dataset.i));
  for (const u of units) { u.tag.querySelector('.bag').hidden = bag?.carrier !== u; u.tag.querySelector('.you').hidden = u !== me; }
  const kinds = new Set(units.filter((u) => u.side === 0 && u.alive && u !== me).map((u) => u.order.kind));
  for (const b of document.querySelectorAll('[data-order]')) b.setAttribute('aria-pressed', String(b.dataset.order === 'move' ? moveArmed || (kinds.size === 1 && kinds.has('move')) : kinds.size === 1 && kinds.has(b.dataset.order)));
}
const orderLabel = (u) => ((u.order.kind === 'escort' || u.order.auto) && u.jobNow ? u.jobNow : u.order.auto ? 'On post' : ({ escort: 'Escort', hold: 'Hold', move: 'Move' })[u.order.kind] ?? '');

// ======================= ROUND FLOW =======================
function clearUnits() {
  for (const u of units) clearTelegraph(u);
  for (const f of candleFx) scene.remove(f.g); candleFx.length = 0; sweepPlays.length = 0;
  for (const u of units) { scene.remove(u.g); u.tag.remove(); u.g.traverse((o) => { if (o.material && !Array.isArray(o.material) && o.material !== shadowMat) o.material.dispose?.(); }); }
  units = [];
}
function startRound(spec) {
  clearUnits(); memory[0].clear(); memory[1].clear(); decisive = ''; roundPlays = []; $('#play') && ($('#play').hidden = true); pendingSwitch = null; roundT = 0;
  // scored runs: every roll this round comes from the event seed, so everyone faces the same Bot 1 choices
  if (contest) rand = seededRng(`${contest.seed}:${spec.n}`);
  if (spec.n === 1) resetMatchStats();
  round = newRound(spec);
  units = [0, 1].flatMap((side) => teams[side].map((card, i) => makeUnit(card, side, i)));
  for (const u of units) {
    const spots = SPAWN[u.side === round.attack ? 'attack' : 'defend']; const [x, z] = spots[u.i];
    u.pos.set(x, 0, z); u.aim.set(u.side === round.attack ? 1 : -1, 0, 0);
    // defending, your coins start on their role posts (auto); any order you give replaces that
    u.order = { kind: u.side === 0 ? (u.side === round.attack ? 'escort' : 'hold') : 'hold', point: u.side === 0 && u.side !== round.attack ? u.pos.clone() : null, auto: u.side === 0 && u.side !== round.attack };
  }
  // the bag starts with the attackers' Runner when there is one (your first Runner; Bot 1's fastest coin), else your first pick
  const attackers = units.filter((u) => u.side === round.attack);
  const carrier = round.attack === 0 ? attackers.find((u) => u.role.key === 'Runner') ?? attackers[0] : [...attackers].sort((a, b) => b.role.speed - a.role.speed)[0];
  bag = { state: 'carried', carrier, pos: carrier.pos.clone(), droppedAt: 0, handTo: null };
  bot.site = rand() < .5 ? 'A' : 'B'; bot.switched = false; bot.think = 0;
  setViewBasis(round.attack === 0 ? 1 : -1);
  const lead = round.attack === 0 && !contest && carrier.role.key === 'Runner'
    ? attackers.find((u) => u.role.key === 'Entry' || u.role.key === 'Brawler') : null;
  const openingCoin = round.attack === 0 ? lead ?? carrier : units.find((u) => u.side === 0 && u.i === 0);
  camInit = false; me = null; setControlled(openingCoin, false);
  buildRoster(); paintUI(); $('#feed').replaceChildren();
  if (practice) feed(`Practice · Bot 1 plays ${names.opponent}'s five. Not shared, not scored.`, 'key');
  if (contest) feed(`Scored run ${contest.n} of ${contest.of} · same lineups and Bot 1 for everyone`, 'key');
  const sideText = round.attack === 0 ? 'You attack · plant the bag' : 'You defend · stop the plant';
  $('#round-label').textContent = (round.deciding ? 'Deciding round' : `Round ${round.n}`) + (practice ? ' · Practice' : contest ? ` · Scored run ${contest.n}/${contest.of}` : ''); $('#round-side').textContent = sideText;
  $('#clock').textContent = fmt(round.clock);
  banner(round.deciding ? 'Deciding round' : `Round ${round.n}`, round.attack === 0 ? 'You attack' : 'You defend', lead ? 'Lead the push. ' + T(carrier) + ' has the bag.' : spec.explain, '3');
  paused = false;
  incoming.length = 0; setPreview(null); moveArmed = false;
  // prompts show once per side: attack (move, fire, objective) and then defend (only the objective is new)
  const seen = (s) => localStorage.getItem(`bb:coach:${s}`) === 'done';
  coach.on = !seen(round.attack === 0 ? 'attack' : 'defend'); coach.obj = false; coach.t = 0; coach.hideAt = 0;
  if (seen('attack') || seen('defend')) { coach.moved = 99; coach.fired = true; coach.candle = true; }
  paintCoach();
}
function setControlled(u, announce = true) {
  if (!u || !u.alive) return;
  if (me) {
    me.chevron.visible = false; me.tag.classList.remove('me');
    if (me.alive && me.side === 0) {
      const others = living(0).filter((x) => x !== me && x !== u), kinds = new Set(others.map((x) => x.order.kind)), kind = kinds.size === 1 ? [...kinds][0] : 'hold';
      me.order = others.length && others.every((x) => x.order.auto) ? { kind: 'hold', point: me.pos.clone(), auto: true } : kind === 'escort' ? { kind, point: null } : kind === 'move' && others[0].order.point ? { kind, point: coverNear(slot(others[0].order.point, others.length, others.length + 1, 1.8), null) } : { kind: 'hold', point: me.pos.clone() };
      me.path = []; me.goal = me.order.point ?? me.pos.clone();
    }
  }
  if (bag) bag.handTo = null;
  me = u; me.chevron.visible = true; me.tag.classList.add('me'); me.path = []; me.acting = null;
  if (announce) feed(`Now controlling ${T(u)} · ${u.role.label}`, 'mine');
  // repaint every label now, not on the next HUD tick, so the bag line, Escort, Pass and the roster never disagree for a frame
  if (round) paintHud(); else paintUI();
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
  else if (rule === 'bring') { bag.handTo = u; c.path = []; c.acting = null; allyAt = 0; feed(`${T(c)} is bringing you the bag · ${Math.round(c.pos.distanceTo(u.pos))} m away`, 'mine key'); }
  paintHud();
}

// per-coin totals across the match: units are rebuilt every round, the cards stay
let mstats = new Map();
const pageId = Math.random().toString(36).slice(2, 8);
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
function saveHistory(mvp) {
  const id = contest ? `run:${contest.runId}` : `${roomId}:${pageId}:${matchNo}`;
  let list = []; try { list = JSON.parse(localStorage.getItem('bb:history') || '[]'); } catch {}
  list = (Array.isArray(list) ? list : []).filter((x) => x?.id !== id);
  list.unshift({ id, at: Date.now(), kind: contest ? 'scored' : practice ? 'practice' : 'solo', won: match.winner === 0, score: [...match.score],
    squad: teams[0].map((c) => ({ t: c.ticker, art: c.art || null, mint: c.live?.mint ?? null })), mvp: { t: mvp.m?.card.ticker ?? null, art: mvp.m?.card.art ?? null, line: mvp.line }, plays: match.rounds.reduce((n, r) => n + (r.plays?.length ?? 0), 0),
    rounds: match.rounds.map((r) => ({ n: r.n, a: r.attack, w: r.winner, why: r.why })), you: { ...you } });
  localStorage.setItem('bb:history', JSON.stringify(list.slice(0, 20)));
}
function endRound() {
  paused = true; input.act = false; input.fire = input.mouseFire = input.tapFire = false;
  const survivors = [living(0).length, living(1).length];
  recordRound(match, round, survivors);
  addRoundStats();
  const won = round.winner === 0;
  sfx(won ? 'win' : 'lose');
  const last = match.rounds.at(-1); last.play = decisive; last.summary = playSummary();
  Object.assign(last, { site: round.site, planter: round.planter, planterSide: round.planterSide, defuser: round.defuser, defuserSide: round.defuserSide, clockLeft: Math.max(0, round.clock), duration: +roundT.toFixed(1) });
  setPreview(null); moveArmed = false; incoming.length = 0;
  if (match.rounds.length >= 2) { localStorage.setItem('bb:coach:attack', 'done'); localStorage.setItem('bb:coach:defend', 'done'); }
  const next = nextRound(match);
  $('#result-kicker').textContent = (contest ? `Scored run ${contest.n} of ${contest.of} · ` : practice ? 'Practice · ' : '') + (match.over ? 'Match over' : round.deciding ? 'Deciding round' : `Round ${round.n} result`);
  $('#result-title').textContent = match.over ? (match.winner === 0 ? 'You win Bag Breach' : 'Bot 1 wins Bag Breach') : (won ? `You take round ${round.n}` : `Bot 1 takes round ${round.n}`);
  $('#result-score').innerHTML = `<span>You</span> <b>${match.score[0]}</b><i>–</i><b>${match.score[1]}</b> <span>Bot 1</span>`;
  $('#result-why').textContent = round.why;
  $('#result-play').textContent = last.summary || (decisive ? `${match.over ? 'Deciding play' : 'Key play'}: ${decisive}` : '');
  last.plays = roundPlays.slice();
  const shown = match.over ? match.rounds.flatMap((r) => r.plays ?? []) : last.plays;
  $('#result-plays').hidden = !shown.length;
  $('#result-plays').innerHTML = shown.length ? `<h3>${match.over ? 'Plays that counted' : 'Plays this round'}</h3><ol>${shown.slice(-8).map((p) => `<li><b>${esc(p.title)}</b> <span>${esc(p.text)}</span>${match.over ? ` <small>R${p.n}</small>` : ''}</li>`).join('')}</ol>` : '';
  $('#result-rounds').innerHTML = match.rounds.map((r) => `<li class="${r.winner === 0 ? 'won' : 'lost'}"><b>${r.deciding ? 'Deciding round' : `Round ${r.n}`}</b> · ${r.attack === 0 ? 'you attacked' : 'you defended'} · ${r.winner === 0 ? 'won' : 'lost'} · ${esc(r.why)} <small>${r.survivors[0]} of yours and ${r.survivors[1]} of Bot 1's left standing</small></li>`).join('');
  document.querySelectorAll('#result [data-temp]').forEach((x) => x.remove());
  const mvpBox = $('#result-mvp'), table = $('#result-table');
  mvpBox.hidden = table.hidden = !match.over; $('#result-contest').hidden = true;
  if (match.over) {
    const mvp = coinOfMatch();
    mvpBox.innerHTML = `${mvp.m ? `<button type="button" class="mvp-art" id="mvp-art" aria-label="Coin of the match: $${esc(mvp.m.card.ticker)}">${mvp.m.card.art ? `<img src="${esc(mvp.m.card.art)}" alt="">` : '<span class="art"></span>'}</button>` : ''}<div><small>Coin of the match</small><b>${esc(mvp.line)}</b><span>${esc(mvp.why)}</span></div>`;
    let taps = 0; $('#mvp-art')?.addEventListener('click', (e) => { if (++taps === 5) { e.currentTarget.classList.add('spin'); e.currentTarget.title = 'gm'; } });
    const ours = [...mstats.values()].filter((m) => m.side === 0).sort((x, y) => y.plays.length - x.plays.length || y.kills - x.kills || y.dmg - x.dmg);
    table.querySelector('tbody').innerHTML = ours.map((m) => `<tr class="${mvp.m === m ? 'mvp' : ''}"><th scope="row">${m.card.art ? `<img src="${esc(m.card.art)}" alt="">` : '<span class="art"></span>'}<span><b>$${esc(m.card.ticker)}</b><small>${esc(m.role.label)}</small></span></th><td>${m.kills}</td><td>${Math.round(m.dmg)}</td><td>${[m.plants ? `${m.plants} plant${m.plants > 1 ? 's' : ''}` : '', m.defuses ? `${m.defuses} defuse${m.defuses > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ') || '–'}</td><td>${m.plays.length || '–'}</td></tr>`).join('')
      + `<tr class="you-row"><th scope="row" colspan="5">You, in control: ${you.hits} of ${you.shots} attacks hit · ${you.kills} takedown${you.kills === 1 ? '' : 's'} · ${Math.round(you.dmg)} damage${you.plants ? ` · ${you.plants} plant${you.plants > 1 ? 's' : ''}` : ''}${you.defuses ? ` · ${you.defuses} defuse${you.defuses > 1 ? 's' : ''}` : ''}</th></tr>`;
    saveHistory(mvp);
  }
  const actions = $('#result-actions'); actions.replaceChildren();
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = `btn ${cls}`; b.textContent = label; b.onclick = fn; actions.append(b); return b; };
  if (next) {
    const p = document.createElement('p'); p.className = 'muted'; p.textContent = next.explain; $('#result-rounds').after(p); p.dataset.temp = '1';
    btn(contest ? 'Leave run' : 'Back to Lineup', '', () => askLeave(true));
    btn(next.deciding ? 'Play deciding round' : `Start round ${next.n}`, 'primary', () => { closeDialog($('#result')); startRound(next); }).focus();
  } else if (contest) {
    submitRun();
  } else {
    btn('Match history', '', () => openHistory());
    btn('Back to Lineup', '', () => leave());
    btn('Draft Again', '', () => draftAgain());
    btn('Rematch', 'primary', () => { closeDialog($('#result')); match = newMatch(); matchNo++; resetMatchStats(); score(); startRound(nextRound(match)); }).focus();
  }
  score();
  openDialog($('#result'));
}
/** Scored runs: send the round results; the server scores them and answers with the provisional rank. */
async function submitRun() {
  const box = $('#result-contest'), actions = $('#result-actions');
  box.hidden = false; box.className = 'result-contest'; box.innerHTML = '<b>Sending your result…</b>';
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = `btn ${cls}`; b.textContent = label; b.onclick = fn; actions.append(b); return b; };
  const report = { winner: match.winner, rounds: match.rounds.map(({ n, attack, deciding, winner, why, survivors, clockLeft, duration }) => ({ n, attack, deciding, winner, why, survivors, clockLeft, duration })) };
  actions.replaceChildren();
  try {
    const r = await fetch(`/api/contest/runs/${encodeURIComponent(contest.runId)}/finish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: contest.token, report }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.message || 'The server did not take the result.'), { code: j.error });
    const sc = j.run.score, me = j.view.me;
    box.innerHTML = `<p><b>Scored run ${contest.n} of ${contest.of}: ${sc.win ? 'win' : 'loss'}, ${sc.points} points</b>${j.run.state === 'flagged' ? ' · flagged for organizer review' : j.run.state === 'void' ? ' · not accepted (scored as a loss)' : ''}</p>
      <p class="rank">Provisional rank <b>#${me.rank ?? '–'}</b> of ${j.view.entrants} · ${me.wins} win${me.wins === 1 ? '' : 's'} · ${me.points} points · ${me.left} scored run${me.left === 1 ? '' : 's'} left</p>
      ${j.view.verification === 'simulated' ? '<p class="sim">Practice event · no live prizes. Results come from this browser and are not verified on the server yet.</p>' : ''}`;
    contest.left = me.left;
    btn('Leaderboard', '', () => { location.href = '/leaderboard.html'; });
    if (me.left > 0 && j.view.status === 'live') btn(`Next scored run · ${me.left} left`, 'primary', () => nextScoredRun()).focus();
    else btn('Back to Home', 'primary', () => { location.href = '/'; }).focus();
  } catch (e) {
    box.classList.add('bad'); box.innerHTML = `<p><b>${esc(e.message)}</b></p><p class="sim">${e.code === 'run_closed' || e.code === 'already_scored' ? 'Nothing more to send for this run.' : 'Try again. If it never goes through, the run expires and counts as a loss.'}</p>`;
    if (e.code !== 'run_closed' && e.code !== 'already_scored') btn('Try again', 'primary', () => submitRun());
    btn('Leaderboard', '', () => { location.href = '/leaderboard.html'; });
  }
}
async function nextScoredRun() {
  try {
    const r = await fetch('/api/contest/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: contest.token }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.message);
    location.href = `/breach.html?run=${encodeURIComponent(j.runId)}`;
  } catch (e) { const box = $('#result-contest'); box.hidden = false; box.insertAdjacentHTML('beforeend', `<p class="sim">${esc(e.message)}</p>`); }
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
  paintHud();
}
function pickBag(u) {
  const lost = bag.state === 'dropped' ? now - bag.droppedAt : null;
  bag.state = 'carried'; bag.carrier = u; u.bag.visible = true;
  feed(`${T(u)} picked up the bag`, u.side === 0 ? 'mine key' : 'theirs key'); sfx('bag');
  // a recovery counts as a play when it was contested (a defender in sight of the bag) or the Runner went and got it,
  // not when the bag simply fell at a teammate's feet
  if (u.side === 0 && lost !== null && bag.dropper?.side === 0 && round.attack === 0) {
    const contested = enemiesOf(u).some((e) => e.pos.distanceTo(u.pos) < 12 && sees(e.pos, u.pos)), ran = u.job === 'runner' && (bag.dropper.pos.distanceTo(u.pos) < 12) && lost > .6;
    if ((contested || ran) && !u.stats.plays.some((p) => p.title === 'Recovered the bag')) credit(u, 'Recovered the bag', `${T(u)} got the bag back ${lost.toFixed(1)} s after it dropped${contested ? ' with Bot 1 in sight' : ''}`);
  }
  paintHud();
}

// ======================= COMBAT =======================
// Shot feedback: a solid tracer (thicker when it lands), a muzzle flash, and an impact that says what happened:
// a burst on a hit, a dust puff on a miss, a chip off cover or a wall when the shot was blocked.
const tracers = []; const sparks = [];
const tracerGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true); tracerGeo.rotateX(Math.PI / 2);
const sphereGeo = new THREE.SphereGeometry(1, 10, 8);
const SHOT_COL = { 0: 0x1fa35a, 1: 0xe0782a, atMe: 0xff3b2f };
function tracer(a, b, color, thick) {
  const p = a.clone().setY(1.05), q = b.clone().setY(1.0), len = p.distanceTo(q); if (len < .05) return;
  const m = new THREE.Mesh(tracerGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .95, depthWrite: false }));
  m.position.copy(p).lerp(q, .5); m.lookAt(q); m.scale.set(thick, thick, len); scene.add(m); tracers.push({ line: m, t: .14, t0: .14 });
}
function spark(at, color, size = .16, life = .22, y = 1) {
  const m = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false }));
  m.position.copy(at).setY(y); m.scale.setScalar(size); scene.add(m); sparks.push({ m, t: life, t0: life, size });
}
function floatText(at, text, cls) {
  if (!round) return;
  const v = at.clone().setY(2.2).project(camera); if (v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) return;
  const el = document.createElement('span'); el.className = `bb-float ${cls}`; el.textContent = text;
  el.style.left = `${(v.x * .5 + .5) * canvas.clientWidth + (Math.random() - .5) * 18}px`; el.style.top = `${(-v.y * .5 + .5) * canvas.clientHeight}px`;
  $('#labels').append(el); setTimeout(() => el.remove(), 850);
}
// incoming fire on the coin you control: edge flash on a hit and arrows pointing at the shooter
const incoming = [];
function underFire(from, hit) {
  const prev = incoming.find((x) => x.from.distanceTo(from) < 1.5);
  if (prev) { prev.t = 1.4; prev.from.copy(from); } else incoming.push({ from: from.clone(), t: 1.4 });
  if (hit) { const h = $('#hurt'); h.classList.add('on'); setTimeout(() => h.classList.remove('on'), 110); }
}
/** First point where a shot from a to b would meet a box from `list`, or null. */
function firstBlock(a, b, list) {
  let best = null;
  for (const box of list) { const t = segT(a.x, a.z, b.x, b.z, box); if (t >= 0 && (best === null || t < best)) best = t; }
  return best === null ? null : a.clone().lerp(b, best);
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
    const s = ang * 6 + d * .15 - (markedBy(e, u.side) ? 2 : 0); if (s < bestScore) { bestScore = s; best = e; }
  }
  return best;
}
const shotStats = [{ shots: 0, aimed: 0, hits: 0, dmg: 0 }, { shots: 0, aimed: 0, hits: 0, dmg: 0 }];
function shoot(u, target, aimDir) {
  u.cd = u.role.fireEvery; shotStats[u.side].shots++; if (target) shotStats[u.side].aimed++;
  if (u === me) { sfx('fire'); coach.fired = true; }
  if (!reduced || u === me) spark(u.pos.clone().addScaledVector(aimDir, .6), 0xfff1c9, .13, .07, 1.05);
  const col = target === me ? SHOT_COL.atMe : SHOT_COL[u.side];
  if (!target) {
    // fired at nothing: the shot stops on the first wall
    const far = u.pos.clone().addScaledVector(aimDir, u.role.range), wall = firstBlock(u.pos, far, TALLS);
    tracer(u.pos, wall ?? far, col, .03);
    if (wall) { spark(wall, 0xb8b9ad, .1, .25); if (u === me) { floatText(wall, 'Wall', 'blocked'); attackWhy('Blocked by a wall'); } }
    else if (u === me) { const far = enemiesOf(me).filter((e) => now - e.seenAt < .35).sort((a, b) => a.pos.distanceTo(me.pos) - b.pos.distanceTo(me.pos))[0]; attackWhy(far ? `Out of range · ${T(far)} is ${Math.round(far.pos.distanceTo(me.pos))} m, you reach ${me.role.range} m` : 'No enemy in sight'); }
    return;
  }
  const d = u.pos.distanceTo(target.pos), pace = Math.min(1, u.vel.length() / u.role.speed);
  let acc = .9 - (d / u.role.range) * .3 - u.role.spread - pace * ((u.role.movingSpread ?? u.role.spread * 1.5) - u.role.spread + .12);
  const covered = inCover(target.pos, u.pos);
  if (covered) acc -= .22;
  const hit = rand() < Math.max(.12, acc);
  if (target === me) underFire(u.pos, hit);
  if (!hit) {
    // a miss on a coin behind cover reads as the cover taking the shot
    const block = covered ? firstBlock(u.pos, target.pos, WAISTS) : null;
    const end = block ?? target.pos.clone().add(new THREE.Vector3((rand() - .5) * 1.6, 0, (rand() - .5) * 1.6));
    tracer(u.pos, end, col, .03);
    if (block) { spark(block, 0xe6ba87, .14, .3, .9); if (u === me || target === me) floatText(block, 'Cover', 'blocked'); if (u === me) attackWhy(`${target.card.ticker} is behind cover`); }
    else if (u === me) attackWhy('Missed');
    else spark(end, 0x8b8f86, .12, .3, .15);
    return;
  }
  tracer(u.pos, target.pos, col, .055);
  let dmg = u.role.damage;
  if (u.role.opener && u.focus !== target) dmg *= u.role.opener;
  if (u.role.closeBonus && d < 5) dmg *= u.role.closeBonus;
  if (target.role.holdArmor && target.vel.length() < .3) dmg *= target.role.holdArmor;
  u.focus = target; shotStats[u.side].hits++; shotStats[u.side].dmg += dmg;
  if (u === me) { you.hits++; learned('attack'); attackWhy(''); }
  if (!reduced) target.punch = .16;
  damage(target, dmg, u);
}
function damage(t, dmg, by) {
  if (!t.alive) return;
  by.stats.dmg += Math.min(dmg, t.hp); by.stats.where = areaName(by.pos); if (by === me) you.dmg += Math.min(dmg, t.hp);
  t.hp -= dmg; t.flash = .12; t.lastHitBy = by;
  if (!reduced) t.pos.addScaledVector(t.pos.clone().sub(by.pos).setY(0).normalize(), .12); collide(t.pos);
  spark(t.pos, t === me ? 0xff6a4d : t.side === 0 ? 0xffd0a0 : 0xd8ffe4, .22, .26); if (t === me || by === me) sfx('hit');
  if (t === me || by === me) floatText(t.pos, `-${Math.round(dmg)}`, t === me ? 'hurt' : 'mine');
  // being hit interrupts a plant or defuse
  if (t.acting) { feed(`${T(t)} was hit · ${t.acting === 'plant' ? 'plant' : 'defuse'} interrupted`, 'key'); sfx('interrupt'); t.acting = null; t.actBlock = .5; }
  if (t.hp <= 0) eliminate(t, by);
}
function eliminate(t, by) {
  const carried = bag.carrier;
  t.alive = false; t.hp = 0; t.path = []; t.acting = null; by.stats.kills++;
  cancelCandle(t.candle, t.loadout); clearTelegraph(t);
  t.bodyMat.color.setHex(COL.out); t.coinGroup.position.y = .12; t.coinGroup.rotation.set(-Math.PI / 2, 0, 0); t.body.visible = false; t.facing.visible = false; t.base.material.opacity = .25; t.chevron.visible = false;
  t.tag.classList.add('out');
  sfx('out'); if (!reduced) ping(t.pos, t.side === 0 ? COL.sand : 0xff3b4d);
  if (by === me) { you.kills++; knockout('Takedown', `${T(t)} is out`); sfx('ko'); } // a play read below replaces this callout
  else if (t === me) knockout('You were taken out', `${T(by)} got ${T(t)}`, 'down');
  const lastOne = living(t.side).length === 0;
  decisive = `${T(by)} took out ${T(t)}${lastOne ? `, the last ${t.side === round.attack ? 'attacker' : 'defender'}` : ''}.`;
  feed(by === me ? `You took out ${T(t)} with ${T(by)}` : `${T(by)} took out ${T(t)}`, by === me ? 'mine key' : by.side === 0 ? 'mine' : 'theirs');
  readTakedown(t, by, carried);
  if (bag.carrier === t) dropBag(t, `${T(t)} went down`);
  if (t === me) {
    const next = living(0).sort((a, b) => a.pos.distanceTo(t.pos) - b.pos.distanceTo(t.pos))[0];
    if (next) pendingSwitch = { at: now + .55, from: t, next };
  }
}

// ======================= RED CANDLES =======================
// Each coin's tier attack (public/tiers.js, rules in public/candles.js). Crimson candle bodies, never the mint/sand
// side colours or the coral incoming-fire cue, so a candle always reads as "tier attack", not "whose side".
const CANDLE = 0xd11f3a;
const candleFx = [];
const candleBody = new THREE.BoxGeometry(.22, 1, .22), candleWick = new THREE.CylinderGeometry(.025, .025, .5, 6);
function dropCandle(at, height = 1.6, life = .55) {
  if (reduced) { spark(at, CANDLE, .3, .35, .4); return; }
  const g = new THREE.Group(), mat = new THREE.MeshBasicMaterial({ color: CANDLE, transparent: true, depthWrite: false });
  const b = new THREE.Mesh(candleBody, mat); b.scale.y = height; b.position.y = height / 2; const w = new THREE.Mesh(candleWick, mat); w.position.y = height + .25; w.scale.y = 1 + height * .4;
  g.add(b, w); g.position.copy(at).setY(5); scene.add(g); candleFx.push({ g, mat, t: life, t0: life });
}
function telegraphMesh(r) {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.RingGeometry(r - .18, r, 56), new THREE.MeshBasicMaterial({ color: CANDLE, side: THREE.DoubleSide, transparent: true, opacity: .9, depthWrite: false }));
  const fill = new THREE.Mesh(new THREE.CircleGeometry(r, 56), new THREE.MeshBasicMaterial({ color: CANDLE, side: THREE.DoubleSide, transparent: true, opacity: .16, depthWrite: false }));
  ring.rotation.x = fill.rotation.x = -Math.PI / 2; ring.position.y = .07; fill.position.y = .06; g.add(fill, ring); g.userData.fill = fill; return g;
}
function clearTelegraph(u) { if (!u.telegraph) return; scene.remove(u.telegraph); u.telegraph.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); u.telegraph = null; }
const markedBy = (e, side) => e.alive && e.markSide === side && e.markedUntil > now;
/** Where your candle goes: the enemy nearest your aim (mouse) or the nearest in sight (touch), else straight ahead. */
function candlePoint() {
  const L = me.loadout, dir = touchUI || !input.aimValid ? null : input.aim.clone().sub(me.pos).setY(0).normalize();
  let best = null, sc = Infinity;
  for (const e of enemiesOf(me)) {
    const to = e.pos.clone().sub(me.pos), d = to.length(); if (d > L.range + 1 || !sees(me.pos, e.pos) || now - e.seenAt > .5) continue;
    const ang = dir ? to.normalize().angleTo(dir) : 0; if (ang > (dir ? .45 : Math.PI)) continue;
    const v = ang * 6 + d * .15; if (v < sc) { sc = v; best = e; }
  }
  if (best) return best.pos.clone();
  if (!touchUI && input.aimValid && L.kind === 'sweep') return input.aim.clone();
  return me.pos.clone().addScaledVector(me.aim, Math.min(8, L.range));
}
/** Start this coin's candle at a ground point. Returns false if it is not ready. */
let qaNoCandles = false;
function castCandle(u, point) {
  if (!u.alive || u.acting || qaNoCandles) return false;
  const L = u.loadout, aim = clampAim(u.pos, point, L.range), ev = startCandle(u.candle, L, aim);
  if (!ev.length) return false;
  u.candleAim = new THREE.Vector3(aim.x, 0, aim.z); u.aim.copy(u.candleAim.clone().sub(u.pos).setY(0).normalize());
  if (u === me) coach.candle = true;
  if (L.kind === 'sweep') {
    u.telegraph = telegraphMesh(L.radius); u.telegraph.position.copy(u.candleAim); scene.add(u.telegraph); u.telegraphAt = now;
    if (u.side === 0 || now - u.seenAt < 1) feed(`${T(u)} winds up a Red Sweep`, u.side === 0 ? 'mine' : 'theirs key');
    if (u === me || u.side === 1) sfx('windup');
  }
  if (ev.includes('fire')) candleFire(u);
  return true;
}
function candleFire(u) {
  const L = u.loadout, dir = u.candleAim.clone().sub(u.pos).setY(0); if (dir.lengthSq() < .01) dir.copy(u.aim); dir.normalize();
  if (u === me || u.side === 0) sfx('candle');
  if (L.kind === 'sweep') {
    clearTelegraph(u);
    const c = u.candleAim; let hits = 0;
    for (let k = 0; k < 5; k++) { const a = k / 5 * Math.PI * 2; dropCandle(c.clone().add(new THREE.Vector3(Math.cos(a) * L.radius * .55, 0, Math.sin(a) * L.radius * .55)), 1.2, .5); }
    dropCandle(c, 2.4, .7); ping(c, CANDLE);
    for (const e of enemiesOf(u)) {
      const d = e.pos.distanceTo(c), dmg = sweepDamage(L, d);
      if (!dmg || !sees(c, e.pos)) continue; // walls stop a sweep; waist cover does not
      hits++; damage(e, dmg, u);
    }
    u.stats.candleHits += hits;
    if (hits >= 2 || (hits && u.side === 0)) feed(`${T(u)}'s Red Sweep caught ${hits}`, u.side === 0 ? 'mine key' : 'theirs key');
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
  tracer(u.pos, end, CANDLE, L.kind === 'wick' ? .05 : .075);
  const covered = target && inCover(target.pos, u.pos);
  const lands = target && rand() < (L.kind === 'wick' ? (covered ? .5 : 1) : (covered ? .6 : .88));
  if (!lands) { if (covered) { const b = firstBlock(u.pos, target.pos, WAISTS); if (b) spark(b, 0xe6ba87, .14, .3, .9); } else spark(end, 0x8b8f86, .12, .3, .15); return; }
  dropCandle(target.pos, L.kind === 'wick' ? 1 : .8, .4);
  let dmg = L.damage; if (target.role.holdArmor && target.vel.length() < .3) dmg *= target.role.holdArmor;
  u.stats.candleHits++;
  if (L.kind === 'wick') {
    target.markedUntil = now + L.mark; target.markSide = u.side; memory[u.side].set(target, { pos: target.pos.clone(), t: now });
    if (u.side === 0) { target.seenAt = now; if (u === me) feed(`${T(target)} is marked · your squad focuses it`, 'mine'); }
  }
  damage(target, dmg, u);
}
/** A Red Sweep ring this coin stands in, if any (the enemy's, mid-windup). */
function sweepThreat(u) {
  for (const e of units) if (e.side !== u.side && e.telegraph && e.candle.phase === 'windup' && u.pos.distanceTo(e.candleAim) < e.loadout.radius + .5) return e;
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
    if (u.telegraph) {
      if (u.candle.phase !== 'windup') clearTelegraph(u);
      else { const p = 1 - u.candle.t / u.loadout.windup; u.telegraph.userData.fill.material.opacity = .12 + p * .3; u.telegraph.userData.fill.scale.setScalar(Math.max(.05, p)); }
    }
  }
}
const sweepPlays = [];
/** Where a coin is, in the words the HUD and the play summary use. */
function areaName(p) {
  const site = Object.keys(SITES).find((k) => p.distanceTo(SITES[k]) < SITE_R + 2.5);
  if (site) return `Site ${site}`;
  if (p.x < -15) return round?.attack === 0 ? 'the attack spawn' : 'their spawn';
  if (p.z < -8) return 'A Long'; if (p.z > 8) return 'B Long';
  return 'Mid';
}

// ======================= MOVEMENT =======================
let now = 0;
function steer(u, dir, dt, speedScale = 1) {
  speedScale *= candleSpeed(u.candle, u.loadout);
  const max = u.role.speed * speedScale * (bag.carrier === u ? .9 : 1) * (u.acting ? 0 : 1);
  const want = dir.lengthSq() > 1e-4 ? dir.clone().setY(0).normalize().multiplyScalar(max * Math.min(1, dir.length())) : new THREE.Vector3();
  const accel = want.lengthSq() > u.vel.lengthSq() ? 34 : 26;
  u.vel.lerp(want, 1 - Math.exp(-accel * dt / Math.max(1, max)));
  u.pos.addScaledVector(u.vel, dt); collide(u.pos);
}
function followPath(u, dt, speedScale = 1) {
  if (!u.goal) { steer(u, new THREE.Vector3(), dt); return; }
  if (!u.pathGoal || u.pathGoal.distanceTo(u.goal) > .6 || (u.repath -= dt) <= 0) { u.path = findPath(u.pos, u.goal); u.pathGoal = u.goal.clone(); u.repath = .9 + rand() * .4; }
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
  for (const e of units) if (markedBy(e, 0) || markedBy(e, 1)) { memory[e.markSide].set(e, { pos: e.pos.clone(), t: now }); if (e.markSide === 0) e.seenAt = now; }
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
// ======================= ROLE JOBS =======================
// What a drafted role does on its own while its coin is on Escort (attack) or on its post (defence). The first coin of
// each role takes the job; a second coin of the same role escorts like any other. Move and Hold orders always win.
//   Runner: recovers a dropped bag and runs the bag to the site.   Anchor: holds the site entrance once the bag is there.
//   Entry / Brawler: walks point and takes the close fight.        Marksman: hangs back and covers the long lane.
const JOB_OF = { Runner: 'runner', Entry: 'point', Brawler: 'point', Anchor: 'anchor', Marksman: 'marksman' };
function assignJobs() {
  const taken = new Set();
  for (const u of units) if (u.side === 0) u.job = null;
  for (const u of living(0).sort((a, b) => a.i - b.i)) {
    const j = JOB_OF[u.role.key];
    if (u === me || !j || taken.has(j)) continue;
    taken.add(j); u.job = j;
  }
}
const v3 = (x, z) => new THREE.Vector3(x, 0, z);
// each site's two ways in (the long-lane door and the mid door), where an Anchor stands to hold each one, and the
// Marksman's long post that covers the other
const DOORS = { A: { lane: v3(10.5, -15.6), mid: v3(12.6, -5) }, B: { lane: v3(10.5, 15.6), mid: v3(12.6, 5) } };
const HOLDS = { A: { lane: v3(13.6, -15.4), mid: v3(14.6, -8.6) }, B: { lane: v3(13.6, 15.4), mid: v3(14.6, 8.6) } };
const LONG_POST = { A: { lane: v3(19.2, -15.6), mid: v3(20.6, -6.8) }, B: { lane: v3(19.2, 15.6), mid: v3(20.6, 6.8) } };
const DOOR_WORD = { lane: 'long', mid: 'mid' };
const otherDoor = (d) => (d === 'lane' ? 'mid' : 'lane');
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
  for (const r of [.6, 1.2, 1.8, 2.6]) for (let a = 0; a < 8; a++) { const p = ideal.clone().add(v3(Math.cos(a * Math.PI / 4) * r, Math.sin(a * Math.PI / 4) * r)); if (ok(p)) return p; }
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
    if (foe) { const to = foe.pos.clone().sub(u.pos).setY(0); u.goal = foe.pos.clone().addScaledVector(to.normalize(), -2.2); u.jobNow = `Taking the fight`; u.jobLag = 99; return true; }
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
  if (qaOldEscort) { const k = living(0).filter((x) => x !== anchor).indexOf(u), s = slot(anchor.pos, k, 4, 2.3); if (!u.goal || u.goal.distanceTo(s) > 1.3) u.goal = open(...toCell(s.x, s.z)) ? s : anchor.pos.clone(); return; }
  if (squadAttacks && !qaNoRoles && u.job) {
    const prev = u.goal; if (attackJob(u, anchor)) { if (prev && prev.distanceTo(u.goal) < .8) u.goal = prev; return; }
  }
  const s = escortSlot(u, anchor);
  if (!u.goal || u.goal.distanceTo(s) > .8) u.goal = s;
}
// escort shape around the anchor, turned with its heading: two beside and a little ahead, two behind, a step ahead of where it is now
const ESCORT_SHAPE = [[-1.8, 1], [1.8, 1], [-1.3, -1.9], [1.3, -1.9]];
// while the carrier stands on a site, escorts step in front of it toward the threat, where they can see and trade,
// instead of trailing in the doorway
const SCREEN_SHAPE = [[-1.6, 1.5], [1.6, 1.5], [-2.6, .2], [2.6, .2]];
function escortSlot(u, anchor) {
  // only the coins actually escorting share the shape, so with a pair sent ahead the two escorts take the front slots
  const crew = living(0).filter((x) => x !== anchor && x !== me && x.order.kind === 'escort'), n = Math.max(0, crew.indexOf(u)), k = n % 4;
  const moving = anchor.vel.lengthSq() > .25, site = !qaNoScreen && !moving && bag.carrier === anchor && inSite(anchor.pos);
  let fwd = (moving ? anchor.vel : anchor.aim).clone().setY(0);
  if (site) {
    const foe = known(0, 3).filter(({ e }) => e.alive && e.pos.distanceTo(anchor.pos) < 14).sort((a, b) => a.pos.distanceTo(anchor.pos) - b.pos.distanceTo(anchor.pos))[0];
    const to = (foe ? foe.pos : SITES[nearestSite(anchor.pos)]).clone().sub(anchor.pos).setY(0);
    if (to.lengthSq() > .25) fwd = to;
  }
  fwd.normalize();
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x), [sx, sf] = (site ? SCREEN_SHAPE : ESCORT_SHAPE)[k];
  const ideal = anchor.pos.clone().addScaledVector(right, sx).addScaledVector(fwd, sf + (moving ? .5 : 0));
  // squeezed (a door, a wall): take the nearest open spot the anchor can reach in a straight line, a body apart from
  // the anchor and from the escorts placed before this one, so the squad files through instead of piling onto the bag
  const taken = crew.slice(0, n).map((x) => x.goal).filter(Boolean);
  const ok = (p) => open(...toCell(p.x, p.z)) && p.distanceTo(anchor.pos) > 1 && taken.every((g) => g.distanceTo(p) > 1.1) && walkable(anchor.pos, p);
  if (ok(ideal)) return ideal;
  for (const r of [.5, 1, 1.5, 2, 2.6]) for (let a = 0; a < 8; a++) {
    const p = ideal.clone().add(new THREE.Vector3(Math.cos(a * Math.PI / 4) * r, 0, Math.sin(a * Math.PI / 4) * r));
    if (ok(p)) return p;
  }
  return anchor.pos.clone().addScaledVector(fwd, -1.2 - k * .9);
}
/** Escorts that fall behind sprint to catch up and stop pausing to trade shots; returns the pace multiplier. */
let qaOldEscort = false, qaNoScreen = false, qaNoRoles = false; // QA only: the PR #9 escort (ring around the anchor, no catch-up), for side-by-side runs
function catchUp(u, pace) {
  if (qaOldEscort || u.side !== 0 || round.attack !== 0 || u.order.kind !== 'escort') return pace;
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

// ======================= PASSING THE BAG =======================
const PASS_R = BAG_HANDOFF_RANGE; // one reach for passing, taking and switching with the bag
/** The teammate a pass from the coin you control would reach: in reach and in sight, nearest your aim. */
function passTarget() {
  if (!me?.alive) return null;
  return living(0).filter((u) => u !== me && u.pos.distanceTo(me.pos) < PASS_R && sees(u.pos, me.pos))
    .map((u) => ({ u, s: u.pos.distanceTo(me.pos) + u.pos.clone().sub(me.pos).normalize().angleTo(me.aim) * 1.5 }))
    .sort((a, b) => a.s - b.s)[0]?.u ?? null;
}
function giveBag(from, to, verb) {
  from.bag.visible = false; from.acting = null;
  bag.state = 'carried'; bag.carrier = to; bag.handTo = null; to.bag.visible = true;
  tracer(from.pos, to.pos, 0xe6ba87, .07); spark(to.pos, 0xe6ba87, .3, .4, 1.2); ping(to.pos, COL.sand);
  feed(`${T(from)} ${verb} ${T(to)}${to === me ? ' · you have the bag' : ''}`, 'mine key'); sfx('bag');
  allyAt = 0; paintHud();
}
/** F / Pass bag. Carrying: hand it to the nearest teammate. Not carrying: take it from a teammate in reach, or call them over. */
function passAction() {
  if (!me?.alive || !round || round.attack !== 0 || round.phase !== 'live') return;
  if (bag.carrier === me) {
    const t = passTarget();
    if (t) { giveBag(me, t, 'passed the bag to'); bag.passedAt = now; } else feed(`No teammate within ${PASS_R} m to pass to`, 'mine');
    return;
  }
  const c = bag.carrier;
  if (c?.side !== 0) return;
  if (c.pos.distanceTo(me.pos) < PASS_R && sees(c.pos, me.pos)) giveBag(c, me, 'handed the bag to');
  else { bag.handTo = me; c.path = []; feed(`${T(c)} is bringing you the bag`, 'mine'); allyAt = 0; }
}
function passLabel() {
  if (!me?.alive || !round || round.attack !== 0 || round.phase !== 'live') return '';
  if (bag.carrier === me) { const t = passTarget(); return t ? `Pass bag to $${t.card.ticker}` : ''; }
  const c = bag.carrier; if (c?.side !== 0) return '';
  return c.pos.distanceTo(me.pos) < PASS_R && sees(c.pos, me.pos) ? `Take bag from $${c.card.ticker}` : bag.handTo === me ? `$${c.card.ticker} is coming` : `Call for the bag`;
}

// ======================= FIRST-ROUND PROMPTS =======================
// Three short prompts (move, fire, objective) instead of the controls wall. They tick off as you do each one;
// the full controls stay under ? / H.
const coach = { on: false, moved: 0, fired: false, obj: false, t: 0, hideAt: 0 };
function coachSteps() {
  const atk = round.attack === 0;
  return [
    ['move', 'Move', touchUI ? 'Drag the left stick' : 'W A S D', coach.moved > 2.5],
    ['candle', 'Candle', `${touchUI ? 'Tap Candle' : 'Press Q'} · ${me.loadout.name}: ${TIERS[me.loadout.tier].short.toLowerCase()}`, !!coach.candle],
    ['obj', 'Objective', atk ? 'Take the bag to Site A or B · follow the painted arrows' : 'Hold Sites A and B · stop the plant', coach.obj],
  ];
}
function paintCoach() {
  const el = $('#coach');
  if (coach.on && round.phase !== 'prep') {
    const steps = coachSteps();
    if (steps.every((s) => s[3])) { coach.hideAt ||= now + 1.6; if (now > coach.hideAt) { coach.on = false; localStorage.setItem(`bb:coach:${round.attack === 0 ? 'attack' : 'defend'}`, 'done'); } }
    // one hint at a time: the first step not yet done (the last one stays a moment after it ticks)
    const cur = steps.find((x) => !x[3]) ?? steps.at(-1), n = steps.indexOf(cur) + 1;
    const html = `<li data-step="${cur[0]}"${cur[3] ? ' class="done"' : ''}><b>${cur[1]} <small>${n}/${steps.length}</small></b><span>${esc(cur[2])}</span></li>`;
    if (el.innerHTML !== html) el.innerHTML = html;
  }
  const attackLessonVisible = round.phase === 'live' && !isLearned('attack');
  const show = coach.on && round.phase !== 'prep' && round.phase !== 'over'
    && (coach.moved <= 2.5 || !attackLessonVisible);
  el.hidden = !show; document.body.classList.toggle('coaching', show);
}
/** One line under the bag status: the next useful thing to do. */
function nextHint() {
  if (!me?.alive || !round || round.phase === 'prep' || round.phase === 'over') return '';
  const key = (desk, touch) => (touchUI ? touch : desk);
  if (round.attack === 0) {
    if (bag.state === 'planted') return 'Next · guard the bag until it breaches';
    if (bag.state === 'dropped') return me.pos.distanceTo(bag.pos) < 1.6 ? key('Next · press E to pick up the bag', 'Next · tap Pick up bag') : 'Next · get the bag back (gold beam)';
    if (bag.carrier === me) {
      const s = inSite(me.pos);
      if (s) {
        // a hit cancels the plant, so say so while a defender is close and in sight
        const close = enemiesOf(me).filter((e) => e.alive && e.pos.distanceTo(me.pos) < 7 && sees(me.pos, e.pos));
        if (close.length) return `Next · clear Site ${s} first · ${close.length === 1 ? `$${close[0].card.ticker} is` : `${close.length} defenders are`} close`;
        return key(`Next · hold E to plant at Site ${s}`, `Next · hold the action button to plant at Site ${s}`);
      }
      const t = passTarget(), sq = squadWith();
      if (!qaOldEscort && sq.of >= 2 && sq.n < Math.min(2, sq.of)) return `Next · squad catching up · ${sq.n} of ${sq.of} with you`;
      return `Next · carry the bag to A or B${t ? key(` · F passes to $${t.card.ticker}`, ` · Pass bag gives it to $${t.card.ticker}`) : ''}`;
    }
    if (bag.carrier) {
      const c = bag.carrier, near = c.pos.distanceTo(me.pos) < PASS_R;
      if (bag.handTo === me) return `Next · $${c.card.ticker} is bringing you the bag`;
      return `Next · $${c.card.ticker} has the bag · ${near ? key('F takes it', 'Pass bag takes it') : key(`F calls them over, or ${c.i + 1} to play them`, 'Pass bag calls them over')}`;
    }
    return '';
  }
  if (bag.state === 'planted') return me.pos.distanceTo(bag.pos) < 1.6 ? key('Next · hold E to defuse', 'Next · hold Defuse') : `Next · defuse the bag at Site ${round.site}`;
  return 'Next · hold A and B · the minimap shows what your squad sees';
}

// ======================= ATTACK: prompt, ready state, why it did not land =======================
// Attack is the basic shot (click or Space; the Attack button on touch). Candle is the tier attack (Q / Candle).
// One small prompt teaches Attack from the first moment of control and retires after the first hit, on this browser.
const you = { shots: 0, hits: 0, kills: 0, dmg: 0, plants: 0, defuses: 0 };
const isLearned = (k) => localStorage.getItem(`bb:learned:${k}`) === '1';
function learned(k) { if (!isLearned(k)) { localStorage.setItem(`bb:learned:${k}`, '1'); paintLearn(); } }
function paintLearn() {
  const el = $('#learn-attack'), show = !!round && round.phase === 'live' && me?.alive && !isLearned('attack') && (!coach.on || coach.moved > 2.5) && !document.querySelector('dialog[open]');
  el.hidden = !show; document.body.classList.toggle('learning-attack', show);
  if (show) { const t = touchUI ? 'Tap <b>Attack</b> to hit the enemy in the red ring' : '<b>Attack</b>: click the arena or press <kbd>Space</kbd> · the red ring shows who you will hit'; if (el.innerHTML !== t) el.innerHTML = t;
    const btn = touchUI ? $('#fire') : $('#attack'), r = btn?.getBoundingClientRect();
    if (r?.width) { el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, r.left + r.width / 2 - el.offsetWidth / 2))}px`; el.style.right = 'auto'; el.style.bottom = `${innerHeight - r.top + 12}px`; el.style.setProperty('--tip', `${r.left + r.width / 2 - parseFloat(el.style.left) - 8}px`); }
  }
}
let whyUntil = 0;
function attackWhy(text) { const el = $('#attack-why'); el.textContent = text; whyUntil = text ? performance.now() + 1600 : 0; el.classList.toggle('on', !!text); }
function paintAttack() {
  if (!me) return;
  const ready = me.alive && me.cd <= 0 && !me.acting && me.candle.phase === 'ready' && round?.phase !== 'prep';
  const left = me.alive ? Math.min(1, me.cd / me.role.fireEvery) : 1;
  for (const b of [$('#attack'), $('#fire')]) { b.classList.toggle('ready', ready); b.style.setProperty('--cd', String(left)); b.classList.toggle('locked', !!aimLock); }
  if (whyUntil && performance.now() > whyUntil) attackWhy('');
  paintLearn();
}
// ======================= PLAYS =======================
// A play is a moment a coin of yours actually helped, read from what just happened (never from a guess about a route):
// it shows as a short callout, goes in the feed, and is credited to the coin for the recap and the coin of the match.
let roundPlays = [];
let playT = 0;
function credit(u, title, text) {
  if (!u || u.side !== 0 || !round) return;
  const p = { t: u.card.ticker, role: u.role.label, title, text, n: round.n };
  roundPlays.push(p); u.stats.plays.push(p);
  feed(`${title} · ${text}`, 'mine key play');
  if (u === me) { knockout(title, text, 'play'); return; }
  const el = $('#play'); if (!el) return;
  el.innerHTML = `${u.card.art ? `<img src="${esc(u.card.art)}" alt="">` : '<span class="art"></span>'}<span><small>${esc(title)} · ${esc(u.role.label)}</small><b>${esc(text)}</b></span>`;
  el.hidden = false; el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
  clearTimeout(playT); playT = setTimeout(() => { el.hidden = true; }, reduced ? 1600 : 2600);
  if (!reduced) ping(u.pos, COL.mint);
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
  if (by.job === 'anchor' && by.holding && by.doorSite)
    return credit(by, 'Held the door', `${T(by)} held the ${by.doorSite} ${DOOR_WORD[by.door]} door · took out ${T(t)}`);
  if (by.role.key === 'Marksman' && dist >= 10)
    return credit(by, 'Long-lane pick', `${T(by)} picked ${T(t)} from ${Math.round(dist)} m`);
  if ((by.job === 'point' || by.role.key === 'Entry' || by.role.key === 'Brawler') && firstBlood)
    return credit(by, 'Won the first fight', `${T(by)} took out ${T(t)} first`);
}
let koT = 0;
function knockout(kicker, text, kind = '') {
  const el = $('#ko'); $('#ko-kicker').textContent = kicker; $('#ko-text').textContent = text; el.className = `bb-ko ${kind}`; el.hidden = false;
  clearTimeout(koT); koT = setTimeout(() => { el.hidden = true; }, reduced ? 900 : 1300);
}
// where the next Attack goes: a red ring under the enemy it will hit, and (mouse) a short aim line
const lockRing = new THREE.Mesh(new THREE.RingGeometry(.72, .92, 36), new THREE.MeshBasicMaterial({ color: 0xff3b4d, side: THREE.DoubleSide, transparent: true, opacity: .95, depthWrite: false }));
lockRing.rotation.x = -Math.PI / 2; lockRing.position.y = .08; lockRing.visible = false; scene.add(lockRing);
const aimGeo = new THREE.BufferGeometry(); aimGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
const aimLine = new THREE.Line(aimGeo, new THREE.LineDashedMaterial({ color: 0x17231b, dashSize: .4, gapSize: .25, transparent: true, opacity: .55 }));
aimLine.frustumCulled = false; aimLine.visible = false; scene.add(aimLine);
let aimLock = null;
function drawAim() {
  const live = round && me?.alive && (round.phase === 'live' || round.phase === 'planted');
  const fp = camMode === 'first' && mode === 'follow';
  aimLock = live ? assistTarget(me, touchUI ? null : me.aim, touchUI ? Math.PI : fp ? .2 : input.aimValid ? .42 : 1.1) : null;
  lockRing.visible = !!aimLock;
  if (aimLock) { lockRing.position.set(aimLock.pos.x, .08, aimLock.pos.z); lockRing.scale.setScalar(reduced ? 1 : 1 + Math.sin(now * 9) * .06); lockRing.material.opacity = me.cd <= 0 ? .95 : .45; }
  aimLine.visible = !!live && !touchUI && !fp;
  if (aimLine.visible) {
    const end = aimLock ? aimLock.pos : me.pos.clone().addScaledVector(me.aim, me.role.range);
    const a = aimGeo.attributes.position; a.setXYZ(0, me.pos.x, .1, me.pos.z); a.setXYZ(1, end.x, .1, end.z); a.needsUpdate = true; aimLine.computeLineDistances();
    aimLine.material.color.setHex(aimLock ? 0xd11f3a : 0x17231b); aimLine.material.opacity = aimLock ? .75 : .35;
  }
}

// ======================= MOVE PREVIEW =======================
// Move sends a pair: the two teammates nearest the mark (never the coin carrying the bag), so the other two keep
// escorting. Shift (or All 4 on touch) sends everyone. Touch shows the marks and waits for Send; a mouse shows them while Move is armed.
const preview = { point: null, spots: null };
/** [[unit, spot, inPair], ...] for every other living teammate; spots are worked out together so Send 2 and All 4 agree. */
function moveSpots(point) {
  const others = living(0).filter((u) => u !== me), used = [];
  const spots = others.map((u, k) => { const s = coverNear(slot(point, k, others.length, 1.8), null, used); used.push(s); return [u, s]; });
  const pair = [...spots].sort((a, b) => (a[0].pos.distanceTo(point) + (a[0] === bag.carrier ? 99 : 0)) - (b[0].pos.distanceTo(point) + (b[0] === bag.carrier ? 99 : 0))).slice(0, 2).map((x) => x[0]);
  // each entry carries the route that teammate would really walk, so the preview shows a flank as a flank
  return spots.map(([u, s]) => [u, s, pair.includes(u), [u.pos.clone(), ...findPath(u.pos, s)]]);
}
const pairNames = (spots) => spots.filter((x) => x[2]).map((x) => T(x[0])).join(' and ');
function setPreview(point) {
  preview.point = point; preview.spots = point ? moveSpots(point) : null;
  const bar = $('#move-confirm'); bar.hidden = !(point && touchUI);
  if (point && touchUI) { $('#move-confirm-text').textContent = `Send ${pairNames(preview.spots)}?`; $('#move-all').hidden = preview.spots.length <= 2; }
}
const markMat = new THREE.MeshBasicMaterial({ color: COL.mint, side: THREE.DoubleSide, transparent: true, opacity: .9, depthWrite: false });
const markGeo = new THREE.RingGeometry(.32, .5, 28), marks = [], MARK_PTS = 48;
for (let k = 0; k < 4; k++) {
  const ring = new THREE.Mesh(markGeo, markMat.clone()); ring.rotation.x = -Math.PI / 2; ring.position.y = .06; ring.visible = false;
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MARK_PTS * 3), 3));
  const line = new THREE.Line(lg, new THREE.LineDashedMaterial({ color: COL.mint, dashSize: .35, gapSize: .25, transparent: true, opacity: .8 }));
  line.visible = false; line.frustumCulled = false; scene.add(ring, line); marks.push({ ring, line });
}
function drawMoveMarks() {
  // live preview (touch, or Move armed with a mouse), else the marks of teammates still walking to a Move order
  if (moveArmed && !touchUI && input.aimValid && (!preview.at || now - preview.at > .15)) { preview.at = now; preview.spots = moveSpots(input.aim.clone()); preview.point = input.aim.clone(); }
  const list = preview.spots ?? living(0).filter((u) => u !== me && u.order.kind === 'move' && u.order.point && u.pos.distanceTo(u.order.point) > .7).map((u) => [u, u.order.point, true, [u.pos, ...(u.path.length ? u.path : [u.order.point])]]);
  const strong = !!preview.spots;
  marks.forEach((m, k) => {
    const it = list[k]; m.ring.visible = m.line.visible = !!it; if (!it) return;
    const [, s, inPair, route] = it, bright = strong && inPair; m.ring.position.set(s.x, .06, s.z); m.ring.material.opacity = bright ? .95 : strong ? .3 : .5; m.ring.scale.setScalar(bright ? 1 + Math.sin(now * 6) * .08 : .8);
    const a = m.line.geometry.attributes.position, n = Math.min(MARK_PTS, route.length);
    for (let i = 0; i < n; i++) a.setXYZ(i, route[i].x, .08, route[i].z);
    a.needsUpdate = true; m.line.geometry.setDrawRange(0, n); m.line.computeLineDistances();
    m.line.material.opacity = bright ? .85 : strong ? .15 : .35;
  });
}

// ======================= STEP =======================
let uiAt = 0, lastTick = 0, botAt = 0, allyAt = 0, sightAt = 0;
let pendingSwitch = null, roundT = 0;
function step(dt) {
  // nothing on the field moves while a menu or dialog is open: sim time, bots, hazards, cooldowns, plant and clock
  if (paused || !round || document.querySelector('dialog[open]')) return;
  now += dt; roundT += dt;
  const prep = round.phase === 'prep';
  if (prep) {
    const ev = stepRound(round, dt, { alive: [5, 5] });
    $('#banner-count').textContent = String(Math.max(1, Math.ceil(round.prep)));
    if (ev.includes('live')) { banner('', '', ''); feed(round.attack === 0 ? 'Go · carry the bag to Site A or B' : 'Go · hold both sites', 'key'); sfx('tick'); }
    return;
  }
  if (pendingSwitch && now >= pendingSwitch.at) {
    const { from, next } = pendingSwitch; pendingSwitch = null;
    const pick = next.alive ? next : living(0).sort((a, b) => a.pos.distanceTo(from.pos) - b.pos.distanceTo(from.pos))[0];
    if (pick && (!me || !me.alive)) { setControlled(pick, false); feed(`${T(from)} is out · now controlling ${T(pick)}`, 'mine key'); }
  }
  for (const u of units) { u.cd = Math.max(0, u.cd - dt); u.flash = Math.max(0, u.flash - dt); u.punch = Math.max(0, (u.punch ?? 0) - dt); u.actBlock = Math.max(0, (u.actBlock ?? 0) - dt); }
  stepCandles(dt);
  if ((sightAt -= dt) <= 0) { updateSight(); sightAt = .12; }
  if ((botAt -= dt) <= 0) { botBrain(); botAt = .35; }
  if ((allyAt -= dt) <= 0) { assignJobs(); for (const u of living(0)) if (u !== me) allyThink(u); allyAt = .3; }

  // the coin you control
  if (me?.alive) {
    // keys in screen terms (kf up, kr right), turned into the ground through the view basis
    let kf = 0, kr = 0;
    if (input.keys.has('w') || input.keys.has('arrowup')) kf += 1;
    if (input.keys.has('s') || input.keys.has('arrowdown')) kf -= 1;
    if (input.keys.has('a') || input.keys.has('arrowleft')) kr -= 1;
    if (input.keys.has('d') || input.keys.has('arrowright')) kr += 1;
    const fpOn = camMode === 'first' && mode === 'follow', F = fpOn ? fpForward() : camF.clone(), Rt = new THREE.Vector3(-F.z, 0, F.x);
    const dir = F.clone().multiplyScalar(kf).addScaledVector(Rt, kr);
    // the stick is screen-space too: x to the right, y down
    if (dir.lengthSq()) dir.normalize(); dir.addScaledVector(camR, input.stick.x).addScaledVector(camF, -input.stick.y); if (dir.length() > 1) dir.normalize();
    const ia = interactState(me);
    if (input.act && ia.can && ia.kind === 'pickup') { pickBag(me); input.act = false; }
    const holding = input.act && ia.can && (ia.kind === 'plant' || ia.kind === 'defuse') && me.actBlock <= 0;
    if (holding && dir.lengthSq() > .04) { me.acting = null; } else me.acting = holding ? ia.kind : null;
    steer(me, dir, dt);
    if (dir.lengthSq() > .04) coach.moved += me.vel.length() * dt;
    // aim: mouse point on desktop, movement direction or nearest enemy on touch
    if (camMode === 'first' && mode === 'follow') { me.aim.copy(fpForward()); input.aim.copy(me.pos).addScaledVector(me.aim, 9); input.aimValid = true; }
    else if (input.aimValid && !touchUI) { const a = input.aim.clone().sub(me.pos).setY(0); if (a.lengthSq() > .01) me.aim.copy(a.normalize()); }
    else if (dir.lengthSq() > .02) me.aim.copy(dir.clone().normalize());
    // a quick tap still fires once, even when it lands between two simulation steps
    if (input.candle) { input.candle = false; castCandle(me, candlePoint()); }
    if (input.tapFire && (me.acting || me.candle.phase !== 'ready')) { input.tapFire = false; attackWhy(me.acting ? `Can't attack while ${me.acting === 'plant' ? 'planting' : 'defusing'}` : 'Candle in progress'); }
    if ((input.fire || input.mouseFire || input.tapFire) && me.cd <= 0 && !me.acting && me.candle.phase === 'ready') {
      you.shots++;
      input.tapFire = false;
      const fp = camMode === 'first' && mode === 'follow';
      const t = assistTarget(me, touchUI ? null : me.aim, touchUI ? Math.PI : fp ? .2 : input.aimValid ? .42 : 1.1);
      shoot(me, t, t ? t.pos.clone().sub(me.pos).normalize() : me.aim.clone());
      if (t && !fp) me.aim.copy(t.pos.clone().sub(me.pos).setY(0).normalize());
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
    if (u.acting) { steer(u, new THREE.Vector3(), dt); continue; }
    const p2 = catchUp(u, pace);
    if (p2 === 0) steer(u, new THREE.Vector3(), dt); else followPath(u, dt, p2);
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
  coach.t += dt;
  if (!coach.obj && (round.attack === 0 ? (bag.carrier?.side === 0 && inSite(bag.carrier.pos)) || bag.state === 'planted' : coach.t > 14 || (me?.alive && inSite(me.pos)))) coach.obj = true;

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
    decisive = plantLine = `${T(planter)} planted the bag at Site ${round.site}.`; planter.stats.plants++; round.planter = planter.card.ticker; round.planterSide = planter.side; if (planter === me) you.plants++;
    feed(`${T(planter)} planted the bag at Site ${round.site}`, `${planter.side === 0 ? 'mine' : 'theirs'} key`);
    if (planter.side === 0) credit(planter, planter.role.key === 'Runner' ? 'Delivered the bag' : 'Planted', `${T(planter)} planted at Site ${round.site}${planter.role.key === 'Runner' ? ' · Runners plant 35% faster' : ''}`); sfx('bag'); ping(bag.pos, COL.bad);
  }
  if (ev.includes('defused')) { decisive = `${T(defuser)} defused the bag at Site ${round.site} with ${round.clock.toFixed(1)} s left.`; if (defuser.side === 0) credit(defuser, 'Defused', `${T(defuser)} defused with ${round.clock.toFixed(1)} s left${defuser.role.key === 'Anchor' ? ' · Anchors defuse 30% faster' : ''}`); defuser.stats.defuses++; round.defuser = defuser.card.ticker; round.defuserSide = defuser.side; if (defuser === me) you.defuses++; }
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
// The view basis. Up the screen (camF) points from your spawn toward the other side: +x when you attack, -x when you
// defend. It is set once at round start and held through switches, so the picture never flips mid-round. Movement keys,
// the touch stick, the follow and overhead cameras, the minimap and the painted ground text all read it.
const camF = new THREE.Vector3(1, 0, 0), camR = new THREE.Vector3(0, 0, 1);
function setViewBasis(fx) { camF.set(fx, 0, 0); camR.set(-camF.z, 0, camF.x); ground.material.map = groundTexture(fx); ground.material.needsUpdate = true; fpYaw = Math.atan2(camF.x, -camF.z); }
const toLocal = (p) => ({ r: p.x * camR.x + p.z * camR.z, f: p.x * camF.x + p.z * camF.z });
const fromLocal = (r, f) => new THREE.Vector3(camR.x * r + camF.x * f, 0, camR.z * r + camF.z * f);
function mapLocal() {
  const c = [[MAP.minX, MAP.minZ], [MAP.maxX, MAP.minZ], [MAP.minX, MAP.maxZ], [MAP.maxX, MAP.maxZ]].map(([x, z]) => toLocal({ x, z }));
  return { rMin: Math.min(...c.map((q) => q.r)), rMax: Math.max(...c.map((q) => q.r)), fMin: Math.min(...c.map((q) => q.f)), fMax: Math.max(...c.map((q) => q.f)) };
}
const camTarget = new THREE.Vector3(), camPos = new THREE.Vector3(-10, 20, 20);
let camInit = false;
// Where the screen's edges land on the ground, relative to the look target, for a camera offset. Cached per aspect.
const probeCam = new THREE.PerspectiveCamera(48, 1, .1, 200), footCache = new Map();
function footprint(offset, aspect, nx, ny) {
  const key = `${offset.x},${offset.y},${offset.z},${aspect.toFixed(3)},${nx},${ny}`;
  if (footCache.has(key)) return footCache.get(key);
  probeCam.aspect = aspect; probeCam.fov = camera.fov; probeCam.updateProjectionMatrix();
  probeCam.position.copy(offset); probeCam.lookAt(0, 0, 0); probeCam.updateMatrixWorld();
  const hit = (x, y) => { ray.setFromCamera(new THREE.Vector2(x, y), probeCam); const p = new THREE.Vector3(); return ray.ray.intersectPlane(plane, p) ? p : null; };
  const f = { L: hit(-nx, 0).x, R: hit(nx, 0).x, T: (hit(0, ny) ?? new THREE.Vector3(0, 0, -60)).z, B: hit(0, -ny).z };
  footCache.set(key, f); return f;
}
/** Follow camera. Near a map edge (both spawns) the look point slides inward so the frame shows the map and the routes, not the void; it eases back to the usual view toward mid. */
function followView(focus, aim, aspect) {
  const portrait = aspect < .9, k = portrait ? 1.55 : aspect < 1.3 ? 1.2 : 1;
  // pulled back to show your coin, the squad around it and the next junction; phones in portrait look more steeply down
  // so the long axis of the screen covers the map ahead instead of sky past the rim
  const close = camMode === 'close';
  const offset = portrait ? (close ? new THREE.Vector3(0, 22, 12.5) : new THREE.Vector3(0, 27, 12.5)) : close ? new THREE.Vector3(0, 13.2 * k, 11.4 * k) : new THREE.Vector3(0, 17 * k, 13.5 * k);
  // the look point sits ahead of your coin (up the screen) so more of the route ahead is in view than behind
  const lead = portrait ? 3.2 : close ? 2.8 : 2.6;
  const t0 = focus.clone().addScaledVector(aim, portrait ? .8 : 1.4).addScaledVector(camF, lead);
  // footprints are measured with the camera looking toward -z: x offsets run along camR, -z offsets along camF
  const edge = footprint(offset, aspect, 1, 1), safe = footprint(offset, aspect, .55, .36), m = mapLocal();
  const fit = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));
  let { r: tr, f: tf } = toLocal(t0); const fl = toLocal(focus);
  // keep the frame on the map (a little margin past the rim is fine), then keep the controlled coin well inside the frame
  tr = fit(tr, m.rMin - 1.5 - edge.L, m.rMax + 1.5 - edge.R);
  tf = fit(tf, m.fMin - 1 + edge.B, m.fMax + 4 + edge.T);
  tr = Math.max(fl.r - safe.R, Math.min(fl.r - safe.L, tr));
  // on phones the sticks and roster cover the lower third, so your coin stays at or above the middle of the screen
  const low = portrait ? footprint(offset, aspect, .55, .02).B : safe.B;
  tf = Math.max(fl.f + safe.T, Math.min(fl.f + low, tf));
  const tgt = fromLocal(tr, tf);
  return { pos: tgt.clone().add(new THREE.Vector3(0, offset.y, 0)).addScaledVector(camF, -offset.z), tgt };
}
/** Camera styles. close: lower and nearer third person (default). high: the PR #10 follow view. first: desktop-only first-person preview. */
const CAMS = touchUI ? ['close', 'high'] : ['close', 'high', 'first'];
const CAM_LABEL = { close: 'Close', high: 'High', first: '1st person' };
let camMode = CAMS.includes(new URLSearchParams(location.search).get('cam')) ? new URLSearchParams(location.search).get('cam') : CAMS.includes(localStorage.getItem('bb:cam')) ? localStorage.getItem('bb:cam') : 'close';
var fpYaw = Math.PI / 2;
const fpForward = () => new THREE.Vector3(Math.sin(fpYaw), 0, -Math.cos(fpYaw));
function setCam(m) {
  if (!CAMS.includes(m)) return; camMode = m; localStorage.setItem('bb:cam', m); camInit = false;
  if (m === 'first' && me) fpYaw = Math.atan2(me.aim.x, -me.aim.z);
  if (m !== 'first' && document.pointerLockElement) document.exitPointerLock?.();
  document.body.classList.toggle('fp', m === 'first');
  const b = $('#cam-toggle'); if (b) { b.textContent = `Cam: ${CAM_LABEL[m]}`; b.title = m === 'first' ? 'First-person preview · click the arena to look with the mouse · Esc frees the mouse' : 'Camera (K)'; }
}
function placeCamera(dt) {
  const aspect = camera.aspect;
  const fov = camMode === 'first' && mode !== 'overhead' && me?.alive ? 74 : 48;
  if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
  if (me) me.g.visible = !(camMode === 'first' && mode !== 'overhead' && me.alive);
  if (camMode === 'first' && mode !== 'overhead' && me?.alive) {
    const f = fpForward(); camPos.copy(me.pos).setY(1.55).addScaledVector(f, -.15); camTarget.copy(camPos).add(f).add(new THREE.Vector3(0, -.16, 0));
    camera.position.copy(camPos); camera.lookAt(camTarget); return;
  }
  if (mode === 'overhead') {
    const m = mapLocal(), half = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const d = Math.max(((m.rMax - m.rMin) / 2 + 2) / (half * aspect), ((m.fMax - m.fMin) / 2 + 3) / half);
    camTarget.set(0, 0, 0); camPos.set(0, d * .97, 0).addScaledVector(camF, -d * .25);
  } else {
    const focus = me?.alive ? me.pos : (living(0)[0]?.pos ?? new THREE.Vector3());
    const v = followView(focus, me?.alive ? me.aim : new THREE.Vector3(), aspect);
    const s = camInit ? 1 - Math.exp(-dt * 4) : 1; camInit = true;
    camPos.lerp(v.pos, s); camTarget.lerp(v.tgt, s);
  }
  camera.position.copy(camPos); camera.lookAt(camTarget);
}
/** Share of the frame that shows ground outside the playable map (QA). */
function offMapShare() {
  let out = 0, n = 0;
  for (let y = -.95; y <= .95; y += .1) for (let x = -.95; x <= .95; x += .1) {
    n++; ray.setFromCamera(new THREE.Vector2(x, y), camera); const p = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, p) || p.x < MAP.minX - .6 || p.x > MAP.maxX + .6 || p.z < MAP.minZ - .6 || p.z > MAP.maxZ + .6) out++;
  }
  return out / n;
}
function fadeWalls() {
  const focus = me?.alive ? me.pos : null;
  for (const { b, mats } of boxMeshes) {
    let fade = false;
    if (focus && mode === 'follow' && b.tall) fade = segHits(camera.position.x, camera.position.z, focus.x, focus.z, b, .3) && (b.x - focus.x) * camF.x + (b.z - focus.z) * camF.z < .5;
    const target = fade ? .22 : 1;
    for (const m of mats) { m.opacity += (target - m.opacity) * .25; m.depthWrite = m.opacity > .95; }
  }
}
const labelOf = (u, v, w, h) => { u.tag.style.left = `${(v.x * .5 + .5) * w}px`; u.tag.style.top = `${(-v.y * .5 + .5) * h}px`; };
/** The enemy your coin is up against right now: last one you hit if still in sight, else the nearest one in sight and in range. */
function currentThreat() {
  if (!me?.alive) return null;
  if (me.focus?.alive && now - me.focus.seenAt < .5 && me.focus.pos.distanceTo(me.pos) < me.role.range + 4) return me.focus;
  return enemiesOf(me).filter((e) => now - e.seenAt < .35 && e.pos.distanceTo(me.pos) < me.role.range + 4).sort((a, b) => a.pos.distanceTo(me.pos) - b.pos.distanceTo(me.pos))[0] ?? null;
}
let threat = null;
function drawUnits(dt) {
  threat = currentThreat();
  const w = canvas.clientWidth, h = canvas.clientHeight, camYaw = Math.atan2(camera.position.x - camTarget.x, camera.position.z - camTarget.z);
  for (const u of units) {
    const visible = u.side === 0 || !u.alive || now - u.seenAt < .35 || mode === 'debug';
    const fpv = camMode === 'first' && mode === 'follow' && me?.alive;
    u.g.visible = visible && !(fpv && (u === me || (u.side === 0 && u.pos.distanceTo(me.pos) < 2.2)));
    u.facing.rotation.y = Math.atan2(u.aim.x, u.aim.z);
    if (u.alive) { u.coinGroup.rotation.set(-.5, camYaw, 0); u.coinGroup.position.y = 1.72 + (reduced ? 0 : Math.sin(now * 7 + u.i) * (u.vel.length() > .5 ? .05 : .015)); }
    u.bodyMat.emissive?.setHex(u.flash > 0 ? 0x666666 : 0x000000);
    // a short squash on a hit: readable at a glance, off with reduced effects
    const k = 1 + (u.punch ?? 0) * 1.5; u.body.scale.set(k, 2 - k, k); if (u.alive) u.coinGroup.scale.setScalar(1.2 * k);
    u.base.scale.setScalar(u === me ? 1.25 : 1);
    if (u === me && u.alive) u.chevron.position.y = 2.65 + (reduced ? 0 : Math.sin(now * 4) * .08);
    u.bag.visible = bag.carrier === u;
    u.halo.visible = bag.carrier === u && u.alive && visible; if (u.halo.visible) u.halo.rotation.z = now * 1.2;
    const v = u.pos.clone().setY(u.alive ? 2.55 : .9).project(camera);
    const tagged = u.alive && (u === me || bag.carrier === u || u === threat || u.acting || (u.side === 1 && markedBy(u, 0)));
    const onScreen = tagged && visible && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 && !(u === me && camMode === 'first' && mode === 'follow');
    u.tag.style.display = onScreen ? '' : 'none';
    if (onScreen) {
      labelOf(u, v, w, h);
      u.tag.querySelector('.hp i').style.width = `${Math.max(0, u.hp / u.maxHp * 100)}%`;
      u.tag.querySelector('.bag').hidden = bag.carrier !== u; u.tag.querySelector('.you').hidden = u !== me;
      const act = u.acting === 'plant' ? `Planting ${Math.floor(round.plant * 100)}%` : u.acting === 'defuse' ? `Defusing ${Math.floor(round.defuse * 100)}%` : '';
      const a = u.tag.querySelector('.act'); if (a.textContent !== act) a.textContent = act;
      u.tag.classList.toggle('marked', u.side === 1 && markedBy(u, 0));
    }
  }
  // labels never stack: a tag that lands on another one moves up above it
  const shown = units.filter((u) => u.tag.style.display !== 'none').map((u) => ({ u, x: parseFloat(u.tag.style.left), y: parseFloat(u.tag.style.top) })).sort((a, b) => b.y - a.y);
  for (let i = 0; i < shown.length; i++) for (let j = 0; j < i; j++) {
    const a = shown[i], b = shown[j];
    if (Math.abs(a.x - b.x) < 70 && Math.abs(a.y - b.y) < 30) { a.y = b.y - 30; a.u.tag.style.top = `${a.y}px`; }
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
  for (const l of landmarkBlink) l.visible = Math.sin(now * 3) > -.3;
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
  for (let k = tracers.length - 1; k >= 0; k--) { const t = tracers[k]; t.t -= dt; t.line.material.opacity = Math.max(0, t.t / t.t0); if (t.t <= 0) { scene.remove(t.line); t.line.material.dispose(); tracers.splice(k, 1); } }
  for (let k = sparks.length - 1; k >= 0; k--) { const s = sparks[k]; s.t -= dt; s.m.scale.setScalar(s.size * (1 + (1 - s.t / s.t0) * 1.4)); s.m.material.opacity = Math.max(0, s.t / s.t0); if (s.t <= 0) { scene.remove(s.m); s.m.material.dispose(); sparks.splice(k, 1); } }
  // incoming-fire arrows around the controlled coin, pointing at the shooter
  const box = $('#incoming');
  for (let k = incoming.length - 1; k >= 0; k--) { incoming[k].t -= dt; if (incoming[k].t <= 0 || !me?.alive) incoming.splice(k, 1); }
  while (box.children.length < incoming.length) box.append(document.createElement('i'));
  while (box.children.length > incoming.length) box.lastChild.remove();
  if (incoming.length && me?.alive) {
    const w = canvas.clientWidth, h = canvas.clientHeight, c = me.pos.clone().setY(1).project(camera), cx = (c.x * .5 + .5) * w, cy = (-c.y * .5 + .5) * h;
    incoming.forEach((inc, k) => {
      const s = inc.from.clone().setY(1).project(camera), a = Math.atan2((-s.y * .5 + .5) * h - cy, (s.x * .5 + .5) * w - cx), r = 74;
      const el = box.children[k]; el.style.left = `${cx + Math.cos(a) * r - 14}px`; el.style.top = `${cy + Math.sin(a) * r - 13}px`;
      el.style.transform = `rotate(${a + Math.PI / 2}rad)`; el.style.opacity = String(Math.min(1, inc.t / .6));
    });
  }
  for (let k = candleFx.length - 1; k >= 0; k--) { const f = candleFx[k]; f.t -= dt; const p = 1 - f.t / f.t0; f.g.position.y = Math.max(0, 5 * (1 - p * 3)); f.mat.opacity = p < .6 ? 1 : Math.max(0, (1 - p) / .4); if (f.t <= 0) { scene.remove(f.g); f.mat.dispose(); candleFx.splice(k, 1); } }
  drawMoveMarks();
  for (let k = pings.length - 1; k >= 0; k--) { const p = pings[k]; p.t -= dt; p.m.scale.setScalar(1 + (1.2 - p.t) * 3); p.m.material.opacity = p.t / 1.2; if (p.t <= 0) { scene.remove(p.m); p.m.geometry.dispose(); p.m.material.dispose(); pings.splice(k, 1); } }
}
// minimap
const mini = $('#mini'), mg = mini.getContext('2d');
/** Minimap frame: the map in the view basis (up = camF), letterboxed into the canvas. */
function miniFrame() {
  const W = mini.width, H = mini.height, m = mapLocal(), sc = Math.min(W / (m.rMax - m.rMin), H / (m.fMax - m.fMin));
  const ox = (W - (m.rMax - m.rMin) * sc) / 2, oy = (H - (m.fMax - m.fMin) * sc) / 2;
  const at = (x, z) => { const q = toLocal({ x, z }); return [ox + (q.r - m.rMin) * sc, oy + (m.fMax - q.f) * sc]; };
  const back = (cx, cy) => fromLocal((cx - ox) / sc + m.rMin, m.fMax - (cy - oy) / sc);
  return { W, H, m, sc, at, back };
}
function drawMini() {
  const { W, H, sc, at } = miniFrame(), sx = sc, X = (x, z) => at(x, z)[0], Z = (x, z) => at(x, z)[1];
  mg.fillStyle = '#0f3f42'; mg.fillRect(0, 0, W, H);
  { const [ax, ay] = at(MAP.minX, MAP.minZ), [bx, by] = at(MAP.maxX, MAP.maxZ); mg.fillStyle = '#e9f2e4'; mg.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)); }
  for (const [k, s] of Object.entries(SITES)) { const [x, y] = at(s.x, s.z); mg.fillStyle = SITE_COL[k].css + '44'; mg.beginPath(); mg.arc(x, y, SITE_R * sx, 0, 7); mg.fill(); mg.fillStyle = SITE_COL[k].css; mg.font = '800 12px system-ui'; mg.fillText(k, x - 4, y + 4); }
  for (const b of BOXES) { const [ax, ay] = at(b.minX, b.minZ), [bx, by] = at(b.maxX, b.maxZ); mg.fillStyle = b.tall ? '#7d8778' : '#c39a63'; mg.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)); }
  for (const u of units) {
    if (u.side === 1 && u.alive && markedBy(u, 0)) { mg.strokeStyle = '#ff4d63'; mg.lineWidth = 2; mg.strokeRect(X(u.pos.x, u.pos.z) - 5, Z(u.pos.x, u.pos.z) - 5, 10, 10); mg.lineWidth = 1; }
    if (u.side === 1 && u.alive && now - u.seenAt > .35) { const m = memory[0].get(u); if (m) { mg.strokeStyle = '#e0782a99'; mg.strokeRect(X(m.pos.x, m.pos.z) - 3, Z(m.pos.x, m.pos.z) - 3, 6, 6); } continue; }
    const x = X(u.pos.x, u.pos.z), z = Z(u.pos.x, u.pos.z);
    mg.fillStyle = !u.alive ? '#9aa095' : u.side === 0 ? '#1fa35a' : '#e0782a';
    if (u.side === 0) { mg.beginPath(); mg.arc(x, z, u === me ? 5 : 3.5, 0, 7); mg.fill(); if (u === me) { mg.strokeStyle = '#0f2418'; mg.lineWidth = 2; mg.stroke(); mg.lineWidth = 1; } }
    else { mg.save(); mg.translate(x, z); mg.rotate(Math.PI / 4); mg.fillRect(-3.5, -3.5, 7, 7); mg.restore(); }
  }
  if (bag.state !== 'carried' || bag.carrier?.side === 0 || now - (bag.carrier?.seenAt ?? -9) < .35) { mg.fillStyle = bag.state === 'planted' ? '#d11f3a' : '#c99a1a'; mg.fillRect(X(bag.pos.x, bag.pos.z) - 3, Z(bag.pos.x, bag.pos.z) - 3, 6, 6); }
  if (me?.alive) { mg.strokeStyle = '#1b8a4aaa'; mg.beginPath(); mg.moveTo(X(me.pos.x, me.pos.z), Z(me.pos.x, me.pos.z)); mg.lineTo(X(me.pos.x + me.aim.x * 4, me.pos.z + me.aim.z * 4), Z(me.pos.x + me.aim.x * 4, me.pos.z + me.aim.z * 4)); mg.stroke(); }
}
function paintHud() {
  const c = $('#clock'); c.textContent = fmt(round.clock);
  c.classList.toggle('planted', round.phase === 'planted'); c.classList.toggle('low', round.phase !== 'over' && round.phase !== 'prep' && round.clock <= 10);
  const line = $('#bag-line'); line.className = bag.state;
  line.textContent = bag.state === 'carried' && bag.carrier === me ? 'Bag · you carry it' : bag.state === 'planted' ? `Bag planted at Site ${round.site} · ${round.attack === 0 ? 'hold it' : 'defuse it'}`
    : bag.state === 'dropped' ? `Bag dropped · ${round.attack === 0 ? 'pick it up' : 'keep them off it'}`
      : bag.carrier?.side === 0 ? `Bag · carried by $${bag.carrier.card.ticker}` : now - (bag.carrier?.seenAt ?? -9) < 2 ? `Bag · spotted with $${bag.carrier.card.ticker}` : 'Bag · location unknown';
  const p = round.phase === 'planted' ? round.defuse : round.phase === 'over' ? 0 : round.plant;
  $('#progress').hidden = !(p > 0); $('#progress').classList.toggle('bad', round.phase === 'planted' && round.attack === 0);
  $('#progress-bar').style.width = `${p * 100}%`; $('#progress-text').textContent = round.phase === 'planted' ? `Defusing ${Math.floor(p * 100)}%` : `Planting ${Math.floor(p * 100)}%`;
  const nx = nextHint(); if ($('#next-line').textContent !== nx) $('#next-line').textContent = nx;
  line.hidden = !!nx && bag.state !== 'planted';
  paintCoach();
  if (me) { const st = candleStatus(me.candle, me.loadout, me.loadout.name), cb = $('#candle'), [nm, ...rest] = st.text.split(' · '), html = `<i class="tier-dot ${me.loadout.tier}"></i><span><b>${esc(nm)}</b>${rest.length ? `<small>${touchUI ? '' : ' · '}${esc(rest.join(' · '))}</small>` : ''}</span>${touchUI ? '' : ' <kbd>Q</kbd>'}`; if (cb.innerHTML !== html) cb.innerHTML = html; cb.classList.toggle('ready', st.ready); cb.disabled = !st.ready || !me.alive; cb.title = TIERS[me.loadout.tier].preview + ' ' + TIERS[me.loadout.tier].tradeoff; }
  const ia = interactState(me); const act = $('#act'); act.textContent = ia.label; act.disabled = !ia.can; act.classList.toggle('ready', ia.can);
  paintUI();
}
let last = performance.now(), fpsAcc = 0, fpsN = 0, timeScale = 1;
const clk = simClock();
function frame(t) {
  const dtReal = Math.min(.1, (t - last) / 1000); last = t; fpsAcc += dtReal; fpsN++;
  // fixed 60 Hz sim steps; a pause (any open menu or dialog) stops them and resumes without a jump
  clk.paused = paused || !!document.querySelector('dialog[open]');
  for (let n = clk.frame(dtReal, timeScale); n > 0; n--) step(SIM_STEP);
  if (round) {
    placeCamera(dtReal); fadeWalls(); drawUnits(dtReal); drawObjective(); drawFx(dtReal); drawAim(); paintAttack();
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
function orderOthers(kind, point, all = false, regroup = false) {
  const others = living(0).filter((u) => u !== me); if (!others.length) return;
  const list = kind === 'move' ? moveSpots(point).filter((x) => all || x[2]) : null, spots = list && new Map(list.map(([u, s]) => [u, s]));
  setPreview(null);
  others.forEach((u) => {
    if (spots && !spots.has(u)) return;
    u.path = []; u.pathGoal = null; u.acting = null;
    if (kind === 'move') u.order = { kind, point: spots.get(u) };
    else if (kind === 'hold') u.order = { kind, point: u.pos.clone() };
    else u.order = { kind: 'escort', point: null };
    u.goal = u.order.point;
  });
  if (kind === 'move') ping(point, COL.mint);
  const anchorName = bag.carrier?.side === 0 && bag.carrier !== me ? `${bag.carrier.card.ticker} (the bag)` : 'you';
  feed(kind === 'move' ? (list.length === others.length && others.length > 2 ? 'All four · moving to the marks' : `${list.map((x) => T(x[0])).join(' and ')} · moving to the marks`) : kind === 'hold' ? 'Squad · holding position' : regroup ? `Regroup · the other ${others.length} follow ${anchorName}` : `Squad · escorting ${anchorName}`, 'mine');
  if (kind === 'escort' && !reduced) for (const u of others) ping(u.pos, COL.mint);
  moveArmed = false; allyAt = 0; paintUI();
}
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return;
  if (camMode === 'first' && mode === 'follow') { if (document.pointerLockElement === canvas || e.buttons) fpYaw += e.movementX * .0034; return; }
  const p = groundPoint(e.clientX, e.clientY); if (p) { input.aim.copy(p); input.aimValid = true; }
});
canvas.addEventListener('pointerdown', (e) => {
  canvas.focus();
  const p = groundPoint(e.clientX, e.clientY);
  if (moveArmed && p) { if (touchUI) setPreview(p); else orderOthers('move', p, e.shiftKey); return; }
  if (camMode === 'first' && mode === 'follow' && e.pointerType === 'mouse') { if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.()?.catch?.(() => {}); if (e.button === 0) { input.mouseFire = true; input.tapFire = true; } if (e.button === 2) orderOthers('move', input.aim.clone(), e.shiftKey); return; }
  if (e.pointerType === 'mouse' && e.button === 0) { input.mouseFire = true; input.tapFire = true; if (p) { input.aim.copy(p); input.aimValid = true; } }
  if (e.pointerType === 'mouse' && e.button === 2 && p) orderOthers('move', p, e.shiftKey);
});
addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') input.mouseFire = false; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
mini.addEventListener('pointerdown', (e) => {
  const r = mini.getBoundingClientRect(), f = miniFrame();
  const p = f.back((e.clientX - r.left) / r.width * f.W, (e.clientY - r.top) / r.height * f.H);
  p.x = Math.max(MAP.minX + .5, Math.min(MAP.maxX - .5, p.x)); p.z = Math.max(MAP.minZ + .5, Math.min(MAP.maxZ - .5, p.z));
  if (touchUI) { moveArmed = true; setPreview(p); paintUI(); } else orderOthers('move', p, e.shiftKey);
});
$('#move-send').onclick = () => { if (preview.point) orderOthers('move', preview.point); };
$('#move-all').onclick = () => { if (preview.point) orderOthers('move', preview.point, true); };
$('#move-cancel').onclick = () => { setPreview(null); moveArmed = false; feed('Move cancelled · orders unchanged', 'mine'); paintUI(); };
$('#pass').onclick = () => passAction();
$('#regroup').onclick = () => orderOthers('escort', null, false, true);
// the Attack button fires once per press, same as a click on the arena or Space
$('#attack').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); input.tapFire = true; });
$('#attack').addEventListener('click', (e) => { if (e.detail === 0) input.tapFire = true; });
$('#candle').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); input.candle = true; });
$('#candle').addEventListener('click', (e) => { if (e.detail === 0) input.candle = true; });
const typing = () => document.activeElement?.tagName === 'INPUT' || [...document.querySelectorAll('dialog')].some((d) => d.open);
addEventListener('keydown', (e) => {
  if (typing()) return;
  const k = e.key.toLowerCase();
  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  input.keys.add(k);
  if (k === ' ') { input.fire = true; if (!e.repeat) input.tapFire = true; }
  if (k === 'e') input.act = true;
  if (/^[1-5]$/.test(k)) switchTo(Number(k) - 1);
  if (k === 'z' && !e.repeat) orderOthers('move', input.aimValid ? input.aim.clone() : me.pos.clone().addScaledVector(me.aim, 6), e.shiftKey);
  if (k === 'x' && !e.repeat) orderOthers('hold');
  if (k === 'c' && !e.repeat) orderOthers('escort', null, false, true);
  if (k === 'f' && !e.repeat) passAction();
  if (k === 'q' && !e.repeat) input.candle = true;
  if (k === 'g' && !e.repeat && bag.carrier === me) dropBag(me, `${T(me)} dropped it`);
  if (k === 'v' && !e.repeat) toggleView();
  if (k === 'k' && !e.repeat) setCam(CAMS[(CAMS.indexOf(camMode) + 1) % CAMS.length]);
  if (k === 'o' && !e.repeat) setOrdersOpen(!document.body.classList.contains('orders-open'));
  if (k === 'm' && !e.repeat) setMute(!muted);
  if (k === 'h' && !e.repeat) openDialog($('#help'));
  if (k === 'p' && !e.repeat) openPause();
  if (k === 'escape') { e.preventDefault(); openPause(); }
});
addEventListener('keyup', (e) => { const k = e.key.toLowerCase(); input.keys.delete(k); if (k === ' ') input.fire = false; if (k === 'e') input.act = false; });
addEventListener('blur', () => { input.keys.clear(); input.fire = input.act = input.mouseFire = false; });
$('#roster').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) switchTo(Number(b.dataset.i)); });
document.querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => {
  const kind = b.dataset.order;
  if (kind === 'move') { moveArmed = !moveArmed; if (!moveArmed) setPreview(null); else feed(touchUI ? 'Tap the field or minimap to place the marks, then Send' : 'Click where two teammates should go (Shift-click: all four)', 'mine'); paintUI(); return; }
  orderOthers(kind);
}));
$('#drop').onclick = () => { if (bag.carrier === me) dropBag(me, `${T(me)} dropped it`); };
function setOrdersOpen(on) { document.body.classList.toggle('orders-open', on); $('#orders-toggle').setAttribute('aria-expanded', String(on)); localStorage.setItem('bb:orders', on ? '1' : '0'); }
$('#orders-toggle').onclick = () => setOrdersOpen(!document.body.classList.contains('orders-open'));
setOrdersOpen(localStorage.getItem('bb:orders') === '1');
function toggleView() { mode = mode === 'follow' ? 'overhead' : 'follow'; $('#view-toggle').setAttribute('aria-pressed', String(mode === 'overhead')); $('#view-toggle').textContent = mode === 'overhead' ? 'Follow' : 'Map'; }
$('#view-toggle').onclick = toggleView;
setCam(camMode);
// touch: thumbstick + fire + action
if (touchUI) {
  $('#touch').hidden = false; document.body.classList.add('touch');
  const stick = $('#stick'), knob = $('#stick-knob'); let sid = null, c0 = null;
  stick.addEventListener('pointerdown', (e) => { sid = e.pointerId; stick.setPointerCapture(sid); const r = stick.getBoundingClientRect(); c0 = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; move(e); });
  const move = (e) => { if (e.pointerId !== sid) return; const dx = e.clientX - c0.x, dy = e.clientY - c0.y, m = Math.min(1, Math.hypot(dx, dy) / 52), a = Math.atan2(dy, dx); input.stick.set(Math.cos(a) * m, Math.sin(a) * m); knob.style.transform = `translate(${Math.cos(a) * m * 40}px, ${Math.sin(a) * m * 40}px)`; };
  stick.addEventListener('pointermove', move);
  const up = (e) => { if (e.pointerId !== sid) return; sid = null; input.stick.set(0, 0); knob.style.transform = ''; };
  stick.addEventListener('pointerup', up); stick.addEventListener('pointercancel', up); stick.addEventListener('lostpointercapture', up);
  // a stick never stays pushed after the page loses focus (a notification, an app switch)
  const release = () => { sid = null; input.stick.set(0, 0); knob.style.transform = ''; };
  addEventListener('blur', release); document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
  const hold = (el, key) => { el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.setPointerCapture(e.pointerId); input[key] = true; if (key === 'fire') input.tapFire = true; el.classList.add('on'); }); const off = () => { input[key] = false; el.classList.remove('on'); }; el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); };
  hold($('#fire'), 'fire'); hold($('#act'), 'act');
}

// ======================= DIALOGS / NAV =======================
let returnFocus = null;
const clearInput = () => { input.keys.clear(); input.fire = input.act = input.mouseFire = input.tapFire = input.candle = false; input.stick?.set(0, 0); const k = $('#stick-knob'); if (k) k.style.transform = ''; document.querySelectorAll('.bb-fire.on, .bb-act.on').forEach((x) => x.classList.toggle('on', false)); };
function openDialog(d) { if (d.open) return; if (!document.querySelector('dialog[open]')) returnFocus = document.activeElement; clearInput(); if (document.pointerLockElement) document.exitPointerLock?.(); d.showModal(); }
function closeDialog(d) { if (!d.open) return; d.close(); }
// every dialog (Esc included) hands control back with nothing held down
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('close', () => { clearInput(); if (!document.querySelector('dialog[open]')) (returnFocus && document.contains(returnFocus) ? returnFocus : canvas).focus?.(); paintLearn(); }));

// ======================= PAUSE =======================
// The menu pauses the whole client-side match: step() runs nothing while any dialog is open (see simClock).
// The shared draft is not affected: it keeps its own server clock.
function openPause() {
  if (!round || document.querySelector('dialog[open]')) return;
  $('#pause-leave').textContent = contest ? 'Leave scored run' : roomId ? 'Back to Starting Five' : 'Home';
  $('#pause-sub').textContent = round.phase === 'over' ? 'Between rounds.' : `${round.deciding ? 'Deciding round' : `Round ${round.n}`} · ${fmt(round.clock)} on the clock · everything on the field is stopped${contest ? ' · a scored run keeps its 30-minute limit' : ''}.`;
  const u = me, t = u ? TIERS[u.loadout.tier] : null;
  $('#pause-coin').innerHTML = u ? `<div class="pc-head">${u.card.art ? `<img src="${esc(u.card.art)}" alt="">` : '<span class="art"></span>'}<div><b>${esc(u.card.ticker)}</b><small>${esc(u.role.label)} · ${esc(t.name)}${u.alive ? ` · ${Math.ceil(u.hp)} of ${u.maxHp} health` : ' · out this round'}</small></div></div>
    <p><b>Role:</b> ${esc(u.role.trait)}</p><p><b>Attack</b> (click or Space): ${u.role.damage} damage a hit, reaches ${u.role.range} m.</p>
    <p><b>Candle</b> (Q): ${esc(t.preview)} <span class="muted">${esc(t.tradeoff)}</span></p>${u.card.live?.mint ? `<p class="muted mint">Mint ${esc(u.card.live.mint.slice(0, 4))}…${esc(u.card.live.mint.slice(-4))}${u.card.source === 'custom-ca' ? ' · added by CA' : ''}</p>` : ''}` : '<p class="muted">No coin in control.</p>';
  $('#set-sound').checked = !muted; $('#set-fx').checked = reduced;
  $('#set-cam').innerHTML = '<span>Camera</span>' + CAMS.map((m) => `<button type="button" class="chip-btn" data-cam="${m}" aria-pressed="${m === camMode}">${CAM_LABEL[m]}</button>`).join('');
  openDialog($('#pause'));
  $('#pause-resume').focus();
}
$('#pause-open').onclick = openPause;
$('#pause-resume').onclick = () => closeDialog($('#pause'));
$('#pause-controls').onclick = () => openDialog($('#help'));
$('#pause-history').onclick = () => openHistory();
$('#pause-leave').onclick = () => askLeave(true);
$('#set-sound').onchange = (e) => setMute(!e.target.checked);
$('#set-fx').onchange = (e) => { reduced = e.target.checked || matchMedia('(prefers-reduced-motion: reduce)').matches; localStorage.setItem('bb:fx', e.target.checked ? 'low' : 'full'); document.body.classList.toggle('low-fx', reduced); };
$('#set-cam').addEventListener('click', (e) => { const b = e.target.closest('[data-cam]'); if (!b) return; setCam(b.dataset.cam); for (const x of $('#set-cam').querySelectorAll('[data-cam]')) x.setAttribute('aria-pressed', String(x.dataset.cam === camMode)); });
document.body.classList.toggle('low-fx', reduced);

// ======================= MATCH HISTORY (this browser only) =======================
function openHistory() {
  let list = []; try { list = JSON.parse(localStorage.getItem('bb:history') || '[]'); } catch {}
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  $('#history-list').innerHTML = list.length ? list.map((h) => `<li class="${h.won ? 'won' : 'lost'}"><div class="h-top"><b>${h.won ? 'Win' : 'Loss'} ${h.score?.[0] ?? 0}–${h.score?.[1] ?? 0}</b><small>${esc(when(h.at))} · ${h.kind === 'scored' ? 'scored run' : h.kind === 'practice' ? 'practice' : 'solo'}</small></div>
    <div class="h-squad">${(h.squad ?? []).map((c) => c.art ? `<img src="${esc(c.art)}" alt="${esc(c.t)}" title="${esc(c.t)}">` : `<span title="${esc(c.t)}">${esc(String(c.t).slice(0, 3))}</span>`).join('')}</div>
    <p>${esc(h.mvp?.line ?? '')} · ${(h.rounds ?? []).map((r) => `R${r.n} ${r.w === 0 ? 'won' : 'lost'}`).join(', ')}</p></li>`).join('') : '<li class="empty">No matches yet. Finish one and it shows up here.</li>';
  openDialog($('#history'));
}
$('#history-clear').onclick = () => { localStorage.setItem('bb:history', '[]'); openHistory(); };
document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(b.closest('dialog'))));
$('#result').addEventListener('cancel', (e) => e.preventDefault());
const lineupUrl = () => (roomId ? `/r/${encodeURIComponent(roomId)}` : '/');
function askLeave(force = false) {
  const inProgress = round && !match.over && (round.phase !== 'over' || match.rounds.length > 0);
  if (!inProgress) return leave();
  $('#leave-title').textContent = contest ? 'Leave this scored run?' : 'Leave this match?';
  $('#leave').querySelector('p').textContent = contest ? 'The run already counts. Leaving now scores it as a loss with 0 points.' : 'This match is not finished, so its progress is lost. Your Starting Five and the draft stay as they are.';
  $('#leave-go').textContent = contest ? 'Leave run' : 'Leave match';
  openDialog($('#leave'));
}
function leave() { location.href = contest ? '/leaderboard.html' : lineupUrl(); }
$('#back').onclick = () => askLeave();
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
  if (q.get('run')) return loadRun(q.get('run'));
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
/** A scored leaderboard run: the server issued it, and it holds the event's fixed lineups and seed. */
async function loadRun(runId) {
  let me = null; try { me = JSON.parse(localStorage.getItem('dn:contest') || 'null'); } catch {}
  if (!me?.token) throw new Error('Join the 24-hour challenge from the leaderboard to play a scored run.');
  const r = await fetch(`/api/contest/runs/${encodeURIComponent(runId)}?${new URLSearchParams({ token: me.token })}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || 'Could not load this scored run.');
  if (j.run.state !== 'open') { location.replace('/leaderboard.html'); throw new Error('This run is already closed. Back to the leaderboard.'); }
  contest = { runId, token: me.token, seed: j.run.seed, n: j.run.n, of: j.run.of, rulesVersion: j.run.rulesVersion, verification: j.contest.verification };
  teams = [j.lineups[0], j.lineups[1]]; names = ['You', 'Bot 1']; practice = false;
  document.body.classList.add('scored');
  $('#back').innerHTML = '← <span class="long">Leaderboard</span><span class="short">Board</span>'; $('#back').setAttribute('aria-label', 'Leave scored run');
  $('#missing-title').textContent = 'Scored run unavailable';
}
setMute(muted);
try {
  await load();
  canvas.tabIndex = 0; resize();
  match = newMatch(); score();
  startRound(nextRound(match));
  requestAnimationFrame(frame);
  window.__bbLoaded?.();
} catch (e) {
  window.__bbLoaded?.(); // the room problem has its own dialog
  $('#missing-body').textContent = e.message; openDialog($('#missing'));
}

// QA hooks (read-only state plus a few test helpers used by the playthrough scripts)
window.__bb = {
  get round() { return round; }, get match() { return match; }, get bag() { return { state: bag?.state, carrier: bag?.carrier?.card.ticker, pos: bag?.pos }; },
  get me() { return me && { ticker: me.card.ticker, role: me.role.key, hp: me.hp, pos: me.pos.clone(), alive: me.alive }; },
  get units() { return units.map((u) => ({ side: u.side, i: u.i, ticker: u.card.ticker, role: u.role.key, hp: Math.round(u.hp), alive: u.alive, x: +u.pos.x.toFixed(2), z: +u.pos.z.toFixed(2), order: u.order.kind, acting: u.acting, tier: u.loadout.tier, candle: u.candle.phase, charges: u.candle.charges, cd: +u.candle.cd.toFixed(1), dmg: Math.round(u.stats.dmg), kills: u.stats.kills, candleHits: u.stats.candleHits, marked: markedBy(u, 1 - u.side), job: u.job ?? null, doing: u.jobNow ?? null, plays: u.stats.plays.map((p) => p.title) })); },
  get summary() { return $('#result-play').textContent; },
  get fps() { const v = fpsN / Math.max(.001, fpsAcc); fpsAcc = 0; fpsN = 0; return Math.round(v); },
  get shots() { return shotStats; },
  get offMap() { return offMapShare(); }, get cam() { return camMode; },
  get tags() { return units.filter((u) => u.tag.style.display !== 'none').map((u) => u.card.ticker); },
  feedLog,
  get hud() { return { next: $('#next-line').textContent, bag: $('#bag-line').textContent, escort: $('#escort-who').textContent, pass: $('#pass').hidden ? '' : $('#pass').textContent.trim(), coach: !$('#coach').hidden, help: $('#help').open, carrier: bag?.carrier?.card.ticker ?? null, me: me?.card.ticker }; },
  get orders() { return units.filter((u) => u.side === 0).map((u) => ({ i: u.i, t: u.card.ticker, order: u.order.kind, anchor: u.order.kind === 'escort' && u !== me ? escortAnchor(u)?.card.ticker : null })); },
  sites: SITES, sees: (a, b) => sees(new THREE.Vector3(a[0], 0, a[1]), new THREE.Vector3(b[0], 0, b[1])),
  // no test helpers in a scored run
  qa: new URLSearchParams(location.search).has('qa') && !contest ? {
    teleport(side, i, x, z) { const u = units.find((v) => v.side === side && v.i === i); u.pos.set(x, 0, z); collide(u.pos); u.path = []; },
    hp(side, i, v) { const u = units.find((w) => w.side === side && w.i === i); if (v <= 0) eliminate(u, units.find((w) => w.side !== side && w.alive)); else u.hp = v; },
    freezeBots(on = true, side = 1) { for (const u of units) if (u.side === side) u.role = { ...u.role, speed: on ? 0 : arenaRole(u.card.role).speed, range: on ? 0 : arenaRole(u.card.role).range }; },
    clock(v) { round.clock = v; },
    speed(k) { timeScale = k; }, oldEscort(on = true) { qaOldEscort = on; }, noScreen(on = true) { qaNoScreen = on; }, noRoles(on = true) { qaNoRoles = on; },
    botSite(k) { bot.site = k; bot.switched = true; },
    cam(m) { setCam(m); return camMode; }, noCandles(on = true) { qaNoCandles = on; }, yaw(a) { fpYaw = a; },
    candle(side, i, x, z) { const u = units.find((v) => v.side === side && v.i === i); return castCandle(u, new THREE.Vector3(x, 0, z)); },
  } : undefined,
};
