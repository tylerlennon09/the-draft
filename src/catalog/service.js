// What the web server needs from the catalog: a live pool for a new room, the room snapshot write,
// the room store, coin listings, health, and cached art. Off unless CATALOG_MODE=live.
import { openDb } from './db.js';
import { buildRoomPool, freezeRoomSnapshot, listCoins, health, artBlob, coinTimeline, saveRooms, loadRooms, deleteRooms } from './catalog.js';
import { toRoomCards } from './cards.js';
import { startWorker } from './worker.js';
import { rpcClient } from './solana.js';
import { dexProvider } from './dex.js';
import { freezePool } from '../pool.js';

/**
 * A live room is only published once its frozen pool is stored. If that write fails, the room is downgraded to
 * the labeled sample pool, with the reason on the pool, before anyone sees it (no live room without a snapshot).
 * Returns null when the live pool was kept, or the error message when the room was downgraded.
 */
export async function securePool(room, snapshot, log = console.error) {
  if (room.pool?.mode !== 'live') return null;
  try { await snapshot(room); return null; }
  catch (e) {
    log('[catalog] snapshot failed, room downgraded to the sample pool', room.id, e.message);
    room.pool = freezePool(room.id, Date.parse(room.pool.snapshotAt), { reason: 'The live coin pool could not be saved, so this room uses the labeled sample pool.' });
    return e.message;
  }
}

export async function openCatalog({ env = process.env, log = console.log } = {}) {
  if (env.CATALOG_MODE !== 'live') return null;
  const db = await openDb();
  let worker = null;
  if (env.CATALOG_INLINE === '1') {
    worker = startWorker(db, { rpc: rpcClient(), provider: dexProvider(), log, processName: 'web' });
    log(`[catalog] inline worker started (${db.kind}, ${worker.budgetPerHour} RPC credits/hour)`);
  }
  return {
    db, worker,
    /** Live cards for a room about to start, or { reason } so the room can fall back to the labeled sample. */
    async poolForRoom(roomId, now = new Date()) {
      try {
        const p = await buildRoomPool(db, { now });
        if (!p.ok) return { reason: p.reason };
        return { cards: toRoomCards(roomId, p.cards, { at: now }), window: p.window };
      } catch (e) { return { reason: `Live catalog unavailable (${e.message}).` }; }
    },
    /** Write the room's frozen pool. Throws on failure: the caller must not publish a live room without it. */
    async snapshot(room) {
      await freezeRoomSnapshot(db, room.id, room.pool.cards, { mode: room.pool.mode, now: new Date(room.pool.snapshotAt), note: room.pool.note, roomExpiresAt: room.expiresAt });
    },
    rooms: { save: (list) => saveRooms(db, list), load: () => loadRooms(db), remove: (ids) => deleteRooms(db, ids) },
    coins: (opts) => listCoins(db, opts),
    health: (opts) => health(db, opts),
    art: (sha) => artBlob(db, sha),
    timeline: (mint) => coinTimeline(db, mint),
    async close() { await worker?.stop(); await db.close(); },
  };
}
