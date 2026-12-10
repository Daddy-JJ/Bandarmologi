"""Regression tests for scripts/build_data.py (Fixes #4 & #10)."""
from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / 'scripts'
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import build_data  # noqa: E402


class TestBuildData(unittest.TestCase):
    def test_build_dashboard_removes_plans_and_merges_newer_mcp_store_dates(self) -> None:
        self.assertTrue(hasattr(build_data, 'build_dashboard'), 'build_data.build_dashboard() should exist')
        with tempfile.TemporaryDirectory() as tmp:
            raw_tmp = Path(tmp) / 'raw'
            shutil.copytree(ROOT / 'data' / 'raw', raw_tmp)

            mcp_path = raw_tmp / 'mcp_store.json'
            store = {
                'sources': {'eodDate': '2026-12-08', 'brokerTradesDate': '2026-12-08'},
                'ihsg': [{
                    'date': '2026-12-08',
                    'close': 5411.584,
                    'value': 7100_000_000_000,
                }],
                'tickers': {
                    'ASII': {
                        'prices': [{
                            'date': '2026-12-08',
                            'open': 5650,
                            'high': 5750,
                            'low': 5625,
                            'close': 5725,
                            'volume': 40_000_000,
                            'value': 228_000_000_000,
                            'foreignbuy': 90_000_000_000,
                            'foreignsell': 40_000_000_000,
                        }],
                        'brokerTrades': {
                            '2026-12-08': [{
                                'broker_code': 'AK',
                                'buy_value': 65_000_000_000,
                                'sell_value': 15_000_000_000,
                                'net_value': 50_000_000_000,
                                'buy_lot': 114_000,
                                'sell_lot': 26_000,
                                'buy_avg': 5701.75,
                                'sell_avg': 5769.23,
                            }],
                        },
                    },
                },
            }
            mcp_path.write_text(json.dumps(store), encoding='utf-8')

            out_path = Path(tmp) / 'dashboard.json'
            payload = build_data.build_dashboard(raw_dir=raw_tmp, out_path=out_path)

            self.assertNotIn('plans', payload)
            self.assertEqual(payload['meta']['dataAsOf'], '2026-12-08')
            self.assertEqual(payload['dates'][-1], '2026-12-08')
            self.assertIn('2026-12-08', payload['weeks']['W6'])
            self.assertAlmostEqual(payload['ihsg']['2026-12-08']['close'], 5411.58, places=2)
            self.assertIsNotNone(payload['ihsg']['2026-12-08']['chg'])

            last_breadth = payload['breadth'][-1]
            self.assertEqual(last_breadth['date'], '2026-12-08')
            self.assertEqual(last_breadth['foreignNet'], 50)
            self.assertIsNone(last_breadth['localNet'])
            self.assertIsNone(last_breadth['govNet'])

            ak_asii = next(p for p in payload['pairs'] if p['code'] == 'AK-ASII')
            self.assertEqual(ak_asii['close'], 5725)
            self.assertEqual(ak_asii['flow']['2026-12-08'], 50.0)


if __name__ == '__main__':
    unittest.main()
