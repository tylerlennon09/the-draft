// Catalog database. Real Postgres when DATABASE_URL is set (production);
// otherwise PGlite (Postgres compiled to WASM) for local runs and tests: same SQL, same types.
import { SCHEMA } from './schema.js';

/**
 * @typedef {{ query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>, tx: <T>(fn: (q: Db) => Promise<T>) => Promise<T>, close: () => Promise<void>, kind: string }} Db
 */

/** Open the catalog DB. `dir` is a PGlite data dir (local) or 'memory://' (tests). */
export async function openDb({ url = process.env.DATABASE_URL, dir = process.env.CATALOG_PGLITE_DIR || 'data/catalog-pg' } = {}) {
  let db;
  if (url) {
    const { default: pg } = await import('pg');
    // Postgres NUMERIC comes back as strings: keep exact decimals, never floats.
    const pool = new pg.Pool({ connectionString: url, max: 5, ssl: /sslmode=require|render\.com/.test(url) ? { rejectUnauthorized: false } : undefined });
    db = {
      kind: 'postgres',
      query: (sql, params) => pool.query(sql, params),
      async tx(fn) {
        const c = await pool.connect();
        try { await c.query('BEGIN'); const r = await fn({ query: (s, p) => c.query(s, p) }); await c.query('COMMIT'); return r; }
        catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
        finally { c.release(); }
      },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const pg = new PGlite(dir === 'memory://' ? undefined : dir);
    await pg.waitReady;
    // PGlite runs one statement at a time; serialize so transactions never interleave.
    let chain = Promise.resolve();
    const serial = (fn) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
    db = {
      kind: dir === 'memory://' ? 'pglite-memory' : 'pglite',
      query: (sql, params) => serial(() => pg.query(sql, params)),
      tx: (fn) => serial(() => pg.transaction((t) => fn({ query: (s, p) => t.query(s, p) }))),
      close: () => pg.close(),
    };
  }
  await migrate(db);
  return db;
}

// v1 (never deployed) had no schema_info and an ingest_runs table. Its tables differ in shape, so a local
// v1 store is dropped and rebuilt rather than altered in place.
const V1_TABLES = ['ingest_runs', 'room_snapshot_cards', 'room_snapshots', 'quotes', 'art', 'art_blobs', 'token_events', 'feed_gaps', 'feed_checkpoints', 'tokens'];
export async function migrate(db) {
  const v1 = (await db.query(`SELECT to_regclass('ingest_runs') IS NOT NULL AS v1`)).rows[0]?.v1;
  if (v1) for (const t of V1_TABLES) await db.query(`DROP TABLE IF EXISTS ${t} CASCADE`);
  if (db.kind.startsWith('pglite')) { // PGlite's exec runs a multi-statement script
    await db.tx(async (q) => { for (const stmt of SCHEMA.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) await q.query(stmt); });
  } else {
    await db.query(SCHEMA);
  }
}
