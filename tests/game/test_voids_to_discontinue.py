"""A source's VOIDS_TO_DISCONTINUE: the CLI discontinues a Series after that many Voids in a row."""

import tempfile
import unittest
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

from game.__main__ import _record_all
from game.model import Adjustment, Cadence, Month, Place, Print, Series

SERIES = Series("X-1", "fake", Place("county", "X-1", "Somewhere", "ST"), "units", 0, Adjustment.NSA,
                Cadence.MONTHLY, 1_000)
AT = datetime(2026, 1, 1, tzinfo=UTC)


def _print(month, value):
    return Print(SERIES.id, month, value, None if value is not None else f"not in {month}", f"r-{month}", AT, None)


def _months(n, start=Month(2026, 1)):
    out = [start]
    for _ in range(n - 1):
        out.append(out[-1].next())
    return out


class VoidsToDiscontinueTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def record(self, prints, n, declared=SERIES):
        source = SimpleNamespace(SERIES=[declared], **({} if n is None else {"VOIDS_TO_DISCONTINUE": n}))
        changed, new, _ = _record_all(self.dir, source, prints)
        for path, led in changed:
            led.save(path)
        return changed, new

    def test_without_the_attribute_every_void_is_recorded_and_the_header_stays_declared(self):
        months = _months(6)
        changed, new = self.record([_print(months[0], 5.0)] + [_print(m, None) for m in months[1:]], None)
        self.assertEqual((new, changed[0][1].series), (6, SERIES))

    def test_after_n_voids_the_series_is_discontinued_and_takes_no_further_void(self):
        months = _months(6)
        changed, new = self.record([_print(months[0], 5.0)] + [_print(m, None) for m in months[1:]], 3)
        led = changed[0][1]
        self.assertEqual(new, 4)
        self.assertEqual(led.series.discontinued, "not listed after 2026-01")
        self.assertIsNone(led.current(months[4]))

    def test_a_value_lifts_the_flag_and_a_rerun_changes_nothing(self):
        months = _months(5)
        self.record([_print(months[0], 5.0)] + [_print(m, None) for m in months[1:4]], 3)
        back = [_print(months[4], 7.0)]
        changed, new = self.record(back, 3)
        self.assertEqual((new, changed[0][1].series.discontinued), (1, None))
        self.assertEqual(self.record(back, 3), ([], 0))

        folded = replace(SERIES, discontinued="folded")
        folded = Series(**{**SERIES.__dict__, "discontinued": "folded"})
        months = _months(5)
        changed, _ = self.record([_print(months[0], 5.0)] + [_print(m, None) for m in months[1:]], 3, folded)
        self.assertEqual(changed[0][1].series.discontinued, "folded")


if __name__ == "__main__":
    unittest.main()
