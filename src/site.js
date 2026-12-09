// Site settings served to every page, and a storage check for /healthz.
import { readFileSync, mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { isMint } from './board/solana.js';

/**
 * The official token, shown on Home and the challenge page only once TOKEN_MINT is set (go-live). Unset or not a valid
 * Solana public key: nothing is shown. TOKEN_SYMBOL is the ticker without "$"; TOKEN_PUMPFUN=1 adds a Pump.fun link.
 */
export function tokenConfig(env = process.env) {
  const mint = String(env.TOKEN_MINT ?? '').trim();
  if (!isMint(mint)) return null;
  const symbol = String(env.TOKEN_SYMBOL ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
  const links = [
    { label: 'Solscan', href: `https://solscan.io/token/${mint}` },
    { label: 'DEX Screener', href: `https://dexscreener.com/solana/${mint}` },
    ...(env.TOKEN_PUMPFUN === '1' ? [{ label: 'Pump.fun', href: `https://pump.fun/coin/${mint}` }] : []),
  ];
  return { mint, symbol, links };
}

/**
 * Proves the data folder survives restarts and deploys: a marker written on the first boot keeps its creation time,
 * and every boot adds one to its count. After a deploy, the same createdAt with a higher count means the same disk.
 */
export function storageCheck(dir) {
  const file = join(dir, 'storage-check.json');
  try {
    mkdirSync(dir, { recursive: true });
    let m = { createdAt: new Date().toISOString(), boots: 0 };
    try { m = JSON.parse(readFileSync(file, 'utf8')); } catch {}
    m.boots += 1; m.lastBootAt = new Date().toISOString();
    const tmp = `${file}.tmp`, fd = openSync(tmp, 'w');
    try { writeSync(fd, JSON.stringify(m)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, file);
    return { writable: true, ...m };
  } catch (e) { return { writable: false, error: String(e.message).slice(0, 120) }; }
}
