from __future__ import annotations

from datetime import datetime, timedelta, timezone
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))

from ingest_mcp import _merge_prices, _pick_complete_tick_date, _pick_eod_orderbook_date, hydrate_universe  # noqa: E402
from mcp_client import parse_mcp_body  # noqa: E402


class TestIngestMcp(unittest.TestCase):
    def test_parse_mcp_body_handles_sse_and_json(self) -> None:
        sse = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n'
        self.assertEqual(parse_mcp_body(sse, 'text/event-stream')['result']['ok'], True)
        self.assertEqual(parse_mcp_body('{"jsonrpc":"2.0","result":{"n":2}}')['result']['n'], 2)
        self.assertIsNone(parse_mcp_body('   '))

    def test_coverage_pickers_and_merge_prices_cap(self) -> None:
        cov = {
            'tick_harian': [
                {'tanggal': '2026-12-04', 'selesai': 150},
                {'tanggal': '2026-12-07', 'selesai': 12},
            ],
            'order_book': {
                'sapuan': [
                    {'tanggal': '2026-12-07', 'slot': 'AM', 'status': 'selesai'},
                    {'tanggal': '2026-12-04', 'slot': 'EOD', 'status': 'selesai'},
                ],
            },
        }
        self.assertEqual(_pick_complete_tick_date(cov), '2026-12-04')
        self.assertEqual(_pick_eod_orderbook_date(cov), '2026-12-04')

        old = [{'date': f'2026-01-{i:02d}', 'close': 100} for i in range(1, 30)]
        inc = [{'date': f'2026-02-{i:02d}', 'close': 110, 'value': 5e9} for i in range(1, 29)]
        inc += [{'date': f'2026-03-{i:02d}', 'close': 120, 'value': 6e9} for i in range(1, 29)]
        inc += [{'date': f'2026-04-{i:02d}', 'close': 130, 'value': 7e9} for i in range(1, 30)]
        inc += [{'date': f'2026-05-{i:02d}', 'close': 140, 'value': 8e9} for i in range(1, 30)]
        merged = _merge_prices(old, inc)
        self.assertEqual(len(merged), 120)
        self.assertEqual(merged[-1]['tradeValue'], 8e9)

    def test_hydrate_universe_prioritizes_core15_depth_over_lq45_breadth(self) -> None:
        universe = {'core15': ['ASII'], 'lq45': ['ASII', 'ADRO', 'ANTM', 'INCO']}
        store = {'sources': {}, 'ihsg': [{'date': '2026-12-08'}], 'tickers': {}}
        calls: list[tuple[str, str]] = []
        budget = 4  # Enough to finish ASII (price + brokerTrades + orderbook) + ADRO price, before ANTM/INCO

        def can_call() -> bool:
            return len(calls) < budget

        def safe_call(name: str, tool_args: dict | None = None):
            calls.append((name, (tool_args or {}).get('symbol', '')))
            sym = (tool_args or {}).get('symbol')
            if name == 'get_daily_prices':
                return {'data': [{'date': '2026-12-08', 'close': 1000, 'value': 1e10}]}
            if name == 'get_broker_trades':
                return {'data': [{'broker_code': 'AK', 'net_value': 1e9}]}
            if name == 'get_orderbook':
                return {'data': {'ada': True, 'trade_date': '2026-12-08', 'bid': [{'harga': 1000}]}}
            if name == 'get_fundamentals':
                return {'data': {'per_ttm': 8.0}}
            return {'data': []}

        now_dt = datetime(2026, 12, 8, 19, 0, tzinfo=timezone(timedelta(hours=7)))
        hydrate_universe(
            universe=universe,
            store=store,
            legacy_prices={},
            legacy_flow_dates={},
            eod_date='2026-12-08',
            broker_trades_until='2026-12-08',
            ob_eod_date='2026-12-08',
            now_dt=now_dt,
            now_iso=now_dt.isoformat(),
            hydrate_tickers=50,
            can_call=can_call,
            safe_call=safe_call,
        )

        # ASII (core15) got price, brokerTrades, AND orderbook before non-core LQ45 ran
        self.assertEqual(calls[:3], [('get_daily_prices', 'ASII'), ('get_broker_trades', 'ASII'), ('get_orderbook', 'ASII')])
        self.assertIn('2026-12-08', store['tickers']['ASII']['brokerTrades'])
        self.assertEqual(store['tickers']['ASII']['orderbook']['trade_date'], '2026-12-08')
        self.assertEqual(calls[3], ('get_daily_prices', 'ADRO'))

    def test_hydrate_universe_catches_up_missed_core15_broker_trades_sessions(self) -> None:
        universe = {'core15': ['ASII'], 'lq45': ['ASII']}
        store = {
            'ihsg': [
                {'date': '2026-12-07', 'close': 5358},
                {'date': '2026-12-08', 'close': 5352},
                {'date': '2026-12-09', 'close': 5262},
            ],
            'tickers': {
                'ASII': {
                    'prices': [{'date': '2026-12-09', 'close': 5700}],
                    'orderbook': {'trade_date': '2026-12-09', 'bid': [{'harga': 5700}]},
                    'fundamentalsSyncedAt': '2026-12-09T07:00:00+07:00',
                    'brokerTrades': {},
                },
            },
        }
        trade_dates_requested = []

        def can_call() -> bool:
            return len(trade_dates_requested) < 10

        def safe_call(name: str, args=None):
            if name == 'get_broker_trades':
                trade_dates_requested.append(args['date'])
                return {'data': [{'broker_code': 'AK', 'net_value': 1e9}]}
            return {'data': []}

        now_dt = datetime(2026, 12, 10, 7, 0, tzinfo=timezone(timedelta(hours=7)))
        hydrate_universe(
            universe=universe,
            store=store,
            legacy_prices={},
            legacy_flow_dates={'ASII': {'2026-12-07'}},
            eod_date='2026-12-09',
            broker_trades_until='2026-12-09',
            ob_eod_date='2026-12-09',
            now_dt=now_dt,
            now_iso=now_dt.isoformat(),
            hydrate_tickers=50,
            can_call=can_call,
            safe_call=safe_call,
        )

        # Must fetch latest (2026-12-09) AND catch up missed 2026-12-08 without refetching archived 2026-12-07
        self.assertEqual(trade_dates_requested, ['2026-12-09', '2026-12-08'])
        self.assertIn('2026-12-08', store['tickers']['ASII']['brokerTrades'])
        self.assertIn('2026-12-09', store['tickers']['ASII']['brokerTrades'])


if __name__ == '__main__':
    unittest.main()
