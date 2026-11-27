"""The first-Print ledger: record, errata and as_of, through the API and the `ledger record` command."""

import contextlib
import io
import tempfile
import unittest
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

from game.__main__ import main
from game.ledger import Conflict, Ledger, path_for
from game.model import Adjustment, Cadence, Month, Place, Print, Series

SERIES = Series("LASST390000000000003", "test", Place("state", "39", "Ohio", "OH"), "percent", 1,
                Adjustment.SA, Cadence.MONTHLY, 11_800_000)
T0 = datetime(2026, 11, 20, 15, 0, tzinfo=UTC)
T1 = datetime(2026, 12, 18, 15, 0, tzinfo=UTC)


def p(period, value, seen=T0, void=None):
    return Print(SERIES.id, period, value, void, "laus-test", seen)


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.path = path_for(self.dir, SERIES.id)
        Ledger(SERIES).save(self.path)

    def reload(self, ledger):
        ledger.save(self.path)
        return Ledger.load(self.path)

    def test_a_first_print_is_recorded_and_persists(self):
        ledger = Ledger.load(self.path)
        self.assertTrue(ledger.record(p(Month(2026, 10), 4.3)))
        self.assertEqual(self.reload(ledger).as_of(T0), [p(Month(2026, 10), 4.3)])

    def test_same_value_twice_is_a_no_op(self):
        ledger = Ledger.load(self.path)
        ledger.record(p(Month(2026, 10), 4.3))
        self.assertFalse(ledger.record(p(Month(2026, 10), 4.3, seen=T1)))
        self.assertEqual(self.reload(ledger).current(Month(2026, 10)).first_seen_at, T0)

    def test_second_different_value_is_refused(self):
        ledger = Ledger.load(self.path)
        ledger.record(p(Month(2026, 10), 4.3))
        ledger.record(p(Month(2026, 9), None, void="footnote X"))
        with self.assertRaises(Conflict):
            ledger.record(p(Month(2026, 10), 4.4, seen=T1))
        with self.assertRaises(Conflict):
            ledger.record(p(Month(2026, 9), 4.2, seen=T1))
        self.assertEqual(ledger.current(Month(2026, 10)).value, 4.3)
        self.assertEqual(ledger.current(Month(2026, 9)).void, "footnote X")

    def test_errata_replaces_and_records_the_notice(self):
        ledger = Ledger.load(self.path)
        ledger.record(p(Month(2026, 10), 4.3))
        notice = "https://www.bls.gov/bls/errata/laus-errata-2026-12.htm"
        ledger.errata(p(Month(2026, 10), 4.4, seen=T1), notice)

        reloaded = self.reload(ledger)
        current = reloaded.current(Month(2026, 10))
        self.assertEqual((current.value, current.notice), (4.4, notice))
        self.assertEqual([x.value for x in reloaded.as_of(T1 - timedelta(seconds=1))], [4.3])
        self.assertEqual(ledger.record(p(Month(2026, 10), 4.4, seen=T1 + timedelta(days=1))), False)

    def test_errata_needs_a_print_to_correct(self):
        ledger = Ledger.load(self.path)
        with self.assertRaises(Conflict):
            ledger.errata(p(Month(2026, 10), 4.4, seen=T1), "https://example.invalid/notice")

    def test_a_discontinued_series_keeps_its_notice_through_save_and_load(self):
        notice = "https://www.bls.gov/lau/notices/discontinued.htm"
        self.assertIsNone(Ledger.load(self.path).series.discontinued)
        Ledger(replace(SERIES, discontinued=notice)).save(self.path)
        self.assertEqual(Ledger.load(self.path).series.discontinued, notice)

    def test_as_of_includes_a_print_from_its_first_seen_instant(self):
        ledger = Ledger.load(self.path)
        ledger.record(p(Month(2026, 10), 4.3, seen=T0))
        ledger.record(p(Month(2026, 11), 4.5, seen=T1))
        tick = timedelta(microseconds=1)
        self.assertEqual(ledger.as_of(T0 - tick), [])
        self.assertEqual([x.period for x in ledger.as_of(T0)], [Month(2026, 10)])
        self.assertEqual([x.period for x in ledger.as_of(T1 - tick)], [Month(2026, 10)])
        self.assertEqual([x.period for x in ledger.as_of(T1)], [Month(2026, 10), Month(2026, 11)])

    def test_load_refuses_a_second_version_without_a_notice(self):
        text = self.path.read_text().replace('"prints": []', '"prints": [\n'
            '{"period": "2026-10", "value": 4.3, "release": "r", "first_seen_at": "2026-11-20T15:00:00Z"},\n'
            '{"period": "2026-10", "value": 4.4, "release": "r", "first_seen_at": "2026-12-18T15:00:00Z"}]')
        self.path.write_text(text)
        with self.assertRaises(ValueError):
            Ledger.load(self.path)


class LedgerRecordCommandTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.path = path_for(self.dir, SERIES.id)
        Ledger(SERIES).save(self.path)

    def run_cli(self, *args):
        argv = ["ledger", "record", SERIES.id, *args, "--ledger", str(self.dir), "--now", "2026-11-20T15:00Z"]
        with contextlib.redirect_stdout(io.StringIO()):
            return main(argv)

    def test_a_conflicting_value_exits_non_zero_and_leaves_the_file(self):
        self.assertEqual(self.run_cli("2026-10", "4.3"), 0)
        before = self.path.read_bytes()
        with self.assertRaises(SystemExit) as exit_, contextlib.redirect_stderr(io.StringIO()):
            self.run_cli("2026-10", "4.4")
        self.assertNotEqual(exit_.exception.code, 0)
        self.assertEqual(self.path.read_bytes(), before)

    def test_the_same_value_again_leaves_the_file(self):
        self.run_cli("2026-10", "4.3")
        before = self.path.read_bytes()
        self.assertEqual(self.run_cli("2026-10", "4.3"), 0)
        self.assertEqual(self.path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
