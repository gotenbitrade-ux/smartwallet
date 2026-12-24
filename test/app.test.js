import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createWeb } from '../src/web.js';
import { readTrades } from '../src/trades.js';
import { settle } from '../src/market.js';
import { position, createChart, topTrades } from '../src/detail.js';

const W = ['A', 'B', 'C', 'D', 'E'].map((x) => x.repeat(40));
const M = 'Koin1pump';
const snap = (price, o = {}) => ({ symbol: 'KOIN', name: 'Koin Uji', priceUsd: price, marketCapUsd: price * 1e9, liquidityUsd: 30000, dexId: 'pumpswap', buys24h: 200, txns24h: 350, pairCreatedAt: Date.now() - 36e5, ...o });
const tx = (o, { tok = 0, sol = 0, slot = 1, ts = Date.now(), mint = M } = {}) => ({ slot, blockTime: Math.floor(ts / 1000), transaction: { message: { accountKeys: [{ pubkey: o }] } },
  meta: { err: null, preBalances: [100e9], postBalances: [100e9 + sol * 1e9], preTokenBalances: [{ owner: o, mint, uiTokenAmount: { uiAmountString: '5000000' } }], postTokenBalances: [{ owner: o, mint, uiTokenAmount: { uiAmountString: String(5000000 + tok) } }] } });

function setup({ answers = [], prices = {}, rules = {}, live } = {}) {
  const cfg = structuredClone(config);
  cfg.rules = { ...cfg.rules, auto: false, dailyLossUsd: 100, solo: { ...cfg.rules.solo, minBuyUsd: 200, minHoldMs: 3e5, maxOpen: 5, dropAfter: 5, maxPremiumPct: 15, minLiquidityUsd: 15000 }, bersama: { maxPremiumPct: 30 }, ...rules };
  cfg.haiku.apiKey = 'uji'; cfg.adminPin = '1234'; cfg.walletSource = '';
  const db = openDb(':memory:');
  const asked = [];
  const fetchImpl = async (url, opt) => {
    assert.match(url, /anthropic/);
    asked.push(JSON.parse(JSON.parse(opt.body).messages[0].content));
    return { ok: true, status: 200, json: async () => ({ usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: JSON.stringify(answers.shift() || { keputusan: 'tidak', label: 'lemah', alasan: 'x' }) }] }) };
  };
  const fetchSnaps = async (ms) => ({ snapshots: new Map(ms.filter((m) => prices[m]).map((m) => [m, prices[m]])), errors: 0 });
  const app = createApp({ cfg, db, fetchImpl, fetchSnaps, live: live || (async (m) => new Map([...m].map(([k, s]) => [k, { ...s, live: true }]))), log: () => {} });
  app.wallets.addMany(W.map((address, i) => ({ address, name: 'w' + i })));
  let n = 0;
  const trade = (w, o) => app.scanner.record({ sig: 's' + n++, wallet: w, ts: Date.now() }, tx(w, o));
  // harga SOL $100
  prices.So11111111111111111111111111111111111111112 = snap(100);
  return { app, cfg, db, asked, prices, trade };
}
const settleQueue = () => new Promise((r) => setTimeout(r, 30));

test('beli, jual, kiriman, dan biaya kecil dibedakan', () => {
  const o = W[0];
  assert.deepEqual(readTrades(tx(o, { tok: 1000, sol: -1 }), o, 100), [{ mint: M, side: 'beli', amount: 1000, usd: 100 }]);
  assert.equal(readTrades(tx(o, { tok: -1000, sol: 2 }), o, 100)[0].side, 'jual');
  assert.equal(readTrades(tx(o, { tok: 1000, sol: 0 }), o, 100).length, 0);
  assert.equal(readTrades(tx(o, { tok: 1000, sol: -0.002 }), o, 100).length, 0);
  assert.equal(readTrades(tx(o, { tok: 1000, sol: -1, mint: 'NVDAx' }), o, 100).length, 0);
});

test('suara: satu blok = satu orang, yang jual dan receh tidak dihitung', async () => {
  const { app, trade } = setup();
  await app.market.refreshSol();
  trade(W[0], { tok: 1e5, sol: -1, slot: 10 });
  trade(W[1], { tok: 1e5, sol: -1, slot: 11 });
  trade(W[2], { tok: 1e5, sol: -1, slot: 50 });
  trade(W[3], { tok: 1e3, sol: -0.05, slot: 90 });
  trade(W[4], { tok: 1e5, sol: -1, slot: 130 });
  assert.equal(app.signals.voicesOf(M).n, 3);
  trade(W[4], { tok: -6e4, sol: 1, slot: 140 });
  const v = app.signals.voicesOf(M);
  assert.equal(v.n, 2);
  assert.deepEqual(v.list.map((x) => x.skip), ['', 'satu kelompok', '', 'receh', 'sudah jual']);
});

test('masuk bersama: 2 wallet = $50, lalu ambil untung', async () => {
  const { app, trade, prices, db, asked } = setup({ answers: [{ keputusan: 'beli', label: 'kuat', alasan: 'dua wallet' }] });
  await app.market.refreshSol();
  prices[M] = snap(0.001);
  trade(W[0], { tok: 1e5, sol: -1, slot: 10 });
  await app.hot(); await settleQueue();
  assert.equal(asked.length, 0);
  trade(W[1], { tok: 1e5, sol: -1, slot: 50 });
  await app.hot(); await settleQueue();
  assert.equal(asked.length, 1);
  const j = db.prepare('SELECT * FROM journal').get();
  assert.equal(j.action, 'beli'); assert.equal(j.label, 'sedang'); assert.equal(j.jalur, 'bersama');
  assert.equal(app.paper.view().summary.cash, 950);
  await app.hot(); await settleQueue();
  assert.equal(asked.length, 1, 'tidak dinilai dua kali');
  prices[M] = snap(0.0022);
  await app.hot();
  const s = app.paper.view().summary;
  assert.equal(s.closed, 1); assert.equal(s.win, 1);
  assert.ok(Math.abs(s.equity - (950 + ((50 / (0.001 * (1.015 + 50 / 15000))) * 0.0022 * 0.985) * (1 - ((50 / (0.001 * (1.015 + 50 / 15000))) * 0.0022) / 15000))) < 1e-6);
  assert.equal(db.prepare('SELECT outcome o FROM journal').get().o, 'menang');
  assert.deepEqual(db.prepare('SELECT outcome o FROM entries').all().map((x) => x.o), ['menang', 'menang']);
});

test('jalur 1: tiap syarat menahan, yang lolos masuk $25 dan ikut keluar', async () => {
  const why = (a) => { const c = a.db.prepare('SELECT * FROM coins').get(); return a.app.signals.route({ ...c, snap: JSON.parse(c.snap) }, a.app.signals.voicesOf(M)); };
  const go = async (o, price = 0.001, s = {}) => { const a = setup({ answers: [{ keputusan: 'beli', alasan: 'ikut' }] }); await a.app.market.refreshSol(); a.prices[M] = snap(price, s); a.trade(W[0], { tok: 3e5, sol: -3, ...o }); await a.app.hot(); await settleQueue(); return a; };
  assert.match(why(await go({ tok: 1e5, sol: -1 })).why, /hanya \$100/);
  assert.match(why(await go({ ts: Date.now() - 11 * 6e4 })).why, /lewat 10 menit/);
  assert.match(why(await go({}, 0.0012)).why, /20% di atas/);
  assert.match(why(await go({}, 0.001, { liquidityUsd: 12000 })).why, /likuiditas/);
  const a = await go({});
  assert.equal(a.asked.length, 1); assert.equal(a.asked[0].jalur, 'ikut satu wallet');
  const p = a.app.paper.view().list[0];
  assert.equal(p.size, 25); assert.equal(p.jalur, 'solo');
  a.trade(W[0], { tok: -2e5, sol: 2 }); await a.app.hot();
  assert.match(a.app.paper.view().list[0].exit_reason, /1 dari 1/);
  assert.equal(a.app.paper.view().jalur.solo.n, 1);
});

test('tambah wallet: baru, dobel, pernah dihapus, blacklist, dan salah tempel', () => {
  const { app, db } = setup();
  const A = '9BMzTpSo4URse1oN666pmexhdjpU1vA5p7LtroCFQdLU';
  const { look, addOne, remove } = app.wallets;
  assert.equal(look(A).kind, 'baru');
  assert.equal(addOne(' https://solscan.io/account/' + A + '?x=1 ', '  Budi  Uji ').name, 'Budi Uji');
  assert.equal(look(A).kind, 'ada'); assert.match(addOne(A).error, /sudah dipantau/);
  remove(A); assert.equal(look(A).kind, 'pernah'); assert.equal(addOne(A).name, 'Budi Uji');
  db.prepare("UPDATE wallets SET status = 'blacklist', why = 'diikuti 5 kali, total rugi $20', blacklist_at = 5 WHERE address = ?").run(A);
  remove(A);
  assert.equal(look(A).kind, 'blacklist', 'tetap dikenali walau sudah dihapus'); assert.match(addOne(A).error, /blacklist: diikuti 5 kali/);
  assert.equal(look('https://pump.fun/profile/aurelius').kind, 'salah');
  assert.match(look('5b5prUum7FHfEhbsAkv2Y5SLxNu8xsg9p6PNhJ2kpump').text, /koin/);
  assert.equal(look('abc').ok, false);
  assert.equal(JSON.parse(JSON.stringify(app.wallets.addMany([{ address: A, name: 'x' }]))), 0);
});

test('ikut otomatis: langsung masuk walau harga melompat, likuiditas kecil, dan Haiku tidak setuju', async () => {
  const rules = { auto: true, solo: { ...config.rules.solo }, bersama: { ...config.rules.bersama } };
  const a = setup({ rules, answers: [{ keputusan: 'tidak', alasan: 'terlalu tinggi' }] });
  await a.app.market.refreshSol(); a.prices[M] = snap(0.002, { liquidityUsd: 5000 });
  a.trade(W[0], { tok: 3e5, sol: -3 }); await a.app.hot(); await settleQueue();
  const p = a.app.paper.view().list[0];
  assert.equal(p.status, 'open'); assert.equal(p.size, 25); assert.equal(p.reason, 'terlalu tinggi'); assert.equal(p.journal_id, 1);
  assert.ok(Math.abs(p.entry - 0.002 * (1 + 0.015 + 25 / 2500)) < 1e-9, 'biaya dan dampak kolam tipis ikut dihitung');
  assert.equal(a.db.prepare('SELECT action x FROM journal').get().x, 'tidak');
  await a.app.hot(); await settleQueue(); assert.equal(a.app.paper.view().list.length, 1); assert.equal(a.asked.length, 1);
  // harga DexScreener tertinggal: pakai harga beli mereka
  const b = setup({ rules }); await b.app.market.refreshSol(); b.prices[M] = snap(0.0004);
  b.trade(W[0], { tok: 3e5, sol: -3 }); await b.app.hot();
  assert.ok(b.app.paper.view().list[0].entry > 0.001);
  // pembelian lama tidak dikejar
  const c = setup({ rules }); await c.app.market.refreshSol(); c.prices[M] = snap(0.001);
  c.trade(W[0], { tok: 3e5, sol: -3, ts: Date.now() - 30 * 6e4 }); await c.app.hot();
  assert.equal(c.app.paper.view().list.length, 0);
});

test('tanpa batas posisi dan rugi harian: berhenti hanya kalau saldo habis', async () => {
  const a = setup({ rules: { auto: true, dailyLossUsd: config.rules.dailyLossUsd, solo: { ...config.rules.solo }, bersama: { ...config.rules.bersama } } });
  a.db.prepare("INSERT INTO positions (mint, wallets, size, proceeds, status, closed_at, jalur) VALUES ('lama', '[]', 500, 0, 'closed', ?, 'bersama')").run(Date.now());
  await a.app.market.refreshSol();
  for (let i = 0; i < 45; i++) { const m = 'K' + i + 'pump'; a.prices[m] = snap(0.001); a.trade(W[i % 5], { tok: 1e5, sol: -1, mint: m, slot: i * 10 }); }
  await a.app.hot(); await settleQueue();
  assert.equal(a.app.paper.view().summary.open, 40); assert.equal(a.app.paper.view().summary.cash, 0);
});

test('harga blockchain dipakai, bukan DexScreener yang tertinggal', async () => {
  const rules = { auto: true, solo: { ...config.rules.solo }, bersama: { ...config.rules.bersama } };
  let chain = 0.004;
  const live = async (m) => { if (!chain) throw new Error('mati'); return new Map([...m].map(([k, s]) => [k, { ...s, live: true, priceUsd: chain }])); };
  const a = setup({ rules, live }); await a.app.market.refreshSol(); a.prices[M] = snap(0.001);
  a.trade(W[0], { tok: 1e5, sol: -1 }); await a.app.hot(); await settleQueue();
  assert.ok(a.app.paper.view().list[0].entry > 0.004);
  assert.equal(a.db.prepare('SELECT p0 FROM entries').get().p0, 0.004);
  await a.app.market.refresh([M]); assert.equal(a.app.paper.view().list[0].status, 'open', 'harga DexScreener tidak memicu jual');
  chain = 0.0088; await a.app.hot(); assert.equal(a.app.paper.view().list[0].status, 'closed');
  // blockchain tidak terbaca: tidak masuk sama sekali
  chain = 0; const b = setup({ rules, live }); await b.app.market.refreshSol(); b.prices[M] = snap(0.001);
  b.trade(W[0], { tok: 1e5, sol: -1 }); await b.app.hot(); assert.equal(b.app.paper.view().list.length, 0);
  // koreksi data lama: uang palsu ditarik, catatan tetap ada, hanya sekali
  const before = a.app.paper.view().summary.cash; assert.ok(before > 1000);
  a.app.fixStale(); a.app.fixStale();
  const v = a.app.paper.view(); assert.ok(Math.abs(v.summary.cash - 1000) < 1e-6); assert.equal(v.summary.closed, 0); assert.equal(v.list[0].status, 'batal');
});

test('membaca kolam PumpSwap', async () => {
  const { createLive } = await import('../src/live.js'); const { PUMPSWAP_PROGRAM, parsePool } = await import('../src/pool.js');
  const buf = Buffer.alloc(261, 7); buf.writeBigInt64LE(0n, 253); buf.writeBigUInt64LE(10n * 10n ** 9n, 245); const b64 = buf.toString('base64'); const mint = parsePool(b64).baseMint;
  const amt = (x, d) => ({ data: { parsed: { info: { tokenAmount: { uiAmountString: String(x), decimals: d } } } } });
  let n = 0, quote = 90;
  const live = createLive({ call: async (m, [keys, o]) => { n++; return { value: o.encoding === 'base64' ? [{ owner: PUMPSWAP_PROGRAM, data: [b64] }] : [amt(1e6, 6), amt(quote, 9), { data: [b64] }] }; } });
  const s = new Map([[mint, snap(0.005, { pairAddress: 'P', quoteUsd: 100 })]]);
  const r = (await live(s)).get(mint);
  assert.ok(Math.abs(r.priceUsd - 0.01) < 1e-12, '(90 + 10 virtual) / 1 juta x $100'); assert.equal(r.liquidityUsd, 18000); assert.ok(Math.abs(r.marketCapUsd - 1e7) < 1e-3);
  await live(s); assert.equal(n, 3, 'alamat vault hanya dicari sekali');
  quote = 0.1; assert.equal((await live(s)).get(mint).rugged, true);
});

test('blacklist baru setelah 10 kali diikuti', () => {
  const { app, db } = setup({ rules: { solo: { ...config.rules.solo } } });
  const kalah = (i) => db.prepare("INSERT INTO positions (mint, wallets, size, proceeds, status, closed_at, jalur, opened_at) VALUES (?, ?, 25, 17, 'closed', 2, 'solo', 1)").run('z' + i, JSON.stringify([W[0]]));
  for (let i = 0; i < 9; i++) kalah(i);
  assert.deepEqual(app.wallets.blacklist(), []);
  kalah(9); assert.deepEqual(app.wallets.blacklist(), [W[0]]);
});

test('pengaman: wallet yang merugikan, batas posisi, dan rugi harian', async () => {
  const { app, trade, prices, db } = setup();
  await app.market.refreshSol(); prices[M] = snap(0.001); trade(W[0], { tok: 3e5, sol: -3 }); await app.market.refresh([M]);
  const why = () => { const c = db.prepare('SELECT * FROM coins WHERE mint = ?').get(M); return app.signals.route({ ...c, snap: JSON.parse(c.snap) }, app.signals.voicesOf(M)).why; };
  assert.equal(why(), '');
  const pos = (m, st, got, w = W[1]) => db.prepare("INSERT INTO positions (mint, wallets, size, proceeds, status, closed_at, jalur, opened_at, entry, tokens, last, peak) VALUES (?, ?, 25, ?, ?, ?, 'solo', 1, 1, 1, 1, 1)").run(m, JSON.stringify([w]), got, st, Date.now());
  for (let i = 0; i < 5; i++) pos('o' + i, 'open', null);
  assert.match(why(), /5 posisi/); db.exec('DELETE FROM positions');
  for (let i = 0; i < 5; i++) pos('r' + i, 'closed', 20, W[0]);
  assert.match(why(), /berhenti diikuti/);
  assert.deepEqual(app.wallets.blacklist(), [W[0]]);
  assert.equal(app.signals.voicesOf(M).list[0].skip, 'blacklist');
  app.wallets.refresh(); assert.equal(db.prepare('SELECT status s FROM wallets WHERE address = ?').get(W[0]).s, 'blacklist', 'tetap setelah rapor dihitung ulang');
  assert.equal(app.wallets.release(W[0]), true); assert.deepEqual(app.wallets.blacklist(), [], 'hitungan mulai dari nol lagi');
  db.exec('DELETE FROM positions');
  for (let i = 0; i < 5; i++) pos('h' + i, 'closed', 4);
  assert.match(why(), /sampai besok/);
});

test('TP 100% dan SL 80%: di antaranya tetap ditahan', async () => {
  const rules = { auto: true, solo: { ...config.rules.solo }, bersama: { ...config.rules.bersama } };
  for (const [tahan, tutup, why] of [[0.0019, 0.0022, 'Ambil untung +100%'], [0.0003, 0.00015, 'Potong rugi -80%']]) {
    const { app, trade, prices } = setup({ rules }); await app.market.refreshSol(); prices[M] = snap(0.001);
    trade(W[0], { tok: 1e5, sol: -1 }); await app.hot(); await settleQueue();
    prices[M] = snap(tahan); await app.hot(); assert.equal(app.paper.view().list[0].status, 'open');
    prices[M] = snap(tutup); await app.hot(); assert.equal(app.paper.view().list[0].exit_reason, why);
  }
});

test('keluar saat setengah smart wallet menjual', async () => {
  const { app, trade, prices } = setup({ answers: [{ keputusan: 'beli', label: 'lemah', alasan: 'x' }] });
  await app.market.refreshSol(); prices[M] = snap(0.001);
  trade(W[0], { tok: 1e5, sol: -1, slot: 10 }); trade(W[1], { tok: 1e5, sol: -1, slot: 50 });
  await app.hot(); await settleQueue();
  trade(W[0], { tok: -1e5, sol: 1, slot: 60 });
  await app.hot();
  assert.match(app.paper.view().list[0].exit_reason, /1 dari 2/);
});

test('koin belum lulus / honeypot tidak dikirim ke Haiku', async () => {
  const { app, trade, prices, asked } = setup();
  await app.market.refreshSol();
  trade(W[0], { tok: 1e5, sol: -1, slot: 10 }); trade(W[1], { tok: 1e5, sol: -1, slot: 50 });
  prices[M] = snap(0.001, { dexId: 'pumpfun' });
  await app.hot();
  prices[M] = snap(0.001, { txns24h: 201 });
  await app.hot(); await settleQueue();
  assert.equal(asked.length, 0);
});

test('koin yang terlambat terlihat tetap diberi nama', async () => {
  const { app, trade } = setup();
  trade(W[0], { tok: 1e5, sol: -1, ts: Date.now() - 36e5 });
  assert.deepEqual(app.market.tracked(), [M]);
});

test('hasil: mana yang kena dulu', () => {
  const o = config.outcome;
  assert.equal(settle({ p0: 1 }, 1.5, 1, 0, o), 'menang');
  assert.equal(settle({ p0: 1 }, 0.7, 1, 0, o), 'kalah');
  assert.equal(settle({ p0: 1 }, 1.2, 1, 0, o), null);
  assert.equal(settle({ p0: 1 }, 1.2, o.maxMs, 0, o), 'datar');
});

test('rapor: Inti butuh konsisten, bukan satu koin beruntung', () => {
  const { app, db } = setup();
  const ins = db.prepare('INSERT INTO entries (wallet, mint, buy_ts, bought, sold, usd_in, usd_out, last_sell, outcome) VALUES (?, ?, ?, 1, 1, 100, ?, ?, ?)');
  const t = Date.now() - 864e5;
  for (let i = 0; i < 25; i++) {
    ins.run(W[0], 'a' + i, t, i % 2 ? 160 : 70, t + 36e5, i % 2 ? 'menang' : 'kalah');
    ins.run(W[1], 'a' + i, t, i ? 90 : 5000, t + 36e5, i % 2 ? 'menang' : 'kalah');
    ins.run(W[2], 'a' + i, t, i % 2 ? 160 : 70, t + 6e4, i % 2 ? 'menang' : 'kalah');
  }
  app.wallets.refresh();
  const s = Object.fromEntries(db.prepare('SELECT name, status, why FROM wallets').all().map((w) => [w.name, w]));
  assert.equal(s.w0.status, 'inti');
  assert.match(s.w1.why, /satu koin/); assert.match(s.w2.why, /terlalu cepat/); assert.match(s.w3.why, /baru 0/);
});

test('pelajaran: yang memperburuk dibuang, klaim sampel palsu ditolak, kasus mirip dibaca', async () => {
  const { app, db } = setup({ answers: [{ ringkasan: 'ok', pelajaran_baru: [{ teks: 'bagus', sampel: 12 }, { teks: 'palsu', sampel: 999 }, { teks: 'sedikit', sampel: 2 }] }] });
  db.prepare("INSERT INTO lessons (id, at, status, text, base_rate) VALUES (50, 1, 'uji', 'buruk', 0.8)").run();
  const ins = db.prepare("INSERT INTO journal (mint, symbol, name, at, action, label, features, input, lessons, p0, peak, outcome) VALUES (?, 'S', 'n', 1, 'beli', 'lemah', ?, '{}', ',50,', 1, 1.1, 'kalah')");
  for (let i = 0; i < 22; i++) ins.run('m' + i, JSON.stringify({ suara: i % 4, rentang: 5, premi: 10, mcap: 1e5, menang: null }));
  assert.equal(app.haiku.similar({ suara: 3, rentang: 5, premi: 10, mcap: 1e5, menang: null })[0].suara, 3);
  assert.ok(await app.haiku.evaluate());
  assert.equal(db.prepare('SELECT status s FROM lessons WHERE id = 50').get().s, 'dibuang');
  assert.deepEqual(db.prepare("SELECT text FROM lessons WHERE status = 'uji'").all().map((l) => l.text), ['bagus']);
  assert.equal(await app.haiku.evaluate(), null, 'sekali sehari');
});

test('pemindai: antrean, wallet ramai, dan restart tidak mengulang', async () => {
  const { cfg, db } = setup();
  const { createScanner } = await import('../src/scanner.js');
  const now = Date.now(); const sec = Math.floor(now / 1000);
  let sigs = [{ signature: 'baru', blockTime: sec - 60 }, { signature: 'lama', blockTime: sec - 7200 }, { signature: 'gagal', blockTime: sec - 30, err: {} }];
  const rpc = { call: async (m, p) => (m === 'getTransaction' ? tx(W[0], { tok: 10, sol: -1 }) : sigs) };
  const s = createScanner(db, cfg, rpc, { solUsd: () => 100, log: () => {} });
  await s.pollOne();
  assert.deepEqual(db.prepare('SELECT sig FROM queue').all().map((x) => x.sig), ['baru']);
  await s.readOne();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM queue').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM trades').get().n, 1);
  sigs = Array.from({ length: 1000 }, (_, i) => ({ signature: 'x' + i, blockTime: sec - i }));
  await s.pollOne();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM wallets WHERE status = 'ramai'").get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM queue').get().n, 0);
});

test('banyak transaksi gagal bukan alasan ditandai ramai', async () => {
  const { cfg, db } = setup();
  const { createScanner } = await import('../src/scanner.js');
  const sec = Math.floor(Date.now() / 1000);
  const sigs = Array.from({ length: 1000 }, (_, i) => ({ signature: 'x' + i, blockTime: sec - i * 60, err: i % 100 ? {} : null }));
  await createScanner(db, cfg, { call: async () => sigs }, { log: () => {} }).pollOne();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM wallets WHERE status = 'ramai'").get().n, 0);
});

test('PnL: pegang, jual sebagian, dan token lama tidak dihitung', () => {
  const b = { bought: 100, sold: 0, usd_in: 100, usd_out: 0 };
  assert.equal(position(b, 1.5).pnl, 50);
  assert.equal(position({ ...b, sold: 50, usd_out: 80 }, 2).pnl, 80);
  const old = position({ ...b, sold: 200, usd_out: 300 }, 2);
  assert.equal(old.pnl, 50); assert.equal(old.closed, true);
  assert.equal(position(b, 1.5, false).pnl, null, 'transaksi tanpa nilai dolar: PnL tidak ditebak');
  assert.equal(position(b, null).pnl, null);
});

test('trade terbaik: untung nyata saja', async () => {
  const { app, trade, prices, db } = setup();
  await app.market.refreshSol();
  trade(W[0], { tok: 1e5, sol: -1 }); trade(W[1], { tok: 1e5, sol: -1 }); trade(W[1], { tok: -1e5, sol: 1.5 });
  prices[M] = snap(0.003); await app.market.refresh([M]);
  assert.deepEqual(topTrades(db).map((t) => [t.name, Math.round(t.pnl)]), [['w0', 200], ['w1', 50]]);
  prices[M] = snap(0.003, { liquidityUsd: 10 }); await app.market.refresh([M]);
  assert.deepEqual(topTrades(db).map((t) => t.name), ['w1'], 'koin tanpa likuiditas: yang masih pegang tidak dihitung');
});

test('koin yang dibayar dengan token PUMP punya nilai dolar', () => {
  const t = tx(W[0], { tok: 1000 }); const P = 'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn';
  t.meta.preTokenBalances.push({ owner: W[0], mint: P, uiTokenAmount: { uiAmount: 5000 } });
  t.meta.postTokenBalances.push({ owner: W[0], mint: P, uiTokenAmount: { uiAmount: 1000 } });
  assert.deepEqual(readTrades(t, W[0], 100, 0.01), [{ mint: M, side: 'beli', amount: 1000, usd: 40 }]);
});

test('detail dan grafik: hanya koin yang dikenal, hasil disimpan sebentar', async () => {
  const { app, trade, prices, db } = setup();
  await app.market.refreshSol(); prices[M] = snap(0.001, { pairAddress: 'Pool' });
  assert.equal(await app.detail('Lainpump'), null);
  trade(W[0], { tok: 1e5, sol: -1 });
  const d = await app.detail(M);
  assert.equal(d.wallets[0].usdIn, 100); assert.ok(Math.abs(d.wallets[0].pnl) < 1e-9); assert.equal(d.trades.length, 1);
  let n = 0;
  const g = createChart(db, async () => { n++; return { ok: true, json: async () => ({ data: { attributes: { ohlcv_list: [[200, 1, 2, 1, 2, 9], [100, 1, 1, 1, 1, 9]] } } }) }; });
  assert.deepEqual((await g(M, '1h')).candles[0], [100, 1, 1, 1, 1]); await g(M, '1h');
  assert.equal(n, 1); assert.equal(await g(M, 'constructor'), null);
});

test('tes sambungan Haiku', async () => {
  const { app } = setup({ answers: [{ ok: true }] });
  assert.equal(await app.haiku.check(), true); assert.equal(app.haiku.trouble(), '');
  const { createHaiku } = await import('../src/haiku.js');
  const h = createHaiku(app.db, app.cfg, { log: () => {}, fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) }) });
  assert.equal(await h.check(), false); assert.match(h.trouble(), /401/);
});

test('web: semua halaman jalan, tombol ubah butuh PIN', async () => {
  const { app, db } = setup();
  const srv = createWeb(app).listen(0); const u = 'http://127.0.0.1:' + srv.address().port;
  for (const p of ['/', '/jurnal', '/belajar', '/paper', '/wallet', '/unduh', '/api/koin', '/api/jurnal', '/api/belajar', '/api/paper', '/api/wallet', '/api/cari?q=%25']) assert.equal((await fetch(u + p)).status, 200, p);
  const h = await (await fetch(u + '/')).text();
  assert.match(h, /awal=\{"status"/, 'halaman membawa datanya sendiri');
  assert.equal((await fetch(u + '/')).headers.get('content-encoding'), 'gzip');
  const post = (pin) => fetch(u + '/api/ubah', { method: 'POST', body: JSON.stringify({ aksi: 'hapus-wallet', id: W[0], pin }) });
  assert.equal((await post('0000')).status, 403);
  assert.equal((await post('1234')).status, 200);
  assert.equal((await fetch(u + '/api/constructor')).status, 404);
  assert.equal(app.wallets.addMany([{ address: W[0], name: 'x' }]), 0, 'yang dihapus tidak masuk lagi');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM wallets WHERE removed = 0').get().n, 4);
  srv.close();
});

test('link profil pump.fun: link bagikan, nama, salah, dan pump.fun menolak', async () => {
  const { app, db } = setup();
  const A = '9BMzTpSo4URse1oN666pmexhdjpU1vA5p7LtroCFQdLU', U = 'e77e7b24-34ee-4a1e-9966-3fa8c27f46e8';
  const { createWallets } = await import('../src/wallets.js');
  const seen = []; let mode = 'ok';
  const f = async (url) => {
    seen.push(url);
    const R = (status, body = '', h = {}) => ({ ok: status === 200, status, headers: new Headers(h), text: async () => body, json: async () => body });
    if (mode === 'tolak') return R(403);
    if (url.startsWith('https://join.pump.fun/luar')) return R(302, '', { location: 'https://jahat.example/profile/x' });
    if (url === 'https://join.pump.fun/HSag/abc') return R(302, '', { location: `https://pump.fun/profile/${U}?af_referrer_customer_id=${W[0]}` });
    if (url === 'https://join.pump.fun/HSag/html') return R(200, `<script>u="pump:\\/\\/profile\\/${U}"</script>`);
    if (url.endsWith('/users/' + U) || url.endsWith('/users/ily')) return R(200, { address: A, canonical_svm_wallet: A, username: 'ily', followers: 156288, profile_image: 'https://socialimages.pump.fun/a' });
    return R(404);
  };
  const w = createWallets(db, app.cfg, { fetchImpl: f, log: () => {} });
  for (const s of ['https://join.pump.fun/HSag/abc', 'https://join.pump.fun/HSag/html', 'pump.fun/profile/ily', `https://pump.fun/profile/${U}?x=${W[0]}`, '@ily']) {
    const c = await w.cek(s); assert.equal(c.address, A, s); assert.match(c.text, /ily, 156\.288 pengikut/);
  }
  assert.match((await w.cek('https://pump.fun/profile/takada')).text, /tidak ditemukan/);
  assert.equal((await w.cek('https://join.pump.fun/luar')).ok, false);
  assert.ok(seen.every((u) => /^https:\/\/(join|frontend-api-v3)\.pump\.fun\//.test(u)), 'tidak pernah keluar dari pump.fun');
  assert.equal((await w.cek('https://jahatpump.fun/profile/ily')).ok, false);
  assert.equal((await w.tambah('https://join.pump.fun/HSag/abc', '')).name, 'ily');
  assert.equal(db.prepare('SELECT image i FROM wallets WHERE address = ?').get(A).i, 'https://socialimages.pump.fun/a');
  assert.equal((await w.cek('@ily')).kind, 'ada');
  mode = 'tolak'; assert.equal((await w.cek('@lain')).pid, 'lain');
  const B = 'AcoNeFQsTPYs7ZrH8RMWaxxGJTTQJJ4H5aTXmptaz5UK';
  const c = await w.cek(`{"address":"${B}","userId":"${U}","username":"budi","canonical_svm_wallet":"${B}","canonical_evm_wallet":"0xfa"}`);
  assert.equal(c.address, B); assert.equal(c.pump.name, 'budi'); assert.equal(c.kind, 'baru');
});
