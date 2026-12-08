// Red-candle attacks, one per market-cap tier (public/tiers.js). Pure: no DOM, no THREE, no clock of its own.
// The arena calls these every frame; node tests call them with scripted inputs.
//
//   Wick      instant single candle, light hit, marks the coin it hits; 4 s recharge; never slows you.
//   Flush     0.3 s windup, then 3 candles down a narrow lane; half speed while it fires; 10 s recharge.
//   Red Sweep 1 s rooted windup with a ring everyone sees, then a 3 m blast through waist cover; 2 charges a round.

/** A fresh per-round state for one coin's candle. */
export function candleState(loadout) {
  return { kind: loadout.kind, phase: 'ready', t: 0, cd: 0, charges: loadout.charges ?? Infinity, shotsLeft: 0, target: null };
}

/** Whether the candle can start now. */
export const candleReady = (s) => s.phase === 'ready' && s.cd <= 0 && s.charges > 0;

/**
 * Start the candle aimed at `target` ({x, z} point). Returns the events of this step: Wick fires at once
 * ('fire'); Flush and Red Sweep enter their windup ('windup'). Returns [] if the candle is not ready.
 */
export function startCandle(s, loadout, target) {
  if (!candleReady(s)) return [];
  s.target = { x: target.x, z: target.z };
  if (Number.isFinite(s.charges)) s.charges--;
  if (!loadout.windup) { s.cd = loadout.cooldown; return ['fire']; }
  s.phase = 'windup'; s.t = loadout.windup;
  return ['windup'];
}

/**
 * Advance dt seconds. Events: 'fire' (Red Sweep blast, or one Flush candle), 'done' (back to ready).
 * A cancelled windup (the caster was eliminated or hit hard enough) is handled by cancelCandle.
 */
export function stepCandle(s, loadout, dt) {
  const out = [];
  if (s.phase === 'ready') { s.cd = Math.max(0, s.cd - dt); return out; }
  s.t -= dt;
  if (s.phase === 'windup' && s.t <= 0) {
    if (loadout.kind === 'flush') { s.phase = 'firing'; s.shotsLeft = loadout.shots; s.t = 0; }
    else { out.push('fire'); s.phase = 'recover'; s.t += loadout.recover ?? 0; }
  }
  if (s.phase === 'firing') {
    while (s.t <= 0 && s.shotsLeft > 0) { out.push('fire'); s.shotsLeft--; s.t += loadout.every; }
    if (s.shotsLeft === 0) { s.phase = 'recover'; s.t = Math.max(0, s.t); }
  }
  if (s.phase === 'recover' && s.t <= 0) { s.phase = 'ready'; s.t = 0; s.cd = loadout.cooldown; out.push('done'); }
  return out;
}

/** A windup cut short (the caster went down or was switched off a Red Sweep mid-windup): the charge is spent. */
export function cancelCandle(s, loadout) {
  if (s.phase === 'ready') return;
  s.phase = 'ready'; s.t = 0; s.shotsLeft = 0; s.cd = loadout.cooldown;
}

/** Movement multiplier while the candle runs: Red Sweep roots the caster, Flush halves speed, Wick never slows. */
export function candleSpeed(s, loadout) {
  if (s.phase === 'ready') return 1;
  if (loadout.rooted) return 0;
  return loadout.slow ?? 1;
}

/** Red Sweep damage at `dist` metres from the blast centre: full at the centre, edgeDamage at the rim, 0 outside. */
export function sweepDamage(loadout, dist) {
  if (dist > loadout.radius) return 0;
  return Math.round(loadout.damage - (loadout.damage - loadout.edgeDamage) * (dist / loadout.radius));
}

/** Clamp an aim point to the candle's range from the caster. */
export function clampAim(from, to, range) {
  const dx = to.x - from.x, dz = to.z - from.z, d = Math.sqrt(dx * dx + dz * dz); // not Math.hypot: the same result in every engine (runs are replayed on the server)
  if (d <= range || d === 0) return { x: to.x, z: to.z };
  return { x: from.x + dx / d * range, z: from.z + dz / d * range };
}

/** What the HUD says about the candle: label plus a short status. */
export function candleStatus(s, loadout, name) {
  if (s.charges <= 0) return { ready: false, text: `${name} · spent` };
  if (s.phase === 'windup') return { ready: false, text: `${name} · winding up` };
  if (s.phase === 'firing') return { ready: false, text: `${name} · firing` };
  if (s.phase === 'recover') return { ready: false, text: `${name} · recovering` };
  const charges = Number.isFinite(s.charges) ? ` · ${s.charges} left` : '';
  return s.cd > 0 ? { ready: false, text: `${name} · ${Math.ceil(s.cd)} s${charges}` } : { ready: true, text: `${name}${charges}` };
}
