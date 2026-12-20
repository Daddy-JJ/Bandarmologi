from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))

from market_pulse_engine import build_market_pulse  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]


class TestMarketPulseEngine(unittest.TestCase):
    def test_sentiment_components_bounds_and_null_safety(self) -> None:
        ihsg = [
            {
                'date': f'2026-11-{i:02d}',
                'open': 7000 + i * 10,
                'high': 7040 + i * 10,
                'low': 6980 + i * 10,
                'close': 7020 + i * 10,
                'volume': 10_000_000_000,
                'value': 12_000_000_000_000,
                'foreignbuy': 3_500_000_000_000,
                'foreignsell': 2_500_000_000_000,
            }
            for i in range(1, 26)
        ]
        mcp_store = {
            'sources': {'eodDate': '2026-11-25', 'tickDate': '2026-11-25'},
            'ihsg': ihsg,
            'scans': {
                'orderbook': [
                    {'symbol': 'BBCA', 'last': 6000, 'change_pct': 1.5, 'value': 500e9, 'freq': 12000, 'obi5': 0.25},
                    {'symbol': 'BBRI', 'last': 4000, 'change_pct': -1.0, 'value': 400e9, 'freq': 10000, 'obi5': -0.15},
                ],
                'tickAsingBuy': [{'symbol': 'BBCA', 'nilai_total_rp': 500e9, 'net_rp': 120e9, 'net_pct_nilai': 24.0}],
                'tickAsingSell': [{'symbol': 'BBRI', 'nilai_total_rp': 400e9, 'net_rp': -90e9, 'net_pct_nilai': -22.5}],
                'tickLokalBuy': [{'symbol': 'BBRI', 'nilai_total_rp': 400e9, 'net_rp': 90e9, 'net_pct_nilai': 22.5}],
                'tickLokalSell': [{'symbol': 'BBCA', 'nilai_total_rp': 500e9, 'net_rp': -120e9, 'net_pct_nilai': -24.0}],
                'sectors': [{'sector': 'IDXFINANCE', 'nama': 'Keuangan', 'tanggal': '2026-11-25', 'close': 1200, 'pct_vs_sma': -3.0}],
            },
            'tickers': {
                'BBCA': {
                    'prices': [
                        {
                            'date': f'2026-11-{i:02d}',
                            'open': 5800 + i * 5,
                            'high': 5850 + i * 5,
                            'low': 5750 + i * 5,
                            'close': 5820 + i * 5,
                            'value': 500e9,
                            'frequency': 15000,
                            'foreignbuy': 250e9,
                            'foreignsell': 180e9,
                        }
                        for i in range(1, 26)
                    ],
                    'brokerTrades': {},
                }
            },
        }
        cong = {
            'groups': [
                {'id': 'djarum', 'name': 'Djarum', 'lead': 'Hartono', 'sectorFocus': 'Bank', 'tickers': ['BBCA']},
                {'id': 'bumn_bank', 'name': 'BUMN Bank', 'lead': 'BUMN', 'sectorFocus': 'Bank', 'tickers': ['BBRI']},
            ],
            'aliases': {},
        }
        payload = build_market_pulse(
            mcp_store=mcp_store,
            legacy_ihsg={'records': []},
            radar_payload={'candidates': [], 'dataAsOf': '2026-11-25'},
            bandar_intel={'items': []},
            conglomerates_cfg=cong,
        )
        sent = payload['sentiment']
        self.assertIsNotNone(sent['score'])
        self.assertTrue(0 <= sent['score'] <= 100)
        self.assertEqual(len(sent['components']), 6)
        for comp in sent['components']:
            self.assertTrue(0 <= comp['score'] <= 100)
        self.assertTrue(len(sent['reading']) >= 1)

        acc = payload['foreignVsRetail']['accumDist']
        self.assertEqual(acc['foreignTopBuy'][0]['ticker'], 'BBCA')
        self.assertEqual(acc['domesticTopSell'][0]['ticker'], 'BBCA')
        self.assertEqual(len(payload['conglomerates']['groups']), 2)
        self.assertEqual(payload['conglomerates']['groups'][0]['id'], 'djarum')

    def test_build_market_pulse_on_live_archive_reconciles_with_no_nans(self) -> None:
        raw_dir = ROOT / 'data' / 'raw'
        mcp_store = json.loads((raw_dir / 'mcp_store.json').read_text(encoding='utf-8'))
        legacy_ihsg = json.loads((raw_dir / 'ihsg.json').read_text(encoding='utf-8'))
        radar_payload = json.loads((ROOT / 'data' / 'radar.json').read_text(encoding='utf-8'))
        bandar_intel = json.loads((ROOT / 'data' / 'bandar_intel.json').read_text(encoding='utf-8'))
        cong = json.loads((raw_dir / 'conglomerates.json').read_text(encoding='utf-8'))

        payload = build_market_pulse(
            mcp_store=mcp_store,
            legacy_ihsg=legacy_ihsg,
            radar_payload=radar_payload,
            bandar_intel=bandar_intel,
            conglomerates_cfg=cong,
        )
        self.assertEqual(payload['schemaVersion'], '1.0.0')
        self.assertEqual(len(payload['sentiment']['series']), 40)
        self.assertTrue(len(payload['liquidity']['dailySeries']) >= 30)
        self.assertTrue(len(payload['conglomerates']['groups']) >= 10)
        # Ensure ownerProxy explicitly preserves null for unsynced KSEI >=5% registry
        self.assertIsNone(payload['ownerProxy']['ksei5PctChanges'])

    def test_unsorted_prices_and_zero_foreign_netral(self) -> None:
        out = build_market_pulse(
            mcp_store={
                'ihsg': [{'date': '2026-12-01', 'close': 7100, 'value': 1e13, 'foreignbuy': 1e12, 'foreignsell': 1e12}],
                'scans': {'tickAsingBuy': [{'symbol': 'BBCA', 'net_rp': 0, 'nilai_total_rp': 1e11}]},
                'tickers': {
                    'BBCA': {
                        'prices': [
                            {'date': '2026-12-02', 'close': 9900, 'value': 2e11},
                            {'date': '2026-12-01', 'close': 9000, 'value': 1e11},
                        ],
                    },
                },
            },
            legacy_ihsg={'records': []},
            radar_payload={'candidates': [], 'dataAsOf': '2026-12-02'},
            bandar_intel={'items': []},
            conglomerates_cfg={'groups': [{'id': 'g1', 'name': 'G1', 'lead': 'L1', 'tickers': ['BBCA']}], 'aliases': {}},
        )
        self.assertEqual(out['conglomerates']['groups'][0]['avgChangePct'], 10.0)
        self.assertEqual(out['foreignVsRetail']['netExplorer']['rows'][0]['dominantSide'], 'NETRAL')


if __name__ == '__main__':
    unittest.main()
