// Halaman satu koin: posisi & PnL tiap smart wallet, riwayat transaksi, dan grafik.
import { parse } from './db.js';

// Posisi satu wallet. Token yang sudah dipunya SEBELUM dipantau tidak ikut dihitung:
// kalau yang dijual lebih banyak dari yang terlihat dibeli, hasil jualnya diambil sebanding.
export function position(e, price, complete = true) {
  const share = e.sold > e.bought && e.sold > 0 ? e.bought / e.sold : 1;
  const out = e.usd_out * share;
  const left = Math.max(0, e.bought - e.sold);
  const value = price > 0 ? left * price : null;
  const known = complete && e.usd_in > 0 && value != null;
  const pnl = known ? out + value - e.usd_in : null;
  const soldPct = e.bought > 0 ? Math.min(100, (e.sold / e.bought) * 100) : 0;
  return { usdIn: e.usd_in || null, usdOut: out, value, pnl, pnlPct: known ? (pnl / e.usd_in) * 100 : null, avg: e.usd_in > 0 && e.bought > 0 ? e.usd_in / e.bought : null, soldPct, closed: soldPct >= 99 };
}

export function createDetail(db, market) {
  let lastFresh = new Map();
  return async function detail(mint, now = Date.now()) {
    const rows = db.prepare(`SELECT e.*, w.name, w.status, w.image, w.x FROM entries e JOIN wallets w ON w.address = e.wallet WHERE e.mint = ? AND w.removed = 0`).all(mint);
    if (!rows.length) return null; // hanya koin yang pernah dibeli smart wallet
    let c = db.prepare('SELECT * FROM coins WHERE mint = ?').get(mint);
    if (now - (c?.at || 0) > 4e3 && now - (lastFresh.get(mint) || 0) > 4e3) {
      if (lastFresh.size > 500) lastFresh = new Map();
      lastFresh.set(mint, now);
      // Sudah punya harga: tampilkan dulu, harga baru menyusul di belakang. Belum punya: tunggu sebentar.
      const job = market.refresh([mint]).catch(() => {});
      if (!c) { await job; c = db.prepare('SELECT * FROM coins WHERE mint = ?').get(mint); }
    }
    const snap = parse(c?.snap, {});
    const trades = db.prepare('SELECT t.sig, t.wallet, t.side, t.ts, t.amount, t.usd, w.name, w.image FROM trades t JOIN wallets w ON w.address = t.wallet WHERE t.mint = ? AND w.removed = 0 ORDER BY t.ts DESC LIMIT 200').all(mint);
    const unknown = new Set(trades.filter((t) => t.usd == null).map((t) => t.wallet));
    return {
      coin: { mint, symbol: c?.symbol || '', name: c?.name || '', price: c?.price || null, mcap: c?.mcap || null, at: c?.at || null, image: snap.imageUrl || '', url: snap.pairUrl || '', liq: snap.liquidityUsd ?? null, vol24: snap.volume24hUsd ?? null,
        pc1h: snap.priceChange1h ?? null, pc24h: snap.priceChange24h ?? null, born: snap.pairCreatedAt || null, dex: snap.dexId || '', x: snap.twitter || '', web: snap.website || '', tg: snap.telegram || '' },
      wallets: rows.map((e) => ({ wallet: e.wallet, name: e.name, status: e.status, image: e.image, x: e.x, first: e.buy_ts, last: Math.max(e.buy_ts, e.last_sell || 0), ...position(e, c?.price, !unknown.has(e.wallet)) }))
        .sort((a, b) => (b.value || 0) - (a.value || 0) || b.last - a.last),
      trades,
      haiku: db.prepare('SELECT at, voices, action, label, reason, flags, invalid, outcome FROM journal WHERE mint = ? ORDER BY id DESC').all(mint).map((j) => ({ ...j, flags: parse(j.flags, []) })),
    };
  };
}

// Grafik lilin dari GeckoTerminal (gratis, batasnya ketat): disimpan sebentar dan dipakai bersama semua pengunjung
const TF = { '1j': ['minute', 1, 60, 30e3], '6j': ['minute', 5, 72, 60e3], '1h': ['minute', 15, 96, 90e3], '1m': ['hour', 1, 168, 300e3] };
export function createChart(db, fetchImpl = fetch) {
  const cache = new Map();
  let calls = [];
  return async function chart(mint, tf, now = Date.now()) {
    if (!Object.hasOwn(TF, tf)) return null;
    const pool = parse(db.prepare('SELECT snap FROM coins WHERE mint = ?').get(mint)?.snap, {}).pairAddress;
    if (!pool) return { candles: [] };
    const [unit, agg, limit, ttl] = TF[tf];
    const key = pool + tf;
    const hit = cache.get(key);
    if (hit && now - hit.at < ttl) return hit.p;
    calls = calls.filter((t) => now - t < 60e3);
    if (calls.length >= 20) return hit ? hit.p : { candles: [], busy: true };
    calls.push(now);
    const p = (async () => {
      try {
        const r = await fetchImpl(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/${unit}?aggregate=${agg}&limit=${limit}&currency=usd`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const list = (await r.json())?.data?.attributes?.ohlcv_list || [];
        return { step: (unit === 'hour' ? 3600 : 60) * agg, candles: list.map((x) => x.slice(0, 5).map(Number)).filter((x) => x.every(Number.isFinite)).reverse() };
      } catch { const old = hit ? await hit.p : null; return old?.candles.length ? old : { candles: [], busy: true }; }
    })();
    if (cache.size > 300) cache.clear();
    cache.set(key, { at: now, p });
    return p;
  };
}
