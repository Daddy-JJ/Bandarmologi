# API spec — Decision Snapshot v1

## Transport yang digunakan
`GET /data/decisions.json` adalah pembacaan file statis yang dihasilkan builder, **bukan** route komputasi live. Tidak ada POST, API key client, atau query ticker server-side. UI memilih ticker dari array. `GET /data/dashboard.json` adalah kontrak legacy terpisah. Keberadaan halaman tidak menjamin file keputusan sudah dibangun. HTTP non-2xx / JSON tidak valid → error state, array kosong → empty state.

## Kontrak snapshot
Envelope `{ "schemaVersion": "1.0.0", "rulesVersion": "1.0.0", "generatedAt": "...", "dataAsOf": "...", "decisions": [...] }`. `scripts/decision_contract.py` memvalidasi schema runtime termasuk tipe finite, enum `data_quality_status` (`ok | partial | stale | insufficient`), status pipeline (`PASS | WARN | FAIL | UNAVAILABLE`), window `5/10/21/63`, urutan harga `tradingPlan`, dan rekonsiliasi baris kalender. Item satu per ticker:

| Field | Semantik |
|---|---|
| `ticker`, `rulesVersion`, `data_as_of`, `source`, `date_range`, `number_of_sessions`, `data_quality_status` | Metadata, unique ticker, as-of ISO, source array non-kosong; enum kualitas baku |
| `fact`, `estimate`, `opinion` | Grup bukti; nullable field eksplisit, tidak ada NaN/Infinity |
| `flow`, `phase`, `trigger`, `risk`, `score` | Evaluasi classifier; target envelope `result`, `confidence`, `evidence`, `warnings`, `dataQuality`, `evaluatedAt` |
| `pipeline`, `tree`, `campaigns`, `warnings` | Array. Empat gate; node memiliki `nodeId`, `question`, `answer`, `evidence`, `nextNode`, `blockedReason` saat terhenti |
| `calendar` | `dates` ISO, `brokers` kode, `rows` record `BrokerFlowDaily` ternormalisasi, serta `dominance` array sejajar `dates` berisi `{ r: 'FOREIGN'|'DOMESTIC'|'NETRAL'|null, f, p, why? }` (ambang ±5% turnover). Tanpa row berarti unavailable, bukan nol |
| `rating`, `decision`, `tradingPlan` | A ↔ `BUY_SETUP` + plan lengkap; lainnya `tradingPlan: null` |
| `whyNotBuyNow`, `requiredConfirmation`, `invalidationConditions`, `nextReviewTrigger` | Alasan dan kapan dievaluasi ulang untuk non-A |

## Kontrak Radar & Layer 2 (`GET /data/radar.json` & `GET /data/layer2.json`)
Divalidasi oleh `scripts/radar_contract.py`. Menyajikan layer konteks & sensing awal (`STRONG_EARLY_ACC | WATCH_SMART_MONEY | NEUTRAL | DISTRIBUTION_ALERT | INSUFFICIENT_DATA`) terpisah dari Rating A–D v1.0.0:
- `radar.json`: `{ schemaVersion, generatedAt, dataAsOf, sources, quota, guardrail, universeSummary, candidates, dominantBrokers, brokerScans, marketPulse }`. Setiap kandidat membawa `bootstrapStatus` (`isBootstrapping`, `observedFlowSessions`, `requiredFlowSessions: 10`), `sensingScore` (`0..100 | null`), `orderBook`, `tickFlow`, dan `fundamentals` (`altmanZ`, `altmanZona` mengecualikan sektor bank/finansial menjadi `null` + peringatan).
- `layer2.json`: kamus `byTicker[ticker]` berisi konteks Layer 2 (`orderBook`, `fundamentals`, `dividends`, `topBrokersToday`, `sensing`, `bootstrapStatus`) dengan stempel tanggal masing-masing sumber.

## Serverless API Routes (`/api/mcp` & `/api/analyze`)
- `GET /api/mcp`: default memanggil `get_data_coverage` (`?action=tick_coverage` atau `?action=tools` juga didukung) dengan cache 15 menit (`X-Cache: HIT|MISS`).
- `POST /api/mcp`: memanggil salah satu dari 29 tool baca-saja `mesinsaham-data` (`ALLOWED_TOOLS`) dengan cache TTL dan header `Authorization: Bearer <MCP_API_KEY>`.
- `POST /api/analyze`: menerima mode `decision` (opsional menyertakan `layer2`), `radar`, atau `intel-bandar`, menjalankan auto-fallback Free Tier (`gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-3.5-flash-lite`) saat 429/5xx.

## Kontrak Intel Bandar (`GET /data/bandar_intel.json`)
Divalidasi oleh `scripts/bandar_contract.py` dan dibangun oleh `scripts/build_bandar_intel.py`:
- Envelope `{ schemaVersion: "1.0.0", rulesVersion: "bandar-2.0.0", generatedAt, dataAsOf, sources, guardrail, summary, items[] }`.
- Setiap item menyimpan `campaign` (`leader`, `leaderCandidate`, `topBuyers`, `ineligibleReasons`), `brokerStrength` (21D), `recentStrength` (multi-broker terkini), `flowPulse` (`windowsIdr` 3/5/21D, `phase`, `phaseLabelId`), `positionContext` (`underwater`, `extendedAboveCost`, `costGapPct`, `leaderLotShare`, `relativeVolume20`, `nearestSupplyReference`), `projection` (`valid`, `r1`, `max`, `upsideR1Pct`, `upsideMaxPct`, `components`), `flags`, `flagDescriptions`, dan `insights`.

A plan wajib punya `entryZone`, `stopLoss`, `tp1`, `tp2`, `riskRewardTP1 >= 1.5`, `riskRewardTP2`, `invalidationConditions`, `holdingPeriod`, `positionSizingFormula`. B = `WATCHLIST_ACTIVE`; C = `WATCHLIST_PASSIVE` atau `WAIT_AND_SEE`; D = `WAIT_AND_SEE`. Ini pemetaan kontrak, bukan contoh output pasar. Contoh A–D lengkap harus diekspor dari fixture yang lulus dan dilabel non-produksi. Perubahan breaking naikkan major; field aditif harus ditoleransi UI dan disertai test kompatibilitas.
