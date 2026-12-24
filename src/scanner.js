// Mata web ini: mengecek transaksi baru tiap wallet, lalu mencatat beli dan jualnya.
import { readTrades } from './trades.js';
import { tx as inTx } from './tx.js';

export function createScanner(db, cfg, rpc, { solUsd = () => 0, pumpUsd = () => 0, log = console.log, now = Date.now } = {}) {
  const q = {
    due: db.prepare(`SELECT * FROM wallets w WHERE removed = 0 AND next_poll <= ? AND (status != 'blacklist' OR EXISTS
      (SELECT 1 FROM positions p, json_each(p.wallets) j WHERE p.status = 'open' AND j.value = w.address)) ORDER BY next_poll LIMIT 1`),
    polled: db.prepare('UPDATE wallets SET last_sig = ?, last_poll = ?, next_poll = ?, tx_day = COALESCE(?, tx_day), error = NULL WHERE address = ?'),
    fail: db.prepare('UPDATE wallets SET next_poll = ?, error = ? WHERE address = ?'),
    status: db.prepare('UPDATE wallets SET status = ?, why = ? WHERE address = ?'),
    push: db.prepare('INSERT OR IGNORE INTO queue (sig, wallet, ts) VALUES (?, ?, ?)'),
    trim: db.prepare('DELETE FROM queue WHERE rowid IN (SELECT rowid FROM queue ORDER BY ts DESC LIMIT -1 OFFSET ?)'),
    // Yang terbaru dibaca dulu: pembelian baru lebih penting daripada yang sudah basi
    next: db.prepare('SELECT * FROM queue ORDER BY tries, ts DESC LIMIT 1'),
    done: db.prepare('DELETE FROM queue WHERE sig = ? AND wallet = ?'),
    retry: db.prepare('UPDATE queue SET tries = tries + 1 WHERE sig = ? AND wallet = ?'),
    dropWallet: db.prepare('DELETE FROM queue WHERE wallet = ?'),
    trade: db.prepare('INSERT OR IGNORE INTO trades VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    buy: db.prepare(`INSERT INTO entries (wallet, mint, buy_ts, slot, seen_at, bought, usd_in, outcome) VALUES (:w, :m, :ts, :slot, :now, :a, :usd, :o)
      ON CONFLICT(wallet, mint) DO UPDATE SET bought = bought + :a, usd_in = usd_in + :usd,
      slot = CASE WHEN :ts < buy_ts THEN :slot ELSE slot END, buy_ts = MIN(buy_ts, :ts)`),
    sell: db.prepare('UPDATE entries SET sold = sold + ?, usd_out = usd_out + ?, last_sell = MAX(COALESCE(last_sell, 0), ?) WHERE wallet = ? AND mint = ?'),
    active: db.prepare('UPDATE wallets SET last_trade_at = MAX(last_trade_at, ?) WHERE address = ?'),
    recentBuy: db.prepare("SELECT 1 FROM trades WHERE wallet = ? AND mint = ? AND side = 'beli' LIMIT 1"),
  };

  function nextPoll(w, t) {
    const idle = t - (w.last_trade_at || 0);
    return t + (idle < 3600e3 ? cfg.poll.active : idle < 86400e3 ? cfg.poll.today : cfg.poll.quiet);
  }

  // Cek satu wallet yang paling lama menunggu
  async function pollOne() {
    const t = now();
    const w = q.due.get(t);
    if (!w) return false;
    // Hitung kepadatan dari pengecekan pertama, dan ulang tiap jam untuk wallet yang ditandai ramai
    const measure = !w.last_sig || w.status === 'ramai';
    try {
      const sigs = (await rpc.call('getSignaturesForAddress', [w.address, measure ? { limit: 1000 } : { limit: 1000, until: w.last_sig }])) || [];
      let perDay = null;
      // Hanya transaksi berhasil yang dihitung: wallet terkenal sering disebut di ribuan transaksi gagal milik bot
      const good = sigs.filter((s) => !s.err).length;
      if (measure && sigs.length > 20) {
        const span = Math.max(t / 1000 - (sigs.at(-1).blockTime || 0), 60) / 86400;
        perDay = good / span;
      } else if (!measure && good >= 200) perDay = good / (Math.max(t - w.last_poll, 60e3) / 86400e3);
      const top = sigs[0]?.signature || w.last_sig;
      if (perDay > cfg.busyTxPerDay && w.status !== 'blacklist') {
        q.status.run('ramai', `±${Math.round(perDay)} transaksi/hari: bot atau kebanjiran spam`, w.address);
        q.dropWallet.run(w.address);
        q.polled.run(top, t, t + cfg.poll.busy, perDay, w.address);
        log(`[WALLET] ${w.name} terlalu ramai (${Math.round(perDay)}/hari)`);
        return true;
      }
      if (w.status === 'ramai') q.status.run('cadangan', '', w.address);
      // Pertama kali dilihat: hanya transaksi 1 jam terakhir yang dibaca, sisanya bukan pembelian baru
      const fresh = sigs.filter((s) => !s.err && (!measure || (s.blockTime || 0) * 1000 > t - 3600e3));
      inTx(db, () => { for (const s of fresh) q.push.run(s.signature, w.address, (s.blockTime || 0) * 1000); });
      q.trim.run(cfg.rpc.queueMax);
      q.polled.run(top, t, nextPoll(w, t), perDay, w.address);
    } catch (e) {
      q.fail.run(t + 60e3, String(e?.message || e).slice(0, 160), w.address);
    }
    return true;
  }

  function record(job, tx) {
    const t = now();
    const ts = tx.blockTime ? tx.blockTime * 1000 : job.ts;
    return inTx(db, () => {
      const list = readTrades(tx, job.wallet, solUsd(), pumpUsd());
      for (const x of list) {
        if (!q.trade.run(job.sig, job.wallet, x.mint, x.side, ts, tx.slot || 0, x.amount, x.usd).changes) continue;
        if (x.side === 'beli') {
          // Terlihat > 10 menit setelah dibeli: tetap dicatat, tapi hasilnya tidak dipakai menilai wallet
          q.buy.run({ w: job.wallet, m: x.mint, ts, slot: tx.slot || 0, now: t, a: x.amount, usd: x.usd || 0, o: t - ts > 600e3 ? 'telat' : null });
        } else q.sell.run(x.amount, x.usd || 0, ts, job.wallet, x.mint);
        q.active.run(ts, job.wallet);
      }
      q.done.run(job.sig, job.wallet);
      return list;
    });
  }

  // Baca isi satu transaksi dari antrean
  async function readOne() {
    const job = q.next.get();
    if (!job) return false;
    if (job.tries >= 4) { q.done.run(job.sig, job.wallet); return true; }
    try {
      const tx = await rpc.call('getTransaction', [job.sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
      if (!tx) q.retry.run(job.sig, job.wallet);
      else record(job, tx);
    } catch (e) {
      if (!/kuota|istirahat|429/.test(e.message)) q.retry.run(job.sig, job.wallet);
    }
    return true;
  }

  // Irama: kuota harian dibagi rata, supaya tidak habis di pagi hari
  function start() {
    const pollGap = 86400e3 / (cfg.rpc.perDay * cfg.rpc.pollShare);
    const perMs = (cfg.rpc.perDay * (1 - cfg.rpc.pollShare)) / 86400e3;
    let tokens = 200, last = now(), nextAt = 0, nextRead = 0, polling = false, reading = false;
    return setInterval(async () => {
      const t = now();
      tokens = Math.min(cfg.rpc.burst, tokens + (t - last) * perMs);
      last = t;
      if (!rpc.ready()) return;
      if (!polling && t >= nextAt) {
        polling = true;
        nextAt = t + pollGap;
        pollOne().catch((e) => log('poll error', e.message)).finally(() => { polling = false; });
      }
      if (!reading && tokens >= 1 && t >= nextRead) {
        reading = true;
        nextRead = t + (rpc.stats().own ? 300 : 2000); // RPC publik cepat menolak kalau ditanya beruntun
        try { if (await readOne()) tokens--; } catch (e) { log('read error', e.message); } finally { reading = false; }
      }
    }, 350);
  }
  return { pollOne, readOne, record, start };
}
