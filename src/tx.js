// Transaksi SQLite yang boleh bersarang.
// - tx(db, fn): semua tulisan di fn jadi satu; kalau fn gagal, dibatalkan semua.
//   Di dalam transaksi lain dipakai SAVEPOINT, jadi aman dipanggil dari dalam batch().
// - batch(db, fn): banyak tulisan kecil digabung jadi satu commit (satu kali tulis ke disk).
//   Kalau fn gagal di tengah jalan, yang sudah ditulis tetap disimpan (sama seperti tanpa batch).
const depth = new WeakMap();
let sp = 0;

export function tx(db, fn) {
  const d = depth.get(db) || 0;
  if (d === 0) {
    db.exec('BEGIN IMMEDIATE');
    depth.set(db, 1);
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      depth.set(db, 0);
    }
  }
  const name = `sp${++sp}`;
  db.exec(`SAVEPOINT ${name}`);
  depth.set(db, d + 1);
  try {
    const r = fn();
    db.exec(`RELEASE ${name}`);
    return r;
  } catch (e) {
    db.exec(`ROLLBACK TO ${name}`);
    db.exec(`RELEASE ${name}`);
    throw e;
  } finally {
    depth.set(db, d);
  }
}

export function batch(db, fn) {
  if ((depth.get(db) || 0) > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth.set(db, 1);
  try {
    return fn();
  } finally {
    depth.set(db, 0);
    try {
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }
}
