// What the web server needs from the catalog: a live pool for a new room, the room snapshot write,
// coin listings, health, and cached art. Off unless CATALOG_MODE=live.
import { openDb } from './db.js';
import { buildRoomPool, freezeRoomSnapshot, listCoins, health, artBlob, coinTimeline } from './catalog.js';
import { toRoomCards } from './cards.js';
import { startWorker } from './worker.js';
import { rpcClient } from './solana.js';
import { dexProvider } from './dex.js';

export async function openCatalog({ env = process.env, log = console.log } = {}) {
  if (env.CATALOG_MODE !== 'live') return null;
  const db = await openDb();
  let worker = null;
  if (env.CATALOG_INLINE === '1') {
    worker = startWorker(db, { rpc: rpcClient(), provider: dexProvider(), log });
    log(`[catalog] inline worker started (${db.kind})`);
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
    async snapshot(room) {
      await freezeRoomSnapshot(db, room.id, room.pool.cards, { mode: room.pool.mode, now: new Date(room.pool.snapshotAt), note: room.pool.note });
    },
    coins: (opts) => listCoins(db, opts),
    health: (opts) => health(db, opts),
    art: (sha) => artBlob(db, sha),
    timeline: (mint) => coinTimeline(db, mint),
    async close() { worker?.stop(); await db.close(); },
  };
}
