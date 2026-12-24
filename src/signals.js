// SATU-SATUNYA INDIKATOR: berapa smart wallet INDEPENDEN yang membeli koin ini dan masih memegangnya.
import { parse, wibStart } from './db.js';

export function createSignals(db, cfg, wallets) {
  const s = cfg.signal;
  let linkSet = new Set(), linkAt = 0;

  function voicesOf(mint, now = Date.now()) {
    if (now - linkAt > 3600e3) { linkSet = wallets.links(now); linkAt = now; }
    const trial = wallets.trial();
    const rows = db.prepare(`SELECT e.*, (SELECT MAX(t.ts) FROM trades t WHERE t.wallet = e.wallet AND t.mint = e.mint AND t.side = 'beli') last_buy, w.name, w.image, w.status, w.report FROM entries e JOIN wallets w ON w.address = e.wallet
      WHERE e.mint = ? AND e.buy_ts >= ? AND w.removed = 0 ORDER BY e.buy_ts`).all(mint, now - s.windowMs);
    const list = rows.map((r) => {
      const soldPct = r.bought > 0 ? Math.min(100, (r.sold / r.bought) * 100) : 0;
      let skip = '';
      if (r.status === 'ramai') skip = 'terlalu ramai';
      else if (r.usd_in > 0 && r.usd_in < s.minBuyUsd) skip = 'receh';
      else if (r.status !== 'inti' && !trial) skip = 'cadangan';
      return { wallet: r.wallet, name: r.name, image: r.image, status: r.status, at: r.buy_ts, lastBuy: r.last_buy || r.buy_ts, slot: r.slot, usd: r.usd_in, price: r.usd_in > 0 && r.bought > 0 ? r.usd_in / r.bought : null,
        soldPct, holding: soldPct < s.soldOutPct, skip, report: parse(r.report, {}) };
    });
    // Gabungkan yang kemungkinan satu orang
    const group = list.map((_, i) => i);
    const root = (i) => (group[i] === i ? i : root(group[i]));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const [a, b] = [list[i], list[j]];
      const key = a.wallet < b.wallet ? `${a.wallet}|${b.wallet}` : `${b.wallet}|${a.wallet}`;
      if ((a.slot && b.slot && Math.abs(a.slot - b.slot) <= s.sameSlot) || linkSet.has(key)) group[root(j)] = root(i);
    }
    const seen = new Set();
    list.forEach((v, i) => {
      if (v.skip) return;
      const g = root(i);
      if (!v.holding) v.skip = 'sudah jual';
      else if (seen.has(g)) v.skip = 'satu kelompok';
      else seen.add(g);
    });
    const counted = list.filter((v) => !v.skip);
    return { list, counted, n: counted.length, trial };
  }

  const cap = (n) => s.caps.find(([min]) => n >= min)?.[1] || null;

  // Pengaman koin. '' = boleh dinilai Haiku
  function blocked(snap) {
    if (!snap) return 'menunggu data harga';
    if (snap.rugged) return 'likuiditas sudah dicabut';
    if (snap.dexId !== 'pumpswap') return 'belum lulus dari pump.fun';
    if (snap.liquidityUsd < cfg.gate.minLiquidityUsd) return 'likuiditas terlalu tipis';
    const sells = snap.txns24h - snap.buys24h;
    if (snap.buys24h >= cfg.gate.honeypotBuys && sells / snap.buys24h < cfg.gate.honeypotSellRatio) return 'nyaris tidak ada yang bisa jual (honeypot)';
    return '';
  }

  // Catatan mengikuti satu wallet di Jalur 1
  function followed(wallet) {
    const r = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(proceeds - size), 0) pnl FROM positions WHERE jalur = 'solo' AND status = 'closed' AND wallets = ?").get(JSON.stringify([wallet]));
    return { n: r.n, pnl: r.pnl, dropped: r.n >= cfg.rules.solo.dropAfter && r.pnl < 0 };
  }

  // Jalur masuk untuk satu koin. why = '' berarti semua syarat lolos dan Haiku boleh ditanya.
  function route(coin, v, now = Date.now()) {
    const R = cfg.rules;
    if (!v.n) return { jalur: null, why: 'tidak ada smart wallet yang masih memegang' };
    const jalur = v.n === 1 ? 'solo' : 'bersama';
    const no = (why) => ({ jalur, why });
    const stop = blocked(coin?.snap);
    if (stop) return no(stop);
    const prices = v.counted.map((x) => x.price).filter((x) => x > 0);
    if (!prices.length || !(coin.price > 0)) return no('harga beli mereka tidak terbaca');
    const premium = (coin.price / (prices.reduce((a, b) => a + b, 0) / prices.length) - 1) * 100;
    if (jalur === 'solo') {
      const w = v.counted[0], r = R.solo;
      if (w.usd < r.minBuyUsd) return no(`belinya hanya $${Math.round(w.usd)}, minimal $${r.minBuyUsd}`);
      if (now - w.lastBuy > r.maxAgeMs) return no(`pembelian sudah lewat ${r.maxAgeMs / 60e3} menit`);
      if (coin.snap.liquidityUsd < r.minLiquidityUsd) return no(`likuiditas di bawah $${r.minLiquidityUsd / 1000}K`);
      if (w.report?.holdMs != null && w.report.holdMs < r.minHoldMs) return no(`${w.name} biasa jual-beli terlalu cepat`);
      if (followed(w.wallet).dropped) return no(`${w.name} berhenti diikuti karena hasilnya rugi`);
    }
    if (premium > R[jalur].maxPremiumPct) return no(`harga sudah ${Math.round(premium)}% di atas harga beli mereka, maksimal ${R[jalur].maxPremiumPct}%`);
    const lost = db.prepare("SELECT COALESCE(SUM(proceeds - size), 0) p FROM positions WHERE status = 'closed' AND closed_at >= ?").get(wibStart(now)).p;
    if (lost <= -R.dailyLossUsd) return no(`rugi hari ini sudah $${Math.round(-lost)}, berhenti sampai besok`);
    const open = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(jalur = 'solo'), 0) solo FROM positions WHERE status = 'open'").get();
    if (open.n >= cfg.paper.maxOpen) return no(`sudah ${cfg.paper.maxOpen} posisi terbuka`);
    if (jalur === 'solo' && open.solo >= R.solo.maxOpen) return no(`sudah ${R.solo.maxOpen} posisi ikut satu wallet`);
    return { jalur, why: '' };
  }

  function board(now = Date.now()) {
    const mints = db.prepare('SELECT mint, MAX(buy_ts) t FROM entries WHERE buy_ts >= ? GROUP BY mint ORDER BY t DESC LIMIT 400').all(now - s.windowMs);
    const coin = db.prepare('SELECT * FROM coins WHERE mint = ?');
    return mints.map(({ mint, t }) => {
      const c = coin.get(mint);
      const snap = parse(c?.snap);
      const v = voicesOf(mint, now);
      return { mint, symbol: c?.symbol || '', name: c?.name || '', price: c?.price, mcap: c?.mcap, snap, lastBuy: t, voices: v, cap: cap(v.n), blocked: blocked(snap) };
    }).sort((a, b) => b.voices.n - a.voices.n || b.lastBuy - a.lastBuy);
  }
  return { voicesOf, board, cap, blocked, route, followed };
}
