// Paper trade milik Haiku: uang virtual, masuk saat Haiku memutuskan BELI, keluar dengan aturan tetap.
import { tx as inTx } from './tx.js';
import { parse } from './db.js';

export function createPaper(db, cfg, signals) {
  const c = cfg.paper;
  db.prepare('INSERT OR IGNORE INTO account VALUES (1, ?, ?)').run(c.startUsd, c.startUsd);
  const cash = () => db.prepare('SELECT cash FROM account').get().cash;
  const setCash = db.prepare('UPDATE account SET cash = ?');
  const net = (p) => p * (1 - c.costPct / 100);
  const impact = (usd, liq) => (liq > 0 ? Math.min(0.5, usd / (liq / 2)) : 0);

  // Mengembalikan alasan kalau tidak jadi masuk, supaya tercatat jelas
  function open(j, coin, voices, now = Date.now()) {
    if (db.prepare('SELECT 1 FROM positions WHERE mint = ?').get(j.mint)) return 'sudah pernah dibeli';
    if (!(coin.price > 0)) return 'harga tidak terbaca';
    if (c.maxOpen != null && db.prepare("SELECT COUNT(*) n FROM positions WHERE status = 'open'").get().n >= c.maxOpen) return `sudah ${c.maxOpen} posisi terbuka`;
    if (j.jalur === 'solo' && cfg.rules.solo.maxOpen != null && db.prepare("SELECT COUNT(*) n FROM positions WHERE status = 'open' AND jalur = 'solo'").get().n >= cfg.rules.solo.maxOpen) return `sudah ${cfg.rules.solo.maxOpen} posisi ikut satu wallet`;
    const size = c.size[j.label] || 0;
    return inTx(db, () => {
      const have = cash();
      if (!size || have < size) return 'saldo tidak cukup';
      // Harga blockchain saat ini, dan tidak pernah lebih murah dari harga beli mereka kalau baru saja terjadi, ditambah dampak pembelian kita di kolam yang tipis, supaya hasilnya tidak terlalu indah.
      const theirs = voices.filter((v) => v.price > 0 && now - (v.lastBuy || v.at) < 120e3).map((v) => v.price);
      const base = Math.max(coin.price, ...theirs);
      const entry = base * (1 + c.costPct / 100 + impact(size, coin.snap?.liquidityUsd));
      setCash.run(have - size);
      db.prepare(`INSERT INTO positions (mint, journal_id, symbol, name, label, reason, wallets, opened_at, entry, mcap, size, tokens, last, peak, jalur, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`)
        .run(j.mint, j.id, coin.symbol || '', coin.name || '', j.label, j.reason, JSON.stringify(voices.map((v) => v.wallet)), now, entry, coin.mcap || 0, size, size / entry, coin.price, coin.price, j.jalur || null);
      return '';
    });
  }

  function onPrice(mint, price, snap, now = Date.now()) {
    const p = db.prepare("SELECT * FROM positions WHERE mint = ? AND status = 'open'").get(mint);
    if (!p || !(price > 0)) return null;
    db.prepare('UPDATE positions SET last = ?, peak = MAX(peak, ?) WHERE id = ?').run(price, price, p.id);
    const pnl = (net(price) / p.entry - 1) * 100;
    let why = '';
    if (pnl >= c.takeProfitPct) why = `Ambil untung +${c.takeProfitPct}%`;
    else if (pnl <= c.stopLossPct) why = `Potong rugi ${c.stopLossPct}%`;
    else if (now - p.opened_at >= c.maxHoldMs) why = `Habis waktu ${c.maxHoldMs / 3600e3} jam`;
    else {
      const ws = parse(p.wallets, []);
      const gone = ws.filter((w) => { const e = db.prepare('SELECT bought, sold FROM entries WHERE wallet = ? AND mint = ?').get(w, mint); return e && e.sold >= e.bought * (cfg.signal.soldOutPct / 100); }).length;
      if (ws.length && (gone / ws.length) * 100 >= c.exitWhenLeftPct) why = `${gone} dari ${ws.length} smart wallet sudah jual`;
    }
    if (!why) return null;
    return inTx(db, () => {
      const got = p.tokens * net(price) * (1 - impact(p.tokens * price, snap?.liquidityUsd));
      db.prepare("UPDATE positions SET status = 'closed', closed_at = ?, exit = ?, proceeds = ?, exit_reason = ? WHERE id = ?").run(now, price, got, why, p.id);
      setCash.run(cash() + got);
      return why;
    });
  }

  function view() {
    const list = db.prepare("SELECT * FROM positions ORDER BY status = 'open' DESC, COALESCE(closed_at, opened_at) DESC LIMIT 300").all().map((p) => {
      const value = p.status === 'open' ? p.tokens * net(p.last) : p.status === 'batal' ? p.size : p.proceeds;
      return { ...p, value, pnl: value - p.size, pnlPct: (value / p.size - 1) * 100, peakPct: (net(p.peak) / p.entry - 1) * 100 };
    });
    const acc = db.prepare('SELECT * FROM account').get();
    // Ringkasan dihitung dari semua posisi, bukan hanya 300 yang ditampilkan
    const openValue = db.prepare("SELECT COALESCE(SUM(tokens * last), 0) v, COUNT(*) n FROM positions WHERE status = 'open'").get();
    const done = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(proceeds > size), 0) win FROM positions WHERE status = 'closed'").get();
    const equity = acc.cash + net(openValue.v);
    const jalur = Object.fromEntries(['solo', 'bersama'].map((k) => [k, db.prepare("SELECT COUNT(*) n, COALESCE(SUM(proceeds > size), 0) win, COALESCE(SUM(proceeds - size), 0) pnl FROM positions WHERE status = 'closed' AND jalur = ?").get(k)]));
    return { list, jalur, summary: { start: acc.start, cash: acc.cash, equity, pnl: equity - acc.start, open: openValue.n, closed: done.n, win: done.win, winRate: done.n ? done.win / done.n : null } };
  }
  return { open, onPrice, view };
}
