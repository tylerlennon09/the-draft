// Minimal Solana JSON-RPC client for the payout sender. Every read the sender decides on uses finalized data, except
// the recent blockhash (confirmed, so a transaction has its full lifetime to land).
export class RpcError extends Error { constructor(code, message) { super(message); this.name = 'RpcError'; this.code = code; } }

export const CLUSTERS = Object.freeze({
  'mainnet-beta': { genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', url: 'https://api.mainnet-beta.solana.com', explorer: '' },
  devnet: { genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', url: 'https://api.devnet.solana.com', explorer: '?cluster=devnet' },
});

export function rpcClient(url, { fetchImpl = globalThis.fetch, timeoutMs = 15000, userAgent = 'draft-night-preview/0.1' } = {}) {
  let id = 0;
  async function call(method, params = []) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': userAgent }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: ctl.signal });
      if (!r.ok && r.status !== 200) throw new RpcError(r.status, `RPC HTTP ${r.status}`);
      const j = await r.json();
      if (j.error) throw new RpcError(j.error.code, j.error.message);
      return j.result;
    } finally { clearTimeout(t); }
  }
  return {
    genesisHash: () => call('getGenesisHash'),
    balance: async (address) => (await call('getBalance', [address, { commitment: 'finalized' }])).value,
    latestBlockhash: async () => (await call('getLatestBlockhash', [{ commitment: 'confirmed' }])).value,
    blockHeight: () => call('getBlockHeight', [{ commitment: 'finalized' }]),
    // maxRetries 0: the sender rebroadcasts itself while the blockhash is valid, so it always knows what is in flight
    send: (wire) => call('sendTransaction', [wire, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0 }]),
    status: async (sig) => (await call('getSignatureStatuses', [[sig], { searchTransactionHistory: true }])).value[0] ?? null,
    transaction: (sig) => call('getTransaction', [sig, { commitment: 'finalized', encoding: 'json', maxSupportedTransactionVersion: 0 }]),
    history: (address, limit = 1000) => call('getSignaturesForAddress', [address, { limit, commitment: 'finalized' }]),
  };
}
