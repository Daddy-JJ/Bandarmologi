"""Parity & integration tests for scripts/bandar_engine.py (adapted from bandar-2.0.0 spec)."""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / 'scripts'
FIXTURE_PATH = ROOT / 'export' / 'bandar-intelligence' / '08-parity-fixture.json'

if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))


class TestBandarEngine(unittest.TestCase):
    def test_parity_calculations_match_v2_spec_untr_unvr_vktr(self) -> None:
        import bandar_engine  # noqa: PLC0415

        fixture = json.loads(FIXTURE_PATH.read_text(encoding='utf-8'))
        rows = {r['ticker']: r for r in fixture['rows']}

        # 1. UNTR: CC is material leader (lot share ~9.69%), but ATR-capped R1 <= close -> R1/MAX null + R1_BELOW_MARKET
        untr = rows['UNTR']
        untr_comp = untr['targets']['components']
        proj_untr = bandar_engine.compute_projection_scenarios(
            avg_cost=untr_comp['avgBandar'],
            net_lot=untr_comp['barangBandarLot'],
            last_close=untr['lastClose'],
            atr14=untr_comp['atr14'],
            avg_daily_lot=untr_comp['barangBandarLot'] / untr_comp['absorptionDays'],
            avg_daily_range_ticks=untr_comp['papan'] / untr_comp['absorptionDays'],
        )
        self.assertFalse(proj_untr['valid'])
        self.assertIsNone(proj_untr['r1'])
        self.assertIsNone(proj_untr['max'])
        self.assertIn('R1_CAPPED_ATR', proj_untr['flags'])
        self.assertIn('R1_BELOW_MARKET', proj_untr['flags'])

        # 2. UNVR: underwater (close 1565 < netCost 1636.51 -> -4.37%), targets valid (R1=1720, MAX=1785)
        unvr = rows['UNVR']
        unvr_comp = unvr['targets']['components']
        proj_unvr = bandar_engine.compute_projection_scenarios(
            avg_cost=unvr_comp['avgBandar'],
            net_lot=unvr_comp['barangBandarLot'],
            last_close=unvr['lastClose'],
            atr14=unvr_comp['atr14'],
            avg_daily_lot=unvr_comp['barangBandarLot'] / unvr_comp['absorptionDays'],
            avg_daily_range_ticks=unvr_comp['papan'] / unvr_comp['absorptionDays'],
        )
        self.assertTrue(proj_unvr['valid'])
        self.assertEqual(proj_unvr['r1'], 1720)
        self.assertEqual(proj_unvr['max'], 1785)
        self.assertLess(proj_unvr['costGapPct'], 0)

        # Flow phase classification matches 3/5/21D IDR rules
        self.assertEqual(bandar_engine.classify_flow_phase(untr['flowWindowsIdr'])['code'], 'REVERSING')
        self.assertEqual(bandar_engine.classify_flow_phase(unvr['flowWindowsIdr'])['code'], 'FADING')
        self.assertEqual(
            bandar_engine.classify_flow_phase({'3': 18e9, '5': 25e9, '21': 42e9})['code'],
            'ACCELERATING',
        )

    def test_evaluate_bandar_profile_handles_canonical_flows_materiality_and_underwater(self) -> None:
        import bandar_engine  # noqa: PLC0415

        # Build 21 synthetic sessions where broker AK is material & underwater (avg cost 1635 vs close 1565)
        sessions = [f'2026-11-{d:02d}' for d in range(10, 31)]
        bars = [
            {
                'date': d,
                'open': 1620,
                'high': 1660 if d != sessions[-1] else 1580,
                'low': 1590 if d != sessions[-1] else 1550,
                'close': 1635 if d != sessions[-1] else 1565,
                'volume': 1_500_000,   # 15,000 lots/day
                'tradeValue': 2_400_000_000,
            }
            for d in sessions
        ]
        # AK buys 1,000 lots/day net (21,000 lots / 315,000 total window lots = 6.67% > 1%)
        # Small broker ZP buys 100% of days but only 10 lots/day (tiny), plus YP distributes aggressively on last 3 days
        flows = []
        for idx, d in enumerate(sessions):
            flows.append({
                'date': d,
                'brokerCode': 'AK',
                'brokerName': 'UBS Sekuritas',
                'brokerOrigin': 'foreign',
                'buyValue': 16_350_000_000 if idx < 18 else 1_635_000_000,
                'sellValue': 0,
                'buyVolume': 10_000 if idx < 18 else 1_000,
                'sellVolume': 0,
                'netValue': 16_350_000_000 if idx < 18 else 1_635_000_000,
            })
            if idx >= 3:
                flows.append({
                    'date': d,
                    'brokerCode': 'YP',
                    'brokerName': 'Mirae Asset',
                    'brokerOrigin': 'domestic',
                    'buyValue': 0,
                    'sellValue': 26_000_000_000,
                    'buyVolume': 0,
                    'sellVolume': 16_500,
                    'netValue': -26_000_000_000,
                })

        profile = bandar_engine.evaluate_bandar_profile(
            ticker='TEST',
            bars=bars,
            flows=flows,
            sessions=sessions,
            as_of=sessions[-1],
        )

        self.assertEqual(profile['rulesVersion'], 'bandar-2.0.0')
        self.assertEqual(profile['campaign']['leader']['brokerCode'], 'AK')
        self.assertTrue(profile['positionContext']['underwater'])
        self.assertIn('BANDAR_UNDERWATER', profile['flags'])
        self.assertIn('TOP1_SELL_EXCEEDS_TOP1_BUY', profile['flags'])
        self.assertEqual(profile['brokerStrength']['tiltLabelId'], 'DOMINAN DISTRIBUSI')
        self.assertEqual(profile['flowPulse']['phase'], 'FADING')
        self.assertTrue(any('di bawah estimasi net cost' in line.lower() for line in profile['insights']))

    def test_insufficient_materiality_and_horizon_open_windows(self) -> None:
        import bandar_engine  # noqa: PLC0415

        sessions = [f'2026-11-{d:02d}' for d in range(10, 31)]
        bars = [
            {'date': d, 'open': 1000, 'high': 1020, 'low': 990, 'close': 1005, 'volume': 50_000_000, 'tradeValue': 50_000_000_000}
            for d in sessions
        ]
        # Tiny broker buys only 0.05% of window lots -> must hit LEADER_NOT_MATERIAL and keep projection R1/MAX None
        flows = [
            {
                'date': d,
                'brokerCode': 'KI',
                'brokerName': 'Ciptadana',
                'brokerOrigin': 'domestic',
                'buyValue': 250_000_000,
                'sellValue': 0,
                'buyVolume': 250,
                'sellVolume': 0,
                'netValue': 250_000_000,
            }
            for d in sessions
        ]
        profile = bandar_engine.evaluate_bandar_profile(
            ticker='THIN',
            bars=bars,
            flows=flows,
            sessions=sessions,
            as_of=sessions[-1],
        )
        self.assertIsNone(profile['campaign']['leader'])
        self.assertEqual(profile['campaign']['leaderCandidate']['brokerCode'], 'KI')
        self.assertIn('LEADER_NOT_MATERIAL', profile['flags'])
        # Single-broker archive must NOT fabricate +100% DOMINAN AKUMULASI Top 5 Tilt
        self.assertEqual(profile['brokerStrength']['tiltLabelId'], 'BELUM TERUKUR')
        self.assertIsNone(profile['brokerStrength']['netTilt'])
        self.assertFalse(profile['projection']['valid'])
        self.assertIsNone(profile['projection']['r1'])
        self.assertIsNone(profile['projection']['max'])

        # Hit rate keeps incomplete forward window as 'open', never 'miss'
        bars_by_date = {b['date']: b for b in bars}
        hr = bandar_engine.compute_horizon_hit_rate(
            analyses=[{'as_of': sessions[-3], 'targetR1': 1100, 'targetMax': 1150, 'entryClose': 1005}],
            bars_by_date=bars_by_date,
            horizon=10,
        )
        self.assertEqual(hr['openRecords'], 1)
        self.assertEqual(hr['sampleSize'], 0)
        self.assertEqual(hr['records'][0]['status'], 'open')

    def test_purity_cost_zone_divergence_and_confluence_report(self) -> None:
        import bandar_engine  # noqa: PLC0415

        self.assertEqual(bandar_engine.classify_cost_zone(-3.5), 'DISKON_UNDERWATER')
        self.assertEqual(bandar_engine.classify_cost_zone(1.8), 'IDEAL_NEAR_COST')
        self.assertEqual(bandar_engine.classify_cost_zone(8.0), 'LANJUT_TERUKUR')
        self.assertEqual(bandar_engine.classify_cost_zone(14.5), 'EXTENDED_RAWAN_TP')
        self.assertIsNone(bandar_engine.classify_cost_zone(None))

        sessions = [f'2026-11-{d:02d}' for d in range(10, 31)]
        bars = [
            {
                'date': d, 'open': 1000, 'high': 1020, 'low': 980, 'close': 1010,
                'volume': 1_000_000, 'tradeValue': 1_000_000_000,
            }
            for d in sessions
        ]
        # Moderate churn broker (buy 55jt, sell 45jt => net 10jt / gross 100jt = 10% < 15%, valid VWAP 1000 & >= 10% lot floor)
        flows = [
            {
                'date': d, 'brokerCode': 'YP', 'brokerName': 'Mirae', 'brokerOrigin': 'foreign',
                'buyValue': 55_000_000, 'sellValue': 45_000_000,
                'buyVolume': 550, 'sellVolume': 450, 'netValue': 10_000_000,
            }
            for d in sessions
        ]
        prof = bandar_engine.evaluate_bandar_profile(ticker='CHURN', bars=bars, flows=flows, sessions=sessions, as_of=sessions[-1])
        self.assertIn('HIGH_CHURN_LOW_PURITY', prof['flags'])
        self.assertIsNotNone(prof['positionContext']['netToGrossPurity'])
        self.assertLess(prof['positionContext']['netToGrossPurity'], 0.15)
        self.assertEqual(prof['positionContext']['costZone'], 'IDEAL_NEAR_COST')

        cross = bandar_engine.evaluate_cross_layer_signals(
            {'ticker': 'CHURN', 'dataAsOf': sessions[-1], 'lastClose': 1010, **prof},
            radar_row={
                'sensingTag': 'STRONG_EARLY_ACC',
                'sensingScore': 78,
                'orderBook': {'obi5': -0.32, 'spreadBps': 75.0, 'tradeDate': sessions[-1]},
                'tickFlow': {'foreignNetPct': -9.4, 'foreignNetRp': -12e9},
                'fundamentals': {'altmanZ': 3.5, 'altmanZona': 'aman', 'perTtm': 8.2},
            },
            decision_row={
                'rating': 'B', 'decision': 'WATCHLIST_ACTIVE',
                'whyNotBuyNow': 'Menunggu konfirmasi breakout.',
                'invalidationConditions': ['Close < 980'],
            },
        )
        self.assertIn('FLOW_TAPE_DIVERGENCE', cross['flags'])
        self.assertIn('LIQUIDITY_SLIPPAGE_HIGH', cross['flags'])
        self.assertTrue(cross['confluence2x']['valid'])
        self.assertIn(cross['confluence2x']['tier'], {'STRONG', 'WATCH'})
        self.assertIn('verdictOneLiner', cross['reportSummary'])
        self.assertTrue(len(cross['reportSummary']['bearRisks']) >= 1)


if __name__ == '__main__':
    unittest.main()
