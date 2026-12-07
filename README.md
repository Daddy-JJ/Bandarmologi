# Bandarmology Dashboard — IDX Smart Money

Trading dashboard untuk memantau **kampanye broker (asing & lokal) di BEI**:
kalender net flow harian, durasi kampanye, net cost, serapan, dan rencana
eksekusi dengan stop loss berbasis ATR.

Statis (HTML/CSS/JS murni, tanpa build step) — bisa dibuka lokal atau di-host
di Vercel apa adanya.

---

## Struktur

```
bandarmology-dashboard/
├── index.html                  # app shell
├── vercel.json                 # config deploy statis
├── assets/
│   ├── css/tokens.css          # design tokens (ui-ux-pro-max)
│   ├── css/app.css             # komponen + layout
│   └── js/
│       ├── lib.js              # format angka + chart SVG
│       └── app.js              # router, view, drawer
├── data/
│   ├── dashboard.json          # hasil build — SATU-SATUNYA file yang dibaca UI
│   └── raw/                    # snapshot mentah dari MCP EODMAX
├── design-system/
│   └── bandarmology-calendar/  # MASTER.md + tokens (generated)
└── scripts/
    ├── build_data.py           # raw -> dashboard.json
    └── backtest.py             # uji daya prediksi sinyal -> raw/validation.json
```

---

## Temuan QA: apa yang diperbaiki setelah audit ulang

Audit ulang sebagai analis menemukan cacat metodologis, bukan cuma kosmetik. Semua sudah diperbaiki:

| # | Cacat | Dampak kalau dibiarkan | Perbaikan |
|---|---|---|---|
| 1 | KPI "Net asing/lokal" hanya menjumlahkan pasangan yang **positif** | Angka tampak +2,79 T padahal flow agregat sebenarnya **−864 M**. Artefak seleksi, bukan flow pasar | Diganti flow agregat bertanda dari `breadth`, plus kolom pemerintah agar ketiganya menutup ke nol |
| 2 | Band entry bisa selebar **25%** (BREN: 2.310–2.880), lalu R:R dihitung dari batas bawah | R:R tampak 2,57 padahal band itu tidak akan pernah terisi. Rencana palsu | Band dibatasi 4%, R:R dihitung dari **titik tengah** band |
| 3 | TP1 memakai resistance yang sedang ditembus | Kalau close = high 20 hari, TP1 = harga sekarang → R:R ambruk jadi 0,38 | Deteksi breakout: kalau close ≥ 99% high20, TP1 dari measured move R, bukan resistance |
| 4 | Vonis "DISTRIBUSI" untuk broker yang baru keluar | BCA Sek & Stockbit dilabeli distributor padahal net 66 sesi masih +1,03 T / +0,95 T | Ditambah vonis **ROTASI / KELUAR** bila net66 masih positif dan lebih besar dari net24 |
| 5 | Tidak ada uji daya prediksi sama sekali | Dashboard terlihat seperti sistem padahal belum pernah diuji | `scripts/backtest.py`: walk-forward 66 sesi, lead-lag, excess return berpasangan |
| 6 | Tidak ada gate likuiditas | Emiten tipis masuk watchlist | Median `tradeValue` 20 sesi ≥ Rp 5 M, ditampilkan per pasangan |
| 7 | Tidak ada ukuran posisi | Rencana berhenti di R:R, tidak bisa dieksekusi | Kolom lot per Rp 1 juta risiko |
| 8 | Tidak ada skor setup | Sulit membandingkan 16 pasangan | Skor 0–10 transparan dengan catatan poin per komponen |
| 9 | Istilah tidak didefinisikan | "Serapan", "net cost", "vonis" ambigu | Glosarium collapsible di setiap halaman |

**Satu cacat yang TIDAK diperbaiki karena bukan bug:** baseline `n=875` vs sinyal `n=279` memang berbeda. Itu wajar — baseline menghitung semua hari, sinyal hanya hari yang memenuhi kriteria. Excess dihitung berpasangan per pasangan, jadi bukan selisih dua rata-rata agregat (+3,89 pp). Penjelasan ini sekarang ada di UI.

---

## Menjalankan lokal

```bash
cd bandarmology-dashboard
python scripts/build_data.py     # bikin data/dashboard.json
python scripts/backtest.py       # bikin data/raw/validation.json (opsional, lambat)
python -m http.server 8080       # buka http://localhost:8080
```

`file://` tidak akan bekerja karena `fetch()` diblokir CORS — wajib lewat server.

---

## Deploy ke Vercel

```bash
npm i -g vercel
vercel            # preview
vercel --prod     # produksi
```

Tidak ada build command; `outputDirectory` = root repo. `vercel.json` sudah
mengatur cache: `dashboard.json` selalu revalidate, aset immutable.

---

## Temuan penting: sinyal ini FILTER, bukan TRIGGER

`scripts/backtest.py` menguji sinyal kampanye (20 sesi terakhir ≥70% hari net
beli dan net > 0) terhadap 66 sesi data nyata, horizon 10 sesi ke depan.

Hasil pada snapshot 2026-12-04:

| Metrik | Nilai |
|---|---|
| Baseline acak (semua hari) | −4,63% · win 32% |
| Setelah sinyal | −0,74% · win 47% |
| **Excess return** | **+2,41%** (median +1,51%) |
| Konsistensi antar pasangan | 12 dari 14 positif |
| Lead-lag L1 / L3 / L5 | +0,07 / +0,12 / +0,09 |

**Cara membacanya:**

1. **Excess positif dan konsisten** — sinyal memang mengalahkan memilih hari
   acak pada saham yang sama. Net flow punya informasi.
2. **Return absolut masih negatif** — tapi itu karena periodenya turun (median
   universe −16,7%, hanya 2 dari 15 ticker naik). Sinyal tidak membalik pasar.
3. **Lead-lag mendekati nol** — tidak ada sisa informasi setelah hari kejadian.
   Artinya net beli hari ini **tidak** bisa dipakai untuk menebak harga besok.

**Konsekuensi operasional:** pakai flow untuk **menyaring kandidat dan
menghindari yang buruk**, bukan untuk menentukan waktu entry. Entry tetap dari
harga: breakout-retest atau pullback ke support. Ini konsisten dengan temuan
skill bandarmologi — yang bisa ditradingkan adalah durasi konsistensi, bukan
sinyal harian.

---

## Gate yang sudah dipasang

| Gate | Aturan | Alasan |
|---|---|---|
| Likuiditas | median `tradeValue` 20 sesi ≥ Rp 5 M | di bawah itu exit tidak bisa direncanakan |
| Lebar band entry | maksimum 4% dari harga acuan | band 25% bukan rencana, R:R-nya palsu |
| Basis R:R | titik tengah band | batas bawah band membuat R:R selalu tampak bagus |
| SL | `max(entry−1,8·ATR14, entry×0,90)` | di bawah 1,4× ATR = noise |
| Fee | beli 0,15% / jual 0,25% | R:R net, bukan bruto |
| Anti-kejar | harga > 12% di atas net cost broker → tolak | di situ kamu jadi exit liquidity |
| Struktur | jatuh > 12% atau di bawah MA20 → SPEKULATIF | lawan arus, posisi dipotong setengah |

---

## Aturan integritas data

- **Semua angka di UI berasal dari `data/dashboard.json`**, yang hanya bisa
  dihasilkan `scripts/build_data.py` dari `data/raw/`. Tidak ada angka yang
  ditulis manual ke HTML.
- Field yang tidak bisa dihitung dikirim `null` dan UI menampilkan `—`.
  Jangan pernah mengisi dengan tebakan.
- **Net asing + lokal + pemerintah harus menutup mendekati nol** per sesi.
  Itu uji integritas: kalau tidak nol, ada kelompok investor yang belum
  terklasifikasi atau ada hari yang hilang.
- Broker summary = aktivitas **perantara**, bukan beneficial owner. Kode broker
  bukan nama bandar.

---

## Memperbarui data

1. Tarik data baru lewat MCP EODMAX (`get_broker_history`, `get_eod_history`,
   `get_broksum_ticker_brokers`, `get_broksum_ticker_history`).
2. Simpan ke `data/raw/` dengan nama file yang sama.
3. `python scripts/backtest.py && python scripts/build_data.py`
4. Commit `data/dashboard.json` + `data/raw/validation.json`, deploy.

Jadwal wajar: tiap hari bursa setelah 18.00 WIB (arsip broksum EOD terbit
setelah sesi tutup).

---

## Keterbatasan yang harus disadari

- **Sampel kecil**: 16 pasangan, 15 ticker, 66 sesi. Ini bukan backtest
  portofolio — tidak ada compounding, slippage, atau biaya pinjam.
- **Broker summary bukan identitas pemilik.** Satu broker bisa mewakili banyak
  klien dengan niat berbeda.
- **Net cost adalah estimasi** dari `net value ÷ (net lot × 100)`. Kalau broker
  melakukan transaksi dua arah dalam jumlah besar, angkanya makin kasar.
- **Periode uji kebetulan downtrend tajam.** Excess positif di sini belum diuji
  pada pasar naik.
- **Data EODMAX bukan real-time.** Keputusan intraday tidak bisa memakai
  dashboard ini.

---

Bukan ajakan transaksi maupun nasihat keuangan personal.
