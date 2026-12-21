from __future__ import annotations

import sys
from pathlib import Path
import unittest

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from ingest_eodmax import sync_eodmax_into_store  # noqa: E402


class TestIngestEodmax(unittest.TestCase):
    def test_non_destructive_merge_and_has_more_fallback(self) -> None:
        store = {
            'sources': {'eodDate': '2026-12-14', 'brokerTradesDate': '2026-12-14', 'tickDate': '2026-12-14', 'orderbookDate': '2026-12-14'},
            'ihsg': [
                {'date': '2026-12-14', 'open': 5205, 'high': 5246, 'low': 5170, 'close': 5170, 'volume': 100, 'value': 500, 'foreignbuy': 200, 'foreignsell': 250},
            ],
            'tickers': {
                'BBCA': {
                    'prices': [
                        {'date': '2026-12-14', 'open': 5900, 'high': 5950, 'low': 5800, 'close': 5800, 'volume': 1000, 'value': 5000, 'tradeValue': 5000, 'foreignbuy': 275, 'foreignsell': 367, 'dividend': 0},
                    ],
                    'brokerTrades': {
                        '2026-12-14': [{'broker_code': 'RX', 'broker_type': 'BROKER_TYPE_FOREIGN', 'buy_value': 100, 'sell_value': 50, 'net_value': 50, 'buy_lot': 10, 'sell_lot': 5, 'net_lot': 5}],
                    },
                    'orderbook': {'trade_date': '2026-12-14', 'obi5': 0.25},
                },
            },
        }
        legacy_ihsg = {'records': [{'date': '2026-12-14', 'close': 5170, 'foreignNet': -50}]}
        seen_bt_calls: list[tuple[str, str]] = []

        def fake_get(path: str, params: dict) -> dict:
            if path == '/api/eod/ihsg':
                return {
                    'latestAvailableDate': '2026-12-16',
                    'records': [
                        {'date': '2026-12-14', 'open': 5205, 'high': 5246, 'low': 5170, 'close': 5170, 'volume': 100, 'tradeValue': 500},
                        {'date': '2026-12-15', 'open': 5176, 'high': 5196, 'low': 5029, 'close': 5120, 'volume': 200, 'tradeValue': 700},
                        {'date': '2026-12-16', 'open': 5106, 'high': 5122, 'low': 5057, 'close': 5076, 'volume': 150, 'tradeValue': 600},
                    ],
                }
            if path == '/api/eod/history':
                return {
                    'records': [
                        {'date': '2026-12-14', 'open': 5900, 'high': 5950, 'low': 5800, 'close': 5800, 'volume': 1000, 'tradeValue': 5000, 'nbsa': -10},
                        {'date': '2026-12-15', 'open': 5825, 'high': 5825, 'low': 5600, 'close': 5675, 'volume': 1200, 'tradeValue': 8000, 'nbsa': 11},
                        {'date': '2026-12-16', 'open': 5675, 'high': 5700, 'low': 5600, 'close': 5650, 'volume': 1100, 'tradeValue': 7000, 'nbsa': -5},
                    ],
                }
            if path == '/api/broksum/ticker/brokers':
                seen_bt_calls.append((params['startDate'], params['endDate']))
                if params['startDate'] != params['endDate']:
                    return {'hasMore': True, 'records': []}
                d = params['startDate']
                return {
                    'hasMore': False,
                    'records': [
                        {
                            'daily': [
                                {'code': 'ZP', 'investorGroups': ['FOREIGN'], 'date': d, 'buyValue': 300, 'buyVolume': 5, 'buyAvgPrice': 600, 'buyFrequency': 2, 'sellValue': 100, 'sellVolume': 2, 'sellAvgPrice': 500, 'sellFrequency': 1, 'netValue': 200, 'netVolume': 3},
                            ],
                        },
                    ],
                }
            raise AssertionError(f'Unexpected path: {path}')

        res = sync_eodmax_into_store(
            store=store,
            legacy_ihsg=legacy_ihsg,
            universe={'core15': ['BBCA'], 'lq45': []},
            get_fn=fake_get,
            end_date='2026-12-16',
            lookback_days=12,
            pace=0.0,
            now_iso='2026-12-21T08:15:00+07:00',
        )
        self.assertEqual(res['eodLatest'], '2026-12-16')
        self.assertEqual(res['btLatest'], '2026-12-16')
        # Multi-day request returned hasMore=True -> fell back to single-day fetches
        self.assertEqual(seen_bt_calls, [('2026-12-15', '2026-12-16'), ('2026-12-15', '2026-12-15'), ('2026-12-16', '2026-12-16')])
        # Mesinsaham foreignbuy/foreignsell preserved on 2026-12-14, null (never fabricated) on new EODMAX dates
        by_d = {p['date']: p for p in store['tickers']['BBCA']['prices']}
        self.assertEqual(by_d['2026-12-14']['foreignbuy'], 275)
        self.assertEqual(by_d['2026-12-14']['foreignsell'], 367)
        self.assertIsNone(by_d['2026-12-15']['foreignbuy'])
        self.assertIsNone(by_d['2026-12-15']['foreignsell'])
        self.assertEqual(by_d['2026-12-15']['nbsa'], 11)
        # Existing Mesinsaham brokerTrades preserved; new dates mapped cleanly
        self.assertEqual(store['tickers']['BBCA']['brokerTrades']['2026-12-14'][0]['broker_code'], 'RX')
        self.assertEqual(store['tickers']['BBCA']['brokerTrades']['2026-12-15'][0]['broker_type'], 'BROKER_TYPE_FOREIGN')
        # True Mesinsaham microstructure dates must NOT be spoofed forward
        self.assertEqual(store['sources']['tickDate'], '2026-12-14')
        self.assertEqual(store['sources']['orderbookDate'], '2026-12-14')
        self.assertEqual(store['sources']['eodDate'], '2026-12-16')
        self.assertEqual(store['sources']['provider'], 'eodmax+mesinsaham')
        # Legacy ihsg preserved foreignNet on 2026-12-14, null on new dates
        leg_by_d = {r['date']: r for r in res['updatedLegacyIhsg']['records']}
        self.assertEqual(leg_by_d['2026-12-14']['foreignNet'], -50)
        self.assertIsNone(leg_by_d['2026-12-15']['foreignNet'])


if __name__ == '__main__':
    unittest.main()
