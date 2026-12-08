// Draft Night client: Home, the Bag Breach draft (front office) and the Starting Five.
// Vanilla JS, one SSE stream per seat with a polling fallback. The server clock and the settled room
// status always win over anything shown locally, so reloads, slow networks and background tabs re-sync.
import { arenaRole, roleBars, ARENA_ROLES } from './roles.js';
import { TIERS, TIER_ORDER, TOP_TIER_LIMIT, canDraftTier } from './tiers.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
const stamp = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const tokenKey = (id) => `dn:seat:${id}`;
const ROLE_KEYS = Object.keys(ARENA_ROLES);
const phone = matchMedia('(max-width: 760px)');

const S = {
  roomId: null, token: null, s: null, offset: 0,
  selected: null, filter: 'All', tier: 'All', q: '', review: false, picking: false,
  seenPicks: 0, fresh: new Set(), noteUntil: 0,
};

// ---------------- helpers ----------------
const now = () => Date.now() + S.offset;
const cardOf = (id) => S.s?.pool?.cards.find((c) => c.id === id);
const nameOf = (side) => S.s?.seats?.[side]?.name ?? (side === 0 ? 'Host' : 'Open seat');
const youOrName = (side) => (S.s?.side === side ? 'You' : nameOf(side));
const order = () => S.s?.preview?.order ?? [0, 1, 1, 0, 0, 1, 1, 0, 0, 1];
function show(id) { for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id; scrollTo(0, 0); }
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3200); }
async function api(path, body) {
  const r = await fetch(`/api/rooms${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.message || 'Request failed'); e.code = j.error; e.status = r.status; throw e; }
  return j;
}
function message(kicker, title, body) { $('#msg-kicker').textContent = kicker; $('#msg-title').textContent = title; $('#msg-body').textContent = body; show('v-msg'); }
function art(c, cls = '') { return c.art ? `<img class="art ${cls}" src="${esc(c.art)}" alt="" loading="lazy">` : `<span class="art glyph ${cls}" style="--c1:${esc(c.colors?.[0])};--c2:${esc(c.colors?.[1])}" aria-hidden="true">${esc(c.glyph ?? '')}</span>`; }
function bars(role) {
  return `<dl class="bars">${Object.entries(roleBars(role)).map(([k, v]) => `<div><dt>${k}</dt><dd aria-label="${v} of 5"><i style="--v:${v}"></i></dd></div>`).join('')}</dl>`;
}
const roleChip = (role) => { const r = arenaRole(role); return `<span class="role r-${r.key}">${r.label}</span>`; };
const tierOf = (c) => TIERS[c?.tier] ?? TIERS.wick;
const tierChip = (c) => { const t = tierOf(c); return `<span class="tier t-${t.id}"><i class="tier-dot ${t.id}"></i>${t.name}</span>`; };
const heldTiers = (side) => (S.s?.picks ?? []).filter((p) => p.side === side).map((p) => cardOf(p.cardId)?.tier);
const tierOk = (c, side = S.s?.side) => canDraftTier(heldTiers(side), c.tier);
/** The coin the server will draft for you if your clock expires: best rank still on the board. */
function autoPick() {
  const s = S.s; const taken = new Set(s.picks.map((p) => p.cardId));
  return s.pool.cards.filter((c) => !taken.has(c.id) && tierOk(c)).sort((a, b) => a.rank - b.rank)[0];
}

// ---------------- dialogs (focus returns to the opener) ----------------
let opener = null;
function openDialog(d) { if (d.open) return; opener = document.activeElement; d.showModal(); }
function closeDialog(d) { if (!d.open) return; d.close(); }
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('close', () => { if (d.id === 'sheet') S.sheetFor = null; opener?.focus?.(); opener = null; });
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) closeDialog(d); });
}

// ---------------- home ----------------
/**
 * The arena behind Home: a still by default. The clip loads and plays only when it is welcome: no reduced motion,
 * no Save-Data, not a 2G connection, and the hero on screen. It is muted, loops, and pauses on a tap.
 */
function initReplay() {
  const v = $('#replay-video'), still = $('#replay-still'), btn = $('#replay-toggle'), steps = [...document.querySelectorAll('#replay-steps li')];
  const net = navigator.connection;
  const welcome = !matchMedia('(prefers-reduced-motion: reduce)').matches && !net?.saveData && !/(^|-)2g$/.test(net?.effectiveType ?? '');
  if (!welcome || !v) { steps.forEach((li) => li.classList.add('on')); return; }
  const start = () => {
    if (v.dataset.on) return; v.dataset.on = '1';
    v.innerHTML = '<source src="/media/home-play.webm" type="video/webm">';
    v.preload = 'auto'; v.load();
    v.addEventListener('playing', () => { v.hidden = false; still.hidden = true; btn.hidden = false; }, { once: true });
    v.addEventListener('error', () => { v.hidden = true; still.hidden = false; btn.hidden = true; }, true);
    v.play().catch(() => { v.hidden = true; still.hidden = false; });
  };
  v.addEventListener('timeupdate', () => {
    const t = v.currentTime; let cur = 0; steps.forEach((li, i) => { if (t >= Number(li.dataset.t)) cur = i; });
    steps.forEach((li, i) => li.classList.toggle('on', i === cur));
  });
  btn.onclick = () => { if (v.paused) { v.play(); btn.textContent = 'Pause replay'; btn.setAttribute('aria-pressed', 'false'); } else { v.pause(); btn.textContent = 'Play replay'; btn.setAttribute('aria-pressed', 'true'); } };
  const io = new IntersectionObserver((es) => { for (const e of es) { if (e.isIntersecting) { start(); if (v.dataset.on && btn.textContent === 'Pause replay') v.play().catch(() => {}); } else if (!v.paused) v.pause(); } }, { threshold: .2 });
  // after the page is interactive, so the clip never competes with the Play button
  addEventListener('load', () => setTimeout(() => io.observe($('#replay')), 400), { once: true });
  if (document.readyState === 'complete') setTimeout(() => io.observe($('#replay')), 400);
}

async function loadResumeSeats() {
  const ids = Object.keys(sessionStorage).filter((key) => /^dn:seat:[A-Za-z0-9]+$/.test(key)).map((key) => key.slice('dn:seat:'.length));
  const seats = await Promise.all(ids.map(async (id) => {
    try {
      const room = await api(`/${id}/peek?${new URLSearchParams({ token: sessionStorage.getItem(tokenKey(id)) })}`);
      return room.seated && room.active ? { id, host: room.host, status: room.status } : null;
    } catch { return null; }
  }));
  const resume = $('#home-resume');
  resume.replaceChildren(...seats.filter(Boolean).map(({ id, host, status }) => {
    const link = document.createElement('a');
    link.href = `/r/${id}`;
    link.textContent = status === 'complete' ? `Starting Five · ${host}'s room` : status === 'lobby' ? `Open room · ${host}` : `Resume draft · ${host}`;
    return link;
  }));
  resume.hidden = !resume.childElementCount;
}
addEventListener('pageshow', (event) => { if (event.persisted && !$('#v-home').hidden) loadResumeSeats(); });

function homeHistory() {
  let list = []; try { list = JSON.parse(localStorage.getItem('bb:history') || '[]'); } catch {}
  const btn = $('#home-history'); btn.hidden = !list.length;
  btn.onclick = () => {
    const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    $('#hh-list').innerHTML = list.map((h) => `<li class="${h.won ? 'won' : 'lost'}"><div class="h-top"><b>${h.won ? 'Win' : 'Loss'} ${h.score?.[0] ?? 0}–${h.score?.[1] ?? 0}</b><small>${esc(when(h.at))} · ${h.kind === 'scored' ? 'scored run' : h.kind === 'practice' ? 'practice' : 'solo'}</small></div>
      <div class="h-squad">${(h.squad ?? []).map((c) => c.art ? `<img src="${esc(c.art)}" alt="$${esc(c.t)}" title="$${esc(c.t)}">` : `<span title="$${esc(c.t)}">${esc(String(c.t).slice(0, 3))}</span>`).join('')}</div>
      <p>${esc(h.mvp?.line ?? '')}${h.plays ? ` · ${h.plays} play${h.plays === 1 ? '' : 's'} that counted` : ''}</p></li>`).join('');
    openDialog($('#home-history-d'));
  };
}

// ---------------- Play: the arena settles into the draft ----------------
// Room creation starts the moment Play is pressed; the short slot animation never delays it. Skip or reduced motion
// goes straight to the draft as soon as the room exists.
function playTransition() {
  const go = $('#go'), quick = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let skip = quick, done = null;
  const finished = new Promise((ok) => { done = ok; });
  if (!quick) { go.hidden = false; document.body.classList.add('going'); setTimeout(() => done(), 900); } else done();
  $('#go-skip').onclick = () => { skip = true; done(); };
  return { wait: () => (skip ? Promise.resolve() : finished), fail: () => { go.hidden = true; document.body.classList.remove('going'); } };
}

async function startSolo(name = '') {
  const tr = playTransition();
  try {
    const r = await api('', { name: name || 'Player', solo: true, custom: setup.coins.map((c) => c.mint) });
    sessionStorage.setItem(tokenKey(r.roomId), r.token);
    setup.coins = []; saveSetup();
    await tr.wait();
    location.href = `/r/${r.roomId}`;
  } catch (e) { tr.fail(); toast(e.message); }
}
for (const b of document.querySelectorAll('[data-solo]')) b.onclick = () => startSolo();

// ---------------- draft setup: add a coin by CA ----------------
// Home (solo or a new friend room) keeps the reviewed coins on this tab until Play; a shared lobby sends them to
// the room, where the host can add or remove them until the second player joins and the board freezes.
const setup = { coins: [], review: null, where: 'home' };
try { setup.coins = JSON.parse(sessionStorage.getItem('dn:setup') || '[]').slice(0, 2); } catch {}
const saveSetup = () => { sessionStorage.setItem('dn:setup', JSON.stringify(setup.coins)); paintSetupNote(); };
function paintSetupNote() {
  const n = $('#setup-note'); if (!n) return;
  n.hidden = !setup.coins.length;
  n.innerHTML = setup.coins.length ? `Your next draft adds ${setup.coins.map((c) => `<b>$${esc(c.ticker)}</b>`).join(' and ')} by CA. <button type="button" class="linkish" id="setup-edit">Change</button>` : '';
  $('#setup-edit')?.addEventListener('click', () => openSetup('home'));
}
const coinsHere = () => (setup.where === 'lobby' ? (S.s?.custom ?? []) : setup.coins);
function openSetup(where) {
  setup.where = where; setup.review = null;
  $('#ca-review').hidden = true; $('#ca-msg').textContent = ''; $('#ca-input').value = '';
  $('#ca-play').hidden = where !== 'home';
  paintSetupList(); openDialog($('#ca-sheet')); $('#ca-input').focus();
}
function paintSetupList() {
  const list = coinsHere();
  $('#ca-count').textContent = `${list.length} of 2`;
  $('#ca-list').innerHTML = list.length ? list.map((c) => `<li>${c.art ? `<img src="${esc(c.art)}" alt="">` : '<span class="art glyph" aria-hidden="true">🪙</span>'}<span><b>$${esc(c.ticker)}</b><small>${esc(c.name ?? '')} · ${c.capText ? `cap ${esc(c.capText)}` : 'cap unknown'} · ${esc(c.mint.slice(0, 4))}…${esc(c.mint.slice(-4))}</small></span><button type="button" class="chip-btn" data-remove="${esc(c.mint)}" aria-label="Remove $${esc(c.ticker)}">Remove</button></li>`).join('') : '<li class="empty muted">None yet. The draft uses the live board as is.</li>';
  $('#ca-play').disabled = false;
}
$('#open-setup').onclick = () => openSetup('home');
$('#lobby-ca')?.addEventListener('click', () => openSetup('lobby'));
$('#f-ca').onsubmit = async (ev) => {
  ev.preventDefault();
  const mint = $('#ca-input').value.trim(), msg = $('#ca-msg'), box = $('#ca-review');
  box.hidden = true; setup.review = null; msg.className = 'ca-msg'; msg.textContent = 'Looking it up on DEX Screener…'; $('#ca-look').disabled = true;
  try {
    const r = await fetch('/api/custom-coin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || 'Lookup failed.');
    setup.review = j; msg.textContent = '';
    const dup = coinsHere().some((c) => c.mint === j.mint), full = coinsHere().length >= 2;
    box.innerHTML = `<div class="ca-card">${j.art ? `<img src="${esc(j.art)}" alt="">` : '<span class="art glyph" aria-hidden="true">🪙</span>'}<div><b>$${esc(j.ticker)}</b><small>${esc(j.name)}</small></div></div>
      <dl class="ca-facts"><div><dt>Chain</dt><dd>Solana</dd></div><div><dt>Mint</dt><dd class="mono">${esc(j.mint)}</dd></div>
      <div><dt>Market cap</dt><dd>${j.capText ? `${esc(j.capText)} <small>${esc(j.capSource)}</small>` : 'Unknown <small>plays as Wick</small>'}</dd></div>
      <div><dt>Pair</dt><dd>${esc(j.dex || 'DEX')} · ${esc(j.quote || '')}${j.liquidityUsd ? ` · liquidity $${Math.round(j.liquidityUsd).toLocaleString()}` : ''} <a href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">Chart</a></dd></div>
      <div><dt>Source</dt><dd>DEX Screener · ${esc(new Date(j.quotedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}${j.art ? '' : ' · no image'}</dd></div></dl>
      ${j.onBoard ? '<p class="ca-warn">Already on the live board, so it is in every draft.</p>' : dup ? '<p class="ca-warn">Already added to this draft.</p>' : full ? '<p class="ca-warn">This draft already has 2 coins added by CA. Remove one first.</p>' : ''}
      <div class="row-actions"><button class="btn" type="button" id="ca-cancel">Not this one</button><button class="btn primary" type="button" id="ca-add" ${j.onBoard || dup || full ? 'disabled' : ''}>Add $${esc(j.ticker)} to the draft</button></div>`;
    box.hidden = false;
    $('#ca-cancel').onclick = () => { box.hidden = true; setup.review = null; $('#ca-input').focus(); };
    $('#ca-add').onclick = addReviewed;
  } catch (e) { msg.className = 'ca-msg bad'; msg.textContent = e.message; }
  finally { $('#ca-look').disabled = false; }
};
async function addReviewed() {
  const j = setup.review; if (!j) return;
  if (setup.where === 'lobby') {
    try { onState(await api(`/${S.roomId}/custom`, { token: S.token, mint: j.mint })); toast(`$${j.ticker} added to this draft`); }
    catch (e) { $('#ca-msg').className = 'ca-msg bad'; $('#ca-msg').textContent = e.message; return; }
  } else { setup.coins.push({ mint: j.mint, ticker: j.ticker, name: j.name, capText: j.capText, art: j.art ?? null }); saveSetup(); }
  setup.review = null; $('#ca-review').hidden = true; $('#ca-input').value = ''; $('#ca-msg').className = 'ca-msg ok'; $('#ca-msg').textContent = `$${j.ticker} is in. It freezes with the board when the draft starts.`;
  paintSetupList();
}
$('#ca-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-remove]'); if (!b) return;
  if (setup.where === 'lobby') { try { onState(await api(`/${S.roomId}/custom-remove`, { token: S.token, mint: b.dataset.remove })); } catch (err) { toast(err.message); } }
  else { setup.coins = setup.coins.filter((c) => c.mint !== b.dataset.remove); saveSetup(); }
  paintSetupList();
});
$('#ca-play').onclick = () => { closeDialog($('#ca-sheet')); startSolo(); };

// ---------------- routing ----------------
async function boot() {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9x]+)/);
  if (!m) { show('v-home'); initReplay(); loadResumeSeats(); homeHistory(); paintSetupNote(); return; }
  S.roomId = m[1];
  S.token = sessionStorage.getItem(tokenKey(S.roomId));
  const invite = new URLSearchParams(location.search).get('i');
  let peek;
  try { peek = await api(`/${S.roomId}/peek?${new URLSearchParams({ i: invite ?? '', token: S.token ?? '' })}`); }
  catch { return message('Room expired', 'This room is gone', 'Rooms close after a while. Start a new solo draft, or ask your friend for a fresh invite.'); }
  if (!peek.active) return message('Room expired', 'This room has expired', 'Start a new solo draft, or ask for a fresh invite.');
  if (S.token && peek.seated) return connect();
  if (!invite || !peek.validInvite) return message('No seat', 'This link has no valid invite', 'Open the room from the tab you drafted in, or ask the host to send the full invite link.');
  if (peek.full) return message('Room full', 'Both seats are taken', `${peek.host}'s room already has two players.`);
  $('#join-lede').innerHTML = `<b>${esc(peek.host)}</b> invited you to draft together. Take turns picking five coins each. After the draft, each of you practises Bag Breach solo against Bot 1.`;
  show('v-join');
  $('#f-join').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await api(`/${S.roomId}/join`, { invite, name: new FormData(ev.target).get('name') });
      sessionStorage.setItem(tokenKey(S.roomId), r.token); S.token = r.token;
      history.replaceState(null, '', `/r/${S.roomId}`);
      connect();
    } catch (e) { e.code === 'room_full' ? message('Room full', 'Both seats are taken', e.message) : toast(e.message); }
  };
}
$('#f-create').onsubmit = async (ev) => {
  ev.preventDefault();
  const solo = ev.submitter?.value !== 'room';
  const name = '';
  if (solo) return startSolo(name);
  try {
    const r = await api('', { name: name || 'Host', solo: false, custom: setup.coins.map((c) => c.mint) });
    setup.coins = []; saveSetup();
    sessionStorage.setItem(tokenKey(r.roomId), r.token);
    history.pushState(null, '', `/r/${r.roomId}`);
    S.roomId = r.roomId; S.token = r.token; connect();
  } catch (e) { toast(e.message); }
};
addEventListener('popstate', () => location.reload());

function connect() {
  show('v-draft');
  const query = new URLSearchParams({ token: S.token });
  let lastEvent = Date.now(), es;
  const apply = (state) => { if (!S.s || state.version > S.s.version || state.serverNow > S.s.serverNow + 4000) onState(state); };
  const open = () => {
    es = new EventSource(`/api/rooms/${S.roomId}/stream?${query}`);
    es.onmessage = (ev) => { lastEvent = Date.now(); apply(JSON.parse(ev.data)); };
  };
  open();
  // Proxies can buffer the stream; poll only while no events arrive. Coming back to a tab re-syncs at once.
  const poll = async () => {
    try { apply(await api(`/${S.roomId}/state?${query}`)); }
    catch (e) { if (e.status === 404) { es.close(); return message('Room expired', 'This room has expired', 'Start a new solo draft from Home.'); } }
  };
  setInterval(() => { if (Date.now() - lastEvent >= 2000) poll(); }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}

// ---------------- state ----------------
function onState(s) {
  S.offset = s.serverNow - Date.now();
  const prev = S.s; S.s = s;
  if (!prev) S.seenPicks = s.picks.length;            // a reload never replays old picks
  for (const p of s.picks.slice(S.seenPicks)) {
    S.fresh.add(p.n);
    const c = cardOf(p.cardId);
    note(p.auto && p.side === s.side ? `Clock ran out · $${c.ticker} was drafted for you` : `${youOrName(p.side)} drafted $${c.ticker} · ${arenaRole(c.role).label}`, s.preview.revealMs + 900);
    setTimeout(() => { S.fresh.delete(p.n); }, 1400);
  }
  S.seenPicks = s.picks.length;
  if (S.selected && s.picks.some((p) => p.cardId === S.selected) && s.status === 'drafting') S.selected = null;
  render();
  // the live moment the last pick locks (not a reload of a finished room, not a repeat update): count in to the arena
  if (prev && prev.status !== 'complete' && s.status === 'complete') armAutoEnter();
}

function render() {
  const s = S.s; if (!s) return;
  if (s.status === 'complete' && !S.review) { renderFive(); show('v-five'); return; }
  if ($('#v-draft').hidden) show('v-draft');
  const lobby = s.status === 'lobby';
  $('#lobby').hidden = !lobby || s.side !== 0;
  $('#fo-grid').hidden = lobby; $('#order').hidden = lobby; $('#strip').hidden = lobby;
  if (lobby) $('#invite-url').value = `${location.origin}/r/${s.id}?i=${s.invite}`;
  if (lobby) $('#lobby-ca-note').innerHTML = s.custom?.length ? `Added by CA: ${s.custom.map((c) => `<b>${esc(c.ticker)}</b>`).join(', ')}. Both of you draft from the same board.` : 'Optional. Both of you draft from the same board.';
  if (lobby && !$('#ca-sheet').hidden && setup.where === 'lobby') paintSetupList();
  if (lobby && document.activeElement !== $('#lobby-name')) $('#lobby-name').value = ['Host', 'Player'].includes(nameOf(0)) ? '' : nameOf(0);
  if (lobby && s.side !== 0) note('Waiting for the host', 0);
  const back = $('#fo-back');
  back.textContent = s.status === 'complete' ? '← Starting Five' : '← Home';
  back.setAttribute('aria-label', s.status === 'complete' ? 'Back to Starting Five' : 'Back to Home');
  $('#fo-title').textContent = s.status === 'complete' ? 'Draft review' : s.solo ? 'Bag Breach draft' : `Private draft · ${nameOf(0)} vs ${nameOf(1)}`;
  renderOrder(); renderFilter(); renderBoard(); renderDetail(); renderLineups(); renderStrip(); tick();
  if (S.sheetFor) renderSheet();
}

// ---------------- header: order strip, clock, note ----------------
function renderOrder() {
  const s = S.s, o = order();
  $('#order').innerHTML = o.map((side, i) => {
    const p = s.picks[i], c = p && cardOf(p.cardId), cur = s.status === 'drafting' && i === s.picks.length;
    const who = side === s.side ? 'You' : nameOf(side);
    return `<li class="p${side === s.side ? 'me' : 'them'} ${cur ? 'cur' : ''} ${p ? 'done' : ''} ${p && S.fresh.has(p.n) ? 'fresh' : ''}" aria-current="${cur ? 'step' : 'false'}">
      <small>${i + 1}</small>${c ? art(c) : ''}<b>${c ? `$${esc(c.ticker)}` : esc(who)}</b></li>`;
  }).join('');
}
function note(text, ms) { const el = $('#fo-note'); el.textContent = text; el.dataset.kind = 'event'; S.noteUntil = ms ? Date.now() + ms : 0; }
function tick() {
  const s = S.s; if (!s || $('#v-draft').hidden) return;
  const n = now(), clockMs = s.preview?.clockMs ?? 25000;
  let secs = 0, frac = 0, label = '';
  const mine = s.status === 'drafting' && s.onClock === s.side && n >= s.startsAt;
  if (s.status === 'drafting') {
    if (n < s.startsAt) { secs = Math.ceil((s.startsAt - n) / 1000); frac = 1; label = 'to start'; }
    else { const rem = Math.max(0, Math.min(clockMs, s.deadline - n)); secs = Math.ceil(rem / 1000); frac = rem / clockMs; label = s.onClock === s.side ? 'your pick' : `${nameOf(s.onClock)}`; }
  }
  $('#clock-num').textContent = s.status === 'drafting' ? String(secs) : s.status === 'lobby' ? '–' : '✓';
  $('#clock-label').textContent = s.status === 'drafting' ? label : s.status === 'lobby' ? 'waiting' : 'locked';
  $('#clock-bar').style.width = `${frac * 100}%`;
  $('#clock').classList.toggle('low', mine && secs <= 5);
  $('#clock').classList.toggle('mine', mine);
  const k = s.picks.length + 1;
  $('#fo-sub').textContent = s.status === 'lobby' ? 'Waiting for your opponent'
    : s.status === 'drafting' ? `Pick ${Math.min(k, 10)} of 10 · snake order · ${clockMs / 1000} s a pick${s.solo ? '' : ' · private room'}`
      : 'Read-only · picks are final';
  // the status line: events first, then the autopick warning, then whose turn it is
  if (Date.now() > S.noteUntil && s.status === 'drafting') {
    const el = $('#fo-note'); let t = '', kind = '';
    if (n < s.startsAt) t = `Draft opens in ${secs}…`;
    else if (mine) {
      const a = autoPick();
      t = secs <= 8 ? `Auto-pick in ${secs} s: $${a.ticker} (best rank left) unless you draft first` : 'Your pick · choose a coin, then confirm';
      kind = secs <= 8 ? 'warn' : 'mine';
    } else t = `${nameOf(s.onClock)} is picking…`;
    if (el.textContent !== t) el.textContent = t; el.dataset.kind = kind;
  } else if (s.status === 'complete' && Date.now() > S.noteUntil) { $('#fo-note').textContent = 'Draft complete. Picks are final.'; $('#fo-note').dataset.kind = ''; }
  // the autopick candidate is marked on the board while your clock is low
  const a = mine && secs <= 8 ? autoPick()?.id : null;
  for (const el of document.querySelectorAll('.card[data-id]')) el.classList.toggle('auto', el.dataset.id === a);
  $('#board').classList.toggle('waiting', !mine);
  syncPickButtons();
}
setInterval(tick, 200);

// ---------------- board ----------------
function renderFilter() {
  const el = $('#filter'); if (el.childElementCount) { for (const b of el.querySelectorAll('[data-f]')) b.setAttribute('aria-pressed', String(b.dataset.f === S.filter)); for (const b of el.querySelectorAll('[data-t]')) b.setAttribute('aria-pressed', String(b.dataset.t === S.tier)); return; }
  el.innerHTML = ['All', ...ROLE_KEYS].map((f) => `<button type="button" class="chip-btn" data-f="${f}" aria-pressed="${f === S.filter}">${f}</button>`).join('')
    + `<span class="filter-gap" aria-hidden="true"></span>` + ['All', ...TIER_ORDER].map((t) => `<button type="button" class="chip-btn tierf" data-t="${t}" aria-pressed="${t === S.tier}">${t === 'All' ? 'All tiers' : `<i class="tier-dot ${t}"></i>${TIERS[t].name}`}</button>`).join('');
}
$('#filter').addEventListener('click', (e) => { const b = e.target.closest('[data-f],[data-t]'); if (!b) return; if (b.dataset.f) S.filter = b.dataset.f; else S.tier = b.dataset.t; renderFilter(); renderBoard(); });
$('#q').addEventListener('input', (e) => { S.q = e.target.value.trim().toLowerCase(); renderBoard(); });

function renderBoard() {
  const s = S.s, board = $('#board');
  if (!s.pool) { board.innerHTML = `<p class="muted">The board appears when the draft starts.</p>`; $('#pool-meta').textContent = ''; return; }
  const taken = new Map(s.picks.map((p) => [p.cardId, p]));
  const locked = s.status === 'complete';
  const shown = s.pool.cards.filter((c) => (S.filter === 'All' || arenaRole(c.role).key === S.filter) && (S.tier === 'All' || c.tier === S.tier)
    && (!S.q || c.ticker.toLowerCase().includes(S.q.replace(/^\$/, '')) || c.name.toLowerCase().includes(S.q)));
  board.classList.toggle('locked', locked);
  board.innerHTML = shown.length ? shown.map((c) => {
    const p = taken.get(c.id), r = arenaRole(c.role);
    const st = p ? (p.side === s.side ? 'mine' : 'theirs') : '', t = tierOf(c), capped = !p && !locked && !tierOk(c);
    return `<button type="button" class="card t-${t.id} ${p ? `taken ${st}` : ''} ${capped ? 'capped' : ''} ${S.selected === c.id ? 'sel' : ''}" data-id="${esc(c.id)}" aria-pressed="${S.selected === c.id}"
      aria-label="$${esc(c.ticker)}, ${r.label}, ${t.name}${p ? `, drafted by ${youOrName(p.side)} pick ${p.n}` : ''}${capped ? `, you already hold ${TOP_TIER_LIMIT} Red Sweeps` : ''}">
      ${art(c)}
      <span class="card-main"><b>$${esc(c.ticker)}</b></span>
      <span class="card-chips">${roleChip(c.role)}${tierChip(c)}</span>
      <span class="card-trait">${esc(r.short)} · <span class="card-atk">${esc(t.short)}</span></span><span class="card-job"><b>In match</b> ${esc(r.job)}</span>
      <span class="card-mkt">${c.source === 'custom-ca' ? '<span class="ca-badge">Added by CA</span> ' : ''}${c.stats?.cap ? `cap ${esc(c.stats.cap)}` : 'cap unknown'}</span>
      ${p ? `<span class="stamp">${esc(youOrName(p.side))} · #${p.n}${p.auto ? ' auto' : ''}</span>` : ''}
    </button>`;
  }).join('') : `<p class="muted empty">No coins match. <button type="button" class="linkish" id="clear-q">Clear search</button></p>`;
  $('#clear-q')?.addEventListener('click', () => { S.q = ''; S.filter = 'All'; $('#q').value = ''; renderFilter(); renderBoard(); });
  const p = s.pool;
  $('#pool-meta').textContent = (p.custom?.length ? `Added by CA for this room: ${p.custom.map((c) => `${c.ticker}`).join(', ')}. ` : '') + (p.mode === 'live' ? `Live Pump.fun board · caps from ${stamp(p.updatedAt)}, held for this room. Cap rank sets the tier: top 4 Red Sweep, next 6 Flush, last 6 Wick. A five holds at most ${TOP_TIER_LIMIT} Red Sweeps.`
    : p.mode === 'frozen' ? `Saved Pump.fun board from ${stamp(p.pricesTo)} (the live board is unavailable, so these caps are not current). Cap rank sets the tier. A five holds at most ${TOP_TIER_LIMIT} Red Sweeps.`
    : `Sample board · fixture coins. A five holds at most ${TOP_TIER_LIMIT} Red Sweeps.`);
}
$('#board').addEventListener('click', (e) => {
  const card = e.target.closest('.card[data-id]'); if (!card) return;
  select(card.dataset.id);
  if (phone.matches) openSheet(card.dataset.id);
});
$('#board').addEventListener('dblclick', (e) => { const card = e.target.closest('.card[data-id]'); if (card && !phone.matches) draftCoin(card.dataset.id); });
function select(id) {
  S.selected = id;
  for (const el of document.querySelectorAll('.card[data-id]')) { const on = el.dataset.id === id; el.classList.toggle('sel', on); el.setAttribute('aria-pressed', String(on)); }
  renderDetail();
}

// ---------------- selected coin (panel on desktop, bottom sheet on phones) ----------------
function detailHtml(c) {
  const r = arenaRole(c.role), s = S.s, p = s.picks.find((x) => x.cardId === c.id);
  const st = c.stats ?? {};
  return `<div class="dt-head">${art(c, 'big')}<div><p class="kicker">${p ? `${esc(youOrName(p.side))} · pick #${p.n}` : 'On the board'}</p><h3>$${esc(c.ticker)}</h3><p class="muted">${esc(c.name)}</p></div></div>
    <p class="dt-role">${roleChip(c.role)} <span>${esc(r.trait)}</span></p><p class="dt-job"><b>In match</b> ${esc(r.job)}</p>
    ${bars(c.role)}
    <div class="dt-tier t-${tierOf(c).id}"><p>${tierChip(c)} <b>${esc(tierOf(c).label)}</b></p><p>${esc(tierOf(c).preview)}</p><p class="tradeoff"><b>Tradeoff</b> ${esc(tierOf(c).tradeoff)}</p></div>
    <dl class="dt-mkt">${st.cap ? `<div><dt>Cap</dt><dd>${esc(st.cap)}</dd></div>` : '<div><dt>Cap</dt><dd>Unknown</dd></div>'}${st.price ? `<div><dt>Price</dt><dd>${esc(st.price)}</dd></div>` : ''}${st.liquidity ? `<div><dt>Liquidity</dt><dd>${esc(st.liquidity)}</dd></div>` : ''}${st.change ? `<div><dt>24h</dt><dd>${esc(st.change)}</dd></div>` : ''}</dl>
    ${c.source === 'custom-ca' ? `<p class="dt-note ca-note"><span class="ca-badge">Added by CA</span> Mint <span class="mono">${esc(c.live?.mint ?? '')}</span>. ${c.stats?.cap ? 'Cap from DEX Screener.' : 'Cap unknown, so it plays as Wick.'} Only in this room.</p>` : ''}
    <p class="dt-note">${c.live ? `Quoted ${esc(stamp(c.live.quotedAt))}, held for this room. ` : ''}Cap sets the tier only; the role sets speed, health and range.${c.live?.links?.dexscreener ?? c.live?.links?.dex ? ` <a href="${esc(c.live.links.dexscreener ?? c.live.links.dex)}" target="_blank" rel="noopener noreferrer">Chart</a>` : ''}</p>`;
}
function pickState(id) {
  const s = S.s, c = cardOf(id);
  if (!c) return { ok: false, label: 'Choose a coin' };
  const p = s.picks.find((x) => x.cardId === id);
  if (p) return { ok: false, label: `Drafted by ${youOrName(p.side)}` };
  if (s.status === 'complete') return { ok: false, label: 'Draft is locked' };
  if (s.status !== 'drafting') return { ok: false, label: 'Draft not started' };
  if (now() < s.startsAt) return { ok: false, label: 'Draft opens in a moment' };
  if (s.onClock !== s.side) return { ok: false, label: `${nameOf(s.onClock)} is picking` };
  if (!tierOk(c)) return { ok: false, label: `You hold ${TOP_TIER_LIMIT} Red Sweeps · pick Flush or Wick` };
  if (S.picking) return { ok: false, label: 'Drafting…' };
  return { ok: true, label: `Draft $${c.ticker}` };
}
function renderDetail() {
  const el = $('#detail'), s = S.s;
  const id = S.selected;
  if (!id) {
    el.innerHTML = `<p class="kicker">Selected coin</p><p class="muted">${s.status === 'complete' ? 'Pick any coin to review it.' : 'Select a coin to see its role and confirm the pick. Double-click drafts it straight away.'}</p>`;
    return;
  }
  el.innerHTML = `${detailHtml(cardOf(id))}<button class="btn primary wide" type="button" id="detail-pick"></button>`;
  $('#detail-pick').onclick = () => draftCoin(id);
  syncPickButtons();
}
function openSheet(id) { S.sheetFor = id; renderSheet(); openDialog($('#sheet')); }
function renderSheet() { const c = cardOf(S.sheetFor); if (c) $('#sheet-body').innerHTML = detailHtml(c); syncPickButtons(); }
$('#sheet-pick').onclick = () => draftCoin(S.sheetFor);
function syncPickButtons() {
  for (const [btn, id] of [[$('#detail-pick'), S.selected], [$('#sheet-pick'), S.sheetFor]]) {
    if (!btn || !id) continue;
    const st = pickState(id); btn.disabled = !st.ok; btn.textContent = st.label;
    btn.hidden = S.s.status === 'complete';
  }
}
async function draftCoin(id) {
  const s = S.s;
  if (!id || !pickState(id).ok) return;
  S.picking = true; syncPickButtons();
  try {
    const next = await api(`/${S.roomId}/pick`, { token: S.token, cardId: id, pickNo: s.picks.length + 1 });
    closeDialog($('#sheet')); S.selected = null;
    if (next.version > S.s.version) onState(next);
  } catch (e) {
    toast(e.code === 'stale_pick' || e.code === 'not_your_turn' ? 'That pick already happened. The board is up to date.' : e.message);
    try { onState(await api(`/${S.roomId}/state?${new URLSearchParams({ token: S.token })}`)); } catch { /* the stream catches up */ }
  } finally { S.picking = false; syncPickButtons(); }
}

// ---------------- lineups ----------------
function slotsFor(side) {
  const o = order(); return o.map((x, i) => (x === side ? i + 1 : null)).filter(Boolean);
}
function lineupHtml(side, compact = false) {
  const s = S.s, mine = s.picks.filter((p) => p.side === side), nums = slotsFor(side);
  const slots = nums.map((n, i) => {
    const p = mine[i]; const c = p && cardOf(p.cardId);
    if (!c) return `<li class="slot empty ${s.status === 'drafting' && s.picks.length + 1 === n ? 'next' : ''}"><small>Pick ${n}</small></li>`;
    return `<li class="slot ${S.fresh.has(p.n) ? 'fresh' : ''}">${art(c)}<b>$${esc(c.ticker)}</b>${compact ? `<i class="tier-dot ${tierOf(c).id}" title="${tierOf(c).name}"></i>` : `${roleChip(c.role)}${tierChip(c)}`}</li>`;
  }).join('');
  const roles = mine.map((p) => arenaRole(cardOf(p.cardId).role).key);
  const missing = ROLE_KEYS.filter((k) => !roles.includes(k));
  const tiers = mine.map((p) => tierOf(cardOf(p.cardId)).name);
  const mix = compact ? '' : `<p class="mix">${tiers.length ? `${TIER_ORDER.map((t) => [TIERS[t].name, tiers.filter((x) => x === TIERS[t].name).length]).filter(([, n]) => n).map(([n, k]) => `${k} ${n}`).join(' · ')}<br>` : ''}${roles.length ? `${ROLE_KEYS.filter((k) => roles.includes(k)).map((k) => `${k}${roles.filter((r) => r === k).length > 1 ? ` ×${roles.filter((r) => r === k).length}` : ''}`).join(' · ')}` : 'No picks yet'}${missing.length && roles.length < 5 ? ` <span class="muted">· open: ${missing.join(', ')}</span>` : ''}</p>`;
  return `<h3>${side === s.side ? 'Your five' : `${esc(nameOf(side))}'s five`} <small>${mine.length}/5</small></h3><ol class="slots">${slots}</ol>${mix}`;
}
function renderLineups() { const s = S.s; $('#lineup0').innerHTML = lineupHtml(s.side); $('#lineup1').innerHTML = lineupHtml(1 - s.side); $('#lineup0').className = 'fo-lineup me'; $('#lineup1').className = 'fo-lineup them'; }
function renderStrip() {
  const s = S.s;
  const cur = s.status === 'drafting' ? `<div class="strip-cur"><small>Pick ${s.picks.length + 1}</small><b>${s.onClock === s.side ? 'You' : esc(nameOf(s.onClock))}</b></div>` : `<div class="strip-cur"><small>Draft</small><b>Locked</b></div>`;
  $('#strip').innerHTML = `${cur}${lineupHtml(s.side, true).replace(/<h3>.*?<\/h3>/, '')}`;
}

// ---------------- Back ----------------
$('#fo-back').onclick = () => {
  const s = S.s;
  if (s?.status === 'complete') { S.review = false; render(); return; }
  if (s?.status === 'drafting') { openDialog($('#leave-draft')); return; }
  location.href = '/';
};
$('#f-name').onsubmit = async (ev) => {
  ev.preventDefault();
  try { onState(await api(`/${S.roomId}/name`, { token: S.token, name: $('#lobby-name').value })); toast('Name saved'); } catch (e) { toast(e.message); }
};
$('#copy-invite').onclick = async () => {
  const i = $('#invite-url');
  try { await navigator.clipboard.writeText(i.value); } catch { i.select(); document.execCommand('copy'); }
  toast('Invite copied');
};

// ---------------- Starting Five ----------------
function fiveHtml(side) {
  const s = S.s; const cards = s.lineups[side];
  return `<section class="five-team ${side === s.side ? 'me' : 'them'}"><h2>${side === s.side ? 'Your Starting Five' : `${esc(nameOf(side))}'s Starting Five`}</h2>
    <ol>${cards.map((c) => { const r = arenaRole(c.role), t = tierOf(c); return `<li>${art(c)}<div><b>${esc(c.ticker)}${c.source === 'custom-ca' ? ' <span class="ca-badge">CA</span>' : ''}</b><span class="card-chips">${roleChip(c.role)}${tierChip(c)}</span><small>${esc(r.short)} · ${esc(t.short)}</small><small class="job"><b>In match</b> ${esc(r.job)}</small><small class="tradeoff">${esc(t.tradeoff)}</small><small class="muted">cap ${esc(c.stats?.cap ?? 'unknown')} · pick #${c.pickNo}</small></div></li>`; }).join('')}</ol></section>`;
}
function renderFive() {
  const s = S.s;
  $('#five-teams').innerHTML = fiveHtml(s.side) + fiveHtml(1 - s.side);
  const counts = (side) => s.lineups[side].map((c) => arenaRole(c.role).key);
  const mine = counts(s.side), theirs = counts(1 - s.side);
  $('#role-grid').innerHTML = ROLE_KEYS.map((k) => {
    const r = ARENA_ROLES[k]; const a = mine.filter((x) => x === k).length, b = theirs.filter((x) => x === k).length;
    const sample = Object.entries({ Caller: 'Runner', Threat: 'Entry', Bruiser: 'Brawler', Anchor: 'Anchor', Striker: 'Marksman' }).find(([, v]) => v === k)[0];
    return `<article class="role-card"><h3>${roleChip(sample)}</h3><p class="dt-job"><b>In match</b> ${esc(r.job)}</p><p>${esc(r.trait)}</p>${bars(sample)}<p class="have">Yours: ${a} · Theirs: ${b}</p></article>`;
  }).join('');
  $('#five-sub').textContent = s.solo ? `You vs ${nameOf(1 - s.side)} · both lineups locked` : `${nameOf(0)} vs ${nameOf(1)} · both lineups locked`;
  $('#enter').textContent = S.auto && !S.auto.waiting ? 'Play now' : s.solo ? 'Enter Bag Breach' : 'Practice Bag Breach';
  $('#five-note').textContent = s.solo ? 'You attack first. Sides swap after round 1 with the same lineups.'
    : `You drafted together. The arena is solo practice: your five against Bot 1 playing ${nameOf(1 - s.side)}'s five. Nothing is shared or scored.`;
}
// After the final pick: both Starting Fives for a few seconds, then the arena, with no click needed. It arms once per
// room per tab (sessionStorage), so a reload, a return from the arena or opening history never counts in again; Stay,
// Back, Review, Home or leaving the page cancels it. A hidden tab waits and counts in again when it comes back.
const AUTO_ENTER_MS = 3000;
const autoKey = () => `dn:auto:${S.roomId}`;
function enterArena() { cancelAutoEnter(); location.assign(`/breach.html?room=${encodeURIComponent(S.roomId)}`); }
function armAutoEnter() {
  if (S.auto || S.s?.status !== 'complete' || $('#v-five').hidden) return;
  try { if (sessionStorage.getItem(autoKey())) return; sessionStorage.setItem(autoKey(), String(Date.now())); } catch {}
  runAutoEnter();
}
function runAutoEnter() {
  const ends = Date.now() + AUTO_ENTER_MS, el = $('#five-auto'), bar = $('#five-auto-bar');
  el.hidden = false; $('#enter').textContent = 'Play now';
  const step = () => {
    const left = ends - Date.now();
    if (left <= 0) {
      if (document.hidden) { stopAutoTimers(); S.auto = { waiting: true }; $('#five-auto-text').textContent = 'Entering Bag Breach when you come back'; return; }
      return enterArena();
    }
    $('#five-auto-text').textContent = `Entering Bag Breach in ${Math.ceil(left / 1000)}`;
    bar.style.width = `${Math.min(100, (1 - left / AUTO_ENTER_MS) * 100)}%`;
  };
  stopAutoTimers(); S.auto = { iv: setInterval(step, 100) }; step();
}
function stopAutoTimers() { if (S.auto?.iv) clearInterval(S.auto.iv); }
function cancelAutoEnter() {
  if (!S.auto) return; stopAutoTimers(); S.auto = null;
  $('#five-auto').hidden = true; $('#five-auto-bar').style.width = '0';
  if (S.s) $('#enter').textContent = S.s.solo ? 'Enter Bag Breach' : 'Practice Bag Breach';
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.auto?.waiting && !$('#v-five').hidden) runAutoEnter(); });
addEventListener('pagehide', cancelAutoEnter);
addEventListener('pageshow', (ev) => { if (ev.persisted) cancelAutoEnter(); });
$('#five-stay').onclick = () => { cancelAutoEnter(); toast('Staying on Starting Five. Enter when you are ready.'); };
$('#five-back').onclick = () => { cancelAutoEnter(); S.review = true; render(); };
$('#five-review').onclick = () => { cancelAutoEnter(); S.review = true; render(); };
$('#v-five a[href="/"]').addEventListener('click', cancelAutoEnter);
$('#enter').onclick = enterArena;

window.__dn = S; // read-only QA hook
boot();
