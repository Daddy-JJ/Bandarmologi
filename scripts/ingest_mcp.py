"""Incremental, quota-safe Mesinsaham MCP data ingester for LQ45 + Radar Smart Money."""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import time
from typing import Any

from mcp_client import McpClient, load_local_env

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / 'data' / 'raw'
STORE_PATH = RAW_DIR / 'mcp_store.json'
UNIVERSE_PATH = RAW_DIR / 'lq45_universe.json'


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    tmp.replace(path)


def _fresh_within_days(iso_str: str | None, days: int, now_dt: datetime) -> bool:
    if not iso_str:
        return False
    try:
        dt = datetime.fromisoformat(iso_str.replace('Z', '+00:00'))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone(timedelta(hours=7)))
        return (now_dt - dt) < timedelta(days=days)
    except ValueError:
        return False


def _pick_complete_tick_date(tick_cov: dict[str, Any]) -> str | None:
    rows = tick_cov.get('tick_harian') or []
    full = [r.get('tanggal') for r in rows if (r.get('selesai') or 0) >= 100 and r.get('tanggal')]
    if full:
        return max(full)
    any_rows = [r.get('tanggal') for r in rows if (r.get('selesai') or 0) > 0 and r.get('tanggal')]
    return max(any_rows, default=None)


def _pick_eod_orderbook_date(tick_cov: dict[str, Any]) -> str | None:
    sapuan = (tick_cov.get('order_book') or {}).get('sapuan') or []
    eod = [r.get('tanggal') for r in sapuan if r.get('slot') == 'EOD' and r.get('status') == 'selesai' and r.get('tanggal')]
    if eod:
        return max(eod)
    snap = (tick_cov.get('order_book') or {}).get('snapshot') or {}
    return snap.get('sampai')


def _pick_am_orderbook_date(tick_cov: dict[str, Any]) -> str | None:
    sapuan = (tick_cov.get('order_book') or {}).get('sapuan') or []
    am = [r.get('tanggal') for r in sapuan if r.get('slot') == 'AM' and r.get('status') == 'selesai' and r.get('tanggal')]
    return max(am, default=None)


def _merge_prices(existing: list[dict[str, Any]], incoming: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_date = {b['date']: dict(b) for b in existing if isinstance(b, dict) and b.get('date')}
    for bar in incoming:
        d = bar.get('date')
        if not d:
            continue
        merged = dict(bar)
        if merged.get('tradeValue') is None and merged.get('value') is not None:
            merged['tradeValue'] = merged['value']
        by_date[d] = merged
    return [by_date[d] for d in sorted(by_date)[-120:]]


def _sync_ticker_prices(ticker: str, tentry: dict[str, Any], eod_date: str | None, can_call, safe_call) -> int:
    if not can_call():
        return 0
    existing_prices = tentry.get('prices') or []
    if not existing_prices or max((b.get('date', '') for b in existing_prices), default='') < (eod_date or ''):
        p_res = safe_call('get_daily_prices', {'symbol': ticker, 'limit': 95})
        if p_res and isinstance(p_res.get('data'), list):
            tentry['prices'] = _merge_prices(existing_prices, p_res['data'])
            return 1
    return 0


def _sync_ticker_trades(
    ticker: str,
    tentry: dict[str, Any],
    broker_trades_until: str | None,
    legacy_flow_dates: dict[str, set[str]],
    can_call,
    safe_call,
) -> int:
    if not can_call() or not broker_trades_until:
        return 0
    if broker_trades_until in legacy_flow_dates.get(ticker, set()):
        return 0
    trades_map = tentry.setdefault('brokerTrades', {})
    if broker_trades_until not in trades_map or _trades_appear_truncated(trades_map.get(broker_trades_until)):
        tr_res = safe_call('get_broker_trades', {'symbol': ticker, 'date': broker_trades_until, 'limit': 200})
        if tr_res and isinstance(tr_res.get('data'), list):
            trades_map[broker_trades_until] = tr_res['data']
            return 1
    return 0


def _trades_appear_truncated(rows: Any) -> bool:
    """Detect legacy limit=40 net_value DESC dumps missing the sell side."""
    if not isinstance(rows, list) or not rows:
        return False
    if len(rows) <= 40:
        pos = sum(float(r['net_value']) for r in rows if isinstance(r, dict) and isinstance(r.get('net_value'), (int, float)) and r['net_value'] > 0)
        neg = sum(abs(float(r['net_value'])) for r in rows if isinstance(r, dict) and isinstance(r.get('net_value'), (int, float)) and r['net_value'] < 0)
        if pos + neg > 0 and abs(pos - neg) / (pos + neg) > 0.65:
            return True
    return False


def _sync_ticker_orderbook(ticker: str, tentry: dict[str, Any], ob_eod_date: str | None, can_call, safe_call) -> int:
    if not can_call() or not ob_eod_date:
        return 0
    if (tentry.get('orderbook') or {}).get('trade_date') != ob_eod_date or not tentry.get('orderbook', {}).get('bid'):
        ob_res = safe_call('get_orderbook', {'symbol': ticker, 'date': ob_eod_date, 'slot': 'EOD'})
        if ob_res and isinstance(ob_res.get('data'), dict) and ob_res['data'].get('ada'):
            tentry['orderbook'] = ob_res['data']
            return 1
    return 0


def _sync_ticker_fundamentals(ticker: str, tentry: dict[str, Any], now_dt: datetime, now_iso: str, can_call, safe_call) -> int:
    if not can_call() or _fresh_within_days(tentry.get('fundamentalsSyncedAt'), 7, now_dt):
        return 0
    f_res = safe_call('get_fundamentals', {'symbol': ticker})
    if f_res and isinstance(f_res.get('data'), dict):
        tentry['fundamentals'] = f_res['data']
        tentry['fundamentalsSyncedAt'] = now_iso
    cf_res = safe_call('get_cash_flow', {'symbol': ticker, 'limit': 1})
    if cf_res and isinstance(cf_res.get('data'), list):
        tentry['cashFlow'] = cf_res['data']
    div_res = safe_call('get_dividend_history', {'symbol': ticker, 'limit': 5})
    if div_res and isinstance(div_res.get('data'), list):
        tentry['dividends'] = div_res['data']
    return 1 if (f_res or cf_res or div_res) else 0


def hydrate_universe(
    *,
    universe: dict[str, Any],
    store: dict[str, Any],
    legacy_prices: dict[str, Any],
    legacy_flow_dates: dict[str, set[str]],
    eod_date: str | None,
    broker_trades_until: str | None,
    ob_eod_date: str | None,
    now_dt: datetime,
    now_iso: str,
    hydrate_tickers: int,
    can_call,
    safe_call,
) -> int:
    """Hydrate Core15 depth-first (prices, trades, orderbook) before widening into remaining LQ45."""
    hydrated = 0
    tickers_store = store.setdefault('tickers', {})
    lq45 = list(universe.get('lq45') or [])
    core15 = list(universe.get('core15') or [])
    core_set = set(core15)
    ordered_universe = core15 + [t for t in lq45 if t not in core_set]
    work_universe = ordered_universe[:hydrate_tickers]
    core_work = [t for t in work_universe if t in core_set]
    rest_work = [t for t in work_universe if t not in core_set]

    for ticker in core_work:
        tentry = tickers_store.setdefault(ticker, {})
        if not tentry.get('prices') and ticker in legacy_prices:
            tentry['prices'] = _merge_prices([], legacy_prices[ticker])

    # Tier 1: complete Core15 daily price, brokerTrades, and EOD orderbook first so top watchlist never starves
    for ticker in core_work:
        if not can_call():
            return hydrated
        tentry = tickers_store.setdefault(ticker, {})
        hydrated += _sync_ticker_prices(ticker, tentry, eod_date, can_call, safe_call)
        hydrated += _sync_ticker_trades(ticker, tentry, broker_trades_until, legacy_flow_dates, can_call, safe_call)
        hydrated += _sync_ticker_orderbook(ticker, tentry, ob_eod_date, can_call, safe_call)

    # Tier 1b: catch up any missed recent Core15 brokerTrades sessions (e.g. after 2+ day gap)
    recent_core_dates = [
        r['date']
        for r in (store.get('ihsg') or [])
        if r.get('date') and broker_trades_until and r['date'] < broker_trades_until
    ][-4:]
    for d in reversed(recent_core_dates):
        for ticker in core_work:
            if not can_call():
                return hydrated
            hydrated += _sync_ticker_trades(ticker, tickers_store.setdefault(ticker, {}), d, legacy_flow_dates, can_call, safe_call)

    # Tier 2: ensure remaining LQ45 tickers get daily prices (1 call/ticker) before 3-call weekly fundamentals
    for ticker in rest_work:
        if not can_call():
            return hydrated
        hydrated += _sync_ticker_prices(ticker, tickers_store.setdefault(ticker, {}), eod_date, can_call, safe_call)

    # Tier 3: Core15 fundamentals (7-day TTL), then remaining LQ45 trades, fundamentals, and orderbook
    for ticker in core_work:
        if not can_call():
            return hydrated
        hydrated += _sync_ticker_fundamentals(ticker, tickers_store.setdefault(ticker, {}), now_dt, now_iso, can_call, safe_call)

    for ticker in rest_work:
        if not can_call():
            return hydrated
        hydrated += _sync_ticker_trades(ticker, tickers_store.setdefault(ticker, {}), broker_trades_until, legacy_flow_dates, can_call, safe_call)

    for ticker in rest_work:
        if not can_call():
            return hydrated
        hydrated += _sync_ticker_fundamentals(ticker, tickers_store.setdefault(ticker, {}), now_dt, now_iso, can_call, safe_call)

    for ticker in rest_work:
        if not can_call() or not ob_eod_date:
            return hydrated
        hydrated += _sync_ticker_orderbook(ticker, tickers_store.setdefault(ticker, {}), ob_eod_date, can_call, safe_call)

    recent_dates = [r['date'] for r in (store.get('ihsg') or []) if r.get('date') and r['date'] <= (broker_trades_until or '9999-12-31')][-12:]
    recent_dates_desc = list(reversed(recent_dates))
    if can_call() and recent_dates_desc:
        boot_list = [t for t in rest_work if len((tickers_store.get(t) or {}).get('brokerTrades') or {}) < 10]
        boot_list.sort(key=lambda t: len((tickers_store.get(t) or {}).get('brokerTrades') or {}))
        for ticker in boot_list:
            if not can_call():
                break
            trades_map = tickers_store.setdefault(ticker, {}).setdefault('brokerTrades', {})
            for d in recent_dates_desc:
                if not can_call() or len(trades_map) >= 10:
                    break
                if d in trades_map:
                    continue
                tr_res = safe_call('get_broker_trades', {'symbol': ticker, 'date': d, 'limit': 200})
                if tr_res and isinstance(tr_res.get('data'), list):
                    trades_map[d] = tr_res['data']
                    hydrated += 1
    return hydrated


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--max-calls', type=int, default=50, help='Maximum MCP calls for this ingest run.')
    parser.add_argument('--reserve-calls', type=int, default=12, help='Minimum daily quota sisa_hari_ini to leave untouched.')
    parser.add_argument('--hydrate-tickers', type=int, default=50, help='Max LQ45/Core tickers to hydrate incrementally per run.')
    parser.add_argument('--include-broker-scans', type=int, default=3, help='How many top watchBrokers to scan across tick flow.')
    parser.add_argument('--pace', type=float, default=2.6, help='Seconds to pause between MCP calls to respect per-minute rate limits.')
    args = parser.parse_args()

    load_local_env(ROOT)
    universe = _read_json(UNIVERSE_PATH, {'lq45': [], 'core15': [], 'watchBrokers': []})
    store = _read_json(STORE_PATH, {'sources': {}, 'quota': {}, 'scans': {}, 'tickers': {}, 'ihsg': []})
    legacy_prices = _read_json(RAW_DIR / 'prices_66.json', {})
    legacy_flows = _read_json(RAW_DIR / 'pair_flows_66.json', {})
    legacy_ihsg = _read_json(RAW_DIR / 'ihsg.json', {'records': []})
    legacy_flow_dates: dict[str, set[str]] = {}
    for pair_key, date_map in legacy_flows.items():
        if '-' in pair_key and isinstance(date_map, dict):
            _, t_sym = pair_key.split('-', 1)
            legacy_flow_dates.setdefault(t_sym, set()).update(date_map.keys())

    wib = timezone(timedelta(hours=7))
    now_dt = datetime.now(wib)
    now_iso = now_dt.isoformat(timespec='seconds')

    client = McpClient()
    rate_limited = False

    def can_call() -> bool:
        if rate_limited:
            return False
        if client.calls_made >= args.max_calls:
            return False
        sisa = client.last_quota.get('sisa_hari_ini')
        if isinstance(sisa, int) and sisa <= args.reserve_calls:
            return False
        return True

    def safe_call(name: str, tool_args: dict[str, Any] | None = None) -> Any | None:
        nonlocal rate_limited
        if not can_call():
            return None
        if client.calls_made > 0 and args.pace > 0:
            time.sleep(args.pace)
        try:
            return client.call_tool(name, tool_args)
        except RuntimeError as exc:
            msg = str(exc)
            if 'Terlalu banyak permintaan' in msg or '429' in msg:
                print(f'MCP per-minute limit reached after {client.calls_made} calls; pausing 62s once...')
                time.sleep(62)
                try:
                    return client.call_tool(name, tool_args)
                except RuntimeError as exc2:
                    print(f'MCP still rate-limited ({exc2}); checkpointing progress and stopping cleanly.')
                    rate_limited = True
                    return None
            raise

    hydrated = 0
    eod_date = None
    full_tick_date = None
    ob_eod_date = None
    try:
        # 1. Coverage discovery
        data_cov = safe_call('get_data_coverage')
        tick_cov = safe_call('get_tick_coverage')
        if not data_cov or not tick_cov:
            print('Stopped before global coverage check (budget limit or empty coverage).')
            return

        cov_data = data_cov.get('data') or {}
        tick_data = tick_cov.get('data') or {}
        eod_date = (cov_data.get('daily_prices') or {}).get('sampai')
        broker_trades_until = (cov_data.get('broker_trades') or {}).get('sampai') or eod_date
        fundamentals_ts = (cov_data.get('fundamentals') or {}).get('terakhir_diambil') or ''
        fundamentals_date = fundamentals_ts[:10] if fundamentals_ts else None
        full_tick_date = _pick_complete_tick_date(tick_data)
        latest_tick_any = max((r.get('tanggal') for r in (tick_data.get('tick_harian') or []) if r.get('tanggal')), default=None)
        ob_eod_date = _pick_eod_orderbook_date(tick_data) or eod_date
        ob_am_date = _pick_am_orderbook_date(tick_data)

        prev_sources = store.get('sources') or {}
        merged_eod = max([d for d in (prev_sources.get('eodDate'), eod_date) if d], default=None)
        merged_bt = max([d for d in (prev_sources.get('brokerTradesDate'), broker_trades_until) if d], default=None)
        store['sources'] = {
            **prev_sources,
            'provider': 'eodmax+mesinsaham' if prev_sources.get('eodmaxEodDate') else 'mesinsaham-data',
            'eodDate': merged_eod,
            'brokerTradesDate': merged_bt,
            'tickDate': full_tick_date,
            'latestTickPartialDate': latest_tick_any if latest_tick_any != full_tick_date else None,
            'orderbookDate': ob_eod_date,
            'orderbookSlot': 'EOD',
            'orderbookLatestAmDate': ob_am_date,
            'fundamentalsDate': fundamentals_date,
            'syncedAt': now_iso,
        }

        # 2. Global IHSG + Cross-market Scans
        ihsg_res = safe_call('get_ihsg', {'limit': 90})
        if ihsg_res and isinstance(ihsg_res.get('data'), list):
            store['ihsg'] = ihsg_res['data']
            merged_ihsg = {r['date']: r for r in (legacy_ihsg.get('records') or []) if r.get('date')}
            for r in ihsg_res['data']:
                d = r.get('date')
                if not d:
                    continue
                fnet = (r['foreignbuy'] - r['foreignsell']) if (r.get('foreignbuy') is not None and r.get('foreignsell') is not None) else None
                merged_ihsg[d] = {
                    'date': d,
                    'open': r.get('open'),
                    'high': r.get('high'),
                    'low': r.get('low'),
                    'close': r.get('close'),
                    'volume': r.get('volume'),
                    'value': r.get('value'),
                    'foreignNet': fnet,
                }
            legacy_ihsg['records'] = [merged_ihsg[d] for d in sorted(merged_ihsg)]
            _write_json(RAW_DIR / 'ihsg.json', legacy_ihsg)

        scans = store.setdefault('scans', {})
        if ob_eod_date:
            ob_map: dict[str, dict[str, Any]] = {}
            for sort_col in ('value', 'obi5'):
                ob_scan = safe_call('scan_orderbook', {'date': ob_eod_date, 'slot': 'EOD', 'sort': sort_col, 'dir': 'desc', 'limit': 100})
                for row in (ob_scan or {}).get('data') or []:
                    sym = row.get('symbol')
                    if sym:
                        ob_map[sym] = row
            if ob_map:
                scans['orderbook'] = list(ob_map.values())

        if full_tick_date:
            t_asing_buy = safe_call('scan_broker_flow_tick', {'date': full_tick_date, 'group': 'asing', 'sort': 'net_buy', 'limit': 150})
            if t_asing_buy and isinstance(t_asing_buy.get('data'), list):
                scans['tickAsingBuy'] = t_asing_buy['data']
            t_asing_sell = safe_call('scan_broker_flow_tick', {'date': full_tick_date, 'group': 'asing', 'sort': 'net_sell', 'limit': 60})
            if t_asing_sell and isinstance(t_asing_sell.get('data'), list):
                scans['tickAsingSell'] = t_asing_sell['data']
            t_lokal_buy = safe_call('scan_broker_flow_tick', {'date': full_tick_date, 'group': 'lokal', 'sort': 'net_buy', 'limit': 60})
            if t_lokal_buy and isinstance(t_lokal_buy.get('data'), list):
                scans['tickLokalBuy'] = t_lokal_buy['data']
            t_lokal_sell = safe_call('scan_broker_flow_tick', {'date': full_tick_date, 'group': 'lokal', 'sort': 'net_sell', 'limit': 60})
            if t_lokal_sell and isinstance(t_lokal_sell.get('data'), list):
                scans['tickLokalSell'] = t_lokal_sell['data']

            broker_scans = scans.setdefault('brokerScans', {})
            for bcode in (universe.get('watchBrokers') or [])[: max(0, args.include_broker_scans)]:
                bres = safe_call('scan_broker_flow_tick', {'date': full_tick_date, 'broker': bcode, 'sort': 'net_buy', 'limit': 10})
                if bres and isinstance(bres.get('data'), list):
                    broker_scans[bcode] = bres['data']

        sec_scan = safe_call('scan_sector_trend', {})
        if sec_scan and isinstance(sec_scan.get('data'), list):
            scans['sectors'] = sec_scan['data']

        # Checkpoint global scans right away
        _write_json(STORE_PATH, store)

        # 3. Incremental Per-Ticker Hydration (Core15 depth-first + remaining LQ45)
        hydrated += hydrate_universe(
            universe=universe,
            store=store,
            legacy_prices=legacy_prices,
            legacy_flow_dates=legacy_flow_dates,
            eod_date=eod_date,
            broker_trades_until=broker_trades_until,
            ob_eod_date=ob_eod_date,
            now_dt=now_dt,
            now_iso=now_iso,
            hydrate_tickers=args.hydrate_tickers,
            can_call=can_call,
            safe_call=safe_call,
        )
    finally:
        if client.last_quota:
            store['quota'] = client.last_quota
        _write_json(STORE_PATH, store)

    print(
        f'Ingest MCP selesai: {client.calls_made} calls terpakai '
        f'(sisa_hari_ini={client.last_quota.get("sisa_hari_ini")}), '
        f'eod={eod_date}, tick={full_tick_date}, orderbook={ob_eod_date}, hydrated_ops={hydrated}.'
    )


if __name__ == '__main__':
    main()
