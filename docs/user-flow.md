# User flow

1. Masuk dari dashboard kalender (`index.html`) ke halaman keputusan (`decision.html`). Saat fetch tampilkan skeleton dan status loading; jangan tampilkan rating sementara.
2. Pilih ticker dari kuadran 2×2 berdasarkan Rating (`A` Siap Setup, `B` Pantau Aktif, `C` Pantau Pasif, `D` Hindari/Blokir; dapat diringkas melalui tombol toggle). Periksa close, sumber, waktu data, jumlah sesi dan freshness. Snapshot kosong → empty state; HTTP/JSON gagal → alasan aman + coba lagi. Snapshot lama tetap boleh dibaca sebagai histori dengan warning, bukan setup aktif.
3. Baca flow graph gabungan (`FLOW → FASE → TRIGGER → RISK → Hasil`). Klik atau arahkan fokus pada simpul mana pun (termasuk simpul pemblokir pertama yang terbuka otomatis) untuk melihat pertanyaan, jawaban, bukti, dan aksi pembuka blokir. Node berikutnya yang belum diuji berstatus `UNAVAILABLE`, bukan `FAIL` atau `PASS`.
4. Periksa **Rencana Transaksi**: **A** menampilkan Price Ladder (`SL → Entry → TP1 → TP2`), sizing, pembatalan, dan catatan risiko; **B/C/D** atau **Stale** menampilkan *No trade yet*, blocker utama, pemicu tinjauan berikutnya, dan checklist syarat terkelompok.
5. Audit **Bukti, Penyangkal & Risiko** pada ringkasan 3 kartu (struktur + penyangkal, pemicu + rasio volume, risiko + likuiditas) dan buka detail teknis di tiap kartu jika diperlukan.
6. Amati **Kalender Flow Broker** lewat grafik batang divergen & garis kumulatif (filter broker serta toggle satuan Rp/Lot), aktifkan batang sesi untuk melihat detail transaksi, atau buka *Tabel Audit* bila perlu. Sel missing (`∅` / `—`) tetap dibedakan dari transaksi flat `0`. Tidak ada tombol order.

## QA pengguna
- Tab dari pemilih ticker ke panel/gate yang interaktif, lanjut ke kalender dan detail. Fokus terlihat; detail bisa dibuka tanpa hover; setelah menutup, fokus kembali ke pemicu bila ada overlay.
- Pada 390 px, halaman tidak melebar; hanya container tabel yang scroll horizontal. Pada desktop bandingkan 4 gate dalam satu baris bila muat.
- Ganti ticker setelah flow kosong: detail ticker lama tidak ikut. Refresh dengan snapshot gagal: tampilkan error, jangan diam-diam menampilkan A dari respons lama.
