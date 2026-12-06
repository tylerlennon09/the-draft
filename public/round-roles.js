const ROLE = { Threat: { speed: 4.8, range: 8, acc: .5 }, Striker: { speed: 4.4, range: 9, acc: .56 }, Bruiser: { speed: 4.0, range: 6, acc: .5, armor: 1 },
  Anchor: { speed: 3.6, range: 7, acc: .5, armor: 1 }, Wall: { speed: 3.4, range: 6, acc: .42, armor: 1 }, Caller: { speed: 4.6, range: 8, acc: .45 },
  Counter: { speed: 4.2, range: 8, acc: .5 }, Scrapper: { speed: 5.0, range: 6, acc: .42 } };

export function roundRole(role) {
  return ROLE[role] ?? { speed: 4.2, range: 7, acc: .47 };
}
