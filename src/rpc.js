import { rpcFromEnv } from './rpc-url.js';
import { getMeta, setMeta, wibDay } from './db.js';

// Satu pintu ke blockchain, dengan hitungan harian supaya kuota gratis tidak jebol
export function createRpc(db, cfg, { url = rpcFromEnv(process.env.SOLANA_RPC) || 'https://api.mainnet-beta.solana.com', fetchImpl = fetch } = {}) {
  let day = wibDay();
  let used = Number(getMeta(db, 'rpc:' + day) || 0);
  let restUntil = 0;
  const roll = () => { const d = wibDay(); if (d !== day) { day = d; used = 0; } };
  async function call(method, params) {
    roll();
    if (used >= cfg.perDay) throw new Error('kuota RPC hari ini habis');
    if (Date.now() < restUntil) throw new Error('RPC istirahat sebentar');
    used++;
    if (used % 20 === 0) setMeta(db, 'rpc:' + day, used);
    const res = await fetchImpl(url, {
      method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (res.status === 429) { restUntil = Date.now() + 15000; throw new Error('RPC sibuk (429)'); }
    if (!res.ok) throw new Error('RPC menolak (' + res.status + ')');
    const j = await res.json();
    if (j.error) throw new Error(j.error.message || 'RPC error');
    return j.result;
  }
  return { call, stats: () => { roll(); return { used, perDay: cfg.perDay, own: !/mainnet-beta/.test(url) }; }, ready: () => Date.now() >= restUntil && used < cfg.perDay };
}
