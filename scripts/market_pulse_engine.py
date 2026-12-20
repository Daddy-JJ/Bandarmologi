"""Deterministic Market Pulse engine: Sentiment 6-komponen, Likuiditas, Asing vs Domestik, Pro Split, & Konglomerasi."""
from __future__ import annotations

from datetime import datetime
from math import isfinite
from statistics import median
from typing import Any, Mapping, Sequence


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and isfinite(x)


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, val))


def _lin_score(val: float, low: float, high: float) -> float:
    if high <= low:
        return 50.0
    return _clamp(((val - low) / (high - low)) * 100.0)


def _sentiment_label(score: float | None) -> str:
    if score is None:
        return 'UNAVAILABLE'
    if score < 20:
        return 'Extreme Fear'
    if score < 40:
        return 'Fear'
    if score < 60:
        return 'Netral'
    if score < 80:
        return 'Greed'
    return 'Extreme Greed'


def _fmt_tril_id(val: float) -> str:
    sign = '+' if val > 0 else '-' if val < 0 else ''
    av = abs(val)
    if av >= 1e12:
        return f'{sign}Rp {av / 1e12:.2f} T'
    if av >= 1e9:
        return f'{sign}Rp {av / 1e9:.1f} M'
    return f'{sign}Rp {av / 1e6:.0f} jt'


def _compute_ticker_breadth_maps(
    mcp_tickers: Mapping[str, Any],
    orderbook: Sequence[Mapping[str, Any]],
) -> tuple[dict[str, tuple[int, int]], dict[str, tuple[int, int]], str | None]:
    """Return per-date (ups, downs) and (near_high, near_low) across tracked tickers."""
    by_date_closes: dict[str, list[tuple[str, float, float | None, float, float]]] = {}
    for sym, tstore in mcp_tickers.items():
        prices = sorted((tstore.get('prices') or []), key=lambda r: r.get('date') or '')
        for i, bar in enumerate(prices):
            d = bar.get('date')
            c = bar.get('close')
            if not d or not _num(c):
                continue
            prev_c = prices[i - 1].get('close') if i > 0 and _num(prices[i - 1].get('close')) else None
            win = [p for p in prices[max(0, i - 59) : i + 1] if _num(p.get('high')) and _num(p.get('low'))]
            hi60 = max((p['high'] for p in win), default=c)
            lo60 = min((p['low'] for p in win), default=c)
            by_date_closes.setdefault(d, []).append((sym, float(c), float(prev_c) if prev_c else None, float(hi60), float(lo60)))

    breadth_map: dict[str, tuple[int, int]] = {}
    hl_map: dict[str, tuple[int, int]] = {}
    for d, items in by_date_closes.items():
        ups = sum(1 for _, c, pc, _, _ in items if pc is not None and c > pc)
        downs = sum(1 for _, c, pc, _, _ in items if pc is not None and c < pc)
        breadth_map[d] = (ups, downs)
        near_hi = sum(1 for _, c, _, hi, lo in items if hi > lo and (c - lo) / (hi - lo) >= 0.8)
        near_lo = sum(1 for _, c, _, hi, lo in items if hi > lo and (c - lo) / (hi - lo) <= 0.2)
        hl_map[d] = (near_hi, near_lo)

    ob_date = None
    if orderbook:
        ob_date = next((r.get('trade_date') for r in orderbook if r.get('trade_date')), None)
        ob_ups = sum(1 for r in orderbook if _num(r.get('change_pct')) and r['change_pct'] > 0)
        ob_downs = sum(1 for r in orderbook if _num(r.get('change_pct')) and r['change_pct'] < 0)
        if ob_date and (ob_ups + ob_downs) > 0:
            breadth_map[ob_date] = (ob_ups, ob_downs)
    return breadth_map, hl_map, ob_date


def _score_session_sentiment(
    idx: int,
    ihsg_rows: Sequence[Mapping[str, Any]],
    breadth_map: Mapping[str, tuple[int, int]],
    hl_map: Mapping[str, tuple[int, int]],
) -> tuple[float | None, list[dict[str, Any]], int, int]:
    row = ihsg_rows[idx]
    d = row.get('date') or ''
    c = row.get('close')
    if not _num(c) or c <= 0:
        return None, [], 0, 0

    closes20 = [r['close'] for r in ihsg_rows[max(0, idx - 19) : idx + 1] if _num(r.get('close')) and r['close'] > 0]
    sma20 = sum(closes20) / len(closes20) if closes20 else c
    base10 = ihsg_rows[max(0, idx - 10)].get('close')
    ret10 = ((c / base10) - 1.0) if _num(base10) and base10 > 0 else 0.0
    mom_raw = ((c / sma20) - 1.0) * 0.65 + ret10 * 0.35
    mom_score = _lin_score(mom_raw, -0.06, 0.06)

    ups, downs = breadth_map.get(d, (0, 0))
    total_move = ups + downs
    breadth_score = _lin_score(ups / total_move, 0.20, 0.80) if total_move > 0 else 50.0

    nh, nl = hl_map.get(d, (0, 0))
    hl_tot = nh + nl
    hl_score = _lin_score((nh - nl) / max(1, hl_tot), -0.80, 0.80) if hl_tot > 0 else 50.0

    vals20 = [r['value'] for r in ihsg_rows[max(0, idx - 19) : idx + 1] if _num(r.get('value')) and r['value'] > 0]
    med_val = median(vals20) if vals20 else row.get('value')
    cur_val = row.get('value')
    vol_score = _lin_score(cur_val / med_val, 0.55, 1.65) if _num(cur_val) and _num(med_val) and med_val > 0 else 50.0

    tail5 = ihsg_rows[max(0, idx - 4) : idx + 1]
    fn5 = sum(
        (r['foreignbuy'] - r['foreignsell'])
        for r in tail5
        if _num(r.get('foreignbuy')) and _num(r.get('foreignsell'))
    )
    tv5 = sum(r['value'] for r in tail5 if _num(r.get('value')) and r['value'] > 0)
    if tv5 > 0 and any(_num(r.get('foreignbuy')) for r in tail5):
        foreign_score = _lin_score(fn5 / tv5, -0.15, 0.15)
    else:
        foreign_score = 50.0

    ranges20 = [
        (r['high'] - r['low']) / r['close']
        for r in ihsg_rows[max(0, idx - 19) : idx + 1]
        if _num(r.get('high')) and _num(r.get('low')) and _num(r.get('close')) and r['close'] > 0
    ]
    ranges5 = [
        (r['high'] - r['low']) / r['close']
        for r in tail5
        if _num(r.get('high')) and _num(r.get('low')) and _num(r.get('close')) and r['close'] > 0
    ]
    if ranges20 and ranges5:
        avg_r20 = sum(ranges20) / len(ranges20)
        avg_r5 = sum(ranges5) / len(ranges5)
        # Calm volatility relative to 20D scores higher; erratic range expansion scores lower
        volat_score = _lin_score(avg_r20 / max(avg_r5, 1e-4), 0.60, 1.45)
    else:
        volat_score = 50.0

    components = [
        {'key': 'momentum', 'label': 'Momentum IHSG', 'score': round(mom_score, 1)},
        {'key': 'breadth', 'label': 'Keluasan Pasar', 'score': round(breadth_score, 1)},
        {'key': 'highLow', 'label': 'Rekor High/Low', 'score': round(hl_score, 1)},
        {'key': 'volume', 'label': 'Volume / Nilai', 'score': round(vol_score, 1)},
        {'key': 'foreign', 'label': 'Arus Asing (5S)', 'score': round(foreign_score, 1)},
        {'key': 'volatility', 'label': 'Stabilitas Volatilitas', 'score': round(volat_score, 1)},
    ]
    comp_score = round(sum(c['score'] for c in components) / len(components), 1)
    return comp_score, components, ups, downs


def _compute_sentiment(
    ihsg_rows: Sequence[Mapping[str, Any]],
    mcp_tickers: Mapping[str, Any],
    orderbook: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    if not ihsg_rows:
        return {
            'score': None,
            'label': 'UNAVAILABLE',
            'components': [],
            'series': [],
            'stats': {'fearDays20': 0, 'windowSessions': 0, 'ups': 0, 'downs': 0, 'nearHigh': 0, 'nearLow': 0},
            'reading': ['Data historis IHSG belum tersedia untuk menghitung Sentimen Pasar.'],
        }

    breadth_map, hl_map, _ = _compute_ticker_breadth_maps(mcp_tickers, orderbook)
    start_idx = max(0, len(ihsg_rows) - 40)
    series: list[dict[str, Any]] = []
    latest_comps: list[dict[str, Any]] = []
    latest_ups = 0
    latest_downs = 0
    for idx in range(start_idx, len(ihsg_rows)):
        sc, comps, ups, downs = _score_session_sentiment(idx, ihsg_rows, breadth_map, hl_map)
        if sc is None:
            continue
        series.append({
            'date': ihsg_rows[idx]['date'],
            'score': sc,
            'ups': ups,
            'downs': downs,
            'ihsgClose': round(float(ihsg_rows[idx]['close']), 2),
        })
        latest_comps = comps
        latest_ups = ups
        latest_downs = downs

    latest_score = series[-1]['score'] if series else None
    label = _sentiment_label(latest_score)
    tail20 = series[-20:]
    fear_days = sum(1 for s in tail20 if s['score'] < 40)
    avg20 = round(sum(s['score'] for s in tail20) / len(tail20), 1) if tail20 else None
    hi20 = round(max((s['score'] for s in tail20), default=0), 1) if tail20 else None
    lo20 = round(min((s['score'] for s in tail20), default=0), 1) if tail20 else None
    last_date = series[-1]['date'] if series else ''
    nh, nl = hl_map.get(last_date, (0, 0))

    reading: list[str] = []
    if latest_score is not None and tail20:
        reading.append(
            f'Indeks Sentimen berada di skor {latest_score:.1f} ({label}). Dalam {len(tail20)} sesi terakhir, '
            f'{fear_days} sesi berada di zona Fear (<40), dengan rata-rata {avg20:.1f} (rentang {lo20:.1f}–{hi20:.1f}).'
        )
        strongest = max(latest_comps, key=lambda x: x['score'])
        weakest = min(latest_comps, key=lambda x: x['score'])
        reading.append(
            f'Komponen terkuat saat ini adalah {strongest["label"]} (skor {strongest["score"]:.0f}) dan terlemah '
            f'{weakest["label"]} (skor {weakest["score"]:.0f}). Pada sesi terakhir tercatat {latest_ups} saham menguat vs '
            f'{latest_downs} melemah di universe terpantau; {nh} dekat puncak 60S dan {nl} di area bawah.'
        )

    return {
        'score': latest_score,
        'label': label,
        'components': latest_comps,
        'series': series,
        'stats': {
            'fearDays20': fear_days,
            'windowSessions': len(tail20),
            'avg20': avg20,
            'min20': lo20,
            'max20': hi20,
            'ups': latest_ups,
            'downs': latest_downs,
            'nearHigh': nh,
            'nearLow': nl,
        },
        'reading': reading,
    }


def _compute_liquidity(
    ihsg_rows: Sequence[Mapping[str, Any]],
    mcp_tickers: Mapping[str, Any],
    orderbook: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    val_rows = [r for r in ihsg_rows if _num(r.get('value')) and r['value'] > 0]
    if not val_rows:
        return {
            'kpis': {},
            'dailySeries': [],
            'reading': ['Data nilai transaksi pasar belum tersedia.'],
        }

    tail60 = val_rows[-60:]
    tail20 = val_rows[-20:]
    prev20 = val_rows[-40:-20] if len(val_rows) >= 40 else val_rows[: max(1, len(val_rows) - len(tail20))]

    med20 = median(r['value'] for r in tail20)
    med60 = median(r['value'] for r in tail60)
    med_prev20 = median(r['value'] for r in prev20) if prev20 else None
    vs_long_pct = round(((med20 / med60) - 1.0) * 100.0, 1) if med60 else None
    vs_prior_pct = round(((med20 / med_prev20) - 1.0) * 100.0, 1) if med_prev20 else None

    freq_by_date: dict[str, float] = {}
    for tstore in mcp_tickers.values():
        for b in tstore.get('prices') or []:
            d, fq = b.get('date'), b.get('frequency')
            if d and _num(fq) and fq > 0:
                freq_by_date[d] = freq_by_date.get(d, 0.0) + float(fq)
    recent_freqs = [freq_by_date[r['date']] for r in tail20 if r.get('date') in freq_by_date]
    med_freq = round(median(recent_freqs)) if recent_freqs else None

    ob_vals = sorted(
        [
            (r['symbol'], float(r['value']))
            for r in orderbook
            if r.get('symbol') and _num(r.get('value')) and r['value'] > 0
        ],
        key=lambda x: -x[1],
    )
    liquid_count = sum(1 for _, v in ob_vals if v >= 10_000_000_000)
    total_ob_val = sum(v for _, v in ob_vals)
    top10_share = round((sum(v for _, v in ob_vals[:10]) / total_ob_val) * 100.0, 1) if total_ob_val > 0 else None

    busiest = max(tail20, key=lambda r: r['value'])
    quietest = min(tail20, key=lambda r: r['value'])
    reading = [
        f'Median nilai transaksi 20 sesi terakhir mencapai {_fmt_tril_id(med20)}/hari '
        + (f'({vs_prior_pct:+.1f}% vs 20 sesi sebelumnya, {vs_long_pct:+.1f}% vs median {len(tail60)}S {_fmt_tril_id(med60)}).' if vs_prior_pct is not None and vs_long_pct is not None else '.'),
        f'Hari teramai dalam 20S terakhir jatuh pada {busiest["date"]} ({_fmt_tril_id(busiest["value"])}), sedangkan tersepi pada {quietest["date"]} ({_fmt_tril_id(quietest["value"])}). '
        + (f'{liquid_count} saham likuid (≥ Rp 10 M) terpantau di orderbook EOD; Top-10 emiten menyerap {top10_share:.1f}% total nilai ({ob_vals[0][0]} & {ob_vals[1][0]} teratas).' if len(ob_vals) >= 2 and top10_share is not None else ''),
    ]

    daily_series = [
        {
            'date': r['date'],
            'value': int(round(r['value'])),
            'ihsgClose': round(float(r['close']), 2) if _num(r.get('close')) else None,
        }
        for r in tail60
    ]

    return {
        'kpis': {
            'medianDailyValue': int(round(med20)),
            'medianLongValue': int(round(med60)),
            'vsLongMedianPct': vs_long_pct,
            'vsPriorPeriodPct': vs_prior_pct,
            'medianTrackedFreq': med_freq,
            'liquidStockCount': liquid_count,
            'top10SharePct': top10_share,
            'topLiquidityLeaders': [{'ticker': sym, 'value': int(round(v))} for sym, v in ob_vals[:3]],
        },
        'dailySeries': daily_series,
        'reading': reading,
    }


def _normalize_tick_rows(rows: Sequence[Mapping[str, Any]], invert: bool = False) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for r in rows:
        sym = r.get('symbol') or r.get('ticker')
        if not sym:
            continue
        nv = r.get('net_rp')
        tv = r.get('nilai_total_rp')
        pct = r.get('net_pct_nilai')
        if not _num(nv):
            continue
        nv_val = -float(nv) if invert else float(nv)
        pct_val = (-float(pct) if invert else float(pct)) if _num(pct) else (round((nv_val / tv) * 100.0, 2) if _num(tv) and tv > 0 else None)
        out.append({
            'ticker': sym,
            'netValue': int(round(nv_val)),
            'totalValue': int(round(tv)) if _num(tv) else None,
            'intensityPct': round(pct_val, 2) if pct_val is not None else None,
            'derived': invert,
        })
    return out


def _compute_foreign_vs_retail(
    ihsg_rows: Sequence[Mapping[str, Any]],
    mcp_tickers: Mapping[str, Any],
    scans: Mapping[str, Any],
) -> dict[str, Any]:
    # Weekly grouped + cumulative foreign vs domestic proxy from IHSG official flow
    f_rows = [r for r in ihsg_rows if _num(r.get('foreignbuy')) and _num(r.get('foreignsell'))]
    weekly_map: dict[str, dict[str, Any]] = {}
    for r in f_rows:
        dt = datetime.fromisoformat(r['date'][:10])
        yr, wk, _ = dt.isocalendar()
        wkey = f'{yr}-W{wk:02d}'
        fnet = float(r['foreignbuy']) - float(r['foreignsell'])
        dnet = -fnet
        entry = weekly_map.setdefault(wkey, {'week': wkey, 'startDate': r['date'], 'endDate': r['date'], 'foreignNet': 0.0, 'domesticNet': 0.0, 'ihsgClose': r.get('close')})
        entry['endDate'] = r['date']
        entry['foreignNet'] += fnet
        entry['domesticNet'] += dnet
        if _num(r.get('close')):
            entry['ihsgClose'] = round(float(r['close']), 2)

    weekly_series: list[dict[str, Any]] = []
    cum_f = 0.0
    cum_d = 0.0
    for wkey in sorted(weekly_map):
        item = weekly_map[wkey]
        cum_f += item['foreignNet']
        cum_d += item['domesticNet']
        weekly_series.append({
            'week': wkey,
            'startDate': item['startDate'],
            'endDate': item['endDate'],
            'foreignNet': int(round(item['foreignNet'])),
            'domesticNet': int(round(item['domesticNet'])),
            'cumForeignNet': int(round(cum_f)),
            'cumDomesticNet': int(round(cum_d)),
            'ihsgClose': item['ihsgClose'],
        })

    f_buy = sorted(_normalize_tick_rows(scans.get('tickAsingBuy') or []), key=lambda x: -x['netValue'])
    f_sell = sorted(_normalize_tick_rows(scans.get('tickAsingSell') or []), key=lambda x: x['netValue'])
    d_buy = sorted(_normalize_tick_rows(scans.get('tickLokalBuy') or []), key=lambda x: -x['netValue'])
    raw_d_sell = scans.get('tickLokalSell') or []
    if raw_d_sell:
        d_sell = sorted(_normalize_tick_rows(raw_d_sell), key=lambda x: x['netValue'])
        d_sell_source = 'tick_lokal_sell'
    else:
        # Fallback deterministik: top domestic net sellers mirror top foreign net buyers from complete tick scan
        d_sell = sorted(_normalize_tick_rows(scans.get('tickAsingBuy') or [], invert=True), key=lambda x: x['netValue'])
        d_sell_source = 'derived_counterpart_from_tick_asing'

    # Enrich with latest close & 1D change from orderbook/mcp_tickers
    ob_map = {r['symbol']: r for r in (scans.get('orderbook') or []) if r.get('symbol')}
    for lst in (f_buy, f_sell, d_buy, d_sell):
        for row in lst:
            ob = ob_map.get(row['ticker'])
            if ob:
                row['close'] = ob.get('last')
                row['changePct'] = ob.get('change_pct')
            elif row['ticker'] in mcp_tickers:
                ps = mcp_tickers[row['ticker']].get('prices') or []
                if len(ps) >= 2 and _num(ps[-1].get('close')) and _num(ps[-2].get('close')):
                    row['close'] = ps[-1]['close']
                    row['changePct'] = round(((ps[-1]['close'] / ps[-2]['close']) - 1.0) * 100.0, 2)

    # Net Explorer summary across tickAsingBuy + tickAsingSell universe
    by_sym: dict[str, dict[str, Any]] = {}
    for row in f_buy + f_sell:
        sym = row['ticker']
        if sym not in by_sym:
            fn = row['netValue']
            tv = row.get('totalValue')
            by_sym[sym] = {
                'ticker': sym,
                'close': row.get('close'),
                'changePct': row.get('changePct'),
                'foreignNet': fn,
                'domesticNet': -fn,
                'totalValue': tv,
                'intensityPct': row.get('intensityPct'),
                'dominantSide': 'FOREIGN' if fn > 0 else 'DOMESTIC' if fn < 0 else 'NETRAL',
            }
    explorer_rows = sorted(by_sym.values(), key=lambda x: -abs(x['foreignNet']))
    net_buy_sum = sum(x['foreignNet'] for x in explorer_rows if x['foreignNet'] > 0)
    net_sell_sum = sum(x['foreignNet'] for x in explorer_rows if x['foreignNet'] < 0)
    net_total = net_buy_sum + net_sell_sum
    gross_abs = abs(net_buy_sum) + abs(net_sell_sum)
    dom_pct = round((abs(net_total) / gross_abs) * 100.0, 1) if gross_abs > 0 else 0.0

    reading: list[str] = []
    if weekly_series:
        last_w = weekly_series[-1]
        reading.append(
            f'Akumulasi kumulatif {len(weekly_series)} minggu tercatat Asing {_fmt_tril_id(last_w["cumForeignNet"])} '
            f'berbanding Domestik/Ritel {_fmt_tril_id(last_w["cumDomesticNet"])} (skala pasar IHSG).'
        )
    if f_buy and f_sell:
        reading.append(
            f'Pada scan tick penuh terakhir, top beli Asing dipimpin {f_buy[0]["ticker"]} ({_fmt_tril_id(f_buy[0]["netValue"])}) '
            f'dan top jual Asing pada {f_sell[0]["ticker"]} ({_fmt_tril_id(f_sell[0]["netValue"])}).'
        )

    return {
        'weeklySeries': weekly_series,
        'accumDist': {
            'foreignTopBuy': f_buy[:15],
            'foreignTopSell': f_sell[:15],
            'domesticTopBuy': d_buy[:15],
            'domesticTopSell': d_sell[:15],
            'domesticSellSource': d_sell_source,
        },
        'netExplorer': {
            'foreignSummary': {
                'netBuyTotal': int(net_buy_sum),
                'netSellTotal': int(net_sell_sum),
                'netTotal': int(net_total),
                'dominantSide': 'FOREIGN' if net_total >= 0 else 'DOMESTIC',
                'dominancePct': dom_pct,
            },
            'rows': explorer_rows[:40],
        },
        'reading': reading,
    }


def _compute_owner_proxy(
    bandar_intel: Mapping[str, Any],
    scans: Mapping[str, Any],
) -> dict[str, Any]:
    ob_map = {r['symbol']: r for r in (scans.get('orderbook') or []) if r.get('symbol')}
    rows: list[dict[str, Any]] = []
    for item in bandar_intel.get('items') or []:
        t = item.get('ticker')
        camp = item.get('campaign') or {}
        leader = camp.get('leader') or camp.get('leaderCandidate')
        if not t or not leader or not _num(leader.get('netValue')):
            continue
        ob = ob_map.get(t) or {}
        buyers = camp.get('topBuyers') or []
        pills = [
            {'brokerCode': b.get('brokerCode'), 'brokerOrigin': b.get('brokerOrigin'), 'netValue': b.get('netValue')}
            for b in buyers[:6]
            if b.get('brokerCode')
        ]
        rows.append({
            'ticker': t,
            'lastClose': item.get('lastClose'),
            'changePct1d': ob.get('change_pct'),
            'anchorBroker': leader.get('brokerCode'),
            'anchorOrigin': leader.get('brokerOrigin'),
            'anchorNet21d': int(round(leader['netValue'])),
            'pills': pills,
            'foreignNet1d': item.get('foreignNet1d'),
            'status': item.get('status'),
        })
    acc = sorted([r for r in rows if r['anchorNet21d'] > 0], key=lambda x: -x['anchorNet21d'])[:10]
    dist = sorted([r for r in rows if r['anchorNet21d'] < 0], key=lambda x: x['anchorNet21d'])[:10]
    return {
        'anchorBuyers': acc,
        'anchorSellers': dist,
        'ksei5PctChanges': None,
        'kseiReason': 'Data afiliasi KSEI >=5% belum disinkronkan; menampilkan Anchor Broker 21D terpantau (bukan beneficial owner resmi).',
    }


def _compute_conglomerates(
    conglomerates_cfg: Mapping[str, Any],
    radar_payload: Mapping[str, Any],
    bandar_intel: Mapping[str, Any],
    mcp_tickers: Mapping[str, Any],
    scans: Mapping[str, Any],
) -> dict[str, Any]:
    radar_map = {c['ticker']: c for c in (radar_payload.get('candidates') or []) if c.get('ticker')}
    intel_map = {i['ticker']: i for i in (bandar_intel.get('items') or []) if i.get('ticker')}
    ob_map = {r['symbol']: r for r in (scans.get('orderbook') or []) if r.get('symbol')}
    asing_map: dict[str, float] = {}
    for src_key in ('tickAsingBuy', 'tickAsingSell'):
        for r in scans.get(src_key) or []:
            if r.get('symbol') and _num(r.get('net_rp')):
                asing_map[r['symbol']] = float(r['net_rp'])

    groups_out: list[dict[str, Any]] = []
    for grp in conglomerates_cfg.get('groups') or []:
        tickers = list(grp.get('tickers') or [])
        chgs: list[float] = []
        turnovers: list[float] = []
        foreign_nets: list[float] = []
        members_detail: list[dict[str, Any]] = []
        leader_21d = None

        for t in tickers:
            ob = ob_map.get(t)
            rad = radar_map.get(t)
            intel = intel_map.get(t)
            tstore = mcp_tickers.get(t) or {}
            prices = sorted((tstore.get('prices') or []), key=lambda r: r.get('date') or '')

            close = None
            chg = None
            tv = None
            fn = None
            if ob:
                close = ob.get('last')
                chg = ob.get('change_pct')
                tv = ob.get('value')
            if rad:
                close = close if _num(close) else rad.get('close')
                chg = chg if _num(chg) else rad.get('changePct')
                tv = tv if _num(tv) else rad.get('tradeValue')
                fn = rad.get('foreignNet1d')
            if fn is None and t in asing_map:
                fn = asing_map[t]
            if prices:
                p_last = prices[-1]
                if not _num(close):
                    close = p_last.get('close')
                if not _num(tv):
                    tv = p_last.get('value') or p_last.get('tradeValue')
                if not _num(chg) and len(prices) >= 2 and _num(prices[-2].get('close')) and _num(close):
                    chg = round(((close / prices[-2]['close']) - 1.0) * 100.0, 2)
                if fn is None and _num(p_last.get('foreignbuy')) and _num(p_last.get('foreignsell')):
                    fn = p_last['foreignbuy'] - p_last['foreignsell']

            if _num(chg):
                chgs.append(float(chg))
            if _num(tv) and tv > 0:
                turnovers.append(float(tv))
            if _num(fn):
                foreign_nets.append(float(fn))

            camp_leader = ((intel or {}).get('campaign') or {}).get('leader')
            if camp_leader and _num(camp_leader.get('netValue')):
                cand = {
                    'ticker': t,
                    'brokerCode': camp_leader.get('brokerCode'),
                    'netValue': int(round(camp_leader['netValue'])),
                }
                if leader_21d is None or cand['netValue'] > leader_21d['netValue']:
                    leader_21d = cand

            if any(_num(x) for x in (close, chg, tv, fn)):
                members_detail.append({
                    'ticker': t,
                    'close': close if _num(close) else None,
                    'changePct': round(float(chg), 2) if _num(chg) else None,
                    'turnover1d': int(round(tv)) if _num(tv) else None,
                    'foreignNet1d': int(round(fn)) if _num(fn) else None,
                })

        avg_chg = round(sum(chgs) / len(chgs), 2) if chgs else None
        tot_tv = int(round(sum(turnovers))) if turnovers else None
        tot_fn = int(round(sum(foreign_nets))) if foreign_nets else None
        top_mover = max(members_detail, key=lambda m: m['changePct'] if _num(m.get('changePct')) else -999, default=None)

        if tot_fn is not None and tot_tv and tot_tv > 0:
            ratio = tot_fn / tot_tv
            stance = 'ASING_AKUMULASI' if ratio >= 0.03 else 'ASING_DISTRIBUSI' if ratio <= -0.03 else 'SEIMBANG'
        else:
            stance = 'TERBATAS'

        groups_out.append({
            'id': grp['id'],
            'name': grp['name'],
            'lead': grp['lead'],
            'sectorFocus': grp.get('sectorFocus', ''),
            'tickers': tickers,
            'trackedCount': len(members_detail),
            'avgChangePct': avg_chg,
            'totalTurnover1d': tot_tv,
            'foreignNet1d': tot_fn,
            'stance': stance,
            'topMover': top_mover,
            'leaderCampaign21d': leader_21d,
            'members': members_detail,
        })

    scored = [g for g in groups_out if _num(g.get('avgChangePct'))]
    scored_fn = [g for g in groups_out if _num(g.get('foreignNet1d'))]
    top_gain = max(scored, key=lambda g: g['avgChangePct'], default=None)
    top_lose = min(scored, key=lambda g: g['avgChangePct'], default=None)
    top_in = max(scored_fn, key=lambda g: g['foreignNet1d'], default=None)
    top_out = min(scored_fn, key=lambda g: g['foreignNet1d'], default=None)

    reading: list[str] = []
    if top_gain and top_lose:
        reading.append(
            f'Dari {len(groups_out)} konglomerasi BEI yang dipetakan, kinerja rata-rata harian terbaik dipimpin grup '
            f'{top_gain["name"]} ({top_gain["avgChangePct"]:+.2f}%), sedangkan terlemah pada {top_lose["name"]} ({top_lose["avgChangePct"]:+.2f}%).'
        )
    if top_in and top_out:
        reading.append(
            f'Arus asing bersih terbesar masuk ke grup {top_in["name"]} ({_fmt_tril_id(top_in["foreignNet1d"])}) '
            f'dan keluar terdalam pada grup {top_out["name"]} ({_fmt_tril_id(top_out["foreignNet1d"])}).'
        )

    return {
        'kpis': {
            'topGainer': {'name': top_gain['name'], 'avgChangePct': top_gain['avgChangePct']} if top_gain else None,
            'topLoser': {'name': top_lose['name'], 'avgChangePct': top_lose['avgChangePct']} if top_lose else None,
            'topForeignInflow': {'name': top_in['name'], 'foreignNet1d': top_in['foreignNet1d']} if top_in else None,
            'topForeignOutflow': {'name': top_out['name'], 'foreignNet1d': top_out['foreignNet1d']} if top_out else None,
        },
        'groups': sorted(groups_out, key=lambda g: -(g['totalTurnover1d'] or 0)),
        'tickerGroups': {t: g['name'] for g in groups_out for t in g['tickers']},
        'aliases': conglomerates_cfg.get('aliases') or {},
        'reading': reading,
    }


def build_market_pulse(
    *,
    mcp_store: Mapping[str, Any],
    legacy_ihsg: Mapping[str, Any],
    radar_payload: Mapping[str, Any],
    bandar_intel: Mapping[str, Any],
    conglomerates_cfg: Mapping[str, Any],
) -> dict[str, Any]:
    sources = mcp_store.get('sources') or {}
    scans = mcp_store.get('scans') or {}
    mcp_tickers = mcp_store.get('tickers') or {}

    # Prefer mcp_store ihsg (has foreignbuy/foreignsell & value), merge legacy close if needed
    ihsg_map: dict[str, dict[str, Any]] = {}
    for r in legacy_ihsg.get('records') or []:
        if r.get('date'):
            ihsg_map[r['date']] = dict(r)
    for r in mcp_store.get('ihsg') or []:
        if r.get('date'):
            ihsg_map[r['date']] = dict(r)
    ihsg_rows = [ihsg_map[d] for d in sorted(ihsg_map)]

    orderbook = scans.get('orderbook') or []
    as_of = sources.get('eodDate') or radar_payload.get('dataAsOf') or (ihsg_rows[-1]['date'] if ihsg_rows else None)

    return {
        'schemaVersion': '1.0.0',
        'dataAsOf': as_of,
        'tickDate': sources.get('tickDate'),
        'orderbookDate': sources.get('orderbookDate'),
        'sentiment': _compute_sentiment(ihsg_rows, mcp_tickers, orderbook),
        'liquidity': _compute_liquidity(ihsg_rows, mcp_tickers, orderbook),
        'foreignVsRetail': _compute_foreign_vs_retail(ihsg_rows, mcp_tickers, scans),
        'ownerProxy': _compute_owner_proxy(bandar_intel, scans),
        'conglomerates': _compute_conglomerates(conglomerates_cfg, radar_payload, bandar_intel, mcp_tickers, scans),
        'sectors': list(scans.get('sectors') or []),
    }
