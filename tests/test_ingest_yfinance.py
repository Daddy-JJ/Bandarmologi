import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / 'scripts'
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

WIB = timezone(timedelta(hours=7))


def _sample_yahoo_payload():
    # 2026-12-18 02:00 UTC = 2026-12-18 09:00 WIB (Friday, closed by 20:00 WIB)
    # 2026-12-21 02:00 UTC = 2026-12-21 09:00 WIB (Monday, intraday if checked at 11:00 WIB)
    # 2026-12-17 02:00 UTC = invalid null close (must be skipped)
    ts_17 = int(datetime(2026, 12, 17, 2, 0, tzinfo=timezone.utc).timestamp())
    ts_18 = int(datetime(2026, 12, 18, 2, 0, tzinfo=timezone.utc).timestamp())
    ts_21 = int(datetime(2026, 12, 21, 2, 0, tzinfo=timezone.utc).timestamp())
    return {
        'chart': {
            'result': [{
                'meta': {'symbol': 'BBCA.JK', 'currency': 'IDR'},
                'timestamp': [ts_17, ts_18, ts_21],
                'indicators': {
                    'quote': [{
                        'open': [9700.0, 9800.0, 9850.0],
                        'high': [9800.0, 9900.0, 9950.0],
                        'low': [9650.0, 9750.0, 9825.0],
                        'close': [None, 9850.0, 9900.0],
                        'volume': [1000, 50000000, 12000000],
                    }],
                },
            }],
            'error': None,
        },
    }


class TestIngestYfinance(unittest.TestCase):
    def test_normalize_symbol_handles_idx_tickers_and_ihsg(self):
        from ingest_yfinance import normalize_yahoo_symbol

        self.assertEqual(normalize_yahoo_symbol('BBCA'), 'BBCA.JK')
        self.assertEqual(normalize_yahoo_symbol('bbca.jk'), 'BBCA.JK')
        self.assertEqual(normalize_yahoo_symbol('IHSG'), '^JKSE')
        self.assertEqual(normalize_yahoo_symbol('^JKSE'), '^JKSE')
        self.assertIsNone(normalize_yahoo_symbol('INVALID123!'))

    def test_parse_chart_skips_null_close_and_intraday_bar(self):
        from ingest_yfinance import parse_yahoo_chart

        # Checked Monday 2026-12-21 at 11:00 WIB (market still open -> skip 2026-12-21)
        now_intraday = datetime(2026, 12, 21, 11, 0, tzinfo=WIB)
        bars = parse_yahoo_chart(_sample_yahoo_payload(), now_wib=now_intraday, allow_intraday=False)
        self.assertEqual([b['date'] for b in bars], ['2026-12-18'])
        bar = bars[0]
        self.assertEqual(bar['close'], 9850.0)
        self.assertEqual(bar['volume'], 50000000)
        # Non-OHLCV fields MUST remain None (never fake 0)
        self.assertIsNone(bar['foreignbuy'])
        self.assertIsNone(bar['foreignsell'])
        self.assertIsNone(bar['value'])
        self.assertEqual(bar['priceSource'], 'yahoo-finance')

        # After BEI close (17:00 WIB) -> includes 2026-12-21
        now_after = datetime(2026, 12, 21, 17, 0, tzinfo=WIB)
        bars_after = parse_yahoo_chart(_sample_yahoo_payload(), now_wib=now_after, allow_intraday=False)
        self.assertEqual([b['date'] for b in bars_after], ['2026-12-18', '2026-12-21'])

    def test_merge_preserves_existing_provider_fields_and_only_fills_gaps(self):
        from ingest_yfinance import merge_yahoo_bars

        existing = [{
            'date': '2026-12-18',
            'open': 9800,
            'high': 9900,
            'low': 9750,
            'close': 9850,
            'volume': 51000000,
            'value': 500000000000,
            'tradeValue': 500000000000,
            'frequency': 22000,
            'foreignbuy': 300000000000,
            'foreignsell': 200000000000,
            'priceSource': 'mesinsaham',
        }]
        incoming = [
            {
                'date': '2026-12-18',
                'open': 1, 'high': 2, 'low': 1, 'close': 2, 'volume': 99,
                'value': None, 'tradeValue': None, 'frequency': None,
                'foreignbuy': None, 'foreignsell': None, 'priceSource': 'yahoo-finance',
            },
            {
                'date': '2026-12-21',
                'open': 9850, 'high': 9950, 'low': 9825, 'close': 9900, 'volume': 48000000,
                'value': None, 'tradeValue': None, 'frequency': None,
                'foreignbuy': None, 'foreignsell': None, 'priceSource': 'yahoo-finance',
            },
        ]
        merged, added = merge_yahoo_bars(existing, incoming)
        self.assertEqual(added, 1)
        by_d = {r['date']: r for r in merged}
        # 2026-12-18 MUST remain untouched Mesinsaham bar!
        self.assertEqual(by_d['2026-12-18']['close'], 9850)
        self.assertEqual(by_d['2026-12-18']['foreignbuy'], 300000000000)
        self.assertEqual(by_d['2026-12-18']['priceSource'], 'mesinsaham')
        # 2026-12-21 filled honestly from Yahoo with nulls for missing fields
        self.assertEqual(by_d['2026-12-21']['close'], 9900)
        self.assertEqual(by_d['2026-12-21']['priceSource'], 'yahoo-finance')
        self.assertIsNone(by_d['2026-12-21']['foreignbuy'])

    def test_sync_yahoo_into_store_updates_ihsg_and_tickers_without_touching_broker_trades(self):
        from ingest_yfinance import sync_yahoo_into_store

        store = {
            'sources': {'provider': 'eodmax+mesinsaham', 'eodDate': '2026-12-18', 'brokerTradesDate': '2026-12-18'},
            'ihsg': [{'date': '2026-12-18', 'close': 5191.5, 'volume': 100, 'value': 1000}],
            'tickers': {
                'BBCA': {
                    'prices': [{'date': '2026-12-18', 'close': 9850, 'foreignbuy': 100, 'foreignsell': 50}],
                    'brokerTrades': {'2026-12-18': [{'broker_code': 'AK', 'net_value': 10}]},
                },
            },
        }
        legacy_ihsg = {'records': [{'date': '2026-12-18', 'close': 5191.5}]}

        def fake_fetch(symbol, rng):
            if symbol == '^JKSE':
                ts_21 = int(datetime(2026, 12, 21, 2, 0, tzinfo=timezone.utc).timestamp())
                return {
                    'chart': {'result': [{
                        'timestamp': [ts_21],
                        'indicators': {'quote': [{'open': [5200], 'high': [5220], 'low': [5180], 'close': [5210.5], 'volume': [200]}]},
                    }]},
                }
            return _sample_yahoo_payload()

        summary = sync_yahoo_into_store(
            store=store,
            legacy_ihsg=legacy_ihsg,
            tickers=['BBCA'],
            fetch_fn=fake_fetch,
            now_wib=datetime(2026, 12, 21, 18, 0, tzinfo=WIB),
            pace=0.0,
        )
        self.assertEqual(summary['ihsgAdded'], 1)
        self.assertEqual(summary['barsAdded'], 1)
        self.assertEqual(summary['errors'], [])
        # brokerTrades and Mesinsaham foreign flow untouched
        self.assertEqual(store['tickers']['BBCA']['brokerTrades']['2026-12-18'][0]['broker_code'], 'AK')
        self.assertEqual(store['tickers']['BBCA']['prices'][0]['foreignbuy'], 100)
        self.assertEqual(store['tickers']['BBCA']['prices'][1]['date'], '2026-12-21')
        self.assertEqual(store['sources']['yahooEodDate'], '2026-12-21')
        self.assertEqual(legacy_ihsg['records'][-1]['date'], '2026-12-21')


if __name__ == '__main__':
    unittest.main()
