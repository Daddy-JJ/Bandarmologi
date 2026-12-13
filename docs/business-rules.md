# Business rules — spesifikasi target

## Flow
Gunakan **5/10/21/63 sesi perdagangan aktual** berakhir pada cutoff (jendela 5 & 10 untuk konfirmasi kampanye agar deteksi tidak telat pantau; 21 & 63 untuk konteks struktur dan konsistensi jangka menengah). Rasio = net-buy days / observasi valid (flat valid ikut denominator; missing tidak). Laporkan coverage terhadap sesi diharapkan; gap tidak memperpanjang streak. `netValue = buyValue−sellValue`, `netLot = buyLot−sellLot`, `syntheticNetCost = netValue/(100×netLot)` hanya jika netLot positif dan hasil dapat ditafsirkan; bukan cost basis. VWAP tiap sisi = value/(100×lot sisi). Tandai proksi tidak stabil bila net lot kecil atau hasil anomali. Korelasi L1/3/5 gunakan kalender yang sama; jangan lompat missing.

| Kelas | Bukti yang dibutuhkan |
|---|---|
| STRONG_ACCUMULATION | Lolos `ACCUMULATION` + jendela 63 sesi ≥70% hari beli, net positif material terhadap turnover (`>10%` gross), cost proxy di bawah close |
| ACCUMULATION | **Jendela 5 sesi** (≥3/5 hari beli alias rasio ≥60% & coverage ≥80%, streak positif di sesi terakhir) **DAN jendela 10 sesi** (rasio hari beli ≥60%, net positif >10% gross, coverage ≥80%) |
| MIXED_ROTATION / TURNOVER | Aktor material berlawanan atau beli/jual seimbang. Flow investor asing menjadi konteks tersendiri, tidak menentukan origin atau tujuan rotasi |
| DISTRIBUTION | Net negatif, tekanan jual berulang/meningkat pada jendela 5 dan 10 sesi (≥60% hari jual), turnover tanpa kemajuan harga |
| NOISE | Satu sesi, flow tidak material, coverage lemah atau saham sangat tipis; beri alasan |

## Fase dan trigger
Markdown: LL/LH, support jebol tanpa reclaim; blok D. Accumulation: range setelah turun, support bertahan, kontraksi/serapan didukung flow. Markup: HH/HL, breakout/retest atau pullback sehat. Distribution: failed breakout/lower high dengan campaign memburuk. Bukti kurang → `UNCLASSIFIED`; tampilkan confidence, tanggal evaluasi, alternatif, dan bukti pembantah.

Trigger harus independen dari satu hari flow: `SUPPORT_REJECTION` (uji level, reclaim, candle rejection, aktor masih beli); `BREAKOUT_RETEST` (breakout volume ≥1,5× baseline 20 sesi sebelumnya, retest bertahan); `MARKUP_PULLBACK` (HH/HL, volume pullback turun, reversal/reclaim); `RANGE_ACCUMULATION_BREAKOUT` (range terbentuk, support bertahan, validasi volume, tidak extended). Ukur resistance dari bar yang sudah tersedia sebelum trigger. Volume/level tidak tersedia berarti syarat tidak teruji, bukan pass.

## Risk dan rating
Support/swing low menentukan invalidation, buffer tick/spread bila tersedia; ATR hanya sanity check. ATR hilang → warning, bukan auto-fail jika risk masih valid. Entry dan target harus bisa dijelaskan dari struktur; jangan membuat TP untuk mengejar R:R. Hitung R:R TP1 dari entry yang dinyatakan (uji juga ujung mahal), fee realistis, dan sizing `floor(riskBudget/(100×riskPerShare))` lot sebelum batas kas/likuiditas; gap/slippage dapat melampaui risk budget. Contoh budget 0,5–1% ekuitas bukan default personal.

- **A** hanya bila data layak/fresh, campaign positif multi-sesi (**5 sesi ≥3/5 + streak>0 DAN 10 sesi ≥60%**, sehingga kandidat tidak telat pantau; jendela 21/63 tetap direkam sebagai konteks), fase supportive, trigger valid, aktor tidak distribusi agresif, volume mendukung, entry/SL/TP1/TP2 & invalidation ada, R:R TP1 ≥1,5 (diuji pada batas atas `entryZone`).
- **B** flow valid, pantau aktif, tanpa trigger atau harga terlalu jauh. **C** mixed/satu hari atau risiko/level belum layak. **D** markdown, distribusi kuat, support jebol, data inti tidak cukup atau terlalu illiquid. Jika aturan bertumpuk, yang lebih konservatif menang. Tidak ada SL, level tidak tersedia, R:R buruk, insufficient atau one-day tidak pernah A; tanpa trigger maksimum B.
- Score tidak menentukan rating: +2 campaign 63 sesi ≥70%, +2 cost/VWAP sehat, +2 struktur, +1 volume, +1 dua aktor searah, +1 foreign/IHSG, +1 R:R. Penalti −2 sell streak ≥3/aktor berhenti, −2 tembus cost & support, −1 likuiditas/spread. Clamp 0–10 setelah penalti; setiap komponen menyimpan `tested/passed/failed/unavailable` dan `points: null` jika unavailable. Threshold materialitas, konsentrasi, streak, spread, dan stale harus punya konfigurasi, alasan dan regression test, bukan dianggap terbukti empiris.

## Intel Bandar (Posisi 21 Sesi, Dominasi Top 1/3/5 & Skenario Proyeksi)
Konfigurasi di `data/config/bandar_rules.json` (`rulesVersion: bandar-2.0.0`) berjalan terpisah sebagai menu **Intel Bandar** (`intel-bandar.html`) tanpa mengganti Rating `A–D` maupun `tradingPlan` Decision Engine v1:
- **Akumulator Inti (`leader`) vs Kandidat (`leaderCandidate`)**: hanya Top-3 pembeli net yang memiliki `porsi net lot ≥1% volume 21 sesi`, `coverage ≥80%`, `consistency ≥55%`, dan `netCost` berada dalam `±5%` rentang VWAP beli/jual yang lolos menjadi `leader`. Broker kecil di luar kriteria tidak pernah dipromosikan.
- **Konservasi Dua Sisi untuk Top 1/3/5 Tilt**: `netTilt = (TopBuy5 − |TopSell5|) / (TopBuy5 + |TopSell5|)` hanya dihitung saat sisi beli dan jual berimbang (`imbalance ≤65%`); arsip 1-broker atau data terpotong `limit=40` ditandai `BELUM TERUKUR`.
- **Denyut Arus (`3 / 5 / 21` Sesi)**: `ACCELERATING` (laju harian 3D & 5D > 21D positif), `FADING` (21D positif tetapi melambat), `REVERSING` (3D & 5D negatif meski 21D positif).
- **Skenario Proyeksi `R1 / MAX`**: dibangun dari `netCost + max(5%, ATR14) + komponen papan`, dibatasi `2×/3× ATR14` dari cost serta `3×/5× ATR14` dari pasar dalam tick BEI sah. Bila `R1 ≤ close` (`R1_BELOW_MARKET`) atau `leader` null -> `null` + alasan eksplisit. Status `BANDAR_UNDERWATER` (`close < netCost`) dihitung independen sebagai konteks posisi, bukan sinyal beli.
