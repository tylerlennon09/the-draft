// Catalog soak: real Postgres 17 (embedded-postgres, dev only), the worker and the web server as separate
// processes, an outage, then the worker inline in the web process. Samples every minute:
//   process memory and CPU, web latency (health, coin list, a live solo room), per-table and index sizes,
//   RPC credits by method, chain queue lag and coverage, board eligibility; and a sample board every 30 min.
// Usage: node scripts/catalog-soak.mjs [outDir]   (SOAK_PLAN=short for a few-minute smoke run)
// Writes outDir/samples.jsonl, outDir/boards/*.json, outDir/*.log. Uses public RPC unless SOLANA_RPC_URL is set.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, createWriteStream, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = resolve(process.argv[2] || join(ROOT, 'data', 'soak', new Date().toISOString().replace(/[:.]/g, '-')));
const PGDIR = join(OUT, 'pg');
const PORT = Number(process.env.SOAK_PG_PORT || 54329);
const WEB = Number(process.env.SOAK_WEB_PORT || 5181);
const DATABASE_URL = `postgres://postgres:soak@127.0.0.1:${PORT}/catalog`;
const MIN = 60_000;
// Phases (minutes from start). "split" = worker + web as two processes; "inline" = web runs the worker.
const PLANS = {
  full: [
    { at: 0, do: 'split' },
    { at: 60, do: 'worker-down', note: 'worker process killed: stream, chain index and quotes all stop' },
    { at: 72, do: 'worker-up', note: 'worker restarted: gap recovery from the durable chain index' },
    { at: 100, do: 'provider-outage', note: 'worker restarted against a dead RPC and a dead DEX endpoint' },
    { at: 108, do: 'worker-up', note: 'providers back' },
    { at: 130, do: 'inline', note: 'one process: web server with the worker inline (CATALOG_INLINE=1)' },
    { at: 180, do: 'end' },
  ],
  short: [{ at: 0, do: 'split' }, { at: 3, do: 'worker-down' }, { at: 4, do: 'worker-up' }, { at: 6, do: 'inline' }, { at: 8, do: 'end' }],
};
const plan = PLANS[process.env.SOAK_PLAN || 'full'];
mkdirSync(join(OUT, 'boards'), { recursive: true });
const log = (...a) => { const s = `[soak ${new Date().toISOString()}] ${a.join(' ')}`; console.log(s); appendFileSync(join(OUT, 'soak.log'), s + '\n'); };

// ---------- Postgres ----------
const pg = new EmbeddedPostgres({ databaseDir: PGDIR, user: 'postgres', password: 'soak', port: PORT, persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], // as on managed Postgres; the Windows default (WIN1252) rejects emoji names
  onLog: () => {}, onError: () => {} });
if (!existsSync(join(PGDIR, 'PG_VERSION'))) await pg.initialise();
await pg.start();
try { await pg.createDatabase('catalog'); } catch { /* exists */ }
process.env.DATABASE_URL = DATABASE_URL;
const { openDb } = await import('../src/catalog/db.js');
const { health, tableSizes, buildRoomPool, CFG } = await import('../src/catalog/catalog.js');
const { coverage } = await import('../src/catalog/chain.js');
const db = await openDb({ url: DATABASE_URL });
log(`postgres 17 up on ${PORT}; out ${OUT}`);

// ---------- processes ----------
const procs = {};
function start(name, script, env = {}) {
  const out = createWriteStream(join(OUT, `${name}.log`), { flags: 'a' });
  const p = spawn(process.execPath, [script], { cwd: ROOT, env: { ...process.env, DATABASE_URL, CATALOG_MODE: 'live', DATA_DIR: join(OUT, 'web-data'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.pipe(out); p.stderr.pipe(out);
  procs[name] = { p, cpu0: null, started: Date.now() };
  log(`started ${name} pid ${p.pid}`);
}
function stop(name) { const x = procs[name]; if (!x) return; x.p.kill('SIGKILL'); delete procs[name]; log(`killed ${name}`); }
const dead = { SOLANA_RPC_URL: 'http://127.0.0.1:9/', DEX_BASE_URL: 'http://127.0.0.1:9' };

async function phase(step) {
  log(`phase ${step.do}${step.note ? `: ${step.note}` : ''}`);
  appendFileSync(join(OUT, 'samples.jsonl'), JSON.stringify({ t: new Date().toISOString(), phase: step.do, note: step.note ?? null }) + '\n');
  if (step.do === 'split') { start('worker', 'worker.js'); start('web', 'server.js', { PORT: String(WEB) }); }
  if (step.do === 'worker-down') stop('worker');
  if (step.do === 'worker-up') { stop('worker'); start('worker', 'worker.js'); }
  if (step.do === 'provider-outage') { stop('worker'); start('worker', 'worker.js', dead); }
  if (step.do === 'inline') { stop('worker'); stop('web'); start('web', 'server.js', { PORT: String(WEB), CATALOG_INLINE: '1' }); }
}

// ---------- sampling ----------
function procStats() {
  const ids = Object.values(procs).map((x) => x.p.pid);
  if (!ids.length) return {};
  try {
    const raw = execFileSync('powershell', ['-NoProfile', '-Command', `Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PrivateMemorySize64,CPU | ConvertTo-Json -Compress`], { encoding: 'utf8' });
    const list = [].concat(JSON.parse(raw || '[]'));
    const out = {};
    for (const [name, x] of Object.entries(procs)) {
      const s = list.find((l) => l.Id === x.p.pid); if (!s) continue;
      const cpu = Number(s.CPU), now = Date.now();
      const share = x.cpu0 ? (cpu - x.cpu0.cpu) / ((now - x.cpu0.at) / 1000) : null;
      x.cpu0 = { cpu, at: now };
      out[name] = { rssMb: Math.round(s.WorkingSet64 / 1048576), privateMb: Math.round(s.PrivateMemorySize64 / 1048576), cpuShare: share == null ? null : Math.round(share * 1000) / 1000 };
    }
    return out;
  } catch (e) { return { error: e.message }; }
}
const lat = { healthz: [], coins: [], health: [], room: [] };
async function timed(key, fn) {
  const t = performance.now();
  try { const r = await fn(); lat[key].push(performance.now() - t); return r; } catch (e) { lat[key].push(null); return { error: e.message }; }
}
const pct = (a, p) => { const v = a.filter((x) => x != null).sort((x, y) => x - y); return v.length ? Math.round(v[Math.min(v.length - 1, Math.floor(p * v.length))]) : null; };
async function web() {
  if (!procs.web) return null;
  const base = `http://127.0.0.1:${WEB}`;
  const get = (p) => fetch(base + p).then((r) => r.json());
  const res = {};
  res.healthz = await timed('healthz', () => get('/healthz'));
  await timed('coins', () => get('/api/catalog/coins'));
  await timed('health', () => get('/api/catalog/health'));
  const room = await timed('room', async () => {
    const r = await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ solo: true, name: 'Socio' }) }).then((x) => x.json());
    const s = await get(`/api/rooms/${r.roomId}/state?token=${encodeURIComponent(r.token)}`);
    return { mode: s.pool?.mode, cards: s.pool?.cards?.length, window: s.pool?.window ?? null, note: s.pool?.note ?? null };
  });
  res.room = room;
  return res;
}
let n = 0;
async function sample() {
  n++;
  const now = new Date();
  const s = { t: now.toISOString(), n, procs: procStats() };
  try {
    s.web = await web();
    const h = await health(db, { now });
    s.health = { counts: h.counts, boards: h.boards, backlog: h.backlog, missing: h.missing, freshness: h.freshness, chain: h.chain, rpc: h.rpc, failing: h.failing, gaps: h.gaps.slice(0, 3), stream: h.stream, eventsBySource: h.eventsBySource };
    s.sizes = await tableSizes(db);
    s.dbBytes = Number((await db.query(`SELECT pg_database_size(current_database()) AS b`)).rows[0].b);
    s.coverage = await coverage(db, { from: new Date(now - 60 * MIN), to: new Date(now - 5 * MIN) });
    s.latency = Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, { p50: pct(v.slice(-10), 0.5), p95: pct(v.slice(-10), 0.95), last: v.at(-1) == null ? null : Math.round(v.at(-1)) }]));
  } catch (e) { s.error = e.message; }
  appendFileSync(join(OUT, 'samples.jsonl'), JSON.stringify(s) + '\n');
  const h = s.health;
  log(`#${n} web=${s.procs.web?.rssMb ?? '-'}MB worker=${s.procs.worker?.rssMb ?? '-'}MB db=${Math.round((s.dbBytes ?? 0) / 1048576)}MB tokens=${h?.counts.tokens} elig24=${h?.counts.eligible24h} fresh=${h?.counts.freshPicks} creates.pending=${h?.chain.creates.pending} lag=${h?.chain.creates.queueLagSec}s room=${s.web?.room?.mode ?? '-'}/${s.web?.room?.cards ?? '-'} p95room=${s.latency?.room.p95}ms`);
}
async function board() {
  const now = new Date();
  try {
    const p = await buildRoomPool(db, { now });
    const cards = (p.cards ?? []).map((c) => ({ symbol: c.symbol, name: c.name, mint: c.mint, phase: c.phase, launchedAt: c.launched_at, migratedAt: c.migrated_at,
      priceUsd: c.price_usd, marketCapUsd: c.market_cap_usd, fdvUsd: c.fdv_usd, liquidityUsd: c.liquidity_usd, pair: c.pair_address, dex: c.dex_id, quotedAt: c.quoted_at,
      art: c.art_status === 'cached' ? c.art_sha256 : null, supply: c.supply, links: { dex: c.quote_url, pump: `https://pump.fun/coin/${c.mint}`, origin: c.origin_signature ? `https://solscan.io/tx/${c.origin_signature}` : c.migration_signature ? `https://solscan.io/tx/${c.migration_signature}` : null } }));
    writeFileSync(join(OUT, 'boards', `board-${now.toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify({ at: now.toISOString(), ok: p.ok, window: p.window ?? null, mix: p.mix ?? null, reason: p.reason ?? null, rules: { gradMinLiq: CFG.gradMinLiq, curveMinCap: CFG.curveMinCap, curveMinAgeMin: CFG.curveMinAgeMs / 60000, freshPicks: CFG.freshPicks, freshMinCap: CFG.freshMinCap }, cards }, null, 2));
    log(`board: ${p.ok ? `${cards.length} cards (${JSON.stringify(p.mix)}) window ${p.window}` : p.reason}`);
  } catch (e) { log('board failed', e.message); }
}

// ---------- run ----------
const t0 = Date.now();
const steps = [...plan];
const sampler = setInterval(sample, MIN);
const boards = setInterval(board, 30 * MIN);
setTimeout(board, 20 * MIN);
for (const step of steps) {
  const wait = t0 + step.at * MIN - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (step.do === 'end') break;
  await phase(step);
}
clearInterval(sampler); clearInterval(boards);
await sample(); await board();
for (const k of Object.keys(procs)) stop(k);
const q = async (sql, p) => (await db.query(sql, p)).rows;
writeFileSync(join(OUT, 'final.json'), JSON.stringify({
  started: new Date(t0).toISOString(), ended: new Date().toISOString(), plan,
  rpcUsage: await q(`SELECT hour, process, method, calls::int, retries::int, errors::int, limited::int, credits::int FROM rpc_usage ORDER BY hour, process, method`),
  coverage: await coverage(db, { from: new Date(t0), to: new Date() }),
  gaps: await q(`SELECT * FROM feed_gaps ORDER BY id`),
  jobs: await q(`SELECT * FROM job_state ORDER BY job`),
  sizes: await tableSizes(db),
  rows: Object.fromEntries(await Promise.all(['tokens', 'token_events', 'chain_sigs', 'quote_latest', 'quotes', 'art', 'art_blobs', 'rooms', 'room_snapshots', 'room_snapshot_cards', 'job_state', 'rpc_usage'].map(async (t) => [t, (await q(`SELECT count(*)::int AS n FROM ${t}`))[0].n]))),
  tokens: (await q(`SELECT origin_status, phase, detected_via, count(*)::int AS n FROM tokens GROUP BY 1,2,3 ORDER BY 4 DESC`)),
}, null, 2));
await db.close();
await pg.stop();
log('done');
process.exit(0);
