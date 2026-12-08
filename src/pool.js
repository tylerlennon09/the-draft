// Fixed sample pool for the first Draft Night preview. Its gameplay traits are also worn by the frozen
// Pump.fun board (src/frozen.js) when that board is present.
import { loadFrozenBoard, frozenCards } from './frozen.js';
import { TIERS, tierAt } from '../public/tiers.js';
//
// source: "brief-sample"     -> named in the CHILLGUY example from Grok's Attention Wars report (via PROJECT_BRIEF.md)
// source: "preview-fixture"  -> interim filler invented to unblock the draft. NOT Grok recommendations.
//
// Displayed stats (cap, holders, age, 24h) are frozen sample numbers, never live market data.
// Market cap is context only: combat uses `hype` plus abilities and stances.
// `rank` is the preview auto-pick order used when the pick clock expires (lower = earlier).

export const LOCATIONS = [
  { id: 'feed', name: 'The Feed', blurb: 'Timeline real estate. Whoever owns it sets the narrative.' },
  { id: 'trenches', name: 'The Trenches', blurb: 'Fresh launches, thin liquidity, pure conviction.' },
  { id: 'groupchat', name: 'The Group Chat', blurb: 'Where raids are planned and alpha leaks.' },
];

export const STANCES = [
  { id: 'momentum', name: 'Momentum', beats: 'counter', text: 'Push the location. Beats Counter.' },
  { id: 'defend', name: 'Defend', beats: 'momentum', text: 'Hold the line. Beats Momentum.' },
  { id: 'counter', name: 'Counter', beats: 'defend', text: 'Punish a static wall. Beats Defend.' },
];

const C = (o) => Object.freeze(o);

export const BASE_POOL = [
  C({ id: 'chillguy', name: 'Chill Guy', ticker: 'CHILLGUY', source: 'brief-sample', role: 'Specialist', hype: 4, rank: 13,
    glyph: '😌', colors: ['#7ad0ff', '#2b5cff'], homeTurf: 'trenches',
    ability: { kind: 'unbothered', loc: 'trenches', bonus: 4, name: 'Unbothered',
      text: '+4 Hype in a clash at The Trenches while your opponent holds it. Counter it by not holding The Trenches, or by out-reading its stance.' },
    lore: 'Hands in pockets while the chart does whatever. Shows up in the trench they think they own.',
    stats: { cap: '$41K', holders: 612, age: '9h', change: '+38%' } }),
  C({ id: 'remix', name: 'Remix', ticker: 'REMIX', source: 'brief-sample', role: 'Threat', hype: 6, rank: 2,
    glyph: '🎛️', colors: ['#ff5fd2', '#7b2bff'], homeTurf: 'feed',
    ability: { kind: 'opener-threat', loc: 'feed', name: 'Feed Takeover',
      text: 'Starts the match threatening The Feed. If The Feed is left unguarded on reveal, Remix takes it.' },
    lore: 'Every viral clip gets flipped. Remix lives on the timeline and forces opponents to stay home.',
    stats: { cap: '$1.9M', holders: 8420, age: '3d', change: '+12%' } }),

  C({ id: 'gigafrog', name: 'Gigafrog', ticker: 'GFROG', source: 'preview-fixture', role: 'Bruiser', hype: 7, rank: 1,
    glyph: '🐸', colors: ['#5dff8f', '#0d8a4a'], homeTurf: 'feed',
    ability: { kind: 'stance', stance: 'momentum', bonus: 1, name: 'Leap Day', text: '+1 Hype when committed with Momentum.' },
    lore: 'A frog that skipped leg day for 400 days and leg-pressed the timeline anyway.',
    stats: { cap: '$3.4M', holders: 15210, age: '5d', change: '+4%' } }),
  C({ id: 'wagmiwhale', name: 'Wagmi Whale', ticker: 'WAGMI', source: 'preview-fixture', role: 'Anchor', hype: 7, rank: 3,
    glyph: '🐋', colors: ['#4fe3ff', '#0a4f9c'], homeTurf: 'groupchat',
    ability: { kind: 'stance', stance: 'defend', bonus: 1, name: 'Deep Bid', text: '+1 Hype when committed with Defend.' },
    lore: 'Sits under every dip with a bid the size of a small island.',
    stats: { cap: '$5.2M', holders: 21900, age: '8d', change: '-3%' } }),
  C({ id: 'laserpup', name: 'Laser Pup', ticker: 'LZPUP', source: 'preview-fixture', role: 'Striker', hype: 6, rank: 4,
    glyph: '🐶', colors: ['#ff3b3b', '#ffb02e'], homeTurf: 'feed',
    ability: { kind: 'turf', loc: 'feed', bonus: 1, name: 'Eyes On', text: '+1 Hype at The Feed.' },
    lore: 'Put on the laser eyes once as a joke. The eyes never turned off.',
    stats: { cap: '$2.1M', holders: 9730, age: '2d', change: '+21%' } }),
  C({ id: 'moonloaf', name: 'Moon Loaf', ticker: 'LOAF', source: 'preview-fixture', role: 'Bruiser', hype: 6, rank: 5,
    glyph: '🍞', colors: ['#ffd36b', '#c26a12'], homeTurf: 'trenches',
    ability: { kind: 'turf', loc: 'trenches', bonus: 1, name: 'Proofing', text: '+1 Hype at The Trenches.' },
    lore: 'Rose in the oven, then kept rising. Smells like a send.',
    stats: { cap: '$880K', holders: 4410, age: '30h', change: '+57%' } }),
  C({ id: 'gmrooster', name: 'GM Rooster', ticker: 'GMGM', source: 'preview-fixture', role: 'Caller', hype: 5, rank: 6,
    glyph: '🐓', colors: ['#ff9b3d', '#e2261b'], homeTurf: 'groupchat',
    ability: { kind: 'turf', loc: 'groupchat', bonus: 2, name: 'First Post', text: '+2 Hype at The Group Chat.' },
    lore: 'Says gm at 4:59am in every chat it has ever been invited to.',
    stats: { cap: '$640K', holders: 3880, age: '4d', change: '+9%' } }),
  C({ id: 'copecat', name: 'Cope Cat', ticker: 'COPE', source: 'preview-fixture', role: 'Counter', hype: 5, rank: 7,
    glyph: '😿', colors: ['#b28bff', '#4b2a99'], homeTurf: 'feed',
    ability: { kind: 'stance', stance: 'counter', bonus: 2, name: 'Actually Bullish', text: '+2 Hype when committed with Counter.' },
    lore: 'Turns every red candle into a thread about why this is actually good.',
    stats: { cap: '$310K', holders: 2150, age: '20h', change: '-18%' } }),
  C({ id: 'pebble', name: 'Pet Pebble', ticker: 'PEBL', source: 'preview-fixture', role: 'Wall', hype: 4, rank: 8,
    glyph: '🪨', colors: ['#c9c9d6', '#55556b'], homeTurf: 'trenches',
    ability: { kind: 'stance', stance: 'defend', bonus: 3, name: 'Unmovable', text: '+3 Hype when committed with Defend.' },
    lore: 'Has never sold. Has never done anything. Undefeated.',
    stats: { cap: '$190K', holders: 1340, age: '14h', change: '+2%' } }),
  C({ id: 'fomofox', name: 'Fomo Fox', ticker: 'FOMO', source: 'preview-fixture', role: 'Striker', hype: 5, rank: 9,
    glyph: '🦊', colors: ['#ff7a2e', '#b8320f'], homeTurf: 'trenches',
    ability: { kind: 'stance', stance: 'momentum', bonus: 2, name: 'Top Buyer', text: '+2 Hype when committed with Momentum.' },
    lore: 'Arrives exactly at the top, somehow makes it the middle.',
    stats: { cap: '$420K', holders: 2770, age: '11h', change: '+66%' } }),
  C({ id: 'hodlhog', name: 'Hodl Hog', ticker: 'HOG', source: 'preview-fixture', role: 'Wall', hype: 5, rank: 10,
    glyph: '🦔', colors: ['#f0b78a', '#7a4a2a'], homeTurf: 'groupchat',
    ability: { kind: 'stance', stance: 'defend', bonus: 2, name: 'Spikes Out', text: '+2 Hype when committed with Defend.' },
    lore: 'Curls into a ball at the first sign of FUD. Still holding.',
    stats: { cap: '$270K', holders: 1980, age: '2d', change: '-6%' } }),
  C({ id: 'goblinmode', name: 'Goblin Mode', ticker: 'GOBLN', source: 'preview-fixture', role: 'Counter', hype: 5, rank: 11,
    glyph: '👺', colors: ['#7dff3d', '#2f6b12'], homeTurf: 'trenches',
    ability: { kind: 'turf', loc: 'trenches', bonus: 2, name: 'Cave Dweller', text: '+2 Hype at The Trenches.' },
    lore: 'Has not seen daylight since launch. Knows every dev wallet by smell.',
    stats: { cap: '$155K', holders: 1120, age: '7h', change: '+140%' } }),
  C({ id: 'dumprat', name: 'Dumpster Rat', ticker: 'DRAT', source: 'preview-fixture', role: 'Scrapper', hype: 4, rank: 12,
    glyph: '🦝', colors: ['#9aa7b8', '#2c3a4f'], homeTurf: 'trenches',
    ability: { kind: 'stance', stance: 'counter', bonus: 2, name: 'Bin Dive', text: '+2 Hype when committed with Counter.' },
    lore: 'Finds gems in coins everyone else threw out. Occasionally finds just trash.',
    stats: { cap: '$72K', holders: 690, age: '5h', change: '+22%' } }),
  C({ id: 'ngmighost', name: 'NGMI Ghost', ticker: 'BOO', source: 'preview-fixture', role: 'Specialist', hype: 4, rank: 14,
    glyph: '👻', colors: ['#e6f0ff', '#6a7fb0'], homeTurf: 'groupchat',
    ability: { kind: 'turf', loc: 'groupchat', bonus: 2, name: 'Left on Read', text: '+2 Hype at The Group Chat.' },
    lore: 'Haunts group chats that went quiet after the last rug.',
    stats: { cap: '$58K', holders: 510, age: '16h', change: '-11%' } }),
  C({ id: 'basedbee', name: 'Based Bee', ticker: 'BZZ', source: 'preview-fixture', role: 'Caller', hype: 4, rank: 15,
    glyph: '🐝', colors: ['#ffe14d', '#1d1d1d'], homeTurf: 'groupchat',
    ability: { kind: 'stance', stance: 'momentum', bonus: 2, name: 'Swarm', text: '+2 Hype when committed with Momentum.' },
    lore: 'Small, loud, and always arrives with forty friends.',
    stats: { cap: '$96K', holders: 840, age: '1d', change: '+31%' } }),
  C({ id: 'turbosnail', name: 'Turbo Snail', ticker: 'TURBO', source: 'preview-fixture', role: 'Sleeper', hype: 3, rank: 16,
    glyph: '🐌', colors: ['#6cf2c2', '#156d63'], homeTurf: 'feed',
    ability: { kind: 'stance', stance: 'counter', bonus: 3, name: 'Slow Burn', text: '+3 Hype when committed with Counter.' },
    lore: 'Slowest chart on the board. Somehow still up only.',
    stats: { cap: '$31K', holders: 402, age: '3h', change: '+8%' } }),
];

export const POOL_VERSION = 'dn-preview-pool-v1';

export const FROZEN_BOARD = loadFrozenBoard();

/**
 * Deep-copy the board into one room's pool. `source` is the board service's current() result
 * ({ board, status, updatedAt }) or a bare board; with no board the sample pool is used.
 * The copy is the room's snapshot: coins, caps, tiers and loadouts stay fixed from first pick to the last rematch.
 */
let boardSource = () => FROZEN_BOARD;
/** Where new drafts get their board: the server points this at the live board service. */
export function useBoardSource(fn) { boardSource = fn ?? (() => FROZEN_BOARD); }

export function freezePool(roomId, at, source = boardSource(), custom = []) {
  const tag = roomId.slice(0, 4).toUpperCase();
  const src = source && Object.hasOwn(source, 'board') ? source : { board: source, status: 'fallback' };
  const board = withCustom(src.board, custom);
  if (board) {
    const live = board.mode === 'live';
    return deepFreeze({
      version: board.version, mode: live ? 'live' : 'frozen', status: live ? src.status : 'fallback', snapshotAt: new Date(at).toISOString(),
      updatedAt: live ? board.fetchedAt : null, pricesFrom: board.pricesFrom, pricesTo: board.pricesTo,
      note: live ? board.note : `Saved board from ${String(board.pricesFrom ?? '').slice(0, 10)}. The live board is unavailable, so these caps are not current.`,
      capMetric: board.capMetric ?? 'DEX Screener market cap at export',
      custom: board.custom ?? [],
      cards: frozenCards(BASE_POOL, board, live ? 'pump-live' : 'pump-frozen').map((c, i) => ({
        ...c,
        edition: `DN-${tag}-P${String(i + 1).padStart(2, '0')}`,
        editionLabel: `Draft Night · Pump.fun board · Ed. ${String(i + 1).padStart(2, '0')}/16`,
      })),
    });
  }
  return deepFreeze({
    version: POOL_VERSION, mode: 'sample',
    snapshotAt: new Date(at).toISOString(),
    cards: [...BASE_POOL].sort((a, b) => a.rank - b.rank).map((c, i) => ({
      ...JSON.parse(JSON.stringify(c)),
      tier: tierAt(i), loadout: { ...TIERS[tierAt(i)].attack },
      edition: `DN-${tag}-${String(i + 1).padStart(2, '0')}`,
      editionLabel: `Draft Night Preview · Ed. ${String(i + 1).padStart(2, '0')}/16`,
    })),
  });
}

/**
 * A room's board with its custom coins (added by CA in draft setup). They replace the lowest-cap board coins so the
 * board stays at 16; a coin already on the board is not added twice. Ranks, tiers and roles then follow the usual
 * policy (frozenCards): by cap, and a coin with an unknown cap ranks last and plays as Wick.
 */
export function withCustom(board, custom = []) {
  if (!board || !custom?.length) return board;
  const capOf = (c) => (c.marketCapUsd == null ? -1 : Number(c.marketCapUsd));
  const extra = custom.filter((c, i, all) => !board.cards.some((b) => b.mint === c.mint) && all.findIndex((x) => x.mint === c.mint) === i).slice(0, 2);
  if (!extra.length) return board;
  const keep = [...board.cards].sort((a, b) => capOf(b) - capOf(a)).slice(0, 16 - extra.length);
  return { ...board, cards: [...keep, ...extra], custom: extra.map((c) => ({ mint: c.mint, ticker: c.ticker, capText: c.capText })) };
}

function deepFreeze(o) { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; }
