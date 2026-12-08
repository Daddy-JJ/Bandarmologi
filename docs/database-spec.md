# Database spec — penyimpanan snapshot

**Implikasi saat ini:** tidak ada Postgres/SQLite yang dipakai aplikasi. Jangan membuat migration sebagai prasyarat menjalankan repo ini. `data/raw/` adalah input, `data/dashboard.json` dan `data/decisions.json` adalah hasil build; jangan edit hasil manual.

| Entitas | Kunci logis | Kolom / sumber |
|---|---|---|
| `PriceBar` | ticker, date | OHLC, volume, `tradeValue`, `changePercent`, `nbsa`; arsip `prices_66.json` |
| `BrokerFlowDaily` | ticker, date, brokerCode | `buyValue`, `sellValue`, `netValue` dalam rupiah; `buyVolume`, `sellVolume`, `netVolume` dalam lot; avg price Rp/lembar; `pair_flows_66.json` |
| Registry actor | brokerCode, versi snapshot | nama serta `foreign/domestic/unknown`; adapter memakai metadata dari `calendar_data.json`; tidak infer dari investor flow |
| Investor flow | ticker, date | `foreignNetValue`, `localNetValue`, `governmentNetValue` dari `ticker_daily.json`, bila tersedia |
| Sesi / IHSG | date | waktu acuan WIB; kalender builder saat ini diturunkan dari union tanggal OHLC, target gunakan kalender BEI tervalidasi; `ihsg.json` untuk konteks |
| `CampaignMetrics` | ticker, brokerCode, periodEnd, window | validSessions, buy/sell days, rasio, nilai/lot, VWAP, synthetic cost, streak, lead-lag, confidence |
| Decision snapshot | ticker, data_as_of, rulesVersion (target) | kualitas, fakta, estimasi, skenario, tree dan plan; metadata provenance per build |

## Validasi dan lifecycle
Tanggal ISO `YYYY-MM-DD`, timestamp bertimezone, tidak ada future bar terhadap as-of; deduplikasi eksplisit dan laporkan konflik. OHLC positif dengan high/low konsisten; net = buy − sell; tidak ada volume negatif. No record ≠ flat. Catat coverage, dan TTL berdasarkan kalender/publikasi sesi, bukan asumsi setiap hari kalender. Simpan arsip immutable dan manifest sumber; dokumentasikan corporate action, sampling dan kebijakan revisi. Jika di masa depan perlu DB, pakai composite keys di atas, index ticker+date, dan snapshot versioned; jangan overwrite histori keputusan.
