// Bag Breach round and match rules. Pure: no DOM, no THREE, no clock of its own. The arena calls stepRound
// every frame with what happened on the field; node tests call it with scripted inputs.
// Side 0 is the player's squad, side 1 is Bot 1's.

export const TIMING = Object.freeze({
  prep: 3,              // countdown before each round goes live
  preplant: 90,         // attackers' time to plant
  decidingPreplant: 60, // the deciding round is shorter
  plant: 3,             // seconds of holding Plant (before role rate)
  postplant: 25,        // time defenders have to defuse
  defuse: 5,            // seconds of holding Defuse (before role rate)
});

export const SITES = ['A', 'B'];

export function newRound({ n, attack, deciding = false, timing = TIMING }) {
  return {
    n, attack, defend: 1 - attack, deciding, timing,
    phase: 'prep', prep: timing.prep, clock: deciding ? timing.decidingPreplant : timing.preplant,
    plant: 0, defuse: 0, site: null, winner: null, why: '', events: [],
  };
}

/**
 * Advance one round by dt seconds.
 * field: { alive: [n0, n1], planting: 'A'|'B'|null, plantRate, defusing: bool, defuseRate, names: { planter, defuser } }
 * planting/defusing mean an eligible coin is holding the action right now; releasing resets progress.
 * Returns the events raised this step: 'live', 'planted', 'defused', 'over'.
 */
export function stepRound(r, dt, field) {
  const out = [];
  if (r.phase === 'over') return out;
  if (r.phase === 'prep') {
    r.prep -= dt;
    if (r.prep <= 0) { r.phase = 'live'; out.push('live'); }
    return out;
  }
  const attackers = field.alive[r.attack], defenders = field.alive[r.defend];
  if (r.phase === 'live') {
    r.clock -= dt;
    if (field.planting && attackers > 0) {
      r.plant += dt * (field.plantRate ?? 1) / r.timing.plant;
      if (r.plant >= 1) {
        // A plant that completes on this step counts even if the clock ran out during it.
        r.phase = 'planted'; r.site = field.planting; r.plant = 1; r.clock = r.timing.postplant; out.push('planted');
        return out;
      }
    } else r.plant = 0;
    if (!defenders) return finish(r, r.attack, 'Every defender is out before the plant.', out);
    if (!attackers) return finish(r, r.defend, 'Every attacker is out. No plant.', out);
    if (r.clock <= 0) { r.clock = 0; return finish(r, r.defend, 'Time ran out before a plant.', out); }
    return out;
  }
  // planted: the bag stays live until a defender defuses it or the breach timer ends
  r.clock -= dt;
  if (field.defusing && defenders > 0) {
    r.defuse += dt * (field.defuseRate ?? 1) / r.timing.defuse;
    if (r.defuse >= 1) { r.defuse = 1; out.push('defused'); return finish(r, r.defend, `Bag defused at Site ${r.site}.`, out); }
  } else r.defuse = 0;
  if (!defenders) return finish(r, r.attack, `Site ${r.site} planted. No defenders left to defuse.`, out);
  if (r.clock <= 0) { r.clock = 0; return finish(r, r.attack, `Site ${r.site} breached. No defender finished the defuse.`, out); }
  return out;
}

function finish(r, winner, why, out) {
  r.phase = 'over'; r.winner = winner; r.why = why; out.push('over');
  return out;
}

// ---------------- match ----------------
export function newMatch() { return { rounds: [], score: [0, 0], over: false, winner: null }; }

/** Record a finished round. survivors: coins standing per side when it ended. */
export function recordRound(m, r, survivors) {
  m.rounds.push({ n: r.n, attack: r.attack, winner: r.winner, why: r.why, survivors: [...survivors], deciding: r.deciding });
  m.score[r.winner]++;
  const played = m.rounds.length;
  if (played >= 2 && m.score[0] !== m.score[1]) { m.over = true; m.winner = m.score[0] > m.score[1] ? 0 : 1; }
  return m;
}

/**
 * The next round, or null when the match is over.
 * Round 1: the player attacks. Round 2: sides swap with the same lineups. On a 1–1 split, one short deciding
 * round: the side with more coins standing across both rounds attacks; on a tie, round 1's winner attacks.
 */
export function nextRound(m) {
  if (m.over) return null;
  const n = m.rounds.length + 1;
  if (n === 1) return { n, attack: 0, deciding: false, explain: 'Round 1 · You attack. Carry the bag to Site A or B and plant it.' };
  if (n === 2) return { n, attack: 1, deciding: false, explain: 'Round 2 · Sides swap. You defend with the same five. Stop the plant or defuse the bag.' };
  const kept = [0, 1].map((s) => m.rounds.reduce((sum, r) => sum + r.survivors[s], 0));
  const attack = kept[0] !== kept[1] ? (kept[0] > kept[1] ? 0 : 1) : m.rounds[0].winner;
  const reason = kept[0] !== kept[1]
    ? `${attack === 0 ? 'You' : 'Bot 1'} kept more coins standing across both rounds (${kept[attack]} to ${kept[1 - attack]})`
    : `Coins standing are tied at ${kept[0]}, so round 1's winner chooses`;
  return { n, attack, deciding: true, explain: `Deciding round · ${reason}, so ${attack === 0 ? 'you attack' : 'Bot 1 attacks and you defend'}. ${TIMING.decidingPreplant} seconds to plant.` };
}

// ---------------- simulation clock ----------------
/**
 * Fixed 60 Hz simulation steps from real frame time. While paused nothing accumulates, so bots, hazards,
 * cooldowns, plant/defuse progress and the round clock all stop together, and resuming never jumps ahead.
 * frame() returns how many fixed steps to run this frame (at most 8; a long stall drops the rest).
 */
export const SIM_STEP = 1 / 60;
export function simClock() {
  return {
    t: 0, acc: 0, paused: false,
    frame(dtReal, scale = 1) {
      if (this.paused) { this.acc = 0; return 0; }
      this.acc += Math.min(.1, Math.max(0, dtReal)) * scale;
      let n = 0;
      while (this.acc >= SIM_STEP - 1e-9 && n < 8) { this.acc -= SIM_STEP; this.t += SIM_STEP; n++; }
      if (n === 8) this.acc = 0;
      return n;
    },
  };
}

/** Small seeded generator (FNV-1a hash into mulberry32): the same seed gives the same Bot 1 choices and rolls. */
export function seededRng(seed) {
  let h = 2166136261; for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  let a = h || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------------- the bag when you switch coins ----------------
/**
 * Range and sight rule for handing the bag across a deliberate switch. It is the same rule as a pass: the new
 * coin must be within 4.5 m of the carrier with no tall wall between them. Out of reach, the carrier walks the
 * bag over instead (and the HUD offers Take bag once it is close), so a switch never moves the bag across the
 * map or through a wall.
 */
export const BAG_HANDOFF_RANGE = 4.5;
/**
 * What happens to the bag on a deliberate switch to `next`.
 * s: { state: 'carried'|'dropped'|'planted', carrierSide, carrierAlive, nextIsCarrier, nextAlive, dist, sight }
 * Returns 'none' (bag stays where it is), 'transfer' (straight to the new coin) or 'bring' (the carrier walks it over).
 */
export function bagOnSwitch(s) {
  if (s.state !== 'carried' || s.carrierSide !== 0 || !s.carrierAlive || !s.nextAlive || s.nextIsCarrier) return 'none';
  return s.dist <= BAG_HANDOFF_RANGE && s.sight ? 'transfer' : 'bring';
}
