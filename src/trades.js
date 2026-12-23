// Membaca satu transaksi Solana: wallet ini BELI, JUAL, atau cuma dikirimi token?
// Beli = token bertambah dan wallet mengeluarkan SOL/stablecoin/token lain di transaksi yang sama.
// Kiriman, airdrop, dan spam tidak mengeluarkan apa-apa, jadi tidak pernah dihitung.
const WSOL = 'So11111111111111111111111111111111111111112';
const STABLES = new Set(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
// Banyak koin baru dipasangkan dengan token PUMP, bukan SOL
export const PUMP = 'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn';
const MIN_SOL = 0.01; // biaya + sewa akun bukan pembayaran
const amt = (b) => Number(b?.uiTokenAmount?.uiAmountString ?? b?.uiTokenAmount?.uiAmount ?? 0) || 0;

// Hanya koin pump.fun; saham tokenisasi dan token lain dilewati
export const isMeme = (mint) => /pump$/.test(mint);

export function readTrades(tx, owner, solUsd, pumpUsd = 0) {
  if (!tx?.meta || tx.meta.err) return [];
  const delta = new Map();
  for (const [list, sign] of [[tx.meta.preTokenBalances, -1], [tx.meta.postTokenBalances, 1]]) {
    for (const b of list || []) if (b.owner === owner) delta.set(b.mint, (delta.get(b.mint) || 0) + sign * amt(b));
  }
  const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k?.pubkey));
  const i = keys.indexOf(owner);
  const sol = (i >= 0 ? ((tx.meta.postBalances?.[i] || 0) - (tx.meta.preBalances?.[i] || 0)) / 1e9 : 0) + (delta.get(WSOL) || 0);
  let stable = 0;
  const tokens = [];
  for (const [mint, d] of delta) {
    if (mint === WSOL) continue;
    if (STABLES.has(mint)) stable += d;
    else if (mint === PUMP && pumpUsd > 0) stable += d * pumpUsd;
    else if (Math.abs(d) > 1e-9) tokens.push([mint, d]);
  }
  const cash = (Math.abs(sol) >= MIN_SOL ? sol * (solUsd || 0) : 0) + (Math.abs(stable) >= 1 ? stable : 0);
  const moved = Math.abs(sol) >= MIN_SOL || Math.abs(stable) >= 1;
  const cashIn = sol >= MIN_SOL || stable >= 1;
  const cashOut = sol <= -MIN_SOL || stable <= -1;
  const ups = tokens.filter(([, d]) => d > 0);
  const downs = tokens.filter(([, d]) => d < 0);
  const out = [];
  for (const [mint, d] of tokens) {
    if (!isMeme(mint)) continue;
    const side = d > 0 ? 'beli' : 'jual';
    const real = d > 0 ? cashOut || downs.length > 0 : cashIn || ups.length > 0;
    if (!real) continue;
    // Nilai dolar hanya diisi kalau jelas satu koin ditukar dengan uang
    const usd = moved && tokens.length === 1 && Math.abs(cash) > 0 ? Math.abs(cash) : null;
    out.push({ mint, side, amount: Math.abs(d), usd });
  }
  return out;
}
