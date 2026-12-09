// The official token's CA strip (label, address, copy button, links). Hidden until the server has TOKEN_MINT (/api/site).
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const strips = document.querySelectorAll('[data-ca]');
if (strips.length) {
  fetch('/api/site', { cache: 'no-store' }).then((r) => r.json()).then(({ token }) => {
    if (!token) return;
    for (const el of strips) {
      el.innerHTML = `<span class="ca-label">${token.symbol ? `$${esc(token.symbol)} ` : ''}CA</span><code class="ca-mint mono" title="${esc(token.mint)}">${esc(token.mint)}</code><button class="chip-btn ca-copy" type="button">Copy</button><span class="ca-links">${token.links.map((l) => `<a href="${esc(l.href)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join('')}</span>`;
      el.hidden = false;
      const btn = el.querySelector('.ca-copy');
      btn.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(token.mint); btn.textContent = 'Copied'; }
        catch { const r = document.createRange(); r.selectNodeContents(el.querySelector('.ca-mint')); getSelection().removeAllRanges(); getSelection().addRange(r); btn.textContent = 'Selected'; }
        setTimeout(() => { btn.textContent = 'Copy'; }, 1600);
      });
    }
  }).catch(() => {});
}
