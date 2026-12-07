// Market-cap tiers and the red-candle attack each one equips. Pure data, read by the server (which assigns a
// tier to every coin on the board and freezes it into the room) and by the draft, Starting Five and arena (which
// show and play the same loadout). Role decides what a coin does on the field; tier only changes its candle.
// Tune here, nowhere else.
//
// Tier cutoffs are by position on the board, ranked by market cap (price × on-chain supply, see src/board):
// the 4 biggest coins are Red Sweep, the next 6 Flush, the last 6 Wick. A five may hold at most 2 Red Sweeps.

export const TIER_ORDER = ['sweep', 'flush', 'wick'];
export const TIER_SLOTS = Object.freeze({ sweep: 4, flush: 6, wick: 6 });
export const TOP_TIER_LIMIT = 2;

export const TIERS = Object.freeze({
  sweep: Object.freeze({
    id: 'sweep', name: 'Red Sweep', label: 'Top cap', short: 'Heavy blast, 2 charges',
    preview: 'Winds up for 1 s, then slams a 3 m blast where you aimed. Breaks through waist cover.',
    tradeoff: 'Two charges a round, and you stand still through the windup. Everyone sees the red ring.',
    attack: Object.freeze({ kind: 'sweep', windup: 1.0, recover: .7, radius: 3, damage: 70, edgeDamage: 38, range: 14, charges: 2, cooldown: 1.5, rooted: true, pierceCover: true }),
  }),
  flush: Object.freeze({
    id: 'flush', name: 'Flush', label: 'Mid cap', short: 'Three-candle burst',
    preview: 'A short burst of 3 red candles down the lane in front of you.',
    tradeoff: '10 s to recharge, and you move at half speed while it fires.',
    attack: Object.freeze({ kind: 'flush', windup: .3, shots: 3, every: .16, damage: 19, cone: .22, range: 13, cooldown: 10, slow: .5 }),
  }),
  wick: Object.freeze({
    id: 'wick', name: 'Wick', label: 'Low cap', short: 'Quick candle, marks target',
    preview: 'One instant candle that tags the coin it hits: your squad focuses it and it shows on your map for 4 s.',
    tradeoff: 'Light hit. Recharges in 4 s and never slows you, even carrying the bag.',
    attack: Object.freeze({ kind: 'wick', windup: 0, damage: 24, range: 16, cooldown: 4, mark: 4 }),
  }),
});

/** Tier for a board position (0 = biggest cap). */
export function tierAt(index) {
  let edge = 0;
  for (const id of TIER_ORDER) { edge += TIER_SLOTS[id]; if (index < edge) return id; }
  return 'wick';
}

/** The loadout a card plays with: its frozen room snapshot, else the table (older rooms, sample pool). */
export function loadoutOf(card) {
  const tier = TIERS[card?.tier] ?? TIERS.wick;
  return { tier: tier.id, name: tier.name, ...(card?.loadout ?? tier.attack) };
}

/** Whether a side may still draft a coin of this tier, given the tiers it already holds. */
export const canDraftTier = (heldTiers, tier) => tier !== 'sweep' || heldTiers.filter((t) => t === 'sweep').length < TOP_TIER_LIMIT;
