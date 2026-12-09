import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { topFive, clockText, actionFor } from '../public/home-challenge.js';

const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8');

test('home challenge: top five leaves off rows with no scored result', () => {
  const board = [
    { rank: 1, name: 'A', wins: 2, points: 900 }, { rank: 2, name: 'B', wins: 0, points: 120 },
    { rank: 3, name: 'C', wins: 1, points: 80, flagged: true }, { rank: 4, name: 'D', wins: 0, points: 0 },
    { rank: 5, name: 'E', wins: 1, points: 50 }, { rank: 6, name: 'F', wins: 1, points: 40 }, { rank: 7, name: 'G', wins: 1, points: 30 }, { rank: 8, name: 'H', wins: 1, points: 20 },
  ];
  assert.deepEqual(topFive(board).map((r) => r.name), ['A', 'B', 'E', 'F', 'G']);
  assert.deepEqual(topFive([{ rank: 1, name: 'Z', wins: 0, points: 0 }]), []);
  assert.deepEqual(topFive(undefined), []);
});

test('home challenge: clock and action follow the event status', () => {
  const now = 1_000_000;
  assert.deepEqual(clockText({ status: 'live', endsAt: now + 3_723_000 }, now), ['Time left', '1:02:03']);
  assert.deepEqual(clockText({ status: 'upcoming', startsAt: now + 61_000 }, now), ['Opens in', '0:01:01']);
  assert.equal(clockText({ status: 'frozen' }, now)[0], 'Closed');
  assert.equal(actionFor({ status: 'live', me: null }), 'Play a scored match vs. Bot 1');
  assert.equal(actionFor({ status: 'live', me: { open: 'r1', left: 3 } }), 'Resume your scored run');
  assert.equal(actionFor({ status: 'live', me: { open: null, left: 2 } }), 'Play a scored match vs. Bot 1 · 2 left');
  assert.equal(actionFor({ status: 'live', me: { open: null, left: 0 } }), 'See your standing');
  assert.equal(actionFor({ status: 'frozen', me: null }), 'See final standings');
});

test('home challenge: shows the 2.5 SOL pool and entry status, reads only, never enrolls', () => {
  const html = read('index.html'), js = read('home-challenge.js');
  assert.match(html, /id="home-chal"[\s\S]*<p class="hc-pool">2\.5 SOL prize pool<\/p>\s*<h2 id="hc-title">24-hour challenge<\/h2>/);
  assert.match(html, /id="hc-pill">Not scheduled yet · entry closed</);
  assert.match(html, /<script type="module" src="\/home-challenge.js">/);
  assert.doesNotMatch(js, /method:\s*'POST'|\/enter|setItem/); // no join, no saved token from Home
  assert.doesNotMatch(js, /wallet/i);
});

test('starting five: auto entry arms only on the live completion and can be stopped', () => {
  const app = read('app.js'), html = read('index.html');
  assert.match(app, /prev && prev\.status !== 'complete' && s\.status === 'complete'\) armAutoEnter\(\)/);
  assert.match(app, /sessionStorage\.getItem\(autoKey\(\)\)\) return/);
  for (const id of ['five-stay', 'five-back', 'five-review']) assert.match(app, new RegExp(`#${id}'\\)\\.onclick = \\(\\) => \\{ cancelAutoEnter\\(\\)`));
  assert.match(html, /id="five-stay"/);
  assert.match(app, /AUTO_ENTER_MS = 3000/);
});
