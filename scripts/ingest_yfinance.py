#!/usr/bin/env python3
"""Yahoo Finance (yfinance v8 chart JSON) EOD OHLCV & IHSG ingester — pure Python stdlib.

Reduces API quota consumption on EODMAX and Mesinsaham MCP for basic daily OHLCV/IHSG.
Strict data-truth guardrails (AGENTS.md):
  - Fetches OHLCV & IHSG ONLY. Never fabricates foreignbuy/foreignsell/brokerTrades/orderBook.
  - Non-destructive merge: only fills missing dates or bars lacking a finite close;
    never overwrites existing EODMAX/Mesinsaham fields.
  - Marks every bar sourced from Yahoo with priceSource='yahoo-finance'.
  - Skips today's intraday candle while BEI is open (Mon–Fri before 16:15 WIB)
    unless --allow-intraday is passed.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Sequence

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / 'data' / 'raw'
STORE_PATH = RAW_DIR / 'mcp_store.json'
IHSG_PATH = RAW_DIR / 'ihsg.json'
UNIVERSE_PATH = RAW_DIR / 'lq45_universe.json'
WIB = timezone(timedelta(hours=7))

USER_AGENT = (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
    'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
)
YAHOO_HOSTS = ('https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com')
IDX_RE = re.compile(r'^[A-Z]{4}$')


def _is_finite(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def normalize_yahoo_symbol(raw: str | None) -> str | None:
    """Normalize an IDX ticker or IHSG alias into a Yahoo Finance symbol."""
    if not raw or not isinstance(raw, str):
        return None
    s = raw.strip().upper()
    if s in {'IHSG', 'JKSE', '^JKSE', 'COMPOSITE'}:
        return '^JKSE'
    if s.endswith('.JK'):
        s = s[:-3]
    if IDX_RE.match(s):
        return f'{s}.JK'
    return None


def _is_intraday_wib(bar_date: str, now_wib: datetime) -> bool:
    """Return True if bar_date is today (WIB) and BEI close buffer (16:15 WIB) has not passed."""
    if now_wib.weekday() >= 5:
        return False
    today = now_wib.strftime('%Y-%m-%d')
    if bar_date != today:
        return False
    return (now_wib.hour, now_wib.minute) < (16, 15)


def fetch_yahoo_chart(symbol: str, range_str: str = '3mo', timeout: float = 15.0) -> dict[str, Any]:
    """Fetch daily OHLCV JSON from Yahoo Finance v8 chart endpoint (stdlib urllib)."""
    encoded = urllib.parse.quote(symbol, safe='^')
    qs = urllib.parse.urlencode({
        'range': range_str,
        'interval': '1d',
        'includePrePost': 'false',
        'events': 'div,splits',
    })
    last_err: Exception | None = None
    for host in YAHOO_HOSTS:
        url = f'{host}/v8/finance/chart/{encoded}?{qs}'
        req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, 'Accept': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode('utf-8'))
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, json.JSONDecodeError) as exc:
            last_err = exc
    raise RuntimeError(f'Yahoo chart gagal untuk {symbol}: {last_err}')


def parse_yahoo_chart(
    payload: dict[str, Any],
    *,
    now_wib: datetime | None = None,
    allow_intraday: bool = False,
) -> list[dict[str, Any]]:
    """Parse Yahoo v8 chart JSON into normalized EOD bar dicts without inventing missing fields."""
    now = now_wib.astimezone(WIB) if now_wib else datetime.now(WIB)
    results = (payload.get('chart') or {}).get('result') or []
    if not results or not isinstance(results[0], dict):
        return []
    res = results[0]
    timestamps = res.get('timestamp') or []
    quotes = ((res.get('indicators') or {}).get('quote') or [{}])[0] or {}
    opens = quotes.get('open') or []
    highs = quotes.get('high') or []
    lows = quotes.get('low') or []
    closes = quotes.get('close') or []
    volumes = quotes.get('volume') or []

    by_date: dict[str, dict[str, Any]] = {}
    for idx, ts in enumerate(timestamps):
        if not _is_finite(ts):
            continue
        close_val = closes[idx] if idx < len(closes) else None
        if not _is_finite(close_val) or close_val <= 0:
            continue
        dt_wib = datetime.fromtimestamp(float(ts), tz=timezone.utc).astimezone(WIB)
        date_str = dt_wib.strftime('%Y-%m-%d')
        if not allow_intraday and _is_intraday_wib(date_str, now):
            continue
        open_val = opens[idx] if idx < len(opens) else None
        high_val = highs[idx] if idx < len(highs) else None
        low_val = lows[idx] if idx < len(lows) else None
        vol_val = volumes[idx] if idx < len(volumes) else None
        by_date[date_str] = {
            'date': date_str,
            'open': round(float(open_val), 2) if _is_finite(open_val) else None,
            'high': round(float(high_val), 2) if _is_finite(high_val) else None,
            'low': round(float(low_val), 2) if _is_finite(low_val) else None,
            'close': round(float(close_val), 2),
            'volume': int(vol_val) if _is_finite(vol_val) and vol_val >= 0 else None,
            'value': None,
            'tradeValue': None,
            'frequency': None,
            'foreignbuy': None,
            'foreignsell': None,
            'priceSource': 'yahoo-finance',
        }
    return [by_date[d] for d in sorted(by_date)]


def merge_yahoo_bars(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
    *,
    cap: int = 120,
) -> tuple[list[dict[str, Any]], int]:
    """Non-destructively insert Yahoo OHLCV bars ONLY for missing dates or missing closes."""
    by_date = {b['date']: dict(b) for b in existing if isinstance(b, dict) and b.get('date')}
    added = 0
    for rec in incoming:
        d = rec.get('date')
        if not d or not _is_finite(rec.get('close')):
            continue
        cur = by_date.get(d)
        if cur and _is_finite(cur.get('close')):
            # Preserve existing EODMAX / Mesinsaham bar verbatim
            continue
        by_date[d] = dict(rec)
        added += 1
    return [by_date[d] for d in sorted(by_date)[-cap:]], added


def merge_yahoo_ihsg(
    store_ihsg: list[dict[str, Any]],
    legacy_ihsg: dict[str, Any],
    incoming: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any], int, str | None]:
    """Non-destructively merge Yahoo ^JKSE bars into store ihsg + legacy ihsg.json."""
    by_date = {r['date']: dict(r) for r in store_ihsg if isinstance(r, dict) and r.get('date')}
    leg_map = {r['date']: dict(r) for r in (legacy_ihsg.get('records') or []) if isinstance(r, dict) and r.get('date')}
    added = 0
    for rec in incoming:
        d = rec.get('date')
        if not d or not _is_finite(rec.get('close')):
            continue
        cur = by_date.get(d)
        if not (cur and _is_finite(cur.get('close'))):
            by_date[d] = {
                'date': d,
                'open': rec.get('open'),
                'high': rec.get('high'),
                'low': rec.get('low'),
                'close': rec.get('close'),
                'volume': rec.get('volume'),
                'value': None,
                'priceSource': 'yahoo-finance',
            }
            added += 1
        leg_cur = leg_map.get(d)
        if not (leg_cur and _is_finite(leg_cur.get('close'))):
            leg_map[d] = {
                'date': d,
                'open': rec.get('open'),
                'high': rec.get('high'),
                'low': rec.get('low'),
                'close': rec.get('close'),
                'volume': rec.get('volume'),
                'value': None,
                'priceSource': 'yahoo-finance',
            }
    merged_store = [by_date[d] for d in sorted(by_date)]
    updated_legacy = dict(legacy_ihsg)
    updated_legacy['records'] = [leg_map[d] for d in sorted(leg_map)]
    latest = merged_store[-1]['date'] if merged_store else None
    return merged_store, updated_legacy, added, latest


def sync_yahoo_into_store(
    *,
    store: dict[str, Any],
    legacy_ihsg: dict[str, Any],
    tickers: Sequence[str],
    fetch_fn: Callable[[str, str], dict[str, Any]] = fetch_yahoo_chart,
    range_str: str = '3mo',
    now_wib: datetime | None = None,
    allow_intraday: bool = False,
    pace: float = 0.25,
) -> dict[str, Any]:
    """Fill missing IHSG & EOD OHLCV bars in store from Yahoo Finance without overwriting broker data."""
    now = now_wib.astimezone(WIB) if now_wib else datetime.now(WIB)
    errors: list[str] = []
    ihsg_added = 0
    bars_added = 0
    tickers_updated = 0
    latest_yahoo_date: str | None = None

    try:
        ihsg_raw = fetch_fn('^JKSE', range_str)
        ihsg_bars = parse_yahoo_chart(ihsg_raw, now_wib=now, allow_intraday=allow_intraday)
        store['ihsg'], upd_legacy, ihsg_added, latest_ihsg = merge_yahoo_ihsg(
            store.get('ihsg') or [],
            legacy_ihsg,
            ihsg_bars,
        )
        legacy_ihsg.clear()
        legacy_ihsg.update(upd_legacy)
        if latest_ihsg:
            latest_yahoo_date = latest_ihsg
    except Exception as exc:  # noqa: BLE001 - continue syncing tickers
        errors.append(f'IHSG:{exc}')

    tickers_store = store.setdefault('tickers', {})
    clean_tickers = list(dict.fromkeys(t.strip().upper().removesuffix('.JK') for t in tickers if t and t.strip()))
    for tk in clean_tickers:
        sym = normalize_yahoo_symbol(tk)
        if not sym or sym == '^JKSE':
            continue
        try:
            raw = fetch_fn(sym, range_str)
            bars = parse_yahoo_chart(raw, now_wib=now, allow_intraday=allow_intraday)
            if bars:
                entry = tickers_store.setdefault(tk, {})
                merged, added = merge_yahoo_bars(entry.get('prices') or [], bars)
                if added > 0:
                    entry['prices'] = merged
                    bars_added += added
                    tickers_updated += 1
                if not latest_yahoo_date or bars[-1]['date'] > latest_yahoo_date:
                    latest_yahoo_date = bars[-1]['date']
        except Exception as exc:  # noqa: BLE001 - continue remaining tickers
            errors.append(f'{tk}:{exc}')
        if pace > 0:
            time.sleep(pace)

    sources = store.setdefault('sources', {})
    if ihsg_added > 0 or bars_added > 0:
        cur_provider = str(sources.get('provider') or '').strip()
        if cur_provider and 'yahoo' not in cur_provider:
            sources['provider'] = f'{cur_provider}+yahoo'
        elif not cur_provider:
            sources['provider'] = 'yahoo-finance'
    if latest_yahoo_date:
        sources['yahooEodDate'] = latest_yahoo_date
        if not sources.get('eodDate') or latest_yahoo_date > str(sources.get('eodDate')):
            sources['eodDate'] = latest_yahoo_date
    sources['yahooSyncedAt'] = now.isoformat(timespec='seconds')

    return {
        'ihsgAdded': ihsg_added,
        'barsAdded': bars_added,
        'tickersUpdated': tickers_updated,
        'tickersAttempted': len(clean_tickers),
        'yahooEodDate': latest_yahoo_date,
        'errors': errors,
    }


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def _atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
    os.replace(tmp, path)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Isi data EOD OHLCV & IHSG gratis dari Yahoo Finance (tanpa API key).')
    parser.add_argument('--range', default='3mo', help='Rentang Yahoo chart (mis. 1mo, 3mo, 6mo, 1y).')
    parser.add_argument('--tickers', default='', help='Daftar ticker dipisah koma (default: core15 + lq45 + store).')
    parser.add_argument('--pace', type=float, default=0.2, help='Jeda detik antar request Yahoo.')
    parser.add_argument('--allow-intraday', action='store_true', help='Sertakan candle hari ini walau sesi BEI belum tutup.')
    parser.add_argument('--dry-run', action='store_true', help='Uji tarik data tanpa menulis mcp_store.json/ihsg.json.')
    args = parser.parse_args(argv)

    store = _read_json(STORE_PATH, {'sources': {}, 'ihsg': [], 'tickers': {}})
    legacy_ihsg = _read_json(IHSG_PATH, {'records': []})
    universe = _read_json(UNIVERSE_PATH, {'core15': [], 'lq45': []})

    if args.tickers.strip():
        tickers = [t.strip().upper() for t in args.tickers.split(',') if t.strip()]
    else:
        existing_keys = sorted((store.get('tickers') or {}).keys())
        tickers = list(dict.fromkeys([*(universe.get('core15') or []), *(universe.get('lq45') or []), *existing_keys]))

    summary = sync_yahoo_into_store(
        store=store,
        legacy_ihsg=legacy_ihsg,
        tickers=tickers,
        range_str=args.range,
        allow_intraday=args.allow_intraday,
        pace=args.pace,
    )
    print(
        f"[yfinance-eod] attempted={summary['tickersAttempted']} updated={summary['tickersUpdated']} "
        f"barsAdded={summary['barsAdded']} ihsgAdded={summary['ihsgAdded']} "
        f"yahooEodDate={summary['yahooEodDate']} errors={len(summary['errors'])}"
    )
    if summary['errors']:
        print(f"[yfinance-eod] contoh error: {summary['errors'][:5]}")

    if not args.dry_run and (summary['ihsgAdded'] > 0 or summary['barsAdded'] > 0):
        _atomic_write_json(STORE_PATH, store)
        _atomic_write_json(IHSG_PATH, legacy_ihsg)
        print('[yfinance-eod] disimpan ke data/raw/mcp_store.json & data/raw/ihsg.json')
    elif args.dry_run:
        print('[yfinance-eod] dry-run selesai (tidak ada file diubah).')
    return 0 if summary['tickersUpdated'] > 0 or summary['ihsgAdded'] > 0 or not summary['errors'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
