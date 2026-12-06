// Draft Night preview client. Vanilla JS, one SSE stream per seat.
// Rule: the settled server phase always wins over presentation state (reveals).
import { roundRole } from './round-roles.js';

const $ = (s) => document.querySelector(s);
/** A quote time shown in full, with its time zone: frozen prices must say when they are from. */
const stamp = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);

const S = {
  roomId: null, token: null, s: null, offset: 0,
  shown: 0, queue: [], revealing: false, revealStart: 0, railFresh: new Set(),
  fivesShowing: false, sheetCard: null, podiumKey: null, wasLive: false,
  flushGen: 0, picking: false,
};
const tokenKey = (id) => `dn:seat:${id}`;

// Sleeps resolve early when the tab is hidden or a flush is requested, so a backgrounded
// (timer-throttled) tab can never sit on a stale reveal.
function sleep(ms) {
  const gen = S.flushGen;
  if (document.hidden) return Promise.resolve();
  return new Promise((r) => { const t = setTimeout(r, ms); const iv = setInterval(() => { if (S.flushGen !== gen || document.hidden) { clearTimeout(t); clearInterval(iv); r(); } }, 100); setTimeout(() => clearInterval(iv), ms + 50); });
}
document.addEventListener('visibilitychange', () => { S.flushGen++; settle(); });

// ---------------- coin art (procedural, original) ----------------
let uid = 0;
function coin(c) {
  const g = `cg${++uid}`, [c1, c2] = c.colors;
  const ticks = Array.from({ length: 28 }, (_, i) => { const a = (i / 28) * Math.PI * 2; return `<line x1="${(50 + Math.cos(a) * 44.5).toFixed(1)}" y1="${(50 + Math.sin(a) * 44.5).toFixed(1)}" x2="${(50 + Math.cos(a) * 47).toFixed(1)}" y2="${(50 + Math.sin(a) * 47).toFixed(1)}"/>`; }).join('');
  return `<svg viewBox="0 0 100 100" aria-hidden="true"><defs>
<radialGradient id="${g}a" cx=".34" cy=".28" r=".85"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".22" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></radialGradient>
<linearGradient id="${g}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".45" stop-color="#d49a2a"/><stop offset=".7" stop-color="#8a5a12"/><stop offset="1" stop-color="#ffe7a0"/></linearGradient></defs>
<circle cx="50" cy="50" r="49" fill="url(#${g}b)"/><g stroke="#5a3a08" stroke-width="1.2" opacity=".55">${ticks}</g>
<circle cx="50" cy="50" r="41.5" fill="url(#${g}a)" stroke="rgba(0,0,0,.4)" stroke-width="1.6"/>
<circle cx="50" cy="50" r="35" fill="none" stroke="rgba(255,255,255,.4)" stroke-width="1" stroke-dasharray="2 3"/>
${c.art ? `<clipPath id="${g}c"><circle cx="50" cy="50" r="40.5"/></clipPath><image href="${esc(c.art)}" x="9.5" y="9.5" width="81" height="81" preserveAspectRatio="xMidYMid slice" clip-path="url(#${g}c)"/>`
    : `<text x="50" y="63" font-size="36" text-anchor="middle" font-family="Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,sans-serif">${c.glyph}</text>`}
<path d="M22 36 A30 30 0 0 1 58 16 A34 26 0 0 0 22 36Z" fill="#fff" opacity=".35"/></svg>`;
}
const houseCoin = () => coin({ colors: ['#ff3dbb', '#7b2bff'], glyph: '🎙️' });

// ---------------- helpers ----------------
const now = () => Date.now() + S.offset;
const cardOf = (id) => S.s?.pool?.cards.find((c) => c.id === id);
const nameOf = (side) => S.s?.seats?.[side]?.name ?? (side === 0 ? 'Host' : 'Waiting…');
function show(id) { for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id; }
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3200); }
async function api(path, body) {
  const r = await fetch(`/api/rooms${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.message || 'Request failed'); e.code = j.error; e.status = r.status; throw e; }
  return j;
}
function message(kicker, title, body) { $('#msg-kicker').textContent = kicker; $('#msg-title').textContent = title; $('#msg-body').textContent = body; show('v-msg'); }
/** One line on what a card is for. */
function fit(c) {
  const { speed, range, acc, armor = 0 } = roundRole(c.role);
  return `Move ${speed} · Tag range ${range} · Aim ${(2.05 - acc).toFixed(2)}s · ${1 + armor} HP`;
}

// ---------------- home ----------------
const snapshotTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'long',
});

function boardArt(c, lazy = false) {
  return c.art ? `<img src="${esc(c.art)}" alt=""${lazy ? ' loading="lazy"' : ''}>` : coin(c);
}

async function loadBoard() {
  const status = $('#home-board-status');
  try {
    const response = await fetch('/api/board');
    if (!response.ok) throw new Error('Board unavailable');
    const { cards, mode, pricesTo } = await response.json();
    $('#home-featured').innerHTML = cards.slice(0, 3).map((c) =>
      `<a class="home-spotlight" href="#coin-${esc(c.id)}">${boardArt(c)}<b>${esc(c.ticker)}</b></a>`).join('');
    status.textContent = mode === 'frozen'
      ? `${cards.length} coins · Price snapshot as of ${snapshotTime.format(new Date(pricesTo))}`
      : `${cards.length} coins · Sample board`;
    $('#home-board').innerHTML = cards.map((c) => `
      <article class="home-coin" id="coin-${esc(c.id)}" tabindex="-1">
        <div class="home-coin-head">
          ${boardArt(c, true)}
          <div><h3>${esc(c.ticker)}</h3><p>${esc(c.name)}</p></div>
        </div>
        <p class="home-coin-role">${esc(c.role)}</p>
        <p class="home-ability">${esc(fit(c))}</p>
        ${c.quotedAt ? `<p class="home-quote">Snapshot price ${esc(c.stats.price ?? 'Unavailable')}
          <time datetime="${esc(c.quotedAt)}">${esc(snapshotTime.format(new Date(c.quotedAt)))}</time></p>` : ''}
      </article>`).join('');
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  } catch {
    status.textContent = 'The draft board is temporarily unavailable.';
  }
}

async function loadResumeSeats() {
  const ids = Object.keys(sessionStorage)
    .filter((key) => /^dn:seat:[A-Za-z0-9]+$/.test(key))
    .map((key) => key.slice('dn:seat:'.length));
  const seats = await Promise.all(ids.map(async (id) => {
    try {
      const query = new URLSearchParams({ token: sessionStorage.getItem(tokenKey(id)) });
      const room = await api(`/${id}/peek?${query}`);
      return room.seated && room.active ? { id, host: room.host } : null;
    } catch { return null; }
  }));
  const resume = $('#home-resume');
  resume.replaceChildren(...seats.filter(Boolean).map(({ id, host }) => {
    const link = document.createElement('a');
    link.href = `/r/${id}`;
    link.textContent = `Resume room · ${host}`;
    return link;
  }));
  resume.hidden = !resume.childElementCount;
}

window.addEventListener('pageshow', (event) => {
  if (event.persisted && !$('#v-home').hidden) loadResumeSeats();
});

// ---------------- routing ----------------
async function boot() {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9x]+)/);
  if (!m) {
    show('v-home');
    loadBoard();
    loadResumeSeats();
    return;
  }
  S.roomId = m[1];
  S.token = sessionStorage.getItem(tokenKey(S.roomId));
  const invite = new URLSearchParams(location.search).get('i');
  let peek;
  try { peek = await api(`/${S.roomId}/peek?${new URLSearchParams({ i: invite ?? '', token: S.token ?? '' })}`); }
  catch (e) { return message('Not found', 'This room is gone', e.message); }
  if (S.token && peek.seated) return connect();
  if (!invite || !peek.validInvite) return message('No seat', 'This link has no valid invite', 'Ask the host to send the full invite link.');
  if (peek.full) return message('Room full', 'Seats are locked', `${peek.host}'s Draft Night already has two players. A third session can't take a seat.`);
  $('#join-lede').innerHTML = `<b>${esc(peek.host)}</b> invited you to a private Draft Night. Draft five meme coins head-to-head and reveal both starting lineups.`;
  show('v-join');
  $('#f-join').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await api(`/${S.roomId}/join`, { invite, name: new FormData(ev.target).get('name') });
      sessionStorage.setItem(tokenKey(S.roomId), r.token); S.token = r.token;
      history.replaceState(null, '', `/r/${S.roomId}`);
      connect();
    } catch (e) { e.code === 'room_full' ? message('Room full', 'Seats are locked', e.message) : toast(e.message); }
  };
}
$('#f-create').onsubmit = async (ev) => {
  ev.preventDefault();
  try {
    const solo = ev.submitter?.value === 'solo';
    const name = new FormData(ev.target).get('name');
    const r = await api('', { name: name || (solo ? 'Player' : 'Host'), solo });
    sessionStorage.setItem(tokenKey(r.roomId), r.token);
    history.pushState(null, '', `/r/${r.roomId}`);
    S.roomId = r.roomId; S.token = r.token; connect();
  } catch (e) { toast(e.message); }
};
function connect() {
  show('v-draft');
  const query = new URLSearchParams({ token: S.token });
  const es = new EventSource(`/api/rooms/${S.roomId}/stream?${query}`);
  let lastEvent = Date.now();
  const apply = (state) => {
    if (!S.s || state.version > S.s.version) onState(state);
  };
  es.onmessage = (ev) => {
    lastEvent = Date.now();
    apply(JSON.parse(ev.data));
  };
  // Preview proxies can buffer the stream. Poll only while no events are arriving.
  const poll = async () => {
    if (Date.now() - lastEvent >= 2000) {
      try { apply(await api(`/${S.roomId}/state?${query}`)); }
      catch { /* Retry transient preview connection failures. */ }
    }
    setTimeout(poll, 1000);
  };
  setTimeout(poll, 2000);
}

// ---------------- state ----------------
let first = true;
let lastDraftPhaseSeen = false;
function onState(s) {
  S.offset = s.serverNow - Date.now();
  const prev = S.s; S.s = s;
  if (prev && s.picks.length > prev.picks.length) {
    const auto = s.picks.slice(prev.picks.length).find((p) => p.auto);
    if (auto) toast(`Clock expired · ${nameOf(auto.side)} auto-picked ${cardOf(auto.cardId).ticker}`);
  }
  if (first) {
    first = false;
    // Solo rooms skip the lobby, so the opening intro plays on the first state instead.
    if (s.solo && s.status === 'drafting' && !s.picks.length && s.serverNow < s.startsAt) intro();
    S.shown = s.picks.length;                         // a reload never replays old reveals
    s.picks.forEach((p) => S.railFresh.add(p.n));
  }
  if (prev && prev.status === 'lobby' && s.status === 'drafting') intro();
  for (const p of s.picks.slice(S.shown)) S.queue.push(p);
  S.shown = s.picks.length;
  renderDraft();
  pump();
  settle();
}

/** Make sure the screen matches the settled phase: lineups and the arena entry are always reachable. */
function settle() {
  const s = S.s; if (!s) return;
  if (s.phase !== 'match' && s.phase !== 'final') return;
  const stuck = S.revealing && Date.now() - S.revealStart > 6000;
  if (stuck || document.hidden) { S.queue.length = 0; S.revealing = false; $('#reveal').innerHTML = ''; $('#reveal-float').innerHTML = ''; }
  if (!S.revealing && !S.queue.length && !S.fivesShowing && $('#fives').hidden) showFives(document.hidden || !lastDraftPhaseSeen);
}
setInterval(settle, 1000);

// ---------------- draft rendering ----------------
function renderDraft() {
  const s = S.s; if (!s) return;
  if (s.status === 'drafting') lastDraftPhaseSeen = true;
  $('#lobby').hidden = s.status !== 'lobby' || s.side !== 0;
  if (s.status === 'lobby') { $('#invite-url').value = `${location.origin}/r/${s.id}?i=${s.invite}`; setLed('ROOM OPEN', 'DRAFT NIGHT', 'Waiting for a challenger'); }
  renderHud(); renderRails(); renderBoard(); renderScreens();
  $('#pool-meta').textContent = !s.pool ? 'Pool freezes when the draft starts'
    : s.pool.mode === 'frozen' ? `Real Pump.fun coins · prices frozen as of ${stamp(s.pool.pricesTo)}, not live`
      : `Sample pool · fixture coins and stats, not live · frozen ${new Date(s.pool.snapshotAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  const mine = s.status === 'drafting' && s.onClock === s.side && now() >= s.startsAt;
  $('#your-turn').hidden = !mine || !$('#sheet').hidden;
  $('#board').classList.toggle('mine', mine);
  if (!S.revealing) idleStage();
}
function renderHud() {
  const s = S.s;
  for (const side of [0, 1]) {
    const el = document.querySelector(`.hud-player.p${side}`);
    el.querySelector('.nm').textContent = (s.seats[side]?.name ?? 'Open seat') + (s.side === side ? ' (you)' : '');
    const n = s.picks.filter((p) => p.side === side).length;
    el.querySelector('.sub').textContent = s.status === 'drafting' && s.onClock === side ? `ON THE CLOCK · ${n}/5` : s.seats[side] ? `${n}/5 drafted` : 'Waiting for invite';
    el.classList.toggle('active', s.status === 'drafting' && s.onClock === side);
  }
  const t = $('#hud-title'), sub = $('#hud-sub');
  if (s.status === 'lobby') { t.textContent = 'Lobby'; sub.textContent = 'Share the invite to start'; }
  else if (s.status === 'drafting') { const n = s.picks.length + 1; t.textContent = s.onClock === s.side ? `Your pick · #${n}` : `Pick ${n} of 10`; sub.textContent = `Round ${Math.ceil(n / 2)} · snake order · ${s.preview.clockMs / 1000}s clock`; }
  else { t.textContent = 'Draft complete'; sub.textContent = 'Starting fives locked'; }
}
function tickClock() {
  const s = S.s; if (!s) return;
  let secs = 0, frac = 0, low = false;
  if (s.status === 'drafting') {
    const n = now();
    if (n < s.startsAt) { secs = Math.ceil((s.startsAt - n) / 1000); frac = 1; $('#hud-sub').textContent = `Goes live in ${secs}`; }
    else { const rem = Math.max(0, Math.min(s.preview.clockMs, s.deadline - n)); secs = Math.ceil(rem / 1000); frac = rem / s.preview.clockMs; low = secs <= 5; if (!S.wasLive) { S.wasLive = true; renderHud(); if (!S.revealing) idleStage(); } }
  }
  $('#clock-num').textContent = s.status === 'drafting' ? secs : s.status === 'lobby' ? '–' : '✓';
  $('#clock-ring').style.strokeDashoffset = String(106.8 * (1 - frac));
  $('#clock').classList.toggle('low', low);
  const mine = s.status === 'drafting' && s.onClock === s.side && now() >= s.startsAt;
  $('#your-turn').hidden = !mine || !$('#sheet').hidden;
  if (S.sheetCard) syncSheetBtn();
}
setInterval(tickClock, 200);

function renderRails() {
  const s = S.s;
  $('#rails').innerHTML = [0, 1].map((side) => {
    const mine = s.picks.filter((p) => p.side === side);
    const slots = Array.from({ length: 5 }, (_, i) => {
      const p = mine[i]; if (!p) return `<div class="slot">${i + 1}</div>`;
      const c = cardOf(p.cardId); const fresh = !S.railFresh.has(p.n); S.railFresh.add(p.n);
      return `<div class="slot filled ${fresh ? 'fresh' : ''}" style="--cc:${c.colors[0]}"><span class="pk">#${p.n}${p.auto ? '·A' : ''}</span>${coin(c)}<b>${esc(c.ticker)}</b></div>`;
    }).join('');
    return `<div class="rail p${side}"><h4>${esc(s.seats[side]?.name ?? 'Open seat')}${s.side === side ? ' · you' : ''}<small>${mine.length}/5</small></h4><div class="slots">${slots}</div></div>`;
  }).join('');
}
function renderBoard() {
  const s = S.s; const board = $('#board');
  if (!s.pool) { board.innerHTML = `<p class="muted">The pool of 16 coins freezes and appears here when your opponent joins.</p>`; return; }
  const taken = new Map(s.picks.map((p) => [p.cardId, p]));
  board.innerHTML = s.pool.cards.map((c) => {
    const p = taken.get(c.id);
    return `<div class="tile ${p ? 'taken' : ''}" data-id="${c.id}">
      <button class="coin-pick" type="button" ${p ? 'disabled' : ''} aria-label="Draft ${esc(c.ticker)}">
      ${coin(c)}<span class="tk">${esc(c.ticker)}</span><span class="nm">${esc(c.role)}</span></button>
      <span class="ab">${esc(fit(c))}</span>
      <button class="coin-details" type="button" aria-label="Details for ${esc(c.ticker)}">Details</button>
      ${p ? `<span class="stamp s${p.side}">${esc(nameOf(p.side).slice(0, 8))} #${p.n}</span>` : ''}</div>`;
  }).join('');
}
$('#board').addEventListener('click', (e) => {
  const tile = e.target.closest('.tile');
  if (e.target.closest('.coin-details')) openSheet(tile.dataset.id);
  if (e.target.closest('.coin-pick')) draftCoin(tile.dataset.id);
});

function openSheet(id) {
  const c = cardOf(id); S.sheetCard = id;
  $('#sheet-body').innerHTML = `<div class="sd-top">${coin(c)}<div><span class="rv-ribbon" style="--side:${c.colors[0]}">${esc(c.role)}</span><h3>${esc(c.ticker)}</h3><div class="muted">${esc(c.name)}</div></div></div>
    <div class="sd-ab">${esc(fit(c))}</div>
    <p class="sd-lore">${esc(c.lore)}</p>
    ${c.live ? `<div class="sd-stats"><div><b>${esc(c.stats.price)}</b><small>Price</small></div><div><b>${esc(c.stats.cap)}</b><small>Mkt cap</small></div><div><b>${esc(c.stats.liquidity)}</b><small>Liquidity</small></div><div><b>${esc(c.stats.change)}</b><small>24h</small></div></div>
    <p class="sd-note">Real Pump.fun coin. Price as of <b>${esc(stamp(c.live.quotedAt))}</b> (${esc(c.live.quoteSource)}), frozen: it does not update. Age ${esc(c.stats.age)} at that time. Market values are flavor, never strength.
      <a href="${esc(c.live.links.dex)}" target="_blank" rel="noopener noreferrer">Chart</a> · <a href="${esc(c.live.links.pump)}" target="_blank" rel="noopener noreferrer">Pump.fun</a> · <a href="${esc(c.live.links.origin)}" target="_blank" rel="noopener noreferrer">${esc(c.live.originProof)}</a> · Edition <code>${esc(c.edition)}</code></p>`
    : `<div class="sd-stats"><div><b>${esc(c.stats.cap)}</b><small>Cap</small></div><div><b>${c.stats.holders.toLocaleString()}</b><small>Holders</small></div><div><b>${esc(c.stats.age)}</b><small>Age</small></div><div><b>${esc(c.stats.change)}</b><small>24h</small></div></div>
    <p class="sd-note">Sample stats, frozen for this room. Market cap is flavor, never strength. Edition <code>${esc(c.edition)}</code></p>`}`;
  $('#sheet').hidden = false; syncSheetBtn();
}
function syncSheetBtn() {
  const s = S.s, c = cardOf(S.sheetCard), btn = $('#sheet-pick');
  const taken = s.picks.some((p) => p.cardId === c.id);
  const mine = s.status === 'drafting' && s.onClock === s.side && now() >= s.startsAt;
  btn.disabled = taken || !mine;
  btn.textContent = taken ? 'Already drafted' : mine ? `Draft ${c.ticker}` : s.status === 'drafting' ? `Waiting · ${nameOf(s.onClock)} is on the clock` : 'Draft not live';
}
const closeSheet = () => { $('#sheet').hidden = true; S.sheetCard = null; };
$('#sheet-close').onclick = closeSheet;
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
async function draftCoin(id) {
  const s = S.s;
  if (S.picking || s.status !== 'drafting' || s.onClock !== s.side || now() < s.startsAt) return;
  S.picking = true;
  closeSheet();
  try {
    const next = await api(`/${S.roomId}/pick`, { token: S.token, cardId: id, pickNo: s.picks.length + 1 });
    if (next.version > S.s.version) onState(next);
  } catch (e) { toast(e.message); }
  finally { S.picking = false; }
}
$('#sheet-pick').onclick = () => draftCoin(S.sheetCard);
$('#copy-invite').onclick = async () => {
  const i = $('#invite-url');
  try { await navigator.clipboard.writeText(i.value); } catch { i.select(); document.execCommand('copy'); }
  toast('Invite copied');
};

// ---------------- stage ----------------
function setLed(k, t, s) { $('#led-k').textContent = k; $('#led-t').textContent = t; $('#led-s').textContent = s; }
function setColors(c) { for (const el of [$('#stage'), $('#reveal-float')]) { el.style.setProperty('--c1', c.colors[0]); el.style.setProperty('--c2', c.colors[1]); } }
function cut(cls) { $('#camera').className = `camera ${cls}`; const f = $('#flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); }
function renderScreens() {
  const s = S.s;
  for (const side of [0, 1]) {
    const el = $(`#scr${side}`); const picks = s.picks.filter((p) => p.side === side);
    el.innerHTML = `<div><div class="scr-name">${esc(s.seats[side]?.name ?? 'Open')}</div><div class="scr-coins">${picks.map((p) => coin(cardOf(p.cardId))).join('')}</div></div>`;
    el.classList.toggle('live', s.status === 'drafting' && s.onClock === side);
  }
}
function idleStage() {
  const s = S.s; const last = s.picks.at(-1);
  const key = last ? last.cardId : 'house';
  if (S.podiumKey !== key) { S.podiumKey = key; $('#podium-coin').innerHTML = last ? coin(cardOf(last.cardId)) : houseCoin(); }
  if (s.status === 'drafting') {
    if (now() < s.startsAt) setLed('LIVE', 'DRAFT NIGHT', `${nameOf(0)} vs ${nameOf(1)}`);
    else setLed(`PICK ${s.picks.length + 1} OF 10`, nameOf(s.onClock).toUpperCase(), s.onClock === s.side ? 'You are on the clock' : 'is on the clock');
  } else if (s.status === 'complete') setLed('FINAL', 'STARTING FIVES', 'Both lineups are locked');
}
async function intro() {
  if (S.s.solo) return;
  S.revealing = true; S.revealStart = Date.now(); $('#stage').classList.add('hot');
  cut('cam-high'); setLed('TONIGHT', 'DRAFT NIGHT', `${nameOf(0)} vs ${nameOf(1)}`); await sleep(1300);
  cut('cam-s0'); setLed('IN THIS CORNER', nameOf(0).toUpperCase(), 'Picks first'); await sleep(1100);
  cut('cam-s1'); setLed('AND', nameOf(1).toUpperCase(), 'Snake order: back-to-back picks'); await sleep(1100);
  cut('cam-wide'); $('#stage').classList.remove('hot'); S.revealing = false; idleStage(); pump();
}
async function pump() {
  if (S.revealing) return;
  while (S.queue.length) {
    S.revealing = true; S.revealStart = Date.now();
    const p = S.queue.shift();
    // Fast picks catch up: everything but the newest reveal plays short.
    await playReveal(p, S.queue.length > 0);
  }
  S.revealing = false; idleStage(); settle();
}
const stageOffscreen = () => { const r = $('#stage').getBoundingClientRect(); return r.bottom < 90 || r.top > innerHeight - 60; };
async function playReveal(p, hurry) {
  const c = cardOf(p.cardId); if (!c) return;
  const who = nameOf(p.side), k = S.s.solo ? .18 : hurry ? .26 : .32;
  setColors(c); $('#stage').classList.add('hot');
  cut(`cam-s${p.side}`); setLed(`PICK #${p.n}${p.auto ? ' · AUTO' : ''}`, 'THE PICK IS IN', `${who}${p.auto ? ' (clock expired)' : ''}`);
  await sleep(450 * k);
  cut('cam-podium'); $('#podium-coin').innerHTML = coin(c); S.podiumKey = c.id;
  setLed(`PICK #${p.n}`, c.ticker, `${who} selects ${c.name}`);
  const card = `<div class="rv" style="--side:var(--p${p.side})"><div class="rv-coin">${coin(c)}</div><div>
    <span class="rv-ribbon">Pick #${p.n} · ${esc(who)}${p.auto ? ' · auto' : ''}</span>
    <div class="rv-t">${esc(c.ticker)}</div><div class="rv-n">${esc(c.name)} · ${esc(c.role)}</div>
    <div class="rv-ab">${esc(fit(c))}</div><div class="rv-ed">${esc(c.editionLabel)} · ${esc(c.edition)}</div></div></div>`;
  // Bring the reveal forward when the stage is scrolled out of view (phone board).
  (stageOffscreen() ? $('#reveal-float') : $('#reveal')).innerHTML = card;
  await sleep(2000 * k);
  for (const el of [$('#reveal'), $('#reveal-float')]) el.firstElementChild?.classList.add('out');
  cut('cam-wide'); $('#stage').classList.remove('hot');
  await sleep(300 * k); $('#reveal').innerHTML = ''; $('#reveal-float').innerHTML = '';
}

// ---------------- starting fives ----------------
async function showFives(fast) {
  const s = S.s; if (S.fivesShowing) return;
  S.fivesShowing = true; closeSheet();
  const f = $('#fives'); f.hidden = false;
  const d = fast ? 30 : 280;
  for (const side of [0, 1]) {
    const row = $(`#fives${side}`); row.dataset.name = `${s.seats[side].name}${s.side === side ? ' (you)' : ''}`;
    row.innerHTML = s.lineups[side].map((c) => `<div class="fc" style="--cc:${c.colors[0]}">${coin(c)}<b>${esc(c.ticker)}</b><small>Pick #${c.pickNo} · ${esc(c.role)}</small><div class="ed">${esc(c.edition)}</div></div>`).join('');
  }
  $('#play-3d').hidden = !s.solo;
  $('#skip-fives').hidden = fast;          // the entry button is never hidden behind a slow animation for long
  for (const side of [0, 1]) {
    $('#fives0').classList.toggle('lit', side === 0); $('#fives1').classList.toggle('lit', side === 1);
    for (const el of $(`#fives${side}`).children) { el.classList.add('in'); if (!$('#skip-fives').hidden) await sleep(d); }
    await sleep(fast ? 0 : 350);
  }
  for (const el of document.querySelectorAll('.fc')) el.classList.add('in');
  $('#fives0').classList.add('lit'); $('#fives1').classList.add('lit');
  $('#play-3d').hidden = !s.solo; $('#skip-fives').hidden = true; S.fivesShowing = false;
}
// 3D prototype: same tab, so the seat token in sessionStorage goes with it; the arena reads both lineups from the room.
$('#skip-fives').onclick = () => {
  $('#skip-fives').hidden = true;
  S.flushGen++;
  for (const card of document.querySelectorAll('.fc')) card.classList.add('in');
};
$('#play-3d').onclick = () => {
  if (S.s?.solo) location.href = `/arena3d.html?room=${encodeURIComponent(S.roomId)}`;
};
window.__dn = S; // debug hook for QA
boot();
