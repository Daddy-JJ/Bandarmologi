#!/usr/bin/env python3
"""Uji daya prediksi sinyal bandarmologi — walk-forward, bukan klaim.

Tujuan: menjawab pertanyaan yang menentukan apakah dashboard ini layak dipakai
sebagai trading system, yaitu **apakah net flow broker punya nilai prediktif?**

Yang diuji (semua memakai 66 sesi data harian nyata):

1. Korelasi same-day   net flow hari t vs return hari t.
2. Lead-lag L=1,3,5    net flow hari t vs return kumulatif t+1..t+L.
   Kalau ambruk ke nol/negatif, sinyal harian TIDAK bisa dipakai untuk besok.
3. Hit rate            arah net hari t vs arah return t+1.
4. Sinyal kampanye     20 sesi terakhir >=70% hari net beli dan net > 0,
                       lalu ukur return 10 sesi ke depan.
5. Excess return       return sinyal dikurangi baseline ticker yang sama.
   Ini yang memisahkan "sinyal berguna" dari "sahamnya memang naik".

Keluaran: data/raw/validation.json
Jalankan: python scripts/backtest.py
"""
from __future__ import annotations

import json
import os
import statistics

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")

FWD = 10          # horizon uji, sesi bursa
WIN = 20          # jendela pembentukan sinyal kampanye
THRESH = 0.70     # ambang rasio hari net beli


def load(name):
    with open(os.path.join(RAW, name), encoding="utf-8") as fh:
        return json.load(fh)


def corr(xs, ys):
    if len(xs) < 3 or len(set(xs)) < 2 or len(set(ys)) < 2:
        return None
    try:
        return statistics.correlation(xs, ys)
    except statistics.StatisticsError:
        return None


def leadlag(net, ret, horizon):
    xs, ys = [], []
    for i in range(len(net) - horizon):
        fwd = 1.0
        for j in range(1, horizon + 1):
            fwd *= 1 + ret[i + j] / 100
        xs.append(net[i])
        ys.append((fwd - 1) * 100)
    return corr(xs, ys)


def main() -> None:
    flows = load("pair_flows_66.json")
    prices = load("prices_66.json")
    px = {t: {b["date"]: b for b in bars} for t, bars in prices.items()}

    rows = []
    all_base, all_sig = [], []

    for key, series in flows.items():
        broker, ticker = key.split("-")
        if ticker not in px:
            continue
        dates = [d for d in sorted(series) if d in px[ticker]]
        if len(dates) < 40:
            continue

        net = [series[d]["net"] / 1e9 for d in dates]
        ret = [px[ticker][d]["changePercent"] for d in dates]
        close = [px[ticker][d]["close"] for d in dates]

        same = corr(net, ret)
        ll = {f"L{h}": leadlag(net, ret, h) for h in (1, 3, 5)}

        # hit rate arah besok
        pairs_dir = [(net[i] > 0) == (ret[i + 1] > 0) for i in range(len(net) - 1)]
        hit = sum(pairs_dir) / len(pairs_dir) * 100 if pairs_dir else None

        # sinyal kampanye
        signals = []
        for i in range(WIN - 1, len(dates) - FWD):
            window = net[i - WIN + 1: i + 1]
            buys = sum(1 for x in window if x > 0)
            if buys / WIN >= THRESH and sum(window) > 0:
                signals.append((dates[i], (close[i + FWD] / close[i] - 1) * 100))

        base_fwd = [(close[i + FWD] / close[i] - 1) * 100 for i in range(len(dates) - FWD)]

        sig_ret = [s[1] for s in signals]
        row = {
            "pair": key,
            "broker": broker,
            "ticker": ticker,
            "sessions": len(dates),
            "corrSameDay": round(same, 3) if same is not None else None,
            "leadLag": {k: (round(v, 3) if v is not None else None) for k, v in ll.items()},
            "hitNextDay": round(hit, 1) if hit is not None else None,
            "signalCount": len(signals),
            "signalMean": round(statistics.mean(sig_ret), 2) if sig_ret else None,
            "signalMedian": round(statistics.median(sig_ret), 2) if sig_ret else None,
            "signalWin": round(sum(1 for x in sig_ret if x > 0) / len(sig_ret) * 100, 1) if sig_ret else None,
            "signalMin": round(min(sig_ret), 2) if sig_ret else None,
            "signalMax": round(max(sig_ret), 2) if sig_ret else None,
            "baselineMean": round(statistics.mean(base_fwd), 2) if base_fwd else None,
            "baselineWin": round(sum(1 for x in base_fwd if x > 0) / len(base_fwd) * 100, 1) if base_fwd else None,
        }
        row["excess"] = (
            round(row["signalMean"] - row["baselineMean"], 2)
            if row["signalMean"] is not None and row["baselineMean"] is not None
            else None
        )
        rows.append(row)
        all_base.extend(base_fwd)
        all_sig.extend(sig_ret)

    valid = [r for r in rows if r["signalCount"] >= 3]
    excess = [r["excess"] for r in valid if r["excess"] is not None]

    # agregat lead-lag berbobot
    def agg(key):
        vals = [r["leadLag"][key] for r in rows if r["leadLag"][key] is not None]
        return round(statistics.mean(vals), 3) if vals else None

    out = {
        "horizon": FWD,
        "window": WIN,
        "threshold": THRESH,
        "pairsTested": len(rows),
        "pairsWithSignal": len(valid),
        "aggregate": {
            "baselineMean": round(statistics.mean(all_base), 2) if all_base else None,
            "baselineWin": round(sum(1 for x in all_base if x > 0) / len(all_base) * 100, 1) if all_base else None,
            "signalMean": round(statistics.mean(all_sig), 2) if all_sig else None,
            "signalWin": round(sum(1 for x in all_sig if x > 0) / len(all_sig) * 100, 1) if all_sig else None,
            "signalSamples": len(all_sig),
            "excessMean": round(statistics.mean(excess), 2) if excess else None,
            "excessMedian": round(statistics.median(excess), 2) if excess else None,
            "excessPositive": sum(1 for x in excess if x > 0) if excess else 0,
            "leadLagMean": {"L1": agg("L1"), "L3": agg("L3"), "L5": agg("L5")},
        },
        "verdict": None,
        "rows": sorted(rows, key=lambda r: (r["excess"] is None, -(r["excess"] or 0))),
    }

    agg = out["aggregate"]
    agg["baselineSamples"] = len(all_base)
    # Vonis harus mempertimbangkan tiga hal, bukan hanya excess:
    #   1. apakah sinyal mengalahkan baseline ticker yang sama (excess),
    #   2. apakah return absolutnya sendiri positif (bisa dipakai berdiri sendiri),
    #   3. apakah lead-lag menyisakan informasi setelah hari kejadian.
    ll_max = max((abs(v) for v in agg["leadLagMean"].values() if v is not None), default=0)
    agg["leadLagMax"] = round(ll_max, 3)
    abs_pos = (agg["signalMean"] or 0) > 0
    excess_pos = (agg["excessMean"] or 0) > 0
    consistent = excess and agg["excessPositive"] >= len(excess) * 0.6

    if agg["excessMean"] is None:
        out["verdict"] = "TIDAK CUKUP DATA"
        out["verdictNote"] = "Sampel sinyal terlalu sedikit untuk disimpulkan."
    elif abs_pos and excess_pos and consistent and ll_max >= 0.15:
        out["verdict"] = "BISA JADI TRIGGER"
        out["verdictNote"] = "Mengalahkan baseline, return absolut positif, dan lead-lag masih menyisakan informasi."
    elif abs_pos and excess_pos:
        out["verdict"] = "TRIGGER LEMAH — butuh konfirmasi harga"
        out["verdictNote"] = (
            "Return absolut positif dan mengalahkan baseline, tapi lead-lag mendekati nol sehingga "
            "tidak ada sisa informasi setelah hari kejadian. Pakai sebagai izin entry, bukan alasan entry: "
            "tetap tunggu breakout-retest atau pullback ke support."
        )
    elif excess_pos and consistent and not abs_pos:
        out["verdict"] = "FILTER DEFENSIF, BUKAN TRIGGER"
        out["verdictNote"] = (
            "Sinyal konsisten mengalahkan baseline ticker yang sama, tetapi return absolutnya masih negatif "
            "karena periode uji sedang turun. Artinya net flow berguna untuk MENGHINDARI kandidat buruk dan "
            "mengurangi kerugian, bukan untuk mencetak profit sendirian. Entry tetap harus dari harga."
        )
    elif excess_pos:
        out["verdict"] = "BUKTI LEMAH"
        out["verdictNote"] = "Excess positif tapi tidak konsisten antar pasangan — jangan dijadikan dasar keputusan."
    else:
        out["verdict"] = "TIDAK TERBUKTI"
        out["verdictNote"] = "Sinyal tidak mengalahkan baseline. Jangan dipakai untuk entry."

    # konteks pasar: tanpa ini, angka absolut menyesatkan
    chg = []
    for ticker, bars in prices.items():
        b = sorted(bars, key=lambda x: x["date"])
        if len(b) > 1:
            chg.append((b[-1]["close"] / b[0]["close"] - 1) * 100)
    if chg:
        out["marketContext"] = {
            "universe": len(chg),
            "median": round(statistics.median(chg), 1),
            "mean": round(statistics.mean(chg), 1),
            "up": sum(1 for x in chg if x > 0),
        }

    path = os.path.join(RAW, "validation.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)

    print(f"OK  {path}\n")
    print(f"  Horizon {FWD} sesi · jendela {WIN} · ambang {THRESH:.0%}")
    print(f"  Baseline      n={len(all_base):<4} mean {agg['baselineMean']:+.2f}%  win {agg['baselineWin']:.0f}%")
    print(f"  Sinyal        n={agg['signalSamples']:<4} mean {agg['signalMean']:+.2f}%  win {agg['signalWin']:.0f}%")
    print(f"  Excess        mean {agg['excessMean']:+.2f}%  median {agg['excessMedian']:+.2f}%  "
          f"positif {agg['excessPositive']}/{len(excess)} pair")
    print(f"  Lead-lag      L1 {agg['leadLagMean']['L1']} · L3 {agg['leadLagMean']['L3']} · L5 {agg['leadLagMean']['L5']}")
    print(f"  VONIS         {out['verdict']}\n")

    print(f"  {'PAIR':10}{'n':>4}{'sig':>5}{'sig%':>8}{'base%':>8}{'excess':>8}{'win%':>7}")
    for r in out["rows"]:
        if r["signalCount"] < 3:
            continue
        print(f"  {r['pair']:10}{r['sessions']:>4}{r['signalCount']:>5}"
              f"{r['signalMean']:>+8.2f}{r['baselineMean']:>+8.2f}{r['excess']:>+8.2f}{r['signalWin']:>7.0f}")


if __name__ == "__main__":
    main()
