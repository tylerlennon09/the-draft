#!/usr/bin/env node
// End-to-end check of automatic payouts on Solana devnet, with interruptions. Never touches mainnet.
//
//   node tools/devnet-payouts.js <devnet-keypair.json> [--port 5291] [--wait-for-approval]
//
// The keypair file is a throwaway devnet prize wallet (solana-keygen JSON format) holding at least 2.51 devnet SOL.
// The script starts this server as a preview event on devnet, seeds test entrants, freezes the standings, clears the
// flagged runs, confirms winners and gives each a fresh test address. It then approves the payout list (or, with
// --wait-for-approval, waits for someone to press Approve on /contest-admin.html) and lets the server pay. On the way
// the server is made to crash after signing place 2, after broadcasting place 4 and after place 6 is final but before
// it is recorded, and every broadcast of place 8's first transfer is lost. Each crash is restarted from the saved state.
// Finally every payout is checked on chain, independently of the server: one finalized transfer from the prize wallet
// of exactly the award, every recipient's balance equal to exactly one award, and no new transfer after one more
// restart.
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { loadSigner } from '../src/payouts/tx.js';
import { rpcClient, CLUSTERS } from '../src/payouts/rpc.js';
import { PRIZE_POOL_LAMPORTS, PRIZE_LAMPORTS } from '../public/contest-rules.js';

const args = process.argv.slice(2);
const keyFile = args.find((a) => !a.startsWith('--'));
const port = Number(args[args.indexOf('--port') + 1]) || 5291;
const waitForApproval = args.includes('--wait-for-approval');
if (!keyFile) { console.error('usage: node tools/devnet-payouts.js <devnet-keypair.json> [--port 5291] [--wait-for-approval]'); process.exit(1); }

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const secret = readFileSync(keyFile, 'utf8').trim();
const prize = loadSigner(secret).address;
const rpc = rpcClient(CLUSTERS.devnet.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if ((await rpc.genesisHash()) !== CLUSTERS.devnet.genesis) throw new Error('The devnet RPC answered with another genesis hash.');
const needed = PRIZE_POOL_LAMPORTS + PRIZE_LAMPORTS.length * 5000 + 890_880;
const start = await rpc.balance(prize);
log(`prize wallet ${prize} holds ${start / 1e9} devnet SOL; the run needs ${needed / 1e9}`);
if (start < needed) { console.error(`Fund ${prize} on devnet (faucet.solana.com) with at least ${Math.ceil(needed / 1e8) / 10} SOL, then run again.`); process.exit(2); }

const dataDir = mkdtempSync(join(tmpdir(), 'bb-devnet-payouts-'));
const adminKey = randomBytes(12).toString('hex');
const env = {
  ...process.env, PORT: String(port), DATA_DIR: dataDir, CONTEST_PREVIEW: '1', CONTEST_ADMIN_KEY: adminKey,
  PAYOUT_MODE: 'auto', PAYOUT_CLUSTER: 'devnet', PAYOUT_FROM: prize, PAYOUT_SECRET_KEY: secret,
  PAYOUT_TEST_CRASH: 'after-prepare:2,after-send:4,before-mark-sent:6', PAYOUT_TEST_DROP: '8',
};
let server = null, restarts = 0, stopping = false;
function boot() {
  server = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr.on('data', (d) => { const s = String(d).trim(); if (s.includes('payout test')) log('server:', s); });
  server.on('exit', (code) => {
    if (stopping) return;
    log(`server exited (code ${code}); restarting from the saved state`); restarts++;
    setTimeout(boot, 500);
  });
}
const base = `http://localhost:${port}/api/contest/admin`;
async function admin(path = '', body) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-admin-key': adminKey, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.message || r.status), { http: r.status }); return j;
    } catch (e) { if (e.http || k > 40) throw e; await sleep(500); } // server restarting
  }
}

boot();
let v = await admin();
v = await admin('/seed', { count: 14 }); log(`seeded ${v.entrants} test entrants`);
v = await admin('/closeout', {});
for (const r of v.runs.filter((x) => x.state === 'flagged')) v = await admin('/clear', { runId: r.id });
v = await admin('/confirm', {}); log(`winners confirmed: ${v.payouts.length} places`);
for (const p of v.payouts) v = await admin('/test-wallet', { place: p.place });
if (waitForApproval) {
  log(`waiting for approval at http://localhost:${port}/contest-admin.html (organizer key ${adminKey})`);
  while (!(await admin()).autopay.approvals.length) await sleep(2000);
} else {
  v = await admin('/approve-payouts', { hash: v.autopay.pending.hash });
}
log('approved; the server is sending');

const t0 = Date.now();
for (;;) {
  v = await admin();
  const done = v.payouts.filter((p) => p.status === 'sent').length, failed = v.payouts.filter((p) => p.status === 'failed');
  if (failed.length) throw new Error(`payout failed: ${JSON.stringify(failed.map((p) => [p.place, p.history.at(-1)]))} ${v.autopay.lastError}`);
  if (done === v.payouts.length) break;
  if (Date.now() - t0 > 20 * 60_000) throw new Error(`timed out with ${done}/${v.payouts.length} sent; ${v.autopay.lastError ?? ''}`);
  await sleep(5000);
}
log(`all ${v.payouts.length} sent after ${Math.round((Date.now() - t0) / 1000)} s and ${restarts} restarts`);

// one more restart: nothing new may go out
const before = await rpc.balance(prize);
server.kill(); await sleep(15_000);
const after = await rpc.balance(prize);

// independent check, straight from the chain
const results = [];
for (const p of v.payouts) {
  const tx = await rpc.transaction(p.tx);
  const keys = tx.transaction.message.accountKeys; const i = keys.indexOf(p.wallet);
  const delta = tx.meta.postBalances[i] - tx.meta.preBalances[i];
  const bal = await rpc.balance(p.wallet);
  results.push({ place: p.place, attempts: p.auto.attempts.map((a) => a.state + (a.adopted ? ' (adopted)' : '')).join(','), from: keys[0] === prize, delta, balance: bal, ok: !tx.meta.err && keys[0] === prize && delta === p.lamports && bal === p.lamports, tx: p.tx });
}
stopping = true; server.kill();
const spent = start - after;
console.log(JSON.stringify({ prize, restarts, results, prizeSpent: spent, expectedSpent: PRIZE_POOL_LAMPORTS + PRIZE_LAMPORTS.length * 5000, changedAfterFinalRestart: before !== after, audit: v.audit.filter((a) => /payout|approve/.test(a.action)).map((a) => [a.action, a.place ?? '', a.tx?.slice(0, 10) ?? ''].join(' ')) }, null, 1));
const ok = results.every((r) => r.ok) && spent === PRIZE_POOL_LAMPORTS + PRIZE_LAMPORTS.length * 5000 && before === after;
console.log(ok ? 'DEVNET PAYOUT CHECK PASSED' : 'DEVNET PAYOUT CHECK FAILED');
process.exit(ok ? 0 : 1);
