"""Turn ids and Lock instants, per ticket #7 and #24 item 1, and the federal holidays sources shift around."""

import unittest
from datetime import UTC, date, datetime

from game.clock import federal_holidays, is_federal_holiday, lock_at, turn_id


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


class FederalHolidayTest(unittest.TestCase):
    def test_2026_has_the_eleven_opm_holidays(self):
        self.assertEqual(sorted(federal_holidays(2026)), [
            date(2026, 1, 1), date(2026, 1, 19), date(2026, 2, 16), date(2026, 5, 25), date(2026, 6, 19),
            date(2026, 7, 3), date(2026, 9, 7), date(2026, 10, 12), date(2026, 11, 11), date(2026, 11, 26),
            date(2026, 12, 25),
        ])

    def test_a_weekend_holiday_is_observed_on_the_nearest_weekday(self):
        self.assertTrue(is_federal_holiday(date(2021, 12, 31)))
        self.assertTrue(is_federal_holiday(date(2022, 12, 26)))
        self.assertTrue(is_federal_holiday(date(2027, 7, 5)))
        self.assertFalse(is_federal_holiday(date(2021, 12, 27)))

    def test_juneteenth_counts_from_2021(self):
        self.assertFalse(is_federal_holiday(date(2020, 6, 19)))
        self.assertTrue(is_federal_holiday(date(2021, 6, 18)))

    def test_inauguration_day_follows_a_presidential_election(self):
        self.assertTrue(is_federal_holiday(date(2009, 1, 20)))
        self.assertTrue(is_federal_holiday(date(2021, 1, 20)))
        self.assertFalse(is_federal_holiday(date(2022, 1, 20)))
        self.assertEqual(len(federal_holidays(2021)), 12)

    def test_inauguration_day_moves_from_a_sunday_but_not_from_a_saturday(self):
        self.assertTrue(is_federal_holiday(date(1985, 1, 21)))
        self.assertFalse(is_federal_holiday(date(2029, 1, 19)))
        self.assertFalse(is_federal_holiday(date(2029, 1, 22)))


if __name__ == "__main__":
    unittest.main()
