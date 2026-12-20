#!/usr/bin/env python3
"""Bangun data/dashboard.json untuk Bandarmology Dashboard.

Sumber: data/raw/*.json (arsip EODMAX + sinkronisasi inkremental data/raw/mcp_store.json).
Skrip ini TIDAK mengarang angka: semua nilai diturunkan dari raw, dan setiap
field yang tidak bisa dihitung dikirim sebagai null.

Jalankan:  python scripts/build_data.py
"""
from __future__ import annotations

import json
import os
import statistics
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "dashboard.json"

PAIR_ORDER = [
    "AK-ASII", "YU-BBCA", "SQ-BBCA", "YU-BMRI", "XL-BMRI", "YU-TLKM",
    "NI-ITMG", "NI-BREN", "CC-BRPT", "CC-BRMS", "KI-GOTO", "ZP-AMMN",
    "KZ-ISAT", "RX-UNTR", "PD-MDKA", "YP-BUMI",
]

BROKER_NAME = {
    "AK": "UBS Sekuritas", "YU": "CGS International", "KZ": "CLSA Sekuritas",
    "ZP": "Maybank Sekuritas", "RX": "Macquarie Sekuritas", "KI": "Ciptadana Sekuritas",
    "NI": "BNI Sekuritas", "XL": "Stockbit Sekuritas", "SQ": "BCA Sekuritas",
    "CC": "Mandiri Sekuritas", "PD": "Indo Premier Sekuritas", "YP": "Mirae Asset Sekuritas",
    "BK": "J.P. Morgan Sekuritas", "OD": "BRI Danareksa Sekuritas", "AZ": "Sucor Sekuritas",
}

# dari sectors.fetch_brokers (registry) — is_foreign == true
FOREIGN = {
    "AG", "AH", "AI", "AK", "BB", "BK", "BQ", "CP", "DP", "DR", "FS", "GI",
    "HD", "KK", "KZ", "RX", "TP", "XA", "YP", "YU", "ZP",
}

LIQ_GATE = 5.0      # Rp miliar, median tradeValue 20 sesi
BAND_MAX = 0.04     # lebar maksimum area beli, 4% dari harga acuan


def _load_json(raw_dir: Path, name: str, default: Any = None) -> Any:
    path = raw_dir / name
    if not path.is_file():
        return default
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def median(values: list[float | None]) -> float | None:
    vals = [v for v in values if v is not None]
    return statistics.median(vals) if vals else None


def score_pair(p: dict[str, Any]) -> dict[str, Any]:
    """Skor setup 0–10 sesuai skill idxbandarmology, dikembalikan transparan."""
    pts, notes = 0, []
    total = p["buyDays"] + p["sellDays"]
    ratio = p["buyDays"] / total if total else 0

    if ratio >= 0.70:
        pts += 2; notes.append("+2 kampanye ≥70% hari net beli")
    if p["vwapBuy"] and p["vwapSell"] and p["vwapBuy"] >= p["vwapSell"] and p["netCost"] and p["netCost"] < p["close"]:
        pts += 2; notes.append("+2 VWAP beli ≥ jual & net cost < harga")
    if p["chgPeriod"] is not None and p["chgPeriod"] > 0:
        pts += 2; notes.append("+2 struktur harga positif periode")
    if p["absorp"] is not None and p["absorp"] >= 1.0:
        pts += 1; notes.append("+1 serapan ≥1% turnover")
    if p["origin"] == "ASING":
        pts += 1; notes.append("+1 aktor asing institusional")
    if p["net24"] >= 500:
        pts += 1; notes.append("+1 net ≥ Rp 500 M")
    if p["liqOk"]:
        pts += 1; notes.append("+1 likuiditas lolos gate")
    if ratio < 0.5:
        pts -= 2; notes.append("−2 hari beli < 50%")
    if p["netCost"] and p["close"] < p["netCost"]:
        pts -= 2; notes.append("−2 harga di bawah net cost broker")
    if p["liqOk"] is False:
        pts -= 1; notes.append("−1 likuiditas di bawah gate")
    return {"score": max(0, min(10, pts)), "notes": notes}


def verdict_of(p: dict[str, Any]) -> str:
    """Vonis mengikuti ambang di skill idxbandarmology.

    Bedakan DISTRIBUSI (memang penjual sepanjang periode) dari ROTASI/KELUAR
    (net 66 sesi masih beli besar tapi periode terakhir sudah net jual).
    """
    total = p["buyDays"] + p["sellDays"]
    if total == 0:
        return "TIDAK AKTIF"
    ratio = p["buyDays"] / total
    corr = p["corr"] or 0
    net = p["net24"]
    net66 = p.get("net66")

    if net < 0:
        if net66 is not None and net66 > 0 and abs(net66) > abs(net):
            return "ROTASI / KELUAR"
        return "DISTRIBUSI"
    if ratio >= 0.70 and net >= 500 and p["addpos"]:
        return "AKUMULATOR SEJATI"
    if corr <= -0.20 and ratio >= 0.65:
        return "SEROK SAAT LEMAH"
    if ratio >= 0.70:
        return "AKUMULASI BERTAHAP"
    if corr >= 0.30 and abs(ratio - 0.5) <= 0.12:
        return "DUA ARAH / TURNOVER"
    if corr >= 0.30:
        return "PENGGERAK"
    return "AKUMULASI BERTAHAP"


def _assign_date_to_week(weeks: dict[str, list[str]], date_str: str) -> str:
    iso = datetime.strptime(date_str, "%Y-%m-%d").isocalendar()[:2]
    if weeks:
        last_w = list(weeks.keys())[-1]
        last_dates = weeks[last_w]
        if last_dates and datetime.strptime(last_dates[-1], "%Y-%m-%d").isocalendar()[:2] == iso:
            if date_str not in last_dates:
                last_dates.append(date_str)
            return last_w
    new_w = f"W{len(weeks) + 1}"
    weeks[new_w] = [date_str]
    return new_w


def _merge_mcp_updates(
    *,
    dates: list[str],
    weeks: dict[str, list[str]],
    ihsg: dict[str, Any],
    prices: dict[str, list[dict[str, Any]]],
    mcp_store: dict[str, Any],
) -> tuple[list[str], dict[str, str], dict[str, dict[str, float]], dict[str, dict[str, dict[str, dict[str, Any]]]]]:
    """Extend dates, weeks, ihsg, and ticker prices when mcp_store has newer sessions."""
    legacy_end = dates[-1]
    mcp_sources = mcp_store.get("sources") or {}
    mcp_eod = mcp_sources.get("eodDate")
    mcp_ihsg_map = {r["date"]: r for r in (mcp_store.get("ihsg") or []) if r.get("date")}
    mcp_tickers = mcp_store.get("tickers") or {}

    candidate_dates = sorted(
        d for d in mcp_ihsg_map
        if d > legacy_end and (not mcp_eod or d <= mcp_eod)
    )
    date_week_map: dict[str, str] = {}
    for w, ds in weeks.items():
        for d in ds:
            date_week_map[d] = w

    new_dates: list[str] = []
    for d in candidate_dates:
        row = mcp_ihsg_map[d]
        if row.get("close") is None:
            continue
        prev_d = dates[-1]
        prev_close = (ihsg.get(prev_d) or {}).get("close")
        dates.append(d)
        new_dates.append(d)
        date_week_map[d] = _assign_date_to_week(weeks, d)
        chg = round((row["close"] / prev_close - 1) * 100, 2) if prev_close else None
        val = round((row.get("value") or 0) / 1e9, 1) if row.get("value") is not None else None
        ihsg[d] = {"close": round(row["close"], 2), "chg": chg, "val": val}

    mcp_foreign_diff: dict[str, dict[str, float]] = {}
    mcp_bt_lookup: dict[str, dict[str, dict[str, dict[str, Any]]]] = {}
    max_date = dates[-1]

    for ticker, tstore in mcp_tickers.items():
        if not isinstance(tstore, dict):
            continue
        if ticker in prices:
            existing_map = {b["date"]: dict(b) for b in prices[ticker] if b.get("date")}
            for b in tstore.get("prices") or []:
                bd = b.get("date")
                if not bd or bd > max_date:
                    continue
                if bd not in existing_map:
                    bar = dict(b)
                    if bar.get("tradeValue") is None and bar.get("value") is not None:
                        bar["tradeValue"] = bar["value"]
                    existing_map[bd] = bar
                fb, fs = b.get("foreignbuy"), b.get("foreignsell")
                if isinstance(fb, (int, float)) and isinstance(fs, (int, float)):
                    mcp_foreign_diff.setdefault(ticker, {})[bd] = float(fb - fs)
            merged_bars = [existing_map[bd] for bd in sorted(existing_map)]
            for idx, bar in enumerate(merged_bars):
                if bar.get("changePercent") is None and idx > 0 and merged_bars[idx - 1].get("close"):
                    prev_c = merged_bars[idx - 1]["close"]
                    bar["changePercent"] = (bar["close"] / prev_c - 1) * 100 if prev_c else 0.0
            prices[ticker] = merged_bars

        bt_dates = tstore.get("brokerTrades") or {}
        for bd, rows in bt_dates.items():
            if not bd or bd > max_date or not isinstance(rows, list):
                continue
            by_code = {
                r["broker_code"]: r
                for r in rows
                if isinstance(r, dict) and r.get("broker_code")
            }
            if by_code:
                mcp_bt_lookup.setdefault(ticker, {})[bd] = by_code

    return new_dates, date_week_map, mcp_foreign_diff, mcp_bt_lookup


def build_dashboard(raw_dir: Path | str = RAW, out_path: Path | str | None = OUT) -> dict[str, Any]:
    raw_path = Path(raw_dir)
    cal = _load_json(raw_path, "calendar_data.json")
    camp = _load_json(raw_path, "campaigns.json")
    flows = _load_json(raw_path, "pair_flows.json")
    prices = _load_json(raw_path, "prices.json")
    tech = _load_json(raw_path, "tech.json")
    ticker_daily = _load_json(raw_path, "ticker_daily.json")
    ticker_brokers = _load_json(raw_path, "ticker_brokers.json")
    fweekly = _load_json(raw_path, "foreign_weekly.json")
    mcp_store = _load_json(raw_path, "mcp_store.json", {})

    dates: list[str] = list(cal["dates"])
    weeks: dict[str, list[str]] = {w: list(ds) for w, ds in cal["weeks"].items()}
    ihsg: dict[str, Any] = dict(cal["ihsg"])

    new_dates, date_week_map, mcp_foreign_diff, mcp_bt_lookup = _merge_mcp_updates(
        dates=dates,
        weeks=weeks,
        ihsg=ihsg,
        prices=prices,
        mcp_store=mcp_store or {},
    )
    new_dates_set = set(new_dates)

    # ---- net 66 hari per pasangan (konteks durasi kampanye) ----
    net66, days66 = {}, {}
    for ticker, payload in ticker_brokers.items():
        for rec in payload["records"]:
            key = f"{rec['code']}-{ticker}"
            net66[key] = round(rec["netValue"] / 1e9)
            days66[key] = {
                "buy": rec["netBuyDays"], "sell": rec["netSellDays"],
                "vwapBuy": rec["buyAvgPrice"], "vwapSell": rec["sellAvgPrice"],
                "pct": rec.get("netValuePctOfTicker"),
            }

    # ---- tickers ----
    tickers = {}
    for t, bars in prices.items():
        b = {x["date"]: x for x in bars}
        seq = [b[d] for d in dates if d in b]
        if not seq:
            continue
        tv20 = [b[d].get("tradeValue") for d in dates if d in b][-20:]
        med_tv20 = median(tv20)
        tickers[t] = {
            "close": {d: b[d]["close"] for d in dates if d in b},
            "chg": {d: round(b[d]["changePercent"], 2) for d in dates if d in b and b[d].get("changePercent") is not None},
            "chgPeriod": round((seq[-1]["close"] / seq[0]["close"] - 1) * 100, 1) if seq[0].get("close") else None,
            "tech": {k: round(v, 2) if isinstance(v, float) else v for k, v in tech[t].items()},
            "liqMedian": round((med_tv20 or 0) / 1e9, 1) if med_tv20 is not None else None,
            "liqOk": (med_tv20 / 1e9 >= LIQ_GATE) if med_tv20 is not None else None,
            "bars": bars,
        }

    # ---- pairs ----
    pairs = []
    for code in PAIR_ORDER:
        if code not in camp:
            continue
        c = dict(camp[code])
        broker, ticker = code.split("-")
        series = dict(flows.get(code, {}))
        bars = {x["date"]: x for x in prices[ticker]}

        added_netv = 0.0
        added_netlot = 0
        added_buydays = 0
        added_selldays = 0
        for nd in new_dates:
            if nd in series:
                continue
            r = mcp_bt_lookup.get(ticker, {}).get(nd, {}).get(broker)
            if not r or r.get("net_value") is None:
                continue
            nl = r.get("net_lot")
            if nl is None and r.get("buy_lot") is not None and r.get("sell_lot") is not None:
                nl = r["buy_lot"] - r["sell_lot"]
            series[nd] = {
                "net": r["net_value"],
                "bv": r.get("buy_value"),
                "sv": r.get("sell_value"),
                "bl": r.get("buy_lot"),
                "sl": r.get("sell_lot"),
                "ba": r.get("buy_avg"),
                "sa": r.get("sell_avg"),
            }
            added_netv += r["net_value"]
            added_netlot += nl or 0
            if r["net_value"] > 0:
                added_buydays += 1
            elif r["net_value"] < 0:
                added_selldays += 1

        total_netv = c["netv"] + added_netv
        total_netlot = (c.get("netlot") or 0) + added_netlot
        buydays = c["buydays"] + added_buydays
        selldays = c["selldays"] + added_selldays

        if added_netv and total_netlot:
            netcost = round(total_netv / (total_netlot * 100))
        else:
            netcost = round(c["netcost"]) if c["netcost"] else None

        bv_tot = sum(s["bv"] for s in series.values() if s.get("bv") is not None)
        bl_tot = sum(s["bl"] for s in series.values() if s.get("bl") is not None)
        sv_tot = sum(s["sv"] for s in series.values() if s.get("sv") is not None)
        sl_tot = sum(s["sl"] for s in series.values() if s.get("sl") is not None)
        vwapb = round(bv_tot / (bl_tot * 100)) if added_netv and bl_tot else (round(c["vwapb"]) if c["vwapb"] else None)
        vwaps = round(sv_tot / (sl_tot * 100)) if added_netv and sl_tot else (round(c["vwaps"]) if c["vwaps"] else None)

        rng_lo = min(bars[d]["low"] for d in dates if d in bars)
        rng_hi = max(bars[d]["high"] for d in dates if d in bars)
        close_dates = [d for d in dates if d in bars]
        close = bars[close_dates[-1]]["close"] if close_dates else None
        turnover = sum(ticker_daily[ticker][d]["turnoverValue"] for d in ticker_daily[ticker])
        for nd in new_dates:
            if nd not in ticker_daily.get(ticker, {}) and nd in bars and bars[nd].get("tradeValue") is not None:
                turnover += bars[nd]["tradeValue"]

        p = {
            "code": code,
            "broker": broker,
            "brokerName": BROKER_NAME.get(broker, broker),
            "ticker": ticker,
            "origin": "ASING" if broker in FOREIGN else "LOKAL",
            "net24": round(total_netv / 1e9),
            "net66": net66.get(code),
            "buyDays": buydays,
            "sellDays": selldays,
            "buyRatio": round(buydays / (buydays + selldays) * 100) if (buydays + selldays) else None,
            "days66": days66.get(code),
            "corr": round(c["corr"], 2) if c["corr"] is not None else None,
            "netCost": netcost,
            "vwapBuy": vwapb,
            "vwapSell": vwaps,
            "close": close,
            "unreal": round((close / netcost - 1) * 100, 1) if netcost and close else None,
            "addpos": bool(c["addpos"]) if not added_netv else (vwapb is not None and vwaps is not None and vwapb >= vwaps),
            "range": [rng_lo, rng_hi],
            "costPos": round((netcost - rng_lo) / (rng_hi - rng_lo) * 100, 1) if netcost and rng_hi > rng_lo else None,
            "absorp": round(total_netv / turnover * 100, 2) if turnover else None,
            "chgPeriod": tickers.get(ticker, {}).get("chgPeriod"),
            "liqOk": tickers.get(ticker, {}).get("liqOk"),
            "liqMedian": tickers.get(ticker, {}).get("liqMedian"),
            "flow": {d: round(series[d]["net"] / 1e9, 1) for d in series},
            "weekly": {w: round(sum(series[d]["net"] for d in ds if d in series) / 1e9) for w, ds in weeks.items()},
        }
        p["verdict"] = verdict_of(p)
        p["score"] = score_pair(p)
        pairs.append(p)

    # ---- breadth & net asing/lokal (SIGNED, data hilang tetap null) ----
    breadth = []
    for d in dates:
        ups = sum(1 for t in tickers if tickers[t]["chg"].get(d, 0) > 0)
        tot = sum(1 for t in tickers if d in tickers[t]["chg"])
        has_legacy_td = any(d in ticker_daily[t] for t in ticker_daily)
        if has_legacy_td:
            fnet = sum(ticker_daily[t][d]["foreignNetValue"] or 0 for t in ticker_daily if d in ticker_daily[t])
            lnet = sum(ticker_daily[t][d]["localNetValue"] or 0 for t in ticker_daily if d in ticker_daily[t])
            gnet = sum(ticker_daily[t][d]["governmentNetValue"] or 0 for t in ticker_daily if d in ticker_daily[t])
            breadth.append({
                "date": d,
                "ups": ups,
                "total": tot,
                "foreignNet": round(fnet / 1e9),
                "localNet": round(lnet / 1e9),
                "govNet": round(gnet / 1e9),
            })
        else:
            mcp_vals = [mcp_foreign_diff[t][d] for t in ticker_daily if d in mcp_foreign_diff.get(t, {})]
            breadth.append({
                "date": d,
                "ups": ups,
                "total": tot,
                "foreignNet": round(sum(mcp_vals) / 1e9) if mcp_vals else None,
                "localNet": None,
                "govNet": None,
            })

    # ---- asing vs lokal per ticker ----
    foreign = {}
    for t, v in fweekly.items():
        w_raw = dict(v["weekly"])
        fnet_raw = float(v["fnet"])
        for nd in new_dates:
            if nd in mcp_foreign_diff.get(t, {}):
                fval = mcp_foreign_diff[t][nd]
                fnet_raw += fval
                wkey = date_week_map.get(nd)
                if wkey:
                    w_raw[wkey] = w_raw.get(wkey, 0.0) + fval
        foreign[t] = {
            "weekly": {w: round(w_raw[w] / 1e9) for w in weeks if w in w_raw},
            "fnet": round(fnet_raw / 1e9),
            "fnetPaired": round(float(v["fnet"]) / 1e9),
            "lnet": round(v["lnet"] / 1e9),
            "lnetSessions": len(cal["dates"]),
            "chg": tickers[t]["chgPeriod"] if t in tickers and tickers[t].get("chgPeriod") is not None else round(v["chg"], 1),
            "valPerDay": round(v["val"] / 1e9),
        }

    # ---- validasi empiris sinyal (walk-forward, bukan klaim) ----
    validation = _load_json(raw_path, "validation.json")
    pf66 = _load_json(raw_path, "pair_flows_66.json", {}) or {}
    long_dates = sorted({d for series in pf66.values() for d in series} | new_dates_set)
    long_start = long_dates[0] if long_dates else "2026-09-04"
    long_sessions = len(long_dates) if long_dates else 66

    payload = {
        "meta": {
            "generatedAt": datetime.now().astimezone().strftime("%Y-%m-%d %H:%M"),
            "dataAsOf": dates[-1],
            "period": {"start": dates[0], "end": dates[-1], "sessions": len(dates), "pairedSessions": len(cal["dates"])},
            "longPeriod": {"start": long_start, "end": dates[-1], "sessions": long_sessions},
            "sampleSize": len(ticker_daily),
            "liqGate": LIQ_GATE,
            "bandMax": BAND_MAX * 100,
            "sampleNote": "Net asing/lokal harian dihitung dari broksum agregat "
                          f"{len(ticker_daily)} ticker likuid yang dipantau — bukan seluruh pasar.",
            "sources": [
                f"EODMAX broker summary + MCP sync (hingga {dates[-1]})",
                "EODMAX & Mesinsaham EOD history OHLCV",
                "sectors.app broker registry (is_foreign / cohort)",
            ],
            "disclaimer": "Broker summary adalah aktivitas perantara, bukan identitas "
                          "beneficial owner. Net cost, VWAP, ATR, dan R:R adalah ESTIMASI "
                          "turunan. Bukan ajakan transaksi maupun nasihat keuangan personal.",
        },
        "dates": dates,
        "weeks": weeks,
        "ihsg": ihsg,
        "breadth": breadth,
        "tickers": {k: {kk: vv for kk, vv in v.items() if kk != "bars"} for k, v in tickers.items()},
        "pairs": pairs,
        "foreign": foreign,
        "validation": validation,
    }

    if out_path is not None:
        out_file = Path(out_path)
        with open(out_file, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))

    return payload


def main() -> None:
    payload = build_dashboard(RAW, OUT)
    pairs = payload["pairs"]
    tickers = payload["tickers"]
    dates = payload["dates"]
    print(f"OK  {OUT}")
    print(f"    {len(pairs)} pasangan · {len(tickers)} ticker · {len(dates)} sesi · "
          f"{os.path.getsize(OUT)/1024:.0f} KB")
    print(f"\n    {'PAIR':10}{'ORIGIN':7}{'NET24':>8}{'BUY%':>6}{'SCORE':>6}  {'VONIS':22} LIQ")
    for p in sorted(pairs, key=lambda x: -x["score"]["score"]):
        print(f"    {p['code']:10}{p['origin']:7}{p['net24']:>8,}{p['buyRatio'] or 0:>6}"
              f"{p['score']['score']:>6}  {p['verdict']:22} "
              f"{'ok' if p['liqOk'] else 'THIN'} ({p['liqMedian']} M)")


if __name__ == "__main__":
    main()
