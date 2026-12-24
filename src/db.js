import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS wallets (
      address TEXT PRIMARY KEY, name TEXT, added_at INTEGER,
      status TEXT DEFAULT 'cadangan',  -- cadangan | inti | ramai
      why TEXT, report TEXT, last_sig TEXT, last_poll INTEGER DEFAULT 0, next_poll INTEGER DEFAULT 0,
      last_trade_at INTEGER DEFAULT 0, tx_day REAL, error TEXT, removed INTEGER DEFAULT 0
    );
    -- Transaksi yang belum dibaca isinya. Disimpan supaya tidak hilang saat server restart.
    CREATE TABLE IF NOT EXISTS queue (sig TEXT, wallet TEXT, ts INTEGER, tries INTEGER DEFAULT 0, PRIMARY KEY (sig, wallet));
    CREATE TABLE IF NOT EXISTS trades (
      sig TEXT, wallet TEXT, mint TEXT, side TEXT, ts INTEGER, slot INTEGER, amount REAL, usd REAL,
      PRIMARY KEY (sig, wallet, mint)
    );
    CREATE INDEX IF NOT EXISTS i_trades_ts ON trades(ts);
    CREATE TABLE IF NOT EXISTS coins (
      mint TEXT PRIMARY KEY, symbol TEXT, name TEXT, snap TEXT, price REAL, mcap REAL, at INTEGER
    );
    -- Satu baris per wallet per koin: masuk kapan, untung/rugi wallet itu, dan hasilnya kalau kita ikut
    CREATE TABLE IF NOT EXISTS entries (
      wallet TEXT, mint TEXT, buy_ts INTEGER, slot INTEGER, seen_at INTEGER,
      bought REAL DEFAULT 0, sold REAL DEFAULT 0, usd_in REAL DEFAULT 0, usd_out REAL DEFAULT 0, last_sell INTEGER,
      p0 REAL, peak REAL, outcome TEXT, done_at INTEGER,
      PRIMARY KEY (wallet, mint)
    );
    CREATE INDEX IF NOT EXISTS i_entries ON entries(mint, buy_ts);
    -- Jurnal Haiku. Tidak pernah dihapus.
    CREATE TABLE IF NOT EXISTS journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT, mint TEXT, symbol TEXT, name TEXT, at INTEGER, voices INTEGER,
      action TEXT, label TEXT, reason TEXT, flags TEXT, invalid TEXT, input TEXT, features TEXT, lessons TEXT,
      p0 REAL, mcap REAL, peak REAL, outcome TEXT, done_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS i_journal ON journal(mint);
    CREATE TABLE IF NOT EXISTS lessons (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, status TEXT, -- uji | terbukti | dibuang
      text TEXT, evidence TEXT, samples INTEGER, base_rate REAL, note TEXT
    );
    CREATE TABLE IF NOT EXISTS reports (day TEXT PRIMARY KEY, at INTEGER, summary TEXT, stats TEXT);
    CREATE TABLE IF NOT EXISTS usage (ts INTEGER, kind TEXT, tin INTEGER, tout INTEGER, usd REAL, error TEXT);
    CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), cash REAL, start REAL);
    CREATE TABLE IF NOT EXISTS positions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, mint TEXT UNIQUE, journal_id INTEGER, symbol TEXT, name TEXT, label TEXT, reason TEXT,
      wallets TEXT, opened_at INTEGER, entry REAL, mcap REAL, size REAL, tokens REAL, last REAL, peak REAL,
      status TEXT, closed_at INTEGER, exit REAL, proceeds REAL, exit_reason TEXT
    );
  `);
  const has = new Set(db.prepare("SELECT name FROM pragma_table_info('wallets')").all().map((r) => r.name));
  for (const c of ['image TEXT', 'x TEXT', 'blacklist_at INTEGER', 'follow_since INTEGER DEFAULT 0'] /* belum diisi: pump.fun menolak permintaan dari server */) if (!has.has(c.split(' ')[0])) db.exec('ALTER TABLE wallets ADD COLUMN ' + c);
  for (const t of ['journal', 'positions']) if (!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = 'jalur'`).get()) db.exec(`ALTER TABLE ${t} ADD COLUMN jalur TEXT`);
  return db;
}
export const getMeta = (db, k) => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? null;
export const setMeta = (db, k, v) => db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v));
export const wibDay = (ts = Date.now()) => new Date(ts + 7 * 3600e3).toISOString().slice(0, 10);
export const wibStart = (ts = Date.now()) => Date.parse(wibDay(ts) + 'T00:00:00Z') - 7 * 3600e3;
export const parse = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
