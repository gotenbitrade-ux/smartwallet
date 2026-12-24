// GERBANG POOL RESMI: apakah pool ini benar-benar dibuat pump.fun saat koin lulus?
//
// Siapa pun bisa membuat pool di PumpSwap untuk koin apa pun, termasuk koin beralamat "...pump" yang
// tidak pernah lulus dari pump.fun. Pembuat pool seperti itu memegang token LP, jadi bisa mencabut
// seluruh likuiditas dalam satu transaksi (brrrrrr & SATOSHI, 21 Des 2026).
// Pool resmi: pool.creator = alamat otoritas pump.fun untuk koin itu (PDA "pool-authority" + mint).
import { createHash } from 'node:crypto';

export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMPSWAP_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = '1' + out;
  }
  return out;
}

export function b58decode32(s) {
  let n = 0n;
  for (const ch of s) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('alamat tidak valid');
    n = n * 58n + BigInt(i);
  }
  const out = Buffer.alloc(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  if (n) throw new Error('alamat tidak valid');
  return out;
}

// Titik di kurva ed25519? PDA adalah hash pertama yang TIDAK di kurva.
const P = 2n ** 255n - 19n;
function pow(b, e) {
  let r = 1n;
  b %= P;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}
const D = ((P - 121665n) * pow(121666n, P - 2n)) % P;
function onCurve(bytes) {
  const le = Buffer.from(bytes);
  le[31] &= 127;
  const y = BigInt('0x' + le.reverse().toString('hex')) % P;
  const y2 = (y * y) % P;
  const x2 = ((y2 - 1n + P) * pow(D * y2 + 1n, P - 2n)) % P;
  return x2 === 0n || pow(x2, (P - 1n) / 2n) === 1n;
}

export function findPda(seeds, program) {
  const prog = b58decode32(program);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash('sha256').update(Buffer.concat([...seeds, Buffer.from([bump]), prog, Buffer.from('ProgramDerivedAddress')])).digest();
    if (!onCurve(h)) return b58encode(h);
  }
  throw new Error('PDA tidak ketemu');
}

export const poolAuthority = (mint) => findPda([Buffer.from('pool-authority'), b58decode32(mint)], PUMP_PROGRAM);

// Alamat pool resmi (index 0). Dipakai di tes untuk mencocokkan dengan alamat pool asli.
export const officialPool = (mint, quote = 'So11111111111111111111111111111111111111112') =>
  findPda([Buffer.from('pool'), Buffer.from([0, 0]), b58decode32(poolAuthority(mint)), b58decode32(mint), b58decode32(quote)], PUMPSWAP_PROGRAM);

// Akun pool PumpSwap: creator di offset 11, base_mint 43, quote_mint 75, lp_mint 107,
// pool_base_token_account 139, pool_quote_token_account 171, lp_supply (u64) 203, coin_creator 211.
export function parsePool(base64) {
  const buf = Buffer.from(base64, 'base64');
  if (buf.length < 243) return null;
  const key = (o) => b58encode(buf.subarray(o, o + 32));
  return {
    creator: key(11), baseMint: key(43), quoteMint: key(75), lpMint: key(107),
    poolBaseTokenAccount: key(139), poolQuoteTokenAccount: key(171),
    lpSupplyRaw: buf.readBigUInt64LE(203).toString(), coinCreator: key(211),
  };
}

// CEK LIKUIDITAS (token LP): siapa yang bisa menarik likuiditas pool ini?
// Penarikan likuiditas memakai token LP. Kalau token LP sudah dibakar, atau dipegang program pump.fun
// (otoritas pool) dan bukan wallet, likuiditas tidak bisa ditarik siapa pun. Kalau ada wallet yang
// memegang bagian besar token LP, wallet itu bisa mencabut likuiditas kapan saja.
// Porsi dihitung terhadap lp_supply di akun pool (angka yang dipakai PumpSwap saat penarikan).
export const INCINERATOR = '1nc1nerator11111111111111111111111111111111';

export async function checkLp(mint, pairAddress, pool, rpc) {
  if (!pool?.lpMint) return { lpStatus: 'tidak terbaca', lpWhy: 'alamat token LP tidak ada di akun pool' };
  try {
    const sup = (await rpc('getTokenSupply', [pool.lpMint]))?.value;
    if (!sup) return { lpStatus: 'tidak terbaca', lpWhy: 'supply token LP tidak terbaca' };
    const circulating = BigInt(sup.amount ?? 0);
    const field = BigInt(pool.lpSupplyRaw || 0);
    const total = field > circulating ? field : circulating;
    if (circulating === 0n) return { lpStatus: 'aman', lpWhy: 'token LP sudah dibakar semua', lpWalletPct: 0, lpBurnedPct: 100 };
    const largest = (await rpc('getTokenLargestAccounts', [pool.lpMint]))?.value || [];
    const infos = largest.length ? (await rpc('getMultipleAccounts', [largest.map((a) => a.address), { encoding: 'jsonParsed' }]))?.value || [] : [];
    const safeOwners = new Set([poolAuthority(mint), pairAddress, INCINERATOR]);
    let walletRaw = 0n;
    let topWalletRaw = 0n;
    let topWallet = null;
    for (let i = 0; i < largest.length; i++) {
      const owner = infos[i]?.data?.parsed?.info?.owner || null;
      if (!owner) return { lpStatus: 'tidak terbaca', lpWhy: 'pemilik token LP tidak terbaca' };
      if (safeOwners.has(owner)) continue;
      const amt = BigInt(largest[i].amount ?? 0);
      walletRaw += amt;
      if (amt > topWalletRaw) { topWalletRaw = amt; topWallet = owner; }
    }
    const pct = (x) => (total > 0n ? Number((x * 10000n) / total) / 100 : 0);
    const lpBurnedPct = total > 0n ? Math.max(0, 100 - pct(circulating)) : 0;
    return { lpStatus: 'diperiksa', lpWalletPct: pct(walletRaw), lpTopWalletPct: pct(topWalletRaw), lpTopWallet: topWallet, lpBurnedPct };
  } catch (e) {
    return { lpStatus: 'tidak terbaca', lpWhy: String(e?.message || e).slice(0, 120) };
  }
}

// Hasil: { ok, why, pool }. ok = false kalau pool-nya bukan pool resmi pump.fun.
export function judgePool(mint, account) {
  if (account?.owner !== PUMPSWAP_PROGRAM) return { ok: false, why: 'pool bukan PumpSwap', pool: null };
  const pool = account.data?.[0] ? parsePool(account.data[0]) : null;
  if (!pool) return { ok: false, why: 'isi pool tidak terbaca', pool: null };
  if (pool.baseMint !== mint) return { ok: false, why: 'pool terbalik, dibuat sendiri (bukan hasil lulus pump.fun)', pool: null };
  if (pool.creator !== poolAuthority(mint)) return { ok: false, why: 'pool dibuat wallet pribadi, likuiditas bisa dicabut', pool };
  return { ok: true, why: '', pool };
}

// virtual_quote_reserves (i128 bertanda, offset 245 di akun Pool). Harga PumpSwap dihitung dari
// isi vault quote + angka ini. Akun pool lama yang belum punya kolom ini = 0.
export function virtualQuoteReserves(base64) {
  const buf = Buffer.from(base64 || '', 'base64');
  if (buf.length < 243) return null;
  if (buf.length < 261) return 0n;
  return (buf.readBigInt64LE(253) << 64n) + buf.readBigUInt64LE(245);
}
