// A signed SOL transfer, built by hand: one System Program transfer plus a memo naming the payout, as a legacy
// Solana transaction. No dependencies: ed25519 signing comes from node:crypto. The memo lets the sender find a
// payout on chain from the prize wallet's own history, even if the app's saved state lost track of it.
import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import { base58Decode, base58Encode } from '../board/solana.js';

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** Solana's compact-u16 length prefix. */
export function compactU16(n) {
  const out = []; let v = n;
  for (;;) { const b = v & 0x7f; v >>= 7; if (!v) { out.push(b); return out; } out.push(b | 0x80); }
}
function u64le(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function key32(a) { const b = base58Decode(a); if (!b || b.length !== 32) throw new Error(`Not a 32-byte public key: ${a}`); return Buffer.from(b); }

/**
 * Read a prize wallet secret: a 64-byte keypair as base58 (wallet export format) or a JSON byte array
 * (solana-keygen format). Returns the signing key and its public address; the address must match the key's own
 * public half, so a truncated or mistyped key is refused.
 */
export function loadSigner(secret) {
  const s = String(secret ?? '').trim();
  let bytes = null;
  if (s.startsWith('[')) { try { bytes = Uint8Array.from(JSON.parse(s)); } catch { bytes = null; } }
  else bytes = base58Decode(s);
  if (!bytes || bytes.length !== 64) throw new Error('The prize wallet key must be a 64-byte keypair (base58 or a JSON byte array).');
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, Buffer.from(bytes.subarray(0, 32))]), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(12);
  if (!pub.equals(Buffer.from(bytes.subarray(32)))) throw new Error('The prize wallet key is damaged: its public half does not match.');
  return { key, address: base58Encode(pub) };
}

/** The message bytes of a transfer of `lamports` from `from` to `to`, with a memo, against `blockhash`. */
export function transferMessage({ from, to, lamports, blockhash, memo }) {
  if (from === to) throw new Error('A payout cannot go to the prize wallet itself.');
  if (!Number.isSafeInteger(lamports) || lamports <= 0) throw new Error('Bad amount.');
  const memoBytes = Buffer.from(String(memo ?? ''), 'utf8');
  const keys = [key32(from), key32(to), key32(SYSTEM_PROGRAM), key32(MEMO_PROGRAM)];
  const transfer = Buffer.concat([Buffer.from([2, 0, 0, 0]), u64le(lamports)]); // SystemInstruction::Transfer
  return Buffer.concat([
    Buffer.from([1, 0, 2]), // 1 signature; 0 read-only signed; 2 read-only unsigned (the two programs)
    Buffer.from(compactU16(keys.length)), ...keys,
    key32(blockhash),
    Buffer.from(compactU16(2)),
    Buffer.from([2, ...compactU16(2), 0, 1, ...compactU16(transfer.length)]), transfer,
    Buffer.from([3, ...compactU16(0), ...compactU16(memoBytes.length)]), memoBytes,
  ]);
}

/**
 * Sign a transfer. The signature is the transaction id and is fixed by these bytes: sending the same bytes again
 * can never pay twice, and a transaction whose blockhash has expired can never land.
 */
export function signedTransfer(signer, { to, lamports, blockhash, memo }) {
  const message = transferMessage({ from: signer.address, to, lamports, blockhash, memo });
  const sig = edSign(null, message, signer.key);
  return { signature: base58Encode(sig), wire: Buffer.concat([Buffer.from(compactU16(1)), sig, message]).toString('base64') };
}

/** Check a wire transaction's signature against its fee payer (used by tests). */
export function verifyWire(wireB64) {
  const b = Buffer.from(wireB64, 'base64'); const sig = b.subarray(1, 65), msg = b.subarray(65);
  const payer = msg.subarray(4, 36); // header (3 bytes) + compact length (1 byte), then the first key
  const pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), payer]), format: 'der', type: 'spki' });
  return edVerify(null, msg, pub, sig);
}
