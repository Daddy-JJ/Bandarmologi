from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))

from screener_presets import PRESET_CATALOG, evaluate_item_presets  # noqa: E402


class TestScreenerPresets(unittest.TestCase):
    def test_catalog_has_all_four_categories_and_evaluates_confluence_and_watchlist(self) -> None:
        cats = {p['category'] for p in PRESET_CATALOG}
        self.assertEqual(cats, {'signature', 'retail', 'foreign', 'bandarmology'})

        item = {
            'ticker': 'TINS',
            'inLq45': False,
            'lastClose': 3270,
            'decisionRating': 'A',
            'status': 'ok',
            'sensingTag': 'WATCH_SMART_MONEY',
            'sensingScore': 82,
            'flowPulse': {'phase': 'ACCELERATING'},
            'confluence2x': {'valid': True},
            'positionContext': {'costZone': 'IDEAL_NEAR_COST', 'costGapPct': 1.2},
            'campaign': {
                'leader': {'brokerCode': 'AK', 'brokerOrigin': 'foreign', 'netValue': 120_000_000_000, 'netCost': 3200, 'consistency': 0.85, 'coverage': 1.0},
                'topBuyers': [{'brokerCode': 'AK', 'brokerOrigin': 'foreign', 'netValue': 120_000_000_000}],
            },
            'recentStrength': {'strengthRatio': 0.74, 'tiltLabelId': 'DOMINAN AKUMULASI'},
        }
        res = evaluate_item_presets(
            item=item,
            radar_row={'ticker': 'TINS', 'sensingScore': 82, 'sensingTag': 'WATCH_SMART_MONEY', 'foreignNet1d': 45_000_000_000, 'foreignNet5d': 180_000_000_000, 'changePct': 2.5, 'tradeValue': 160_000_000_000},
            ihsg_ret_20d=-2.0,
            ticker_ret_20d=4.5,
            grup_name='BUMN Energi, Tambang & Telko',
        )
        self.assertIn('confluence_2x', res['presets'])
        self.assertIn('quiet_accumulation', res['presets'])
        self.assertIn('intensity_accumulation', res['presets'])
        self.assertIn('foreign_accumulation', res['presets'])
        self.assertIn('retail_sell_foreign_buy', res['presets'])
        self.assertIn('owner_anchor_acc', res['presets'])
        self.assertIn('conglomerate_play', res['presets'])
        card = res['watchlistCard']
        self.assertEqual(card['score'], '3/3')
        self.assertTrue(len(card['checks']) >= 3)
        self.assertAlmostEqual(card['relVsIhsgPct'], 6.5, places=1)

    def test_intensity_uses_net_tilt_and_retail_dist_is_distinct(self):
        item = {
            'ticker': 'BMRI',
            'status': 'ok',
            'inCore15': True,
            'flowPulse': {'phase': 'STEADY', 'localNetPct': -1.2},
            'confluence2x': {'valid': False},
            'positionContext': {'costZone': 'AT_BANDAR_COST', 'costGapPct': 0.8},
            'campaign': {'leader': {'brokerCode': 'KZ', 'brokerOrigin': 'foreign', 'netValue': 40_000_000_000, 'netCost': 5800, 'consistency': 0.72, 'coverage': 0.9}},
            'recentStrength': {'netTilt': 0.48, 'tiltLabelId': 'DOMINAN AKUMULASI'},
        }
        res = evaluate_item_presets(
            item=item,
            radar_row={'ticker': 'BMRI', 'sensingScore': 68, 'foreignNet1d': 8_000_000_000, 'foreignNet5d': 6_000_000_000, 'changePct': 1.1, 'tradeValue': 120_000_000_000},
            ihsg_ret_20d=0.0,
            ticker_ret_20d=1.5,
            grup_name=None,
        )
        self.assertIn('intensity_accumulation', res['presets'])
        self.assertIn('retail_sell_foreign_buy', res['presets'])
        self.assertNotIn('retail_distribution', res['presets'])

        heavy_dist = evaluate_item_presets(
            item={**item, 'flowPulse': {'phase': 'STEADY', 'localNetPct': -6.2}},
            radar_row={'ticker': 'BMRI', 'sensingScore': 68, 'foreignNet1d': 8_000_000_000, 'foreignNet5d': 18_000_000_000, 'changePct': 1.1, 'tradeValue': 120_000_000_000},
            ihsg_ret_20d=0.0,
            ticker_ret_20d=1.5,
            grup_name=None,
        )
        self.assertIn('retail_distribution', heavy_dist['presets'])


if __name__ == '__main__':
    unittest.main()
