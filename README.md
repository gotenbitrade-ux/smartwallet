# Smart Wallet

Web dengan **satu indikator**: berapa smart wallet independen yang membeli satu koin meme dan masih memegangnya.
Jurinya hanya satu, Claude Haiku. Ia memutuskan **beli atau tidak**, lalu belajar dari hasilnya. Semua transaksi memakai uang virtual.

## Alur
1. **Pemindai** mengecek transaksi baru tiap wallet lewat RPC Solana, dan membedakan beli, jual, dan kiriman.
2. **Aturan masuk** (`rules` di `src/config.js`): Jalur 1 ikut satu wallet ($25), Jalur 2 masuk bersama (2 wallet $50, 3+ $100). Wallet yang tampak milik satu orang dihitung satu.
3. **Pengaman**: koin yang belum lulus dari pump.fun, likuiditasnya tipis, atau tidak bisa dijual tidak dinilai.
4. **Mode ikut otomatis** (`rules.auto`): posisi langsung dibuka. **Haiku** menulis pendapat setuju atau tidak, dengan membaca rapor wallet, kasus mirip, dan pelajarannya. `auto: false` = Haiku kembali jadi penentu.
5. **Paper trade** masuk otomatis. Keluar di +100%, -80%, 24 jam, atau saat setengah wallet-nya sudah menjual.
6. **Belajar**: rapor wallet dihitung ulang tiap 5 menit, dan Haiku mengevaluasi dirinya tiap hari pukul 06.10 WIB.

## Halaman
Tambah wallet menerima alamat, link Solscan, link profil pump.fun (termasuk link bagikan `join.pump.fun/...`), atau `@nama` pump.fun.

`/` koin · `/jurnal` jurnal Haiku · `/belajar` AI learning · `/paper` paper trade · `/wallet` rapor wallet · `/unduh` semua data

## Variabel server (jangan ditaruh di kode)
| Nama | Isi |
|---|---|
| `ANTHROPIC_API_KEY` | wajib supaya Haiku aktif |
| `SOLANA_RPC` | API key Helius. Pakai key sendiri, jangan berbagi dengan web lain, supaya kuotanya tidak rebutan |
| `DB_PATH` | `/data/smartwallet.db`, dengan volume terpasang di `/data` |
| `ADMIN_PIN` | PIN untuk menghapus wallet atau membuang pelajaran |
| `HAIKU_DAILY_USD`, `RPC_DAILY` | opsional, batas harian (bawaan $0,20 dan 30.000 panggilan) |

Daftar wallet awal ada di `data-awal/wallets.json`. Wallet baru di MEME INTELLIGENCE ditarik otomatis tiap jam (hanya dibaca).
Semua angka patokan ada di `src/config.js`.

`npm start` untuk menjalankan, `npm test` untuk menguji. Tanpa dependensi, butuh Node 22.13+.
