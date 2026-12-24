// HARGA LANGSUNG dari kolam PumpSwap di blockchain. DexScreener bisa tertinggal puluhan detik, dan tepat setelah
// smart wallet membeli, selisihnya bisa beberapa kali lipat (JEWDOLPH, 24 Des 2026: tercatat +148% padahal
// harga masuknya sudah tidak ada). Harga = (isi vault pembayaran + cadangan virtual) / isi vault koin.
import { parsePool, PUMPSWAP_PROGRAM, virtualQuoteReserves } from './pool.js';

export function createLive(rpc) {
  const pools = new Map(); // alamat kolam -> vault, tidak pernah berubah
  // snaps: Map mint -> foto DexScreener (untuk alamat kolam, suplai, dan harga SOL/PUMP dalam dolar)
  return async function live(snaps) {
    const out = new Map();
    const list = [...snaps].filter(([, s]) => s && !s.rugged && s.dexId === 'pumpswap' && s.pairAddress && s.quoteUsd > 0 && s.priceUsd > 0).slice(0, 90);
    const fresh = list.filter(([, s]) => !pools.has(s.pairAddress));
    if (fresh.length) {
      const accs = (await rpc.call('getMultipleAccounts', [fresh.map(([, s]) => s.pairAddress), { encoding: 'base64', commitment: 'confirmed' }]))?.value || [];
      if (pools.size > 2000) pools.clear();
      fresh.forEach(([mint, s], i) => {
        const p = accs[i]?.owner === PUMPSWAP_PROGRAM && accs[i].data?.[0] ? parsePool(accs[i].data[0]) : null;
        if (p?.baseMint === mint) pools.set(s.pairAddress, p);
      });
    }
    const ready = list.filter(([, s]) => pools.has(s.pairAddress));
    for (let k = 0; k < ready.length; k += 30) {
      const part = ready.slice(k, k + 30);
      const keys = part.flatMap(([, s]) => { const p = pools.get(s.pairAddress); return [p.poolBaseTokenAccount, p.poolQuoteTokenAccount, s.pairAddress]; });
      const accs = (await rpc.call('getMultipleAccounts', [keys, { encoding: 'jsonParsed', commitment: 'confirmed' }]))?.value || [];
      part.forEach(([mint, s], i) => {
        const [b, q, pool] = accs.slice(i * 3, i * 3 + 3);
        const amt = (a) => a?.data?.parsed?.info?.tokenAmount;
        const base = Number(amt(b)?.uiAmountString), quote = Number(amt(q)?.uiAmountString), dec = amt(q)?.decimals;
        const virt = Array.isArray(pool?.data) ? virtualQuoteReserves(pool.data[0]) : null;
        if (!(base > 0) || !(quote >= 0) || dec == null || virt == null) return;
        const eff = quote + Number(virt) / 10 ** dec;
        if (!(eff > 0)) return;
        const real = quote * s.quoteUsd * 2;
        const price = real < 100 ? 1e-15 : (eff / base) * s.quoteUsd; // isi kolam dicabut: token tidak bisa dijual
        out.set(mint, { ...s, live: true, rugged: real < 100, priceUsd: price, marketCapUsd: s.marketCapUsd * (price / s.priceUsd), liquidityUsd: real });
      });
    }
    return out;
  };
}
