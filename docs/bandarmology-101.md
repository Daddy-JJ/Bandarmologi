# Bandarmology 101 — Konsep Domain & Pemetaan ke Project

> **Sumber materi:** E-Book *Panduan Lengkap Bandarmology 101: Dari Dasar Untuk Pemula — Membaca Jejak Smart Money* (DataSahamID / `datasahamid.com`, 5 Bab).
> **Status dokumen:** Pengetahuan domain konseptual untuk membantu desain fitur, interpretasi data, AI brief, dan UI copy di repo ini. **Tidak menggantikan** aturan kuantitatif dan hard gates di [Business rules](business-rules.md) maupun [Adimology target engine](adimology.md).

---

## 1. Prinsip Dasar Bandarmology
- **Hukum Supply & Demand:** Indikator teknikal maupun berita tidak menggerakkan harga saham tanpa perputaran uang riil yang dieksekusi di pasar. Berita dan opini bisa direkayasa, tetapi data transaksi meninggalkan jejak faktual.
- **Bandar / Market Maker / Smart Money:** Pelaku bermodal masif (institusi keuangan, fund manager, perusahaan sekuritas, dana pensiun, konglomerasi). Mereka berperan menjaga likuiditas pasar; tanpa mereka, harga cenderung lebih liar dan minim arah.
- **Ritel:** Investor/trader individu dengan dana pribadi. Jumlah banyak, tetapi modal per individu tidak cukup menggerakkan harga. Ritel tanpa pemahaman aliran dana rentan membeli saat euforia (distribusi) dan menjual saat panik (akumulasi), sehingga menjadi likuiditas bagi bandar.
- **Tujuan analisis:** Menyelaraskan posisi dengan jejak *big money* (ikut arus akumulasi, hindari jebakan distribusi), bukan melawan pasar.

### Siklus 4 Fase Pergerakan Bandar
1. **Akumulasi bertahap:** Membeli saham perlahan di rentang harga relatif rendah/mendatar (*sideways*) tanpa memicu lonjakan harga drastis; volume dapat meningkat berkala tanpa perubahan harga ekstrem.
2. **Mark Up:** Mendorong harga naik setelah posisi cukup terkumpul.
3. **Distribusi:** Menjual saham secara bertahap di harga tinggi kepada pasar (sering bergerak *sideways* di area atas setelah kenaikan signifikan), hingga daya beli penopang habis.
4. **Mark Down:** Membiarkan atau menekan harga turun setelah distribusi selesai.

---

## 2. Pemisahan Foreign (Asing) vs Local (Lokal)
Prinsip utama: **"Siapa yang beli" jauh lebih penting daripada "berapa banyak yang beli."** Mencampur semua transaksi tanpa memisahkan asal arus dana (*Foreign* vs *Local/Domestic*) mengaburkan sinyal.

| Dimensi | Foreign (Asing) | Local (Domestik) |
|---|---|---|
| **Pelaku** | Global fund / hedge fund, sovereign wealth fund, asset management internasional, ETF & dana pasif indeks global (mis. rebalancing **MSCI**) | Ritel individu, sekuritas lokal, reksadana domestik, dana pensiun (BPJS, Taspen), perusahaan/konglomerasi lokal |
| **Karakter** | Berbasis data & makro global (suku bunga, inflasi, geopolitik), disiplin & sistematis (*automated order*), modal sangat besar | Beragam dari profesional hingga spekulatif; lebih reaktif terhadap berita/sentimen & emosi (*fear & greed*) |
| **Dominasi umum** | Sering menjadi penggerak utama saham *big cap / blue chips* (contoh di materi: BBCA, BBRI, TLKM) | Lebih dominan di saham *second liner* dan spekulatif; sering menjadi penggerak awal saham kecil atau likuiditas saat distribusi |

### Matriks Membaca Harga × Arus Asing (untuk saham yang dipengaruhi asing)
- **Harga naik + Foreign akumulasi:** Kenaikan cenderung lebih sehat dan berkelanjutan.
- **Harga naik + Ritel/Local euforia (Foreign jual):** Patut dicurigai sebagai jebakan *Mark Up* / distribusi.
- **Harga turun/stagnan + Foreign diam atau akumulasi:** Potensi akumulasi diam-diam (perlu konfirmasi multi-sesi).
- **Harga turun + Foreign distribusi konsisten:** Potensi awal tren turun berlanjut.

---

## 3. Tiga Komponen Data Transaksi & Kepemilikan

### A. Broker Summary (*Broksum*)
Rekapitulasi transaksi harian per broker setelah jam perdagangan selesai (`Buy Side`: `B.val`, `B.lot`, `B.avg`; `Sell Side`: `S.val`, `S.lot`, `S.avg`; tampilan `Regular` / `Net` / `Activity`).

- **Wajib pisahkan `-F` (Foreign) vs `-D` (Domestic):** Waspadai **Ilusi Kode Broker** — broker hanyalah perantara/pintu masuk, bukan satu entitas tunggal. Satu kode broker (contoh di materi: `AK` pada TLKM) bisa dipakai sekaligus oleh `AK-D` di sisi *Net Buy* dan `AK-F` di sisi *Net Sell*. Menghafal kode broker tanpa memisahkan `-F` dan `-D` menyesatkan.
- **Jangan pakai snapshot 1 hari:** Satu hari transaksi besar terlalu berisik/acak; cari konsistensi pola selama beberapa hari hingga minggu.
- **Jangan baca terpisah dari harga:** Broker Summary tidak menunjukkan niat asli maupun pemilik akhir dana, sehingga harus dikombinasikan dengan Foreign Flow dan pergerakan harga.

### B. Data Kepemilikan (*Ownership Composition*)
Menjawab **siapa yang benar-benar memegang saham saat ini** (komposisi Lokal vs Asing, Scripless vs Scrip) berdasarkan 9 tipe investor:
- `IS` — **Insurance** (perusahaan asuransi)
- `ID` — **Individual** (investor perorangan / ritel)
- `CP` — **Corporate** (perusahaan / PT)
- `MF` — **Mutual Fund** (reksadana)
- `PF` — **Pension Fund** (dana pensiun, mis. BPJS Ketenagakerjaan, Taspen)
- `FD` — **Foundation** (yayasan / entitas nirlaba)
- `SC` — **Securities Co** (perusahaan sekuritas / broker)
- `IB` — **Bank** (institusi perbankan)
- `OT` — **Others** (entitas lain di luar kategori utama)

### C. Data Kepemilikan ≥ 1% (*Detailed Investor*)
Berdasarkan keterbukaan informasi OJK/IDX, pemegang saham ≥ 1% dari total saham beredar dilaporkan beserta nama entitas spesifik dan jumlah kepemilikannya (Scripless + Scrip).
- Menjawab pertanyaan lanjutan dari komposisi tipe investor (bukan hanya "% Mutual Fund" atau "% Asing", tetapi nama pengelola/entitasnya).
- Memungkinkan pelacakan **portofolio lintas-emiten** satu entitas (Total Emiten, Total Value Rp, Δ Periode) serta **Historical Holdings** per emiten dari waktu ke waktu untuk melihat ekspansi atau pengurangan eksposur secara menyeluruh.

---

## 4. Foreign Flow Kumulatif & Regime Penggerak Harga

### Rumus Garis Foreign Flow Kumulatif
$$\text{Foreign Flow}_t = \text{Foreign Flow}_{t-1} + (\text{Net Buy atau Net Sell Asing}_t)$$

- **Uptrend (naik terus):** Asing konsisten *net buy* → indikasi akumulasi berlangsung.
- **Sideways (mendatar):** Tidak ada aktivitas *net buy/sell* signifikan → asing "diam".
- **Downtrend (turun terus):** Asing konsisten *net sell* → indikasi distribusi berlangsung.
- **Korelasi wajib dengan harga:**
  - *Harga naik + Foreign Flow turun* → tanda bahaya pada saham kendalian asing (potensi jebakan *Mark Up* yang ditopang pembelian ritel).
  - *Harga turun/stagnan + Foreign Flow naik* → potensi akumulasi diam-diam selama fase akumulasi panjang.

### Label Regime Penggerak Harga (`FOREIGN` / `DOMESTIC` / `NETRAL`)
Menunjukkan pihak mana yang alirannya paling selaras dengan pergerakan harga pada rentang waktu yang dipilih:
- **`FOREIGN`:** Pergerakan harga paling banyak mengikuti aktivitas transaksi asing (contoh historis di materi: BBCA).
- **`DOMESTIC`:** Pergerakan harga lebih banyak mengikuti aktivitas transaksi lokal/domestik.
- **`NETRAL`:** Tidak ada pihak dominan yang jelas menggerakkan arah harga.
- **Pergeseran regime (*Timeframe & Regime Shift*):** Dominasi bersifat historis pada rentang waktu terpilih dan dapat berganti antar periode (contoh di materi: CBDK bergantian antara `NETRAL`, `DOMESTIC`, dan `FOREIGN`). Selalu cek pihak yang sedang dominan pada periode analisis sebelum menyimpulkan dari satu sisi saja.

---

## 5. Jebakan Psikologis: Mark Up vs Mark Down
- **Jebakan Mark Up (Ilusi Harga Naik / FOMO):**
  - Muncul di tengah **fase Distribusi** saat garis aliran dana (mis. Foreign Flow) terus merosot tajam, namun candlestick ditarik naik beberapa kali tanpa dukungan volume akumulasi signifikan.
  - Tujuan: menciptakan ilusi *bottoming/rebound* agar ritel FOMO masuk dan menyerap barang yang sedang dibuang bandar sebelum harga turun lebih dalam.
- **Jebakan Mark Down (Ilusi Harga Hancur / Panic Selling):**
  - Muncul di **fase Akumulasi** saat harga dibanting turun drastis tanpa disertai distribusi besar dari bandar (garis Foreign Flow justru mendatar atau perlahan naik).
  - Tujuan: memicu ketakutan massal agar ritel *cut loss* di harga bawah sehingga bandar dapat menampung di harga diskon.

---

## 6. Lapisan Lanjutan: Corporate Action
Aksi korporasi (**Rights Issue, Stock Split, Dividen, Tender Offer, Warrant, Bonus, Reverse Split**) dapat mengubah struktur kepemilikan secara signifikan dan sering menjadi momen pergerakan pihak besar yang tidak selalu terbaca dari transaksi reguler harian semata. Dalam riset dan evaluasi historis project ini, corporate action wajib dikontrol agar tidak mendistorsi interpretasi harga, kepemilikan, maupun backtest.

---

## 7. Pemetaan ke Kondisi Repo & Guardrails Project Ini
Saat menerapkan konsep Bandarmology 101 di `bandarmology-dashboard`, bedakan **yang sudah aktif di repo** dari **gap/backlog**:

### Sudah Aktif di Repo
1. **Semua hitungan & keputusan di Python (`scripts/`):** UI (`*.html`, `assets/js/`) hanya memformat, memfilter, dan menampilkan bukti (`AGENTS.md`).
2. **Anti-ilusi & anti-noise kuantitatif ([business-rules.md](business-rules.md), [adimology.md](adimology.md)):**
   - Gunakan jendela **5/10/21/63 sesi perdagangan aktual** (transaksi 1 hari diklasifikasikan sebagai `NOISE`).
   - Hitung **akumulasi NET** (`netValue`, `netLot`, `netCost`), bukan gross buyer / gross `blot` agar broker turnover besar yang beli-jual berimbang tidak salah dianggap bandar.
   - Tolak `netCost` artefak (harus dalam rentang `±5%` VWAP beli/jual) dan tandai data hilang sebagai `null` + alasan eksplisit (jangan isi nol palsu).
   - Blokir fase **Distribution** / **Markdown** dari rating `A` (`BUY_SETUP`), dan blokir sinyal beli tanpa trigger terkonfirmasi + Stop Loss struktural.
3. **Regime Dominasi (`FOREIGN` / `DOMESTIC` / `NETRAL`) & Foreign Flow Kumulatif:**
   - Sudah aktif di `scripts/decision_engine.py` (`build_market_dominance_series`, ambang `±5%` dari `foreignNet / tradeValue`), divalidasi di `scripts/decision_contract.py`, dan divisualisasikan di `assets/js/decision.js` (`buildDominanceSpans` + mode `Asing Net (Pasar)`).
4. **Keterlacakan data & kesegaran (Data Freshness):** Setiap payload membawa `data_as_of` / `dataAsOf` dan status kualitas (`ok | partial | stale | insufficient`).

### Gap / Backlog yang Masih Harus Dijaga
1. **Pemisahan baris `-F` vs `-D` per kode broker:** `decision_inputs.py` dan `build_bandar_intel.py` sudah membaca `broker_type` (`BROKER_TYPE_FOREIGN`/`BROKER_TYPE_LOCAL`) sebagai `brokerOrigin`, namun agregasi masih dikunci per `(date, brokerCode)` (belum memecah `AK-F` dan `AK-D` sebagai dua baris terpisah bila terjadi di hari yang sama). Sementara itu, `IDX_BROKER_DIR` di `assets/js/lib.js` dan set `FOREIGN` di `scripts/build_data.py` mengklasifikasikan **tipe institusi broker** (Lokal/BUMN/Asing), bukan asal klien akhir.
2. **Data Kepemilikan 9 Tipe Investor & Kepemilikan ≥ 1%:** Belum terhubung ke snapshot `decisions.json`, `radar.json`, maupun `bandar_intel.json`.
3. **Kontrol Corporate Action Penuh:** Riwayat dividen tersedia di Layer 2 (`data/layer2.json`), tetapi penyesuaian penuh untuk Rights Issue, Stock Split, Tender Offer, Warrant, Bonus, dan Reverse Split belum terintegrasi ke backtest/engine.
