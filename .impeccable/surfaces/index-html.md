---
version: 1
slug: "index-html"
primary_target: "index.html"
related_targets: ["intel-bandar.html","decision.html"]
---

# Bandarmology Dashboard — Jalur Transit Surface Brief

- **Mode:** Operate
- **Scope:** Unified redesign of `index.html` (`Pasar`), `intel-bandar.html` (`Screener`), and `decision.html` (`Cockpit`), plus shared `assets/css/tokens.css`, `app.css`, `radar.css`, `decision.css`, `assets/js/desk-theme.js`, `assets/js/lib.js`, and `assets/img/logo.svg`. `adimology.html` stays isolated outside primary navigation; `radar.html` stays redirected.
- **Audience & Scene:** Individual IDX swing traders post-close (`16:00–22:00 WIB`, desktop `1280×800`–`1440×900`) plus morning pre-market check (`07:30–09:00 WIB`, mobile `390px`).
- **Dual-Theme Requirement:** Light-first (`Ceramic Day`) with full high-contrast Dark/Light toggle (`Midnight Platform` companion) persisted in `localStorage` key `bd-theme`.
- **Approved Comp:** `.impeccable/mocks/decision/model-pick.jpg` (with diverging `5S/10S/21S/63S` net-flow bar visualization kept from `.impeccable/mocks/decision/assigned.jpg` inside Quick-Audit Drawer & Cockpit summary).

## Direction contract

- **THESIS:** Replace OLED terminal clutter and stacked filter soup with calm Jakarta transit-wayfinding precision (`Jalur Transit`) where every trader instantly sees *which gate blocks a stock*, *how fresh each data source is*, and *how multi-session net flow compares across 5S/10S/21S/63S*.
- **OWN-WORLD:** Light-first ceramic-white ground (`#F4F5F2`), committed MRT Navy rail (`#112A46`), pure white panels (`#FFFFFF`), `1px` hairlines (`#D2D8D6`), semantic signal colors (teal `#0D7A5F`, ochre `#C87A19`, brick `#B83227`, cobalt `#1D5EA8` FOREIGN, burnt amber `#C2591A` DOMESTIC), full Midnight Platform dark companion (`#0D1824` / `#142333`), paired with `Schibsted Grotesk` UI + `Red Hat Mono` tabular data.
- **STORY:** Trader scans `Pasar` regime + 11 sectors → filters `Screener` with 1 Lens Bar & peeks `5S/10S/21S/63S` diverging net-flow bars in a sticky Quick-Audit Drawer → opens `Cockpit` to read `FLOW → FASE → TRIGGER → RISK` beside the candlestick & broker overlay chart.
- **FIRST VIEWPORT:** Fixed committed Navy rail (`216px` desktop, collapsible drawer `≤1080px`) with explicit Dark/Light toggle button + `Ctrl+K` quick jump across 67 tickers; crisp topbar with Per-Source Freshness Pills (`EOD` / `Broker` / `Tick` / `OB`); `Screener` shows 8+ rows above `1280×800`; `Cockpit` shows transit-line gate diagram left + pinned candlestick chart right.
- **FORM:** KRL / MRT Jakarta Wayfinding (ordered position #1, `IMPECCABLE'S PICK`), fused with Label Panen's diverging `5S/10S/21S/63S` Quick-Audit visualization per user choice; `seed:305ce26335a74745`.
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
