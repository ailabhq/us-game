"""The shared helpers: where the copies in each module disagreed is where these tests look."""

import os
import tempfile
import unittest
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from game.common import instant_exact, instant_ms, parse_instant, read_json, write_bytes, write_json, write_new

EST = timezone(timedelta(hours=-5))


class ParseInstantTest(unittest.TestCase):
    def test_z_and_an_offset_are_the_same_instant(self):
        self.assertEqual(parse_instant("2026-12-07T10:00:00Z"), parse_instant("2026-12-07T05:00:00-05:00"))

    def test_a_time_with_no_zone_is_refused_because_it_would_mean_a_different_instant_on_each_machine(self):
        for text in ("2026-12-07T05:00:00", "2026-12-07"):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "needs a time zone"):
                parse_instant(text)

    def test_text_that_is_not_an_instant_is_a_value_error_whatever_its_type(self):
        for bad in ("yesterday", "", None, 5, ["2026-12-07T05:00Z"]):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "is not an ISO instant"):
                parse_instant(bad)

    def test_the_error_names_where_the_text_came_from(self):
        with self.assertRaisesRegex(ValueError, r"^players.json: ada retired_at: 5 is not an ISO instant"):
            parse_instant(5, "players.json: ada retired_at")
        with self.assertRaisesRegex(ValueError, r"^x\.json: '2026-12-07T05:00' needs a time zone"):
            parse_instant("2026-12-07T05:00", "x.json")


class FormatInstantTest(unittest.TestCase):
    def test_ms_has_one_width_for_a_whole_second_and_a_fraction(self):
        self.assertEqual(instant_ms(datetime(2026, 12, 7, 5, tzinfo=UTC)), "2026-12-07T05:00:00.000Z")
        self.assertEqual(instant_ms(datetime(2026, 12, 7, 5, 0, 0, 123_000, tzinfo=UTC)), "2026-12-07T05:00:00.123Z")

    def test_ms_cuts_finer_time_rather_than_rounding_it_up_into_the_next_second(self):
        self.assertEqual(instant_ms(datetime(2026, 12, 7, 4, 59, 59, 999_999, tzinfo=UTC)), "2026-12-07T04:59:59.999Z")

    def test_ms_text_sorts_as_the_instants_do_which_is_how_the_worker_compares_them(self):
        times = [datetime(2026, 12, 7, 5, tzinfo=UTC) + timedelta(milliseconds=ms) for ms in (0, 1, 999, 1000, 61_001)]
        self.assertEqual(sorted(map(instant_ms, reversed(times))), [instant_ms(t) for t in times])

    def test_both_read_an_offset_as_the_utc_instant(self):
        t = datetime(2026, 12, 7, 0, 0, tzinfo=EST)
        self.assertEqual((instant_ms(t), instant_exact(t)), ("2026-12-07T05:00:00.000Z", "2026-12-07T05:00:00Z"))

    def test_exact_writes_a_fraction_only_when_there_is_one_and_never_rounds_it(self):
        self.assertEqual(instant_exact(datetime(2026, 12, 7, 5, tzinfo=UTC)), "2026-12-07T05:00:00Z")
        t = datetime(2026, 12, 7, 5, 0, 0, 123_456, tzinfo=UTC)
        self.assertEqual(instant_exact(t), "2026-12-07T05:00:00.123456Z")
        self.assertEqual(parse_instant(instant_exact(t)), t)

    def test_ms_loses_what_exact_keeps_which_is_why_a_print_is_stored_with_exact(self):
        t = datetime(2026, 12, 7, 5, 0, 0, 400, tzinfo=UTC)
        self.assertGreater(t, datetime(2026, 12, 7, 5, tzinfo=UTC))
        self.assertEqual(parse_instant(instant_ms(t)), datetime(2026, 12, 7, 5, tzinfo=UTC))
        self.assertEqual(parse_instant(instant_exact(t)), t)


class FilesTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.dir / "a" / "doc.json"

    def test_a_write_makes_the_folder_and_leaves_no_temporary_file(self):
        self.assertTrue(write_json(self.path, {"b": 1, "a": "é"}))
        self.assertEqual(self.path.read_text(encoding="utf-8"), '{"b":1,"a":"é"}\n')
        self.assertEqual([p.name for p in self.path.parent.iterdir()], ["doc.json"])

    def test_the_same_bytes_again_write_nothing(self):
        write_bytes(self.path, b"x")
        before = self.path.stat().st_mtime_ns
        self.assertFalse(write_bytes(self.path, b"x"))
        self.assertEqual(self.path.stat().st_mtime_ns, before)

    def test_a_replace_that_fails_leaves_the_old_file_whole_and_no_temporary_file(self):
        write_bytes(self.path, b"old")
        with mock.patch.object(os, "replace", side_effect=OSError("injected")), self.assertRaises(OSError):
            write_bytes(self.path, b"new")
        self.assertEqual(self.path.read_bytes(), b"old")
        self.assertEqual([p.name for p in self.path.parent.iterdir()], ["doc.json"])

    def test_write_new_never_replaces_a_file_that_is_there(self):
        write_new(self.path, b"first")
        with self.assertRaises(FileExistsError):
            write_new(self.path, b"second")
        self.assertEqual(self.path.read_bytes(), b"first")
        self.assertEqual([p.name for p in self.path.parent.iterdir()], ["doc.json"])

    def test_a_file_that_is_not_json_is_a_value_error_naming_it(self):
        self.path.parent.mkdir()
        self.path.write_text("{", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "doc.json: not JSON"):
            read_json(self.path)


if __name__ == "__main__":
    unittest.main()
