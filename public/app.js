// Draft Night preview client. Vanilla JS, one SSE stream per seat.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const S = {
  roomId: null, token: null, s: null, offset: 0,
  shown: 0, queue: [], revealing: false, railFresh: new Set(),
  fivesDone: false, inArena: false, sheetCard: null,
  sel: { card: null, loc: null, stance: null }, animatedExchange: 0, countdownFor: 0,
};
const tokenKey = (id) => `dn:seat:${id}`;
const arenaKey = (id) => `dn:arena:${id}`;

// ---------------- coin art (procedural, original) ----------------
let uid = 0;
function coin(c) {
  const g = `cg${++uid}`, [c1, c2] = c.colors;
  const ticks = Array.from({ length: 28 }, (_, i) => { const a = (i / 28) * Math.PI * 2; const x1 = 50 + Math.cos(a) * 44.5, y1 = 50 + Math.sin(a) * 44.5, x2 = 50 + Math.cos(a) * 47, y2 = 50 + Math.sin(a) * 47; return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`; }).join('');
  return `<svg viewBox="0 0 100 100" aria-hidden="true"><defs>
<radialGradient id="${g}a" cx=".34" cy=".28" r=".85"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".22" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></radialGradient>
<linearGradient id="${g}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".45" stop-color="#d49a2a"/><stop offset=".7" stop-color="#8a5a12"/><stop offset="1" stop-color="#ffe7a0"/></linearGradient></defs>
<circle cx="50" cy="50" r="49" fill="url(#${g}b)"/><g stroke="#5a3a08" stroke-width="1.2" opacity=".55">${ticks}</g>
<circle cx="50" cy="50" r="41.5" fill="url(#${g}a)" stroke="rgba(0,0,0,.4)" stroke-width="1.6"/>
<circle cx="50" cy="50" r="35" fill="none" stroke="rgba(255,255,255,.4)" stroke-width="1" stroke-dasharray="2 3"/>
<text x="50" y="63" font-size="36" text-anchor="middle" font-family="Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,sans-serif">${c.glyph}</text>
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

// ---------------- routing ----------------
async function boot() {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9x]+)/);
  if (!m) { show('v-home'); return; }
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
    const r = await api('', { name: new FormData(ev.target).get('name') });
    sessionStorage.setItem(tokenKey(r.roomId), r.token);
    history.pushState(null, '', `/r/${r.roomId}`);
    S.roomId = r.roomId; S.token = r.token; connect();
  } catch (e) { toast(e.message); }
};

function connect() {
  show('v-draft');
  const es = new EventSource(`/api/rooms/${S.roomId}/stream?token=${encodeURIComponent(S.token)}`);
  es.onmessage = (ev) => onState(JSON.parse(ev.data));
}

// ---------------- state ----------------
let first = true;
function onState(s) {
  S.offset = s.serverNow - Date.now();
  const prev = S.s; S.s = s;
  if (first) {
    first = false;
    S.shown = s.picks.length;                         // don't replay old reveals after a reload
    s.picks.forEach((p) => S.railFresh.add(p.n));
    if (s.status === 'complete') {
      S.animatedExchange = s.arena?.result ? s.arena.exchange : 0; S.countdownFor = S.animatedExchange;
      if (sessionStorage.getItem(arenaKey(s.id))) { S.fivesDone = true; enterArena(); }
      else showFives(true);
    }
  }
  if (prev && prev.status === 'lobby' && s.status === 'drafting') intro();
  for (const p of s.picks.slice(S.shown)) S.queue.push(p);
  S.shown = s.picks.length;
  renderDraft();
  pump();
  if (S.inArena) renderArena();
}

// ---------------- draft rendering ----------------
function renderDraft() {
  const s = S.s; if (!s) return;
  $('#lobby').hidden = s.status !== 'lobby' || s.side !== 0;
  if (s.status === 'lobby') {
    const url = `${location.origin}/r/${s.id}?i=${s.invite}`;
    $('#invite-url').value = url;
    setLed('ROOM OPEN', 'DRAFT NIGHT', 'Waiting for a challenger');
  }
  renderHud(); renderRails(); renderBoard(); renderScreens();
  $('#pool-meta').textContent = s.pool ? `Frozen pool · ${s.pool.cards.length} coins · snapshot ${new Date(s.pool.snapshotAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Pool freezes when the draft starts';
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
  else if (s.status === 'drafting') {
    const n = s.picks.length + 1; t.textContent = s.onClock === s.side ? `Your pick · #${n}` : `Pick ${n} of 10`;
    sub.textContent = `Round ${Math.ceil(n / 2)} · snake order · ${s.preview.clockMs / 1000}s clock`;
  } else { t.textContent = 'Draft complete'; sub.textContent = 'Starting fives locked'; }
}
function tickClock() {
  const s = S.s; const el = $('#clock'); if (!s) return;
  let secs = 0, frac = 0, low = false;
  if (s.status === 'drafting') {
    const n = now();
    if (n < s.startsAt) { secs = Math.ceil((s.startsAt - n) / 1000); frac = 1; $('#hud-sub').textContent = `Goes live in ${secs}`; }
    else { const rem = Math.max(0, Math.min(s.preview.clockMs, s.deadline - n)); secs = Math.ceil(rem / 1000); frac = rem / s.preview.clockMs; low = secs <= 10; if (!S.wasLive) { S.wasLive = true; renderHud(); if (!S.revealing) idleStage(); } }
  }
  $('#clock-num').textContent = s.status === 'drafting' ? secs : s.status === 'lobby' ? '–' : '✓';
  $('#clock-ring').style.strokeDashoffset = String(106.8 * (1 - frac));
  el.classList.toggle('low', low);
  const mine = s.status === 'drafting' && s.onClock === s.side && now() >= s.startsAt;
  $('#your-turn').hidden = !mine || !$('#sheet').hidden;
  if ($('#sheet-pick') && S.sheetCard) syncSheetBtn();
}
setInterval(tickClock, 200);

function renderRails() {
  const s = S.s;
  $('#rails').innerHTML = [0, 1].map((side) => {
    const mine = s.picks.filter((p) => p.side === side);
    const slots = Array.from({ length: 5 }, (_, i) => {
      const p = mine[i]; if (!p) return `<div class="slot">Slot ${i + 1}</div>`;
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
      ${coin(c)}<span class="tk">${esc(c.ticker)}</span><span class="nm">${esc(c.name)}</span>
      <span class="meta"><span class="chip hype">Hype ${c.hype}</span><span class="chip">${esc(c.role)}</span><span class="chip">${esc(c.stats.cap)}</span>${c.source === 'brief-sample' ? '<span class="chip src">Brief sample</span>' : '<span class="chip fx">Preview fixture</span>'}</span>
      ${p ? `<span class="stamp s${p.side}">${esc(nameOf(p.side).slice(0, 8))} #${p.n}</span>` : ''}</button>`;
  }).join('');
}
$('#board').addEventListener('click', (e) => { const b = e.target.closest('.tile'); if (b) openSheet(b.dataset.id); });

function openSheet(id) {
  const c = cardOf(id); S.sheetCard = id;
  const L = { feed: 'The Feed', trenches: 'The Trenches', groupchat: 'The Group Chat' };
  $('#sheet-body').innerHTML = `<div class="sd-top">${coin(c)}<div><span class="rv-ribbon" style="--side:${c.colors[0]}">${esc(c.role)} · Hype ${c.hype}</span><h3>${esc(c.ticker)}</h3><div class="muted">${esc(c.name)} · home turf ${L[c.homeTurf]}</div></div></div>
    <div class="sd-ab"><b>${esc(c.ability.name)}</b> — ${esc(c.ability.text)}</div>
    <p class="sd-lore">${esc(c.lore)}</p>
    <div class="sd-stats"><div><b>${esc(c.stats.cap)}</b><small>Cap</small></div><div><b>${c.stats.holders.toLocaleString()}</b><small>Holders</small></div><div><b>${esc(c.stats.age)}</b><small>Age</small></div><div><b>${esc(c.stats.change)}</b><small>24h</small></div></div>
    <p class="sd-note">${c.source === 'brief-sample' ? 'From the CHILLGUY example in Grok\'s Attention Wars report.' : 'Preview fixture: interim filler, not a Grok recommendation.'} Stats are a frozen sample snapshot, not live data. Market cap is context only. Edition <code>${esc(c.edition)}</code></p>`;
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
  try { await api(`/${S.roomId}/pick`, { token: S.token, cardId: id, pickNo: S.s.picks.length + 1 }); }
  catch (e) { toast(e.message); }
};
$('#copy-invite').onclick = async () => {
  const i = $('#invite-url');
  try { await navigator.clipboard.writeText(i.value); toast('Invite copied'); } catch { i.select(); document.execCommand('copy'); toast('Invite copied'); }
};

// ---------------- stage ----------------
function setLed(k, t, s) { $('#led-k').textContent = k; $('#led-t').textContent = t; $('#led-s').textContent = s; }
function setColors(c) { const st = $('#stage'); st.style.setProperty('--c1', c.colors[0]); st.style.setProperty('--c2', c.colors[1]); }
function cut(cls) { const cam = $('#camera'); cam.className = `camera ${cls}`; const f = $('#flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); }
function renderScreens() {
  const s = S.s;
  for (const side of [0, 1]) {
    const el = $(`#scr${side}`); const picks = s.picks.filter((p) => p.side === side);
    el.innerHTML = `<div><div class="scr-name">${esc(s.seats[side]?.name ?? 'Open')}</div><div class="scr-coins">${picks.map((p) => coin(cardOf(p.cardId))).join('')}</div></div>`;
    el.classList.toggle('live', s.status === 'drafting' && s.onClock === side);
  }
}
function idleStage() {
  const s = S.s;
  const last = s.picks.at(-1);
  const key = last ? last.cardId : 'house'; if (S.podiumKey !== key) { S.podiumKey = key; $('#podium-coin').innerHTML = last ? coin(cardOf(last.cardId)) : houseCoin(); }
  if (s.status === 'drafting') {
    if (now() < s.startsAt) setLed('LIVE', 'DRAFT NIGHT', `${nameOf(0)} vs ${nameOf(1)}`);
    else setLed(`PICK ${s.picks.length + 1} OF 10`, nameOf(s.onClock).toUpperCase(), s.onClock === s.side ? 'You are on the clock' : 'is on the clock');
  } else if (s.status === 'complete') setLed('FINAL', 'STARTING FIVES', 'Locked for Attention Wars');
}
async function intro() {
  S.revealing = true; $('#stage').classList.add('hot');
  cut('cam-high'); setLed('TONIGHT', 'DRAFT NIGHT', `${nameOf(0)} vs ${nameOf(1)}`); await sleep(1300);
  cut('cam-s0'); setLed('IN THIS CORNER', nameOf(0).toUpperCase(), 'Picks first'); await sleep(1100);
  cut('cam-s1'); setLed('AND', nameOf(1).toUpperCase(), 'Snake order: back-to-back picks'); await sleep(1100);
  cut('cam-wide'); $('#stage').classList.remove('hot'); S.revealing = false; idleStage(); pump();
}
async function pump() {
  if (S.revealing) return;
  while (S.queue.length) {
    S.revealing = true;
    const p = S.queue.shift(); await playReveal(p, S.queue.length > 0);
  }
  S.revealing = false; idleStage();
  if (S.s?.status === 'complete' && !S.fivesDone && $('#fives').hidden) showFives(false);
}
async function playReveal(p, hurry) {
  const c = cardOf(p.cardId), who = nameOf(p.side), k = hurry ? 0.45 : 1;
  setColors(c); $('#stage').classList.add('hot');
  cut(`cam-s${p.side}`); setLed(`PICK #${p.n}${p.auto ? ' · AUTO' : ''}`, 'THE PICK IS IN', `${who}${p.auto ? ' (clock expired)' : ''}`);
  await sleep(500 * k);
  cut('cam-podium'); $('#podium-coin').innerHTML = coin(c); S.podiumKey = c.id;
  setLed(`PICK #${p.n}`, c.ticker, `${who} selects ${c.name}`);
  const rv = $('#reveal');
  rv.innerHTML = `<div class="rv" style="--side:var(--p${p.side})"><div class="rv-coin">${coin(c)}</div><div>
    <span class="rv-ribbon">Pick #${p.n} · ${esc(who)}${p.auto ? ' · auto' : ''}</span>
    <div class="rv-t">${esc(c.ticker)}</div><div class="rv-n">${esc(c.name)} · ${esc(c.role)} · Hype ${c.hype}</div>
    <div class="rv-ab"><b>${esc(c.ability.name)}</b> — ${esc(c.ability.text)}</div><div class="rv-ed">${esc(c.editionLabel)} · ${esc(c.edition)}</div></div></div>`;
  await sleep(1900 * k);
  rv.firstElementChild?.classList.add('out'); cut('cam-wide'); $('#stage').classList.remove('hot');
  await sleep(350 * k); rv.innerHTML = '';
}

// ---------------- starting fives ----------------
async function showFives(fast) {
  const s = S.s; const f = $('#fives'); f.hidden = false; closeSheet();
  const d = fast ? 40 : 260;
  for (const side of [0, 1]) {
    const row = $(`#fives${side}`); row.dataset.name = `${s.seats[side].name}${s.side === side ? ' (you)' : ''}`;
    row.innerHTML = s.lineups[side].map((c) => `<div class="fc" style="--cc:${c.colors[0]}">${coin(c)}<b>${esc(c.ticker)}</b><small>Pick #${c.pickNo} · ${esc(c.role)}</small><div class="ab">${esc(c.ability.name)}</div><div class="ed">${esc(c.edition)}</div></div>`).join('');
  }
  $('#enter-arena').hidden = true;
  for (const side of [0, 1]) {
    $('#fives0').classList.toggle('lit', side === 0); $('#fives1').classList.toggle('lit', side === 1);
    for (const el of $(`#fives${side}`).children) { el.classList.add('in'); await sleep(d); }
    await sleep(fast ? 0 : 400);
  }
  $('#fives0').classList.add('lit'); $('#fives1').classList.add('lit');
  $('#enter-arena').hidden = false;
}
$('#enter-arena').onclick = () => { sessionStorage.setItem(arenaKey(S.roomId), '1'); S.fivesDone = true; $('#fives').hidden = true; enterArena(); };

// ---------------- Attention Wars ----------------
function enterArena() { S.inArena = true; show('v-arena'); window.scrollTo(0, 0); renderArena(); }
function mini(c, extra = '', cls = '') { return `<div class="mini ${cls}">${coin(c)}<b>${esc(c.ticker)}</b>${extra}</div>`; }
const stanceName = (id) => S.s.stances.find((x) => x.id === id)?.name ?? '';

async function renderArena() {
  const s = S.s, a = s.arena; if (!a) return;
  const me = s.side, opp = 1 - me;
  if (S.counting) return;
  if (a.result && S.countdownFor < a.exchange) {        // simultaneous reveal: both clients get the result in the same push
    S.countdownFor = a.exchange; S.counting = true; await countdown(); S.counting = false; S.animatedExchange = a.exchange - 0.5; return renderArena();
  }
  const flipping = a.result && S.animatedExchange < a.exchange; if (flipping) S.animatedExchange = a.exchange;
  $('#ex-no').textContent = a.exchange;
  $('#a-name0').textContent = s.seats[0].name + (me === 0 ? ' (you)' : '');
  $('#a-name1').textContent = s.seats[1].name + (me === 1 ? ' (you)' : '');
  const myCommit = a.commits[me], oppCommit = a.commits[opp];
  const canPick = !a.result && !myCommit;
  const lane = (side, loc) => {
    const parts = [];
    for (const t of a.threats.filter((t) => t.side === side && t.loc === loc)) parts.push(`<div class="threat">${mini(cardOf(t.cardId), '<span class="st">Threat</span>')}</div>`);
    const cm = a.commits[side];
    if (cm && cm.cardId && cm.loc === loc) parts.push(mini(cardOf(cm.cardId), `<span class="st">${stanceName(cm.stance)}</span>${a.result ? '' : '<small>locked · hidden</small>'}`, flipping ? 'flip' : ''));
    if (side === me && canPick && S.sel.loc === loc && S.sel.card) parts.push(mini(cardOf(S.sel.card), `<small>${S.sel.stance ? stanceName(S.sel.stance) : 'choose stance'}</small>`));
    return `<div class="lane l${side}"><span class="who">${side === me ? 'You' : esc(s.seats[side].name)}</span>${parts.join('') || ''}</div>`;
  };
  $('#district').innerHTML = s.locations.map((L) => {
    const r = a.result?.locations.find((x) => x.loc === L.id);
    const won = r && r.winner !== null ? `won${r.winner}` : '';
    const out = r ? `<div class="outcome ${r.winner !== null ? 'w' + r.winner : ''} ${r.tags.includes('chill-payoff') ? 'payoff' : ''}"><span class="ow">${r.winner === null ? (r.kind === 'quiet' ? 'Quiet' : 'Contested') : esc(s.seats[r.winner].name) + (r.kind === 'held' ? ' holds' : r.kind === 'momentum' ? ' builds' : ' takes it')}</span>${esc(r.text)}</div>` : '';
    return `<div class="loc ${canPick ? 'pickable' : ''} ${S.sel.loc === L.id && canPick ? 'chosen' : ''} ${won}" data-loc="${L.id}">
      <div class="loc-name"><b>${L.name}</b><small>${L.blurb}</small></div>${lane(opp, L.id)}<div class="vsline">— VS —</div>${lane(me, L.id)}${out}</div>`;
  }).join('');

  // banner
  const ban = $('#arena-banner');
  if (a.result) { ban.hidden = false; ban.innerHTML = `${esc(a.result.headline)}<small>${esc(a.result.note)}</small>`; } else ban.hidden = true;

  // controls
  const oppTxt = oppCommit ? `<span class="opp-status locked">🔒 ${esc(s.seats[opp].name)} has locked a secret commitment</span>` : `<span class="opp-status">${esc(s.seats[opp].name)} is deciding…</span>`;
  let html;
  if (a.result) html = `<div class="ac-row"><span class="ac-step">Both commitments revealed at the same time.</span><button class="btn" id="next-ex" type="button">Run another exchange</button></div>`;
  else if (myCommit) html = `<div class="ac-row"><span class="ac-step">Locked: <b>${esc(cardOf(myCommit.cardId).ticker)}</b> → <b>${esc(s.locations.find((l) => l.id === myCommit.loc).name)}</b> (${stanceName(myCommit.stance)}). Hidden from your opponent until both lock.</span>${oppTxt}</div>`;
  else {
    const c = S.sel.card && cardOf(S.sel.card), L = S.sel.loc && s.locations.find((l) => l.id === S.sel.loc);
    html = `<div class="ac-row"><span class="ac-step">Secret commitment: <b>${c ? esc(c.ticker) : '① pick a card'}</b> → <b>${L ? L.name : '② tap a location'}</b> · <b>${S.sel.stance ? stanceName(S.sel.stance) : '③ stance'}</b></span>${oppTxt}</div>
      <div class="ac-row"><div class="stances">${s.stances.map((x) => `<button class="stance ${S.sel.stance === x.id ? 'on' : ''}" data-stance="${x.id}" type="button"><b>${x.name}</b><small>${x.text}</small></button>`).join('')}</div>
      <button class="btn primary" id="lock" type="button" ${c && L && S.sel.stance ? '' : 'disabled'}>Lock commitment</button></div>`;
  }
  $('#arena-controls').innerHTML = html;

  // hand
  const onBoard = new Set(a.threats.map((t) => t.cardId));
  $('#hand').innerHTML = s.lineups[me].map((c) => `<button class="hc ${S.sel.card === c.id && canPick ? 'sel' : ''}" data-card="${c.id}" style="--cc:${c.colors[0]}" ${!canPick || onBoard.has(c.id) ? 'disabled' : ''} type="button">${coin(c)}<b>${esc(c.ticker)}</b><small>${esc(c.ability.name)}: ${esc(c.ability.text)}</small><div class="ed">${esc(c.edition)}</div>${onBoard.has(c.id) ? '<span class="onb">ON THE FEED</span>' : ''}</button>`).join('');

  // carry-over table
  $('#carry-body').innerHTML = [0, 1].map((side) => `<table><tr><th colspan="4" style="color:var(--p${side})">${esc(s.seats[side].name)}</th></tr><tr><th>Pick</th><th>Coin</th><th>Edition</th><th>Ability</th></tr>${s.lineups[side].map((c) => `<tr><td>#${c.pickNo}</td><td><b>${esc(c.ticker)}</b> ${esc(c.name)}</td><td><code>${esc(c.edition)}</code></td><td>${esc(c.ability.name)}</td></tr>`).join('')}</table>`).join('');
}
async function countdown() {
  const el = $('#countdown'); el.hidden = false;
  for (const t of ['3', '2', '1', 'REVEAL']) { el.innerHTML = `<span class="${t.length > 1 ? 'word' : ''}">${t}</span>`; await sleep(t === 'REVEAL' ? 650 : 480); }
  el.hidden = true;
}
$('#v-arena').addEventListener('click', async (e) => {
  const s = S.s; if (!s?.arena) return;
  const hc = e.target.closest('.hc'); if (hc && !hc.disabled) { S.sel.card = hc.dataset.card; return renderArena(); }
  const st = e.target.closest('.stance'); if (st) { S.sel.stance = st.dataset.stance; return renderArena(); }
  const loc = e.target.closest('.loc.pickable'); if (loc) { S.sel.loc = loc.dataset.loc; return renderArena(); }
  if (e.target.id === 'lock') {
    try { await api(`/${S.roomId}/commit`, { token: S.token, cardId: S.sel.card, loc: S.sel.loc, stance: S.sel.stance }); S.sel = { card: null, loc: null, stance: null }; }
    catch (err) { toast(err.message); }
  }
  if (e.target.id === 'next-ex') { try { await api(`/${S.roomId}/next-exchange`, { token: S.token }); } catch (err) { toast(err.message); } }
});

window.__dn = S; // debug hook for QA
boot();
