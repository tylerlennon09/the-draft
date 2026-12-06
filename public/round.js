import * as THREE from 'three';
import { roundRole } from './round-roles.js';

// ---------- map ----------
const W = 40, H = 28; // world x in [-20,20], z in [-14,14], 1 cell = 1 unit
const covers = [ // [x, z, w, d, h]
  [-4, -6, 2, 6, 1.6], [-4, 6, 2, 6, 1.6], [3, 0, 3, 3, 2.2], [8, -10, 6, 1.5, 1.6], [8, 10, 6, 1.5, 1.6],
  [10, -3, 1.5, 4, 1.6], [10, 4, 1.5, 3, 1.6], [-11, -10, 4, 1.5, 1.2], [-11, 10, 4, 1.5, 1.2], [14, 0, 2, 4, 2.4],
];
const TERM = { A: new THREE.Vector3(16, 0, -8), B: new THREE.Vector3(16, 0, 8) };
const RELAY_HOME = new THREE.Vector3(-15, 0, 0);
const UPLOAD_S = 4, ROUND_S = 90, PAD_R = 1.8;

const blocked = new Uint8Array(W * H), solid = new Uint8Array(W * H);
const cell = (x, z) => [Math.floor(x + W / 2), Math.floor(z + H / 2)];
for (const [x, z, w, d] of covers) for (let i = 0; i < W; i++) for (let j = 0; j < H; j++) {
  const cx = i - W / 2 + .5, cz = j - H / 2 + .5;
  if (Math.abs(cx - x) < w / 2 + .6 && Math.abs(cz - z) < d / 2 + .6) blocked[j * W + i] = 1;
  if (Math.abs(cx - x) < w / 2 && Math.abs(cz - z) < d / 2) solid[j * W + i] = 1;
}
const free = (i, j) => i >= 0 && j >= 0 && i < W && j < H && !blocked[j * W + i];

function path(from, to) { // A* on the grid, 8 directions
  let [si, sj] = cell(from.x, from.z), [gi, gj] = cell(to.x, to.z);
  if (!free(gi, gj)) { let best = null, bd = 1e9; for (let i = 0; i < W; i++) for (let j = 0; j < H; j++) if (free(i, j)) { const d = (i - gi) ** 2 + (j - gj) ** 2; if (d < bd) { bd = d; best = [i, j]; } } [gi, gj] = best; }
  const key = (i, j) => j * W + i, g = new Map([[key(si, sj), 0]]), came = new Map(), open = [[0, si, sj]], seen = new Set();
  while (open.length) {
    open.sort((a, b) => a[0] - b[0]); const [, i, j] = open.shift(); const k = key(i, j);
    if (seen.has(k)) continue; seen.add(k);
    if (i === gi && j === gj) { const out = []; let c = k; while (c !== undefined) { out.push(new THREE.Vector3(c % W - W / 2 + .5, 0, Math.floor(c / W) - H / 2 + .5)); c = came.get(c); } out.reverse(); out[out.length - 1] = to.clone(); return out.length === 1 ? [to.clone()] : out.slice(1); }
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      if (!di && !dj) continue; const ni = i + di, nj = j + dj;
      if (!free(ni, nj) || (di && dj && (!free(i + di, j) || !free(i, j + dj)))) continue;
      const nk = key(ni, nj), ng = g.get(k) + (di && dj ? 1.414 : 1);
      if (ng < (g.get(nk) ?? 1e9)) { g.set(nk, ng); came.set(nk, k); const h = Math.max(Math.abs(ni - gi), Math.abs(nj - gj)) + .414 * Math.min(Math.abs(ni - gi), Math.abs(nj - gj)); open.push([ng + h, ni, nj]); }
    }
  }
  return [to.clone()];
}
function sight(a, b) { const n = Math.ceil(a.distanceTo(b) * 3); for (let s = 1; s < n; s++) { const p = a.clone().lerp(b, s / n); const [i, j] = cell(p.x, p.z); if (solid[j * W + i]) return false; } return true; }

// ---------- scene ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.shadowMap.enabled = false;
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x181b19);
const camera = new THREE.PerspectiveCamera(45, 1, .1, 200); camera.position.set(0, 38, 24); camera.lookAt(0, 0, 1); // the squad panel has its own column, so the whole map stays visible
scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x30281f, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-10, 30, 12); sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -25, right: 25, top: 20, bottom: -20 }); sun.shadow.mapSize.set(2048, 2048); scene.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshStandardMaterial({ color: 0x29302b }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
const grid = new THREE.GridHelper(40, 40, 0x3a4048, 0x33383f); grid.scale.z = H / W; grid.position.y = .01; scene.add(grid);
const coverMat = new THREE.MeshStandardMaterial({ color: 0x6b7280 });
for (const [x, z, w, d, h] of covers) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), coverMat); m.position.set(x, h / 2, z); m.castShadow = m.receiveShadow = true; scene.add(m); }
const wallMat = new THREE.MeshStandardMaterial({ color: 0x3d434b });
for (const [x, z, w, d] of [[0, -14.25, 40.5, .5], [0, 14.25, 40.5, .5], [-20.25, 0, .5, 28.5], [20.25, 0, .5, 28.5]]) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, .8, d), wallMat); m.position.set(x, .4, z); scene.add(m); }

function label(text, color = '#ece7dc') {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d');
  g.font = 'bold 34px system-ui'; g.textAlign = 'center'; g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, 8, 256, 48); g.fillStyle = color; g.fillText(text, 128, 44);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false })); s.scale.set(3.2, .8, 1); return s;
}
const pads = {};
for (const [k, p] of Object.entries(TERM)) {
  const pad = new THREE.Mesh(new THREE.CylinderGeometry(PAD_R, PAD_R, .1, k === "A" ? 32 : 4), new THREE.MeshStandardMaterial({ color: k === "A" ? 0x387052 : 0x98754e }));
  pad.position.copy(p).setY(.05); pad.userData.term = k; scene.add(pad);
  const post = new THREE.Mesh(new THREE.BoxGeometry(.6, 1.8, .6), new THREE.MeshStandardMaterial({ color: 0x6ee7b7, emissive: 0x135e48 })); post.position.copy(p).setY(.9); post.userData.term = k; scene.add(post);
  pads[k] = { pad, post };
}
const relayMesh = new THREE.Mesh(new THREE.OctahedronGeometry(.55), new THREE.MeshStandardMaterial({ color: 0xf2b84b, emissive: 0x7a4f00 }));
relayMesh.castShadow = true; scene.add(relayMesh);
const relayBeam = new THREE.Mesh(new THREE.CylinderGeometry(.08, .08, 6, 8), new THREE.MeshBasicMaterial({ color: 0xf2b84b, transparent: true, opacity: .45 })); scene.add(relayBeam);


const $ = (selector) => document.querySelector(selector);
const human = (unit) => unit.side === 0;
const alive = (unit) => unit.hp > 0;
const living = (side) => units.filter((unit) => unit.side === side && alive(unit));
const attackSide = () => round - 1;
const attack = (unit) => unit.side === attackSide();
const roster = $('#roster');
const dialog = $('#result');
const textureLoader = new THREE.TextureLoader();
const textures = new Map();
const tokens = new THREE.Group();
scene.add(tokens);
const routes = new THREE.Group();
scene.add(routes);
const bodyGeometry = new THREE.CylinderGeometry(.53, .63, 1.25, 16);
const badgeGeometry = new THREE.CircleGeometry(.64, 24);
const haloGeometry = new THREE.RingGeometry(.78, 1, 24);
const mint = 0xa7d9b5, sand = 0xe6ba87;
let teams, units = [], selected = new Set(), relay, round = 1, scores = [0, 0];
let clock, active, over, botAt, botTerminal, botSwitched, action = 'move', roundLog = [], decidingPlay, resultWhy, last = performance.now();

function texture(url) {
  if (!textures.has(url)) {
    const image = textureLoader.load(url);
    image.colorSpace = THREE.SRGBColorSpace;
    textures.set(url, image);
  }
  return textures.get(url);
}
function log(text) { $('#log').textContent = text; roundLog.push(text); }
function makeUnit(card, side, i, at) {
  const group = new THREE.Group(), color = side ? sand : mint;
  const body = new THREE.Mesh(bodyGeometry, new THREE.MeshStandardMaterial({ color }));
  body.position.y = .65;
  body.castShadow = true;
  const halo = new THREE.Mesh(haloGeometry, new THREE.MeshBasicMaterial({ color: mint, side: THREE.DoubleSide }));
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = .1;
  group.add(body, halo);
  if (card.art) {
    const image = new THREE.Mesh(badgeGeometry, new THREE.MeshBasicMaterial({ map: texture(card.art) }));
    image.rotation.x = -Math.PI / 2;
    image.position.y = 1.31;
    group.add(image);
  }
  const name = label(`${side ? 'BOT' : i + 1} ${card.ticker}`, side ? '#e6ba87' : '#a7d9b5');
  name.position.y = 2;
  group.add(name);
  group.position.copy(at);
  tokens.add(group);
  const role = roundRole(card.role);
  const unit = { ...role, card, side, i, group, body, halo, hp: 1 + (role.armor ?? 0), order: 'Hold',
    route: [], target: null, focus: null, aim: 0, recovery: 0, feedback: 'Ready' };
  body.userData.unit = unit;
  return unit;
}
function clearRoutes() {
  while (routes.children.length) {
    const line = routes.children[0];
    routes.remove(line);
    line.geometry.dispose();
    line.material.dispose();
  }
}
function updateRoutes() {
  clearRoutes();
  for (const unit of selected) {
    if (!unit.route.length) continue;
    const points = [unit.group.position, ...unit.route].map((p) => p.clone().setY(.16));
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: mint }));
    routes.add(line);
    const mark = new THREE.Mesh(new THREE.RingGeometry(.24, .39, 18), new THREE.MeshBasicMaterial({ color: mint, side: THREE.DoubleSide }));
    mark.rotation.x = -Math.PI / 2;
    mark.position.copy(points.at(-1));
    routes.add(mark);
  }
}
function resetRound() {
  for (const unit of units) {
    unit.group.traverse((el) => {
      if (el.isSprite) el.material.map.dispose();
      el.material?.dispose();
    });
  }
  tokens.clear();
  clearRoutes();
  selected.clear();
  relay = { pos: RELAY_HOME.clone(), carrier: null, state: 'Available', progress: 0, terminal: null };
  clock = ROUND_S;
  active = false;
  over = false;
  botAt = 0;
  botTerminal = null;
  botSwitched = false;
  action = 'move';
  roundLog = [];
  decidingPlay = '';
  resultWhy = '';
  units = teams.flatMap((cards, side) => cards.map((card, i) => {
    const x = side === attackSide() ? -17 : 12 + (i % 2) * 2;
    const z = side === attackSide() ? -4 + i * 2 : [-10, -6, 5, 9, 0][i];
    return makeUnit(card, side, i, new THREE.Vector3(x, 0, z));
  }));
  select([0]);
  $('#round').textContent = `Round ${round}/2 · ${round === 1 ? 'Attack' : 'Defend'}`;
  $('#score').textContent = `You ${scores[0]} · Bot ${scores[1]}`;
  $('#command').textContent = round === 1 ? 'Fetch Relay with one coin. Cover it with the others.' : 'Cover both terminals. The bot attacks on your first order.';
  log('Choose an order to start the round.');
}
function select(indices, toggle = false) {
  if (over) return;
  const candidates = living(0).filter((u) => indices.includes(u.i));
  if (!toggle) selected.clear();
  for (const unit of candidates) {
    if (toggle && selected.has(unit)) selected.delete(unit);
    else selected.add(unit);
  }
  paintControls();
  updateRoutes();
}
function destination(point, reserved = []) {
  const bounded = point.clone();
  bounded.x = THREE.MathUtils.clamp(bounded.x, -19.4, 19.4);
  bounded.z = THREE.MathUtils.clamp(bounded.z, -13.4, 13.4);
  const [i, j] = cell(bounded.x, bounded.z);
  const open = (p) => reserved.every((other) => other.distanceToSquared(p) > 1.3);
  if (free(i, j) && open(bounded)) return bounded;
  let best = bounded, d = Infinity;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!free(x, y)) continue;
    const candidate = new THREE.Vector3(x - W / 2 + .5, 0, y - H / 2 + .5);
    const distance = candidate.distanceToSquared(bounded);
    if (distance < d && open(candidate)) { d = distance; best = candidate; }
  }
  return best;
}
function plan(unit, order, point) {
  unit.order = order;
  if (!point) { unit.route = []; unit.target = null; return; }
  const target = destination(point);
  if (unit.target?.distanceTo(target) < .75 && unit.route.length) return;
  unit.target = target;
  unit.route = path(unit.group.position, target);
}
function formation(point, index, count) {
  if (count === 1) return point.clone();
  const angle = index * Math.PI * 2 / count;
  return point.clone().add(new THREE.Vector3(Math.cos(angle) * 2.25, 0, Math.sin(angle) * 2.25));
}
function issue(kind, point, place = '') {
  const members = [...selected].filter(alive);
  if (!members.length || over) return;
  if (kind === 'Fetch Relay') {
    if (attackSide() !== 0 || relay.carrier) return;
    const runner = members.reduce((best, u) => u.group.position.distanceTo(relay.pos) < best.group.position.distanceTo(relay.pos) ? u : best);
    for (const unit of living(0)) if (unit !== runner && unit.order === kind) plan(unit, 'Hold');
    plan(runner, kind, relay.pos);
    $('#command').textContent = `${runner.card.ticker} → ${relay.state === 'Dropped' ? 'recover dropped Relay' : 'fetch Relay'}. Other orders stay active.`;
  } else if (kind === 'Escort Carrier') {
    if (!relay.carrier || !human(relay.carrier)) return;
    const escorts = members.filter((u) => u !== relay.carrier);
    if (!escorts.length) return;
    escorts.forEach((u) => plan(u, kind, u.group.position));
    $('#command').textContent = `${escorts.map((u) => u.card.ticker).join(', ')} → escort ${relay.carrier.card.ticker}`;
  } else {
    const carrier = members.includes(relay.carrier) ? relay.carrier : null;
    const squad = members.filter((u) => u !== carrier);
    if (carrier) plan(carrier, kind, point);
    const reserved = carrier && point ? [carrier.target] : [];
    squad.forEach((u, i) => {
      const target = point && destination(formation(point, i, carrier && squad.length === 1 ? 2 : squad.length), reserved);
      plan(u, kind, target);
      if (u.target) reserved.push(u.target);
    });
    $('#command').textContent = `${members.map((u) => u.card.ticker).join(', ')} → ${place || kind.toLowerCase()}`;
  }
  active = true;
  action = 'move';
  paintControls();
  updateRoutes();
}
function paintControls() {
  const rosterButtons = roster.querySelectorAll('.unit');
  for (const [i, button] of rosterButtons.entries()) {
    const unit = units[i];
    if (!unit) continue;
    button.disabled = !alive(unit);
    button.setAttribute('aria-pressed', selected.has(unit));
    const status = alive(unit) ? `${unit.hp} HP · ${unit.feedback}` : 'Tagged out';
    if (button.lastElementChild.textContent !== status) button.lastElementChild.textContent = status;
    button.title = `${unit.card.ticker} · ${unit.order} · ${status}`;
  }
  const fetch = $('[data-o=relay]');
  fetch.disabled = attackSide() !== 0 || !!relay?.carrier;
  $('[data-o=escort]').disabled = !relay?.carrier || !human(relay.carrier);
  $('[data-o=move]').setAttribute('aria-pressed', action === 'move');
}
function buildRoster() {
  roster.replaceChildren(...units.filter(human).map((unit) => {
    const button = document.createElement('button');
    button.className = 'unit';
    button.dataset.unit = unit.i;
    const art = document.createElement('img');
    art.src = unit.card.art;
    art.alt = '';
    const name = document.createElement('b');
    name.textContent = unit.card.ticker;
    button.append(art, name, document.createElement('small'));
    return button;
  }));
  paintControls();
}
function beginRound() {
  resetRound();
  buildRoster();
}

const ray = new THREE.Raycaster(), pointer = new THREE.Vector2();
canvas.addEventListener('pointerdown', (event) => {
  if (over) return;
  const rect = canvas.getBoundingClientRect();
  pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
  ray.setFromCamera(pointer, camera);
  const hit = ray.intersectObjects([...living(0).map((u) => u.body), relayMesh, ...Object.values(pads).map((p) => p.pad), ground])[0];
  if (!hit) return;
  const { object } = hit;
  if (object.userData.unit) return select([object.userData.unit.i], event.shiftKey);
  if (object === relayMesh && !relay.carrier) return issue('Fetch Relay');
  const key = object.userData.term;
  if (key) return issue('Move', TERM[key], `Terminal ${key}`);
  issue('Move', hit.point.setY(0), 'marked destination');
});
roster.addEventListener('click', (event) => {
  const button = event.target.closest('[data-unit]');
  if (button) select([Number(button.dataset.unit)], event.shiftKey);
});
$('#all').onclick = () => select([0, 1, 2, 3, 4]);
$('#orders').onclick = (event) => {
  switch (event.target.dataset.o) {
    case 'move':
      action = 'move';
      $('#command').textContent = `${[...selected].map((u) => u.card.ticker).join(', ') || 'Select units'} → tap a destination.`;
      break;
    case 'hold': issue('Hold'); break;
    case 'relay': issue('Fetch Relay'); break;
    case 'escort': issue('Escort Carrier'); break;
  }
};
document.querySelectorAll('[data-pad]').forEach((button) => {
  button.onclick = () => issue('Move', TERM[button.dataset.pad], `Terminal ${button.dataset.pad}`);
});
addEventListener('keydown', (event) => {
  if (/^[1-5]$/.test(event.key)) select([Number(event.key) - 1], event.shiftKey);
  if (event.key.toLowerCase() === 'a') select([0, 1, 2, 3, 4]);
});
dialog.addEventListener('cancel', (event) => event.preventDefault());
$('#again').onclick = () => {
  dialog.close();
  if (round === 1) round = 2;
  else { round = 1; scores = [0, 0]; }
  beginRound();
};

function botThink() {
  const squad = living(1);
  if (!squad.length) return;
  const carrier = relay.carrier;
  if (attackSide() === 1) {
    if (!carrier) {
      const runner = [...squad].sort((a, b) => a.group.position.distanceTo(relay.pos) - b.group.position.distanceTo(relay.pos))[0];
      squad.forEach((u, i) => {
        if (u === runner) plan(u, 'Fetch Relay', relay.pos);
        else plan(u, 'Move', formation(new THREE.Vector3(-8, 0, i % 2 ? 5 : -5), i, squad.length));
      });
    } else {
      const pressure = (p) => living(0).filter((u) => sight(u.group.position, carrier.group.position))
        .reduce((sum, u) => sum + Math.max(0, 13 - u.group.position.distanceTo(p)), 0);
      const a = pressure(TERM.A), b = pressure(TERM.B);
      if (!botTerminal) botTerminal = a < b ? 'A' : 'B';
      if (!botSwitched && !relay.terminal && Math.abs(a - b) >= 5) {
        const open = a < b ? 'A' : 'B';
        if (open !== botTerminal) { botTerminal = open; botSwitched = true; }
      }
      plan(carrier, 'Move', TERM[relay.terminal ?? botTerminal]);
      squad.filter((u) => u !== carrier).forEach((u) => plan(u, 'Escort Carrier', u.target ?? u.group.position));
    }
    return;
  }
  const seen = carrier && squad.some((u) => sight(u.group.position, carrier.group.position) && u.group.position.distanceTo(carrier.group.position) < 18);
  const nearest = seen && (carrier.group.position.distanceTo(TERM.A) < carrier.group.position.distanceTo(TERM.B) ? 'A' : 'B');
  const contest = relay.terminal && [...squad].sort((a, b) => a.group.position.distanceTo(TERM[relay.terminal]) - b.group.position.distanceTo(TERM[relay.terminal]))[0];
  squad.forEach((u) => {
    const home = u.i < 2 ? 'A' : 'B';
    if (u === contest) plan(u, 'Contest', TERM[relay.terminal]);
    else if (nearest && u.i === 4) plan(u, 'Intercept', new THREE.Vector3(7, 0, nearest === 'A' ? -6 : 6));
    else plan(u, 'Guard', new THREE.Vector3(u.i === 4 ? 9 : 14 + (u.i % 2) * 2, 0, (home === 'A' ? -8 : 8) + (u.i % 2 ? 3.8 : -3.8)));
  });
}
function stepMovement(dt) {
  const escorts = units.filter((u) => alive(u) && u.order === 'Escort Carrier' && u !== relay.carrier && u.side === relay.carrier?.side);
  escorts.forEach((u, i) => {
    const goal = formation(relay.carrier.group.position, i, Math.max(2, escorts.length));
    if (!u.target || goal.distanceTo(u.target) > 1.4) plan(u, 'Escort Carrier', goal);
  });
  for (const u of units) {
    if (!alive(u)) continue;
    if (u.order === 'Fetch Relay' && !relay.carrier && u.target?.distanceTo(relay.pos) > .8) plan(u, u.order, relay.pos);
    const pos = u.group.position, next = u.route[0];
    if (next) {
      const direction = next.clone().sub(pos), distance = direction.length();
      const stride = u.speed * dt * (u === relay.carrier ? .83 : 1);
      if (stride >= distance) { pos.copy(next); u.route.shift(); }
      else pos.addScaledVector(direction, stride / distance);
    }
    if (!relay.carrier && attack(u) && u.order === 'Fetch Relay' && pos.distanceTo(relay.pos) < .95) {
      const recovering = relay.state === 'Dropped';
      relay.carrier = u;
      relay.state = 'Carried';
      plan(u, 'Hold');
      log(`${u.card.ticker} ${recovering ? 'recovered the dropped' : 'picked up the'} Relay.`);
    }
  }
}
function tag(target, by) {
  target.hp--;
  target.aim = 0;
  target.recovery = Math.max(target.recovery, .45);
  if (target.hp > 0) { log(`${by.card.ticker} tagged ${target.card.ticker} · ${target.hp} HP left.`); return; }
  target.route = [];
  target.group.rotation.z = Math.PI / 2.4;
  target.body.material.color.set(0x555b54);
  selected.delete(target);
  decidingPlay = `${by.card.ticker} tagged out ${target.card.ticker}.`;
  log(decidingPlay);
  if (relay.carrier === target) {
    relay.carrier = null;
    relay.state = 'Dropped';
    relay.terminal = null;
    relay.progress = 0;
    relay.pos.copy(target.group.position);
    log(`${by.card.ticker} tagged out ${target.card.ticker} · Relay dropped.`);
  }
}
function stepTags(dt) {
  const hits = [];
  for (const u of units.filter(alive)) {
    const enemies = living(1 - u.side).sort((a, b) => u.group.position.distanceTo(a.group.position) - u.group.position.distanceTo(b.group.position));
    const nearby = enemies.filter((e) => e.group.position.distanceTo(u.group.position) <= u.range);
    const target = nearby.find((e) => sight(u.group.position, e.group.position));
    u.recovery = Math.max(0, u.recovery - dt);
    if (u.recovery > 0) { u.feedback = 'Recovering'; continue; }
    if (!target) {
      u.aim = 0;
      u.focus = null;
      u.feedback = nearby.length ? 'Sight blocked' : 'Out of range';
      continue;
    }
    if (target !== u.focus) { u.focus = target; u.aim = 0; }
    const windup = 2.05 - u.acc;
    u.aim += dt * (u.route.length ? .55 : 1);
    u.feedback = `Tag ${Math.min(99, Math.floor(u.aim / windup * 100))}%`;
    if (u.aim >= windup) {
      hits.push([target, u]);
      u.aim = 0;
      u.recovery = 1.35;
    }
  }
  for (const [target, by] of hits) if (alive(target)) tag(target, by);
}
function end(winner, why) {
  if (over) return;
  over = true;
  resultWhy = why;
  scores[winner]++;
  $('#score').textContent = `You ${scores[0]} · Bot ${scores[1]}`;
  $('#rtitle').textContent = round === 1
    ? (winner ? 'Bot wins round 1' : 'You win round 1')
    : (scores[0] === scores[1] ? 'Match drawn' : scores[0] > scores[1] ? 'You win the match' : 'Bot wins the match');
  $('#rwhy').textContent = why;
  $('#rscore').textContent = `You ${scores[0]} · Bot ${scores[1]}`;
  $('#again').textContent = round === 1 ? 'Switch sides · Round 2' : 'Rematch';
  dialog.showModal();
}
function step(dt) {
  if (over || !active) return;
  clock -= dt;
  botAt -= dt;
  if (botAt <= 0) { botThink(); botAt = .32; }
  stepMovement(dt);
  stepTags(dt);
  if (relay.carrier) relay.pos.copy(relay.carrier.group.position);
  const pad = relay.carrier && Object.keys(TERM).find((key) => TERM[key].distanceTo(relay.pos) < PAD_R);
  if (pad) {
    if (relay.terminal !== pad) {
      relay.progress = 0;
      log(`Upload started at Terminal ${pad}.`);
    }
    relay.terminal = pad;
    const contested = living(1 - attackSide()).some((u) => TERM[pad].distanceTo(u.group.position) < PAD_R);
    if (contested && relay.state !== 'Interrupted') log(`Terminal ${pad} interrupted · defender on the pad.`);
    relay.state = contested ? 'Interrupted' : 'Uploading';
    if (!contested) relay.progress += dt / UPLOAD_S;
    if (relay.progress >= 1) return end(attackSide(), `${relay.carrier.card.ticker} uploaded the Relay at Terminal ${pad}.`);
  } else if (relay.carrier) {
    relay.terminal = null;
    relay.progress = 0;
    relay.state = 'Carried';
  }
  if (!living(attackSide()).length) return end(1 - attackSide(), decidingPlay + ' Every attacker is out.');
  if (clock <= 0) return end(1 - attackSide(), 'Time expired. The defenders stopped the upload.');
}
function placeLabel(node, point, text) {
  const view = point.clone().project(camera);
  if (node.textContent !== text) node.textContent = text;
  const margin = node.offsetWidth / 2 + 4;
  node.style.left = `clamp(${margin}px, ${(view.x * .5 + .5) * 100}%, calc(100% - ${margin}px))`;
  node.style.top = `${(-view.y * .5 + .5) * 100}%`;
}
function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const vertical = THREE.MathUtils.degToRad(camera.fov) / 2;
  const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
  const d = Math.max(22 / Math.tan(horizontal), 15 / Math.tan(vertical)) * 1.07;
  camera.position.set(0, .85 * d, .53 * d);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(canvas);
let nextUi = 0;
function frame(now) {
  let dt = Math.min(.15, (now - last) / 1000);
  last = now;
  while (dt > 0) { step(Math.min(.035, dt)); dt -= .035; }
  relayMesh.position.copy(relay.pos).setY(relay.carrier ? 2.9 : .7);
  relayMesh.rotation.y = now / 300;
  relayBeam.position.copy(relay.pos).setY(3);
  for (const u of units) u.halo.visible = selected.has(u) && alive(u);
  for (const key of Object.keys(TERM)) {
    const status = relay.terminal === key ? ` · ${relay.state} ${Math.min(100, Math.floor(relay.progress * 100))}%` : '';
    placeLabel($(`#terminal-${key}`), TERM[key].clone().setY(1.8), `${key === 'A' ? 'A · North' : 'B · South'}${status}`);
  }
  placeLabel($('#relay-mark'), relay.pos.clone().setY(relay.carrier ? 4.4 : 2.1), relay.carrier ? `Relay · ${relay.carrier.card.ticker}` : `Relay · ${relay.state}`);
  if (now >= nextUi) {
    nextUi = now + 220;
    $('#time').textContent = `${Math.max(0, Math.ceil(clock))}s`;
    $('#count').textContent = `You ${living(0).length}/5 · Bot ${living(1).length}/5`;
    $('#relay').textContent = relay.carrier ? `${relay.carrier.card.ticker} · ${relay.state}` : `Relay: ${relay.state}`;
    paintControls();
    updateRoutes();
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
async function loadDraft() {
  const room = new URLSearchParams(location.search).get('room');
  const token = room && sessionStorage.getItem(`dn:seat:${room}`);
  if (!token) throw new Error('Start a solo draft to bring your starting five.');
  const url = `/api/rooms/${encodeURIComponent(room)}/state?${new URLSearchParams({ token })}`;
  const response = await fetch(url);
  const state = await response.json();
  if (!response.ok || !state.solo || !state.lineups?.every((lineup) => lineup.length === 5)) {
    throw new Error('Finish a solo draft to start the 3D match.');
  }
  teams = state.lineups;
}
try {
  await loadDraft();
  beginRound();
  resize();
  requestAnimationFrame(frame);
} catch (error) {
  $('#orders').hidden = true;
  $('#rtitle').textContent = '3D match unavailable';
  $('#rwhy').textContent = error.message;
  $('#again').hidden = true;
  dialog.showModal();
}
window.__game = {
  get units() { return units; }, get relay() { return relay; }, get round() { return round; },
  get result() { return over ? { why: resultWhy, scores: [...scores] } : null; },
  get events() { return [...roundLog]; },
};
