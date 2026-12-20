"""Deterministic Layer 2 & Smart Money Early Sensing evaluator (Python stdlib only)."""
from __future__ import annotations

from collections import defaultdict
from math import isfinite
from typing import Any

FINANCE_FIN_TICKERS = {
    'BBCA', 'BBNI', 'BBRI', 'BBTN', 'BMRI', 'BRIS', 'BNGA', 'BDMN', 'NISP', 'MEGA',
    'BTPS', 'PNBN', 'BBKP', 'BNLI', 'ARTO', 'BBYB', 'AGRO', 'SRTG', 'ADMF', 'BFIN',
}


def _num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and isfinite(val)


def altman_zone(altman_z: float | None, is_finance: bool = False) -> tuple[str | None, str | None]:
    """Classify Altman Z-Score zone while keeping bank/finance issuers excluded explicitly."""
    if is_finance:
        return None, 'Sektor finansial/bank dikecualikan dari Altman Z-Score karena struktur liabilitas berbeda.'
    if not _num(altman_z):
        return None, 'Altman Z-Score belum tersedia pada snapshot fundamental.'
    if altman_z > 2.99:
        return 'aman', None
    if altman_z >= 1.81:
        return 'abu-abu', None
    return 'rawan', None


def _clip(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _summarize_trades(latest_trades: list[dict[str, Any]] | None) -> dict[str, Any]:
    rows = latest_trades or []
    buyers = sorted([r for r in rows if (_num(r.get('net_value')) and r['net_value'] > 0)], key=lambda x: x['net_value'], reverse=True)
    sellers = sorted([r for r in rows if (_num(r.get('net_value')) and r['net_value'] < 0)], key=lambda x: x['net_value'])
    top3_buy_net = sum(r['net_value'] for r in buyers[:3])
    top3_sell_net = sum(abs(r['net_value']) for r in sellers[:3])
    foreign_net = sum(
        r['net_value'] for r in rows
        if r.get('broker_type') == 'BROKER_TYPE_FOREIGN' and _num(r.get('net_value'))
    )
    return {
        'topBuyers': [
            {
                'brokerCode': r.get('broker_code'),
                'brokerType': r.get('broker_type'),
                'netValue': r.get('net_value'),
                'netLot': r.get('net_lot'),
                'buyAvg': r.get('buy_avg'),
            }
            for r in buyers[:5]
        ],
        'topSellers': [
            {
                'brokerCode': r.get('broker_code'),
                'brokerType': r.get('broker_type'),
                'netValue': r.get('net_value'),
                'netLot': r.get('net_lot'),
                'sellAvg': r.get('sell_avg'),
            }
            for r in sellers[:5]
        ],
        'top3BuyNet': top3_buy_net,
        'top3SellNet': top3_sell_net,
        'brokerForeignNet': foreign_net,
        'rowCount': len(rows),
    }


def compute_sensing_score(
    *,
    ticker: str,
    decision_row: dict[str, Any] | None,
    flow_sessions: int,
    latest_trades: list[dict[str, Any]] | None,
    daily_bar: dict[str, Any] | None,
    prev_close: float | None,
    orderbook: dict[str, Any] | None,
    tick_scan: dict[str, dict[str, Any]] | None,
    fundamentals: dict[str, Any] | None,
    cash_flow: dict[str, Any] | None,
    is_finance: bool = False,
) -> dict[str, Any]:
    """Compute Smart Money Early Accumulation Sensing (Layer 2) purely in Python."""
    warnings: list[str] = []
    reasons: list[str] = []
    bootstrapping = flow_sessions < 10
    if bootstrapping:
        warnings.append(f'Bootstrap histori flow {flow_sessions}/10 sesi; Decision Engine v1 belum lengkap.')

    close = daily_bar.get('close') if daily_bar and _num(daily_bar.get('close')) else None
    value_1d = daily_bar.get('value') if daily_bar and _num(daily_bar.get('value')) else None
    if not _num(value_1d) and orderbook and _num(orderbook.get('value')):
        value_1d = orderbook['value']
    if close is None and orderbook and _num(orderbook.get('last')):
        close = orderbook['last']

    change_pct = None
    if close is not None and _num(prev_close) and prev_close > 0:
        change_pct = round((close / prev_close - 1.0) * 100.0, 2)
    elif orderbook and _num(orderbook.get('change_pct')):
        change_pct = round(float(orderbook['change_pct']), 2)

    fb = daily_bar.get('foreignbuy') if daily_bar else None
    fs = daily_bar.get('foreignsell') if daily_bar else None
    foreign_net_1d = (fb - fs) if (_num(fb) and _num(fs)) else (orderbook.get('fnet') if orderbook and _num(orderbook.get('fnet')) else None)

    trades_summary = _summarize_trades(latest_trades)

    # Component 1: Flow & Broker Concentration (max 35)
    flow_pts: float | None = None
    flow_max = 35.0
    l1_flow = (decision_row or {}).get('flow')
    if not bootstrapping and decision_row is not None:
        base_map = {'strong': 24.0, 'acc': 20.0, 'mixed': 10.0, 'noise': 8.0, 'distribution': 0.0}
        pts = base_map.get(l1_flow, 8.0)
        if _num(foreign_net_1d) and _num(value_1d) and value_1d > 0:
            fratio = foreign_net_1d / value_1d
            if fratio >= 0.08:
                pts += 7.0
            elif fratio > 0:
                pts += 4.0
            elif fratio <= -0.08:
                pts -= 6.0
        if trades_summary['rowCount'] > 0 and _num(value_1d) and value_1d > 0:
            net_dom = (trades_summary['top3BuyNet'] - trades_summary['top3SellNet']) / value_1d
            pts += _clip(net_dom * 25.0, -4.0, 4.0)
        flow_pts = round(_clip(pts, 0.0, flow_max), 1)
        reasons.append(f'Flow v1 {l1_flow or "unknown"} (sesi={flow_sessions}).')
    elif trades_summary['rowCount'] > 0 or _num(foreign_net_1d):
        pts = 14.0
        if trades_summary['rowCount'] > 0 and _num(value_1d) and value_1d > 0:
            dom = (trades_summary['top3BuyNet'] - trades_summary['top3SellNet']) / value_1d
            pts += _clip(dom * 35.0, -10.0, 12.0)
            if trades_summary['topBuyers']:
                top_b = trades_summary['topBuyers'][0]
                reasons.append(f"Top buyer EOD: {top_b['brokerCode']} (+Rp {top_b['netValue'] / 1e9:.1f} M).")
        if _num(foreign_net_1d) and _num(value_1d) and value_1d > 0:
            pts += _clip((foreign_net_1d / value_1d) * 35.0, -10.0, 11.0)
        flow_pts = round(_clip(pts, 0.0, flow_max), 1)

    # Component 2: Tick Foreign & Smart Money Scan (max 30)
    tick_pts: float | None = None
    tick_max = 30.0
    asing_tick = (tick_scan or {}).get('asing')
    lokal_tick = (tick_scan or {}).get('lokal')
    if asing_tick or lokal_tick:
        pts = 12.0
        if asing_tick and _num(asing_tick.get('net_pct_nilai')):
            pct = float(asing_tick['net_pct_nilai'])
            pts += _clip(pct * 0.85, -12.0, 16.0)
            reasons.append(f"Tick asing net {pct:+.1f}% dari nilai (Rp {asing_tick.get('net_rp', 0) / 1e9:+.1f} M).")
        elif asing_tick and _num(asing_tick.get('net_rp')):
            pts += 6.0 if asing_tick['net_rp'] > 0 else -6.0
        if lokal_tick and _num(lokal_tick.get('net_pct_nilai')) and not asing_tick:
            pts += _clip(float(lokal_tick['net_pct_nilai']) * 0.4, -4.0, 6.0)
        tick_pts = round(_clip(pts, 0.0, tick_max), 1)
    else:
        warnings.append('Tick flow scan tidak tersedia (di luar 150 emiten likuid / belum ter-cover).')

    # Component 3: Order Book Microstructure (max 20)
    ob_pts: float | None = None
    ob_max = 20.0
    if orderbook and (_num(orderbook.get('obi5')) or _num(orderbook.get('obi10'))):
        obi5 = float(orderbook.get('obi5') or 0.0)
        obi10 = float(orderbook.get('obi10') or 0.0)
        micro_bps = float(orderbook.get('micro_bps') or 0.0)
        spread_bps = orderbook.get('spread_bps')
        impact_100m = orderbook.get('impact_buy_100m')
        pts = 8.0 + _clip(obi5 * 7.0 + obi10 * 3.0, -8.0, 8.0) + _clip(micro_bps * 0.12, -3.0, 3.0)
        if _num(spread_bps) and spread_bps <= 55:
            pts += 1.0
        if _num(impact_100m) and impact_100m > 80:
            pts -= 2.0
            warnings.append(f'Market impact beli Rp 100 jt cukup lebar ({impact_100m:.1f} bps).')
        ob_pts = round(_clip(pts, 0.0, ob_max), 1)
        reasons.append(f'Order book OBI5={obi5:+.2f}, spread={spread_bps if _num(spread_bps) else "-"} bps.')
    else:
        warnings.append('Order book EOD tidak tersedia untuk emiten ini.')

    # Component 4: Fundamental & Balance Sheet Health (max 15)
    health_pts: float | None = None
    health_max = 15.0
    alt_val = fundamentals.get('altman_z') if fundamentals else None
    zona, alt_warn = altman_zone(alt_val, is_finance=is_finance)
    if alt_warn:
        warnings.append(alt_warn)
    if fundamentals:
        pts = 6.0
        if zona == 'aman':
            pts += 4.0
        elif zona == 'abu-abu':
            pts += 1.5
        elif zona == 'rawan':
            pts -= 4.0
            warnings.append(f'Altman Z-Score rawan ({alt_val:.2f} < 1.81).')
        roe = fundamentals.get('roe')
        if _num(roe) and roe >= 10:
            pts += 2.5
        elif _num(roe) and roe < 0:
            pts -= 2.0
        fcf = (cash_flow or {}).get('fcf_ttm')
        if _num(fcf) and fcf > 0:
            pts += 2.5
        health_pts = round(_clip(pts, 0.0, health_max), 1)
    else:
        warnings.append('Ringkasan fundamental neraca belum diambil.')

    parts = [
        (flow_pts, flow_max),
        (tick_pts, tick_max),
        (ob_pts, ob_max),
        (health_pts, health_max),
    ]
    available = [(p, m) for p, m in parts if p is not None]
    if flow_pts is None and tick_pts is None and ob_pts is None:
        total_score = None
        sensing_tag = 'INSUFFICIENT_DATA'
    else:
        raw_sum = sum(p for p, _ in available)
        raw_max = sum(m for _, m in available)
        total_score = int(round((raw_sum / raw_max) * 100.0)) if raw_max > 0 else None
        dist_signal = (
            l1_flow == 'distribution'
            or (asing_tick and _num(asing_tick.get('net_pct_nilai')) and asing_tick['net_pct_nilai'] <= -6.0)
            or (orderbook and _num(orderbook.get('obi5')) and orderbook['obi5'] <= -0.35)
        )
        if total_score is None:
            sensing_tag = 'INSUFFICIENT_DATA'
        elif dist_signal and total_score <= 42:
            sensing_tag = 'DISTRIBUTION_ALERT'
        elif total_score >= 65 and not (l1_flow == 'distribution'):
            sensing_tag = 'STRONG_EARLY_ACC'
        elif total_score >= 48:
            sensing_tag = 'WATCH_SMART_MONEY'
        else:
            sensing_tag = 'NEUTRAL'

    ob_out = None
    if orderbook:
        ob_out = {
            'tradeDate': orderbook.get('trade_date'),
            'slot': orderbook.get('slot'),
            'obi1': orderbook.get('obi1'),
            'obi3': orderbook.get('obi3'),
            'obi5': orderbook.get('obi5'),
            'obi10': orderbook.get('obi10'),
            'spreadTicks': orderbook.get('spread_ticks'),
            'spreadBps': orderbook.get('spread_bps'),
            'microBps': orderbook.get('micro_bps'),
            'bidWallPrice': orderbook.get('bid_wall_p'),
            'bidWallVol': orderbook.get('bid_wall_v'),
            'offWallPrice': orderbook.get('off_wall_p'),
            'offWallVol': orderbook.get('off_wall_v'),
            'impactBuy100m': orderbook.get('impact_buy_100m'),
            'impactSell100m': orderbook.get('impact_sell_100m'),
            'impactBuy1b': orderbook.get('impact_buy_1b'),
            'impactSell1b': orderbook.get('impact_sell_1b'),
            'bidLevels': orderbook.get('bid') if isinstance(orderbook.get('bid'), list) else None,
            'offerLevels': orderbook.get('offer') if isinstance(orderbook.get('offer'), list) else None,
        }

    fund_out = None
    if fundamentals or cash_flow:
        f = fundamentals or {}
        cf = cash_flow or {}
        fund_out = {
            'fetchedAt': f.get('fetched_at'),
            'cashFlowDate': cf.get('snap_date'),
            'perTtm': f.get('per_ttm'),
            'pbv': f.get('pbv'),
            'roe': f.get('roe'),
            'der': f.get('der'),
            'currentRatio': f.get('current_ratio'),
            'altmanZ': f.get('altman_z'),
            'altmanZona': zona,
            'piotroski': f.get('piotroski'),
            'dividendYield': f.get('dividend_yield'),
            'cash': cf.get('cash'),
            'netDebt': cf.get('net_debt'),
            'fcfTtm': cf.get('fcf_ttm'),
            'cfoTtm': cf.get('cfo_ttm'),
            'totalLiabilities': cf.get('total_liabilities'),
        }

    tick_out = None
    if asing_tick or lokal_tick:
        tick_out = {
            'foreignNetRp': asing_tick.get('net_rp') if asing_tick else None,
            'foreignNetPct': asing_tick.get('net_pct_nilai') if asing_tick else None,
            'localNetRp': lokal_tick.get('net_rp') if lokal_tick else None,
            'localNetPct': lokal_tick.get('net_pct_nilai') if lokal_tick else None,
            'totalValueRp': (asing_tick or lokal_tick or {}).get('nilai_total_rp'),
        }

    return {
        'ticker': ticker,
        'close': close,
        'changePct': change_pct,
        'tradeValue': value_1d,
        'foreignNet1d': foreign_net_1d,
        'sensingScore': total_score,
        'sensingTag': sensing_tag,
        'sensingBreakdown': {
            'flowScore': flow_pts,
            'tickScore': tick_pts,
            'orderbookScore': ob_pts,
            'healthScore': health_pts,
        },
        'sensingReasons': reasons,
        'bootstrapStatus': {
            'isBootstrapping': bootstrapping,
            'observedFlowSessions': flow_sessions,
            'requiredFlowSessions': 10,
            'priceSessions': 1 if daily_bar else 0,
        },
        'orderBook': ob_out,
        'tickFlow': tick_out,
        'fundamentals': fund_out,
        'topBrokersToday': trades_summary,
        'warnings': warnings,
    }


def evaluate_radar_universe(
    *,
    universe: dict[str, Any],
    mcp_store: dict[str, Any],
    decisions_payload: dict[str, Any],
    generated_at: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build validated radar.json and layer2.json snapshots from MCP store + decisions."""
    lq45_set = set(universe.get('lq45') or [])
    core_set = set(universe.get('core15') or [])
    sources = dict(mcp_store.get('sources') or {})
    sources.setdefault('lq45Period', universe.get('period'))

    decisions_map = {d['ticker']: d for d in (decisions_payload.get('decisions') or []) if isinstance(d, dict) and d.get('ticker')}
    scans = mcp_store.get('scans') or {}
    ob_by_sym = {r['symbol']: r for r in (scans.get('orderbook') or []) if isinstance(r, dict) and r.get('symbol')}

    tick_by_sym: dict[str, dict[str, Any]] = defaultdict(dict)
    for r in (scans.get('tickAsingBuy') or []) + (scans.get('tickAsingSell') or []):
        if isinstance(r, dict) and r.get('symbol'):
            tick_by_sym[r['symbol']]['asing'] = r
    for r in scans.get('tickLokalBuy') or []:
        if isinstance(r, dict) and r.get('symbol'):
            tick_by_sym[r['symbol']]['lokal'] = r

    # Include dynamic non-LQ45 top movers from tick asing + orderbook OBI5
    dynamic_candidates: list[str] = []
    for r in sorted(scans.get('tickAsingBuy') or [], key=lambda x: x.get('net_rp') or 0, reverse=True):
        sym = r.get('symbol')
        if sym and sym not in lq45_set and sym not in core_set and sym not in dynamic_candidates:
            dynamic_candidates.append(sym)
        if len(dynamic_candidates) >= 12:
            break
    for r in sorted(scans.get('orderbook') or [], key=lambda x: x.get('obi5') or -9, reverse=True):
        sym = r.get('symbol')
        if sym and sym not in lq45_set and sym not in core_set and sym not in dynamic_candidates and (r.get('value') or 0) >= 15e9:
            dynamic_candidates.append(sym)
        if len(dynamic_candidates) >= 20:
            break

    all_tickers = sorted(lq45_set | core_set | set(dynamic_candidates))
    tickers_store = mcp_store.get('tickers') or {}
    eod_date = sources.get('eodDate') or decisions_payload.get('dataAsOf')

    candidates: list[dict[str, Any]] = []
    by_ticker: dict[str, Any] = {}
    broker_agg: dict[str, dict[str, Any]] = {}

    for ticker in all_tickers:
        tstore = tickers_store.get(ticker) or {}
        drow = decisions_map.get(ticker)
        prices = sorted((tstore.get('prices') or []), key=lambda b: b.get('date', ''))
        latest_bar = prices[-1] if prices else None
        prev_close = prices[-2]['close'] if len(prices) >= 2 and _num(prices[-2].get('close')) else None
        if latest_bar is None and drow and drow.get('fact', {}).get('lastClose') is not None:
            latest_bar = {'date': drow.get('data_as_of'), 'close': drow['fact']['lastClose'], 'value': drow.get('risk', {}).get('medianTradeValue20')}

        trades_map = tstore.get('brokerTrades') or {}
        latest_trade_date = eod_date if eod_date in trades_map else (max(trades_map) if trades_map else None)
        latest_trades = trades_map.get(latest_trade_date) if latest_trade_date else None

        row_dates = {r.get('date') for r in ((drow or {}).get('calendar', {}).get('rows') or []) if isinstance(r, dict) and r.get('date')}
        flow_sessions = max(len(trades_map), len(row_dates))
        if drow and drow.get('data_quality_status') in ('ok', 'partial'):
            flow_sessions = max(flow_sessions, min(drow.get('number_of_sessions') or 0, 21))

        orderbook = tstore.get('orderbook') or ob_by_sym.get(ticker)
        cash_list = tstore.get('cashFlow') or []
        cash_latest = cash_list[0] if isinstance(cash_list, list) and cash_list else None
        dividends = tstore.get('dividends') or []

        is_finance = ticker in FINANCE_FIN_TICKERS or ticker.startswith('IDXFIN')
        sensing = compute_sensing_score(
            ticker=ticker,
            decision_row=drow,
            flow_sessions=flow_sessions,
            latest_trades=latest_trades,
            daily_bar=latest_bar,
            prev_close=prev_close,
            orderbook=orderbook,
            tick_scan=tick_by_sym.get(ticker),
            fundamentals=tstore.get('fundamentals'),
            cash_flow=cash_latest,
            is_finance=is_finance,
        )
        sensing['bootstrapStatus']['priceSessions'] = len(prices) or (drow.get('number_of_sessions', 0) if drow else 0)
        tail5_bars = prices[-5:]
        f5_diffs = [
            float(b['foreignbuy']) - float(b['foreignsell'])
            for b in tail5_bars
            if _num(b.get('foreignbuy')) and _num(b.get('foreignsell'))
        ]
        sensing['foreignNet5d'] = sum(f5_diffs) if len(tail5_bars) == 5 and len(f5_diffs) == 5 else None
        sensing['inLq45'] = ticker in lq45_set
        sensing['inCore15'] = ticker in core_set
        sensing['isRadarDynamic'] = ticker not in lq45_set and ticker not in core_set
        sensing['rating'] = drow.get('rating') if drow else None
        sensing['decision'] = drow.get('decision') if drow else None
        sensing['dataQualityStatus'] = drow.get('data_quality_status') if drow else ('insufficient' if flow_sessions < 10 else 'partial')
        sensing['flowV1'] = drow.get('flow') if drow else None
        sensing['phaseV1'] = drow.get('phase') if drow else None
        sensing['tradeDate'] = (latest_bar or {}).get('date') or eod_date
        sensing['dividends'] = dividends[:3] if isinstance(dividends, list) else []
        candidates.append(sensing)

        by_ticker[ticker] = {
            'ticker': ticker,
            'sources': sources,
            'bootstrapStatus': sensing['bootstrapStatus'],
            'orderBook': sensing['orderBook'],
            'tickFlow': sensing['tickFlow'],
            'fundamentals': sensing['fundamentals'],
            'dividends': sensing['dividends'],
            'topBrokersToday': sensing['topBrokersToday'],
            'sensing': {
                'sensingScore': sensing['sensingScore'],
                'sensingTag': sensing['sensingTag'],
                'sensingBreakdown': sensing['sensingBreakdown'],
                'sensingReasons': sensing['sensingReasons'],
            },
            'warnings': sensing['warnings'],
        }

        for row in latest_trades or []:
            bcode = row.get('broker_code')
            nv = row.get('net_value')
            if not bcode or not _num(nv):
                continue
            entry = broker_agg.setdefault(
                bcode,
                {
                    'brokerCode': bcode,
                    'brokerType': row.get('broker_type'),
                    'netValueTotal': 0.0,
                    'netBuyTickers': [],
                    'netSellTickers': [],
                },
            )
            entry['netValueTotal'] += nv
            if nv > 0:
                entry['netBuyTickers'].append({'ticker': ticker, 'netValue': nv})
            elif nv < 0:
                entry['netSellTickers'].append({'ticker': ticker, 'netValue': nv})

    candidates.sort(
        key=lambda x: (
            x['sensingScore'] is not None,
            x['sensingScore'] if x['sensingScore'] is not None else -1,
            bool(x['inLq45']),
            x.get('tradeValue') or 0,
        ),
        reverse=True,
    )

    dominant_brokers = sorted(broker_agg.values(), key=lambda x: abs(x['netValueTotal']), reverse=True)[:15]
    for item in dominant_brokers:
        item['netBuyTickers'] = sorted(item['netBuyTickers'], key=lambda x: x['netValue'], reverse=True)[:4]
        item['netSellTickers'] = sorted(item['netSellTickers'], key=lambda x: x['netValue'])[:4]

    summary = {
        'totalTracked': len(candidates),
        'lq45Count': sum(1 for c in candidates if c['inLq45']),
        'radarDynamicCount': sum(1 for c in candidates if c['isRadarDynamic']),
        'fullOrPartialCount': sum(1 for c in candidates if not c['bootstrapStatus']['isBootstrapping']),
        'bootstrappingCount': sum(1 for c in candidates if c['bootstrapStatus']['isBootstrapping']),
        'strongEarlyAccCount': sum(1 for c in candidates if c['sensingTag'] == 'STRONG_EARLY_ACC'),
        'watchSmartMoneyCount': sum(1 for c in candidates if c['sensingTag'] == 'WATCH_SMART_MONEY'),
        'distributionAlertCount': sum(1 for c in candidates if c['sensingTag'] == 'DISTRIBUTION_ALERT'),
    }

    radar_payload = {
        'schemaVersion': '1.0.0',
        'generatedAt': generated_at,
        'dataAsOf': eod_date,
        'sources': sources,
        'quota': mcp_store.get('quota') or {},
        'guardrail': 'Broker code adalah metadata perantara, bukan beneficial owner; Skor Sensing adalah filter awal, bukan rekomendasi BUY otomatis.',
        'universeSummary': summary,
        'candidates': candidates,
        'dominantBrokers': dominant_brokers,
        'brokerScans': scans.get('brokerScans') or {},
        'marketPulse': {
            'topForeignTickBuy': (scans.get('tickAsingBuy') or [])[:10],
            'topForeignTickSell': (scans.get('tickAsingSell') or [])[:10],
            'topObiOrderbook': sorted(
                scans.get('orderbook') or [],
                key=lambda x: x.get('obi5') or -9,
                reverse=True,
            )[:10],
        },
    }
    layer2_payload = {
        'schemaVersion': '1.0.0',
        'generatedAt': generated_at,
        'dataAsOf': eod_date,
        'sources': sources,
        'byTicker': by_ticker,
    }
    return radar_payload, layer2_payload
