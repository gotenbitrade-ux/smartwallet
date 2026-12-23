// Daftar smart wallet, rapor tiap wallet, dan siapa yang berhak bersuara.
import { readFileSync } from 'node:fs';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export function createWallets(db, cfg, { fetchImpl = fetch, log = console.log } = {}) {
  // Hanya menambah. Wallet yang dihapus di sini tidak masuk lagi walau masih ada di sumber.
  const add = db.prepare('INSERT OR IGNORE INTO wallets (address, name, added_at) VALUES (?, ?, ?)');
  const addMany = (list) => {
    let n = 0;
    for (const w of list || []) {
      if (!BASE58.test(w?.address || '')) continue;
      n += Number(add.run(w.address, String(w.name || w.username || '').slice(0, 40) || w.address.slice(0, 6), Date.now()).changes);
    }
    return n;
  };
  const seed = () => addMany(JSON.parse(readFileSync(new URL('../data-awal/wallets.json', import.meta.url))));
  async function sync() {
    if (!cfg.walletSource) return 0;
    try {
      const r = await fetchImpl(cfg.walletSource, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const n = addMany(await r.json());
      if (n) log(`[WALLET] ${n} wallet baru dari MEME INTELLIGENCE`);
      return n;
    } catch (e) { log('sync wallet gagal:', e.message); return 0; }
  }

  // Foto & akun X dari profil publik pump.fun. Satu wallet per panggilan, diperbarui tiap minggu.
  async function profile(now = Date.now()) {
    const w = db.prepare('SELECT address FROM wallets WHERE removed = 0 AND COALESCE(profile_at, 0) < ? ORDER BY profile_at LIMIT 1').get(now - 7 * 86400e3);
    if (!w) return false;
    let image = null, x = null, at = now;
    try {
      const r = await fetchImpl(`https://frontend-api-v3.pump.fun/users/${w.address}`, { headers: { accept: 'application/json, text/plain, */*', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', origin: 'https://pump.fun', referer: 'https://pump.fun/' }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const u = await r.json();
      if (/^https:\/\//.test(u.profile_image || '')) image = String(u.profile_image).slice(0, 400);
      if (/^\w{1,15}$/.test(u.x_username || '')) x = u.x_username;
    } catch (e) { at = now - 7 * 86400e3 + 3600e3; log(`[PROFIL] ${w.address.slice(0, 6)} gagal: ${e.message}`); } // gagal: coba lagi sejam kemudian
    db.prepare('UPDATE wallets SET image = COALESCE(?, image), x = COALESCE(?, x), profile_at = ? WHERE address = ?').run(image, x, at, w.address);
    return true;
  }

  // Rapor 30 hari: hasil kalau kita IKUT membeli saat terlihat, plus untung-rugi wallet itu sendiri
  function report(address, now = Date.now()) {
    const rows = db.prepare('SELECT * FROM entries WHERE wallet = ? AND buy_ts >= ?').all(address, now - cfg.core.days * 86400e3);
    const done = rows.filter((r) => ['menang', 'kalah', 'datar'].includes(r.outcome));
    const win = done.filter((r) => r.outcome === 'menang').length;
    const closed = rows.filter((r) => r.usd_in > 0 && r.sold >= r.bought * 0.9);
    const pnl = closed.map((r) => r.usd_out * (r.sold > r.bought ? r.bought / r.sold : 1) - r.usd_in);
    const total = pnl.reduce((a, b) => a + b, 0);
    return {
      coins: rows.length, done: done.length, win, winRate: done.length ? win / done.length : null,
      closed: closed.length, pnlUsd: Math.round(total), pnlNoBestUsd: Math.round(total - Math.max(0, ...pnl)),
      holdMs: median(closed.filter((r) => r.last_sell).map((r) => r.last_sell - r.buy_ts)),
    };
  }
  // Kenapa belum Inti? '' = lolos
  function notCore(r) {
    const c = cfg.core;
    if (r.done < c.minCoins) return `baru ${r.done} dari ${c.minCoins} koin ada hasilnya`;
    if (r.winRate < c.minWinRate) return `hanya ${Math.round(r.winRate * 100)}% pembeliannya naik 50% dulu`;
    if (r.closed && r.pnlNoBestUsd <= 0) return 'untungnya cuma dari satu koin';
    if (r.holdMs != null && r.holdMs < c.minHoldMs) return 'jual-beli terlalu cepat untuk diikuti';
    return '';
  }
  function refresh(now = Date.now()) {
    const set = db.prepare('UPDATE wallets SET status = ?, why = ?, report = ? WHERE address = ?');
    for (const w of db.prepare('SELECT address, name, status, why FROM wallets WHERE removed = 0').all()) {
      const r = report(w.address, now);
      const why = notCore(r);
      const st = w.status === 'ramai' ? 'ramai' : why ? 'cadangan' : 'inti';
      if (st !== w.status) log(`[WALLET] ${w.name}: ${w.status} -> ${st} ${why}`);
      set.run(st, st === 'ramai' ? w.why : why, JSON.stringify(r), w.address);
    }
  }
  const coreCount = () => db.prepare("SELECT COUNT(*) n FROM wallets WHERE removed = 0 AND status = 'inti'").get().n;
  const trial = () => coreCount() < cfg.core.trialUntil;
  const remove = (a) => db.prepare('UPDATE wallets SET removed = 1 WHERE address = ?').run(a).changes > 0;

  // Pasangan wallet yang berulang kali beli hampir bersamaan: kemungkinan satu orang
  function links(now = Date.now()) {
    return new Set(db.prepare(`SELECT a.wallet || '|' || b.wallet k FROM entries a JOIN entries b ON a.mint = b.mint AND a.wallet < b.wallet
      AND ABS(a.buy_ts - b.buy_ts) <= ? WHERE a.buy_ts >= ? GROUP BY 1 HAVING COUNT(*) >= ?`)
      .all(cfg.signal.linkSec * 1000, now - 30 * 86400e3, cfg.signal.linkCoins).map((r) => r.k));
  }
  return { seed, sync, profile, addMany, report, notCore, refresh, trial, coreCount, remove, links };
}
