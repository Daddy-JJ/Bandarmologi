"""Broker Transaction P/L (Realized & Floating), ActiveBroker, Bubble Chart & OHLCV Chart Series."""
from __future__ import annotations

from math import isfinite
from typing import Any, Mapping, Sequence

DOMINANCE_NEUTRAL_THRESHOLD = 0.05
BUMN_BROKERS = {'CC', 'DX', 'NI', 'OD'}


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and isfinite(x)


def _broker_origin_tag(code: str, btype: str | None) -> str:
    if code in BUMN_BROKERS:
        return 'bumn'
    if btype == 'BROKER_TYPE_FOREIGN':
        return 'foreign'
    if btype == 'BROKER_TYPE_LOCAL':
        return 'domestic'
    return 'unknown'


def compute_window_broker_pnl(
    window_dates: Sequence[str],
    broker_trades_by_date: Mapping[str, Sequence[Mapping[str, Any]]],
    last_close: float | None,
) -> list[dict[str, Any]]:
    """Aggregate Realized P/L, Floating P/L, Avg Cost, Gross Turnover, and Distance vs Price."""
    agg: dict[str, dict[str, Any]] = {}
    for d in window_dates:
        for row in broker_trades_by_date.get(d) or []:
            code = row.get('broker_code') or row.get('brokerCode')
            if not code:
                continue
            bv = row.get('buy_value') if row.get('buy_value') is not None else row.get('buyValue')
            sv = row.get('sell_value') if row.get('sell_value') is not None else row.get('sellValue')
            bl = row.get('buy_lot') if row.get('buy_lot') is not None else row.get('buyVolume')
            sl = row.get('sell_lot') if row.get('sell_lot') is not None else row.get('sellVolume')
            if not (_num(bv) and _num(sv) and _num(bl) and _num(sl)):
                continue
            cur = agg.setdefault(
                code,
                {
                    'code': code,
                    'origin': _broker_origin_tag(code, row.get('broker_type')),
                    'bv': 0.0,
                    'sv': 0.0,
                    'bl': 0.0,
                    'sl': 0.0,
                },
            )
            cur['bv'] += float(bv)
            cur['sv'] += float(sv)
            cur['bl'] += float(bl)
            cur['sl'] += float(sl)

    valid_close = float(last_close) if _num(last_close) and float(last_close) > 0 else None
    out: list[dict[str, Any]] = []
    for item in agg.values():
        bv, sv, bl, sl = item['bv'], item['sv'], item['bl'], item['sl']
        gross = bv + sv
        if gross <= 0:
            continue
        nv = bv - sv
        nl = bl - sl
        avg_buy = round(bv / (bl * 100.0), 2) if bl > 0 else None
        avg_sell = round(sv / (sl * 100.0), 2) if sl > 0 else None
        net_cost = round(abs(nv) / (abs(nl) * 100.0), 2) if abs(nl) >= 1 and abs(nv) > 0 else None

        matched = min(bl, sl)
        if matched > 0 and avg_buy is not None and avg_sell is not None:
            realized = int(round(matched * 100.0 * (avg_sell - avg_buy)))
        else:
            realized = None

        floating = None
        anchor_avg = avg_buy if nl > 0 else avg_sell if nl < 0 else None
        if valid_close is not None and nl != 0 and anchor_avg is not None and anchor_avg > 0:
            floating = int(round(nl * 100.0 * (valid_close - anchor_avg)))

        if realized is not None or floating is not None:
            total_pnl = int((realized or 0) + (floating or 0))
        else:
            total_pnl = None

        ref_price = anchor_avg or net_cost
        dist_pct = (
            round(((valid_close / ref_price) - 1.0) * 100.0, 2)
            if valid_close is not None and ref_price is not None and ref_price > 0
            else None
        )
        purity = round((abs(nv) / gross) * 100.0, 1)

        out.append({
            'code': item['code'],
            'origin': item['origin'],
            'buyLot': int(round(bl)),
            'sellLot': int(round(sl)),
            'netLot': int(round(nl)),
            'netVal': int(round(nv)),
            'grossVal': int(round(gross)),
            'avgBuy': avg_buy,
            'avgSell': avg_sell,
            'netCost': net_cost,
            'realizedPnl': realized,
            'floatingPnl': floating,
            'totalPnl': total_pnl,
            'purityPct': purity,
            'distFromCostPct': dist_pct,
        })
    return out


def _summarize_pnl_window(rows: list[dict[str, Any]], dates: Sequence[str]) -> dict[str, Any]:
    with_pnl = [r for r in rows if r['totalPnl'] is not None]
    picked: dict[str, dict[str, Any]] = {}
    for r in sorted([r for r in with_pnl if r['totalPnl'] > 0], key=lambda x: -x['totalPnl'])[:5]:
        picked[r['code']] = r
    for r in sorted([r for r in with_pnl if r['totalPnl'] < 0], key=lambda x: x['totalPnl'])[:5]:
        picked[r['code']] = r
    for r in sorted(rows, key=lambda x: -x['grossVal'])[:5]:
        picked[r['code']] = r
    return {
        'sessions': len(dates),
        'startDate': dates[0] if dates else None,
        'endDate': dates[-1] if dates else None,
        'brokerCount': len(rows),
        'rows': list(picked.values()),
    }


def _build_sparse_broker_series(
    candle_dates: Sequence[str],
    broker_trades: Mapping[str, Sequence[Mapping[str, Any]]],
    legacy_rows: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Build compact sparse cumulative-ready broker netValue entries aligned to candle dates."""
    date_to_idx = {d: i for i, d in enumerate(candle_dates)}
    # Merge broker_trades (full 50-67 brokers) + legacy_rows where missing
    merged_by_date: dict[str, dict[str, tuple[float, float, str]]] = {}
    for d, rows in broker_trades.items():
        if d not in date_to_idx:
            continue
        dmap = merged_by_date.setdefault(d, {})
        for r in rows or []:
            code = r.get('broker_code')
            nv = r.get('net_value')
            nl = r.get('net_lot')
            if code and _num(nv):
                dmap[code] = (float(nv), float(nl) if _num(nl) else 0.0, _broker_origin_tag(code, r.get('broker_type')))

    for r in legacy_rows or []:
        d, code, nv = r.get('date'), r.get('brokerCode'), r.get('netValue')
        if d not in date_to_idx or not code or not _num(nv):
            continue
        dmap = merged_by_date.setdefault(d, {})
        if code not in dmap:
            dmap[code] = (float(nv), float(r.get('netVolume') or 0), _broker_origin_tag(code, None))

    if not merged_by_date:
        return {'observedIndices': [], 'brokers': []}

    # Pick Top 12 most impactful brokers across observed dates
    score_by_code: dict[str, float] = {}
    origin_by_code: dict[str, str] = {}
    for dmap in merged_by_date.values():
        for code, (nv, _, orig) in dmap.items():
            score_by_code[code] = score_by_code.get(code, 0.0) + abs(nv)
            origin_by_code[code] = orig

    top_codes = [c for c, _ in sorted(score_by_code.items(), key=lambda x: -x[1])[:12]]
    obs_dates = sorted(merged_by_date)
    obs_indices = [date_to_idx[d] for d in obs_dates]

    brokers_out: list[dict[str, Any]] = []
    for code in top_codes:
        pts: list[list[Any]] = []
        total_nv = 0.0
        for d in obs_dates:
            entry = merged_by_date[d].get(code)
            if entry is None:
                continue
            nv, _, _ = entry
            total_nv += nv
            pts.append([date_to_idx[d], int(round(nv))])
        if pts:
            brokers_out.append({
                'code': code,
                'orig': origin_by_code.get(code, 'unknown'),
                'netTotal': int(round(total_nv)),
                'pts': pts,
            })

    brokers_out.sort(key=lambda b: -b['netTotal'])
    return {'observedIndices': obs_indices, 'brokers': brokers_out}


def build_broker_pnl_and_charts(
    *,
    mcp_store: Mapping[str, Any],
    bandar_intel: Mapping[str, Any],
    conglomerates_cfg: Mapping[str, Any],
    decisions_payload: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    sources = mcp_store.get('sources') or {}
    mcp_tickers = mcp_store.get('tickers') or {}
    intel_map = {i['ticker']: i for i in (bandar_intel.get('items') or []) if i.get('ticker')}
    dec_map = {d['ticker']: d for d in ((decisions_payload or {}).get('decisions') or []) if d.get('ticker')}

    grup_by_ticker: dict[str, str] = {}
    for g in conglomerates_cfg.get('groups') or []:
        for t in g.get('tickers') or []:
            grup_by_ticker.setdefault(t, g['name'])
    aliases_map = conglomerates_cfg.get('aliases') or {}

    tickers_out: dict[str, Any] = {}
    for ticker in sorted(mcp_tickers):
        tstore = mcp_tickers[ticker] or {}
        prices = sorted((tstore.get('prices') or []), key=lambda r: r.get('date') or '')
        if not prices:
            continue

        tail_prices = prices[-66:]
        candles: list[list[Any]] = []
        candle_dates: list[str] = []
        for b in tail_prices:
            d = b.get('date')
            o, h, l, c = b.get('open'), b.get('high'), b.get('low'), b.get('close')
            if not d or not all(_num(x) and x > 0 for x in (o, h, l, c)):
                continue
            vol = int(round(b['volume'])) if _num(b.get('volume')) else 0
            tv = b.get('tradeValue') if _num(b.get('tradeValue')) else b.get('value')
            fb, fs = b.get('foreignbuy'), b.get('foreignsell')
            fnet = int(round(fb - fs)) if (_num(fb) and _num(fs)) else None
            if fnet is None or not _num(tv) or tv <= 0:
                dom = None
            else:
                ratio = fnet / float(tv)
                dom = 'N' if abs(ratio) < DOMINANCE_NEUTRAL_THRESHOLD else ('F' if ratio > 0 else 'D')
            candles.append([d, o, h, l, c, vol, fnet, dom])
            candle_dates.append(d)

        last_close = candles[-1][4] if candles else None
        div_sum = sum(float(b.get('dividend') or 0) for b in prices[-98:] if _num(b.get('dividend')) and b['dividend'] > 0)
        div_yield = round((div_sum / float(last_close)) * 100.0, 2) if div_sum > 0 and _num(last_close) and last_close > 0 else None

        intel = intel_map.get(ticker) or {}
        camp = intel.get('campaign') or {}
        owner_codes: list[str] = []
        leader = camp.get('leader') or camp.get('leaderCandidate')
        if leader and leader.get('brokerCode'):
            owner_codes.append(leader['brokerCode'])
        for b in (camp.get('topBuyers') or [])[:3]:
            if b.get('brokerCode') and b['brokerCode'] not in owner_codes:
                owner_codes.append(b['brokerCode'])

        bt_map = tstore.get('brokerTrades') or {}
        dec_cal_rows = ((dec_map.get(ticker) or {}).get('calendar') or {}).get('rows') or []
        broker_series = _build_sparse_broker_series(candle_dates, bt_map, dec_cal_rows)

        bt_dates = sorted(bt_map)
        windows_out: dict[str, Any] = {}
        if bt_dates:
            d1 = bt_dates[-1:]
            windows_out['1D'] = _summarize_pnl_window(compute_window_broker_pnl(d1, bt_map, last_close), d1)
            d5 = bt_dates[-5:]
            if len(d5) > 1:
                windows_out['5D'] = _summarize_pnl_window(compute_window_broker_pnl(d5, bt_map, last_close), d5)

        tickers_out[ticker] = {
            'meta': {
                'grup': grup_by_ticker.get(ticker),
                'grupAliases': aliases_map.get(ticker) or [],
                'divYieldPct': div_yield,
                'ownerBrokers': owner_codes,
            },
            'candles': candles,
            'brokerSeries': broker_series,
            'pnl': {
                'lastClose': last_close,
                'windows': windows_out,
            },
        }

    return {
        'schemaVersion': '1.0.0',
        'dataAsOf': sources.get('eodDate'),
        'brokerTradesDate': sources.get('brokerTradesDate'),
        'tickers': tickers_out,
    }
