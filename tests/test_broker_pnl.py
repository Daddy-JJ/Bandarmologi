from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))

from broker_pnl_engine import build_broker_pnl_and_charts, compute_window_broker_pnl  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]


class TestBrokerPnlEngine(unittest.TestCase):
    def test_realized_floating_pnl_and_null_close_safety(self) -> None:
        # Broker bought 1000 lots @ 1000 (100M) and sold 400 lots @ 1100 (44M) -> net +600 lots, netVal +56M
        # matched = 400 lots -> realized = 400 * 100 * (1100 - 1000) = +4,000,000
        # lastClose = 1050 -> floating on net +600 lots vs avgBuy 1000 = 600 * 100 * (1050 - 1000) = +3,000,000
        rows_by_date = {
            '2026-12-14': [
                {
                    'broker_code': 'AK',
                    'broker_type': 'BROKER_TYPE_FOREIGN',
                    'buy_value': 100_000_000,
                    'buy_lot': 1000,
                    'sell_value': 44_000_000,
                    'sell_lot': 400,
                    'net_value': 56_000_000,
                    'net_lot': 600,
                }
            ]
        }
        res = compute_window_broker_pnl(['2026-12-14'], rows_by_date, last_close=1050.0)
        self.assertEqual(len(res), 1)
        ak = res[0]
        self.assertEqual(ak['code'], 'AK')
        self.assertEqual(ak['realizedPnl'], 4_000_000)
        self.assertEqual(ak['floatingPnl'], 3_000_000)
        self.assertEqual(ak['totalPnl'], 7_000_000)
        self.assertEqual(ak['avgBuy'], 1000.0)
        self.assertEqual(ak['avgSell'], 1100.0)

        # Missing lastClose -> floatingPnl MUST be None, never fake 0
        res_no_close = compute_window_broker_pnl(['2026-12-14'], rows_by_date, last_close=None)
        self.assertIsNone(res_no_close[0]['floatingPnl'])
        self.assertEqual(res_no_close[0]['realizedPnl'], 4_000_000)

    def test_build_broker_pnl_and_charts_on_live_mcp_store(self) -> None:
        raw_dir = ROOT / 'data' / 'raw'
        mcp_store = json.loads((raw_dir / 'mcp_store.json').read_text(encoding='utf-8'))
        cong = json.loads((raw_dir / 'conglomerates.json').read_text(encoding='utf-8'))
        bandar_intel = json.loads((ROOT / 'data' / 'bandar_intel.json').read_text(encoding='utf-8'))

        out = build_broker_pnl_and_charts(
            mcp_store=mcp_store,
            bandar_intel=bandar_intel,
            conglomerates_cfg=cong,
        )
        self.assertEqual(out['schemaVersion'], '1.0.0')
        bbca = out['tickers'].get('BBCA')
        self.assertIsNotNone(bbca)
        self.assertTrue(len(bbca['candles']) >= 60)
        # Candle tuple format: [date, o, h, l, c, vol, fnet, domCode]
        self.assertEqual(len(bbca['candles'][-1]), 8)
        self.assertIn(bbca['candles'][-1][7], ('F', 'D', 'N', None))
        self.assertEqual(bbca['meta']['grup'], 'Djarum / Hartono')
        w1_rows = bbca['pnl']['windows']['1D']['rows']
        self.assertTrue(len(w1_rows) >= 1)
        self.assertTrue(any((r.get('totalPnl') or 0) > 0 for r in w1_rows))


if __name__ == '__main__':
    unittest.main()
