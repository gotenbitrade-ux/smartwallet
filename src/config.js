// Semua angka patokan ada di sini. Ini titik awal (tebakan), disetel ulang setelah datanya cukup.
const MIN = 60e3;
const HOUR = 60 * MIN;

export const config = {
  dbPath: process.env.DB_PATH || './data/smartwallet.db',
  port: Number(process.env.PORT || 3000),
  // PIN untuk tombol yang mengubah data (hapus wallet, buang pelajaran). Tanpa PIN, tombol itu mati.
  adminPin: process.env.ADMIN_PIN || '',
  // Daftar wallet dikumpulkan pemilik di MEME INTELLIGENCE. Hanya DIBACA, tidak pernah diubah dari sini.
  walletSource: process.env.WALLET_SOURCE ?? 'https://memesdetection.shop/api/smart',
  walletSyncMs: HOUR,
  maxWallets: 120, // di atas ini kuota RPC gratis tidak cukup untuk mengecek semuanya dengan cepat

  rpc: {
    perDay: Number(process.env.RPC_DAILY || 30000), // batas panggilan RPC per hari (paket gratis)
    pollShare: 0.5, readShare: 0.3, // cek transaksi baru, baca isi transaksi; sisanya untuk harga langsung dari blockchain
    burst: 600, // tabungan maksimal untuk membaca transaksi saat ramai
    queueMax: 3000,
  },
  poll: { active: MIN, today: 2.5 * MIN, quiet: 4 * MIN, held: 45e3, busy: HOUR },
  busyTxPerDay: 1500, // lebih dari ini = bot atau kebanjiran spam: tidak dihitung sebagai suara

  signal: {
    windowMs: 3 * HOUR, // pembelian dianggap "bersama" kalau terjadi dalam jendela ini
    minBuyUsd: 25, // di bawah ini receh, tidak dihitung
    soldOutPct: 50, // sudah menjual >= 50% = tidak lagi dihitung memegang
    sameSlot: 1, // beli di blok yang sama / bersebelahan = dianggap satu orang
    linkSec: 3, linkCoins: 4, // dua wallet yang di >= 4 koin beli berselisih <= 3 detik = satu orang
    caps: [[3, 'kuat'], [2, 'sedang'], [1, 'lemah']], // label menurut jumlah suara, sekaligus menentukan modal
    maxJudgePerCoin: 3,
  },
  // Pengaman, bukan indikator: koin yang tidak bisa dijual atau belum lulus tidak dikirim ke Haiku
  gate: { minLiquidityUsd: 1000, // di bawah ini praktis tidak bisa dijual
    honeypotBuys: 100, honeypotSellRatio: 0.05 },

  // ATURAN MASUK. Keputusan pemilik 24 Des 2026: tahap awal IKUT OTOMATIS. Begitu smart wallet masuk, posisi
  // langsung dibuka tanpa menunggu pendapat Haiku, tanpa batas kenaikan harga, dan tanpa batas likuiditas $15K
  // (di MC kecil harga selalu melompat begitu mereka masuk). Haiku tetap menulis pendapatnya, supaya nanti
  // terlihat apakah saringannya memperbaiki hasil. auto: false = Haiku kembali jadi penentu.
  rules: {
    auto: true,
    // Jalur 1: ikut satu wallet
    solo: { minBuyUsd: 100, maxAgeMs: 10 * MIN, maxPremiumPct: null, minLiquidityUsd: 0, minHoldMs: 0, maxOpen: null, dropAfter: 10 }, // rugi total setelah sekian kali diikuti = masuk blacklist
    // Jalur 2: dua wallet atau lebih
    bersama: { maxPremiumPct: null },
    dailyLossUsd: null, // null = tidak dibatasi selama tahap awal. Kalau diisi: rugi sebanyak ini dalam sehari (WIB) = tidak membuka posisi sampai besok
  },

  // Hasil satu koin: menang = +50% dulu, kalah = -30% dulu, datar = 24 jam tanpa keduanya
  outcome: { winPct: 50, losePct: -30, maxMs: 24 * HOUR },

  // Rapor wallet: naik ke Inti hanya kalau semua terpenuhi
  core: {
    days: 30, minCoins: 20, minWinRate: 0.35, minHoldMs: 5 * MIN,
    trialUntil: 10, // selama wallet Inti belum sebanyak ini, Cadangan ikut bersuara (masa uji)
  },

  haiku: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    model: process.env.HAIKU_MODEL || 'claude-haiku-5-5',
    priceInPerM: 0.10, priceOutPerM: 0.50, // $ per 1 juta token
    dailyUsd: Number(process.env.HAIKU_DAILY_USD || 0.2),
    maxCalls: Number(process.env.HAIKU_MAX_CALLS || 150),
    evalAt: '06:10', // WIB
    similar: 6, // jumlah kasus mirip yang dibaca sebelum memutuskan
    maxLessons: 10,
    minSamples: 10, // pelajaran baru butuh minimal sekian koin
    lessonTrial: 20, // setelah sekian keputusan selesai, pelajaran diuji
    lessonDrop: 0.10, // dibuang kalau ketepatan turun >= 10 poin dibanding sebelum pelajaran itu ada
  },

  paper: {
    startUsd: 1000,
    size: { lemah: 25, sedang: 50, kuat: 100 },
    takeProfitPct: 100, stopLossPct: -80, maxHoldMs: 24 * HOUR,
    costPct: 1.5, // biaya + slippage tiap beli dan tiap jual
    maxOpen: null, // null = tidak dibatasi; pembatasnya hanya saldo
    exitWhenLeftPct: 50, // keluar kalau >= 50% suara saat beli sudah menjual
  },
};
