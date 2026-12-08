# Handoff untuk coding agent

Mulai dari [indeks dokumentasi](docs/README.md) dan [implementation plan](docs/implementation-plan.md). Baca kode dan `git status --short` sebelum edit; jangan menimpa pekerjaan yang belum di-commit. Bedakan kondisi repo, kontrak target, dan keputusan yang belum disepakati.

- Pertahankan HTML/CSS/ESM + Python stdlib kecuali ada ADR yang menjelaskan migrasi. Jangan tambahkan kredensial ke frontend atau repo.
- Semua keputusan trading dihitung di Python. UI hanya memformat, memfilter, dan menyajikan bukti. Ubah aturan bersama test, kontrak, dan dokumentasi.
- Data hilang = `null` + alasan; jangan isi nol palsu. Pertahankan rupiah/lot/lembar dan zona WIB dengan eksplisit.
- Tulis failing regression test, implementasikan satu alur vertikal, jalankan ulang build dan smoke test. Jangan klaim lulus lint/typecheck/deploy tanpa output command.
- Jangan jalankan order atau deploy publik tanpa arahan. Bind server tes ke loopback dan hentikan setelah selesai.
- Saat handoff: catat file berubah, command dan hasil, kontrak berubah, blocker, serta langkah berikutnya. Jangan commit atau push perubahan agen lain.
