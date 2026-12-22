# Design Rules — Bandarmology Dashboard (`Jalur Transit`)

Panduan sistem visual, bahasa produk, dan tata letak untuk antarmuka trader individu (`index.html`, `intel-bandar.html`, `decision.html`). Mengacu pada prinsip repo di [AGENTS.md](AGENTS.md) dan [PRODUCT.md](PRODUCT.md).

## Identitas Visual (`Jalur Transit` — KRL / MRT Jakarta Wayfinding)

- **Polaritas Dual-Theme (Light-First + Toggle Gelap):** Default **Ceramic Day** (`#F4F5F2` ground, `#112A46` MRT Navy rail, `#FFFFFF` panel, `#C9D2D0` hairline) dengan tombol toggle eksplisit **Mode Gelap/Terang** (`#theme-btn`, tersimpan di `bd-theme`) menuju **Midnight Platform** (`#0D1824` ground, `#09121C` rail, `#132231` panel). Kedua tema menjaga kontras WCAG AA `≥ 4.5:1`.
- **Tipografi:** `Schibsted Grotesk` untuk judul, navigasi, tombol, dan teks antarmuka; `Red Hat Mono` (`tabular-nums`) khusus untuk kode emiten, harga Rupiah, lot, persentase, dan tanggal. Ukuran teks minimum: **`≥ 11px`** untuk badge/pill/sumbu SVG; **`≥ 12px`** untuk isi tabel, konteks, dan paragraf.
- **Warna Semantik & Epistemik:** Signal Teal (`#0D7A5F` / `#2FB58F`) untuk `PASS`/`AKUMULASI`; Transit Ochre (`#B56C10` / `#E8A03B`) untuk `WARN`/`ESTIMASI`; Brick Red (`#B83227` / `#E06359`) untuk `FAIL`/`DISTRIBUSI`/`BLOKIR`. Dominasi pasar memakai Cobalt (`#1D5EA8` `FOREIGN`) vs Burnt Amber (`#C2591A` `DOMESTIC`). Badge `FAKTA`, `ESTIMASI`, dan `OPINI` memiliki warna berbeda yang jelas.
- **Gerakan Tenang (Operate Mode):** Transisi mekanis `160–200ms` (`cubic-bezier(0.2, 0, 0, 1)`), tanpa animasi count-up harga/lot, tanpa dot pulsing palsu pada data EOD, dan penuh dukungan `prefers-reduced-motion: reduce`.

## Copy & Bahasa Trader

- **Tanpa catatan teknis developer di UI.** Jangan tampilkan `UNLOCKED`, emoji gembok `🔓`, `Cache HIT`, `Sisa kuota`, perintah CLI (`python scripts/...`, `npm run build:data`), nama environment variable (`GEMINI_API_KEY`, `.env.local`), endpoint internal (`/api/mcp`, `/api/analyze`), maupun nama file JSON mentah (`data/*.json`) pada teks layar, tooltip, atau pesan error. Gunakan bahasa Indonesia yang langsung dipahami trader individu.
- **Pertahankan badge fakta sumber dan tanggal `EOD`.** Pada `intel-bandar.html` dan `decision.html`, tetap tampilkan penanda sifat data (`FAKTA`, `ESTIMASI`, `OPINI`) beserta kode `EOD` dan tanggal `asOf` aktual dari payload — jangan diganti dengan `new Date()`.
- **Gunakan `"Histori Singkat"` untuk data `<10` / `<21` sesi.** Seluruh label filter, badge status, pill baris, dan panduan di layar memakai istilah `"Histori Singkat"` (jangan tampilkan kata `"Bootstrap"` ke pengguna). Kunci internal JSON & filter (`bootstrap`, `bootstrap_radar`, `bootstrapStatus`, `isBootstrapping`) tetap dipertahankan.

## Arsitektur Informasi & Tata Letak

- **Satu tempat untuk satu alat.** Jangan menaruh screener di dalam screener; preset filter berada di rail navigasi kiri utama, bukan bersarang di dalam workspace tabel.
- **Satu area kerja utama per tab.** Tampilkan ringkasan regime, freshness per sumber (`EOD`, `Broker`, `Tick`, `OB`), dan kesimpulan utama di atas, lalu bagi detail sekunder ke maksimal 4 tab `.desk-tabs` bergaya underline transit yang mendukung keyboard (`ArrowLeft`, `ArrowRight`, `Home`, `End`) dan menjaga tab aktif saat berpindah emiten.
- **Quick-Audit `5D / 10D / 21D / 63D` terpadu.** Di `Screener Terpadu` (`intel-bandar.html`), panel detail tampil sebagai **sticky right Quick-Audit Drawer** di samping tabel dengan grafik batang divergen berpusat nol untuk arus bersih multi-sesi (arsir `∅` untuk data kurang, tanpa nol palsu). Visualisasi serupa tampil di `Stock Cockpit` (`decision.html`) berdampingan dengan `Unified Price Map` di bawah diagram jalur gerbang `FLOW → FASE → TRIGGER → RISK`.
- **Navigasi & Pencarian Cepat (`Ctrl+K` / `/`).** Ketiga halaman berbagi rail kiri MRT Navy, tombol Dark/Light eksplisit, Per-Source Freshness Strip, dan command palette pencarian cepat 67 emiten.
- **Isolasi Riset.** `adimology.html` tetap di luar navigasi utama dan dikecualikan dari artifact deploy publik; `radar.html` tetap redirect ke `intel-bandar.html?lensa=smart_money`.
- **Tabel screening terlihat di atas lipatan `1280×800`.** Kartu ringkasan lensa di atas tabel dibatasi 1 baris deskripsi singkat agar filter dan header tabel `Hasil Screening` langsung terbaca tanpa menggulir.
- **Tidak ada kolom aksi terpotong di desktop `1280×800`.** Izinkan sel daftar beberapa emiten membungkus baris (`white-space: normal`) dan taruh nilai nominal sekunder di baris kedua agar kolom kanan (`Cockpit →`, `Anchor 21D`) muat utuh tanpa overflow horizontal.

## Tipografi & Keterbacaan

- **Ukuran teks minimum:** `≥ 11px` untuk badge, pill, dan label meta; `≥ 12px` untuk isi tabel, konteks, dan paragraf antarmuka pada tema gelap maupun terang.

## Guardrail Otomatis

- Regression test di `tests/lib_helpers.test.mjs` menjaga agar file HTML dan script UI (`assets/js/*.js`) bebas dari istilah developer terlarang (`UNLOCKED`, `🔓`, `GEMINI_API_KEY`, `.env.local`, `Cache HIT`, `Sisa kuota`, `python scripts/`, `npm run build:data`).
