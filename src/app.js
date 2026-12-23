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
  const haiku = createHaiku(db, cfg, { fetchImpl, log, onBuy: (j, coin, v) => paper.open(j, coin, v) });

  // Koin ramai suara: segarkan harga, lalu tanya Haiku
  async function hot() {
    const now = Date.now();
    const cand = signals.board(now).filter((c) => c.voices.n >= cfg.signal.minVoices);
    const open = db.prepare("SELECT mint FROM positions WHERE status = 'open'").all().map((r) => r.mint);
    const mints = [...new Set([...open, ...cand.map((c) => c.mint)])];
    if (!mints.length) return;
    await market.refresh(mints);
    for (const c of cand) {
      if (!haiku.wants(c.mint, c.voices.n) || haiku.over()) continue;
      const row = db.prepare('SELECT * FROM coins WHERE mint = ?').get(c.mint);
      if (!row || Date.now() - row.at > 60e3) continue; // jangan memutuskan dengan harga basi
      const snap = parse(row.snap);
      const v = signals.voicesOf(c.mint);
      if (signals.blocked(snap) || !haiku.wants(c.mint, v.n)) continue;
      haiku.judge({ ...row, snap }, v, signals.cap(v.n));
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
    db.prepare('UPDATE wallets SET profile_at = 0 WHERE image IS NULL').run();
    try { await market.refreshSol(); } catch {}
    scanner.start();
    loop('sol', market.refreshSol, 60e3);
    loop('panas', hot, 15e3);
    loop('harga', async () => { await market.refresh(market.tracked()); market.tidy(); }, 60e3);
    loop('rapor', async () => { wallets.refresh(); haiku.testLessons(); }, 5 * 60e3)();
    loop('profil', wallets.profile, 4000);
    loop('sumber', wallets.sync, cfg.walletSyncMs);
    loop('evaluasi', async () => {
      const hm = new Date(Date.now() + 7 * 3600e3).toISOString().slice(11, 16);
      if (hm >= cfg.haiku.evalAt) await haiku.evaluate();
    }, 10 * 60e3);
    // Denyut tiap 10 menit di log server, supaya gangguan mudah dilacak
    setInterval(() => { const n = (s) => db.prepare(s).get().n; log(`[DENYUT] rpc ${rpc.stats().used} · dicek ${n('SELECT COUNT(*) n FROM wallets WHERE removed = 0 AND last_poll > 0')} · gagal ${n('SELECT COUNT(*) n FROM wallets WHERE error IS NOT NULL')} · ramai ${n("SELECT COUNT(*) n FROM wallets WHERE status = 'ramai'")} · antre ${n('SELECT COUNT(*) n FROM queue')} · transaksi ${n('SELECT COUNT(*) n FROM trades')} · jurnal ${n('SELECT COUNT(*) n FROM journal')}`); }, 10 * 60e3);
    log(`jalan · Haiku ${haiku.enabled ? 'aktif' : 'BELUM aktif (ANTHROPIC_API_KEY kosong)'}`);
  }
  const detail = createDetail(db, market);
  const chart = createChart(db, fetchImpl);
  return { detail, chart, cfg, db, wallets, signals, paper, market, rpc, scanner, haiku, hot, start };
}
