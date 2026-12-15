# Dokumentasi pengembangan

**Status:** Core, builder, kontrak dan halaman keputusan terintegrasi secara lokal. Enam tes Python ditemukan dan lulus; snapshot 15 emiten lolos validasi. Data historis bukan sinyal aktif. Kalender resmi BEI, validasi walk-forward dan QA rilis publik masih diperlukan.

| Dokumen | Gunakan untuk |
|---|---|
| [PRD](prd.md) | Tujuan, scope, dan kriteria rilis |
| [User flow](user-flow.md) | Langkah pengguna dan state negatif |
| [UI guideline](UI-Guideline.md) | Visual, aksesibilitas, dan responsive QA |
| [Arsitektur](architecture.md) | Stack, layer, batas deployment |
| [Database spec](database-spec.md) | Penyimpanan berbasis file dan model target |
| [API spec](api-spec.md) | Kontrak snapshot dan kompatibilitas |
| [Business rules](business-rules.md) | Perhitungan, hard gates, dan pengendalian risiko |
| [Bandarmology 101](bandarmology-101.md) | Konsep domain dasar (DataSahamID): broksum -F/-D, kepemilikan, foreign flow, mark up/down |
| [Adimology target engine](adimology.md) | Rumus target harga bandar, kekuatan broker, hit rate, validasi edge |
| [Implementation plan](implementation-plan.md) | Urutan tiket, pengujian, dan handoff |

**Urutan baca agent:** [AGENTS.md](../AGENTS.md) → arsitektur → business rules + API → tiket yang sedang dikerjakan. Untuk keadaan aktual, kode dan hasil uji terbaru jadi bukti; spesifikasi target tidak membuktikan fitur sudah ada.
