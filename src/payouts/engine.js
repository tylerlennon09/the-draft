// Automatic SOL payouts for the 24-hour challenge, sent from a dedicated prize wallet.
//
// The organizer reviews flagged runs, confirms the winners and then approves the payout list once: places, recipient
// addresses and amounts. From then on this engine sends each approved award, one at a time, and records it as sent
// only after the transfer is finalized on chain and its contents (from, to, amount, no error) are checked.
//
// No payout can be sent twice:
//  - Write-ahead. Each transfer is signed and saved to disk (with its signature and the last block height its blockhash
//    is valid for) before it is broadcast. A crash at any point leaves a record of what may be in flight.
//  - One live attempt per place. While an attempt might still land, the engine only rebroadcasts the same signed bytes
//    (same signature, so the network can include it at most once). A new attempt is made only once the old one is
//    proven dead: its blockhash has expired at finalized height and the signature is not on chain.
//  - Memo check. Each transfer carries a memo naming the event, place, amount and recipient. Before any new attempt the
//    engine looks for that memo in the prize wallet's finalized history and adopts a match instead of sending again.
//  - Reconcile first. Every step (and every restart) settles the in-flight attempts before anything new is sent.
//  - An on-chain failure, or a finalized transfer that does not match its payout, pauses all sending for the organizer.
//
// Funding is checked (finalized balance) before every new transfer: the rest of the unsent awards, their fees and the
// wallet's rent reserve must all be covered. The key comes only from the environment (PAYOUT_SECRET_KEY), is removed
// from the environment once read, and is never saved, logged or returned by any route.
import { createHash } from 'node:crypto';
import { loadSigner, signedTransfer } from './tx.js';
import { rpcClient, CLUSTERS } from './rpc.js';
import { setStatus, audit, ContestError } from '../contest.js';
import { solText } from '../../public/contest-rules.js';

export const FEE_LAMPORTS = 5000;            // one signature
export const RENT_RESERVE_LAMPORTS = 890_880; // rent-exempt minimum for a plain account
const REBROADCAST_MS = 2000;
const err = (s, c, m) => { throw new ContestError(s, c, m); };

/**
 * Settings from the environment:
 *   PAYOUT_MODE=auto            turn automatic payouts on (default off: payouts stay manual)
 *   PAYOUT_CLUSTER              devnet | mainnet-beta (checked against the RPC's genesis hash)
 *   PAYOUT_RPC_URL              optional; defaults to the cluster's public endpoint
 *   PAYOUT_FROM                 the prize wallet's public address; the key must belong to it
 *   PAYOUT_SECRET_KEY           the prize wallet keypair (secret; set only in the host's secret settings)
 *   PAYOUT_ALLOW_MAINNET=1      required as well before anything is sent on mainnet
 */
export function payoutConfig(env = process.env) {
  const mode = env.PAYOUT_MODE === 'auto' ? 'auto' : 'off';
  const cluster = env.PAYOUT_CLUSTER || '';
  const problems = [];
  let signer = null;
  if (mode === 'auto') {
    if (!CLUSTERS[cluster]) problems.push('PAYOUT_CLUSTER must be devnet or mainnet-beta.');
    if (cluster === 'mainnet-beta' && env.PAYOUT_ALLOW_MAINNET !== '1') problems.push('Mainnet payouts are not enabled (PAYOUT_ALLOW_MAINNET=1).');
    if (!env.PAYOUT_FROM) problems.push('PAYOUT_FROM (the prize wallet address) is not set.');
    if (!env.PAYOUT_SECRET_KEY) problems.push('PAYOUT_SECRET_KEY is not set.');
    else {
      try { signer = loadSigner(env.PAYOUT_SECRET_KEY); } catch (e) { problems.push(e.message); }
      if (signer && env.PAYOUT_FROM && signer.address !== env.PAYOUT_FROM) { problems.push('PAYOUT_SECRET_KEY does not belong to PAYOUT_FROM.'); signer = null; }
    }
  }
  delete env.PAYOUT_SECRET_KEY; // read once; nothing later in the process can print or pass it on
  return { mode, cluster, from: env.PAYOUT_FROM || null, rpcUrl: env.PAYOUT_RPC_URL || CLUSTERS[cluster]?.url || null, signer, problems, explorer: CLUSTERS[cluster]?.explorer ?? '' };
}

export const memoFor = (c, p) => `bag-breach ${c.id} place ${p.place} ${p.lamports} ${String(p.wallet).slice(0, 8)}`;
const live = (p) => p.auto?.attempts.find((a) => a.state === 'prepared' || a.state === 'broadcast') ?? null;
const owed = (p) => !!p.auto && p.status !== 'sent';

/**
 * The engine. `rpc` and `crash` are injectable for tests; `save` must write the contest state durably before it returns.
 * `crash(point, payout)` is a test hook called at the moments a process could die (devnet and tests only).
 */
export function payoutEngine({ cfg, rpc = cfg.rpcUrl ? rpcClient(cfg.rpcUrl) : null, save, now = Date.now, crash = () => {} }) {
  let busy = false, clusterOk = false;

  async function checkCluster() {
    if (clusterOk) return;
    const g = await rpc.genesisHash();
    if (g !== CLUSTERS[cfg.cluster].genesis) err(409, 'wrong_cluster', `The payout RPC is not ${cfg.cluster} (genesis ${g}).`);
    clusterOk = true;
  }
  const ready = () => cfg.mode === 'auto' && cfg.signer && !cfg.problems.length;

  /** The rows an approval would cover now, and a hash of exactly that list for the organizer to approve. */
  function pending(c) {
    const rows = c.payouts.filter((p) => !p.auto && p.status !== 'sent' && p.wallet).map((p) => ({ place: p.place, name: p.name, wallet: p.wallet, lamports: p.lamports, sol: solText(p.lamports), test: p.test }));
    const hash = createHash('sha256').update(JSON.stringify([c.id, cfg.cluster, cfg.from, rows.map((r) => [r.place, r.wallet, r.lamports])])).digest('hex').slice(0, 16);
    return { rows, hash, waiting: c.payouts.filter((p) => !p.auto && p.status !== 'sent' && !p.wallet).map((p) => p.place) };
  }

  /** The organizer approves the list they were shown (by its hash). Every row is checked again here. */
  async function approve(c, { hash, now: t = now() }) {
    if (!ready()) err(409, 'payouts_off', cfg.problems[0] ?? 'Automatic payouts are off on this server.');
    if (!c.review.confirmedAt) err(409, 'not_confirmed', 'Confirm the winners first.');
    await checkCluster();
    const pend = pending(c);
    if (!pend.rows.length) err(409, 'nothing_to_approve', 'No confirmed winner with an address is waiting for approval.');
    if (hash !== pend.hash) err(409, 'stale', 'The payout list changed since this page loaded. Reload, check it again, then approve.');
    if (cfg.cluster === 'mainnet-beta' && (!c.prizes.approved || pend.rows.some((r) => r.test))) err(409, 'test_rows', 'Test rows cannot be paid on mainnet.');
    const wallets = c.payouts.filter((p) => p.wallet).map((p) => p.wallet);
    for (const r of pend.rows) {
      if (r.wallet === cfg.from) err(409, 'self', `Place ${r.place}: the address is the prize wallet itself.`);
      if (wallets.filter((w) => w === r.wallet).length > 1) err(409, 'wallet_in_use', `Place ${r.place}: the address is used for another place.`);
      if (r.lamports < RENT_RESERVE_LAMPORTS) err(409, 'too_small', `Place ${r.place}: the award is below the rent-exempt minimum.`);
    }
    c.autopay ??= { cluster: cfg.cluster, from: cfg.from, approvals: [], paused: false, lastError: null, lastCheck: null };
    if (c.autopay.from !== cfg.from || c.autopay.cluster !== cfg.cluster) err(409, 'wallet_changed', 'Payouts for this event were approved from another prize wallet or cluster.');
    for (const r of pend.rows) {
      const p = c.payouts.find((x) => x.place === r.place);
      p.walletConfirmed = true; p.auto = { approvedAt: t, memo: memoFor(c, p), attempts: [] };
      setStatus(p, 'approved', t);
    }
    c.autopay.approvals.push({ at: t, hash, places: pend.rows.map((r) => r.place) });
    audit(c, t, 'approve-payouts', { hash, cluster: cfg.cluster, from: cfg.from, places: pend.rows.map((r) => [r.place, r.wallet, r.lamports]) });
    save();
  }

  function pause(c, paused, t = now()) { if (!c.autopay) err(409, 'not_approved', 'Nothing approved yet.'); c.autopay.paused = paused; audit(c, t, paused ? 'pause-payouts' : 'resume-payouts'); save(); }

  /** A place whose transfer failed on chain goes back in the queue, once the organizer has dealt with the cause. */
  function retry(c, place, t = now()) {
    const p = c.payouts.find((x) => x.place === place) ?? err(404, 'no_payout', 'No such place.');
    if (p.status !== 'failed' || live(p)) err(409, 'not_failed', 'Only a failed payout with nothing in flight can be retried.');
    setStatus(p, 'approved', t); audit(c, t, 'retry-payout', { place }); save();
  }

  function markSent(c, p, a, t) {
    a.state = 'landed'; p.tx = a.signature;
    setStatus(p, 'sent', t, { tx: a.signature, to: p.wallet, lamports: p.lamports, auto: true });
    audit(c, t, 'payout', { place: p.place, tx: a.signature, to: p.wallet, lamports: p.lamports, test: p.test, auto: true, cluster: cfg.cluster });
    save();
  }
  function halt(c, p, a, why, t) {
    if (a) { a.state = 'failed'; a.error = why; }
    setStatus(p, 'failed', t, { error: why }); c.autopay.paused = true; c.autopay.lastError = `Place ${p.place}: ${why}. Payouts are paused.`;
    audit(c, t, 'payout-failed', { place: p.place, error: why, tx: a?.signature ?? null }); save();
  }

  /** Does this finalized transaction move exactly this payout? */
  async function matches(c, p, sig) {
    const tx = await rpc.transaction(sig);
    if (!tx) return null; // not finalized yet
    const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
    const i = keys.indexOf(p.wallet);
    const ok = !tx.meta.err && keys[0] === cfg.from && i > 0 && tx.meta.postBalances[i] - tx.meta.preBalances[i] === p.lamports;
    return { ok, err: tx.meta.err };
  }

  /** Settle one in-flight attempt: landed, failed, still possible (rebroadcast) or dead (expired). */
  async function reconcile(c, p, a, t) {
    const st = await rpc.status(a.signature);
    if (st) {
      if (st.err) return halt(c, p, a, `the transfer failed on chain (${JSON.stringify(st.err)})`, t);
      if (st.confirmationStatus !== 'finalized') return; // landed; waiting for finality
      const m = await matches(c, p, a.signature);
      if (!m) return;
      crash('before-mark-sent', p);
      return m.ok ? markSent(c, p, a, t) : halt(c, p, a, 'the finalized transfer does not match the payout', t);
    }
    const height = await rpc.blockHeight();
    if (height > a.lastValidBlockHeight) {
      // the blockhash is dead at finalized height, so the signature can never land; look once more to be sure
      const m = await matches(c, p, a.signature);
      if (m) return m.ok ? markSent(c, p, a, t) : halt(c, p, a, 'the finalized transfer does not match the payout', t);
      a.state = 'expired'; a.expiredAt = t; audit(c, t, 'payout-expired', { place: p.place, tx: a.signature }); save();
      return;
    }
    if (t - (a.lastBroadcastAt ?? 0) >= REBROADCAST_MS) await broadcast(c, p, a, t); // same bytes, same signature
  }

  async function broadcast(c, p, a, t) {
    a.lastBroadcastAt = t; a.broadcasts = (a.broadcasts ?? 0) + 1;
    try {
      if (crash('drop-send', p) === 'drop') throw new Error('simulated network loss');
      await rpc.send(a.wire); a.state = 'broadcast'; a.sendError = null;
    } catch (e) { a.sendError = String(e.message).slice(0, 200); }
    save();
  }

  /** Look for this payout in the prize wallet's own finalized history (by memo) before sending anything new. */
  async function findOnChain(c, p) {
    const hist = await rpc.history(cfg.from);
    for (const h of hist) {
      if (h.err || !String(h.memo ?? '').includes(p.auto.memo)) continue;
      const m = await matches(c, p, h.signature);
      if (m?.ok) return h.signature;
    }
    return null;
  }

  /** One pass: settle what is in flight, then start at most one new transfer. Safe to call as often as you like. */
  async function step(c) {
    if (busy || !ready() || !c.autopay) return;
    const owing = c.payouts.filter(owed);
    if (!owing.length) return;
    busy = true;
    const t = now();
    try {
      await checkCluster();
      for (const p of owing) { const a = live(p); if (a) await reconcile(c, p, a, t); }
      if (c.autopay.paused || owing.some((p) => live(p))) return;
      const p = owing.find((x) => x.status === 'approved' || x.status === 'sending');
      if (!p) return;
      const found = await findOnChain(c, p);
      if (found) { p.auto.attempts.push({ n: p.auto.attempts.length + 1, signature: found, state: 'broadcast', adopted: true, createdAt: t }); return markSent(c, p, p.auto.attempts.at(-1), t); }
      // funding: every unsent approved award, a fee for each and the wallet's rent reserve
      const rest = c.payouts.filter((x) => owed(x) && x.status !== 'failed');
      const needed = rest.reduce((s, x) => s + x.lamports + FEE_LAMPORTS, 0) + RENT_RESERVE_LAMPORTS;
      const balance = await rpc.balance(cfg.from);
      c.autopay.lastCheck = { at: t, balance, needed };
      if (balance < needed) { c.autopay.lastError = `The prize wallet holds ${solText(balance)}; the ${rest.length} unsent award(s), fees and reserve need ${solText(needed)}. Nothing was sent.`; save(); return; }
      c.autopay.lastError = null;
      const { blockhash, lastValidBlockHeight } = await rpc.latestBlockhash();
      const { signature, wire } = signedTransfer(cfg.signer, { to: p.wallet, lamports: p.lamports, blockhash, memo: p.auto.memo });
      const a = { n: p.auto.attempts.length + 1, signature, wire, blockhash, lastValidBlockHeight, state: 'prepared', createdAt: t };
      p.auto.attempts.push(a);
      if (p.status !== 'sending') setStatus(p, 'sending', t, { tx: signature });
      save(); // write-ahead: on disk before it can reach the network
      crash('after-prepare', p);
      await broadcast(c, p, a, t);
      crash('after-send', p);
    } catch (e) {
      if (e?.code === 'simulated_crash') throw e;
      c.autopay.lastError = `Payout check failed: ${String(e.message).slice(0, 200)}. Will try again.`;
    } finally { busy = false; }
  }

  /**
   * Read-only readiness check, also while sending is disabled: the RPC is the named cluster, the key belongs to the
   * prize wallet, and the finalized balance covers every award not yet sent (all ten before approval), a fee each and
   * the rent reserve. Sends nothing.
   */
  let probeResult = null;
  async function probe(c, t = now()) {
    const r = { at: t, cluster: cfg.cluster || null, from: cfg.from, signerMatches: !!cfg.signer && cfg.signer.address === cfg.from };
    try {
      if (!rpc || !CLUSTERS[cfg.cluster]) throw new Error('No payout cluster configured.');
      const g = await rpc.genesisHash(); r.clusterOk = g === CLUSTERS[cfg.cluster].genesis;
      r.balance = cfg.from ? await rpc.balance(cfg.from) : null;
      const unsent = c.payouts.length ? c.payouts.filter((p) => p.status !== 'sent').map((p) => p.lamports) : [...c.prizes.lamports];
      r.needed = unsent.reduce((s, l) => s + l + FEE_LAMPORTS, 0) + RENT_RESERVE_LAMPORTS;
      r.funded = r.balance != null && r.balance >= r.needed;
    } catch (e) { r.error = String(e.message).slice(0, 200); }
    r.ok = !!(r.clusterOk && r.signerMatches && r.funded);
    probeResult = r; return r;
  }

  function view(c) {
    return {
      probe: probeResult,
      mode: cfg.mode, cluster: cfg.cluster || null, from: cfg.from, problems: cfg.problems, explorer: cfg.explorer, ready: !!ready(),
      paused: !!c.autopay?.paused, lastError: c.autopay?.lastError ?? null, lastCheck: c.autopay?.lastCheck ?? null, approvals: c.autopay?.approvals ?? [],
      pending: c.review.confirmedAt ? pending(c) : null,
    };
  }

  return { step, approve, pause, retry, view, pending, probe, sending: () => !!ready(), get busy() { return busy; } };
}
