"""Tests for scripts/bandar_contract.py and scripts/build_bandar_intel.py."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / 'scripts'
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))


class TestBandarIntelBuilder(unittest.TestCase):
    def test_build_bandar_intel_validates_contract_and_covers_universe(self) -> None:
        import bandar_contract  # noqa: PLC0415
        import build_bandar_intel  # noqa: PLC0415

        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / 'bandar_intel.json'
            payload = build_bandar_intel.build_bandar_intel(
                raw_dir=ROOT / 'data' / 'raw',
                decisions_path=ROOT / 'data' / 'decisions.json',
                radar_path=ROOT / 'data' / 'radar.json',
                out_path=out_path,
            )
            bandar_contract.validate_bandar_intel(payload)
            self.assertEqual(payload['schemaVersion'], '1.0.0')
            self.assertEqual(payload['rulesVersion'], 'bandar-2.0.0')
            self.assertGreaterEqual(len(payload['items']), 45)
            by_ticker = {x['ticker']: x for x in payload['items']}
            # ASII should have a valid 21D campaign & core accumulator AK
            self.assertIn('ASII', by_ticker)
            asii = by_ticker['ASII']
            self.assertIsNotNone(asii['campaign']['leader'])
            self.assertIn(asii['flowPulse']['phase'], {'ACCELERATING', 'FADING', 'REVERSING', 'UNAVAILABLE'})
            self.assertTrue(len(asii['insights']) >= 1)
            self.assertIn('confluence2x', asii)
            self.assertIn('reportSummary', asii)
            self.assertIn('screenerDefinitions', payload)
            self.assertIn('confluence2xCount', payload['summary'])
            # Payload must remain compact enough for Vercel static budget (52 KB gzip across 67 tickers)
            self.assertLess(out_path.stat().st_size, 768 * 1024)


if __name__ == '__main__':
    unittest.main()
