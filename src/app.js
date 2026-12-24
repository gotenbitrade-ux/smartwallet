// Merangkai semuanya: pemindai -> suara -> Haiku -> paper trade -> hasil -> belajar
import { config as base } from './config.js';
import { openDb, parse } from './db.js';
import { createRpc } from './rpc.js';
import { createScanner } from './scanner.js';
import { createWallets } from './wallets.js';
import { createSignals } from './signals.js';
import { createMarket } from './market.js';
import { createHaiku } from './haiku.js';
import { createPaper } from './paper.js';
import { createDetail, createChart } from './detail.js';

export function createApp({ cfg = base, db = openDb(cfg.dbPath), fetchImpl = fetch, fetchSnaps, log = (...a) => console.log(new Date().toISOString(), ...a) } = {}) {
  const wallets = createWallets(db, cfg, { fetchImpl, log });
  const signals = createSignals(db, cfg, wallets);
  const paper = createPaper(db, cfg, signals);
  const market = createMarket(db, cfg, { fetchSnaps, onPrice: (m, p, s, now) => { const why = paper.onPrice(m, p, s, now); if (why) log(`[PAPER] ${s.symbol} keluar: ${why}`); } });
  const rpc = createRpc(db, cfg.rpc, { fetchImpl });
  const scanner = createScanner(db, cfg, rpc, { solUsd: market.solUsd, pumpUsd: market.pumpUsd, log });
  const haiku = createHaiku(db, cfg, { fetchImpl, log, onDecision: (j, coin, v) => {
    if (!cfg.rules.auto) return j.action === 'beli' ? paper.open(j, coin, v) : '';
    // Mode ikut otomatis: posisinya sudah terbuka, pendapat Haiku ditempelkan ke posisi itu
    db.prepare('UPDATE positions SET journal_id = ?, reason = ? WHERE mint = ? AND journal_id IS NULL').run(j.id, j.reason, j.mint);
    return '';
  } });

  // Koin ramai suara: segarkan harga, lalu tanya Haiku
  async function hot() {
    const now = Date.now();
    wallets.blacklist(now);
    // Wallet yang sedang diikuti dicek lebih sering, supaya kalau mereka jual, Haiku cepat ikut keluar
    db.prepare(`UPDATE wallets SET next_poll = MIN(next_poll, last_poll + ?) WHERE status != 'ramai' AND error IS NULL AND address IN
      (SELECT j.value FROM positions p, json_each(p.wallets) j WHERE p.status = 'open')`).run(cfg.poll.held);
    const board = signals.board(now);
    const cand = board.filter((c) => c.voices.n >= 1);
    const open = db.prepare("SELECT mint FROM positions WHERE status = 'open'").all().map((r) => r.mint);
    const mints = [...new Set([...open, ...cand.map((c) => c.mint), ...board.slice(0, 90).map((c) => c.mint)])];
    if (!mints.length) return;
    await market.refresh(mints);
    for (const c of cand) {
      if (!cfg.rules.auto && (!haiku.wants(c.mint, c.voices.n) || haiku.over())) continue;
      const row = db.prepare('SELECT * FROM coins WHERE mint = ?').get(c.mint);
      if (!row || Date.now() - row.at > 60e3) continue; // jangan memutuskan dengan harga basi
      const snap = parse(row.snap);
      const v = signals.voicesOf(c.mint);
      const { jalur, why } = signals.route({ ...row, snap }, v);
      if (why) continue;
      if (cfg.rules.auto) {
        const names = v.counted.map((x) => x.name).join(', ');
        const no = paper.open({ mint: c.mint, id: null, label: signals.cap(v.n), jalur, reason: `Ikut otomatis: ${names} masuk.` }, { ...row, snap }, v.counted);
        if (no) { log(`[PAPER] ${row.symbol} tidak jadi masuk: ${no}`); continue; }
        log(`[PAPER] ikut ${names} di ${row.symbol}`);
      }
      if (!haiku.wants(c.mint, v.n) || haiku.over()) continue;
      haiku.judge({ ...row, snap }, v, signals.cap(v.n), { jalur, followed: signals.followed });
    }
  }
  const loop = (name, fn, ms) => {
    let run = false;
    const go = async () => { if (run) return; run = true; try { await fn(); } catch (e) { log(name, 'error', e?.message || e); } finally { run = false; } };
    setInterval(go, ms);
    return go;
  };

  async function start() {
    wallets.seed();
    wallets.sync();
    try { await market.refreshSol(); } catch {}
    scanner.start();
    loop('sol', market.refreshSol, 60e3);
    loop('panas', hot, 15e3);
    loop('harga', async () => { await market.refresh(market.tracked()); market.tidy(); }, 60e3);
    loop('rapor', async () => { wallets.refresh(); haiku.testLessons(); }, 5 * 60e3)();
    loop('sumber', wallets.sync, cfg.walletSyncMs);
    loop('evaluasi', async () => {
      const hm = new Date(Date.now() + 7 * 3600e3).toISOString().slice(11, 16);
      if (hm >= cfg.haiku.evalAt) await haiku.evaluate();
    }, 10 * 60e3);
    // Denyut tiap 10 menit di log server, supaya gangguan mudah dilacak
    setInterval(() => { const n = (s) => db.prepare(s).get().n; log(`[DENYUT] rpc ${rpc.stats().used} · dicek ${n('SELECT COUNT(*) n FROM wallets WHERE removed = 0 AND last_poll > 0')} · gagal ${n('SELECT COUNT(*) n FROM wallets WHERE error IS NOT NULL')} · ramai ${n("SELECT COUNT(*) n FROM wallets WHERE status = 'ramai'")} · antre ${n('SELECT COUNT(*) n FROM queue')} · transaksi ${n('SELECT COUNT(*) n FROM trades')} · jurnal ${n('SELECT COUNT(*) n FROM journal')}`); }, 10 * 60e3);
    haiku.check();
    log(`jalan · Haiku ${haiku.enabled ? 'aktif' : 'BELUM aktif (ANTHROPIC_API_KEY kosong)'}`);
  }
  const detail = createDetail(db, market);
  const chart = createChart(db, fetchImpl);
  return { detail, chart, cfg, db, wallets, signals, paper, market, rpc, scanner, haiku, hot, start };
}
