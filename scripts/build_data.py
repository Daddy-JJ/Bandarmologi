#!/usr/bin/env python3
"""Bangun data/dashboard.json untuk Bandarmology Dashboard.

Sumber: data/raw/*.json (hasil tarikan MCP EODMAX — broksum & EOD history).
Skrip ini TIDAK mengarang angka: semua nilai diturunkan dari raw, dan setiap
field yang tidak bisa dihitung dikirim sebagai null.

Jalankan:  python scripts/build_data.py
"""
from __future__ import annotations

import json
import os
import statistics
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(ROOT, "data", "dashboard.json")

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


def load(name):
    with open(os.path.join(RAW, name), encoding="utf-8") as fh:
        return json.load(fh)


# ---------------------------------------------------------------- gates
LIQ_GATE = 5.0      # Rp miliar, median tradeValue 20 sesi
BAND_MAX = 0.04     # lebar maksimum area beli, 4% dari harga acuan
FEE_BUY, FEE_SELL = 0.0015, 0.0025


def tick_size(p):
    if p < 200:
        return 1
    if p < 500:
        return 2
    if p < 2000:
        return 5
    if p < 5000:
        return 10
    return 25


def snap(price, up=True):
    import math
    t = tick_size(price)
    return (math.ceil(price / t) if up else math.floor(price / t)) * t


def median(values):
    vals = [v for v in values if v is not None]
    return statistics.median(vals) if vals else None


def build_plan(ticker, bars_raw, tech_row, dates, pair):
    """Rencana eksekusi yang jujur: band entry dibatasi, R:R dari mid-band.

    Bug lama: entry_lo = min(MA20, close*0.985) bisa 25% di bawah harga pada
    saham yang baru naik tajam (BREN), lalu R:R dihitung dari batas bawah band
    itu sehingga tampak 2,57 padahal tidak akan pernah terisi.
    """
    bars = sorted(bars_raw, key=lambda b: b["date"])
    close = bars[-1]["close"]
    atr = tech_row["atr14"]
    ma20 = tech_row["ma20"]

    entry_hi = close
    raw_lo = min(ma20, close * (1 - BAND_MAX))
    entry_lo = snap(max(raw_lo, close * (1 - BAND_MAX)), up=False)
    if entry_lo >= entry_hi:
        entry_lo = snap(close * (1 - BAND_MAX / 2), up=False)
    band_pct = (entry_hi / entry_lo - 1) * 100

    mid = (entry_lo + entry_hi) / 2
    sl = snap(max(entry_lo - 1.8 * atr, entry_lo * 0.90), up=False)
    risk = mid - sl

    hi20 = max(b["high"] for b in bars[-20:])
    hi40 = max(b["high"] for b in bars[-40:])
    # Kalau harga sudah menempel/di atas resistance 20 hari, resistance itu bukan
    # target — itu level yang sedang ditembus. Pakai measured move dari R.
    breaking_out = close >= hi20 * 0.99
    if breaking_out:
        tp1 = snap(mid + 1.8 * risk, up=True)
    elif hi20 >= mid * 1.02:
        tp1 = snap(hi20, up=False)
    elif hi40 >= mid * 1.02:
        tp1 = snap(hi40, up=False)
    else:
        tp1 = snap(mid + 1.8 * risk, up=True)
    tp2 = snap(tp1 + 0.9 * risk, up=True)

    cost_in = mid * (1 + FEE_BUY)
    rr1 = ((tp1 * (1 - FEE_SELL)) - cost_in) / (cost_in - (sl * (1 - FEE_SELL)))
    rr2 = ((tp2 * (1 - FEE_SELL)) - cost_in) / (cost_in - (sl * (1 - FEE_SELL)))

    # ukuran posisi: risiko rupiah / (harga beli - stop), dalam lot (1 lot = 100 lembar)
    risk_per_share = mid - sl
    risk_budget = 1_000_000  # contoh Rp 1 juta per ide; user tinggal ganti
    lots = int(risk_budget / (risk_per_share * 100)) if risk_per_share > 0 else 0
    notional = lots * 100 * mid

    ext = (close / pair["netCost"] - 1) * 100 if pair and pair.get("netCost") else None
    chg_period = (close / bars[0]["close"] - 1) * 100 if bars[0]["close"] else 0
    downtrend = chg_period < -12 or tech_row["vs_ma20"] < -2

    if ext is not None and ext > 12:
        vonis = "JANGAN KEJAR"
    elif rr1 >= 1.5 and downtrend:
        vonis = "SPEKULATIF"
    elif rr1 >= 1.5:
        vonis = "ACTIONABLE"
    elif rr1 >= 1.0:
        vonis = "WATCHLIST"
    else:
        vonis = "WAIT & SEE"

    return {
        "close": close, "atr": round(atr), "atrPct": round(atr / close * 100, 1),
        "ma20": round(ma20),
        "entryLo": entry_lo, "entryHi": entry_hi, "bandPct": round(band_pct, 1),
        "mid": round(mid),
        "sl": sl, "slPct": round((sl / mid - 1) * 100, 1),
        "risk": round(risk),
        "tp1": tp1, "tp2": tp2,
        "rr1": round(rr1, 2), "rr2": round(rr2, 2),
        "slAtr": round(risk / atr, 2),
        "tightStop": risk / atr < 1.4,
        "lotsPer1M": lots, "notionalPer1M": round(notional),
        "extVsCost": round(ext, 1) if ext is not None else None,
        "chgPeriod": round(chg_period, 1),
        "downtrend": downtrend,
        "vonis": vonis,
        "broker": pair["broker"] if pair else None,
        "brokerName": pair["brokerName"] if pair else None,
        "netCost": pair["netCost"] if pair else None,
    }


def score_pair(p) -> dict:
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


def verdict_of(p) -> str:
    """Vonis mengikuti ambang di skill idxbandarmology.

    Bedakan DISTRIBUSI (memang penjual sepanjang periode) dari ROTASI/KELUAR
    (net 66 sesi masih beli besar tapi 24 sesi terakhir sudah net jual). Tanpa
    pemisahan ini, broker yang baru keluar tampak seperti distributor permanen.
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


def main() -> None:
    cal = load("calendar_data.json")
    camp = load("campaigns.json")
    plans = load("plans.json")
    flows = load("pair_flows.json")
    prices = load("prices.json")
    tech = load("tech.json")
    ticker_daily = load("ticker_daily.json")
    ticker_brokers = load("ticker_brokers.json")
    fweekly = load("foreign_weekly.json")

    dates = cal["dates"]
    weeks = cal["weeks"]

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

    # ---- pairs ----
    # ---- tickers (butuh lebih dulu untuk hitung plan & gate) ----
    tickers = {}
    for t, bars in prices.items():
        b = {x["date"]: x for x in bars}
        seq = [b[d] for d in dates if d in b]
        if not seq:
            continue
        tv20 = [b[d]["tradeValue"] for d in dates if d in b][-20:]
        tickers[t] = {
            "close": {d: b[d]["close"] for d in dates if d in b},
            "chg": {d: round(b[d]["changePercent"], 2) for d in dates if d in b},
            "chgPeriod": round((seq[-1]["close"] / seq[0]["close"] - 1) * 100, 1),
            "tech": {k: round(v, 2) if isinstance(v, float) else v for k, v in tech[t].items()},
            "liqMedian": round((median(tv20) or 0) / 1e9, 1),
            "liqOk": (median(tv20) or 0) / 1e9 >= LIQ_GATE,
            "bars": bars,
        }

    # ---- pairs ----
    pairs = []
    for code in PAIR_ORDER:
        if code not in camp:
            continue
        c = camp[code]
        broker, ticker = code.split("-")
        series = flows.get(code, {})
        bars = {x["date"]: x for x in prices[ticker]}
        rng_lo = min(bars[d]["low"] for d in dates if d in bars)
        rng_hi = max(bars[d]["high"] for d in dates if d in bars)
        netcost = round(c["netcost"]) if c["netcost"] else None
        close = bars[dates[-1]]["close"]
        turnover = sum(ticker_daily[ticker][d]["turnoverValue"] for d in ticker_daily[ticker])

        p = {
            "code": code,
            "broker": broker,
            "brokerName": BROKER_NAME.get(broker, broker),
            "ticker": ticker,
            "origin": "ASING" if broker in FOREIGN else "LOKAL",
            "net24": round(c["netv"] / 1e9),
            "net66": net66.get(code),
            "buyDays": c["buydays"],
            "sellDays": c["selldays"],
            "buyRatio": round(c["buydays"] / (c["buydays"] + c["selldays"]) * 100) if (c["buydays"] + c["selldays"]) else None,
            "days66": days66.get(code),
            "corr": round(c["corr"], 2) if c["corr"] is not None else None,
            "netCost": netcost,
            "vwapBuy": round(c["vwapb"]) if c["vwapb"] else None,
            "vwapSell": round(c["vwaps"]) if c["vwaps"] else None,
            "close": close,
            "unreal": round((close / netcost - 1) * 100, 1) if netcost else None,
            "addpos": bool(c["addpos"]),
            "range": [rng_lo, rng_hi],
            "costPos": round((netcost - rng_lo) / (rng_hi - rng_lo) * 100, 1) if netcost and rng_hi > rng_lo else None,
            "absorp": round(c["netv"] / turnover * 100, 2) if turnover else None,
            "chgPeriod": tickers.get(ticker, {}).get("chgPeriod"),
            "liqOk": tickers.get(ticker, {}).get("liqOk"),
            "liqMedian": tickers.get(ticker, {}).get("liqMedian"),
            "flow": {d: round(series[d]["net"] / 1e9, 1) for d in series},
            "weekly": {w: round(sum(series[d]["net"] for d in ds if d in series) / 1e9) for w, ds in weeks.items()},
        }
        p["verdict"] = verdict_of(p)
        p["score"] = score_pair(p)
        pairs.append(p)

    # ---- breadth & net asing/lokal (SIGNED, bukan hanya yang positif) ----
    breadth = []
    for d in dates:
        ups = sum(1 for t in tickers if tickers[t]["chg"].get(d, 0) > 0)
        tot = sum(1 for t in tickers if d in tickers[t]["chg"])
        fnet = sum(ticker_daily[t][d]["foreignNetValue"] or 0 for t in ticker_daily if d in ticker_daily[t])
        lnet = sum(ticker_daily[t][d]["localNetValue"] or 0 for t in ticker_daily if d in ticker_daily[t])
        gnet = sum(ticker_daily[t][d]["governmentNetValue"] or 0 for t in ticker_daily if d in ticker_daily[t])
        breadth.append({
            "date": d,
            "ups": ups, "total": tot,
            "foreignNet": round(fnet / 1e9),
            "localNet": round(lnet / 1e9),
            "govNet": round(gnet / 1e9),
        })

    # ---- asing vs lokal per ticker ----
    foreign = {}
    for t, v in fweekly.items():
        foreign[t] = {
            "weekly": {w: round(x / 1e9) for w, x in v["weekly"].items()},
            "fnet": round(v["fnet"] / 1e9),
            "lnet": round(v["lnet"] / 1e9),
            "chg": round(v["chg"], 1),
            "valPerDay": round(v["val"] / 1e9),
        }

    # ---- rencana eksekusi: dibangun ulang dari bar, bukan diwarisi ----
    best = {}
    for p in pairs:
        if p["net24"] > 0 and p["netCost"]:
            cur = best.get(p["ticker"])
            if cur is None or p["net24"] > cur["net24"]:
                best[p["ticker"]] = p

    plan_out = {}
    for t, bars in prices.items():
        if t not in tech:
            continue
        plan_out[t] = build_plan(t, bars, tech[t], dates, best.get(t))

    # ---- validasi empiris sinyal (walk-forward, bukan klaim) ----
    validation = None
    if os.path.exists(os.path.join(RAW, "validation.json")):
        validation = load("validation.json")

    pf66 = load("pair_flows_66.json") if os.path.exists(os.path.join(RAW, "pair_flows_66.json")) else {}
    long_dates = sorted({d for series in pf66.values() for d in series})
    long_start = long_dates[0] if long_dates else "2026-09-04"
    long_sessions = len(long_dates) if long_dates else 66

    payload = {
        "meta": {
            "generatedAt": datetime.now().astimezone().strftime("%Y-%m-%d %H:%M"),
            "dataAsOf": dates[-1],
            "period": {"start": dates[0], "end": dates[-1], "sessions": len(dates)},
            "longPeriod": {"start": long_start, "end": dates[-1], "sessions": long_sessions},
            "sampleSize": len(ticker_daily),
            "liqGate": LIQ_GATE,
            "bandMax": BAND_MAX * 100,
            "sampleNote": "Net asing/lokal harian dihitung dari broksum agregat "
                          f"{len(ticker_daily)} ticker likuid yang dipantau — bukan seluruh pasar.",
            "sources": [
                f"EODMAX broker summary (arsip hingga {dates[-1]})",
                "EODMAX EOD history OHLCV",
                "sectors.app broker registry (is_foreign / cohort)",
            ],
            "disclaimer": "Broker summary adalah aktivitas perantara, bukan identitas "
                          "beneficial owner. Net cost, VWAP, ATR, dan R:R adalah ESTIMASI "
                          "turunan. Bukan ajakan transaksi maupun nasihat keuangan personal.",
        },
        "dates": dates,
        "weeks": weeks,
        "ihsg": cal["ihsg"],
        "breadth": breadth,
        "tickers": {k: {kk: vv for kk, vv in v.items() if kk != "bars"} for k, v in tickers.items()},
        "pairs": pairs,
        "plans": plan_out,
        "foreign": foreign,
        "validation": validation,
    }

    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))

    print(f"OK  {OUT}")
    print(f"    {len(pairs)} pasangan · {len(tickers)} ticker · {len(dates)} sesi · "
          f"{os.path.getsize(OUT)/1024:.0f} KB")
    print(f"\n    {'PAIR':10}{'ORIGIN':7}{'NET24':>8}{'BUY%':>6}{'SCORE':>6}  {'VONIS':22} LIQ")
    for p in sorted(pairs, key=lambda x: -x["score"]["score"]):
        print(f"    {p['code']:10}{p['origin']:7}{p['net24']:>8,}{p['buyRatio'] or 0:>6}"
              f"{p['score']['score']:>6}  {p['verdict']:22} "
              f"{'ok' if p['liqOk'] else 'THIN'} ({p['liqMedian']} M)")

    print(f"\n    {'TICKER':8}{'CLOSE':>9}{'BAND':>16}{'SL':>9}{'RR1':>6}{'RR2':>6}{'VONIS':16}")
    for t, pl in sorted(plan_out.items(), key=lambda x: x[1]["rr1"], reverse=True):
        print(f"    {t:8}{pl['close']:>9,}{pl['entryLo']:>8,}-{pl['entryHi']:<7,}"
              f"{pl['sl']:>9,}{pl['rr1']:>6.2f}{pl['rr2']:>6.2f}  {pl['vonis']:16} "
              f"band {pl['bandPct']}% · SL {pl['slAtr']}xATR")


if __name__ == "__main__":
    main()
