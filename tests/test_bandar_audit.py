import unittest
from scripts.adimology_engine import resolve_campaign, evaluate_ticker
from tests.test_adimology_engine import bdays, broker, bar

class Audit(unittest.TestCase):
    def test_missing_denominator_fails_closed(self):
        days = bdays(count=21)
        self.assertIsNone(resolve_campaign([broker('AA', days)], days, 1000)['leader'])

    def test_under_cost_blocks_green(self):
        days = bdays(count=30)
        row = evaluate_ticker('TEST', [bar(d, 970, vol=1000000) for d in days], [broker('AA', days, price=1000)])
        self.assertIn('BANDAR_UNDERWATER', row['flags'])
        self.assertNotEqual(row['verdict'], 'TARGET_TRACKABLE')

    def test_invalid_levels_are_not_published(self):
        days = bdays(count=30)
        row = evaluate_ticker('TEST', [bar(d, 1200) for d in days], [broker('AA', days, price=1000)])
        self.assertIsNone(row['targets']['R1'])
