# PRD — Bandarmology Decision Dashboard IDX

## Masalah dan tujuan
Trader swing perlu membedakan broker campaign berulang dari flow satu hari serta memisahkan kandidat pantauan dari setup yang bisa diuji. Dashboard EOD merangkum FLOW → FASE → TRIGGER → RISK dan menunjukkan alasan kenapa sebuah saham belum layak masuk, termasuk data yang hilang.

## Pengguna dan scope
- Trader swing BEI: shortlist setelah sesi tutup, review fase dan struktur, catat invalidation. Analis: audit bukti ke data per sesi dan bandingkan jendela 5/21/63 sesi.
- MVP: pilih ticker, rating A–D, empat gate, decision tree, broker campaign, kalender, evidence dan counter-evidence Wyckoff, kartu plan hanya untuk A.
- Non-goals: eksekusi order, auto-trading, alert/pull intraday, menebak identitas pemilik dana dari kode broker (ilusi kode broker), janji profit, valuasi/fundamental menyeluruh jika sumber belum tersedia. Catatan: keterbukaan kepemilikan ≥ 1% OJK/IDX dan komposisi 9 tipe investor merupakan data publik yang sah sebagai backlog terpisah jika sumbernya terintegrasi. Deploy publik bukan bagian verifikasi lokal.

## Penerimaan rilis
- Semua keputusan dapat ditelusuri ke snapshot dengan as-of, cakupan, sumber, status kualitas, dan versi aturan. B/C/D tidak menyajikan setup buy.
- Missing/stale dan konflik sumber punya state eksplisit; data lama tidak boleh lolos sebagai setup aktif. Snapshot invalid gagal dipublikasikan.
- Fixture masing-masing fase + mixed + insufficient, semua hard gate dan bentuk plan A lulus. Uji browser desktop/mobile, keyboard, loading/error/empty/stale. Laporkan lint/typecheck/build yang benar-benar dijalankan.
- Ukur persentase keputusan dengan evidence lengkap, cakupan sesi valid, dan jumlah false BUY pada fixture blocker. Return strategi bukan KPI rilis UI; kenaikan ke penggunaan trading riil memerlukan validasi independen.
