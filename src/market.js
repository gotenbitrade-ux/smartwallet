// Harga dari DexScreener (gratis), dan hasil tiap koin yang pernah dibeli smart wallet atau dinilai Haiku.
import { fetchSnapshots } from './dexscreener.js';
import { tx as inTx } from './tx.js';
import { PUMP } from './trades.js';

const WSOL = 'So11111111111111111111111111111111111111112';

// Hasil dari harga awal, diperiksa berurutan tiap harga baru: mana yang kena lebih dulu?
export function settle(row, price, now, startAt, o) {
  const pct = (price / row.p0 - 1) * 100;
  if (pct >= o.winPct) return 'menang';
  if (pct <= o.losePct) return 'kalah';
  return now - startAt >= o.maxMs ? 'datar' : null;
}

export function createMarket(db, cfg, { fetchSnaps = fetchSnapshots, onPrice = () => {} } = {}) {
  let sol = Number(db.prepare("SELECT v FROM meta WHERE k = 'sol'").get()?.v || 0);
  let pump = 0;
  const q = {
    save: db.prepare(`INSERT INTO coins VALUES (:mint, :symbol, :name, :snap, :price, :mcap, :at)
      ON CONFLICT(mint) DO UPDATE SET symbol = :symbol, name = :name, snap = :snap, price = :price, mcap = :mcap, at = :at`),
    // Harga awal hanya diambil kalau pembeliannya masih segar; kalau tidak, ditandai telat
    p0: db.prepare("UPDATE entries SET p0 = ?, peak = ? WHERE mint = ? AND p0 IS NULL AND outcome IS NULL AND seen_at >= ?"),
    late: db.prepare("UPDATE entries SET outcome = 'telat' WHERE p0 IS NULL AND outcome IS NULL AND seen_at < ?"),
    entries: db.prepare('SELECT rowid id, p0, seen_at FROM entries WHERE mint = ? AND p0 > 0 AND outcome IS NULL'),
    eUp: db.prepare('UPDATE entries SET peak = MAX(peak, ?), outcome = ?, done_at = ? WHERE rowid = ?'),
    journal: db.prepare('SELECT id, p0, at FROM journal WHERE mint = ? AND p0 > 0 AND outcome IS NULL'),
    jUp: db.prepare('UPDATE journal SET peak = MAX(peak, ?), outcome = ?, done_at = ? WHERE id = ?'),
    expire: db.prepare("UPDATE entries SET outcome = 'telat' WHERE outcome IS NULL AND seen_at < ?"),
    expireJ: db.prepare("UPDATE journal SET outcome = 'datar', done_at = ? WHERE outcome IS NULL AND at < ?"),
  };

  function apply(mint, s, now) {
    if (!(s.priceUsd > 0)) return;
    q.save.run({ mint, symbol: s.symbol, name: s.name, snap: JSON.stringify(s), price: s.priceUsd, mcap: s.marketCapUsd, at: now });
    q.p0.run(s.priceUsd, s.priceUsd, mint, now - 600e3);
    for (const [rows, up, key] of [[q.entries, q.eUp, 'seen_at'], [q.journal, q.jUp, 'at']]) {
      for (const r of rows.all(mint)) {
        const out = settle(r, s.priceUsd, now, r[key], cfg.outcome);
        up.run(s.priceUsd, out, out ? now : null, r.id);
      }
    }
    onPrice(mint, s.priceUsd, s, now);
  }

  async function refresh(mints, now = Date.now()) {
    const { snapshots, errors } = await fetchSnaps([...new Set(mints)]);
    inTx(db, () => { for (const [m, s] of snapshots) apply(m, s, now); });
    return { got: snapshots.size, errors };
  }
  async function refreshSol() {
    const { snapshots } = await fetchSnaps([WSOL, PUMP]);
    pump = snapshots.get(PUMP)?.priceUsd || pump;
    const p = snapshots.get(WSOL)?.priceUsd;
    if (p > 1) { sol = p; db.prepare("INSERT INTO meta VALUES ('sol', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(p)); }
  }
  // Koin yang masih perlu diikuti
  const tracked = (now = Date.now()) => db.prepare(`SELECT DISTINCT mint FROM entries WHERE outcome IS NULL OR buy_ts >= ? UNION SELECT mint FROM journal WHERE outcome IS NULL
    UNION SELECT mint FROM positions WHERE status = 'open'`).all(now - cfg.signal.windowMs).map((r) => r.mint);
  function tidy(now = Date.now()) {
    q.late.run(now - 600e3);
    q.expire.run(now - cfg.outcome.maxMs - 6 * 3600e3);
    q.expireJ.run(now, now - cfg.outcome.maxMs - 6 * 3600e3);
  }
  return { refresh, refreshSol, tracked, tidy, solUsd: () => sol, pumpUsd: () => pump };
}
