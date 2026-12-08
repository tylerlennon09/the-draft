// Bag Breach roles. One table read by the draft board, the Starting Five and the arena, so a card, its
// lineup slot and its coin on the field always describe the same thing. Tune here, nowhere else.
// Each card's draft role maps to one of five arena roles. Market values never touch these numbers.

export const ARENA_ROLES = Object.freeze({
  Runner: { label: 'Runner', speed: 6.4, hp: 80, damage: 16, fireEvery: .32, range: 11, spread: .16,
    plantRate: 1.35, defuseRate: 1, trait: 'Fastest to a site. Plants 35% faster.', short: 'Reaches a site first',
    job: 'Grabs a dropped bag first and runs the bag to the site.' },
  Entry: { label: 'Entry', speed: 5.6, hp: 100, damage: 20, fireEvery: .26, range: 10, spread: .14, opener: 1.6,
    plantRate: 1, defuseRate: 1, trait: 'Takes the first fight. First hit on a new target lands harder.', short: 'Wins the first fight',
    job: 'Walks point ahead of the bag and takes the first fight.' },
  Brawler: { label: 'Brawler', speed: 5.0, hp: 125, damage: 24, fireEvery: .38, range: 9, spread: .12, closeBonus: 1.35,
    plantRate: 1, defuseRate: 1, trait: 'Trades up close. More damage inside 5 m.', short: 'Strong up close',
    job: 'Walks point ahead of the bag and leads close fights.' },
  Anchor: { label: 'Anchor', speed: 4.3, hp: 155, damage: 19, fireEvery: .42, range: 12, spread: .1, holdArmor: .6,
    plantRate: 1, defuseRate: 1.3, trait: 'Holds cover. Takes 40% less damage while standing still. Defuses 30% faster.', short: 'Holds cover',
    job: 'Holds the site door once the bag is down, and defuses.' },
  Marksman: { label: 'Marksman', speed: 4.6, hp: 90, damage: 46, fireEvery: .95, range: 18, spread: .05, movingSpread: .28,
    plantRate: 1, defuseRate: 1, trait: 'Long sightlines. Heavy shots, accurate only while standing still.', short: 'Covers long sightlines',
    job: 'Hangs back and covers the long lane from range.' },
});

const BY_CARD_ROLE = {
  Caller: 'Runner', Sleeper: 'Runner', Threat: 'Entry', Scrapper: 'Entry', Bruiser: 'Brawler', Counter: 'Brawler',
  Anchor: 'Anchor', Wall: 'Anchor', Striker: 'Marksman', Specialist: 'Marksman',
};

/** The arena role a drafted card plays, with its numbers. Unknown roles play as Brawlers. */
export function arenaRole(cardRole) {
  const key = BY_CARD_ROLE[cardRole] ?? 'Brawler';
  return { key, ...ARENA_ROLES[key] };
}

/** Relative 1–5 bars for the draft card and the detail panel (damage is per hit, matching each trait). */
export function roleBars(cardRole) {
  const r = arenaRole(cardRole);
  const scale = (v, lo, hi) => Math.max(1, Math.min(5, Math.round(1 + 4 * (v - lo) / (hi - lo))));
  return { Speed: scale(r.speed, 4.3, 6.4), Toughness: scale(r.hp, 80, 155), Range: scale(r.range, 9, 18), 'Per hit': scale(r.damage, 16, 46) };
}
