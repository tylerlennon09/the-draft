// Draft Night + Attention Wars preview client. Vanilla JS, one SSE stream per seat.
// Rule: the settled server phase always wins over presentation state (reveals, countdowns).
const $ = (s) => document.querySelector(s);
/** A quote time shown in full, with its time zone: frozen prices must say when they are from. */
const stamp = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);

const S = {
  roomId: null, token: null, s: null, offset: 0,
  shown: 0, queue: [], revealing: false, revealStart: 0, railFresh: new Set(),
  fivesShowing: false, inArena: false, sheetCard: null, podiumKey: null, wasLive: false,
  sel: { card: null, loc: null, stance: null }, seenLog: 0, anim: null, flushGen: 0,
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
const locName = (id) => ({ feed: 'The Feed', trenches: 'The Trenches', groupchat: 'The Group Chat' })[id];
const stanceName = (id) => ({ momentum: 'Momentum', defend: 'Defend', counter: 'Counter' })[id] ?? '';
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
  const a = c.ability;
  if (a.kind === 'turf') return `+${a.bonus} at ${locName(a.loc)}`;
  if (a.kind === 'stance') return `+${a.bonus} with ${stanceName(a.stance)}`;
  if (a.kind === 'unbothered') return `+${a.bonus} in a clash at ${locName(a.loc)} while they hold it`;
  if (a.kind === 'opener-threat') return `Threatens ${locName(a.loc)} on exchange 1`;
  return `Hype ${c.hype}`;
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
        <p class="home-coin-role">${esc(c.role)} · Hype ${esc(c.hype)} · ${esc(locName(c.homeTurf))}</p>
        <p class="home-ability"><b>${esc(c.ability.name)}</b><br>${esc(c.ability.text)}</p>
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
  $('#join-lede').innerHTML = `<b>${esc(peek.host)}</b> invited you to a private Draft Night. Draft five meme coins head-to-head, then take your starting five into Attention Wars.`;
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
  // Some preview proxies buffer SSE. Read the same seat state until the stream delivers.
  let streamed = false;
  const poll = async () => {
    if (streamed) return;
    try {
      const state = await api(`/${S.roomId}/state?${query}`);
      if (!streamed && S.s?.version !== state.version) onState(state);
    } catch {
      // Retry transient preview connection failures.
    }
    if (!streamed) setTimeout(poll, 1000);
  };
  setTimeout(poll, 1500);
  es.onmessage = (ev) => {
    streamed = true;
    const state = JSON.parse(ev.data);
    if (S.s?.version !== state.version) onState(state);
  };
}

// ---------------- state ----------------
let first = true;
let lastDraftPhaseSeen = false;
function onState(s) {
  S.offset = s.serverNow - Date.now();
  const prev = S.s; S.s = s;
  if (first) {
    first = false;
    // Solo rooms skip the lobby, so the opening intro plays on the first state instead.
    if (s.solo && s.status === 'drafting' && !s.picks.length && s.serverNow < s.startsAt) intro();
    S.shown = s.picks.length;                         // a reload never replays old reveals
    s.picks.forEach((p) => S.railFresh.add(p.n));
    S.seenLog = s.match?.log.length ?? 0;
  }
  if (prev && prev.status === 'lobby' && s.status === 'drafting') intro();
  for (const p of s.picks.slice(S.shown)) S.queue.push(p);
  S.shown = s.picks.length;
  renderDraft();
  pump();
  settle();
  if (S.inArena) onArenaState(prev);
}

/** Make sure the screen matches the settled phase: lineups and the arena entry are always reachable. */
function settle() {
  const s = S.s; if (!s) return;
  if (s.phase !== 'match' && s.phase !== 'final') return;
  if (S.inArena) return;
  if (s.entered?.[s.side]) { hideFives(); return enterArena(); }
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
    else { const rem = Math.max(0, Math.min(s.preview.clockMs, s.deadline - n)); secs = Math.ceil(rem / 1000); frac = rem / s.preview.clockMs; low = secs <= 10; if (!S.wasLive) { S.wasLive = true; renderHud(); if (!S.revealing) idleStage(); } }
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
    return `<button class="tile ${p ? 'taken' : ''}" data-id="${c.id}" style="--cc:${c.colors[0]}" ${p ? 'aria-disabled="true"' : ''} type="button">
      ${coin(c)}<span class="tk">${esc(c.ticker)}</span><span class="nm">${esc(c.role)} · Hype ${c.hype}</span>
      <span class="ab"><b>${esc(c.ability.name)}</b> ${esc(fit(c))}</span>
      ${p ? `<span class="stamp s${p.side}">${esc(nameOf(p.side).slice(0, 8))} #${p.n}</span>` : ''}</button>`;
  }).join('');
}
$('#board').addEventListener('click', (e) => { const b = e.target.closest('.tile'); if (b) openSheet(b.dataset.id); });

function openSheet(id) {
  const c = cardOf(id); S.sheetCard = id;
  $('#sheet-body').innerHTML = `<div class="sd-top">${coin(c)}<div><span class="rv-ribbon" style="--side:${c.colors[0]}">${esc(c.role)} · Hype ${c.hype}</span><h3>${esc(c.ticker)}</h3><div class="muted">${esc(c.name)} · home turf ${locName(c.homeTurf)}</div></div></div>
    <div class="sd-ab"><b>${esc(c.ability.name)}</b> — ${esc(c.ability.text)}</div>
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
$('#sheet-pick').onclick = async () => {
  const id = S.sheetCard; closeSheet();
  try { await api(`/${S.roomId}/pick`, { token: S.token, cardId: id, pickNo: S.s.picks.length + 1 }); } catch (e) { toast(e.message); }
};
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
  } else if (s.status === 'complete') setLed('FINAL', 'STARTING FIVES', 'Locked for Attention Wars');
}
async function intro() {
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
  const who = nameOf(p.side), k = hurry ? 0.35 : 1;
  setColors(c); $('#stage').classList.add('hot');
  cut(`cam-s${p.side}`); setLed(`PICK #${p.n}${p.auto ? ' · AUTO' : ''}`, 'THE PICK IS IN', `${who}${p.auto ? ' (clock expired)' : ''}`);
  await sleep(450 * k);
  cut('cam-podium'); $('#podium-coin').innerHTML = coin(c); S.podiumKey = c.id;
  setLed(`PICK #${p.n}`, c.ticker, `${who} selects ${c.name}`);
  const card = `<div class="rv" style="--side:var(--p${p.side})"><div class="rv-coin">${coin(c)}</div><div>
    <span class="rv-ribbon">Pick #${p.n} · ${esc(who)}${p.auto ? ' · auto' : ''}</span>
    <div class="rv-t">${esc(c.ticker)}</div><div class="rv-n">${esc(c.name)} · ${esc(c.role)} · Hype ${c.hype}</div>
    <div class="rv-ab"><b>${esc(c.ability.name)}</b> — ${esc(c.ability.text)}</div><div class="rv-ed">${esc(c.editionLabel)} · ${esc(c.edition)}</div></div></div>`;
  // Bring the reveal forward when the stage is scrolled out of view (phone board).
  (stageOffscreen() ? $('#reveal-float') : $('#reveal')).innerHTML = card;
  await sleep(2000 * k);
  for (const el of [$('#reveal'), $('#reveal-float')]) el.firstElementChild?.classList.add('out');
  cut('cam-wide'); $('#stage').classList.remove('hot');
  await sleep(300 * k); $('#reveal').innerHTML = ''; $('#reveal-float').innerHTML = '';
}

// ---------------- starting fives ----------------
async function showFives(fast) {
  const s = S.s; if (S.inArena || S.fivesShowing) return;
  S.fivesShowing = true; closeSheet();
  const f = $('#fives'); f.hidden = false;
  const d = fast ? 30 : 280;
  for (const side of [0, 1]) {
    const row = $(`#fives${side}`); row.dataset.name = `${s.seats[side].name}${s.side === side ? ' (you)' : ''}`;
    row.innerHTML = s.lineups[side].map((c) => `<div class="fc" style="--cc:${c.colors[0]}">${coin(c)}<b>${esc(c.ticker)}</b><small>Pick #${c.pickNo} · ${esc(c.role)}</small><div class="ab">${esc(c.ability.name)}</div><div class="ed">${esc(c.edition)}</div></div>`).join('');
  }
  $('#enter-arena').hidden = !fast; $('#play-3d').hidden = !s.solo || !fast;          // the entry button is never hidden behind a slow animation for long
  for (const side of [0, 1]) {
    $('#fives0').classList.toggle('lit', side === 0); $('#fives1').classList.toggle('lit', side === 1);
    for (const el of $(`#fives${side}`).children) { el.classList.add('in'); await sleep(d); }
    await sleep(fast ? 0 : 350);
  }
  for (const el of document.querySelectorAll('.fc')) el.classList.add('in');
  $('#fives0').classList.add('lit'); $('#fives1').classList.add('lit');
  $('#enter-arena').hidden = false; $('#play-3d').hidden = !s.solo; S.fivesShowing = false;
}
function hideFives() { $('#fives').hidden = true; }
// 3D prototype: same tab, so the seat token in sessionStorage goes with it; the arena reads both lineups from the room.
$('#play-3d').onclick = () => {
  if (S.s?.solo) location.href = `/arena3d.html?room=${encodeURIComponent(S.roomId)}`;
};
$('#enter-arena').onclick = async () => {
  hideFives(); enterArena();
  try { await api(`/${S.roomId}/enter`, { token: S.token }); } catch (e) { toast(e.message); }
};

// ---------------- Attention Wars ----------------
const ZONE_ART = {
  feed: `<div class="posts">${['🔥 this is the one', 'ratio + based', 'chart looks like a frog', 'devs doxxed. bullish', 'who else holding 🫡', 'ok this is going viral'].map((t, i) => `<div class="post"><i class="av a${i % 3}"></i><span>${t}</span><em>♥ ${[412, 88, 1.2, 39, 207, 3.4][i]}${i === 2 || i === 5 ? 'K' : ''}</em></div>`).join('')}</div>`,
  trenches: `<div class="launchfloor"><div class="tape">NEW LAUNCH · NEW LAUNCH · NEW LAUNCH · NEW LAUNCH ·</div><div class="pads"><i></i><i></i><i></i></div></div>`,
  groupchat: `<div class="bubbles">${[['gm', 0], ['wen raid', 1], ['9pm. bring frens', 0], ['👀👀', 1], ['who has the CA', 0], ['sent', 1]].map(([t, r]) => `<div class="bub ${r ? 'r' : ''}">${t}</div>`).join('')}</div>`,
};
function enterArena() {
  if (S.inArena) return;
  S.inArena = true; show('v-arena'); window.scrollTo(0, 0);
  $('#district').innerHTML = S.s.locations.map((L) => `<div class="zone" data-loc="${L.id}" role="button" tabindex="0" aria-label="${L.name}">
      <div class="zone-art">${ZONE_ART[L.id]}</div>
      <div class="zone-own"><span class="own-tag"></span></div>
      <div class="zone-name"><b>${L.name}</b><small>${L.blurb}</small></div>
      <div class="zone-slots"><div class="zslot opp"></div><div class="zslot me"></div></div>
      <div class="zone-stamp"></div></div>`).join('');
  renderArena();
}
function onArenaState(prev) {
  const m = S.s.match; if (!m) return;
  if (m.log.length > S.seenLog && (!prev?.match || prev.match.no === m.no)) {
    const entry = m.log.at(-1); S.seenLog = m.log.length;
    S.sel = { card: null, loc: null, stance: null };
    playExchange(entry);
  } else {
    if (m.log.length < S.seenLog || prev?.match?.no !== m.no) { S.seenLog = m.log.length; S.anim = null; S.sel = { card: null, loc: null, stance: null }; }
    renderArena();
  }
}

/** Staged reveal: countdown, then per location: cards arrive, stance/ability fire, ownership changes. */
async function playExchange(entry) {
  const token = {}; S.anim = { entry, zone: -1, stage: 0, token, counting: true };
  renderArena();
  const live = () => S.anim?.token === token;
  // Bring the district into view so the reveal is seen, not just the dock.
  if (!document.hidden) $('.district-wrap').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  const cd = $('#countdown');
  if (!document.hidden) { cd.hidden = false; for (const t of ['3', '2', '1', 'REVEAL']) { if (!live()) break; cd.innerHTML = `<span class="${t.length > 1 ? 'word' : ''}">${t}</span>`; await sleep(t === 'REVEAL' ? 600 : 420); } cd.hidden = true; }
  if (!live()) return;
  S.anim.counting = false;
  for (let z = 0; z < 3 && live(); z++) {
    S.anim.zone = z; S.anim.stage = 1; renderArena(); await sleep(entry.events[z].kind === 'quiet' ? 350 : 950);
    if (!live()) return;
    S.anim.stage = 2; renderArena(); await sleep(entry.events[z].kind === 'quiet' ? 250 : 900);
  }
  if (live()) { S.anim = null; renderArena(); }
}
function zoneState(z) {
  // 'before' = show pre-exchange control; 'arrive' = cards + math visible; 'settled' = post-exchange.
  const a = S.anim; if (!a) return 'settled';
  if (a.counting || z > a.zone) return 'before';
  if (z === a.zone && a.stage === 1) return 'arrive';
  return 'settled';
}

function miniCard(c, extra = '', cls = '') { return `<div class="mini ${cls}" style="--cc:${c.colors[0]}">${coin(c)}<b>${esc(c.ticker)}</b>${extra}</div>`; }

function renderArena() {
  const s = S.s, m = s.match; if (!m || !S.inArena) return;
  const me = s.side, opp = 1 - me, a = S.anim;
  const lastEntry = a ? a.entry : m.log.at(-1);
  const exNow = a ? a.entry.exchange : m.exchange;
  const showingFinal = m.over && !a;

  // header + scoreboard
  const ctlFor = (z) => { const L = s.locations[z].id; const st = zoneState(z); return st === 'settled' ? (a ? a.entry.after[L] : m.control[L]) : (a ? a.entry.before[L] : m.control[L]); };
  const counts = [0, 0]; s.locations.forEach((_, z) => { const o = ctlFor(z); if (o !== null && o !== undefined) counts[o]++; });
  $('#aw-title').textContent = showingFinal ? 'Final' : `Exchange ${exNow} of ${m.total}`;
  const left = m.total - (a ? a.entry.exchange - 1 : m.log.length);
  $('#aw-obj').textContent = showingFinal ? 'Most locations held after five exchanges wins.' : `Hold more locations than ${s.seats[opp].name} after ${m.total} exchanges. Every card plays once.`;
  $('#sc-me').innerHTML = `<b>${counts[me]}</b><span>${esc(s.seats[me].name)} (you)</span>`;
  $('#sc-opp').innerHTML = `<b>${counts[opp]}</b><span>${esc(s.seats[opp].name)}</span>`;
  $('#sc-me').className = `sc p${me}`; $('#sc-opp').className = `sc p${opp}`;
  $('#pips').innerHTML = Array.from({ length: m.total }, (_, i) => `<i class="${i < m.total - left ? 'done' : i === m.total - left && !showingFinal ? 'now' : ''}"></i>`).join('') + `<small>${showingFinal ? 'match over' : `${left} left`}</small>`;

  // district zones
  const canPick = !m.over && !m.commits[me] && !a;
  s.locations.forEach((L, z) => {
    const el = document.querySelector(`.zone[data-loc=${L.id}]`); const st = zoneState(z);
    const owner = ctlFor(z);
    el.classList.toggle('own0', owner === 0); el.classList.toggle('own1', owner === 1);
    el.classList.toggle('pickable', canPick); el.classList.toggle('chosen', canPick && S.sel.loc === L.id);
    el.querySelector('.own-tag').textContent = owner === null || owner === undefined ? 'OPEN' : owner === me ? 'YOU HOLD' : `${s.seats[owner].name.toUpperCase()} HOLDS`;
    el.querySelector('.own-tag').className = `own-tag ${owner === null || owner === undefined ? '' : 'o' + owner}`;
    const slot = (side) => {
      const parts = [];
      const threatLive = m.threat && m.threat.side === side && m.threat.loc === L.id && (a ? a.entry.exchange === m.threat.exchange && st !== 'settled' : m.exchange === m.threat.exchange && !m.over);
      if (threatLive) parts.push(`<div class="threat">${miniCard(cardOf(m.threat.cardId), '<span class="st">Threat · ex 1</span>')}</div>`);
      if (a && st !== 'before') {
        const ev = a.entry.events[z]; const arr = ev.arrivals.find((x) => x.side === side);
        if (arr) {
          const math = ev.math?.[side];
          const badges = `<span class="st">${stanceName(arr.stance)}</span>${math ? math.parts.filter((p) => p.ability || p.stance).map((p) => `<span class="fire">${esc(p.label)} +${p.v}</span>`).join('') : ''}${math ? `<span class="pw">${math.p}</span>` : ''}`;
          parts.push(miniCard(cardOf(arr.cardId), badges, st === 'arrive' ? 'arrive' : ''));
        }
      } else if (!a && side === me) {
        const cm = m.commits[me];
        if (cm?.cardId && cm.loc === L.id) parts.push(miniCard(cardOf(cm.cardId), `<span class="st">${stanceName(cm.stance)}</span><small>locked · hidden</small>`));
        else if (canPick && S.sel.loc === L.id && S.sel.card) parts.push(miniCard(cardOf(S.sel.card), `<small>${S.sel.stance ? stanceName(S.sel.stance) : 'choose stance'}</small>`, 'ghost'));
      }
      return parts.join('');
    };
    el.querySelector('.zslot.opp').innerHTML = slot(opp);
    el.querySelector('.zslot.me').innerHTML = slot(me);
    const stamp = el.querySelector('.zone-stamp');
    if (a && st === 'settled' && z <= a.zone) {
      const ev = a.entry.events[z];
      stamp.innerHTML = stampText(ev, me); stamp.className = `zone-stamp show ${ev.flipped ? 'flip' : ''} ${ev.to !== null ? 'w' + ev.to : ''}`;
    } else { stamp.className = 'zone-stamp'; stamp.innerHTML = ''; }
  });

  renderSummary(lastEntry, a);
  renderDock(canPick);
  renderFinal(showingFinal);
  // carry-over table
  $('#carry-body').innerHTML = [0, 1].map((side) => `<table><tr><th colspan="4" style="color:var(--p${side})">${esc(s.seats[side].name)}</th></tr><tr><th>Pick</th><th>Coin</th><th>Edition</th><th>Ability</th></tr>${s.lineups[side].map((c) => `<tr><td>#${c.pickNo}</td><td><b>${esc(c.ticker)}</b> ${esc(c.name)}</td><td><code>${esc(c.edition)}</code></td><td>${esc(c.ability.name)}</td></tr>`).join('')}</table>`).join('');
}
function stampText(ev, me) {
  const who = (side) => (side === me ? 'You' : esc(S.s.seats[side].name));
  if (ev.kind === 'quiet') return ev.to === null ? 'Still open' : `${who(ev.to)} keep${ev.to === me ? '' : 's'} it`;
  if (ev.kind === 'stall') return 'Stalled · no change';
  if (ev.kind === 'breach') return 'Hold broken · open';
  if (ev.tags.includes('specialist-payoff')) return `${who(ev.to)} flip${ev.to === me ? '' : 's'} it · edge`;
  const verb = ev.flipped ? (ev.from === null ? 'take' : 'flip') : 'hold';
  return `${who(ev.to)} ${verb}${ev.to === me ? '' : 's'} it`;
}
function renderSummary(entry, a) {
  const el = $('#aw-summary'); const s = S.s, me = s.side;
  const done = !a || (a.zone === 2 && a.stage === 2);
  if (!done) { el.hidden = false; el.innerHTML = `<p class="sum-live">Revealing exchange ${a.entry.exchange}…</p>`; return; }
  if (!entry) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  const lines = entry.events.filter((e) => e.kind !== 'quiet' || e.flipped).map((e) => `<li class="${e.to !== null ? 'w' + e.to : ''}">${esc(e.text)}</li>`).join('') || '<li>Nothing changed hands.</li>';
  const hold = (side) => Object.values(entry.after).filter((v) => v === side).length;
  const math = entry.events.filter((e) => e.math).map((e) => `<div class="mrow"><b>${e.name}</b>${[0, 1].map((sd) => `<span class="p${sd}">${esc(cardOf(entry.commits[sd].cardId).ticker)} ${e.math[sd].p} = ${e.math[sd].parts.map((p) => `${esc(p.label)} ${p.v}`).join(' + ')}</span>`).join('')}</div>`).join('');
  const claims = entry.events.filter((e) => !e.math && e.arrivals.length).map((e) => `<div class="mrow"><b>${e.name}</b><span>Uncontested: no clash, ${esc(cardOf(e.arrivals[0].cardId).ticker)} ${e.kind === 'breach' ? 'breaks the hold and it goes open' : 'claims it'}.</span></div>`).join('');
  el.innerHTML = `<p class="kicker">Exchange ${entry.exchange} result</p><ul class="sum">${lines}</ul>
    <p class="standing">You hold <b>${hold(me)}</b> · ${esc(s.seats[1 - me].name)} holds <b>${hold(1 - me)}</b>${s.match.over ? '' : ` · ${s.match.total - entry.exchange} exchange${s.match.total - entry.exchange === 1 ? '' : 's'} left`}</p>
    <details class="math"><summary>Show the math</summary>${math}${claims}<p class="muted">Power = Hype + ability bonus + 3 if your stance beats theirs (Momentum › Counter › Defend › Momentum). Ties keep the current holder. Walking into a location they hold, unopposed, only breaks the hold: it goes open.</p></details>`;
}
function renderDock(canPick) {
  const s = S.s, m = s.match, me = s.side, opp = 1 - me;
  const dock = $('#dock');
  if (m.over && !S.anim) { dock.hidden = true; return; }
  dock.hidden = false;
  const oppTxt = m.commits[opp] ? `<span class="opp-status locked">🔒 ${esc(s.seats[opp].name)} locked in</span>` : `<span class="opp-status">${esc(s.seats[opp].name)} is choosing…</span>`;
  let head;
  if (S.anim) head = `<span class="step">Revealing…</span>`;
  else if (m.commits[me]) { const cm = m.commits[me]; head = `<span class="step">You locked <b>${esc(cardOf(cm.cardId).ticker)}</b> → <b>${locName(cm.loc)}</b> · ${stanceName(cm.stance)}. Hidden until both lock.</span>${oppTxt}`; }
  else {
    const c = S.sel.card && cardOf(S.sel.card);
    const steps = [c ? `<b>${esc(c.ticker)}</b>` : '<em>1 · pick a card</em>', S.sel.loc ? `<b>${locName(S.sel.loc)}</b>` : '<em>2 · tap a location</em>', S.sel.stance ? `<b>${stanceName(S.sel.stance)}</b>` : '<em>3 · choose a stance</em>'];
    head = `<span class="step">${steps.join(' → ')}</span>${oppTxt}`;
  }
  let projection = '';
  if (canPick && S.sel.card && S.sel.loc) {
    const c = cardOf(S.sel.card); let p = c.hype; const bits = [`Hype ${c.hype}`];
    if (c.ability.kind === 'turf' && c.ability.loc === S.sel.loc) { p += c.ability.bonus; bits.push(`${c.ability.name} +${c.ability.bonus}`); }
    if (c.ability.kind === 'stance' && c.ability.stance === S.sel.stance) { p += c.ability.bonus; bits.push(`${c.ability.name} +${c.ability.bonus}`); }
    const hold = m.control[S.sel.loc];
    if (c.ability.kind === 'unbothered' && c.ability.loc === S.sel.loc && hold === opp) { p += c.ability.bonus; bits.push(`${c.ability.name} +${c.ability.bonus} if they contest`); }
    projection = `<p class="proj">Power at ${locName(S.sel.loc)}: <b>${p}</b> (${bits.join(' + ')})${S.sel.stance ? ', +3 if your stance beats theirs' : ''}. ${hold === null ? 'It is open: walk in alone and you claim it.' : hold === me ? 'You hold it: they need to beat you here to flip it.' : `${esc(s.seats[hold].name)} holds it: alone you only break the hold (it goes open); win a clash here to flip it.`}</p>`;
  }
  const used = new Set(m.used[me]);
  const usedEx = (id) => m.log.findIndex((e) => e.commits[me].cardId === id) + 1;
  const hand = s.lineups[me].map((c) => {
    const u = used.has(c.id);
    return `<button class="hc ${S.sel.card === c.id && canPick ? 'sel' : ''} ${u ? 'used' : ''}" data-card="${c.id}" style="--cc:${c.colors[0]}" ${!canPick || u ? 'disabled' : ''} type="button">${coin(c)}<b>${esc(c.ticker)}</b><small>${u ? `Played · ex ${usedEx(c.id)}` : esc(fit(c))}</small></button>`;
  }).join('');
  const stances = s.stances.map((x) => `<button class="stance ${S.sel.stance === x.id ? 'on' : ''}" data-stance="${x.id}" type="button" ${canPick ? '' : 'disabled'}><b>${x.name}</b><small>${x.text}</small></button>`).join('');
  const ready = canPick && S.sel.card && S.sel.loc && S.sel.stance;
  dock.innerHTML = `<div class="dock-head">${head}</div>${projection}<div class="hand">${hand}</div>
    <div class="dock-row"><div class="stances">${stances}</div><button class="btn primary" id="lock" type="button" ${ready ? '' : 'disabled'}>Lock in</button></div>`;
}
function renderFinal(on) {
  const el = $('#final'); if (!on) { el.hidden = true; return; }
  const s = S.s, m = s.match, r = m.recap, me = s.side, opp = 1 - me;
  const nm = (side) => (side === me ? 'You' : esc(s.seats[side].name));
  const title = m.winner === 'draw' ? `Draw ${r.score[0]}–${r.score[1]}` : m.winner === me ? `You win ${r.score[me]}–${r.score[opp]}` : `${esc(s.seats[m.winner].name)} wins ${r.score[m.winner]}–${r.score[1 - m.winner]}`;
  const swing = m.winner === 'draw' ? '' : r.swing ? `<p class="swing">Late swing: ${r.leaderBefore === 'level' ? `it was level ${r.before[0]}–${r.before[1]}` : `${nm(r.leaderBefore)} led ${r.before[r.leaderBefore]}–${r.before[1 - r.leaderBefore]}`} going into the final exchange.</p>` : '';
  const decisive = r.decisive ? `<p class="decisive">The difference: <b>${esc(r.decisive.ticker)}</b> (pick #${r.decisive.pickNo}) ${r.decisive.kind === 'threat' ? 'claimed' : 'secured'} ${esc(r.decisive.loc)} in exchange ${r.decisive.exchange}.</p>` : '';
  const alts = r.alts.map((x) => `<li>${nm(x.side)} could have had ${x.result} by sending <b>${esc(x.ticker)}</b> to ${esc(x.loc)} instead.</li>`).join('');
  const owners = r.owners.map((o) => `<div class="fo ${o.owner !== null ? 'w' + o.owner : ''}"><b>${o.name}</b><span>${o.owner === null ? 'Open' : `${nm(o.owner)} · ${o.by ? `${esc(o.by.ticker)} (pick #${o.by.pickNo}), ex ${o.by.exchange}` : ''}`}</span></div>`).join('');
  const rows = m.log.map((e) => `<tr><td>${e.exchange}</td>${[me, opp].map((sd) => `<td>${esc(cardOf(e.commits[sd].cardId).ticker)} → ${locName(e.commits[sd].loc)} <small>${stanceName(e.commits[sd].stance)}</small></td>`).join('')}<td>${e.events.filter((v) => v.flipped || v.kind === 'stall').map((v) => esc(v.text)).join(' ') || 'No change'}</td></tr>`).join('');
  el.hidden = false;
  el.className = `final ${m.winner === 'draw' ? 'draw' : 'w' + m.winner}`;
  el.innerHTML = `<p class="kicker">Match ${m.no} · final</p><h2>${title}</h2>${swing}${decisive}
    <div class="fowners">${owners}</div>${alts ? `<p class="kicker">Could it have gone differently?</p><ul class="alts">${alts}</ul>` : ''}
    <details class="recap"><summary>Exchange by exchange</summary><table><tr><th>#</th><th>You</th><th>${esc(s.seats[opp].name)}</th><th>What changed</th></tr>${rows}</table></details>
    <div class="final-actions"><button class="btn primary big" id="rematch" type="button">Rematch · same starting fives</button><a class="btn" href="/">Home</a></div>`;
}

$('#v-arena').addEventListener('click', async (e) => {
  const s = S.s; if (!s?.match) return;
  const hc = e.target.closest('.hc'); if (hc && !hc.disabled) { S.sel.card = hc.dataset.card; return renderArena(); }
  const st = e.target.closest('.stance'); if (st && !st.disabled) { S.sel.stance = st.dataset.stance; return renderArena(); }
  const zone = e.target.closest('.zone.pickable'); if (zone) { S.sel.loc = zone.dataset.loc; return renderArena(); }
  if (e.target.id === 'lock') {
    try { await api(`/${S.roomId}/commit`, { token: S.token, cardId: S.sel.card, loc: S.sel.loc, stance: S.sel.stance }); S.sel = { card: null, loc: null, stance: null }; }
    catch (err) { toast(err.message); }
  }
  if (e.target.id === 'rematch') { try { await api(`/${S.roomId}/rematch`, { token: S.token }); } catch (err) { toast(err.message); } }
});
$('#v-arena').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('pickable')) { e.preventDefault(); e.target.click(); } });

window.__dn = S; // debug hook for QA
boot();
