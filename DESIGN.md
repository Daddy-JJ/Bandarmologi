# Design Rules — Bandarmology Dashboard

Panduan rasa produk dan tata letak untuk antarmuka trader individu (`index.html`, `intel-bandar.html`, `decision.html`). Mengacu pada prinsip repo di [AGENTS.md](AGENTS.md).

## Copy & Bahasa Trader

- **Tanpa catatan teknis developer di UI.** Jangan tampilkan `UNLOCKED`, emoji gembok `🔓`, `Cache HIT`, `Sisa kuota`, perintah CLI (`python scripts/...`, `npm run build:data`), nama environment variable (`GEMINI_API_KEY`, `.env.local`), endpoint internal (`/api/mcp`, `/api/analyze`), maupun nama file JSON mentah (`data/*.json`) pada teks layar, tooltip, atau pesan error. Gunakan bahasa Indonesia yang langsung dipahami trader individu.
- **Pertahankan badge fakta sumber dan tanggal `EOD`.** Pada `intel-bandar.html` dan `decision.html`, tetap tampilkan penanda sifat data (`FAKTA`, `ESTIMASI`, `OPINI`) beserta kode `EOD` dan tanggal `asOf` aktual dari payload — jangan diganti dengan `new Date()`.
- **Gunakan `"Histori Singkat"` untuk data `<10` / `<21` sesi.** Seluruh label filter, badge status, pill baris, dan panduan di layar memakai istilah `"Histori Singkat"` (jangan tampilkan kata `"Bootstrap"` ke pengguna). Kunci internal JSON & filter (`bootstrap`, `bootstrap_radar`, `bootstrapStatus`, `isBootstrapping`) tetap dipertahankan.

## Arsitektur Informasi & Tata Letak

- **Satu tempat untuk satu alat.** Jangan menaruh screener di dalam screener; preset filter berada di rail navigasi kiri utama, bukan bersarang di dalam workspace tabel.
- **Satu area kerja utama per tab.** Tampilkan ringkasan KPI dan kesimpulan utama di atas, lalu bagi detail sekunder ke maksimal 4 tab `.desk-tabs` yang mendukung keyboard (`ArrowLeft`, `ArrowRight`, `Home`, `End`) dan menjaga tab aktif saat berpindah emiten.
- **Tabel screening terlihat di atas lipatan `1280×800`.** Kartu ringkasan lensa di atas tabel dibatasi 1 baris deskripsi singkat agar filter dan header tabel `Hasil Screening` langsung terbaca tanpa menggulir.
- **Tidak ada kolom aksi terpotong di desktop `1280×800`.** Izinkan sel daftar beberapa emiten membungkus baris (`white-space: normal`) dan taruh nilai nominal sekunder di baris kedua agar kolom kanan (`Cockpit →`, `Anchor 21D`) muat utuh tanpa overflow horizontal.

## Tipografi & Keterbacaan

- **Ukuran teks minimum:** `≥ 11px` untuk badge, pill, dan label meta; `≥ 12px` untuk isi tabel, konteks, dan paragraf antarmuka pada tema gelap maupun terang.

## Guardrail Otomatis

- Regression test di `tests/lib_helpers.test.mjs` menjaga agar file HTML dan script UI (`assets/js/*.js`) bebas dari istilah developer terlarang (`UNLOCKED`, `🔓`, `GEMINI_API_KEY`, `.env.local`, `Cache HIT`, `Sisa kuota`, `python scripts/`, `npm run build:data`).
