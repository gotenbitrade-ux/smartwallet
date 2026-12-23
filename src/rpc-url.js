// Alamat RPC dari variabel lingkungan. Kalau yang diisi hanya API key Helius (tanpa https://),
// alamatnya dilengkapi otomatis.
export function rpcFromEnv(v) {
  v = String(v || '').trim().replace(/^['"]|['"]$/g, '');
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  if (/^[A-Za-z0-9-]{20,}$/.test(v)) return `https://mainnet.helius-rpc.com/?api-key=${v}`;
  return '';
}
