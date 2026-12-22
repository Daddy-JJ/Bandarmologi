# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary:** Individual Indonesian (BEI/IDX) swing traders reviewing market conditions, shortlisting candidates, and checking invalidation risk during post-close evening sessions (`16:00–22:00 WIB`), with brief pre-market checks (`07:30–09:00 WIB`).
- **Secondary:** Data-skeptical retail analysts auditing session-level broker flows, dominance regimes, and comparing `5/10/21/63` actual trading session windows.
- **Not targeting:** Intraday scalpers, automated order execution, or institutional OMS desks.

## Product Purpose

Help individual IDX swing traders separate recurring multi-session **net** broker accumulation from one-day turnover noise and distinguish watch-only candidates from actionable setups. Every decision traces through deterministic Python hard gates (`FLOW → FASE → TRIGGER → RISK`) so traders know *why* a stock is blocked, delayed, or missing data — including when the market offers zero valid setups (`A: 0`).

## Positioning

Unlike generic stock screeners or broker apps that hype signals, Bandarmology Dashboard runs deterministic Python gates over real multi-session net broker summaries, blocks buy plans on `B/C/D` and stale snapshots, separates `FAKTA` / `ESTIMASI` / `OPINI` on every claim, openly reports `null` + reason instead of fake zeros, and flags mixed data cutoffs per source (e.g., EOD vs Tick/Order Book/Fundamentals).

## Operating Context

- **Primary session:** Post-close `16:00–22:00 WIB` on desktop/laptop (`1280×800`–`1440×900`).
- **Secondary session:** Morning pre-market check (`07:30–09:00 WIB`) and mobile (`390px`) watchlist/verdict lookup.
- **Core EOD workflow:** Market Regime & Sector Context (`index.html`) → Unified Screener & Quick-Audit (`intel-bandar.html`) → Deep Stock Cockpit & Trade Plan (`decision.html?ticker=`).
- **Separate research context:** `adimology.html` (untracked EODMAX target engine with unvalidated/rejected excess edge) remains **isolated outside primary navigation**; `radar.html` remains redirected into `intel-bandar.html?lensa=smart_money`.

## Capabilities and Constraints

- **Stack constraint:** Preserve HTML/CSS/ESM + Python stdlib backend without bundler/framework unless an ADR approves migration. Zero credentials in frontend or repo.
- **Trading logic authority:** All trading verdicts, ratings (`A–D`), triggers, SL/TP, and `R:R` are computed strictly in Python. UI only formats, filters, and presents evidence. AI (`/api/analyze`) is read-only Second Opinion and never overrides Python ratings.
- **Data honesty rules:**
  - Missing data = `null` + reason (`—` / `∅`), never fake `0`.
  - Explicit units: `Rp`, `Rp miliar`, `lot`, `lembar` (`1 lot = 100 lembar`), `%`, `R:R`, and `WIB` (`+07:00`).
  - Always show actual payload `asOf` / `data_as_of` dates per source (`EOD`, `Broker`, `Tick`, `Order Book`, `Fundamentals`) — never substitute `new Date()`.
  - Label claims explicitly as `FAKTA`, `ESTIMASI`, or `OPINI`.
  - Use `"Histori Singkat"` in all UI copy for `<10`/`<21` session data (never `"Bootstrap"` in visible text; retain internal JSON keys).
  - Never show buy setups for `B`, `C`, `D`, or stale snapshots.
  - Never claim broker codes equal beneficial owners (`IDX_BROKER_DIR` is institution type, not `-F`/`-D` split or owner identity).
  - Vertical date/audit tables sort newest-first; horizontal time-series charts run left-to-right chronologically.
- **Copy constraint:** Zero developer jargon in visible UI (`UNLOCKED`, `GEMINI_API_KEY`, `.env.local`, `Cache HIT`, `Sisa kuota`, CLI commands, internal `/api/*` endpoints, or raw JSON filenames).
- **Concurrent work boundary:** Keep untracked `adimology*`, `cache/`, `export/`, and `.agents/` untouched and excluded from public deployment.
- **Confirmed redesign mandate (2026-12-22):** User approved full replacement of incumbent visual identity (`Fira Sans`/`Fira Code`, OLED `#020617` tokens, and old `logo.svg`), updating `DESIGN.md` and `docs/UI-Guideline.md` together.
- **Open decisions to lock via visual selection:** Primary home surface emphasis and dark-first vs light-first default polarity.

## Evidence on Hand

- Static build snapshots (`data/*.json`, refreshed EOD via MCP mesinsaham): `dashboard.json` (15 core), `decisions.json` (47 tickers; currently `A:0, B:1, C:17, D:29`), `bandar_intel.json` (67), `radar.json` (67), `layer2.json` (67), `broker_pnl.json` (47), `market_pulse.json` (11 IDX sectors — currently unrendered).
- Mixed-freshness fact in current snapshot: `eodDate`/`brokerTradesDate` = `2026-12-18`, while `tickDate`/`orderbookDate`/`fundamentalsDate` = `2026-12-14` (4 days older).
- Known repo gaps (do not fabricate): 9-type OJK/KSEI investor composition, `≥1%` ownership disclosures, `-F`/`-D` per-broker split, non-dividend corporate actions.
- Separate untracked research snapshot: `data/adimology*.json` (`2026-12-11`, EODMAX, edge `REJECTED`).

## Product Principles

1. **Truth over conviction:** Show `null`, lag per source, and `0 Rating A` plainly rather than forcing setups or faking freshness.
2. **One job per workspace:** Eliminate overlapping filter stacks and duplicate widgets; match the evening trader loop (`Pasar → Screener → Cockpit`).
3. **Calm discipline over FOMO:** Frame defensive markets and blocked setups as valid risk management, never as broken states or hype.
4. **Evidence beside decision:** Put verdict, hard gates, price map, and chart/proof in one glance without burying critical context behind tabs.
5. **Plain Indonesian trader language:** No internal engine codes, developer jargon, or unexplained quant acronyms.

## Accessibility & Inclusion

- Target WCAG AA (`≥4.5:1` text contrast across both dark and light themes).
- Floor typography: `≥11px` for badges/meta/SVG labels, `≥12px` for body/table/context copy.
- Full keyboard navigation (`ArrowLeft`/`ArrowRight`/`Home`/`End` on `.desk-tabs`, `Escape` on drawers/dialogs with focus restoration, visible `:focus-visible`, `prefers-reduced-motion: reduce`).
- Mobile-first clean wrapping (`390px`, `768px`, `1280×800`, `1440×900`) with zero clipped right-hand action columns at `1280×800`.
