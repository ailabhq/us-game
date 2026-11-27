"""Turn ids and Lock instants, per ticket #7 and #24 item 1."""

import unittest
from datetime import UTC, datetime

from game.clock import lock_at, turn_id


def utc(text):
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


class ClockTest(unittest.TestCase):
    def test_turn_is_the_et_iso_week(self):
        self.assertEqual(turn_id(utc("2026-12-01T12:00")), "2026-W49")
        self.assertEqual(lock_at("2026-W49"), utc("2026-11-30T05:00"))
        self.assertEqual(lock_at("2026-W50"), utc("2026-12-07T05:00"))

    def test_turn_changes_at_monday_midnight_et_not_utc(self):
        self.assertEqual(turn_id(utc("2026-12-07T04:59:59")), "2026-W49")
        self.assertEqual(turn_id(utc("2026-12-07T05:00")), "2026-W50")

    def test_march_2027_dst_week(self):
        self.assertEqual(lock_at("2027-W10"), utc("2027-03-08T05:00"))
        self.assertEqual(lock_at("2027-W11"), utc("2027-03-15T04:00"))
        self.assertEqual(turn_id(utc("2027-03-15T03:59:59")), "2027-W10")
        self.assertEqual(turn_id(utc("2027-03-15T04:00")), "2027-W11")

    def test_november_2027_dst_week(self):
        self.assertEqual(lock_at("2027-W44"), utc("2027-11-01T04:00"))
        self.assertEqual(lock_at("2027-W45"), utc("2027-11-08T05:00"))
        self.assertEqual(turn_id(utc("2027-11-08T04:59:59")), "2027-W44")
        self.assertEqual(turn_id(utc("2027-11-08T05:00")), "2027-W45")

    def test_w53_year_boundary(self):
        self.assertEqual(turn_id(utc("2027-01-01T12:00")), "2026-W53")
        self.assertEqual(lock_at("2026-W53"), utc("2026-12-28T05:00"))
        self.assertEqual(turn_id(utc("2027-01-04T04:59:59")), "2026-W53")
        self.assertEqual(turn_id(utc("2027-01-04T05:00")), "2027-W01")
        self.assertEqual(lock_at("2027-W01"), utc("2027-01-04T05:00"))

    def test_a_week_the_iso_year_lacks_is_refused(self):
        with self.assertRaises(ValueError):
            lock_at("2025-W53")


if __name__ == "__main__":
    unittest.main()
