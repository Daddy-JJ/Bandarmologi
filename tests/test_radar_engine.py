from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))

from decision_contract import validate_snapshot  # noqa: E402
from decision_engine import evaluate  # noqa: E402
from decision_inputs import load_inputs  # noqa: E402
from radar_contract import validate_layer2, validate_radar  # noqa: E402
from radar_engine import altman_zone, compute_sensing_score, evaluate_radar_universe  # noqa: E402


class TestRadarEngine(unittest.TestCase):
    def test_altman_zone_handles_banks_and_thresholds(self) -> None:
        self.assertEqual(altman_zone(3.41, is_finance=False), ('aman', None))
        self.assertEqual(altman_zone(2.40, is_finance=False), ('abu-abu', None))
        self.assertEqual(altman_zone(1.50, is_finance=False), ('rawan', None))
        zona, reason = altman_zone(None, is_finance=True)
        self.assertIsNone(zona)
        self.assertIn('bank', reason.lower())

    def test_strong_early_accumulation_and_bootstrap_status(self) -> None:
        res = compute_sensing_score(
            ticker='ADRO',
            decision_row={'rating': 'D', 'decision': 'WAIT_AND_SEE', 'data_quality_status': 'insufficient', 'flow': 'noise', 'campaigns': []},
            flow_sessions=3,
            latest_trades=[
                {'broker_code': 'AK', 'broker_type': 'BROKER_TYPE_FOREIGN', 'net_value': 45e9, 'buy_value': 60e9, 'sell_value': 15e9, 'net_lot': 180000},
                {'broker_code': 'BK', 'broker_type': 'BROKER_TYPE_FOREIGN', 'net_value': 25e9, 'buy_value': 30e9, 'sell_value': 5e9, 'net_lot': 100000},
            ],
            daily_bar={'date': '2026-12-07', 'close': 2500, 'open': 2440, 'high': 2520, 'low': 2430, 'value': 220e9, 'foreignbuy': 120e9, 'foreignsell': 40e9},
            prev_close=2420,
            orderbook={'trade_date': '2026-12-07', 'slot': 'EOD', 'obi5': 0.55, 'obi10': 0.42, 'spread_bps': 22.0, 'micro_bps': 12.0, 'impact_buy_100m': 15.0},
            tick_scan={'asing': {'net_rp': 55e9, 'net_pct_nilai': 18.0, 'nilai_total_rp': 300e9}},
            fundamentals={'fetched_at': '2026-12-04 12:00:00', 'altman_z': 3.8, 'roe': 18.5, 'per_ttm': 6.4, 'pbv': 1.1},
            cash_flow={'snap_date': '2026-11-09', 'fcf_ttm': 12e12, 'cash': 20e12, 'net_debt': -5e12},
            is_finance=False,
        )
        self.assertGreaterEqual(res['sensingScore'], 65)
        self.assertEqual(res['sensingTag'], 'STRONG_EARLY_ACC')
        self.assertTrue(res['bootstrapStatus']['isBootstrapping'])
        self.assertEqual(res['bootstrapStatus']['observedFlowSessions'], 3)
        self.assertEqual(res['bootstrapStatus']['requiredFlowSessions'], 10)
        self.assertEqual(res['foreignNet1d'], 80e9)

    def test_distribution_alert_reduces_score_and_preserves_null_orderbook(self) -> None:
        res = compute_sensing_score(
            ticker='XYZ',
            decision_row=None,
            flow_sessions=0,
            latest_trades=[
                {'broker_code': 'KZ', 'broker_type': 'BROKER_TYPE_FOREIGN', 'net_value': -40e9, 'buy_value': 5e9, 'sell_value': 45e9, 'net_lot': -100000},
            ],
            daily_bar={'date': '2026-12-07', 'close': 1000, 'open': 1040, 'high': 1050, 'low': 990, 'value': 80e9, 'foreignbuy': 10e9, 'foreignsell': 50e9},
            prev_close=1040,
            orderbook=None,
            tick_scan={'asing': {'net_rp': -35e9, 'net_pct_nilai': -16.0, 'nilai_total_rp': 200e9}},
            fundamentals=None,
            cash_flow=None,
            is_finance=False,
        )
        self.assertLessEqual(res['sensingScore'], 25)
        self.assertEqual(res['sensingTag'], 'DISTRIBUTION_ALERT')
        self.assertIsNone(res['orderBook'])
        self.assertTrue(any('Order book' in w for w in res['warnings']))

    def test_evaluate_radar_universe_and_contracts(self) -> None:
        universe = {'period': '2026-11-18..2027-01-29', 'lq45': ['ASII', 'ADRO'], 'core15': ['ASII'], 'watchBrokers': ['AK']}
        store = {
            'sources': {'eodDate': '2026-12-07', 'tickDate': '2026-12-04', 'orderbookDate': '2026-12-07', 'orderbookSlot': 'EOD', 'fundamentalsDate': '2026-12-04'},
            'quota': {'pemanggilan_hari_ini': 10, 'sisa_hari_ini': 90},
            'scans': {
                'orderbook': [{'symbol': 'ASII', 'trade_date': '2026-12-07', 'slot': 'EOD', 'obi5': 0.25, 'obi10': 0.2, 'spread_bps': 43.5, 'micro_bps': 16.0, 'impact_buy_100m': 21.8, 'last': 5650, 'change_pct': -0.88, 'value': 257e9}],
                'tickAsingBuy': [{'symbol': 'DEWA', 'net_rp': 30e9, 'net_pct_nilai': 12.5, 'nilai_total_rp': 240e9}],
                'tickAsingSell': [],
                'tickLokalBuy': [],
                'sectors': [{'sector': 'IDXINDUST', 'nama': 'Perindustrian', 'tanggal': '2026-12-07', 'close': 1321.28}],
            },
            'tickers': {
                'ASII': {
                    'prices': [{'date': '2026-12-04', 'close': 5700}, {'date': '2026-12-07', 'open': 5700, 'high': 5750, 'low': 5625, 'close': 5650, 'value': 257e9, 'foreignbuy': 184e9, 'foreignsell': 150e9}],
                    'brokerTrades': {'2026-12-07': [{'broker_code': 'AK', 'broker_type': 'BROKER_TYPE_FOREIGN', 'net_value': 56e9, 'buy_value': 106e9, 'sell_value': 50e9, 'net_lot': 98709}]},
                    'fundamentals': {'fetched_at': '2026-12-04 12:34:40', 'per_ttm': 7.72, 'pbv': 0.97, 'roe': 12.56, 'altman_z': 3.41, 'piotroski': 5},
                    'cashFlow': [{'snap_date': '2026-11-09', 'fcf_ttm': 25e12, 'cash': 52e12, 'net_debt': 64e12}],
                    'dividends': [{'period_year': 2026, 'ex_date': '2026-10-13', 'payment_date': '2026-10-30', 'dividend': 98}],
                },
            },
        }
        decisions = {
            'dataAsOf': '2026-12-07',
            'decisions': [
                {'ticker': 'ASII', 'rating': 'B', 'decision': 'WATCHLIST_ACTIVE', 'data_quality_status': 'ok', 'flow': 'strong', 'phase': 'unclassified', 'campaigns': [], 'calendar': {'dates': ['2026-12-07'], 'rows': [{'date': '2026-12-07', 'brokerCode': 'AK'}]}},
                {'ticker': 'ADRO', 'rating': 'D', 'decision': 'WAIT_AND_SEE', 'data_quality_status': 'insufficient', 'flow': 'noise', 'phase': 'unclassified', 'campaigns': [], 'calendar': {'dates': [f'2026-11-{d:02d}' for d in range(1, 22)], 'rows': []}},
            ],
        }
        radar_payload, layer2_payload = evaluate_radar_universe(
            universe=universe,
            mcp_store=store,
            decisions_payload=decisions,
            generated_at='2026-12-08T11:00:00+07:00',
        )
        validate_radar(radar_payload)
        validate_layer2(layer2_payload)
        tickers = {c['ticker']: c for c in radar_payload['candidates']}
        self.assertIn('ASII', tickers)
        self.assertIn('ADRO', tickers)
        self.assertIn('DEWA', tickers)  # Radar dynamic candidate included
        self.assertEqual(tickers['ADRO']['bootstrapStatus']['observedFlowSessions'], 0)
        self.assertIn('ASII', layer2_payload['byTicker'])

    def test_decision_inputs_merges_mcp_store_and_uses_daily_foreign_diff(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp)
            (raw / 'prices_66.json').write_text('{}', encoding='utf-8')
            (raw / 'pair_flows_66.json').write_text('{}', encoding='utf-8')
            (raw / 'calendar_data.json').write_text(json.dumps({'dates': ['2026-12-07'], 'pairs': []}), encoding='utf-8')
            (raw / 'ticker_daily.json').write_text('{}', encoding='utf-8')
            (raw / 'ihsg.json').write_text(json.dumps({'records': [{'date': '2026-12-07', 'close': 5358}]}), encoding='utf-8')
            bars = [
                {
                    'date': f'2026-11-{day:02d}',
                    'open': 1000,
                    'high': 1040,
                    'low': 990,
                    'close': 1020,
                    'volume': 10_000_000,
                    'value': 10_200_000_000,
                    'foreignbuy': 3_000_000_000,
                    'foreignsell': 1_000_000_000,
                    'foreignflow': -999_000_000_000,  # cumulative must NOT be used as daily net
                }
                for day in range(1, 25)
            ]
            bars.append({
                'date': '2026-12-07',
                'open': 1020,
                'high': 1050,
                'low': 1010,
                'close': 1040,
                'volume': 12_000_000,
                'value': 12_480_000_000,
                'foreignbuy': 5_000_000_000,
                'foreignsell': 2_000_000_000,
                'foreignflow': -996_000_000_000,
            })
            (raw / 'mcp_store.json').write_text(json.dumps({
                'sources': {'eodDate': '2026-12-07'},
                'tickers': {
                    'ADRO': {
                        'prices': bars,
                        'brokerTrades': {
                            '2026-12-07': [
                                {
                                    'broker_code': 'AK',
                                    'broker_type': 'BROKER_TYPE_FOREIGN',
                                    'buy_value': 6_000_000_000,
                                    'sell_value': 1_000_000_000,
                                    'net_value': 5_000_000_000,
                                    'buy_lot': 58000,
                                    'sell_lot': 9600,
                                    'net_lot': 48400,
                                }
                            ]
                        },
                    }
                },
            }), encoding='utf-8')
            loaded = load_inputs(raw)
            self.assertEqual(len(loaded), 1)
            item = loaded[0]
            self.assertEqual(item['ticker'], 'ADRO')
            self.assertEqual(item['bars'][-1]['tradeValue'], 12_480_000_000)
            self.assertEqual(item['foreign']['2026-12-07'], 3_000_000_000)
            row = evaluate(**item, evaluated_at='2026-12-07T18:30:00+07:00', source=['Mesinsaham MCP'])
            row['ticker'] = 'ADRO'
            row['calendar'] = {'dates': ['2026-12-07'], 'brokers': ['AK'], 'rows': item['flows']}
            validate_snapshot({'schemaVersion': '1.0.0', 'rulesVersion': '1.0.0', 'decisions': [row]})
            self.assertEqual(row['data_quality_status'], 'insufficient')
            self.assertEqual(row['rating'], 'D')


if __name__ == '__main__':
    unittest.main()
