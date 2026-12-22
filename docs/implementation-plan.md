# Implementation plan dan status handoff

## Kondisi saat audit
**Status:** Core, builder, kontrak dan halaman keputusan terintegrasi secara lokal. Enam tes Python ditemukan dan lulus; snapshot 15 emiten lolos validasi. Data historis bukan sinyal aktif. Kalender resmi BEI, validasi walk-forward dan QA rilis publik masih diperlukan.

## Urutan kerja (satu vertical slice per perubahan)
1. **P0: Pulihkan core + reproduksi.** Verifikasi file, impor, test runner; integrasikan input nyata dan contoh insufficient sampai JSON muncul dan keputusan dapat ditampilkan. Bekukan schema metadata + nested, tambah regression test untuk plan A dan no-plan B–D.
2. **P0: Gate dan fixture.** Fixture accumulation, markup, distribution, markdown, mixed, insufficient. Uji one-day, 3/5 tanpa trigger, markdown, R:R rendah, net lot ≤0, skor batas, stale, origin registry, identitas actor, blockedReason, dan ATR hilang. Tambah kasus gap tanggal, no-row vs flat, coverage 63 parsial, future leakage, TP/SL urutan harga dan tick boundaries.
3. **P0: Ganti jalur keputusan pengguna.** Bedakan plan legacy dari plan engine atau arahkan pengguna ke engine baru; hindari dua vonis yang tampak setara. Smoke test semua rating dengan fixture, cek valid/salah/empty/stale fetch, keyboard dan viewport 390/768/1440. Simpan bukti QA tanpa mencampur fixture dengan data produksi.
4. **P1: Operasional/deploy.** Tambah inspeksi freshness berbasis sesi BEI, manifest data, publish allowlist, CI, dan rollback ke snapshot tervalidasi. Uji Vercel Preview setelah hak distribusi data jelas. Tidak ada background refresh/deploy otomatis tanpa mandat.
5. **P2: Research & Kedalaman Data Eksternal (#9).** Walk-forward out-of-sample dengan data point-in-time dan biaya/slippage, kontrol corporate action non-dividen dan bias seleksi serta overlap sinyal, baseline pada ticker/rezim yang setara, paper trading sebelum real money. Integrasi eksternal berikutnya (bila feed tersedia, jangan dipalsukan): pemisahan broksum `-F`/`-D` per `(date, brokerCode)`, komposisi 9 tipe investor & keterbukaan kepemilikan `≥1%` OJK/KSEI. Jangan ubah gate dari sampel singkat saja.

## Command verifikasi dari root
```bash
python -m unittest discover -s tests
python scripts/build_decisions.py
node --check assets/js/decision.js
python -m compileall -q scripts tests
python -m http.server 8080 --bind 127.0.0.1
```
`node --check` dan `compileall` hanya syntax checks; lint/typecheck khusus perlu konfigurasi eksplisit sebelum diklaim. Buka `/decision.html` dan cek Network + console; hentikan server sesudah tes. Catat jumlah test yang benar-benar ditemukan, hasil build, versi schema/snapshot, serta isu yang memang belum selesai.
