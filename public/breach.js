// Bag Breach: a search-and-destroy match for the two drafted fives. Three.js, no build step.
// The match itself (map, units, bots, combat, the bag, the round rules) runs in arena-sim.js, the same module the server
// replays scored runs with. This file draws it, turns the player's input into per-step frames and logged events, and
// runs the HUD and menus. Nothing here changes the outcome of a match except through those inputs.
import * as THREE from 'three';
import { arenaRole } from './roles.js';
import { TIMING, simClock, SIM_STEP } from './breach-rules.js';
import { TIERS } from './tiers.js';
import { candleStatus } from './candles.js';
import { createArena, MAP, BOXES, SITES, SITE_R, COL, segHits, sees, inSite, PASS_R, AIM } from './arena-sim.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
// reduced effects: the system setting, or the pause-menu switch (stored on this browser). Drawing only: the match plays the same.
let reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || localStorage.getItem('bb:fx') === 'low';
const touchUI = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('touch');
if (new URLSearchParams(location.search).has('qa') && new URLSearchParams(location.search).has('film')) document.body.classList.add('film'); // QA footage: arena and play callouts only
/** A three.js copy of a simulation point, at height y, for projecting to the screen. */
const V = (p, y = p.y ?? 0) => new THREE.Vector3(p.x, y, p.z);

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
/** The meshes and the name tag for a simulation unit; they hang on the unit itself (u.g, u.tag, ...). Drawing only. */
function makeView(u) {
  const { card, side } = u, ally = side === 0, color = ally ? COL.mint : COL.sand;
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
  g.position.set(u.pos.x, 0, u.pos.z);
  Object.assign(u, { g, body, bodyMat, base, coinGroup, facing, bag, chevron, halo, tag, telegraph: null });
}

// ======================= STATE =======================
let teams = null, names = ['You', 'Bot 1'], roomId = null, practice = false;
// a scored leaderboard run (?run=): fixed lineups and seeded rolls; the input log goes to the server, which replays it
let contest = null, matchNo = 1;
/** The match simulation (arena-sim.js). */
let A = null;
// the simulation's current objects; sync() refreshes the names after anything that may replace one (a new round, a switch)
let units = [], match = null, round = null, bag = null, me = null, now = 0;
function sync() { units = A.units; match = A.match; round = A.round; bag = A.bag; me = A.me; now = A.now; }
let mode = 'follow', moveArmed = false;
const input = { keys: new Set(), stick: new THREE.Vector2(), aim: new THREE.Vector3(5, 0, 0), aimValid: false, fire: false, act: false, mouseFire: false };
const living = (side) => A.living(side);
const enemiesOf = (u) => A.enemiesOf(u);
const markedBy = (e, side) => A.markedBy(e, side);
/** Something the player did (switch, order, pass, drop, a tapped attack, a candle): logged by the arena and applied at once. */
function act(e) { if (!A) return; A.event(e); sync(); }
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

// ======================= ROUND FLOW (as the arena reports it) =======================
let shownMe = null;
function clearUnits(list) {
  for (const u of list) clearTelegraph(u);
  for (const f of candleFx) scene.remove(f.g); candleFx.length = 0;
  for (const u of list) { if (!u.g) continue; scene.remove(u.g); u.tag.remove(); u.g.traverse((o) => { if (o.material && !Array.isArray(o.material) && o.material !== shadowMat) o.material.dispose?.(); }); }
  shownMe = null;
}
function roundStart({ spec, lead, carrier }) {
  $('#play') && ($('#play').hidden = true);
  setViewBasis(round.attack === 0 ? 1 : -1);
  camInit = false;
  buildRoster(); paintUI(); $('#feed').replaceChildren();
  if (practice) feed(`Practice · Bot 1 plays ${names.opponent}'s five. Not shared, not scored.`, 'key');
  if (contest) feed(`Scored run ${contest.n} of ${contest.of} · same lineups and Bot 1 for everyone`, 'key');
  const sideText = round.attack === 0 ? 'You attack · plant the bag' : 'You defend · stop the plant';
  $('#round-label').textContent = (round.deciding ? 'Deciding round' : `Round ${round.n}`) + (practice ? ' · Practice' : contest ? ` · Scored run ${contest.n}/${contest.of}` : ''); $('#round-side').textContent = sideText;
  $('#clock').textContent = fmt(round.clock);
  banner(round.deciding ? 'Deciding round' : `Round ${round.n}`, round.attack === 0 ? 'You attack' : 'You defend', lead ? 'Lead the push. ' + T(carrier) + ' has the bag.' : spec.explain, '3');
  incoming.length = 0; setPreview(null); moveArmed = false;
  // prompts show once per side: attack (move, fire, objective) and then defend (only the objective is new)
  const seen = (s) => localStorage.getItem(`bb:coach:${s}`) === 'done';
  coach.on = !seen(round.attack === 0 ? 'attack' : 'defend'); coach.obj = false; coach.t = 0; coach.hideAt = 0;
  if (seen('attack') || seen('defend')) { coach.moved = 99; coach.fired = true; coach.candle = true; }
  paintCoach();
}
/** The arena moved control to u: marker and labels follow, and every label repaints now so nothing disagrees for a frame. */
function controlled(u) {
  if (shownMe && shownMe !== u && shownMe.chevron) { shownMe.chevron.visible = false; shownMe.tag.classList.remove('me'); }
  shownMe = u; if (u.chevron) { u.chevron.visible = true; u.tag.classList.add('me'); }
  if (round) paintHud(); else paintUI();
}

const pageId = Math.random().toString(36).slice(2, 8);
function saveHistory(mvp) {
  const id = contest ? `run:${contest.runId}` : `${roomId}:${pageId}:${matchNo}`;
  let list = []; try { list = JSON.parse(localStorage.getItem('bb:history') || '[]'); } catch {}
  list = (Array.isArray(list) ? list : []).filter((x) => x?.id !== id);
  list.unshift({ id, at: Date.now(), kind: contest ? 'scored' : practice ? 'practice' : 'solo', won: match.winner === 0, score: [...match.score],
    squad: teams[0].map((c) => ({ t: c.ticker, art: c.art || null, mint: c.live?.mint ?? null })), mvp: { t: mvp.m?.card.ticker ?? null, art: mvp.m?.card.art ?? null, line: mvp.line }, plays: match.rounds.reduce((n, r) => n + (r.plays?.length ?? 0), 0),
    rounds: match.rounds.map((r) => ({ n: r.n, a: r.attack, w: r.winner, why: r.why })), you: { ...A.you } });
  localStorage.setItem('bb:history', JSON.stringify(list.slice(0, 20)));
}
/**
 * Counts down on a result button and then presses it, so the match keeps flowing without a click. The count pauses
 * while the tab is hidden and stops for good if the result dialog closes or `stopAuto()` is called (Leave run).
 */
let autoTimer = 0;
const AUTO_NEXT_SEC = 5, AUTO_BOARD_SEC = 6;
function stopAuto() { clearInterval(autoTimer); autoTimer = 0; }
function autoPress(b, secs, label, show = (n) => { b.textContent = `${label} · ${n}`; }) {
  stopAuto(); let n = secs;
  const tick = () => {
    if (!b.isConnected || !$('#result').open) return stopAuto();
    if (document.hidden) return;
    if (n <= 0) { stopAuto(); b.click(); return; }
    show(n); n--;
  };
  tick(); autoTimer = setInterval(tick, 1000);
}
function roundOver({ last, next, won }) {
  stopAuto();
  input.act = false; input.fire = input.mouseFire = false;
  sfx(won ? 'win' : 'lose');
  setPreview(null); moveArmed = false; incoming.length = 0;
  if (match.rounds.length >= 2) { localStorage.setItem('bb:coach:attack', 'done'); localStorage.setItem('bb:coach:defend', 'done'); }
  const decisive = A.decisive, you = A.you;
  $('#result').classList.toggle('won', won); $('#result').classList.toggle('lost', !won);
  $('#result-kicker').textContent = (contest ? `Scored run ${contest.n} of ${contest.of} · ` : practice ? 'Practice · ' : '') + (match.over ? 'Match over' : round.deciding ? 'Deciding round' : `Round ${round.n} result`);
  $('#result-title').textContent = match.over ? (match.winner === 0 ? 'You win Bag Breach' : 'Bot 1 wins Bag Breach') : (won ? `You take round ${round.n}` : `Bot 1 takes round ${round.n}`);
  $('#result-score').innerHTML = `<span>You</span> <b>${match.score[0]}</b><i>–</i><b>${match.score[1]}</b> <span>Bot 1</span>`;
  $('#result-why').textContent = round.why;
  $('#result-play').textContent = last.summary || (decisive ? `${match.over ? 'Deciding play' : 'Key play'}: ${decisive}` : '');
  const shown = match.over ? match.rounds.flatMap((r) => r.plays ?? []) : last.plays;
  $('#result-plays').hidden = !shown.length;
  const grouped = []; for (const p of shown) { const g = grouped.find((x) => x.title === p.title && x.n === p.n); if (g) g.more++; else grouped.push({ ...p, more: 0 }); }
  $('#result-plays').innerHTML = shown.length ? `<h3>${match.over ? 'Plays that counted' : 'Plays this round'}</h3><ol>${grouped.slice(-6).map((p) => `<li><b>${esc(p.title)}${p.more ? ` ×${p.more + 1}` : ''}</b> <span>${esc(p.text)}${p.more ? ` <small>+${p.more} more like it</small>` : ''}</span>${match.over ? ` <small>R${p.n}</small>` : ''}</li>`).join('')}</ol>` : '';
  $('#result-rounds').innerHTML = match.rounds.map((r) => `<li class="${r.winner === 0 ? 'won' : 'lost'}"><b>${r.deciding ? 'Deciding round' : `Round ${r.n}`}</b> · ${r.attack === 0 ? 'you attacked' : 'you defended'} · ${r.winner === 0 ? 'won' : 'lost'} · ${esc(r.why)} <small>${r.survivors[0]} of yours and ${r.survivors[1]} of Bot 1's left standing</small></li>`).join('');
  document.querySelectorAll('#result [data-temp]').forEach((x) => x.remove());
  const mvpBox = $('#result-mvp'), table = $('#result-table');
  mvpBox.hidden = table.hidden = !match.over; $('#result-contest').hidden = true;
  if (match.over) {
    const mvp = A.coinOfMatch();
    mvpBox.innerHTML = `${mvp.m ? `<button type="button" class="mvp-art" id="mvp-art" aria-label="Coin of the match: $${esc(mvp.m.card.ticker)}">${mvp.m.card.art ? `<img src="${esc(mvp.m.card.art)}" alt="">` : '<span class="art"></span>'}</button>` : ''}<div><small>Coin of the match</small><b>${esc(mvp.line)}</b><span>${esc(mvp.why)}</span></div>`;
    let taps = 0; $('#mvp-art')?.addEventListener('click', (e) => { if (++taps === 5) { e.currentTarget.classList.add('spin'); e.currentTarget.title = 'gm'; } });
    const ours = [...A.mstats.values()].filter((m) => m.side === 0).sort((x, y) => y.plays.length - x.plays.length || y.kills - x.kills || y.dmg - x.dmg);
    table.querySelector('tbody').innerHTML = ours.map((m) => `<tr class="${mvp.m === m ? 'mvp' : ''}"><th scope="row">${m.card.art ? `<img src="${esc(m.card.art)}" alt="">` : '<span class="art"></span>'}<span><b>$${esc(m.card.ticker)}</b><small>${esc(m.role.label)}</small></span></th><td>${m.kills}</td><td>${Math.round(m.dmg)}</td><td>${[m.plants ? `${m.plants} plant${m.plants > 1 ? 's' : ''}` : '', m.defuses ? `${m.defuses} defuse${m.defuses > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ') || '–'}</td><td>${m.plays.length || '–'}</td></tr>`).join('')
      + `<tr class="you-row"><th scope="row" colspan="5">You, in control: ${you.hits} of ${you.shots} attacks hit · ${you.kills} takedown${you.kills === 1 ? '' : 's'} · ${Math.round(you.dmg)} damage${you.plants ? ` · ${you.plants} plant${you.plants > 1 ? 's' : ''}` : ''}${you.defuses ? ` · ${you.defuses} defuse${you.defuses > 1 ? 's' : ''}` : ''}</th></tr>`;
    saveHistory(mvp);
  }
  const actions = $('#result-actions'); actions.replaceChildren();
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = `btn ${cls}`; b.textContent = label; b.onclick = fn; actions.append(b); return b; };
  if (next) {
    const p = document.createElement('p'); p.className = 'muted'; p.textContent = next.explain; $('#result-rounds').after(p); p.dataset.temp = '1';
    btn(contest ? 'Leave run' : 'Back to Lineup', '', () => { stopAuto(); go.textContent = startLabel; askLeave(true); });
    const startLabel = next.deciding ? 'Play deciding round' : `Start round ${next.n}`;
    const go = btn(startLabel, 'primary', () => { stopAuto(); closeDialog($('#result')); act(['next']); });
    go.focus();
    // the next round starts on its own after a short count; the button starts it sooner
    autoPress(go, AUTO_NEXT_SEC, startLabel);
  } else if (contest) {
    submitRun();
  } else {
    btn('Match history', '', () => openHistory());
    btn('Back to Lineup', '', () => leave());
    btn('Draft Again', '', () => draftAgain());
    btn('Rematch', 'primary', () => { closeDialog($('#result')); matchNo++; A.rematch(); sync(); score(); }).focus();
  }
  score();
  openDialog($('#result'));
}
/** Scored runs: send the input log (and the browser's own read of the rounds); the server replays the log and scores what it finds. */
async function submitRun() {
  const box = $('#result-contest'), actions = $('#result-actions');
  box.hidden = false; box.className = 'result-contest'; box.innerHTML = '<b>Sending your run to be checked…</b>';
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = `btn ${cls}`; b.textContent = label; b.onclick = fn; actions.append(b); return b; };
  const report = { winner: match.winner, rounds: match.rounds.map(({ n, attack, deciding, winner, why, survivors, clockLeft, duration }) => ({ n, attack, deciding, winner, why, survivors, clockLeft, duration })) };
  actions.replaceChildren();
  try {
    const r = await fetch(`/api/contest/runs/${encodeURIComponent(contest.runId)}/finish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: contest.token, report, log: A.log }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.message || 'The server did not take the result.'), { code: j.error });
    const sc = j.run.score, mine = j.view.me;
    box.innerHTML = `<p><b>Scored run ${contest.n} of ${contest.of}: ${sc.win ? 'win' : 'loss'}, ${sc.points} points</b>${j.run.state === 'flagged' ? ' · held for organizer review' : j.run.state === 'void' ? ' · not accepted (scored as a loss)' : ''}</p>
      <p class="rank">Provisional rank <b>#${mine.rank ?? '–'}</b> of ${j.view.entrants} · ${mine.wins} win${mine.wins === 1 ? '' : 's'} · ${mine.points} points · ${mine.left} scored run${mine.left === 1 ? '' : 's'} left</p>
      <p class="sim">${j.run.verified ? 'Checked on the server: it replayed your inputs and got this result.' : 'The server could not confirm this run from its inputs, so an organizer will review it.'}${j.view.preview ? ' Test server · nothing is paid here.' : ''}</p>`;
    contest.left = mine.left;
    // the run is in: head to the leaderboard on a short count, unless the player picks something first
    const board = btn('Leaderboard', 'primary', () => { stopAuto(); location.href = '/leaderboard.html'; });
    if (mine.left > 0 && j.view.status === 'live') btn(`Next scored run · ${mine.left} left`, '', () => { stopAuto(); nextScoredRun(); });
    else btn('Back to Home', '', () => { stopAuto(); location.href = '/'; });
    board.focus();
    autoPress(board, AUTO_BOARD_SEC, 'Leaderboard', (n) => { board.textContent = `Leaderboard in ${n}`; });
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
function score() {
  const el = $('#score');
  el.innerHTML = `<span>${esc(names[0])}</span> <b>${match.score[0]}</b><i>–</i><b>${match.score[1]}</b> <span>${esc(names[1])}</span>`;
  el.setAttribute('aria-label', `Score: ${names[0]} ${match.score[0]}, ${names[1]} ${match.score[1]}`);
}

// ======================= COMBAT =======================
// Shot feedback: a solid tracer (thicker when it lands), a muzzle flash, and an impact that says what happened:
// a burst on a hit, a dust puff on a miss, a chip off cover or a wall when the shot was blocked.
const tracers = []; const sparks = [];
const tracerGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true); tracerGeo.rotateX(Math.PI / 2);
const sphereGeo = new THREE.SphereGeometry(1, 10, 8);
const SHOT_COL = { 0: 0x1fa35a, 1: 0xe0782a, atMe: 0xff3b2f };
function tracer(a, b, color, thick) {
  const p = V(a, 1.05), q = V(b, 1.0), len = p.distanceTo(q); if (len < .05) return;
  const m = new THREE.Mesh(tracerGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .95, depthWrite: false }));
  m.position.copy(p).lerp(q, .5); m.lookAt(q); m.scale.set(thick, thick, len); scene.add(m); tracers.push({ line: m, t: .14, t0: .14 });
}
function spark(at, color, size = .16, life = .22, y = 1) {
  const m = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false }));
  m.position.copy(at).setY(y); m.scale.setScalar(size); scene.add(m); sparks.push({ m, t: life, t0: life, size });
}
function floatText(at, text, cls) {
  if (!round) return;
  const v = V(at, 2.2).project(camera); if (v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) return;
  const el = document.createElement('span'); el.className = `bb-float ${cls}`; el.textContent = text;
  el.style.left = `${(v.x * .5 + .5) * canvas.clientWidth + (Math.random() - .5) * 18}px`; el.style.top = `${(-v.y * .5 + .5) * canvas.clientHeight}px`;
  $('#labels').append(el); setTimeout(() => el.remove(), 850);
}
// incoming fire on the coin you control: edge flash on a hit and arrows pointing at the shooter
const incoming = [];
function underFire(from, hit) {
  const prev = incoming.find((x) => x.from.distanceTo(from) < 1.5);
  if (prev) { prev.t = 1.4; prev.from.copy(from); } else incoming.push({ from: V(from, 0), t: 1.4 });
  if (hit) { const h = $('#hurt'); h.classList.add('on'); setTimeout(() => h.classList.remove('on'), 110); }
}
const pings = [];
function ping(at, color) {
  const m = new THREE.Mesh(new THREE.RingGeometry(.5, .7, 40), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true }));
  m.rotation.x = -Math.PI / 2; m.position.copy(at).setY(.06); scene.add(m); pings.push({ m, t: 1.2 });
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
// seconds until a Red Sweep lands, on the ring itself; it says MOVE when the coin you control is inside
function teleLabel(u) {
  if (!u.teleLabel) { u.teleLabel = document.createElement('span'); u.teleLabel.className = 'bb-tele'; $('#labels').append(u.teleLabel); }
  const v = V(u.candleAim, .3).project(camera), el = u.teleLabel;
  el.hidden = v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1; if (el.hidden) return;
  el.style.left = `${(v.x * .5 + .5) * canvas.clientWidth}px`; el.style.top = `${(-v.y * .5 + .5) * canvas.clientHeight}px`;
  const inside = !!me?.alive && me.pos.distanceTo(u.candleAim) < u.loadout.radius;
  el.textContent = `${inside ? 'Move · ' : ''}${Math.max(0, u.candle.t).toFixed(1)} s`; el.classList.toggle('in', inside);
}
function clearTelegraph(u) { u.teleLabel?.remove(); u.teleLabel = null; if (!u.telegraph) return; scene.remove(u.telegraph); u.telegraph.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); u.telegraph = null; }

// ======================= WHAT THE ARENA SHOWS =======================
// The simulation calls these as things happen. They draw, play sounds and write the feed; none of them feeds back into it.
function shotFx(u, end, { kind, atMe, mine }) {
  const col = atMe ? SHOT_COL.atMe : SHOT_COL[u.side];
  tracer(u.pos, end, col, kind === 'hit' ? .055 : .03);
  if (kind === 'wall') { spark(end, 0xb8b9ad, .1, .25); if (mine) floatText(end, 'Wall', 'blocked'); }
  else if (kind === 'cover') { spark(end, 0xe6ba87, .14, .3, .9); if (mine || atMe) floatText(end, 'Cover', 'blocked'); }
  else if (kind === 'miss') { if (mine) floatText(end, 'Miss', 'miss'); else spark(end, 0x8b8f86, .12, .3, .15); }
}
function candleShotFx(u, end, { kind, lands, covered, block }) {
  tracer(u.pos, end, CANDLE, kind === 'wick' ? .05 : .075);
  if (!lands) { if (covered) { if (block) spark(block, 0xe6ba87, .14, .3, .9); } else spark(end, 0x8b8f86, .12, .3, .15); return; }
  dropCandle(end, kind === 'wick' ? 1 : .8, .4);
}
function eliminatedFx(t) {
  clearTelegraph(t);
  t.bodyMat.color.setHex(COL.out); t.coinGroup.position.y = .12; t.coinGroup.rotation.set(-Math.PI / 2, 0, 0); t.body.visible = false; t.facing.visible = false; t.base.material.opacity = .25; t.chevron.visible = false;
  t.tag.classList.add('out');
  if (!reduced) ping(t.pos, t.side === 0 ? COL.sand : 0xff3b4d);
}
let playT = 0;
/** A play by one of your coins: a callout (the big one when it is the coin you control). */
function showPlay(u, title, text) {
  if (u === me) { knockout(title, text, 'play'); return; }
  const el = $('#play'); if (!el) return;
  el.innerHTML = `${u.card.art ? `<img src="${esc(u.card.art)}" alt="">` : '<span class="art"></span>'}<span><small>${esc(title)} · ${esc(u.role.label)}</small><b>${esc(text)}</b></span>`;
  el.hidden = false; el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
  clearTimeout(playT); playT = setTimeout(() => { el.hidden = true; }, reduced ? 1600 : 2600);
  if (!reduced) ping(u.pos, COL.mint);
}
const FX_HOOKS = {
  feed: (text, cls) => feed(text, cls),
  sfx: (k) => sfx(k),
  makeUnit: (u) => { makeView(u); },
  clearUnits: (list) => clearUnits(list),
  roundStart: (info) => roundStart(info),
  roundOver: (info) => roundOver(info),
  controlled: (u) => controlled(u),
  changed: () => paintHud(),
  ping: (at, color, soft) => { if (!(soft && reduced)) ping(at, color); },
  bagPass: (a, b) => { tracer(a, b, 0xe6ba87, .07); spark(b, 0xe6ba87, .3, .4, 1.2); ping(b, COL.sand); },
  coach: (k) => { if (k === 'fired') coach.fired = true; else if (k === 'candle') coach.candle = true; },
  muzzle: (at, mine) => { if (!reduced || mine) spark(at, 0xfff1c9, .13, .07, 1.05); },
  shot: shotFx,
  candleShot: candleShotFx,
  attackWhy: (text) => attackWhy(text),
  learned: (k) => learned(k),
  hurt: (t, by, dmg, tMe, byMe) => { spark(t.pos, tMe ? 0xff6a4d : t.side === 0 ? 0xffd0a0 : 0xd8ffe4, .22, .26); if (tMe || byMe) { sfx('hit'); floatText(t.pos, `-${Math.round(dmg)}`, tMe ? 'hurt' : 'mine'); } },
  eliminated: (t) => eliminatedFx(t),
  knockout: (kicker, text, kind) => knockout(kicker, text, kind),
  sweep: (c, r) => { for (let k = 0; k < 5; k++) { const a = k / 5 * Math.PI * 2; dropCandle(V(c).add(new THREE.Vector3(Math.cos(a) * r * .55, 0, Math.sin(a) * r * .55)), 1.2, .5); } dropCandle(c, 2.4, .7); ping(c, CANDLE); },
  play: (u, title, text) => showPlay(u, title, text),
  planted: (pos) => ping(pos, COL.bad),
  prep: (n) => { $('#banner-count').textContent = String(n); },
  live: () => { banner('', '', ''); feed(round.attack === 0 ? 'Go · carry the bag to Site A or B' : 'Go · hold both sites', 'key'); },
  underFire: (from, hit) => underFire(from, hit),
};
/** Every hook first refreshes the names (a hook can fire right after the arena replaced the round or the coin in control). */
const FX = Object.fromEntries(Object.entries(FX_HOOKS).map(([k, f]) => [k, (...a) => { sync(); return f(...a); }]));

// ======================= PASSING THE BAG =======================
function passLabel() {
  if (!me?.alive || !round || round.attack !== 0 || round.phase !== 'live') return '';
  if (bag.carrier === me) { const t = A.passTarget(); return t ? `Pass bag to $${t.card.ticker}` : ''; }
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
      const t = A.passTarget(), sq = A.squadWith();
      if (!A.qa.oldEscort && sq.of >= 2 && sq.n < Math.min(2, sq.of)) return `Next · squad catching up · ${sq.n} of ${sq.of} with you`;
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
const isLearned = (k) => localStorage.getItem(`bb:learned:${k}`) === '1';
function learned(k) { if (!isLearned(k)) { localStorage.setItem(`bb:learned:${k}`, '1'); paintLearn(); } }
function paintLearn() {
  const el = $('#learn-attack'), show = !!round && round.phase === 'live' && me?.alive && !isLearned('attack') && (!coach.on || coach.moved > 2.5) && !document.querySelector('dialog[open]');
  el.hidden = !show; document.body.classList.toggle('learning-attack', show);
  if (show) { const t = touchUI ? 'Tap <b>Attack</b> to hit the enemy in the red ring' : '<b>Attack</b>: click the arena or press <b>Space</b>. The red ring shows who you will hit.'; if (el.innerHTML !== t) el.innerHTML = t;
    const btn = touchUI ? $('#fire') : $('#attack'), r = btn?.getBoundingClientRect();
    if (r?.width) { el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, r.left + r.width / 2 - el.offsetWidth / 2))}px`; el.style.right = 'auto'; el.style.bottom = `${innerHeight - r.top + 12}px`; el.style.setProperty('--tip', `${r.left + r.width / 2 - parseFloat(el.style.left) - 8}px`); }
  }
}
let whyUntil = 0;
function attackWhy(text) { const el = $('#attack-why'); el.textContent = text; whyUntil = text ? performance.now() + 1600 : 0; el.classList.toggle('on', !!text); document.body.classList.toggle('why-on', !!text); }
function paintAttack() {
  if (!me) return;
  const ready = me.alive && me.cd <= 0 && !me.acting && me.candle.phase === 'ready' && round?.phase !== 'prep';
  const left = me.alive ? Math.min(1, me.cd / me.role.fireEvery) : 1;
  for (const b of [$('#attack'), $('#fire')]) { b.classList.toggle('ready', ready); b.style.setProperty('--cd', String(left)); b.classList.toggle('locked', !!aimLock); }
  if (whyUntil && performance.now() > whyUntil) attackWhy('');
  paintLearn();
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
  aimLock = live ? A.assistTarget(me, touchUI ? null : me.aim, touchUI ? Math.PI : fp ? .2 : input.aimValid ? .42 : 1.1) : null;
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
const pairNames = (spots) => spots.filter((x) => x[2]).map((x) => T(x[0])).join(' and ');
function setPreview(point) {
  preview.point = point; preview.spots = point ? A.moveSpots(point) : null;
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
  if (moveArmed && !touchUI && input.aimValid && (!preview.at || now - preview.at > .15)) { preview.at = now; preview.spots = A.moveSpots(input.aim.clone()); preview.point = input.aim.clone(); }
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
let uiAt = 0;
/**
 * This step's player input, the way the arena reads it: [mx, mz, aimMode, ax, az, fire, act] in world terms. Keys and
 * the stick are screen-relative, turned into the ground through the view basis here, so the arena never needs the camera.
 */
function buildFrame() {
  let kf = 0, kr = 0;
  if (input.keys.has('w') || input.keys.has('arrowup')) kf += 1;
  if (input.keys.has('s') || input.keys.has('arrowdown')) kf -= 1;
  if (input.keys.has('a') || input.keys.has('arrowleft')) kr -= 1;
  if (input.keys.has('d') || input.keys.has('arrowright')) kr += 1;
  const fpOn = camMode === 'first' && mode === 'follow', F = fpOn ? fpForward() : camF.clone(), Rt = new THREE.Vector3(-F.z, 0, F.x);
  const dir = F.clone().multiplyScalar(kf).addScaledVector(Rt, kr);
  // the stick is screen-space too: x to the right, y down
  if (dir.lengthSq()) dir.normalize(); dir.addScaledVector(camR, input.stick.x).addScaledVector(camF, -input.stick.y); if (dir.length() > 1) dir.normalize();
  let aim = [AIM.none, 0, 0];
  if (fpOn) { const f = fpForward(); aim = [AIM.dir, f.x, f.z]; if (me) { input.aim.copy(V(me.pos, 0)).addScaledVector(f, 9); input.aimValid = true; } }
  else if (input.aimValid && !touchUI) aim = [AIM.point, input.aim.x, input.aim.z];
  return [dir.x, dir.z, ...aim, input.fire || input.mouseFire ? 1 : 0, input.act ? 1 : 0];
}
function step() {
  const f = buildFrame();
  A.step(f); sync();
  if (!round || round.phase === 'prep' || A.halted) return;
  // first-round prompts tick off from what you did
  if (me?.alive && Math.hypot(f[0], f[1]) > .2) coach.moved += me.vel.length() * SIM_STEP;
  coach.t += SIM_STEP;
  if (!coach.obj && (round.attack === 0 ? (bag.carrier?.side === 0 && inSite(bag.carrier.pos)) || bag.state === 'planted' : coach.t > 14 || (me?.alive && inSite(me.pos)))) coach.obj = true;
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
    u.g.position.set(u.pos.x, 0, u.pos.z);
    // a Red Sweep windup shows as a filling ring where it will land
    const winding = u.alive && u.candle.phase === 'windup' && u.loadout.kind === 'sweep' && u.candleAim;
    if (winding && !u.telegraph) { u.telegraph = telegraphMesh(u.loadout.radius); u.telegraph.position.set(u.candleAim.x, 0, u.candleAim.z); scene.add(u.telegraph); }
    if (!winding && u.telegraph) clearTelegraph(u);
    if (u.telegraph) { const p = 1 - u.candle.t / u.loadout.windup; u.telegraph.userData.fill.material.opacity = .12 + p * .3; u.telegraph.userData.fill.scale.setScalar(Math.max(.05, p)); teleLabel(u); }
    const visible = u.side === 0 || !u.alive || now - u.seenAt < .35 || mode === 'debug';
    const fpv = camMode === 'first' && mode === 'follow' && me?.alive;
    u.g.visible = visible && !(fpv && (u === me || (u.side === 0 && u.pos.distanceTo(me.pos) < 2.2)));
    u.facing.rotation.y = Math.atan2(u.aim.x, u.aim.z);
    if (u.alive) { u.coinGroup.rotation.set(-.5, camYaw, 0); u.coinGroup.position.y = 1.72 + (reduced ? 0 : Math.sin(now * 7 + u.i) * (u.vel.length() > .5 ? .05 : .015)); }
    u.bodyMat.emissive?.setHex(u.flash > 0 ? 0x666666 : 0x000000);
    // a short squash on a hit: readable at a glance, off with reduced effects
    const k = 1 + (reduced ? 0 : u.punch ?? 0) * 1.5; u.body.scale.set(k, 2 - k, k); if (u.alive) u.coinGroup.scale.setScalar(1.2 * k);
    u.base.scale.setScalar(u === me ? 1.25 : 1);
    if (u === me && u.alive) u.chevron.position.y = 2.65 + (reduced ? 0 : Math.sin(now * 4) * .08);
    u.bag.visible = bag.carrier === u;
    u.halo.visible = bag.carrier === u && u.alive && visible; if (u.halo.visible) u.halo.rotation.z = now * 1.2;
    const v = V(u.pos, u.alive ? 2.55 : .9).project(camera);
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
    const w = canvas.clientWidth, h = canvas.clientHeight, c = V(me.pos, 1).project(camera), cx = (c.x * .5 + .5) * w, cy = (-c.y * .5 + .5) * h;
    incoming.forEach((inc, k) => {
      const s = V(inc.from, 1).project(camera), a = Math.atan2((-s.y * .5 + .5) * h - cy, (s.x * .5 + .5) * w - cx), r = 74;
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
    if (u.side === 1 && u.alive && now - u.seenAt > .35) { const m = A.memory[0].get(u); if (m) { mg.strokeStyle = '#e0782a99'; mg.strokeRect(X(m.pos.x, m.pos.z) - 3, Z(m.pos.x, m.pos.z) - 3, 6, 6); } continue; }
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
  const ia = A.interactState(me); const act = $('#act'); act.textContent = ia.label; act.disabled = !ia.can; act.classList.toggle('ready', ia.can);
  paintUI();
}
let last = performance.now(), fpsAcc = 0, fpsN = 0, timeScale = 1;
const clk = simClock();
function frame(t) {
  const dtReal = Math.min(.1, (t - last) / 1000); last = t; fpsAcc += dtReal; fpsN++;
  // fixed 60 Hz sim steps; a pause (any open menu or dialog) stops them and resumes without a jump
  clk.paused = !A || A.halted || !!document.querySelector('dialog[open]');
  for (let n = clk.frame(dtReal, timeScale); n > 0; n--) step();
  if (A) sync();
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
/** Orders go to the arena as logged events (it quantizes a Move mark), then the order UI resets. */
function orderOthers(kind, point, all = false, regroup = false) {
  if (!me) return;
  act(['ord', kind, point?.x ?? 0, point?.z ?? 0, all ? 1 : 0, regroup ? 1 : 0]);
  setPreview(null); moveArmed = false; paintUI();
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
  if (camMode === 'first' && mode === 'follow' && e.pointerType === 'mouse') { if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.()?.catch?.(() => {}); if (e.button === 0) { input.mouseFire = true; act(['tap']); } if (e.button === 2) orderOthers('move', input.aim.clone(), e.shiftKey); return; }
  if (e.pointerType === 'mouse' && e.button === 0) { input.mouseFire = true; act(['tap']); if (p) { input.aim.copy(p); input.aimValid = true; } }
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
$('#pass').onclick = () => act(['pass']);
$('#regroup').onclick = () => orderOthers('escort', null, false, true);
// the Attack button fires once per press, same as a click on the arena or Space
$('#attack').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); act(['tap']); });
$('#attack').addEventListener('click', (e) => { if (e.detail === 0) act(['tap']); });
$('#candle').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); act(['candle']); });
$('#candle').addEventListener('click', (e) => { if (e.detail === 0) act(['candle']); });
const typing = () => document.activeElement?.tagName === 'INPUT' || [...document.querySelectorAll('dialog')].some((d) => d.open);
addEventListener('keydown', (e) => {
  if (typing()) return;
  const k = e.key.toLowerCase();
  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  input.keys.add(k);
  if (k === ' ') { input.fire = true; if (!e.repeat) act(['tap']); }
  if (k === 'e') input.act = true;
  if (/^[1-5]$/.test(k)) act(['sw', Number(k) - 1]);
  if (k === 'z' && !e.repeat && me) orderOthers('move', input.aimValid ? input.aim.clone() : me.pos.clone().addScaledVector(me.aim, 6), e.shiftKey);
  if (k === 'x' && !e.repeat) orderOthers('hold');
  if (k === 'c' && !e.repeat) orderOthers('escort', null, false, true);
  if (k === 'f' && !e.repeat) act(['pass']);
  if (k === 'q' && !e.repeat) act(['candle']);
  if (k === 'g' && !e.repeat && me && bag?.carrier === me) act(['drop']);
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
$('#roster').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) act(['sw', Number(b.dataset.i)]); });
document.querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => {
  const kind = b.dataset.order;
  if (kind === 'move') { moveArmed = !moveArmed; if (!moveArmed) setPreview(null); else feed(touchUI ? 'Tap the field or minimap to place the marks, then Send' : 'Click where two teammates should go (Shift-click: all four)', 'mine'); paintUI(); return; }
  orderOthers(kind);
}));
$('#drop').onclick = () => { if (me && bag?.carrier === me) act(['drop']); };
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
  const hold = (el, key) => { el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.setPointerCapture(e.pointerId); input[key] = true; if (key === 'fire') act(['tap']); el.classList.add('on'); }); const off = () => { input[key] = false; el.classList.remove('on'); }; el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); };
  hold($('#fire'), 'fire'); hold($('#act'), 'act');
}

// ======================= DIALOGS / NAV =======================
let returnFocus = null;
const clearInput = () => { input.keys.clear(); input.fire = input.act = input.mouseFire = false; input.stick?.set(0, 0); const k = $('#stick-knob'); if (k) k.style.transform = ''; document.querySelectorAll('.bb-fire.on, .bb-act.on').forEach((x) => x.classList.toggle('on', false)); };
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
  A = createArena({ teams, seed: contest ? contest.seed : null, lead: !contest, touch: touchUI, record: !!contest, fx: FX });
  A.start(); sync(); score();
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
  get shots() { return A?.shotStats; },
  get offMap() { return offMapShare(); }, get cam() { return camMode; },
  get tags() { return units.filter((u) => u.tag.style.display !== 'none').map((u) => u.card.ticker); },
  feedLog,
  get hud() { return { next: $('#next-line').textContent, bag: $('#bag-line').textContent, escort: $('#escort-who').textContent, pass: $('#pass').hidden ? '' : $('#pass').textContent.trim(), coach: !$('#coach').hidden, help: $('#help').open, carrier: bag?.carrier?.card.ticker ?? null, me: me?.card.ticker }; },
  get orders() { return units.filter((u) => u.side === 0).map((u) => ({ i: u.i, t: u.card.ticker, order: u.order.kind, anchor: u.order.kind === 'escort' && u !== me ? A.escortAnchor(u)?.card.ticker : null })); },
  get steps() { return A?.steps; }, get log() { return A?.log ?? null; },
  sites: SITES, sees: (a, b) => sees({ x: a[0], z: a[1] }, { x: b[0], z: b[1] }),
  // no test helpers in a scored run
  qa: new URLSearchParams(location.search).has('qa') && !contest ? {
    teleport(side, i, x, z) { A.teleport(side, i, x, z); },
    hp(side, i, v) { A.setHp(side, i, v); },
    freezeBots(on = true, side = 1) { for (const u of A.units) if (u.side === side) u.role = { ...u.role, speed: on ? 0 : arenaRole(u.card.role).speed, range: on ? 0 : arenaRole(u.card.role).range }; },
    clock(v) { A.setClock(v); },
    speed(k) { timeScale = k; }, oldEscort(on = true) { A.qa.oldEscort = on; }, noScreen(on = true) { A.qa.noScreen = on; }, noRoles(on = true) { A.qa.noRoles = on; },
    botSite(k) { A.botSite(k); },
    cam(m) { setCam(m); return camMode; }, noCandles(on = true) { A.qa.noCandles = on; }, yaw(a) { fpYaw = a; },
    candle(side, i, x, z) { return A.castAt(side, i, x, z); },
  } : undefined,
};
