"""The EIA gasoline source, on the pages saved in tests/fixtures/game/raw/eia."""

import contextlib
import hashlib
import io
import json
import tempfile
import unittest
from datetime import UTC, date, datetime
from pathlib import Path

from game import raw
from game.__main__ import main
from game.ledger import Ledger, path_for
from game.model import Adjustment, Cadence, Week
from game.sources import eia

PAGES = Path(__file__).parents[1] / "fixtures" / "game" / "raw"
WEB_DATA = Path(__file__).parents[2] / "web" / "data"
FIXTURE_WEEK = Week(date(2026, 11, 23))
NOW = datetime(2026, 11, 27, 18, 0, tzinfo=UTC)


def fixture_page(url):
    return raw.offline(PAGES / "eia")(url)


def every_history_from_california(url):
    if url.startswith("https://www.eia.gov/dnav/pet/hist/"):
        ca = fixture_page(eia.HISTORY_URL.format("SCA"))
        return raw.Raw(url, ca.body, ca.fetched_at)
    return fixture_page(url)


def edited_page(url, old, new):
    page = fixture_page(url)
    text = page.body.decode()
    if old not in text:
        raise AssertionError(f"{old!r} is not in the fixture page")
    return raw.Raw(page.url, text.replace(old, new, 1).encode(), page.fetched_at)


class SeriesTest(unittest.TestCase):
    def test_nine_states_and_ten_metros_weekly_nsa_with_three_decimals(self):
        self.assertEqual(len(eia.SERIES), 19)
        self.assertEqual([s.place.kind for s in eia.SERIES].count("state"), 9)
        self.assertEqual([s.place.kind for s in eia.SERIES].count("metro"), 10)
        for s in eia.SERIES:
            with self.subTest(s.id):
                self.assertEqual((s.source, s.decimals, s.adjustment, s.cadence, s.week_ends),
                                 ("eia", 3, Adjustment.NSA, Cadence.WEEKLY, "Monday"))

    def test_population_comes_from_the_shipped_web_data(self):
        states = {s["abbr"]: s["population"] for s in json.loads((WEB_DATA / "states.json").read_text())}
        metros = {c["id"]: c["population"] for c in json.loads((WEB_DATA / "cities.json").read_text())}
        by_id = {s.id: s for s in eia.SERIES}
        self.assertEqual(by_id["EIA-CA"].population, int(states["CA"]))
        self.assertEqual(by_id["EIA-CLEVELAND"].place.id, "17410")
        self.assertEqual(by_id["EIA-CLEVELAND"].population, int(metros["17410"]))


class FetchLatestTest(unittest.TestCase):
    def test_the_saved_page_gives_19_prices_for_its_latest_week(self):
        prints = eia.fetch_latest(NOW, fixture_page)
        page = fixture_page(eia.LATEST_URL)
        self.assertEqual(sorted(p.series_id for p in prints), sorted(s.id for s in eia.SERIES))
        self.assertEqual({p.period for p in prints}, {FIXTURE_WEEK})
        self.assertEqual({p.release_id for p in prints}, {"eia-2026-11-24"})
        by_id = {p.series_id: p for p in prints}
        self.assertEqual((by_id["EIA-CA"].value, by_id["EIA-SEATTLE"].value, by_id["EIA-HOUSTON"].value),
                         (5.274, 4.768, 3.112))
        for p in prints:
            with self.subTest(p.series_id):
                self.assertEqual(p.value, round(p.value, 3))
                self.assertEqual(p.first_seen_at, page.fetched_at)
                self.assertEqual(p.evidence.sha256, hashlib.sha256(page.body).hexdigest())

    def test_a_not_available_price_is_a_void_print(self):
        def get(url):
            return edited_page(url, '<td width="76" class="Current2">3.112</td>',
                               '<td width="76" class="Current2">NA</td>')

        houston = next(p for p in eia.fetch_latest(NOW, get) if p.series_id == "EIA-HOUSTON")
        self.assertEqual((houston.value, houston.void), (None, "NA (Not Available)"))

    def test_a_page_without_the_price_table_is_refused(self):
        def get(url):
            page = fixture_page(url)
            start, end = page.body.index(b'<th class="Series5">'), page.body.rindex(b"</tr>")
            return raw.Raw(url, page.body[:start] + page.body[end:], page.fetched_at)

        with self.assertRaisesRegex(ValueError, "no weekly price table"):
            eia.fetch_latest(NOW, get)

    def test_a_page_missing_an_area_is_refused(self):
        def get(url):
            return edited_page(url, ">Seattle<", ">Tacoma<")

        with self.assertRaisesRegex(ValueError, "no row for Seattle"):
            eia.fetch_latest(NOW, get)


class ReleaseTimeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.backfilled = eia.backfill(NOW, every_history_from_california)

    def test_before_april_2025_a_week_is_released_on_its_monday_at_17_et(self):
        holidays = {}
        self.assertEqual(eia.release_for(date(2024, 1, 15), holidays).at, datetime(2024, 1, 15, 22, 0, tzinfo=UTC))
        self.assertEqual(eia.release_for(date(2024, 7, 8), holidays).at, datetime(2024, 7, 8, 21, 0, tzinfo=UTC))
        self.assertEqual(eia.release_for(date(2025, 3, 31), holidays).id, "eia-2025-03-31")

    def test_from_the_week_of_7_april_2025_a_week_is_released_on_tuesday_at_10_et(self):
        r = eia.release_for(date(2025, 4, 7), {})
        self.assertEqual((r.id, r.at), ("eia-2025-04-08", datetime(2025, 4, 8, 14, 0, tzinfo=UTC)))

    def test_backfill_rebuilds_first_seen_at_from_the_release_time(self):
        prints = {(p.series_id, p.period): p for p in self.backfilled}
        old = prints[("EIA-CA", Week(date(2024, 1, 15)))]
        self.assertEqual((old.value, old.release_id, old.first_seen_at),
                         (4.339, "eia-2024-01-15", datetime(2024, 1, 15, 22, 0, tzinfo=UTC)))
        new = prints[("EIA-CA", Week(date(2026, 3, 9)))]
        self.assertEqual((new.release_id, new.first_seen_at), ("eia-2026-03-10", datetime(2026, 3, 10, 14, 0, tzinfo=UTC)))
        holiday = prints[("EIA-CA", Week(date(2026, 1, 19)))]
        self.assertEqual((holiday.release_id, holiday.first_seen_at),
                         ("eia-2026-01-21", datetime(2026, 1, 21, 15, 0, tzinfo=UTC)))

    def test_backfill_reads_the_whole_history_page(self):
        weeks = sorted(p.period for p in self.backfilled if p.series_id == "EIA-CA")
        self.assertEqual((len(weeks), weeks[0], weeks[-1]), (1384, Week(date(2000, 5, 22)), FIXTURE_WEEK))
        self.assertEqual({w.ending.weekday() for w in weeks}, {0})


class ScheduleTest(unittest.TestCase):
    def test_a_holiday_monday_moves_the_release_to_wednesday(self):
        releases = {r.id: r for r in eia.schedule(datetime(2026, 1, 13, 12, tzinfo=UTC), fixture_page)}
        self.assertNotIn("eia-2026-01-20", releases)
        self.assertEqual(releases["eia-2026-01-21"].at, datetime(2026, 1, 21, 15, 0, tzinfo=UTC))

    def test_thanksgiving_week_releases_on_tuesday(self):
        upcoming = [r for r in eia.schedule(datetime(2026, 11, 23, 12, tzinfo=UTC), fixture_page)
                    if r.at >= datetime(2026, 11, 23, 12, tzinfo=UTC)]
        self.assertEqual((upcoming[0].id, upcoming[0].at), ("eia-2026-11-24", datetime(2026, 11, 24, 15, 0, tzinfo=UTC)))


class FetchCommandTest(unittest.TestCase):
    def setUp(self):
        self.ledger = Path(tempfile.mkdtemp())

    def fetch(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = main(["fetch", "eia", "--offline", "--ledger", str(self.ledger), "--now", "2026-11-27T18:00Z"])
        return code, out.getvalue()

    def test_a_value_already_in_the_ledger_is_not_recorded_again(self):
        self.assertEqual(self.fetch(), (0, "eia: 19 Series, 19 new Prints\n"))
        before = {p.name: p.read_bytes() for p in self.ledger.iterdir()}
        self.assertEqual(self.fetch(), (0, "eia: 19 Series, 0 new Prints\n"))
        self.assertEqual({p.name: p.read_bytes() for p in self.ledger.iterdir()}, before)
        self.assertEqual(Ledger.load(path_for(self.ledger, "EIA-CA")).current(FIXTURE_WEEK).value, 5.274)


if __name__ == "__main__":
    unittest.main()
