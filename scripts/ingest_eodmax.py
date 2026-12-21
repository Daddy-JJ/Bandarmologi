#!/usr/bin/env python3
"""Hybrid EODMAX (eod.maxlong.my.id) ingester for IHSG, EOD OHLCV, and full daily broksum.

Merges non-destructively into data/raw/mcp_store.json and data/raw/ihsg.json:
  - Preserves exact Mesinsaham fields (foreignbuy/foreignsell/foreignflow/dividend,
    orderbook, tick scans, fundamentals, cashFlow) whenever already present.
  - Fills missing/newer sessions with EODMAX data without fabricating missing client
    foreignbuy/foreignsell totals (keeps them None; stores nbsa in shares on bars).
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
import time
from typing import Any, Callable
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / 'data' / 'raw'
STORE_PATH = RAW_DIR / 'mcp_store.json'
UNIVERSE_PATH = RAW_DIR / 'lq45_universe.json'
IHSG_PATH = RAW_DIR / 'ihsg.json'
DEFAULT_BASE = 'https://eod.maxlong.my.id'
WIB = timezone(timedelta(hours=7))

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from ingest_mcp import _read_json, _write_json  # noqa: E402
from mcp_client import load_local_env  # noqa: E402


def _broker_type(groups: Any) -> str | None:
    vals = {str(g).upper() for g in (groups or [])}
    if 'FOREIGN' in vals:
        return 'BROKER_TYPE_FOREIGN'
    if 'LOCAL' in vals or 'GOVERNMENT' in vals:
        return 'BROKER_TYPE_LOCAL'
    return None


def _map_daily_broker_row(row: dict[str, Any]) -> dict[str, Any] | None:
    code = row.get('code')
    bv, sv, nv = row.get('buyValue'), row.get('sellValue'), row.get('netValue')
    if not code or bv is None or sv is None or nv is None:
        return None
    return {
        'broker_code': str(code),
        'broker_type': _broker_type(row.get('investorGroups')),
        'buy_value': bv,
        'buy_lot': row.get('buyVolume'),
        'buy_avg': row.get('buyAvgPrice'),
        'buy_freq': row.get('buyFrequency'),
        'sell_value': sv,
        'sell_lot': row.get('sellVolume'),
        'sell_avg': row.get('sellAvgPrice'),
        'sell_freq': row.get('sellFrequency'),
        'net_value': nv,
        'net_lot': row.get('netVolume'),
    }


def _merge_eod_bars(existing: list[dict[str, Any]], incoming: list[dict[str, Any]], cap: int = 120) -> list[dict[str, Any]]:
    by_date = {b['date']: dict(b) for b in existing if isinstance(b, dict) and b.get('date')}
    for rec in incoming:
        d = rec.get('date')
        if not d:
            continue
        cur = by_date.get(d, {})
        tv = rec.get('tradeValue') if rec.get('tradeValue') is not None else rec.get('value')
        merged = dict(cur)
        merged.update({
            'date': d,
            'open': rec.get('open', cur.get('open')),
            'high': rec.get('high', cur.get('high')),
            'low': rec.get('low', cur.get('low')),
            'close': rec.get('close', cur.get('close')),
            'volume': rec.get('volume', cur.get('volume')),
            'value': tv if tv is not None else cur.get('value'),
            'tradeValue': tv if tv is not None else cur.get('tradeValue'),
            'frequency': rec.get('tradeFrequency', cur.get('frequency')),
        })
        if rec.get('nbsa') is not None:
            merged['nbsa'] = rec['nbsa']
        # Preserve Mesinsaham client foreignbuy/foreignsell/foreignflow when present; never fabricate
        merged.setdefault('foreignbuy', None)
        merged.setdefault('foreignsell', None)
        by_date[d] = merged
    return [by_date[d] for d in sorted(by_date)[-cap:]]


def _merge_ihsg_records(
    store_ihsg: list[dict[str, Any]],
    legacy_ihsg: dict[str, Any],
    incoming: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any], str | None]:
    by_date = {r['date']: dict(r) for r in store_ihsg if isinstance(r, dict) and r.get('date')}
    leg_map = {r['date']: dict(r) for r in (legacy_ihsg.get('records') or []) if isinstance(r, dict) and r.get('date')}
    for rec in incoming:
        d = rec.get('date')
        if not d or rec.get('close') is None:
            continue
        cur = by_date.get(d, {})
        tv = rec.get('tradeValue') if rec.get('tradeValue') is not None else cur.get('value')
        merged = dict(cur)
        merged.update({
            'date': d,
            'open': rec.get('open', cur.get('open')),
            'high': rec.get('high', cur.get('high')),
            'low': rec.get('low', cur.get('low')),
            'close': rec.get('close', cur.get('close')),
            'volume': rec.get('volume', cur.get('volume')),
            'value': tv,
        })
        merged.setdefault('foreignbuy', None)
        merged.setdefault('foreignsell', None)
        by_date[d] = merged

        lcur = leg_map.get(d, {})
        fb, fs = merged.get('foreignbuy'), merged.get('foreignsell')
        fnet = (fb - fs) if (isinstance(fb, (int, float)) and isinstance(fs, (int, float))) else lcur.get('foreignNet')
        leg_map[d] = {
            'date': d,
            'open': merged.get('open'),
            'high': merged.get('high'),
            'low': merged.get('low'),
            'close': merged.get('close'),
            'volume': merged.get('volume'),
            'value': tv,
            'foreignNet': fnet,
        }
    out_store = [by_date[d] for d in sorted(by_date)[-120:]]
    out_legacy = dict(legacy_ihsg)
    out_legacy['records'] = [leg_map[d] for d in sorted(leg_map)]
    latest = out_store[-1]['date'] if out_store else None
    return out_store, out_legacy, latest


def _group_broksum_by_date(records: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    by_date: dict[str, list[dict[str, Any]]] = {}
    for rec in records:
        for drow in rec.get('daily') or []:
            d = drow.get('date')
            mapped = _map_daily_broker_row(drow)
            if d and mapped:
                by_date.setdefault(d, []).append(mapped)
    for rows in by_date.values():
        rows.sort(key=lambda r: -abs(r.get('net_value') or 0))
    return by_date


class EodMaxRestClient:
    def __init__(self, base_url: str | None = None, api_key: str | None = None, timeout: float = 30.0) -> None:
        self.base = (base_url or os.environ.get('EODMAX_BASE_URL') or DEFAULT_BASE).rstrip('/')
        self.key = api_key if api_key is not None else os.environ.get('EODMAX_API_KEY', '')
        self.timeout = timeout
        if not self.key:
            raise RuntimeError('EODMAX_API_KEY belum dikonfigurasi pada environment atau .env.local.')

    def get(self, path: str, params: dict[str, Any]) -> dict[str, Any]:
        url = f'{self.base}{path}?{urlencode(params)}'
        req = Request(url, headers={'Authorization': f'Bearer {self.key}', 'Accept': 'application/json'})
        for attempt in range(2):
            try:
                with urlopen(req, timeout=self.timeout) as resp:
                    return json.loads(resp.read().decode('utf-8'))
            except HTTPError as exc:
                if exc.code < 500 or attempt == 1:
                    raise RuntimeError(f'EODMAX {path} -> HTTP {exc.code}') from exc
            except URLError as exc:
                if attempt == 1:
                    raise RuntimeError(f'EODMAX {path} -> network error: {exc.reason}') from exc
        raise RuntimeError(f'EODMAX {path} gagal')


def sync_eodmax_into_store(
    *,
    store: dict[str, Any],
    legacy_ihsg: dict[str, Any],
    universe: dict[str, Any],
    get_fn: Callable[[str, dict[str, Any]], dict[str, Any]],
    end_date: str,
    lookback_days: int = 12,
    pace: float = 0.05,
    now_iso: str | None = None,
) -> dict[str, Any]:
    """Fetch IHSG, EOD OHLCV, and missing broksum days from EODMAX into store without erasing Mesinsaham fields."""
    start_eod = (datetime.strptime(end_date[:10], '%Y-%m-%d') - timedelta(days=max(lookback_days, 10))).strftime('%Y-%m-%d')
    ihsg_payload = get_fn('/api/eod/ihsg', {'startDate': start_eod, 'endDate': end_date, 'order': 'asc', 'format': 'json'})
    ihsg_recs = ihsg_payload.get('records') or []
    store['ihsg'], updated_legacy_ihsg, latest_ihsg = _merge_ihsg_records(
        store.get('ihsg') or [],
        legacy_ihsg,
        ihsg_recs,
    )
    eod_latest = ihsg_payload.get('latestAvailableDate') or latest_ihsg or end_date
    session_dates = [r['date'] for r in store['ihsg'] if r.get('date') and start_eod <= r['date'] <= eod_latest]

    core15 = list(universe.get('core15') or [])
    lq45 = list(universe.get('lq45') or [])
    tickers_store = store.setdefault('tickers', {})
    ordered = list(dict.fromkeys(core15 + lq45))

    eod_ops = 0
    bt_ops = 0
    bt_dates_seen: set[str] = set()
    errors: list[str] = []

    for ticker in ordered:
        tentry = tickers_store.setdefault(ticker, {})
        existing_prices = tentry.get('prices') or []
        last_price_date = max((b.get('date', '') for b in existing_prices if isinstance(b, dict)), default='')
        if last_price_date < eod_latest:
            try:
                p_start = start_eod if not last_price_date else max(
                    start_eod,
                    (datetime.strptime(last_price_date[:10], '%Y-%m-%d') - timedelta(days=2)).strftime('%Y-%m-%d'),
                )
                ep = get_fn('/api/eod/history', {'ticker': ticker, 'startDate': p_start, 'endDate': eod_latest, 'order': 'asc', 'format': 'json'})
                recs = ep.get('records') or []
                if recs:
                    tentry['prices'] = _merge_eod_bars(existing_prices, recs)
                    eod_ops += 1
                if pace > 0:
                    time.sleep(pace)
            except Exception as exc:  # noqa: BLE001 - continue remaining tickers
                errors.append(f'{ticker}:eod({exc})')

        trades_map = tentry.setdefault('brokerTrades', {})
        missing_dates = [d for d in session_dates if d not in trades_map or not trades_map.get(d)]
        if not missing_dates:
            continue

        try:
            bt_payload = get_fn(
                '/api/broksum/ticker/brokers',
                {'ticker': ticker, 'startDate': missing_dates[0], 'endDate': missing_dates[-1], 'includeDaily': 'true', 'limit': 200, 'format': 'json'},
            )
            if bt_payload.get('hasMore'):
                # Fallback per single session to avoid truncated broker rows
                for md in missing_dates:
                    sub = get_fn(
                        '/api/broksum/ticker/brokers',
                        {'ticker': ticker, 'startDate': md, 'endDate': md, 'includeDaily': 'true', 'limit': 200, 'format': 'json'},
                    )
                    if sub.get('hasMore'):
                        errors.append(f'{ticker}:bt_truncated({md})')
                        continue
                    grouped = _group_broksum_by_date(sub.get('records') or [])
                    if md in grouped:
                        trades_map[md] = grouped[md]
                        bt_dates_seen.add(md)
                        bt_ops += 1
            else:
                grouped = _group_broksum_by_date(bt_payload.get('records') or [])
                for md in missing_dates:
                    if md in grouped:
                        trades_map[md] = grouped[md]
                        bt_dates_seen.add(md)
                        bt_ops += 1
            if pace > 0:
                time.sleep(pace)
        except Exception as exc:  # noqa: BLE001 - continue remaining tickers
            errors.append(f'{ticker}:bt({exc})')

    sources = dict(store.get('sources') or {})
    prev_eod = sources.get('eodDate')
    prev_bt = sources.get('brokerTradesDate')
    bt_latest = max(bt_dates_seen) if bt_dates_seen else prev_bt
    sources['eodDate'] = max([d for d in (prev_eod, eod_latest) if d], default=None)
    sources['brokerTradesDate'] = max([d for d in (prev_bt, bt_latest) if d], default=None)
    sources['eodmaxEodDate'] = eod_latest
    sources['eodmaxSyncedAt'] = now_iso or datetime.now(WIB).isoformat(timespec='seconds')
    sources['provider'] = 'eodmax+mesinsaham' if prev_eod else 'eodmax'
    store['sources'] = sources

    return {
        'updatedLegacyIhsg': updated_legacy_ihsg,
        'eodLatest': eod_latest,
        'btLatest': bt_latest,
        'eodOps': eod_ops,
        'btOps': bt_ops,
        'errors': errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--days', type=int, default=12, help='Calendar lookback days for EOD and missing broksum catch-up.')
    parser.add_argument('--pace', type=float, default=0.05, help='Seconds pause between EODMAX requests.')
    args = parser.parse_args(argv)

    load_local_env(ROOT)
    client = EodMaxRestClient()
    universe = _read_json(UNIVERSE_PATH, {'lq45': [], 'core15': []})
    store = _read_json(STORE_PATH, {'sources': {}, 'quota': {}, 'scans': {}, 'tickers': {}, 'ihsg': []})
    legacy_ihsg = _read_json(IHSG_PATH, {'records': []})
    today_wib = datetime.now(WIB).strftime('%Y-%m-%d')

    res = sync_eodmax_into_store(
        store=store,
        legacy_ihsg=legacy_ihsg,
        universe=universe,
        get_fn=client.get,
        end_date=today_wib,
        lookback_days=args.days,
        pace=args.pace,
    )
    _write_json(STORE_PATH, store)
    _write_json(IHSG_PATH, res['updatedLegacyIhsg'])
    print(
        f"Ingest EODMAX selesai: eod={res['eodLatest']}, bt={res['btLatest']}, "
        f"eod_ops={res['eodOps']}, bt_ops={res['btOps']}, errors={len(res['errors'])}"
    )
    if res['errors']:
        print('Errors:', ', '.join(res['errors'][:10]), file=sys.stderr)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
