// Daftar smart wallet, rapor tiap wallet, dan siapa yang berhak bersuara.
import { readFileSync } from 'node:fs';
import { createPump, parsePump, parsePasted } from './pump.js';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
// Alamat Solana yang sah: base58 dengan isi tepat 32 byte
export function validAddress(s) {
  if (!BASE58.test(s)) return false;
  let n = 0n;
  for (const ch of s) n = n * 58n + BigInt(ABC.indexOf(ch));
  let len = 0;
  for (let x = n; x > 0n; x >>= 8n) len++;
  return len + s.match(/^1*/)[0].length === 32;
}
// Dari alamat langsung atau link yang memuat alamat (pump.fun/profile/..., solscan.io/account/...)
export function parseAddress(input) {
  const s = String(input || '').trim();
  const m = s.match(/(?:profile|account|address)\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/)?.[1] || s;
  return validAddress(m) ? m : null;
}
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
    for (const w of db.prepare("SELECT address, name, status, why FROM wallets WHERE removed = 0 AND status != 'blacklist'").all()) {
      const r = report(w.address, now);
      const why = notCore(r);
      const st = w.status === 'ramai' ? 'ramai' : why ? 'cadangan' : 'inti';
      if (st !== w.status) log(`[WALLET] ${w.name}: ${w.status} -> ${st} ${why}`);
      set.run(st, st === 'ramai' ? w.why : why, JSON.stringify(r), w.address);
    }
  }
  // Catatan mengikuti satu wallet di Jalur 1 (dihitung ulang dari nol kalau pernah dikeluarkan dari blacklist)
  function followed(address) {
    const r = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(proceeds - size), 0) pnl FROM positions WHERE jalur = 'solo' AND status = 'closed' AND wallets = ? AND opened_at > COALESCE((SELECT follow_since FROM wallets WHERE address = ?), 0)").get(JSON.stringify([address]), address);
    return { n: r.n, pnl: r.pnl, dropped: r.n >= cfg.rules.solo.dropAfter && r.pnl < 0 };
  }
  // Wallet yang rugi setelah cukup sering diikuti: tidak dihapus, tapi ditandai supaya selalu dikenali
  function blacklist(now = Date.now()) {
    const list = [];
    for (const { a } of db.prepare("SELECT DISTINCT json_extract(p.wallets, '$[0]') a FROM positions p JOIN wallets w ON w.address = json_extract(p.wallets, '$[0]') WHERE p.jalur = 'solo' AND p.status = 'closed' AND w.status != 'blacklist'").all()) {
      const f = followed(a);
      if (!f.dropped) continue;
      db.prepare("UPDATE wallets SET status = 'blacklist', blacklist_at = ?, why = ? WHERE address = ?").run(now, `diikuti ${f.n} kali, total rugi $${Math.abs(f.pnl).toFixed(2).replace('.', ',')}`, a);
      log(`[WALLET] ${a.slice(0, 6)} masuk blacklist`);
      list.push(a);
    }
    return list;
  }
  const release = (a, now = Date.now()) => db.prepare("UPDATE wallets SET status = 'cadangan', why = '', blacklist_at = NULL, follow_since = ?, removed = 0, next_poll = 0, last_sig = NULL WHERE address = ? AND status = 'blacklist'").run(now, a).changes > 0;

  // Keterangan untuk alamat yang ditempel pemilik, sebelum dan saat ditambahkan
  function look(input) {
    const address = parseAddress(input);
    if (!address) return { ok: false, kind: 'salah', text: /pump\.fun|^https?:|^@?\w{2,31}$/i.test(String(input).trim()) ? 'Link atau nama itu tidak memuat alamat wallet. Tempel alamat wallet-nya langsung.' : 'Itu bukan alamat wallet Solana.' };
    if (/pump$/.test(address)) return { ok: false, kind: 'salah', text: 'Itu alamat koin, bukan wallet.' };
    const w = db.prepare('SELECT name, status, why, removed, blacklist_at FROM wallets WHERE address = ?').get(address);
    if (w?.status === 'blacklist') return { ok: false, kind: 'blacklist', address, name: w.name, at: w.blacklist_at, text: `${w.name} ada di blacklist: ${w.why}.` };
    if (w && !w.removed) return { ok: false, kind: 'ada', address, name: w.name, text: `${w.name} sudah dipantau.` };
    if (w) return { ok: true, kind: 'pernah', address, name: w.name, text: `${w.name} pernah kamu hapus. Boleh ditambahkan lagi.` };
    return { ok: true, kind: 'baru', address, text: 'Wallet baru, belum pernah dimasukkan.' };
  }
  // Seperti look, tapi link profil pump.fun dibuka dulu untuk mendapat alamat wallet-nya
  const pump = createPump({ fetchImpl, log });
  async function cek(input) {
    const t = parsePasted(input);
    if (t) { const l = look(t.address); return l.address ? { ...l, pump: t, text: `Profil pump.fun: ${t.name || 'tanpa nama'}, wallet ${t.address.slice(0, 4)}…${t.address.slice(-4)}. ${l.text}` } : l; }
    const p = parseAddress(input) ? null : parsePump(input);
    if (!p) return look(input);
    const u = await pump(p);
    if (u.missing) return { ok: false, kind: 'salah', text: 'Profil pump.fun itu tidak ditemukan.' };
    // Pump.fun menolak server kita: browser pemilik yang membuka datanya
    if (u.error && u.id) return { ok: false, kind: 'tolak', pid: u.id, text: 'Pump.fun tidak mengizinkan server kita membuka profil ini.' };
    if (u.error) return { ok: false, kind: 'salah', text: 'Pump.fun sedang tidak bisa dibuka dari server. Coba lagi sebentar, atau tempel alamat wallet-nya.' };
    const l = look(u.address);
    if (!l.address) return l;
    return { ...l, image: u.image, pump: { name: u.name, followers: u.followers }, text: `Profil pump.fun: ${u.name || 'tanpa nama'}, ${u.followers.toLocaleString('id-ID')} pengikut, wallet ${u.address.slice(0, 4)}…${u.address.slice(-4)}. ${l.text}` };
  }
  async function tambah(input, name) {
    const c = await cek(input);
    if (!c.ok) return { error: c.text, kind: c.kind };
    const r = addOne(c.address, String(name || '').trim() || (c.kind === 'baru' ? c.pump?.name : ''));
    if (r.ok && c.image) db.prepare('UPDATE wallets SET image = ? WHERE address = ?').run(c.image, c.address);
    return r;
  }
  function addOne(input, name) {
    const l = look(input);
    if (!l.ok) return { error: l.text, kind: l.kind };
    if (db.prepare("SELECT COUNT(*) n FROM wallets WHERE removed = 0 AND status != 'blacklist'").get().n >= cfg.maxWallets) return { error: `Sudah ${cfg.maxWallets} wallet. Hapus satu dulu.` };
    const label = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (l.kind === 'pernah') db.prepare("UPDATE wallets SET removed = 0, next_poll = 0, last_sig = NULL, name = COALESCE(NULLIF(?, ''), name) WHERE address = ?").run(label, l.address);
    else addMany([{ address: l.address, name: label }]);
    return { ok: true, name: label || l.name || l.address.slice(0, 6) };
  }
  const coreCount = () => db.prepare("SELECT COUNT(*) n FROM wallets WHERE removed = 0 AND status = 'inti'").get().n;
  // Selama ikut otomatis, semua wallet diikuti; penyaringnya hanya blacklist
  const trial = () => cfg.rules.auto || coreCount() < cfg.core.trialUntil;
  const remove = (a) => db.prepare('UPDATE wallets SET removed = 1 WHERE address = ?').run(a).changes > 0;

  // Pasangan wallet yang berulang kali beli hampir bersamaan: kemungkinan satu orang
  function links(now = Date.now()) {
    return new Set(db.prepare(`SELECT a.wallet || '|' || b.wallet k FROM entries a JOIN entries b ON a.mint = b.mint AND a.wallet < b.wallet
      AND ABS(a.buy_ts - b.buy_ts) <= ? WHERE a.buy_ts >= ? GROUP BY 1 HAVING COUNT(*) >= ?`)
      .all(cfg.signal.linkSec * 1000, now - 30 * 86400e3, cfg.signal.linkCoins).map((r) => r.k));
  }
  return { seed, sync, addMany, report, notCore, refresh, trial, coreCount, remove, links, followed, blacklist, release, look, addOne, cek, tambah };
}
