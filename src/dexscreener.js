// Ambil aktivitas koin dari API gratis DexScreener.
// Endpoint: /tokens/v1/solana/{alamat1,alamat2,...} — maksimal 30 alamat per panggilan.

const BASE = 'https://api.dexscreener.com/tokens/v1/solana/';
const BATCH = 30;
export const RUG_LIQUIDITY_USD = 100;

// Ubah satu "pair" DexScreener jadi foto ringkas.
export function toSnapshot(pair) {
  if (!pair) return null;
  const n = (v) => (v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
  // Likuiditas dicabut (rug): harga & MC dari DexScreener masih menampilkan angka transaksi terakhir,
  // padahal token tidak bisa dijual. Nilainya dianggap nol supaya evaluasi & paper trade jujur.
  // Pool resmi tidak bisa sampai serendah ini (LP-nya dibakar). Data likuiditas yang KOSONG bukan rug.
  const liq = pair.liquidity?.usd;
  const rugged = liq != null && Number(liq) < RUG_LIQUIDITY_USD && pair.dexId === 'pumpswap';
  const mcap = n(pair.marketCap ?? pair.fdv);
  const worth = rugged ? Math.min(1, 1 / Math.max(mcap, 1)) : 1;
  return {
    rugged,
    name: pair.baseToken?.name || '',
    symbol: pair.baseToken?.symbol || '',
    buys5m: n(pair.txns?.m5?.buys),
    sells5m: n(pair.txns?.m5?.sells),
    buys1h: n(pair.txns?.h1?.buys),
    sells1h: n(pair.txns?.h1?.sells),
    volume5mUsd: n(pair.volume?.m5),
    volume1hUsd: n(pair.volume?.h1),
    priceChange5m: pair.priceChange?.m5 ?? null,
    priceChange1h: pair.priceChange?.h1 ?? null,
    marketCapUsd: mcap * worth,
    priceUsd: n(pair.priceUsd) * worth,
    quoteUsd: n(pair.priceNative) > 0 ? n(pair.priceUsd) / n(pair.priceNative) : 0, // harga SOL dalam dolar
    imageUrl: pair.info?.imageUrl || '',
    liquidityUsd: n(pair.liquidity?.usd),
    volume24hUsd: n(pair.volume?.h24),
    txns24h: n(pair.txns?.h24?.buys) + n(pair.txns?.h24?.sells),
    buys24h: n(pair.txns?.h24?.buys),
    priceChange24h: pair.priceChange?.h24 ?? null,
    twitter: social(pair, 'twitter'),
    telegram: social(pair, 'telegram'),
    website: pair.info?.websites?.[0]?.url || '',
    dexId: pair.dexId || '',
    pairCreatedAt: Number(pair.pairCreatedAt) || null,
    pairUrl: pair.url || '',
    pairAddress: pair.pairAddress || '',
  };
}

function social(pair, type) {
  const s = (pair.info?.socials || []).find((x) => (x.type || '').toLowerCase() === type);
  return s?.url || '';
}

// Satu token bisa punya beberapa pair. Ambil yang paling ramai 1 jam terakhir.
export function pickBest(pairs) {
  let best = null;
  let bestScore = -1;
  for (const p of pairs) {
    const score = (p.txns?.h1?.buys || 0) + (p.txns?.h1?.sells || 0) + (p.liquidity?.usd || 0) / 1e6;
    if (score > bestScore) {
      best = p;
      bestScore = score;
    }
  }
  return best;
}

export async function fetchSnapshots(mints, { fetchImpl = fetch, gapMs = 250 } = {}) {
  const out = new Map();
  let requests = 0;
  let errors = 0;
  for (let i = 0; i < mints.length; i += BATCH) {
    const chunk = mints.slice(i, i + BATCH);
    try {
      requests++;
      const res = await fetchImpl(BASE + chunk.join(','), { headers: { accept: 'application/json' } });
      if (res.status === 429) {
        errors++;
        await sleep(5000); // kena batas, istirahat sebentar
        continue;
      }
      if (!res.ok) {
        errors++;
        continue;
      }
      const pairs = await res.json();
      const byMint = new Map();
      for (const p of Array.isArray(pairs) ? pairs : []) {
        const mint = p.baseToken?.address;
        if (!mint) continue;
        if (!byMint.has(mint)) byMint.set(mint, []);
        byMint.get(mint).push(p);
      }
      for (const [mint, ps] of byMint) out.set(mint, toSnapshot(pickBest(ps)));
    } catch {
      errors++;
    }
    if (gapMs) await sleep(gapMs);
  }
  return { snapshots: out, requests, errors };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
