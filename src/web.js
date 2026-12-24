import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { parse } from './db.js';
import { topTrades } from './detail.js';

const PAGES = new Set(['/', '/wallet', '/jurnal', '/belajar', '/paper']);

export function createWeb(app) {
  const { cfg, db, wallets, signals, paper, rpc, haiku, detail, chart } = app;
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const API = { '/': 'koin', '/wallet': 'wallet', '/jurnal': 'jurnal', '/belajar': 'belajar', '/paper': 'paper' };
  const font = readFileSync(new URL('../public/huruf.woff2', import.meta.url));
  let fails = [];

  const openOf = db.prepare("SELECT COUNT(*) n FROM positions WHERE jalur = 'solo' AND status = 'open' AND wallets = ?");
  const lastOf = db.prepare('SELECT action, label, reason, at, voices FROM journal WHERE mint = ? ORDER BY id DESC LIMIT 1');
  const slim = (v) => ({ name: v.name, image: v.image, wallet: v.wallet, status: v.status, at: v.at, usd: v.usd, soldPct: v.soldPct, skip: v.skip });
  const views = {
    koin: () => ({ windowMs: cfg.signal.windowMs, saldo: paper.view().summary, top: topTrades(db), coins: signals.board().slice(0, 80).map((c) => ({
      mint: c.mint, symbol: c.symbol, name: c.name, mcap: c.mcap, pc1h: c.snap?.priceChange1h ?? null, liq: c.snap?.liquidityUsd ?? null, vol: c.snap?.volume24hUsd ?? null, born: c.snap?.pairCreatedAt || null, image: c.snap?.imageUrl || '', url: c.snap?.pairUrl || '', n: c.voices.n, cap: c.cap, blocked: c.blocked, voices: c.voices.list.map(slim), haiku: lastOf.get(c.mint) || null })) }),
    wallet: () => ({ core: cfg.core, solo: cfg.rules.solo, wallets: db.prepare("SELECT address, name, image, x, status, why, blacklist_at, report, last_trade_at, last_poll, error FROM wallets WHERE removed = 0 ORDER BY status = 'inti' DESC, status = 'blacklist', status = 'ramai', last_trade_at DESC").all().map((w) => ({ ...w, report: parse(w.report), ikut: { ...wallets.followed(w.address), open: openOf.get(JSON.stringify([w.address])).n } })) }),
    jurnal: () => ({ rows: db.prepare('SELECT id, mint, (SELECT json_extract(snap, \'$.imageUrl\') FROM coins c WHERE c.mint = journal.mint) image, symbol, name, at, voices, action, label, reason, flags, invalid, p0, mcap, peak, outcome FROM journal ORDER BY id DESC LIMIT 200').all().map((j) => ({ ...j, flags: parse(j.flags, []) })) }),
    belajar: () => ({ stats: haiku.stats(), usage: haiku.usage(), model: cfg.haiku.model, cfg: { minSamples: cfg.haiku.minSamples, trial: cfg.haiku.lessonTrial, evalAt: cfg.haiku.evalAt },
      lessons: db.prepare("SELECT * FROM lessons ORDER BY status = 'dibuang', id DESC").all(), reports: db.prepare('SELECT day, summary FROM reports ORDER BY day DESC LIMIT 14').all() }),
    paper: () => ({ ...paper.view(), images: Object.fromEntries(db.prepare("SELECT p.mint, json_extract(c.snap, '$.imageUrl') i FROM positions p JOIN coins c ON c.mint = p.mint").all().map((r) => [r.mint, r.i])), rules: cfg.paper, masuk: cfg.rules }),
  };
  // Kenapa koin ini (belum) boleh dinilai Haiku
  const aturan = (mint) => { const c = db.prepare('SELECT * FROM coins WHERE mint = ?').get(mint); return signals.route({ ...c, snap: parse(c?.snap) }, signals.voicesOf(mint)); };
  const status = () => ({
    haiku: !haiku.enabled ? 'mati' : haiku.trouble() ? 'gagal' : haiku.over() ? 'batas' : 'aktif', rpc: rpc.stats(), trial: wallets.trial(), trialUntil: cfg.core.trialUntil, auto: cfg.rules.auto, dropAfter: cfg.rules.solo.dropAfter, core: wallets.coreCount(),
    wallets: db.prepare("SELECT COUNT(*) n FROM wallets WHERE removed = 0 AND status != 'blacklist'").get().n, checked: db.prepare('SELECT COUNT(*) n FROM wallets WHERE removed = 0 AND last_poll > 0').get().n,
    lastPoll: db.prepare('SELECT MAX(last_poll) t FROM wallets').get().t || 0, canEdit: !!cfg.adminPin,
  });

  function pinOk(pin) {
    const now = Date.now();
    fails = fails.filter((t) => now - t < 10 * 60e3);
    if (!cfg.adminPin || fails.length >= 10) return false; // 10 kali salah = terkunci 10 menit
    const a = Buffer.from(String(pin || '')), b = Buffer.from(cfg.adminPin);
    const ok = a.length === b.length && timingSafeEqual(a, b);
    if (!ok) fails.push(now);
    return ok;
  }
  const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => {
    let out = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const head = { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra };
    if (typeof out === 'string' && out.length > 1024 && /\bgzip\b/.test(res.req?.headers['accept-encoding'] || '')) { out = gzipSync(out, { level: 5 }); head['content-encoding'] = 'gzip'; head.vary = 'accept-encoding'; }
    res.writeHead(code, head);
    res.end(out);
  };
  // Hasil tiap tampilan dipakai bersama selama 2 detik, supaya banyak permintaan tidak menghitung ulang
  const memo = new Map();
  const view = (k) => { const h = memo.get(k); if (h && Date.now() - h.at < 2000) return h.v; const v = { status: status(), ...views[k]() }; memo.set(k, { at: Date.now(), v }); return v; };
  // Halaman dikirim sekaligus dengan datanya, jadi langsung terisi tanpa permintaan kedua
  const page = (data) => html.replace('/*AWAL*/null', () => (data ? JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '') : 'null'));
  async function readBody(req) {
    let s = '';
    for await (const c of req) { s += c; if (s.length > 1e4) throw new Error('terlalu besar'); }
    return JSON.parse(s || '{}');
  }

  return createServer(async (req, res) => {
    try {
      const { pathname, searchParams } = new URL(req.url, 'http://x');
      if (req.method === 'GET') {
        if (PAGES.has(pathname)) return send(res, 200, page(view(API[pathname])), 'text/html; charset=utf-8');
        const mint = pathname.match(/^\/koin\/([1-9A-HJ-NP-Za-km-z]{3,50})$/)?.[1];
        if (mint) { const d = await detail(mint); return send(res, 200, page(d && { status: status(), aturan: aturan(mint), ...d }), 'text/html; charset=utf-8'); }
        if (pathname === '/huruf.woff2') return send(res, 200, font, 'font/woff2', { 'cache-control': 'public, max-age=31536000, immutable' });
        if (pathname === '/sehat') return send(res, 200, 'ok', 'text/plain');
        if (pathname === '/api/cek-wallet') return send(res, 200, await wallets.cek(String(searchParams.get('a') || '').slice(0, 4000)));
        if (pathname === '/api/cari') {
          const k = '%' + String(searchParams.get('q') || '').trim().slice(0, 50).replace(/[\\%_]/g, '\\$&') + '%';
          if (k.length < 3) return send(res, 200, { coins: [], wallets: [] });
          return send(res, 200, {
            coins: db.prepare("SELECT mint, symbol, name, mcap, json_extract(snap, '$.imageUrl') image FROM coins c WHERE (symbol LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR mint LIKE ? ESCAPE '\\') AND EXISTS (SELECT 1 FROM entries e WHERE e.mint = c.mint) ORDER BY at DESC LIMIT 20").all(k, k, k),
            wallets: db.prepare("SELECT address, name, image, last_trade_at FROM wallets WHERE removed = 0 AND (name LIKE ? ESCAPE '\\' OR address LIKE ? ESCAPE '\\') LIMIT 10").all(k, k),
          });
        }
        if (pathname === '/api/detail') {
          const d = await detail(String(searchParams.get('mint') || ''));
          return d ? send(res, 200, { status: status(), aturan: aturan(d.coin.mint), ...d }) : send(res, 404, { error: 'Koin ini belum pernah dibeli smart wallet.' });
        }
        if (pathname === '/api/grafik') {
          const g = await chart(String(searchParams.get('mint') || ''), String(searchParams.get('tf') || ''));
          return g ? send(res, 200, g) : send(res, 400, { error: 'Rentang tidak dikenal.' });
        }
        const v = pathname.match(/^\/api\/(\w+)$/)?.[1];
        if (v && Object.hasOwn(views, v)) return send(res, 200, view(v));
        if (pathname === '/unduh') {
          const all = Object.fromEntries(['wallets', 'entries', 'journal', 'lessons', 'reports', 'positions'].map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all()]));
          return send(res, 200, all, undefined, { 'content-disposition': 'attachment; filename="smartwallet-data.json"' });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ubah') {
        const b = await readBody(req);
        memo.clear();
        if (!pinOk(b.pin)) return send(res, 403, { error: cfg.adminPin ? 'PIN salah.' : 'ADMIN_PIN belum dipasang di server.' });
        if (b.aksi === 'tambah-wallet') { const r = await wallets.tambah(String(b.id || '').slice(0, 4000), b.nama); return send(res, r.error ? 400 : 200, r); }
        if (b.aksi === 'buka-blacklist') return send(res, 200, { ok: wallets.release(String(b.id || '')) });
        if (b.aksi === 'hapus-wallet') return send(res, 200, { ok: wallets.remove(String(b.id || '')) });
        if (b.aksi === 'buang-pelajaran') return send(res, 200, { ok: db.prepare("UPDATE lessons SET status = 'dibuang', note = 'Dibuang pemilik' WHERE id = ?").run(Number(b.id) || 0).changes > 0 });
        return send(res, 400, { error: 'Aksi tidak dikenal.' });
      }
      send(res, 404, { error: 'Tidak ada.' });
    } catch (e) {
      console.log('web error', e?.message || e);
      if (!res.headersSent) send(res, 500, { error: 'Terjadi kesalahan.' });
    }
  });
}
