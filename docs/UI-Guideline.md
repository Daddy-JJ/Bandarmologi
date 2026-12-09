# UI guideline

`decision.html` mengikuti Ringkasan: gunakan `tokens.css` dan `app.css` yang sama, termasuk sidebar, topbar, tipografi Fira dan kartu KPI/panel. Preferensi tema memakai `bd-theme` lintas halaman. CSS khusus Decision hanya untuk filter emiten, gerbang, detail dan kalender. Snapshot kedaluwarsa tetap terlihat dan tidak membuka rencana transaksi aktif.

- Hierarki: pemilih emiten kuadran 2×2 (A/B/C/D) → ringkasan keputusan → flow graph gabungan (gate + pohon keputusan) → rencana transaksi → bukti, penyangkal & risiko (3 zona ringkas + audit detail) → kalender flow broker (grafik visual + toggle tabel audit) → kampanye → analisa AI & dasar fakta. Badge harus menyebut PASS / WARN / FAIL / UNAVAILABLE; gunakan teks dan ikon, tidak hanya warna.
- Label BUY / SELL / FLAT / UNAVAILABLE untuk flow. BUY dalam kalender berarti broker net buy, bukan rekomendasi. Tampilkan unit Rp, Rp miliar, lot, lembar, %, dan R:R di lokasi yang jelas; detail sesi grafik dan tabel kalender harus tersedia via fokus/aktivasi.
- Pisahkan **FAKTA**, **ESTIMASI**, dan **OPINI/SKENARIO**. Untuk level turunan, beri konteks metode dan lookback. Jangan tampilkan placeholder numerik yang menyerupai harga.
- Mobile-first: grid 1/2 kolom lalu 4 jika cukup; sticky header/kolom tanggal tidak boleh menutupi fokus. Tabel scroll dalam container berlabel; gunakan heading, caption, `scope`, label form dan `aria-label` untuk tombol ikon.
- Tabel atau daftar vertikal berbasis tanggal/minggu/jam (seperti Kalender flow, tabel audit harian, ringkasan rotasi/net mingguan, intraday OFI, dan large trades) diurutkan dari paling baru di atas ke paling lama di bawah; grafik time-series horizontal tetap kiri-ke-kanan kronologis.
- Target WCAG AA: kontras teks normal ≥4,5:1; jangan hapus focus ring; hormati reduced motion; status dinamis memakai live region seperlunya. Uji keyboard dan kontras dark/light secara aktual, bukan sekadar mengandalkan token.
