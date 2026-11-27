"""The first-Print ledger: record, errata and as_of, through the API and the `ledger record` command."""

import contextlib
import io
import json
import math
import tempfile
import unittest
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from game.__main__ import main
from game.ledger import LEDGER_DIR, Conflict, Ledger, path_for
from game.model import Adjustment, Cadence, Evidence, Month, Place, Print, Series, Week

SERIES = Series("LASST390000000000003", "test", Place("state", "39", "Ohio", "OH"), "percent", 1,
                Adjustment.SA, Cadence.MONTHLY, 11_800_000)
GAS = Series("EIA-TEST", "test", Place("state", "CA", "California", "CA"), "dollars per gallon", 3,
             Adjustment.NSA, Cadence.WEEKLY, 39_000_000, week_ends="Monday")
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

    def test_a_non_finite_value_is_refused(self):
        for value in (math.nan, math.inf, -math.inf):
            with self.subTest(value=value), self.assertRaises(ValueError):
                p(Month(2026, 10), value)

    def test_a_first_print_with_a_notice_is_refused(self):
        ledger = Ledger.load(self.path)
        with self.assertRaises(ValueError):
            ledger.record(replace(p(Month(2026, 10), 4.3), notice="https://example.invalid/notice"))
        self.assertIsNone(ledger.current(Month(2026, 10)))

    def test_a_void_over_a_void_with_another_reason_is_refused(self):
        ledger = Ledger.load(self.path)
        ledger.record(p(Month(2025, 10), None, void="footnote X"))
        self.assertFalse(ledger.record(p(Month(2025, 10), None, seen=T1, void="footnote X")))
        with self.assertRaises(Conflict):
            ledger.record(p(Month(2025, 10), None, seen=T1, void="release cancelled"))
        self.assertEqual(ledger.current(Month(2025, 10)).void, "footnote X")

    def test_load_refuses_an_erratum_seen_at_the_same_instant_as_the_version_before(self):
        text = self.path.read_text().replace('"prints": []', '"prints": [\n'
            '{"period": "2026-10", "value": 4.3, "release": "r", "first_seen_at": "2026-11-20T15:00:00Z"},\n'
            '{"period": "2026-10", "value": 4.4, "release": "r", "first_seen_at": "2026-11-20T15:00:00Z", '
            '"notice": "https://example.invalid/notice"}]')
        self.path.write_text(text)
        with self.assertRaises(ValueError):
            Ledger.load(self.path)


class EvidenceTest(unittest.TestCase):
    PAGE = Evidence("https://example.invalid/page", "ab" * 32, T0)

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.path = path_for(self.dir, SERIES.id)

    def test_prints_from_one_page_share_one_evidence_object(self):
        ledger = Ledger(SERIES)
        ledger.record(replace(p(Month(2026, 9), 4.2), evidence=self.PAGE))
        ledger.record(replace(p(Month(2026, 10), 4.3), evidence=self.PAGE))
        ledger.save(self.path)
        doc = json.loads(self.path.read_text())
        self.assertEqual(doc["evidence"], {self.PAGE.sha256: {"url": self.PAGE.url, "fetched_at": "2026-11-20T15:00:00Z"}})
        self.assertEqual({x["evidence"] for x in doc["prints"]}, {self.PAGE.sha256})
        self.assertEqual(Ledger.load(self.path).current(Month(2026, 10)).evidence, self.PAGE)

    def test_the_same_page_bytes_fetched_again_keep_the_first_url_and_fetch_time(self):
        ledger = Ledger(SERIES)
        ledger.record(replace(p(Month(2026, 9), 4.2), evidence=self.PAGE))
        again = Evidence("https://example.invalid/mirror", self.PAGE.sha256, T1)
        ledger.record(replace(p(Month(2026, 10), 4.3), evidence=again))
        self.assertEqual(ledger.current(Month(2026, 10)).evidence, self.PAGE)

    def test_load_refuses_a_print_citing_evidence_the_file_lacks(self):
        ledger = Ledger(SERIES)
        ledger.record(replace(p(Month(2026, 10), 4.3), evidence=self.PAGE))
        ledger.save(self.path)
        self.path.write_text(self.path.read_text().replace(f'"evidence": "{self.PAGE.sha256}"', '"evidence": "' + "cd" * 32 + '"'))
        with self.assertRaisesRegex(ValueError, "cites evidence"):
            Ledger.load(self.path)

    def test_load_refuses_evidence_no_print_cites(self):
        ledger = Ledger(SERIES)
        ledger.record(replace(p(Month(2026, 10), 4.3), evidence=self.PAGE))
        ledger.save(self.path)
        self.path.write_text(self.path.read_text().replace(f', "evidence": "{self.PAGE.sha256}"', ""))
        with self.assertRaisesRegex(ValueError, "no Print cites"):
            Ledger.load(self.path)

    def test_every_committed_ledger_saves_back_to_the_same_bytes(self):
        files = sorted(LEDGER_DIR.glob("*.json")) + sorted((Path(__file__).parents[1] / "fixtures/game/ledger").glob("*.json"))
        self.assertGreater(len(files), 19)
        for f in files:
            with self.subTest(f.name):
                Ledger.load(f).save(self.path)
                self.assertEqual(self.path.read_bytes(), f.read_bytes())


class WeekEndingTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.path = path_for(self.dir, GAS.id)
        Ledger(GAS).save(self.path)

    def gas(self, ending, value=2.445):
        return Print(GAS.id, Week(ending), value, None, "eia-test", T0)

    def test_a_week_ending_on_the_series_weekday_is_recorded_and_persists(self):
        ledger = Ledger.load(self.path)
        self.assertTrue(ledger.record(self.gas(date(2026, 11, 23))))
        ledger.save(self.path)
        reloaded = Ledger.load(self.path)
        self.assertEqual(reloaded.series.week_ends, "Monday")
        self.assertEqual(reloaded.current(Week(date(2026, 11, 23))).value, 2.445)

    def test_a_week_ending_on_another_weekday_is_refused(self):
        ledger = Ledger.load(self.path)
        for ending in (date(2026, 11, 25), date(2026, 11, 28)):
            with self.subTest(ending=ending), self.assertRaises(ValueError):
                ledger.record(self.gas(ending))
        self.assertEqual(ledger.versions, {})

    def test_load_refuses_a_week_ending_on_another_weekday(self):
        text = self.path.read_text().replace('"prints": []', '"prints": [\n'
            '{"period": "2026-11-25", "value": 2.445, "release": "r", "first_seen_at": "2026-11-24T15:00:00Z"}]')
        self.path.write_text(text)
        with self.assertRaises(ValueError):
            Ledger.load(self.path)

    def test_a_weekly_series_must_name_its_week_ending_day(self):
        with self.assertRaises(ValueError):
            replace(GAS, week_ends=None)
        with self.assertRaises(ValueError):
            replace(GAS, week_ends="Funday")
        with self.assertRaises(ValueError):
            replace(SERIES, week_ends="Monday")

    def test_the_command_refuses_a_wednesday_and_leaves_the_file(self):
        before = self.path.read_bytes()
        argv = ["ledger", "record", GAS.id, "2026-11-25", "2.445", "--ledger", str(self.dir), "--now", "2026-11-25T15:00Z"]
        with self.assertRaises(SystemExit) as exit_, contextlib.redirect_stdout(io.StringIO()):
            main(argv)
        self.assertIn("Monday", str(exit_.exception.code))
        self.assertEqual(self.path.read_bytes(), before)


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

    def test_a_non_finite_value_exits_non_zero_and_leaves_the_file(self):
        before = self.path.read_bytes()
        for value in ("nan", "inf", "Infinity"):
            err = io.StringIO()
            with self.subTest(value=value), self.assertRaises(SystemExit) as exit_, contextlib.redirect_stderr(err):
                self.run_cli("2026-10", value)
            self.assertNotEqual(exit_.exception.code, 0)
            self.assertIn("finite", err.getvalue())
        self.assertEqual(self.path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
