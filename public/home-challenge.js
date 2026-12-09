// Home: the 24-hour challenge panel. Status, the 2.5 SOL prize pool and the top five by the server's ranking, from
// GET /api/contest. This only reads: the saved entry token (set when someone joins on /leaderboard.html) is sent so their own row
// and their open run show, but opening Home never enrolls anyone. One request at a time, polls only while the page is
// visible, backs off when offline.
import { statusPill } from './contest-rules.js';

const KEY = 'dn:contest';
const POLL_MS = 15_000, MAX_BACKOFF_MS = 120_000;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function topFive(board) {
  // a row with no scored win or point is someone who joined or has a run open: not a result, so it is left off
  return (board ?? []).filter((r) => (r.wins > 0 || r.points > 0) && !r.flagged).slice(0, 5);
}

export function clockText(view, now) {
  const left = (t) => { const s = Math.max(0, Math.round((t - now) / 1000)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  switch (view.status) {
    case 'live': return ['Time left', left(view.endsAt)];
    case 'unscheduled': return ['Next challenge', 'Coming soon'];
    case 'upcoming': return ['Opens in', left(view.startsAt)];
    case 'closing': return ['Closing', 'Final runs'];
    default: return ['Closed', 'Final'];
  }
}

export function actionFor(view) {
  const me = view.me, live = view.status === 'live';
  if (me?.open && live) return 'Resume your scored run';
  if (me && live && me.left > 0) return `Play a scored match vs. Bot 1 · ${me.left} left`;
  if (me) return 'See your standing';
  if (live) return 'Play a scored match vs. Bot 1';
  if (view.status === 'upcoming' || view.status === 'unscheduled') return 'See the challenge';
  return 'See final standings';
}

function start() {
  const root = $('#home-chal'); if (!root || /^\/r\//.test(location.pathname)) return;
  let view = null, skew = 0, inflight = false, failures = 0, timer = 0, tick = 0;
  const token = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null')?.token ?? null; } catch { return null; } };

  async function load() {
    if (inflight) return; inflight = true; clearTimeout(timer);
    try {
      const t = token();
      const r = await fetch(`/api/contest${t ? `?${new URLSearchParams({ token: t })}` : ''}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      view = await r.json(); skew = view.serverNow - Date.now(); failures = 0;
    } catch { failures++; }
    finally { inflight = false; paint(); schedule(); }
  }
  function schedule() {
    clearTimeout(timer); if (document.hidden) return;
    timer = setTimeout(load, failures ? Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** (failures - 1)) : POLL_MS);
  }
  function paintClock() {
    if (!view) return;
    const [label, text] = clockText(view, Date.now() + skew);
    $('#hc-clock-label').textContent = label; $('#hc-clock').textContent = text;
  }
  function paint() {
    const state = $('#hc-state'), table = $('#hc-table'), meEl = $('#hc-me'), go = $('#hc-go');
    if (!view) { state.textContent = failures ? 'Standings are offline. Trying again…' : 'Loading standings…'; table.hidden = true; return; }
    root.dataset.status = view.status; paintClock();
    $('#hc-pill').textContent = statusPill(view);
    const rows = topFive(view.board);
    $('#hc-board').innerHTML = rows.map((r) => `<tr${r.me ? ' class="me"' : ''}><td>${r.rank}</td><th scope="row">${esc(r.name)}${r.me ? ' <small>you</small>' : ''}</th><td>${r.wins}</td><td>${r.points}</td></tr>`).join('');
    table.hidden = !rows.length;
    // until there are standings to show, the panel lists what each place pays
    const pz = $('#hc-prizes'), payRows = view.prizes?.rows ?? [];
    pz.innerHTML = payRows.map((r) => `<li><span>${esc(r.place)}</span><b>${esc(r.prize)}</b></li>`).join('');
    pz.hidden = !!rows.length || !payRows.length;
    const n = view.entrants ?? 0, who = `${n} ${n === 1 ? 'player has' : 'players have'} played`;
    state.textContent = failures ? 'Offline · showing the last update'
      : rows.length ? who
      : view.status === 'unscheduled' ? 'Not scheduled yet. Practice now and be ready.'
      : view.status === 'upcoming' ? 'Opens soon. No runs yet.'
      : view.status === 'live' ? 'No scored runs yet. Finish a scored run to make the top five.'
      : 'Closed with no scored runs.';
    const me = view.me;
    meEl.hidden = !me;
    if (me) meEl.innerHTML = me.rank && (me.wins || me.points) ? `You: <b>#${me.rank}</b> · ${me.wins} ${me.wins === 1 ? 'win' : 'wins'} · ${me.points} pts` : `You joined as <b>${esc(me.name)}</b> · no scored runs yet`;
    go.textContent = actionFor(view);
    go.classList.toggle('primary', view.status === 'live');
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(timer); clearInterval(tick); tick = 0; return; }
    if (!tick) tick = setInterval(paintClock, 1000);
    load();
  });
  if (!document.hidden) tick = setInterval(paintClock, 1000);
  load();
}
if (typeof document !== "undefined") start();
