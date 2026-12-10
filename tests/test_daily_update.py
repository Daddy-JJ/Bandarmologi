"""Regression tests for scripts/daily_update.py (exchange calendar, quota guards, fallback behavior)."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / 'scripts'
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import daily_update  # noqa: E402

WIB = timezone(timedelta(hours=7))


class TestDailyUpdate(unittest.TestCase):
    def test_is_exchange_day_respects_weekends_and_holidays(self) -> None:
        self.assertTrue(daily_update.is_exchange_day('2026-12-10', []))
        self.assertFalse(daily_update.is_exchange_day('2026-12-12', []))  # Saturday
        self.assertFalse(daily_update.is_exchange_day('2026-12-13', []))  # Sunday
        self.assertFalse(daily_update.is_exchange_day('2026-12-25', ['2026-12-25']))

    def test_skips_with_zero_calls_when_non_exchange_day_without_catchup(self) -> None:
        called = False

        def probe_fn():
            nonlocal called
            called = True
            return {}

        with tempfile.TemporaryDirectory() as tmp:
            store_path = Path(tmp) / 'mcp_store.json'
            store_path.write_text(json.dumps({'sources': {'eodDate': '2026-12-11', 'brokerTradesDate': '2026-12-11'}}), encoding='utf-8')
            res = daily_update.decide_update_action(
                now_wib=datetime(2026, 12, 12, 18, 0, tzinfo=WIB),
                holidays=[],
                store_path=store_path,
                probe_fn=probe_fn,
            )
            self.assertEqual(res.status, 'skip_non_exchange_day')
            self.assertFalse(res.should_ingest)
            self.assertFalse(called)

    def test_fallback_skips_with_zero_calls_when_today_already_synced(self) -> None:
        called = False

        def probe_fn():
            nonlocal called
            called = True
            return {}

        with tempfile.TemporaryDirectory() as tmp:
            store_path = Path(tmp) / 'mcp_store.json'
            store_path.write_text(
                json.dumps({'sources': {'eodDate': '2026-12-10', 'brokerTradesDate': '2026-12-10', 'tickDate': '2026-12-10'}}),
                encoding='utf-8',
            )
            res = daily_update.decide_update_action(
                now_wib=datetime(2026, 12, 10, 19, 30, tzinfo=WIB),
                holidays=[],
                store_path=store_path,
                probe_fn=probe_fn,
            )
            self.assertEqual(res.status, 'already_synced')
            self.assertFalse(res.should_ingest)
            self.assertFalse(called)

    def test_1800_slot_waits_for_fallback_when_remote_eod_not_ready(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store_path = Path(tmp) / 'mcp_store.json'
            store_path.write_text(
                json.dumps({'sources': {'eodDate': '2026-12-09', 'brokerTradesDate': '2026-12-09'}}),
                encoding='utf-8',
            )
            res = daily_update.decide_update_action(
                now_wib=datetime(2026, 12, 10, 18, 0, tzinfo=WIB),
                holidays=[],
                store_path=store_path,
                probe_fn=lambda: {'eodDate': '2026-12-09', 'brokerTradesDate': '2026-12-09', 'tickDate': '2026-12-09'},
            )
            self.assertEqual(res.status, 'waiting_fallback')
            self.assertFalse(res.should_ingest)

    def test_runs_ingest_when_remote_has_newer_catchup_or_todays_eod(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store_path = Path(tmp) / 'mcp_store.json'
            store_path.write_text(
                json.dumps({'sources': {'eodDate': '2026-12-07', 'brokerTradesDate': '2026-12-07'}}),
                encoding='utf-8',
            )
            res_catchup = daily_update.decide_update_action(
                now_wib=datetime(2026, 12, 10, 7, 0, tzinfo=WIB),
                holidays=[],
                store_path=store_path,
                allow_catchup=True,
                probe_fn=lambda: {'eodDate': '2026-12-09', 'brokerTradesDate': '2026-12-09', 'tickDate': '2026-12-09'},
            )
            self.assertEqual(res_catchup.status, 'sync_catchup')
            self.assertTrue(res_catchup.should_ingest)

            res_today = daily_update.decide_update_action(
                now_wib=datetime(2026, 12, 10, 19, 30, tzinfo=WIB),
                holidays=[],
                store_path=store_path,
                probe_fn=lambda: {'eodDate': '2026-12-10', 'brokerTradesDate': '2026-12-10', 'tickDate': '2026-12-10'},
            )
            self.assertEqual(res_today.status, 'sync_today')
            self.assertTrue(res_today.should_ingest)


if __name__ == '__main__':
    unittest.main()
