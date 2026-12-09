"""Normalize archived EODMAX + Mesinsaham MCP records for decision engine. No network or imputation."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def _normalize_bar(bar: dict[str, Any]) -> dict[str, Any]:
    out = dict(bar)
    if out.get('tradeValue') is None and out.get('value') is not None:
        out['tradeValue'] = out['value']
    return out


def _origin_from_broker_type(btype: str | None) -> str:
    if btype == 'BROKER_TYPE_FOREIGN':
        return 'foreign'
    if btype == 'BROKER_TYPE_LOCAL':
        return 'domestic'
    return 'unknown'


def load_inputs(raw: Path) -> list[dict[str, Any]]:
    def read(name: str, default: Any = None) -> Any:
        p = raw / name
        if not p.is_file():
            return default
        return json.loads(p.read_text(encoding='utf-8'))

    prices = read('prices_66.json', {})
    series = read('pair_flows_66.json', {})
    calendar = read('calendar_data.json', {'dates': [], 'pairs': []})
    groups = read('ticker_daily.json', {})
    index = read('ihsg.json', {'records': []}).get('records') or []
    mcp_store = read('mcp_store.json', {})
    universe = read('lq45_universe.json', {})
    holidays = [str(h)[:10] for h in (universe.get('holidays') or []) if str(h).strip()]

    mcp_sources = mcp_store.get('sources') or {}
    mcp_tickers = mcp_store.get('tickers') or {}
    mcp_ihsg = mcp_store.get('ihsg') or []

    legacy_snapshot = (calendar.get('dates') or [None])[-1]
    mcp_eod = mcp_sources.get('eodDate')
    snapshot = max([d for d in (legacy_snapshot, mcp_eod) if d], default=None)
    if snapshot is None:
        return []

    names = {p['broker']: (p['bname'], p['origin']) for p in (calendar.get('pairs') or [])}
    origin = {'ASING': 'foreign', 'LOKAL': 'domestic'}
    by_ticker_map: dict[str, dict[tuple[str, str], dict[str, Any]]] = {}

    for pair, records in series.items():
        code, ticker = pair.split('-', 1)
        name, group = names.get(code, (None, None))
        for date, row in records.items():
            if date > snapshot:
                continue
            buy, sell, net = row.get('bv'), row.get('sv'), row.get('net')
            if buy is None or sell is None or net is None or buy - sell != net:
                raise ValueError(f'Broker flow tidak rekonsiliasi: {pair}/{date}')
            bl, sl = row.get('bl'), row.get('sl')
            by_ticker_map.setdefault(ticker, {})[(date, code)] = dict(
                ticker=ticker,
                date=date,
                brokerCode=code,
                brokerName=name,
                brokerOrigin=origin.get(group, 'unknown'),
                buyValue=buy,
                sellValue=sell,
                netValue=net,
                buyVolume=bl,
                sellVolume=sl,
                netVolume=None if bl is None or sl is None else bl - sl,
                buyAvgPrice=row.get('ba'),
                sellAvgPrice=row.get('sa'),
                isNetBuy=net > 0,
                isNetSell=net < 0,
            )

    bars_by_ticker: dict[str, dict[str, dict[str, Any]]] = {
        t: {b['date']: _normalize_bar(b) for b in bars if b.get('date') and b['date'] <= snapshot}
        for t, bars in prices.items()
    }
    foreign_by_ticker: dict[str, dict[str, float | None]] = {
        t: {d: r.get('foreignNetValue') for d, r in rows.items() if d <= snapshot}
        for t, rows in groups.items()
    }

    # Merge Mesinsaham MCP prices, daily foreign net (foreignbuy - foreignsell), and top broker trades
    for ticker, tstore in mcp_tickers.items():
        t_bars = bars_by_ticker.setdefault(ticker, {})
        t_foreign = foreign_by_ticker.setdefault(ticker, {})
        for b in tstore.get('prices') or []:
            d = b.get('date')
            if not d or d > snapshot:
                continue
            if d not in t_bars:
                t_bars[d] = _normalize_bar(b)
            fb, fs = b.get('foreignbuy'), b.get('foreignsell')
            if d not in t_foreign and isinstance(fb, (int, float)) and isinstance(fs, (int, float)):
                t_foreign[d] = fb - fs

        t_flows = by_ticker_map.setdefault(ticker, {})
        has_legacy_pairs = ticker in prices
        for d, rows in (tstore.get('brokerTrades') or {}).items():
            if not d or d > snapshot or not isinstance(rows, list):
                continue
            # Preserve pair_flows_66 exact rows when present; append top net movers for newly tracked dates or new LQ45 tickers
            keep_rows = sorted(
                rows,
                key=lambda r: abs(r.get('net_value') or 0),
                reverse=True,
            )[: (8 if has_legacy_pairs else 12)]
            for r in keep_rows:
                code = r.get('broker_code')
                if not code or (d, code) in t_flows:
                    continue
                buy = r.get('buy_value')
                sell = r.get('sell_value')
                net = r.get('net_value')
                if buy is None or sell is None or net is None or abs((buy - sell) - net) > 1:
                    continue
                bl, sl, nl = r.get('buy_lot'), r.get('sell_lot'), r.get('net_lot')
                t_flows[(d, code)] = dict(
                    ticker=ticker,
                    date=d,
                    brokerCode=code,
                    brokerName=names.get(code, (None, None))[0],
                    brokerOrigin=_origin_from_broker_type(r.get('broker_type')),
                    buyValue=buy,
                    sellValue=sell,
                    netValue=net,
                    buyVolume=bl,
                    sellVolume=sl,
                    netVolume=nl if nl is not None else (None if bl is None or sl is None else bl - sl),
                    buyAvgPrice=r.get('buy_avg'),
                    sellAvgPrice=r.get('sell_avg'),
                    isNetBuy=net > 0,
                    isNetSell=net < 0,
                )

    ihsg_map: dict[str, float | None] = {r['date']: r.get('close') for r in index if r.get('date') and r['date'] <= snapshot}
    for r in mcp_ihsg:
        d = r.get('date')
        if d and d <= snapshot and d not in ihsg_map:
            ihsg_map[d] = r.get('close')

    sessions = sorted({d for bars_map in bars_by_ticker.values() for d in bars_map if d <= snapshot})
    out: list[dict[str, Any]] = []
    for ticker in sorted(bars_by_ticker):
        bmap = bars_by_ticker[ticker]
        if not bmap:
            continue
        ordered_bars = [bmap[d] for d in sorted(bmap)]
        ordered_flows = sorted(by_ticker_map.get(ticker, {}).values(), key=lambda r: (r['date'], r['brokerCode']))
        out.append(
            dict(
                ticker=ticker,
                bars=ordered_bars,
                flows=ordered_flows,
                sessions=sessions,
                as_of=snapshot,
                foreign=foreign_by_ticker.get(ticker, {}),
                ihsg=ihsg_map,
                holidays=holidays,
            )
        )
    return out
