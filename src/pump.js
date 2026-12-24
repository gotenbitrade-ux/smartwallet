// Dari link profil pump.fun (termasuk link bagikan join.pump.fun) ke alamat wallet pemilik profil.
// Hanya membaca path /profile/<id>. Parameter lain di link bagikan memuat wallet orang yang MEMBAGIKAN, jadi diabaikan.
const API = 'https://frontend-api-v3.pump.fun/users/';
const ID = /^[\w.-]{1,50}$/;
const HOST = /^(?:[\w-]+\.)*pump\.fun$/;
const UA = { 'user-agent': 'smartwallet/0.1 (+https://bitrack.space)' };

const toUrl = (s) => { try { const u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); return HOST.test(u.hostname) && !u.port && !u.username ? u : null; } catch { return null; } };
const profileId = (u) => { const m = u?.pathname.match(/^\/profile\/([^/]+)\/?$/)?.[1]; return m && ID.test(m) ? m : null; };

// null = bukan link profil pump.fun
export function parsePump(input) {
  const s = String(input || '').trim();
  const at = s.match(/^@([\w.-]{1,50})$/)?.[1];
  if (at) return { id: at };
  if (!/pump\.fun\//i.test(s)) return null;
  const u = toUrl(s);
  if (!u) return null;
  const id = profileId(u);
  if (id) return { id };
  return u.hostname === 'join.pump.fun' && u.pathname.length > 1 ? { short: 'https://join.pump.fun' + u.pathname } : null;
}

// Isi halaman data profil yang disalin pemilik dari browsernya sendiri
export function parsePasted(input) {
  const s = String(input || ''), g = (k) => s.match(new RegExp('[“”"]' + k + '[“”"]\\s*:\\s*[“”"]([^“”"]{1,60})[“”"]'))?.[1];
  const address = g('canonical_svm_wallet') || (g('userId') || g('username') ? g('address') : null);
  return address ? { address, name: g('username') || '' } : null;
}

export function createPump({ fetchImpl = fetch, log = console.log, now = Date.now } = {}) {
  const cache = new Map();
  let calls = [];
  const get = (url, o = {}) => fetchImpl(url, { headers: UA, signal: AbortSignal.timeout(8000), ...o });
  // Ikuti pengalihan satu per satu, dan hanya di dalam pump.fun
  async function openShort(url) {
    for (let i = 0; i < 4; i++) {
      const r = await get(url, { redirect: 'manual' });
      const loc = r.headers.get('location');
      if (loc) {
        const u = toUrl(new URL(loc, url).href), id = profileId(u);
        if (id) return id;
        if (!u) throw new Error('link pendek mengarah ke luar pump.fun');
        url = u.href; continue;
      }
      if (!r.ok) throw new Error('link pendek HTTP ' + r.status);
      const m = (await r.text()).slice(0, 3e5).replace(/\\\//g, '/').replace(/%2F/gi, '/').match(/pump(?:\.fun|:\/)\/profile\/([\w.-]{1,50})/);
      if (m) return m[1];
      throw new Error('link pendek tanpa profil');
    }
    throw new Error('link pendek terlalu berputar');
  }
  // { address, name, followers, image } | { missing: true } | { error: true }
  return async function resolve(p) {
    const key = p.id ? 'i:' + p.id.toLowerCase() : 's:' + p.short, t = now(), hit = cache.get(key);
    if (hit && t - hit.at < (hit.v.error ? 10e3 : 10 * 60e3)) return hit.v;
    calls = calls.filter((x) => t - x < 60e3);
    if (calls.length >= 30) return { error: true };
    calls.push(t);
    let v, id;
    try {
      id = p.id || await openShort(p.short);
      const r = await get(API + encodeURIComponent(id));
      if (r.status === 404) v = { missing: true };
      else {
        if (!r.ok) throw new Error('profil HTTP ' + r.status);
        const u = await r.json(), address = u?.canonical_svm_wallet || u?.address;
        v = address ? { address, name: String(u.username || '').slice(0, 40), followers: Number(u.followers) || 0, image: /^https:\/\/[\w-]+\.pump\.fun\//.test(u.profile_image || '') ? u.profile_image : '' } : { missing: true };
      }
    } catch (e) { log('[PUMP]', e.message); v = { error: true, id }; }
    if (cache.size > 300) cache.clear();
    cache.set(key, { at: t, v });
    return v;
  };
}
