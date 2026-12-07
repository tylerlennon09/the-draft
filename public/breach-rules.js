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
