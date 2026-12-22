# Arsitektur dan stack

## Repo sekarang
- Frontend: HTML/CSS + JavaScript ES modules tanpa framework/bundler. `index.html` + `assets/js/app.js` melayani Monitor & Kalender (`data/dashboard.json`) dan menyinkronkan ringkasan keputusan serta tautan langsung dari `data/decisions.json`; rute legacy `#rencana` langsung diarahkan ke `decision.html`. `radar.html` + `assets/js/radar.js` menyajikan Screener 45 konstituen LQ45 + Radar Smart Money Dinamis (`data/radar.json`), lacak broker spesifik live, dan cek slot Order Book AM opsional. `decision.html` + `assets/js/decision.js` adalah pusat evaluasi gerbang Decision Engine v1 + Layer 2 (`data/layer2.json`: Order Book, Neraca/Altman Z, Dividen, dan Tick OFI/Large Trades on-demand).
- Backend build-time & MCP Ingest: Python stdlib. `scripts/mcp_client.py` + `scripts/ingest_mcp.py` melakukan ingest bertahap hemat kuota (`<=100 call/hari`) dari `https://api.mesinsaham.id/mcp` ke `data/raw/mcp_store.json`. `scripts/build_data.py` membangun `data/dashboard.json`, `build_decisions.py` (`decision_inputs.py` → `decision_engine.py` + `decision_contract.py`) menghasilkan `data/decisions.json`, dan `build_radar.py` (`radar_engine.py` + `radar_contract.py`) menghasilkan `data/radar.json` serta `data/layer2.json`.
- Serverless AI & Data Connector (Vercel Functions):
  - `api/analyze.js` memakai `@google/genai` dengan auto-fallback Free Tier (`gemini-3.5-flash-lite` → `gemini-4-hydrogen` → `gemini-3.1-flash-lite`) secara on-demand untuk 5 mode (`decision`, `radar`, `intel-bandar`, `conglomerate`, `broker-pnl`); tidak pernah mengubah rating Python.
  - `api/mcp.js` menyediakan konektor Streamable HTTP MCP terotentikasi `Authorization: Bearer <MCP_API_KEY>` ke `MCP_SERVER_URL` (`https://api.mesinsaham.id/mcp`) untuk 29 tool baca-saja `mesinsaham-data` lengkap dengan cache memori TTL 15 menit (`X-Cache: HIT|MISS`) untuk menghemat kuota harian.
- Storage & Dev lokal: arsip file `data/raw/`, tanpa DB server. `scripts/dev_server.mjs` mengikat HTTP statis + `/api/analyze` + `/api/mcp` ke `127.0.0.1:8181`. `.vercelignore` mengecualikan `data/raw/`, `tests/`, `scripts/`, `docs/`, dan `.env*` dari artifact publik Vercel.

```mermaid
flowchart LR
  A[Arsip EOD dan broksum] --> B[Normalisasi dan kalender sesi]
  B --> C[Metrik campaign]
  C --> D[Flow / Fase / Trigger / Risk]
  D --> E[Rating dan decision tree]
  E --> F[Validasi kontrak lalu publikasi JSON]
  F --> G[UI keputusan]
```

## Batas desain
Core deterministic: menerima snapshot + waktu evaluasi eksplisit, tidak fetch jaringan, tidak akses browser, tidak mencampur formatting. Adapter bertanggung jawab terhadap rekonsiliasi, provenance dan satuan. Builder menulis sementara lalu mengganti output setelah lolos validasi. UI membaca snapshot dan menangani freshness saat dibuka; hasil historis tidak boleh tersamar sebagai keputusan terkini. Jangan menyamakan halaman rencana legacy dengan output engine baru.

## Deploy dan evolusi
Artifact publik Vercel diatur lewat `.vercelignore` dan `vercel.json` (region fungsi `sin1` Singapura, `maxDuration` 30s/20s, `excludeFiles` agar bundel fungsi tidak menelusuri aset statis, dan header `s-maxage` + `stale-while-revalidate` untuk JSON & aset), dengan CI/CD prebuilt pipeline di `.github/workflows/ci-deploy.yml` (`verify` → preview / staged production + promote). `api/mcp.js` juga memanfaatkan `@vercel/functions` `getCache` Runtime Cache di `sin1` agar cache MCP bertahan lintas cold start. Tambahkan database (mis. Supabase Postgres dengan kunci komposit `ticker + date` dan `ticker + data_as_of + rulesVersion`) hanya jika refresh EOD otomatis, histori keputusan multi-tanggal, atau cache AI lintas user dibutuhkan; dokumentasikan ADR, otorisasi, retensi, dan rollback sebelum migrasi.
