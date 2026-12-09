// The 24-hour Bag Breach challenge: the 2.5 SOL prize schedule (always shown), countdown, start or resume a scored
// run, standings, my rank and the winner's address form. Entry stays closed until the organizer schedules the event and
// approves the funded pool. The server owns every number here (it replays each run); this page only shows it.
import { SCORING, RANKING_TEXT, RULE_LINES, PAYOUT_RULE, PRIZES_TEXT, RULES_VERSION, placeName, statusPill as pillText } from '/contest-rules.js';
import { arenaRole } from '/roles.js';
import { TIERS } from '/tiers.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const KEY = 'dn:contest';
let me = null; try { me = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch {}
let view = null, skew = 0;

const STATUS = {
  unscheduled: 'Not scheduled yet', upcoming: 'Opens soon', live: 'Live', closing: 'Closing: last runs finishing', frozen: 'Frozen for review', confirmed: 'Winners confirmed',
};
const PAY = { awaiting_wallet: 'Waiting for address', wallet_submitted: 'Address received, organizer checking', ready: 'Address confirmed, payout pending', approved: 'Approved, payout queued', sending: 'Sending on chain', failed: 'Payout delayed, organizer checking', sent: 'Sent' };
// automatic payouts move approved -> sending -> sent; on the step list they stand in for the payout-pending step
const STEP_OF = { approved: 'ready', sending: 'ready', failed: 'ready' };

async function api(path, body) {
  const r = await fetch(`/api/contest${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.message || 'Something went wrong.'); e.code = j.error; throw e; }
  return j;
}
const art = (c) => (c.art ? `<img class="art" src="${esc(c.art)}" alt="" loading="lazy">` : `<span class="art glyph" style="--c1:${esc(c.colors?.[0])};--c2:${esc(c.colors?.[1])}" aria-hidden="true">${esc(c.glyph ?? '')}</span>`);
const hms = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 3600)}h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}m ${String(s % 60).padStart(2, '0')}s`; };
const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

async function load() {
  view = await api(me?.token ? `?${new URLSearchParams({ token: me.token })}` : '');
  skew = view.serverNow - Date.now();
  if (me?.token && !view.me) { me = null; localStorage.removeItem(KEY); }
  paint();
}

function paint() {
  const v = view;
  // before an event is scheduled there are no standings, and the seed and lineups shown would change: show the rules only
  const unscheduled = v.status === 'unscheduled'; document.querySelector('.lb-board').hidden = document.querySelector('.lb-lineups').hidden = unscheduled;
  // the SOL schedule is always on the page (static in the HTML, refreshed from the server here); the status says
  // whether entry is open. A preview server shows the same schedule but pays nothing.
  $('#status-pill').textContent = pillText(v);
  // the payout rule follows how this server pays: by hand, or sent automatically after organizer approval
  $('#rule-lines').innerHTML = [...RULE_LINES.slice(0, -1), PAYOUT_RULE[v.payouts] ?? PAYOUT_RULE.manual].map((l) => `<li>${esc(l)}</li>`).join('');
  $('#prizes').innerHTML = `<p>${esc(PRIZES_TEXT[v.payouts] ?? PRIZES_TEXT.manual)}</p>`;
  const paid = v.prizes.list.length;
  if (v.prizes.rows) $('#paylist tbody').innerHTML = v.prizes.rows.map((r) => `<tr><th scope="row">${esc(r.place)}</th><td>${esc(r.prize)}</td></tr>`).join('');
  $('#pay-title').textContent = `Prize pool: ${v.prizes.pool}`;
  if (v.preview) $('#pay-note').textContent = 'Test server: this is the real schedule, but nothing is paid here. Standings and payouts on this server are test data.';
  // board
  $('#board-state').textContent = `${STATUS[v.status] ?? v.status} · ${v.entrants} entrant${v.entrants === 1 ? '' : 's'}`;
  $('#board').innerHTML = v.board.map((r) => `<tr class="${r.me ? 'me' : ''}${r.rank <= paid && r.wins > 0 ? ' top' : ''}"><td>${r.rank}</td><th scope="row">${esc(r.name)}${r.me ? ' <span class="lb-you">you</span>' : ''}${r.flagged ? ' <span class="lb-flag" title="A run is waiting for organizer review">review</span>' : ''}</th><td>${r.wins}</td><td>${r.points}</td><td>${r.best}</td><td>${r.used}/${v.attempts}</td></tr>`).join('');
  $('#board-empty').hidden = v.board.length > 0;
  // me
  const open = v.status === 'live';
  $('#f-join').hidden = !!v.me || !open;
  const body = $('#me-body'); body.hidden = !v.me && open;
  if (v.me) {
    const m = v.me, top = m.rank && m.rank <= paid && m.wins > 0;
    body.innerHTML = `<div class="lb-mecard">
        <div><small>${v.status === 'confirmed' ? 'Final rank' : v.frozenAt ? 'Frozen rank' : 'Provisional rank'}</small><b>${m.rank ? `#${m.rank}` : '–'}</b><span>${m.rank ? `of ${v.entrants}` : "after your first scored run"}</span></div>
        <div><small>Wins</small><b>${m.wins}</b></div><div><small>Points</small><b>${m.points}</b></div><div><small>Scored runs left</small><b>${m.left}</b><span>of ${v.attempts}</span></div>
      </div>
      <p class="lb-placing">${top ? `Top ${paid} right now: <b>#${m.rank}</b>.` : m.wins ? `Outside the top ${paid} right now.` : 'Win a run to get on the board.'}</p>
      <div class="lb-actions">
        ${open && m.open ? `<a class="btn primary big" href="/breach.html?run=${encodeURIComponent(m.open)}">Resume scored run</a>` : ''}
        ${open && !m.open && m.left > 0 ? `<button class="btn primary big" type="button" id="start-run">Play a scored match vs. Bot 1</button><span class="muted">Run ${m.used + 1} of ${v.attempts}</span>` : ''}
        ${open && !m.open && !m.left ? '<p class="muted">All your scored runs are used. Your best results stay on the board.</p>' : ''}
        <a class="btn" href="/">Practice draft</a>
      </div>
      ${open ? '<p class="muted lb-warn">A scored run counts as soon as it starts. Leaving or letting it expire (30 minutes) scores it as a loss.</p>' : ''}
      ${m.runs.length ? `<details class="lb-runs"><summary>Your runs</summary><ol>${m.runs.map((r) => `<li>Run ${r.n}: <b>${esc(runText(r))}</b>${r.closedAt ? ` · ${esc(when(r.closedAt))}` : ''}</li>`).join('')}</ol></details>` : ''}
      ${payoutBox(m.payout)}
      <p class="muted lb-name">Playing as <b>${esc(m.name)}</b>. <button type="button" class="linkish" id="rename">Change name</button></p>`;
  } else if (!open) body.innerHTML = `<p class="muted">${v.status === 'unscheduled' ? '<b>Entry is closed.</b> The first 24-hour challenge is not scheduled yet: the start time is announced here first. The prizes and rules on this page are the ones it will use. Practice any time from Play.' : v.status === 'upcoming' ? 'Entry opens when the challenge starts.' : 'Entry is closed. The standings are frozen.'}</p>`, body.hidden = false;
  // winners (after confirmation), each sent payout with its transaction signature
  if (v.winners) {
    $('#board-state').innerHTML += ` · <span class="lb-winners">Final: ${v.winners.map((w) => `${placeName(w.place)} ${esc(w.name)} (${esc(w.sol ?? '')}, ${esc(PAY[w.status] ?? w.status)}${w.tx ? ` <a class="mono" href="https://solscan.io/tx/${encodeURIComponent(w.tx)}${v.explorer ?? ''}" rel="noopener" target="_blank">${esc(w.tx.slice(0, 8))}…</a>` : ''}${w.test ? ', test' : ''})`).join(' · ')}</span>`;
  }
  // challenge
  $('#seed-line').innerHTML = `Seed <span class="mono">${esc(v.seed)}</span> · round 1 you attack, round 2 you defend, a split plays one short deciding round.`;
  $('#fives').innerHTML = v.lineups.map((five, k) => `<div class="lb-five"><h3>${k ? 'Bot 1' : 'Your five'}</h3><ul>${five.map((c) => { const t = TIERS[c.tier]; return `<li>${art(c)}<b>$${esc(c.ticker)}</b><small>${esc(arenaRole(c.role).label)}${t ? ` · ${esc(t.name)}` : ''}</small></li>`; }).join('')}</ul></div>`).join('');
  tick();
}
function runText(r) {
  return { open: 'in progress', scored: `${r.win ? 'Win' : 'Loss'}, ${r.points} pts`, flagged: `${r.win ? 'Win' : 'Loss'}, ${r.points} pts, under review`, void: 'not counted', expired: 'expired, scored as a loss', forfeit: 'left, scored as a loss' }[r.state] ?? r.state;
}
function payoutBox(p) {
  if (!p) return '';
  const steps = ['awaiting_wallet', 'wallet_submitted', 'ready', 'sent'], at = steps.indexOf(STEP_OF[p.status] ?? p.status);
  return `<section class="lb-payout" aria-label="Your prize">
    <h3>You placed ${placeName(p.place)}${p.test ? ' <span class="mock">test data</span>' : ''}</h3>
    <p>Prize: <b>${esc(p.sol ?? '')}</b>${p.tx ? ` · sent, signature <span class="mono">${esc(p.tx.slice(0, 8))}…</span>` : ''}</p>
    <ol class="lb-steps">${steps.map((s, k) => `<li class="${k < at ? 'done' : k === at ? 'now' : ''}">${esc(k === at && STEP_OF[p.status] ? PAY[p.status] : PAY[s])}</li>`).join('')}</ol>
    ${p.status !== 'sent' && !STEP_OF[p.status] ? `<form id="f-wallet" class="lb-row"><label class="sr" for="wallet">Solana address</label><input id="wallet" class="mono" placeholder="Your Solana public address" value="${esc(p.wallet ?? '')}" spellcheck="false" maxlength="64" required><button class="btn primary" type="submit">${p.wallet ? 'Update address' : 'Send address'}</button></form>
      <p class="muted">Paste only your public address. Nobody from Bag Breach will ask you to sign, connect or approve anything.</p>` : ''}
  </section>`;
}

function tick() {
  if (!view) return;
  const now = Date.now() + skew, v = view;
  const label = $('#clock-label'), time = $('#clock-time'), sub = $('#clock-sub'), clock = $('#clock');
  clock.dataset.state = v.status;
  if (v.status === 'unscheduled') { label.textContent = 'Next challenge'; time.textContent = 'Not scheduled'; sub.textContent = 'The start time is announced here first'; }
  else if (v.status === 'upcoming') { label.textContent = 'Opens in'; time.textContent = hms(v.startsAt - now); sub.textContent = when(v.startsAt); }
  else if (v.status === 'live') { label.textContent = 'Time left'; time.textContent = hms(v.endsAt - now); sub.textContent = `Cutoff ${when(v.endsAt)}`; }
  else { label.textContent = v.status === 'confirmed' ? 'Final' : 'Closed'; time.textContent = STATUS[v.status]; sub.textContent = `Cutoff ${when(v.endsAt)}${v.closeoutSimulated ? ' (simulated closeout)' : ''}`; }
  if (v.status === 'live' && now >= v.endsAt) load().catch(() => {});
}

// static rules
$('#rule-lines').innerHTML = RULE_LINES.map((l) => `<li>${esc(l)}</li>`).join('');
$('#scoring').innerHTML = [
  `${SCORING.roundWin} for each round your squad wins`, `${SCORING.plant} for a plant when you attack`, `${SCORING.defuse} for a defuse when you defend`,
  `${SCORING.takedown} for each Bot 1 coin your squad takes out`, `${SCORING.clockPerSecond} for each whole second left on the clock in a round you win`,
  'A run is a win when you take the match (two rounds, or the deciding round after a split)',
].map((l) => `<li>${esc(l)}</li>`).join('');
$('#ranking').innerHTML = RANKING_TEXT.map((l) => `<li>${esc(l)}</li>`).join('');
$('#rules-version').textContent = `Rules version ${RULES_VERSION}. The server replays every run from its inputs and scores the replay; the page never sets your score.`;

// actions
$('#f-join').addEventListener('submit', async (e) => {
  e.preventDefault(); const msg = $('#me-msg'); msg.textContent = '';
  try { const j = await api('/enter', { name: $('#join-name').value.trim() }); me = { token: j.token }; localStorage.setItem(KEY, JSON.stringify(me)); view = j.view; paint(); }
  catch (err) { msg.textContent = err.message; }
});
document.addEventListener('click', async (e) => {
  const msg = $('#me-msg');
  if (e.target.id === 'start-run') {
    e.target.disabled = true; msg.textContent = '';
    try { const r = await api('/runs', { token: me.token }); location.href = `/breach.html?run=${encodeURIComponent(r.runId)}`; }
    catch (err) { msg.textContent = err.message; e.target.disabled = false; }
  }
  if (e.target.id === 'rename') {
    const name = prompt('Name on the board', view.me?.name ?? ''); if (!name) return;
    try { view = await api('/name', { token: me.token, name }); paint(); } catch (err) { msg.textContent = err.message; }
  }
});
document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'f-wallet') return;
  e.preventDefault(); const msg = $('#me-msg');
  try { view = await api('/wallet', { token: me.token, address: $('#wallet').value.trim() }); paint(); msg.textContent = 'Address saved. The organizer checks it before sending.'; }
  catch (err) { msg.textContent = err.message; }
});

setInterval(tick, 1000);
setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 20_000);
load().catch((e) => { $('#me-msg').textContent = e.message || 'The leaderboard is not available.'; });
