// Organizer review for the 24-hour challenge: frozen standings, flagged runs, disqualifications, winner confirmation
// and the payout ledger. Every action is a server call guarded by the organizer key; this page holds no state.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
let key = sessionStorage.getItem('dn:admin-key') || '', v = null;
const PAY = { awaiting_wallet: 'Waiting for address', wallet_submitted: 'Address received', ready: 'Confirmed, ready to send', sent: 'Sent' };
const when = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '–');

// test values only: random base58 strings of the right length, clearly labelled as test data in the ledger
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b) break; s = '1' + s; } return s;
}
const testValue = (len) => { const a = crypto.getRandomValues(new Uint8Array(len)); a[0] |= 1; return b58(a); };

async function call(path = '', body) {
  const r = await fetch(`/api/contest/admin${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-admin-key': key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  return j;
}
const msg = (t, ok) => { const m = $('#msg'); m.textContent = t || ''; m.style.color = ok ? 'var(--p0)' : ''; };

async function open() {
  try { v = await call(); sessionStorage.setItem('dn:admin-key', key); $('#ad').hidden = false; msg(''); paint(); }
  catch (e) { $('#ad').hidden = true; msg(e.message); }
}

function paint() {
  const frozen = !!v.frozenAt, confirmed = !!v.review.confirmedAt;
  $('#ad-sim').innerHTML = `<b>Server-replayed results.</b> Every scored run is replayed from its inputs on the server; the browser's own read is only compared. Prize schedule ${esc(v.prizes.pool)} (${v.prizes.list.map((p) => esc(p.sol)).join(' · ')}) is shown to players and ${v.prizes.approved ? '<b>approved</b>: ledger rows are real payouts' : '<b>not approved</b> on this server: entry stays closed and every ledger row is a test'}. ${v.preview ? 'This is a preview server: test entrants and test payouts only.' : ''}`;
  $('#st-line').textContent = `${v.status} · ${v.entrants} entrants · cutoff ${when(v.endsAt)}${v.closeoutSimulated ? ' (simulated)' : ''}${frozen ? ` · frozen ${when(v.frozenAt)}` : ''}${confirmed ? ` · winners confirmed ${when(v.review.confirmedAt)}` : ''}`;
  $('#preview-tools').hidden = !v.preview;
  $('[data-act="closeout"]').disabled = frozen;
  const openFlags = v.runs.filter((r) => r.state === 'flagged' && !r.review?.excluded).length;
  $('#confirm').disabled = !frozen || confirmed || openFlags > 0;
  $('#confirm').title = !frozen ? 'Standings must be frozen first' : openFlags ? `${openFlags} flagged run(s) to review first` : '';
  $('#board-note').textContent = frozen ? 'frozen at the cutoff; review decisions re-rank the same runs' : 'live, provisional';
  $('#board').innerHTML = v.board.map((r) => `<tr class="${r.rank <= v.prizes.list.length && r.wins > 0 ? 'top' : ''}"><td>${r.rank}</td><th scope="row">${esc(r.name)}</th><td>${r.wins}</td><td>${r.points}</td><td>${r.best}</td><td>${r.used}</td>
    <td>${r.flagged ? '<span class="lb-flag">flagged run</span> ' : ''}${confirmed ? '' : `<button class="chip-btn" data-dq="${esc(r.id)}">Disqualify</button>`}</td></tr>`).join('')
    + v.disqualified.map((d) => `<tr><td>–</td><th scope="row">${esc(d.name)}</th><td colspan="4" class="ad-flags">Disqualified: ${esc(d.reason)}</td><td>${confirmed ? '' : `<button class="chip-btn" data-reinstate="${esc(d.id)}">Reinstate</button>`}</td></tr>`).join('');
  const all = $('#show-all').checked, runs = v.runs.filter((r) => all || r.state === 'flagged' || r.review);
  $('#runs-note').textContent = `${openFlags} open flag${openFlags === 1 ? '' : 's'} · ${v.runs.length} runs in all`;
  $('#runs').innerHTML = runs.length ? runs.map((r) => `<tr><td class="mono">${esc(r.id)}</td><td>${esc(r.name)} · run ${r.n}</td><td><span class="ad-state ${esc(r.state)}">${esc(r.state)}</span>${r.review?.excluded ? ' excluded' : ''}</td><td>${r.win ? 'Win' : '–'}</td><td>${r.points}</td>
    <td class="ad-flags">${r.verified ? `<span class="ad-ok">replayed · ${Math.round((r.steps ?? 0) / 60)} s</span> ` : ''}${esc([...r.flags, ...r.errors, r.review?.reason].filter(Boolean).join(' · ')) || (r.verified ? '' : '–')}</td>
    <td>${confirmed ? '' : r.state === 'flagged' && !r.review?.excluded ? `<button class="chip-btn" data-clear="${esc(r.id)}">Clear (counts)</button> <button class="chip-btn" data-exclude="${esc(r.id)}">Exclude</button>` : r.state === 'scored' ? `<button class="chip-btn" data-flag="${esc(r.id)}">Flag</button>` : r.review?.excluded ? `<button class="chip-btn" data-clear="${esc(r.id)}">Restore</button>` : ''}</td></tr>`).join('')
    : '<tr><td colspan="7" class="muted">Nothing to review.</td></tr>';
  $('#ledger-note').textContent = confirmed ? (v.payouts.some((p) => p.test) ? 'test rows: nothing here is a real payout' : '') : 'opens when winners are confirmed';
  $('#ledger').innerHTML = v.payouts.length ? v.payouts.map((p) => {
    return `<tr><td>${p.place}${p.test ? ' <span class="mock">test</span>' : ''}</td><th scope="row">${esc(p.name)}</th>
      <td>${esc(p.sol)}<br><small class="mono">${p.lamports} lamports</small></td>
      <td class="mono">${esc(p.wallet ?? '–')}${p.walletConfirmed ? ' ✓' : ''}</td><td>${esc(PAY[p.status] ?? p.status)}</td><td class="mono">${esc(p.tx ?? '–')}</td>
      <td>${p.status === 'sent' ? `<button class="chip-btn" data-repeat="${p.place}">Record again (no-op)</button>`
        : !p.wallet ? (v.preview ? `<button class="chip-btn" data-testwallet="${p.place}">Use a test address</button>` : 'Waiting for winner')
        : !p.walletConfirmed ? `<button class="chip-btn" data-cwallet="${p.place}">Confirm address</button>`
        : `<form class="ad-pay" data-pay="${p.place}"><label>Sent to<input class="mono" name="to" placeholder="Recipient address, as sent" required spellcheck="false"></label><label>Amount in lamports<input class="mono" name="lamports" inputmode="numeric" pattern="[0-9]+" placeholder="${p.lamports}" required></label><label>Signature<input class="mono" name="tx" placeholder="Transaction signature" required spellcheck="false"></label>${v.preview ? `<button class="chip-btn" type="button" data-testsig="${p.place}">Fill test values</button>` : ''}<button class="btn" type="submit">Record sent</button></form>`}</td></tr>`;
  }).join('') : '<tr><td colspan="7" class="muted">No winners confirmed yet.</td></tr>';
  $('#audit').innerHTML = (v.audit ?? []).slice(-40).reverse().map((a) => `<li><span class="mono">${esc(when(a.at))}</span> <b>${esc(a.action)}</b> ${esc(Object.entries(a).filter(([k]) => !['at', 'action'].includes(k)).map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : x}`).join(' · '))}</li>`).join('') || '<li class="muted">No decisions yet.</li>';
}

async function act(path, body, done) {
  try { const r = await call(path, body); v = r; paint(); msg(done || 'Saved.', true); if (r.repeated) msg('Same signature already recorded. Nothing changed.', true); }
  catch (e) { msg(e.message); }
}

$('#f-key').addEventListener('submit', (e) => { e.preventDefault(); key = $('#key').value; open(); });
$('#show-all').addEventListener('change', () => v && paint());
document.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || !v) return;
  const d = b.dataset;
  if (d.act === 'seed') act('/seed', { count: 12 }, 'Seeded 12 test entrants with test runs.');
  else if (d.act === 'closeout') { if (confirm('Freeze the preview standings now?')) act('/closeout', {}, 'Standings frozen (simulated closeout).'); }
  else if (d.act === 'reset') { if (confirm('Reset the preview event? All preview entrants and runs are cleared.')) act('/reset', {}, 'Preview event reset.'); }
  else if (d.act === 'confirm') { if (confirm(`Confirm the top ${v.prizes.list.length} with at least one win as winners? Standings lock after this.`)) act('/confirm', {}, 'Winners confirmed. The ledger is open.'); }
  else if (d.dq) { const reason = prompt('Reason for disqualifying this entrant'); if (reason) act('/dq', { entrantId: d.dq, reason }); }
  else if (d.reinstate) act('/reinstate', { entrantId: d.reinstate });
  else if (d.flag) { const reason = prompt('Why flag this run?'); if (reason) act('/flag', { runId: d.flag, reason }); }
  else if (d.clear) act('/clear', { runId: d.clear }, 'Flag cleared: the run counts.');
  else if (d.exclude) { const reason = prompt('Why exclude this run?', 'Excluded after review'); if (reason) act('/flag', { runId: d.exclude, reason, exclude: true }, 'Run excluded from the standings.'); }
  else if (d.cwallet) act('/confirm-wallet', { place: Number(d.cwallet) }, 'Address confirmed.');
  else if (d.testwallet) act('/test-wallet', { place: Number(d.testwallet) }, 'Test address submitted for this winner.');
  else if (d.testsig) { const f = b.closest('form'), p = v.payouts.find((x) => x.place === Number(d.testsig)); f.tx.value = testValue(64); f.to.value = p.wallet; f.lamports.value = String(p.lamports); }
  else if (d.repeat) { const p = v.payouts.find((x) => x.place === Number(d.repeat)); act('/payout', { place: p.place, tx: p.tx, to: p.wallet, lamports: p.lamports }); }
});
document.addEventListener('submit', (e) => {
  const f = e.target; if (!f.dataset.pay) return; e.preventDefault();
  act('/payout', { place: Number(f.dataset.pay), tx: f.tx.value.trim(), to: f.to.value.trim(), lamports: Number(f.lamports.value.trim()) }, 'Payout recorded: recipient, amount and signature checked.');
});
if (key) { $('#key').value = key; open(); }
