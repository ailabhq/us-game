"""DOL state claims: page 8 and ar539.csv, the due-date rule, backfill from page 8 only, and the fetch command."""

import contextlib
import io
import tempfile
import unittest
from dataclasses import replace
from datetime import UTC, date, datetime
from pathlib import Path
from urllib.error import HTTPError

from game import raw
from game.__main__ import main
from game.clock import ET
from game.ledger import Ledger, path_for
from game.model import Week
from game.sources import dol_claims

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "game" / "raw" / "dol_claims"
get = raw.offline(FIXTURES)


def page8(week: date) -> dict[str, int]:
    return dol_claims.parse_page8(get(dol_claims.page8_url(week)).body.decode("latin-1"), week)


def et(*args) -> datetime:
    return datetime(*args, tzinfo=ET)


def run(*argv: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            code = main(list(argv))
        except SystemExit as exc:
            code = exc.code if isinstance(exc.code, int) else 1
            err.write(str(exc.code))
    return code, out.getvalue(), err.getvalue()


class SeriesTest(unittest.TestCase):
    def test_fifty_states_dc_and_puerto_rico(self):
        self.assertEqual(len(dol_claims.SERIES), 52)
        self.assertEqual({s.place.state for s in dol_claims.SERIES} & {"DC", "PR", "VI"}, {"DC", "PR"})

    def test_weekly_nsa_whole_claims_ending_saturday(self):
        for s in dol_claims.SERIES:
            self.assertEqual((s.adjustment, s.cadence, s.decimals, s.week_ends), ("NSA", "weekly", 0, "Saturday"))

    def test_places_off_the_contiguous_map_have_population_zero(self):
        zero = {s.place.state for s in dol_claims.SERIES if s.population == 0}
        self.assertEqual(zero, {"AK", "HI", "PR"})


class Page8Test(unittest.TestCase):
    def test_kansas_lockdown_week_reads_as_posted(self):
        self.assertEqual(page8(date(2020, 3, 21))["KS"], 23_563)

    def test_every_series_has_a_row_in_both_page_formats(self):
        for week in (date(2020, 3, 21), date(2026, 11, 14)):
            self.assertEqual(set(page8(week)), {s.place.state for s in dol_claims.SERIES})

    def test_footnote_marks_and_thousands_separators(self):
        self.assertEqual(page8(date(2026, 11, 14))["NY"], 14_130)

    def test_a_page_for_another_week_is_refused(self):
        html = get(dol_claims.page8_url(date(2026, 11, 14))).body.decode("latin-1")
        with self.assertRaisesRegex(ValueError, "(?i)week ended november 14"):
            dol_claims.parse_page8(html, date(2026, 11, 21))

    def test_a_blank_cell_records_no_print_for_that_state(self):
        html = get(dol_claims.page8_url(date(2026, 11, 14))).body.decode("latin-1")
        blank = html.replace('state_initial_claims">1,147<', 'state_initial_claims"><')
        values = dol_claims.parse_page8(blank, date(2026, 11, 14))
        self.assertNotIn("KS", values)
        self.assertEqual(len(values), 51)

    def test_the_year_listing_names_each_posted_week(self):
        listing = get(dol_claims.PAGE8_YEAR_URL.format(year=2026)).body.decode("latin-1")
        self.assertEqual(dol_claims.parse_page8_listing(listing, 2026)[-1], date(2026, 11, 14))


class CsvTest(unittest.TestCase):
    def setUp(self):
        self.weeks = dol_claims.parse_csv(get(dol_claims.CSV_URL).body.decode("utf-8"))

    def test_the_print_is_c3_plus_c7(self):
        self.assertEqual(self.weeks[date(2026, 11, 14)]["KS"], 1_126 + 21)

    def test_todays_csv_holds_the_revised_kansas_figure(self):
        self.assertEqual(self.weeks[date(2020, 3, 21)]["KS"], 19_356)

    def test_the_virgin_islands_are_not_a_series(self):
        self.assertNotIn("VI", self.weeks[date(2026, 11, 14)])

    def test_the_month_day_year_dates_dol_used_before_2026_parse(self):
        weeks = dol_claims.parse_csv('"st","rptdate","c3","c7"\n"KS","10/4/2025","900","12"\n')
        self.assertEqual(weeks, {date(2025, 10, 4): {"KS": 912}})


class DueTest(unittest.TestCase):
    def test_a_thursday_release_is_due_friday(self):
        self.assertEqual(dol_claims.due(date(2026, 11, 14)), et(2026, 11, 20, 8, 30))

    def test_thanksgiving_moves_the_release_to_wednesday_and_the_due_date_to_thursday(self):
        self.assertEqual(dol_claims.dol_release(date(2026, 11, 21)), et(2026, 11, 25, 8, 30))
        self.assertEqual(dol_claims.due(date(2026, 11, 21)), et(2026, 11, 26, 8, 30))
        self.assertEqual(dol_claims.due(date(2027, 11, 20)), et(2027, 11, 25, 8, 30))

    def test_thursday_federal_holidays_move_the_release(self):
        self.assertEqual(dol_claims.dol_release(date(2027, 11, 6)), et(2027, 11, 10, 8, 30))
        self.assertEqual(dol_claims.dol_release(date(2025, 6, 14)), et(2025, 6, 18, 8, 30))
        self.assertEqual(dol_claims.dol_release(date(2020, 6, 13)), et(2020, 6, 18, 8, 30))

    def test_known_wednesday_releases_without_a_federal_holiday(self):
        self.assertEqual(dol_claims.dol_release(date(2020, 12, 19)), et(2020, 12, 23, 8, 30))
        self.assertEqual(dol_claims.dol_release(date(2025, 1, 4)), et(2025, 1, 8, 8, 30))

    def test_a_week_is_first_seen_at_the_release_that_posts_its_page8(self):
        self.assertEqual(dol_claims.first_seen(date(2016, 12, 3)), et(2016, 12, 15, 8, 30))
        self.assertEqual(dol_claims.first_seen(date(2026, 7, 4)), et(2026, 7, 16, 8, 30))

    def test_a_cancelled_release_posts_nothing_so_the_next_one_does(self):
        self.assertEqual(dol_claims.first_seen(date(2025, 11, 1)), et(2025, 11, 20, 8, 30))
        self.assertEqual(dol_claims.first_seen(date(2025, 11, 8)), et(2025, 11, 20, 8, 30))

    def test_the_schedule_page_lists_the_moved_releases(self):
        moved = dol_claims.parse_schedule(get(dol_claims.SCHEDULE_URL).body.decode("latin-1"))
        self.assertEqual(
            moved,
            {
                date(2026, 11, 26): et(2026, 11, 25, 8, 30),
                date(2027, 11, 11): et(2027, 11, 10, 8, 30),
                date(2027, 11, 25): et(2027, 11, 24, 8, 30),
            },
        )

    def test_schedule_command_lists_thursday_after_the_wednesday_release(self):
        code, out, _ = run("schedule", "dol_claims", "--now", "2026-11-23T12:00Z", "--offline")
        self.assertEqual(code, 0)
        self.assertEqual(out.splitlines()[1], "dol_claims-2026-11-21: Thu 26 Nov 2026 08:30 ET (2026-11-26T13:30:00Z)")
        self.assertIn("dol_claims-2026-11-28: Fri 04 Dec 2026 08:30 ET", out)


class BackfillTest(unittest.TestCase):
    def setUp(self):
        self.raw = Path(tempfile.mkdtemp())
        self.ledger = Path(tempfile.mkdtemp())
        pages = self.raw / "dol_claims"
        seen = datetime(2026, 11, 27, 17, 0, tzinfo=UTC)
        listings = {2012: ["070712.html"], 2020: ["032120.html", "032109.html", "031920.html"]}
        for year in range(dol_claims.FIRST_YEAR, 2021):
            body = "".join(f'<li><a href="{name}"> {name}</a></li>' for name in listings.get(year, []))
            raw.save(pages, raw.Raw(dol_claims.PAGE8_YEAR_URL.format(year=year), body.encode(), seen))
        self.page = get(dol_claims.page8_url(date(2020, 3, 21)))
        raw.save(pages, self.page)
        raw.save(pages, get(dol_claims.CSV_URL))

    def test_kansas_lockdown_week_comes_from_page8_not_todays_csv(self):
        code, out, _ = run("backfill", "dol_claims", "--now", "2020-04-03T00:00Z", "--offline",
                           "--raw", str(self.raw), "--ledger", str(self.ledger))
        self.assertEqual((code, out), (0, "dol_claims: 52 Series, 52 new Prints\n"))
        kansas = Ledger.load(path_for(self.ledger, "DOL-KS")).as_of(datetime(2020, 4, 3, tzinfo=UTC))
        self.assertEqual([(p.period, p.value) for p in kansas], [(Week(date(2020, 3, 21)), 23_563)])
        self.assertEqual(kansas[0].first_seen_at, et(2020, 4, 2, 8, 30))
        self.assertEqual(kansas[0].evidence, self.page.evidence)

    def test_a_week_first_seen_after_now_is_left_out(self):
        self.assertEqual(dol_claims.backfill(et(2020, 4, 2, 8, 29), raw.offline(self.raw / "dol_claims")), [])


class FetchTest(unittest.TestCase):
    def setUp(self):
        self.ledger = Path(tempfile.mkdtemp())

    def fetch(self):
        return run("fetch", "dol_claims", "--now", "2026-11-27T18:00Z", "--offline", "--ledger", str(self.ledger))

    def read(self, series_id: str) -> Ledger:
        return Ledger.load(path_for(self.ledger, series_id))

    def test_csv_supplies_its_newest_week_and_page8_the_week_before(self):
        code, out, _ = self.fetch()
        self.assertEqual((code, out), (0, "dol_claims: 52 Series, 101 new Prints\n"))
        csv = get(dol_claims.CSV_URL)
        ks = self.read("DOL-KS").current(Week(date(2026, 11, 21)))
        self.assertEqual((ks.value, ks.first_seen_at, ks.evidence), (1_131 + 16, csv.fetched_at, csv.evidence))

    def test_a_week_the_csv_has_and_page8_does_not_is_first_seen_in_the_csv(self):
        self.fetch()
        nv = self.read("DOL-NV")
        self.assertIsNone(nv.current(Week(date(2026, 11, 21))))
        self.assertEqual(nv.current(Week(date(2026, 11, 14))).evidence.url, dol_claims.page8_url(date(2026, 11, 14)))

    def test_a_second_fetch_records_nothing(self):
        self.fetch()
        self.assertEqual(self.fetch()[:2], (0, "dol_claims: 52 Series, 0 new Prints\n"))

    def test_a_page8_reading_that_differs_from_the_first_snapshot_is_an_errata_candidate(self):
        self.fetch()
        led = self.read("DOL-KS")
        week = Week(date(2026, 11, 14))
        led.versions[week] = [replace(led.current(week), value=1_000.0)]
        led.save(path_for(self.ledger, "DOL-KS"))
        code, out, err = self.fetch()
        self.assertEqual((code, out), (0, "dol_claims: 52 Series, 0 new Prints, 1 errata candidates\n"))
        self.assertIn("errata candidate", err)
        self.assertEqual(self.read("DOL-KS").current(week).value, 1_000.0)

    def test_a_year_folder_dol_has_not_made_yet_reads_as_no_page(self):
        def get_without_folders(url):
            if url.endswith("/") and "/page8/" in url:
                raise HTTPError(url, 404, "Not Found", None, None)
            return get(url)

        prints = dol_claims.fetch_latest(datetime(2026, 11, 27, 18, tzinfo=UTC), get_without_folders)
        self.assertEqual({p.period for p in prints}, {Week(date(2026, 11, 21))})

    def test_page8_for_the_csvs_newest_week_fills_only_the_states_the_csv_lacks(self):
        week = date(2026, 11, 21)
        page = get(dol_claims.page8_url(date(2026, 11, 14)))

        def get_with_newest_page(url):
            if url == dol_claims.PAGE8_YEAR_URL.format(year=2026):
                return raw.Raw(url, b'<a href="111426.html">x</a><a href="112126.html">x</a>', page.fetched_at)
            if url == dol_claims.page8_url(week):
                return raw.Raw(url, page.body.replace(b"NOVEMBER 14", b"NOVEMBER 21"), page.fetched_at)
            return get(url)

        prints = dol_claims.fetch_latest(datetime(2026, 11, 27, 18, tzinfo=UTC), get_with_newest_page)
        from_page = {p.series_id for p in prints if p.period == Week(week) and p.evidence.url != dol_claims.CSV_URL}
        self.assertEqual(from_page, {"DOL-NV", "DOL-PR", "DOL-WY"})

    def test_a_january_fetch_reads_last_years_listing(self):
        def get_in_january(url):
            if url == dol_claims.CSV_URL:
                return raw.Raw(url, b'"st","rptdate","c3","c7"\n"KS","2027-01-02","900","12"\n', get(url).fetched_at)
            if url == dol_claims.PAGE8_YEAR_URL.format(year=2027):
                raise HTTPError(url, 404, "Not Found", None, None)
            return get(url)

        prints = dol_claims.fetch_latest(datetime(2027, 1, 8, 18, tzinfo=UTC), get_in_january)
        self.assertEqual({p.period for p in prints}, {Week(date(2027, 1, 2)), Week(date(2026, 11, 14))})


if __name__ == "__main__":
    unittest.main()
