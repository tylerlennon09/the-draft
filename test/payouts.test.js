// Automatic payouts against a simulated chain: every place is paid exactly once through lost broadcasts, a broadcast
// that lands but reports an error, crashes at every point a process can die, lost saved state, low funds and
// on-chain failures. The devnet run (tools/devnet-payouts.js) covers the same flow against the real network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { payoutConfig, payoutEngine, FEE_LAMPORTS, RENT_RESERVE_LAMPORTS } from '../src/payouts/engine.js';
import { loadSigner, signedTransfer, verifyWire, transferMessage } from '../src/payouts/tx.js';
import { CLUSTERS, RpcError } from '../src/payouts/rpc.js';
import { base58Encode, base58Decode } from '../src/board/solana.js';
import { testWallet, recordPayout, submitWallet } from '../src/contest.js';
import { PRIZE_LAMPORTS, PRIZE_POOL_LAMPORTS } from '../public/contest-rules.js';

function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16), pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
  return { json: JSON.stringify([...seed, ...pub]), b58: base58Encode(Buffer.concat([seed, pub])), address: base58Encode(pub) };
}

/** A small chain: blocks, finality two blocks behind, blockhash lifetimes, fees, balances and memo history. */
function fakeChain({ genesis = CLUSTERS.devnet.genesis } = {}) {
  const ch = { height: 1000, balances: new Map(), txs: new Map(), hashes: new Map(), sends: 0, mode: {}, genesis };
  const fin = () => ch.height - 2;
  function parse(wire) {
    const b = Buffer.from(wire, 'base64'); const sig = base58Encode(b.subarray(1, 65)); const m = b.subarray(65);
    const key = (i) => base58Encode(m.subarray(4 + 32 * i, 36 + 32 * i));
    let o = 4 + 32 * 4; const blockhash = base58Encode(m.subarray(o, o + 32)); o += 32;
    o += 1; o += 1 + 1 + 2 + 1; const lamports = Number(m.readBigUInt64LE(o + 4)); o += 12;
    o += 1 + 1; const len = m[o]; const memo = m.subarray(o + 1, o + 1 + len).toString('utf8');
    return { sig, from: key(0), to: key(1), blockhash, lamports, memo };
  }
  function apply(t) {
    if (ch.txs.has(t.sig)) return;
    const vh = ch.hashes.get(t.blockhash);
    if (vh === undefined || ch.height > vh) throw new RpcError(-32002, 'Blockhash not found');
    const bal = ch.balances.get(t.from) ?? 0;
    const pre = [bal, ch.balances.get(t.to) ?? 0];
    let err = null;
    if (ch.mode.failOnChain?.has(t.to)) err = { InstructionError: [0, 'Custom'] };
    else if (bal < t.lamports + FEE_LAMPORTS) err = { InstructionError: [0, { Custom: 1 }] };
    ch.balances.set(t.from, bal - FEE_LAMPORTS);
    if (!err) { ch.balances.set(t.from, ch.balances.get(t.from) - t.lamports); ch.balances.set(t.to, pre[1] + t.lamports); }
    ch.txs.set(t.sig, { ...t, at: ch.height, err, pre, post: [ch.balances.get(t.from), ch.balances.get(t.to) ?? 0] });
  }
  ch.advance = (n = 1) => { ch.height += n; };
  ch.transfersTo = (to) => [...ch.txs.values()].filter((t) => t.to === to && !t.err);
  ch.rpc = {
    genesisHash: async () => ch.genesis,
    balance: async (a) => ch.balances.get(a) ?? 0,
    latestBlockhash: async () => { const h = base58Encode(Buffer.from(Array.from({ length: 32 }, () => Math.random() * 256 | 0))); ch.hashes.set(h, ch.height + 150); return { blockhash: h, lastValidBlockHeight: ch.height + 150 }; },
    blockHeight: async () => fin(),
    send: async (wire) => {
      ch.sends++; const t = parse(wire);
      if (ch.mode.drop?.(t)) throw new Error('fetch failed');
      apply(t);
      if (ch.mode.landThenThrow?.(t)) throw new Error('The operation was aborted due to timeout');
      return t.sig;
    },
    status: async (sig) => { const t = ch.txs.get(sig); return t ? { err: t.err, confirmationStatus: t.at <= fin() ? 'finalized' : 'confirmed' } : null; },
    transaction: async (sig) => { const t = ch.txs.get(sig); if (!t || t.at > fin()) return null; return { transaction: { message: { accountKeys: [t.from, t.to, '11111111111111111111111111111111', 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'] } }, meta: { err: t.err, preBalances: [...t.pre, 1, 1], postBalances: [...t.post, 1, 1] } }; },
    history: async (a) => [...ch.txs.values()].filter((t) => t.from === a && t.at <= fin()).reverse().map((t) => ({ signature: t.sig, err: t.err, memo: `[${t.memo.length}] ${t.memo}` })),
  };
  return ch;
}

/** Ten confirmed winners with addresses, as the contest leaves them after review. */
function contest() {
  return {
    id: 'pve-2026121000', review: { confirmedAt: 1 }, prizes: { approved: false }, audit: [],
    payouts: PRIZE_LAMPORTS.map((l, k) => ({ place: k + 1, entrantId: `E${k}`, name: `Player ${k + 1}`, lamports: l, wallet: testWallet(), walletConfirmed: false, status: 'wallet_submitted', tx: null, history: [], test: true })),
  };
}

/** A server that can be stopped and started: state survives only through what `save` wrote. */
function harness({ chain = fakeChain(), env = {}, funds = PRIZE_POOL_LAMPORTS + 1e9 } = {}) {
  const kp = keypair();
  const h = { chain, kp, clock: 10_000, disk: null, snapshots: [], crashAt: null };
  chain.balances.set(kp.address, funds);
  h.boot = () => {
    const cfg = payoutConfig({ PAYOUT_MODE: 'auto', PAYOUT_CLUSTER: 'devnet', PAYOUT_FROM: kp.address, PAYOUT_SECRET_KEY: kp.json, ...env });
    h.c = h.disk ? JSON.parse(h.disk) : (h.c ?? contest());
    h.eng = payoutEngine({
      cfg, rpc: chain.rpc, now: () => h.clock,
      save: () => { h.disk = JSON.stringify(h.c); h.snapshots.push(h.disk); },
      crash: (point, p) => { if (h.crashAt?.(point, p)) { h.crashAt = null; throw Object.assign(new Error('crash'), { code: 'simulated_crash' }); } },
    });
    return h;
  };
  h.approve = async () => h.eng.approve(h.c, { hash: h.eng.pending(h.c).hash, now: h.clock });
  /** Step until every approved place is settled; a simulated crash restarts the server from disk. */
  h.run = async (max = 2000) => {
    for (let i = 0; i < max; i++) {
      try { await h.eng.step(h.c); } catch (e) { if (e.code !== 'simulated_crash') throw e; h.crashes = (h.crashes ?? 0) + 1; h.boot(); }
      chain.advance(1); h.clock += 3000;
      if (h.c.payouts.every((p) => !p.auto || p.status === 'sent' || p.status === 'failed') && h.c.payouts.some((p) => p.auto)) return i;
    }
    throw new Error('payouts did not settle');
  };
  h.onceEach = () => { for (const p of h.c.payouts) assert.equal(chain.transfersTo(p.wallet).length, 1, `place ${p.place} paid ${chain.transfersTo(p.wallet).length} times`); };
  return h.boot();
}

test('a transfer is a valid signed legacy transaction with the payout memo', () => {
  const kp = keypair(); const s = loadSigner(kp.json);
  assert.equal(s.address, kp.address); assert.equal(loadSigner(kp.b58).address, kp.address);
  const to = testWallet();
  const { signature, wire } = signedTransfer(s, { to, lamports: 100_000_000, blockhash: kp.address, memo: 'bag-breach x place 4' });
  assert.ok(verifyWire(wire));
  assert.equal(base58Decode(signature).length, 64);
  assert.throws(() => transferMessage({ from: kp.address, to: kp.address, lamports: 1, blockhash: kp.address }), /prize wallet itself/);
  const bad = JSON.parse(kp.json); bad[40] ^= 1;
  assert.throws(() => loadSigner(JSON.stringify(bad)), /does not match/);
});

test('the key is read once, removed from the environment and never shown', () => {
  const kp = keypair(); const env = { PAYOUT_MODE: 'auto', PAYOUT_CLUSTER: 'devnet', PAYOUT_FROM: kp.address, PAYOUT_SECRET_KEY: kp.json };
  const cfg = payoutConfig(env);
  assert.equal(env.PAYOUT_SECRET_KEY, undefined);
  assert.deepEqual(cfg.problems, []);
  const h = harness();
  const shown = JSON.stringify(h.eng.view(h.c));
  assert.ok(!shown.includes(h.kp.json) && !shown.includes(h.kp.b58));
});

test('settings that cannot send are refused: wrong key, mainnet not enabled, wrong cluster', async () => {
  const kp = keypair(), other = keypair();
  assert.match(payoutConfig({ PAYOUT_MODE: 'auto', PAYOUT_CLUSTER: 'devnet', PAYOUT_FROM: other.address, PAYOUT_SECRET_KEY: kp.json }).problems.join(), /does not belong/);
  assert.match(payoutConfig({ PAYOUT_MODE: 'auto', PAYOUT_CLUSTER: 'mainnet-beta', PAYOUT_FROM: kp.address, PAYOUT_SECRET_KEY: kp.json }).problems.join(), /not enabled/);
  assert.equal(payoutConfig({}).mode, 'off');
  const h = harness({ chain: fakeChain({ genesis: CLUSTERS['mainnet-beta'].genesis }) });
  await assert.rejects(h.approve(), /not devnet/);
});

test('happy path: one approval pays all ten places once, each recorded with its finalized signature', async () => {
  const h = harness();
  await h.approve();
  await h.run();
  h.onceEach();
  for (const p of h.c.payouts) { assert.equal(p.status, 'sent'); assert.equal(p.tx, p.auto.attempts.at(-1).signature); assert.ok(h.chain.txs.get(p.tx)); }
  assert.equal(h.chain.balances.get(h.kp.address), 1e9 - 10 * FEE_LAMPORTS);
  assert.ok(h.c.audit.some((a) => a.action === 'approve-payouts'));
  assert.equal(h.c.audit.filter((a) => a.action === 'payout' && a.auto).length, 10);
});

test('a broadcast that lands but reports an error is not sent again', async () => {
  const h = harness();
  h.chain.mode.landThenThrow = (t) => t.to === h.c.payouts[1].wallet;
  await h.approve(); await h.run();
  h.onceEach();
  assert.equal(h.c.payouts[1].auto.attempts.length, 1);
});

test('a lost broadcast is retried with the same signature, and a new transfer only after the first expires', async () => {
  const h = harness();
  const target = h.c.payouts[2].wallet; let first = null;
  h.chain.mode.drop = (t) => t.to === target && (first ??= t.sig) === t.sig; // every send of the first attempt is lost
  await h.approve(); await h.run();
  h.onceEach();
  const at = h.c.payouts[2].auto.attempts;
  assert.equal(at.length, 2); assert.equal(at[0].state, 'expired'); assert.ok(at[0].broadcasts > 1); assert.equal(at[1].state, 'landed');
});

for (const point of ['after-prepare', 'after-send', 'before-mark-sent']) {
  test(`a crash ${point} is reconciled on restart without paying twice`, async () => {
    const h = harness();
    h.crashAt = (pt, p) => pt === point && p.place === 4;
    await h.approve(); await h.run();
    assert.equal(h.crashes, 1);
    h.onceEach();
    assert.equal(h.c.payouts[3].auto.attempts.length, 1);
  });
}

test('saved state that lost an in-flight transfer is recovered from the memo in the wallet history', async () => {
  const h = harness();
  await h.approve();
  // run until place 7 has an attempt, keep the save from just before it, let it land and finalize, then restore the old save
  let before = null;
  for (let i = 0; i < 500 && !h.c.payouts[6].auto.attempts.length; i++) { before = h.disk; await h.eng.step(h.c); h.chain.advance(1); h.clock += 3000; }
  const sig = h.c.payouts[6].auto.attempts[0].signature;
  for (let i = 0; i < 5; i++) { await h.eng.step(h.c); h.chain.advance(1); h.clock += 3000; }
  assert.ok(h.chain.txs.get(sig));
  h.disk = before; h.boot();
  assert.equal(h.c.payouts[6].auto.attempts.length, 0);
  await h.run();
  h.onceEach();
  assert.equal(h.c.payouts[6].tx, sig); assert.equal(h.c.payouts[6].auto.attempts[0].adopted, true);
});

test('funding is checked before each transfer: nothing is sent while the wallet is short', async () => {
  const h = harness({ funds: PRIZE_POOL_LAMPORTS }); // no room for fees and the reserve
  await h.approve();
  for (let i = 0; i < 20; i++) { await h.eng.step(h.c); h.chain.advance(1); h.clock += 3000; }
  assert.equal(h.chain.sends, 0);
  assert.match(h.eng.view(h.c).lastError, /holds 2\.5 SOL/);
  h.chain.balances.set(h.kp.address, PRIZE_POOL_LAMPORTS + 10 * FEE_LAMPORTS + RENT_RESERVE_LAMPORTS);
  await h.run(); h.onceEach();
});

test('an on-chain failure pauses everything until the organizer retries', async () => {
  const h = harness();
  h.chain.mode.failOnChain = new Set([h.c.payouts[4].wallet]);
  await h.approve();
  for (let i = 0; i < 500 && h.c.payouts[4].status !== 'failed'; i++) { await h.eng.step(h.c); h.chain.advance(1); h.clock += 3000; }
  for (let i = 0; i < 50; i++) { await h.eng.step(h.c); h.chain.advance(1); h.clock += 3000; } // paused: nothing more goes out
  assert.equal(h.c.payouts[4].status, 'failed'); assert.equal(h.c.autopay.paused, true);
  assert.equal(h.c.payouts.filter((p) => p.status === 'sent').length, 4);
  assert.match(h.eng.view(h.c).lastError, /Place 5: the transfer failed on chain/);
  h.chain.mode.failOnChain.clear();
  h.eng.retry(h.c, 5, h.clock); h.eng.pause(h.c, false, h.clock);
  await h.run(); h.onceEach();
});

test('overlapping passes start one transfer, not two', async () => {
  const h = harness();
  await h.approve();
  await Promise.all([h.eng.step(h.c), h.eng.step(h.c), h.eng.step(h.c)]);
  assert.equal(h.c.payouts.filter((p) => p.auto.attempts.length).length, 1);
});

test('approval: the exact list shown, no test rows on mainnet, and approved places are locked', async () => {
  const h = harness();
  await assert.rejects(h.eng.approve(h.c, { hash: 'nope', now: 1 }), /changed since/);
  const p = h.c.payouts[0];
  p.wallet = null; // place 1 has not sent an address yet
  const pend = h.eng.pending(h.c);
  assert.deepEqual(pend.waiting, [1]); assert.equal(pend.rows.length, 9);
  await h.approve();
  assert.equal(h.c.payouts[0].auto, undefined);
  assert.throws(() => recordPayout(h.c, { place: 2, tx: 'x', to: h.c.payouts[1].wallet, lamports: h.c.payouts[1].lamports, now: 1 }), /paid automatically/);
  const tok = 't'; h.c.entrants = [{ id: 'E1', token: tok }];
  assert.throws(() => submitWallet(h.c, { token: tok, address: testWallet(), now: 1 }), /approved for payout/);
  // mainnet refuses test rows even when everything else is set
  const kp = keypair(); const ch = fakeChain({ genesis: CLUSTERS['mainnet-beta'].genesis });
  const m = payoutEngine({ cfg: payoutConfig({ PAYOUT_MODE: 'auto', PAYOUT_CLUSTER: 'mainnet-beta', PAYOUT_ALLOW_MAINNET: '1', PAYOUT_FROM: kp.address, PAYOUT_SECRET_KEY: kp.json }), rpc: ch.rpc, save: () => {} });
  const c2 = contest();
  await assert.rejects(m.approve(c2, { hash: m.pending(c2).hash, now: 1 }), /Test rows/);
});

test('the read-only wallet check works while mainnet sending is disabled, and sends nothing', async () => {
  const kp = keypair(); const ch = fakeChain({ genesis: CLUSTERS['mainnet-beta'].genesis });
  ch.balances.set(kp.address, 2_510_000_000);
  const cfg = payoutConfig({ PAYOUT_MODE: 'auto', PAYOUT_CLUSTER: 'mainnet-beta', PAYOUT_FROM: kp.address, PAYOUT_SECRET_KEY: kp.json });
  const eng = payoutEngine({ cfg, rpc: ch.rpc, save: () => {} });
  assert.equal(eng.sending(), false);
  const c = { id: 'x', review: { confirmedAt: null }, prizes: { lamports: [...PRIZE_LAMPORTS] }, payouts: [], audit: [] };
  const r = await eng.probe(c, 1);
  assert.deepEqual([r.clusterOk, r.signerMatches, r.funded, r.ok, r.needed], [true, true, true, true, PRIZE_POOL_LAMPORTS + 10 * FEE_LAMPORTS + RENT_RESERVE_LAMPORTS]);
  ch.balances.set(kp.address, PRIZE_POOL_LAMPORTS);
  assert.equal((await eng.probe(c, 2)).funded, false);
  await eng.step(c); assert.equal(ch.sends, 0);
  assert.equal(eng.view(c).probe.at, 2);
});
