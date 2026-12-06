// Summarize a catalog soak (scripts/catalog-soak.mjs output) as Markdown.
// Usage: node scripts/soak-report.mjs <soakDir> > report.md
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const lines = readFileSync(join(dir, 'samples.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const final = existsSync(join(dir, 'final.json')) ? JSON.parse(readFileSync(join(dir, 'final.json'), 'utf8')) : null;
const MB = (b) => (b / 1048576).toFixed(1);
const pct = (a, p) => { const v = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null; };
const avg = (a) => { const v = a.filter((x) => x != null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const r0 = (x) => (x == null ? '—' : Math.round(x));
const r2 = (x) => (x == null ? '—' : x.toFixed(2));

// Attach each sample to the phase it ran in.
let phase = null; const samples = [];
for (const l of lines) { if (l.phase) { phase = l.phase === 'worker-up' && phase === 'provider-outage' ? 'recovered' : l.phase; continue; } samples.push({ ...l, phase }); }
const t0 = new Date(samples[0].t), tEnd = new Date(samples.at(-1).t);
const out = [];
const p = (s = '') => out.push(s);

p(`# Catalog soak report`);
p();
p(`Run: ${t0.toISOString()} → ${tEnd.toISOString()} (${Math.round((tEnd - t0) / 60000)} min, ${samples.length} one-minute samples). Postgres 17 (embedded, standard build), web and worker as separate processes, then one inline process. RPC: public mainnet endpoint, metered as if keyed (1 credit per request sent).`);
p();
p(`## Phases`);
p();
for (const l of lines.filter((x) => x.phase)) p(`- ${new Date(l.t).toISOString().slice(11, 16)}Z **${l.phase}**${l.note ? ` — ${l.note}` : ''}`);
p();

// ---- process resources ----
p(`## Memory, CPU and latency by phase`);
p();
p(`RSS is the process working set. CPU share is the fraction of one core used between samples on this machine (a Render 0.5 CPU instance is slower; read these as relative). Latency is measured from the soak driver: \`/healthz\`, \`/api/catalog/coins\` (300 coins), \`/api/catalog/health\`, and a full live solo room (build pool, freeze snapshot, publish, read state).`);
p();
p(`| Phase | Process | RSS avg / max MB | CPU share avg / p95 | healthz p50/p95 ms | coins p50/p95 | health p50/p95 | new live room p50/p95 | room pool mode |`);
p(`|---|---|---|---|---|---|---|---|---|`);
const phases = [...new Set(samples.map((s) => s.phase))];
for (const ph of phases) {
  const ss = samples.filter((s) => s.phase === ph);
  for (const proc of ['web', 'worker']) {
    const rss = ss.map((s) => s.procs?.[proc]?.rssMb).filter((x) => x != null);
    if (!rss.length) continue;
    const cpu = ss.map((s) => s.procs?.[proc]?.cpuShare);
    const lat = (k) => { const v = ss.map((s) => s.latency?.[k]?.last); return `${r0(pct(v, 0.5))} / ${r0(pct(v, 0.95))}`; };
    const modes = proc === 'web' ? Object.entries(ss.reduce((m, s) => { const k = s.web?.room?.mode ?? 'n/a'; m[k] = (m[k] ?? 0) + 1; return m; }, {})).map(([k, v]) => `${k} ×${v}`).join(', ') : '';
    p(`| ${ph} | ${proc}${ph === 'inline' && proc === 'web' ? ' + worker' : ''} | ${r0(avg(rss))} / ${r0(Math.max(...rss))} | ${r2(avg(cpu))} / ${r2(pct(cpu, 0.95))} | ${proc === 'web' ? lat('healthz') : ''} | ${proc === 'web' ? lat('coins') : ''} | ${proc === 'web' ? lat('health') : ''} | ${proc === 'web' ? lat('room') : ''} | ${modes} |`);
  }
}
p();

// ---- storage ----
p(`## Storage growth (Postgres)`);
p();
const withSizes = samples.filter((s) => s.sizes && s.dbBytes);
const first = withSizes[0], last = withSizes.at(-1);
const hours = (new Date(last.t) - new Date(first.t)) / 3600_000;
p(`Database size ${MB(first.dbBytes)} MB → ${MB(last.dbBytes)} MB over ${hours.toFixed(1)} h (${MB((last.dbBytes - first.dbBytes) / hours)} MB/h on average, before any token reached its retention age).`);
p();
p(`| Table | rows at end | heap MB | index MB | total MB | growth MB/h |`);
p(`|---|---|---|---|---|---|`);
for (const t of last.sizes.filter((x) => x.total > 16384)) {
  const f = first.sizes.find((x) => x.table === t.table) ?? { total: 0 };
  p(`| ${t.table} | ${final?.rows?.[t.table] ?? t.estRows} | ${MB(t.heap)} | ${MB(t.indexes)} | ${MB(t.total)} | ${MB((t.total - f.total) / hours)} |`);
}
p();

// ---- RPC ----
if (final?.rpcUsage?.length) {
  p(`## RPC credits`);
  p();
  const by = {};
  for (const r of final.rpcUsage) { const m = (by[r.method] ??= { calls: 0, retries: 0, errors: 0, limited: 0, credits: 0 }); for (const k of Object.keys(m)) m[k] += r[k]; }
  const total = Object.values(by).reduce((s, m) => s + m.credits, 0);
  const runH = (new Date(final.ended) - new Date(final.started)) / 3600_000;
  p(`| Method | calls | retries | rate-limited | final errors | credits |`);
  p(`|---|---|---|---|---|---|`);
  for (const [k, m] of Object.entries(by)) p(`| ${k} | ${m.calls} | ${m.retries} | ${m.limited} | ${m.errors} | ${m.credits} |`);
  p(`| **total** | | | | | **${total}** (${Math.round(total / runH)}/h over ${runH.toFixed(1)} h → **${Math.round((total / runH) * 730).toLocaleString('en-US')} a month**) |`);
  p();
  const hourly = {};
  for (const r of final.rpcUsage) hourly[r.hour] = (hourly[r.hour] ?? 0) + r.credits;
  p(`Credits per clock hour: ${Object.entries(hourly).map(([h, c]) => `${h.slice(11, 16)}Z ${c}`).join(' · ')}.`);
  p();
}

// ---- feed health ----
p(`## Queue lag, backlog and coverage`);
p();
p(`| Time | Phase | creates pending | oldest pending (s) | migrations pending | ranges | origin backlog | median quote age (s) | eligible 24h | fresh picks |`);
p(`|---|---|---|---|---|---|---|---|---|---|`);
for (const s of samples.filter((x, i) => i % 5 === 0 || x === samples.at(-1))) {
  const h = s.health; if (!h) continue;
  p(`| ${s.t.slice(11, 16)}Z | ${s.phase} | ${h.chain.creates.pending} | ${h.chain.creates.queueLagSec} | ${h.chain.migrations.pending} | ${h.chain.creates.ranges + h.chain.migrations.ranges} | ${h.backlog.awaitingOrigin} | ${h.freshness.medianQuoteAgeSec ?? '—'} | ${h.counts.eligible24h} | ${h.counts.freshPicks} |`);
}
p();
if (final) {
  p(`Coverage over the whole run (chain signatures by final status):`);
  p();
  for (const [ix, st] of Object.entries(final.coverage)) {
    const n = Object.values(st).reduce((a, b) => a + b, 0);
    const missing = (st.unavailable ?? 0) + (st.expired ?? 0) + (st.pending ?? 0);
    p(`- **${ix}**: ${n} signatures — ${Object.entries(st).map(([k, v]) => `${k} ${v}`).join(', ')}. Not covered: ${missing} (${((missing / n) * 100).toFixed(1)}%).`);
  }
  p();
  p(`Stream gaps:`);
  p();
  for (const g of final.gaps) p(`- ${new Date(g.from_at).toISOString().slice(11, 19)} → ${new Date(g.to_at).toISOString().slice(11, 19)}Z: **${g.status}**${g.note ? ` — ${g.note}` : ''}`);
  p();
  p(`Events by source: ${Object.entries(last.health?.eventsBySource ?? {}).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  p();
}

// ---- boards ----
const bdir = join(dir, 'boards');
if (existsSync(bdir)) {
  p(`## Sample boards`);
  p();
  for (const f of readdirSync(bdir).sort()) {
    const b = JSON.parse(readFileSync(join(bdir, f), 'utf8'));
    p(`### ${b.at.slice(0, 16).replace('T', ' ')}Z — ${b.ok ? `${b.cards.length} cards, window ${b.window}, ${b.mix.graduated} graduated / ${b.mix.curve} curve / ${b.mix.fresh} fresh (from ${b.mix.eligible} eligible)` : `no live board: ${b.reason}`}`);
    p();
    if (!b.ok) continue;
    p(`| # | Ticker | Phase | Age | Mkt cap / FDV | Liquidity | Art | Links |`);
    p(`|---|---|---|---|---|---|---|---|`);
    b.cards.forEach((c, i) => {
      const age = c.launchedAt ? `${Math.round((new Date(b.at) - new Date(c.launchedAt)) / 60000)} min` : c.migratedAt ? `${Math.round((new Date(b.at) - new Date(c.migratedAt)) / 60000)} min since graduation` : '—';
      const usd = (v) => (v == null ? '—' : `$${Number(v) >= 1e6 ? `${(Number(v) / 1e6).toFixed(2)}M` : Number(v) >= 1e3 ? `${(Number(v) / 1e3).toFixed(1)}K` : Number(v).toFixed(0)}`);
      p(`| ${i + 1} | ${String(c.symbol ?? '?').replace(/\|/g, '/')} | ${c.phase} | ${age} | ${usd(c.marketCapUsd ?? c.fdvUsd)} | ${usd(c.liquidityUsd)} | ${c.art ? 'cached' : 'none'} | [DEX](${c.links.dex}) · [Pump](${c.links.pump})${c.links.origin ? ` · [tx](${c.links.origin})` : ''} |`);
    });
    p();
  }
}
console.log(out.join('\n'));
