// Coin art. Adapted from MemeTeam's bounded image proxy (src/lib/imageProxy.ts), but we cache:
// fetch once from the original source, check it really is a small raster image, and store it
// content-addressed (sha256). Rooms point at the sha, so a coin changing its art later never
// changes a room that already started.
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const ALLOWED_HOSTS = new Set([
  'ipfs.io', 'cf-ipfs.com', 'cloudflare-ipfs.com', 'gateway.pinata.cloud', 'pump.mypinata.cloud', 'dweb.link',
  'dd.dexscreener.com', 'cdn.dexscreener.com', 'arweave.net', 'nftstorage.link', 'gateway.irys.xyz', 'metadata.pump.fun',
]);
const ALLOWED_SUFFIXES = ['.ipfs.nftstorage.link', '.ipfs.dweb.link', '.mypinata.cloud', '.arweave.net', '.pump.fun', '.ipfs.w3s.link'];
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;

// Public IPFS gateways rate-limit hard (ipfs.io and dweb.link both answered 429 in the live run),
// so an IPFS link is tried on each gateway in turn, Pump's own gateway first (about 0.3 s, versus 3-5 s on
// the shared Pinata gateway). Only allowlisted gateways may be listed.
export const IPFS_GATEWAYS = (process.env.ART_IPFS_GATEWAYS || 'pump.mypinata.cloud,ipfs.io,gateway.pinata.cloud').split(',').map((g) => g.trim()).filter(Boolean);
const IPFS_PATH_HOSTS = new Set(['pump.mypinata.cloud', 'ipfs.io', 'cf-ipfs.com', 'cloudflare-ipfs.com', 'gateway.pinata.cloud', 'dweb.link', 'nftstorage.link']);
/** Every gateway URL to try for one link: an IPFS path fans out across the gateways, anything else is tried as is. */
export function candidateUrls(raw) {
  const u = normalizeUrl(raw); if (!u) return [];
  try {
    const url = new URL(u);
    if (IPFS_PATH_HOSTS.has(url.hostname.toLowerCase()) && url.pathname.startsWith('/ipfs/')) {
      return [...new Set([...IPFS_GATEWAYS.map((g) => `https://${g}${url.pathname}${url.search}`), u])];
    }
    // Content on IPFS is the same on every gateway, so an /ipfs/<cid> link on an unlisted gateway
    // (filebase and the like) is fetched from our gateways instead. The unlisted host is never contacted.
    if (/^\/ipfs\/[A-Za-z0-9]{40,}(\/|$)/.test(url.pathname)) {
      return IPFS_GATEWAYS.map((g) => `https://${g}${url.pathname}${url.search}`);
    }
  } catch { /* not a URL: tried as is and rejected by the allowlist */ }
  return [u];
}

export function normalizeUrl(u) {
  if (typeof u !== 'string' || !u) return null;
  if (u.startsWith('ipfs://')) return `https://ipfs.io/ipfs/${u.slice(7).replace(/^ipfs\//, '')}`;
  if (u.startsWith('ar://')) return `https://arweave.net/${u.slice(5)}`;
  return u;
}
export function hostAllowed(u) {
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
    const h = url.hostname.toLowerCase();
    return ALLOWED_HOSTS.has(h) || ALLOWED_SUFFIXES.some((s) => h.endsWith(s));
  } catch { return false; }
}
const privateIp = (ip) => /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|fc|fd|fe80:|::ffff:(10|127|192\.168|169\.254)\.)/i.test(ip);
/** Validated outbound destination: allowlisted https host that resolves only to public addresses. */
export async function safeDestination(u, { resolve = lookup } = {}) {
  if (!hostAllowed(u)) { let h = '?'; try { h = new URL(u).hostname; } catch { /* unparsable */ } return { ok: false, reason: `host not allowed (${h})` }; }
  const host = new URL(u).hostname;
  if (isIP(host)) return { ok: false, reason: 'literal IP not allowed' };
  try {
    const addrs = await resolve(host, { all: true });
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return { ok: false, reason: 'resolves to a private address' };
  } catch (e) { return { ok: false, reason: `DNS: ${e.code ?? e.message}` }; }
  return { ok: true };
}

/** Real image type from magic bytes. The upstream content-type header is not trusted. */
export function sniffImage(b) {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(...b.subarray(0, 6)))) return 'image/gif';
  return null;
}

async function boundedFetch(u, max, { fetchImpl = fetch, resolve, accept } = {}) {
  const dest = await safeDestination(u, { resolve }); if (!dest.ok) throw new Error(dest.reason);
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
  try {
    // Redirects are refused: a redirect could point anywhere, outside the allowlist.
    const r = await fetchImpl(u, { signal: ctl.signal, redirect: 'error', headers: { accept } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if (Number(r.headers.get('content-length') || 0) > max) throw new Error('too large');
    const chunks = []; let total = 0;
    for await (const c of r.body) { total += c.byteLength; if (total > max) { ctl.abort(); throw new Error('too large'); } chunks.push(c); }
    return Buffer.concat(chunks);
  } catch (e) { throw new Error(e.name === 'AbortError' ? 'timeout' : e.message); }
  finally { clearTimeout(t); }
}

/** Fetch one candidate image. Returns { ok, sha256, contentType, bytes, data } or { ok:false, reason }. */
export async function fetchImage(rawUrl, opts = {}) {
  const urls = candidateUrls(rawUrl); if (!urls.length) return { ok: false, reason: 'no url' };
  const reasons = [];
  for (const u of urls) {
    try {
      const data = await boundedFetch(u, MAX_IMAGE_BYTES, { ...opts, accept: 'image/png,image/jpeg,image/webp,image/gif' });
      const contentType = sniffImage(data); if (!contentType) return { ok: false, reason: 'not a png/jpeg/webp/gif' }; // same bytes on every gateway
      return { ok: true, url: u, data, contentType, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
    } catch (e) { reasons.push(urls.length > 1 ? `${new URL(u).hostname} ${e.message}` : e.message); if (e.message === 'too large') break; }
  }
  return { ok: false, reason: reasons.join(', ') };
}

/** Read the image link from a token's metadata JSON (the uri proven on chain in the create instruction). */
export async function metadataImage(uri, opts = {}) {
  const urls = candidateUrls(uri); if (!urls.length) return { ok: false, reason: 'no metadata uri' };
  const reasons = [];
  for (const u of urls) {
    let body;
    try { body = await boundedFetch(u, MAX_METADATA_BYTES, { ...opts, accept: 'application/json' }); }
    catch (e) { reasons.push(urls.length > 1 ? `${new URL(u).hostname} ${e.message}` : e.message); continue; }
    try {
      const j = JSON.parse(body.toString('utf8'));
      const img = typeof j?.image === 'string' ? j.image : null;
      return img ? { ok: true, image: img } : { ok: false, reason: 'metadata has no image' };
    } catch { return { ok: false, reason: 'metadata: not JSON' }; }
  }
  return { ok: false, reason: `metadata: ${reasons.join(', ')}` };
}
