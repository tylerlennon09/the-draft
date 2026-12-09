import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tokenConfig, storageCheck } from '../src/site.js';
import { contestApi } from '../src/contest-api.js';
import { FROZEN_BOARD } from '../src/pool.js';

test('the token CA is hidden until a valid TOKEN_MINT is set', () => {
  assert.equal(tokenConfig({}), null);
  assert.equal(tokenConfig({ TOKEN_MINT: 'not-a-mint' }), null);
  const t = tokenConfig({ TOKEN_MINT: 'So11111111111111111111111111111111111111112', TOKEN_SYMBOL: '$BAG!' });
  assert.equal(t.symbol, 'BAG'); assert.deepEqual(t.links.map((l) => l.label), ['Solscan', 'DEX Screener']);
  assert.equal(tokenConfig({ TOKEN_MINT: 'So11111111111111111111111111111111111111112', TOKEN_PUMPFUN: '1' }).links.length, 3);
});

test('the storage marker keeps its creation time and counts boots', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-store-'));
  const a = storageCheck(dir), b = storageCheck(dir);
  assert.equal(a.createdAt, b.createdAt); assert.deepEqual([a.boots, b.boots], [1, 2]);
});

test('a saved event that no longer matches the settings is archived, never overwritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-arch-'));
  const env = { CONTEST_START: '2026-12-10T03:00:00Z', CONTEST_PRIZES_APPROVED: '1' };
  const api = contestApi({ dataDir: dir, frozenBoard: FROZEN_BOARD, now: () => Date.parse('2026-12-10T04:00:00Z'), env: { ...env } });
  api.state.entrants.push({ id: 'E0001', n: 1, token: 't', name: 'Socio', joinedAt: 1, wallet: null });
  writeFileSync(join(dir, 'contest.json'), JSON.stringify(api.state));
  contestApi({ dataDir: dir, frozenBoard: FROZEN_BOARD, now: () => Date.parse('2026-12-10T05:00:00Z'), env: { ...env, CONTEST_START: '2026-12-10T05:00:00Z' } });
  const arch = readdirSync(dir).filter((f) => f.startsWith('contest-archive-'));
  assert.equal(arch.length, 1);
  assert.equal(JSON.parse(readFileSync(join(dir, arch[0]), 'utf8')).entrants[0].name, 'Socio');
});

test('a hidden mint is kept off the live board and refused by Add a coin by CA', async () => {
  const { rankCoins, hiddenMints } = await import('../src/board/board.js');
  const { createCustomService } = await import('../src/custom.js');
  const gone = 'So11111111111111111111111111111111111111112';
  const hidden = hiddenMints({ BOARD_HIDE_MINTS: ` ${gone}, ` });
  assert.deepEqual([...hidden], [gone]);
  const r = rankCoins({ candidates: [{ mint: gone }], verified: new Map(), quoted: new Map(), at: 1, hidden });
  assert.equal(r.rejected.hidden, 1); assert.equal(r.coins.length, 0);
  let called = false;
  const custom = createCustomService({ http: { json: async () => { called = true; return []; } }, hidden });
  await assert.rejects(custom.lookup(gone), /not available/); assert.equal(called, false);
});

test('the Prizes paragraph and the last rule both follow the payout mode', async () => {
  const { PRIZES_TEXT, PAYOUT_RULE } = await import('../public/contest-rules.js');
  for (const t of [PRIZES_TEXT.auto, PAYOUT_RULE.auto]) { assert.match(t, /automatically/); assert.match(t, /approv/); assert.doesNotMatch(t, /by hand/); }
  assert.match(PRIZES_TEXT.auto, /2\.5 SOL in all/);
  assert.match(PRIZES_TEXT.manual, /by hand/);
});
