"""The EIA gasoline source, on the pages saved in tests/fixtures/game/raw/eia."""

import contextlib
import csv
import hashlib
import io
import json
import tempfile
import unittest
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from unittest import mock

from game import raw
from game.__main__ import main
from game.clock import ET
from game.ledger import Ledger, path_for
from game.model import Adjustment, Cadence, Week
from game.sources import eia

PAGES = Path(__file__).parents[1] / "fixtures" / "game" / "raw"
ARCHIVED = Path(__file__).parents[1] / "fixtures" / "game" / "eia_archived_releases.tsv"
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
    def test_the_saved_page_gives_19_prices_for_each_of_its_6_weeks(self):
        prints = eia.fetch_latest(NOW, fixture_page)
        page = fixture_page(eia.LATEST_URL)
        weeks = [date(2026, 10, 19) + timedelta(weeks=n) for n in range(6)]
        self.assertEqual(len(prints), 19 * 6)
        self.assertEqual({p.series_id for p in prints}, {s.id for s in eia.SERIES})
        self.assertEqual(sorted({p.period for p in prints}), [Week(w) for w in weeks])
        latest = {p.series_id: p for p in prints if p.period == FIXTURE_WEEK}
        self.assertEqual({p.release_id for p in latest.values()}, {"eia-2026-11-24"})
        self.assertEqual((latest["EIA-CA"].value, latest["EIA-SEATTLE"].value, latest["EIA-HOUSTON"].value),
                         (5.274, 4.768, 3.112))
        ca = [(p.period.ending, p.value, p.release_id) for p in prints if p.series_id == "EIA-CA"]
        self.assertEqual(ca[0], (date(2026, 10, 19), 6.031, "eia-2026-10-20"))
        for p in prints:
            with self.subTest(p.series_id, week=str(p.period)):
                self.assertEqual(p.value, round(p.value, 3))
                self.assertEqual(p.first_seen_at.astimezone(ET).time(), time(10, 0))
                self.assertEqual(p.evidence.sha256, hashlib.sha256(page.body).hexdigest())

    def test_a_page_fetched_before_the_usual_hour_is_first_seen_when_fetched(self):
        early = datetime(2026, 11, 24, 14, 30, tzinfo=UTC)

        def get(url):
            return raw.Raw(url, fixture_page(url).body, early)

        latest = {p.first_seen_at for p in eia.fetch_latest(early, get) if p.period == FIXTURE_WEEK}
        self.assertEqual(latest, {early})

    def test_a_not_available_price_is_a_void_print(self):
        def get(url):
            return edited_page(url, '<td width="76" class="Current2">3.112</td>',
                               '<td width="76" class="Current2">NA</td>')

        houston = next(p for p in eia.fetch_latest(NOW, get) if p.series_id == "EIA-HOUSTON" and p.period == FIXTURE_WEEK)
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
        self.assertEqual(eia.release_for(date(2024, 1, 8), {}).at, datetime(2024, 1, 8, 22, 0, tzinfo=UTC))
        self.assertEqual(eia.release_for(date(2024, 7, 8), {}).at, datetime(2024, 7, 8, 21, 0, tzinfo=UTC))
        self.assertEqual(eia.release_for(date(2025, 3, 31), {}).id, "eia-2025-03-31")

    def test_before_april_2025_a_holiday_monday_moves_the_release_to_tuesday(self):
        for week in (date(2024, 1, 15), date(2023, 6, 19), date(2023, 12, 25), date(2022, 6, 20), date(2022, 12, 26),
                     date(2025, 1, 20)):
            with self.subTest(week=week):
                r = eia.release_for(week, {})
                tuesday = week + timedelta(days=1)
                self.assertEqual((r.id, r.at.astimezone(ET)),
                                 (f"eia-{tuesday}", datetime.combine(tuesday, time(17), tzinfo=ET)))

    def test_from_the_week_of_7_april_2025_a_week_is_released_on_tuesday_at_10_et(self):
        r = eia.release_for(date(2025, 4, 7), {})
        self.assertEqual((r.id, r.at), ("eia-2025-04-08", datetime(2025, 4, 8, 14, 0, tzinfo=UTC)))

    def test_after_the_switch_a_holiday_monday_or_tuesday_moves_the_release_to_wednesday(self):
        for week in (date(2025, 5, 26), date(2025, 9, 1), date(2025, 10, 13), date(2025, 11, 10), date(2028, 5, 29)):
            with self.subTest(week=week):
                r = eia.release_for(week, {})
                wednesday = week + timedelta(days=2)
                self.assertEqual((r.id, r.at.astimezone(ET)),
                                 (f"eia-{wednesday}", datetime.combine(wednesday, time(10), tzinfo=ET)))

    def test_the_schedule_page_decides_the_weeks_it_spans(self):
        listed = {date(2026, 1, 19): date(2026, 1, 21), date(2026, 10, 12): date(2026, 10, 14)}
        self.assertEqual(eia.release_for(date(2026, 1, 19), listed).id, "eia-2026-01-21")
        self.assertEqual(eia.release_for(date(2026, 5, 25), listed).id, "eia-2026-05-26")
        self.assertEqual(eia.release_for(date(2026, 11, 23), listed).id, "eia-2026-11-24")
        self.assertEqual(eia.release_for(date(2013, 10, 14), {date(2013, 10, 14): date(2013, 10, 15)}).id, "eia-2013-10-15")

    def test_eia_s_archived_schedule_pages_decide_the_weeks_they_list(self):
        with ARCHIVED.open(encoding="utf-8") as f:
            rows = list(csv.DictReader(f, delimiter="\t"))
        self.assertEqual(eia.ARCHIVED_RELEASES,
                         {date.fromisoformat(r["week"]): date.fromisoformat(r["release"]) for r in rows})
        self.assertTrue(all(r["archived_page"].startswith("https://web.archive.org/web/") for r in rows))
        for week, day in ((date(2007, 12, 24), date(2007, 12, 26)), (date(2009, 1, 19), date(2009, 1, 21)),
                          (date(2013, 10, 14), date(2013, 10, 17)), (date(2018, 12, 24), date(2018, 12, 26))):
            with self.subTest(week=week):
                r = eia.release_for(week, {})
                self.assertEqual((r.id, r.at.astimezone(ET)), (f"eia-{day}", datetime.combine(day, time(17), tzinfo=ET)))

    def test_the_holiday_rule_agrees_with_every_archived_week_but_three_closures(self):
        archived = dict(eia.ARCHIVED_RELEASES)
        with mock.patch.dict(eia.ARCHIVED_RELEASES, clear=True):
            differ = {w for w, day in archived.items() if eia.release_for(w, {}).id != f"eia-{day}"}
        self.assertEqual(differ, {date(2007, 12, 24), date(2013, 10, 14), date(2018, 12, 24)})
        self.assertEqual(eia.release_for(date(2011, 1, 17), {}).id, "eia-2011-01-18")

    def test_backfill_rebuilds_first_seen_at_from_the_release_time(self):
        prints = {(p.series_id, p.period): p for p in self.backfilled}
        old = prints[("EIA-CA", Week(date(2024, 1, 8)))]
        self.assertEqual((old.release_id, old.first_seen_at), ("eia-2024-01-08", datetime(2024, 1, 8, 22, 0, tzinfo=UTC)))
        mlk = prints[("EIA-CA", Week(date(2024, 1, 15)))]
        self.assertEqual((mlk.value, mlk.release_id, mlk.first_seen_at),
                         (4.339, "eia-2024-01-16", datetime(2024, 1, 16, 22, 0, tzinfo=UTC)))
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

    def test_past_the_page_s_last_row_the_federal_holiday_rule_takes_over(self):
        now = datetime(2028, 5, 22, 12, tzinfo=UTC)
        upcoming = [r for r in eia.schedule(now, fixture_page) if r.at >= now]
        self.assertEqual([r.id for r in upcoming[:2]], ["eia-2028-05-23", "eia-2028-05-31"])

    def test_each_release_names_the_week_it_first_publishes_and_the_19_series(self):
        releases = {r.id: r for r in eia.schedule(NOW, fixture_page)}
        self.assertEqual((releases["eia-2026-12-01"].period, releases["eia-2027-01-20"].period),
                         (Week(date(2026, 11, 30)), Week(date(2027, 1, 18))))
        self.assertEqual({r.series for r in releases.values()}, {tuple(s.id for s in eia.SERIES)})


class FetchCommandTest(unittest.TestCase):
    def setUp(self):
        self.ledger = Path(tempfile.mkdtemp())

    def fetch(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = main(["fetch", "eia", "--offline", "--ledger", str(self.ledger), "--now", "2026-11-27T18:00Z"])
        return code, out.getvalue()

    def test_a_value_already_in_the_ledger_is_not_recorded_again(self):
        self.assertEqual(self.fetch(), (0, "eia: 19 Series, 114 new Prints\n"))
        before = {p.name: p.read_bytes() for p in self.ledger.iterdir()}
        self.assertEqual(self.fetch(), (0, "eia: 19 Series, 0 new Prints\n"))
        self.assertEqual({p.name: p.read_bytes() for p in self.ledger.iterdir()}, before)
        self.assertEqual(Ledger.load(path_for(self.ledger, "EIA-CA")).current(FIXTURE_WEEK).value, 5.274)

    def test_a_fetch_after_a_missed_lock_leaves_that_lock_s_baselines_as_they_were(self):
        lock = "2026-11-23T05:00Z"
        led = Ledger.load(path_for(WEB_DATA / "game" / "series", "EIA-CA"))
        for week in (date(2026, 11, 9), date(2026, 11, 16), date(2026, 11, 23)):
            led.versions.pop(Week(week))
        led.save(path_for(self.ledger, "EIA-CA"))

        def baselines_at_the_lock():
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(main(["baselines", "EIA-CA", "--now", lock, "--ledger", str(self.ledger)]), 0)
            return out.getvalue()

        frozen = baselines_at_the_lock()
        self.assertEqual(self.fetch(), (0, "eia: 19 Series, 111 new Prints\n"))
        self.assertEqual(baselines_at_the_lock(), frozen)
        fetched = Ledger.load(path_for(self.ledger, "EIA-CA"))
        fetched_at = fetched.current(FIXTURE_WEEK).evidence.fetched_at
        self.assertEqual(fetched.current(Week(date(2026, 11, 9))).first_seen_at, fetched_at)
        self.assertEqual(fetched.current(Week(date(2026, 11, 16))).first_seen_at, fetched_at)
        self.assertEqual(fetched.current(FIXTURE_WEEK).first_seen_at, datetime(2026, 11, 24, 15, 0, tzinfo=UTC))


if __name__ == "__main__":
    unittest.main()
