// Solana helpers for the draft board: exact-mint validation and base58 (from the catalog branch, adapted from
// MemeTeam src/lib/mint.ts) and program-derived addresses. Pump origin is proven by the Pump program owning the
// bonding-curve account derived from the mint, never inferred from a ticker or the "pump" mint suffix.
import { createHash } from 'node:crypto';

// ---------- base58 / mint (adapted from MemeTeam) ----------
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));
export function base58Decode(s) {
  let n = 0n;
  for (const ch of s) { const v = MAP.get(ch); if (v === undefined) return null; n = n * 58n + BigInt(v); }
  const body = [];
  while (n > 0n) { body.unshift(Number(n & 0xffn)); n >>= 8n; }
  let zeros = 0; while (zeros < s.length && s[zeros] === '1') zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}
export function base58Encode(bytes) {
  let n = 0n; for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = ''; while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = '1' + out; else break; }
  return out;
}
/** A case-sensitive base58 Solana public key that decodes to exactly 32 bytes. */
export function isMint(raw) {
  if (typeof raw !== 'string' || raw.length < 32 || raw.length > 44) return false;
  const b = base58Decode(raw); return !!b && b.length === 32;
}
export const isSignature = (s) => typeof s === 'string' && s.length >= 64 && s.length <= 90 && (base58Decode(s)?.length === 64);


// ---------- program-derived addresses ----------
// A PDA is sha256(seeds..., bump, programId, "ProgramDerivedAddress") that is NOT a valid ed25519 point.
const P = 2n ** 255n - 19n;
const D = mod(-121665n * inv(121666n));
function mod(a) { const r = a % P; return r < 0n ? r + P : r; }
function pow(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; }
function inv(a) { return pow(a, P - 2n); }
/** Whether 32 bytes decode to a point on the ed25519 curve (the check Solana uses to reject a PDA candidate). */
export function isOnCurve(bytes) {
  let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  if (y >= P) return false;
  const y2 = y * y % P, u = mod(y2 - 1n), v = mod(D * y2 + 1n);
  // x = (u v^3) (u v^7)^((p-5)/8); a square root exists iff v x^2 == ±u
  const v3 = pow(v, 3n), x = mod(u * v3 % P * pow(u * pow(v, 7n), (P - 5n) / 8n));
  const vx2 = mod(v * x % P * x);
  return vx2 === u || vx2 === mod(-u);
}
/** findProgramAddress: the first bump from 255 down whose hash is off the curve. */
export function findProgramAddress(seeds, programId) {
  const prog = base58Decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash('sha256');
    for (const s of seeds) h.update(s);
    h.update(Uint8Array.of(bump)); h.update(prog); h.update(Buffer.from('ProgramDerivedAddress'));
    const out = h.digest();
    if (!isOnCurve(out)) return { address: base58Encode(out), bump };
  }
  throw new Error('no program address');
}

export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
/** The bonding-curve account the Pump program creates for every coin it launches (seeds: "bonding-curve", mint). */
export const bondingCurveOf = (mint) => findProgramAddress([Buffer.from('bonding-curve'), base58Decode(mint)], PUMP_PROGRAM).address;
