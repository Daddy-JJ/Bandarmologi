from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / 'scripts'
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from ai_brief_engine import build_intel_item_ai_brief, build_radar_ai_brief


class TestAiBriefEngine(unittest.TestCase):
    def test_build_intel_item_ai_brief_compacts_facts_and_nulls(self) -> None:
        item = {
            'ticker': 'TLKM',
            'lastClose': 2150,
            'status': 'ok',
            'decisionRating': 'B',
            'decisionAction': 'WATCHLIST_ACTIVE',
            'sensingScore': 79,
            'sensingTag': 'STRONG_EARLY_ACC',
            'confluence2x': {'valid': True, 'tier': 'STRONG'},
            'campaign': {'leader': {'brokerCode': 'YU', 'netValue': 300e9, 'netCost': 2144, 'consistency': 0.76}},
            'flowPulse': {'phase': 'ACCELERATING', 'windowsIdr': {'5': 177e9}},
            'positionContext': {'leaderLotShare': 0.043, 'costGapPct': 0.29, 'costZone': 'IDEAL_NEAR_COST', 'nearestSupplyReference': 2170},
            'projection': {'valid': True, 'r1': 2270, 'upsideR1Pct': 5.58, 'max': 2310},
            'flags': ['FLOW_TAPE_DIVERGENCE'],
        }
        brief = build_intel_item_ai_brief(
            item,
            radar_row={'orderBook': {'obi5': -0.05, 'spreadBps': 40}, 'tickFlow': {'foreignNetPct': 13.3, 'foreignNetRp': 47.7e9}},
            decision_row={'whyNotBuyNow': 'Tunggu konfirmasi volume'},
        )
        self.assertIn('TLKM', brief['headline'])
        self.assertIn('Konfluensi STRONG', brief['headline'])
        self.assertTrue(any('YU' in f for f in brief['facts']))
        self.assertTrue(any('Divergensi' in r for r in brief['risks']))
        self.assertTrue(any('Altman Z belum tersedia' in r for r in brief['risks']))
        self.assertEqual(brief['scenarios']['r1'], 2270)

    def test_build_radar_ai_brief_summarizes_three_screeners(self) -> None:
        radar = {
            'dataAsOf': '2026-12-14',
            'universeSummary': {'totalTracked': 67, 'strongEarlyAccCount': 1, 'watchSmartMoneyCount': 1, 'bootstrappingCount': 1},
            'candidates': [
                {'ticker': 'BSSR', 'sensingScore': 93, 'sensingTag': 'STRONG_EARLY_ACC', 'bootstrapStatus': {'isBootstrapping': True, 'observedFlowSessions': 0}, 'sensingReasons': ['Tick asing +25%']},
                {'ticker': 'TLKM', 'sensingScore': 79, 'sensingTag': 'WATCH_SMART_MONEY', 'bootstrapStatus': {'isBootstrapping': False}, 'orderBook': {'obi5': 0.12}},
            ],
            'dominantBrokers': [{'brokerCode': 'AK', 'brokerType': 'foreign', 'netValueTotal': 210e9}],
        }
        intel_items = [
            {'ticker': 'TLKM', 'status': 'ok', 'sensingScore': 79, 'confluence2x': {'valid': True, 'tier': 'STRONG'}, 'campaign': {'leader': {'brokerCode': 'YU'}}, 'flowPulse': {'phase': 'ACCELERATING'}, 'positionContext': {'costGapPct': 0.3}},
        ]
        summary = build_radar_ai_brief(radar, intel_items=intel_items)
        self.assertEqual(summary['counts']['confluence2x'], 1)
        self.assertEqual(summary['topConfluence'][0]['t'], 'TLKM')
        self.assertEqual(summary['topSmartMoney'][0]['t'], 'BSSR')
        self.assertEqual(summary['dominantBrokers'][0]['brk'], 'AK')


if __name__ == '__main__':
    unittest.main()
