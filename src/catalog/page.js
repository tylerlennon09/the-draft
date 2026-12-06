// A plain, server-rendered catalog check page (/catalog). Phase 1 proof only: the Coins screen is Phase 2.
import { usd, ageText } from './cards.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ts = (d) => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 19) + 'Z' : '—');

export function catalogPage({ coins, health, now = new Date() }) {
  const h = health;
  const row = (c) => {
    const cap = c.market_cap_usd != null ? `${usd(c.market_cap_usd)} <small>mkt cap</small>` : c.fdv_usd != null ? `${usd(c.fdv_usd)} <small>FDV only</small>` : '—';
    const art = c.art_status === 'cached' ? `<img src="/art/${esc(c.art_sha256)}" alt="" loading="lazy">` : `<span class="noart" title="${esc(c.art_error ?? '')}">${({ missing: 'no art', error: 'art error', rejected: 'art host not allowed' })[c.art_status] ?? 'art pending'}</span>`;
    const age = c.launched_at ? ageText(now - new Date(c.launched_at)) : c.migrated_at ? `grad ${ageText(now - new Date(c.migrated_at))} ago` : '—';
    const links = [
      c.quote_url && `<a href="${esc(c.quote_url)}" rel="noopener noreferrer" target="_blank">DEX</a>`,
      `<a href="https://pump.fun/coin/${esc(c.mint)}" rel="noopener noreferrer" target="_blank">Pump</a>`,
      c.origin_signature && `<a href="https://solscan.io/tx/${esc(c.origin_signature)}" rel="noopener noreferrer" target="_blank">create tx</a>`,
      c.migration_signature && `<a href="https://solscan.io/tx/${esc(c.migration_signature)}" rel="noopener noreferrer" target="_blank">migrate tx</a>`,
    ].filter(Boolean).join(' · ');
    return `<tr class="${c.selectable ? 'ok' : ''}"><td class="art">${art}</td>
      <td><b>${esc(c.symbol ?? '?')}</b><br><small>${esc(c.name ?? '')}</small><br><code title="${esc(c.mint)}">${esc(c.mint.slice(0, 6))}…${esc(c.mint.slice(-6))}</code></td>
      <td><span class="st ${esc(c.status)}">${esc(c.status)}</span>${c.selectable ? ' <span class="st sel">selectable</span>' : ''}<br><small>${esc(c.why ?? '')}</small></td>
      <td>${c.price_usd ? usd(c.price_usd) : 'Price pending'}<br><small>${c.quoteAgeMs != null ? `quote ${Math.round(c.quoteAgeMs / 1000)}s old` : ''}</small></td>
      <td>${cap}<br><small>${c.liquidity_usd ? `liq ${usd(c.liquidity_usd)}` : ''}${c.dex_id ? ` · ${esc(c.dex_id)}` : ''}</small></td>
      <td>${esc(age)}<br><small>${esc(c.phase)}</small></td><td>${links}</td></tr>`;
  };
  const sel = h.counts?.eligible24h ?? coins.filter((c) => c.selectable).length; // the listing is capped; health counts every coin
  const lag = (ix) => h.chain?.[ix] ? `${h.chain[ix].pending} pending, oldest ${h.chain[ix].queueLagSec}s` : '—';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Catalog check · The Draft</title>
<style>body{font:14px/1.4 system-ui,sans-serif;background:#111214;color:#e9e6df;margin:0;padding:16px}h1{font-size:20px;margin:0 0 4px}small{color:#9a978f}a{color:#7fd8a8}
.k{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.k div{background:#1b1c1f;border:1px solid #2b2c30;border-radius:10px;padding:8px 12px}.k b{display:block;font-size:18px}
table{width:100%;border-collapse:collapse}td{border-top:1px solid #26272b;padding:8px 6px;vertical-align:top}tr.ok td{background:#13201a}
td.art img,.noart{width:48px;height:48px;border-radius:10px;object-fit:cover;display:block}.noart{background:#222;font-size:10px;color:#888;display:grid;place-items:center;text-align:center}
.st{display:inline-block;border-radius:6px;padding:1px 6px;font-size:12px;background:#2a2b30}.st.quoted{background:#1f3b2c}.st.sel{background:#2e6b4a;color:#fff}.st.rejected,.st.flagged{background:#4a2323}.st.stale{background:#4a3c1f}
code{font-size:11px;color:#b9b5ab}</style></head><body>
<h1>Live Pump.fun catalog · check page</h1><small>Rendered ${ts(now)}. Phase 1 proof; the real Coins screen comes later. Market values are as observed upstream and never affect gameplay strength.</small>
<div class="k"><div><b>${sel}</b>board-eligible, 24h (${h.counts.eligible72h} in 72h, +${h.counts.freshPicks} fresh)</div><div><b>${h.counts.verified}</b>origin verified</div><div><b>${h.backlog.awaitingOrigin}</b>awaiting origin</div><div><b>${h.missing.quote}</b>price pending</div>
<div><b>${h.missing.art + h.missing.artRejected}</b>no art (${h.missing.artRejected} off-allowlist host)</div><div><b>${h.missing.artErrors}</b>art fetch errors</div><div><b>${h.freshness.medianQuoteAgeSec ?? '—'}s</b>median quote age (cutoff ${h.freshness.cutoffSec}s)</div><div><b>${ts(h.stream.lastEventAt)}</b>last stream event</div><div><b>${ts(h.lastRefresh.quotes)}</b>last quote refresh</div><div><b>${esc(lag('creates'))}</b>chain creates queue</div><div><b>${esc(lag('migrations'))}</b>chain migrations queue</div><div><b>${(h.rpc?.monthlyForecast ?? 0).toLocaleString('en-US')}</b>RPC credits/month forecast</div></div>
${h.gaps.length ? `<p><small>Recent feed gaps: ${h.gaps.map((g) => `${ts(g.from_at)} → ${ts(g.to_at)} ${esc(g.status)} (${g.replayed} from chain)`).join('; ')}</small></p>` : ''}
<table><tbody>${coins.map(row).join('')}</tbody></table></body></html>`;
}
