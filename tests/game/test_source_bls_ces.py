"""The BLS CES source, on the pages saved in tests/fixtures/game/raw/bls_ces."""

import contextlib
import io
import json
import re
import shutil
import tempfile
import unittest
import urllib.error
from datetime import UTC, date, datetime
from pathlib import Path

from game import raw
from game.__main__ import main
from game.ledger import LEDGER_DIR, Ledger, path_for
from game.model import Adjustment, Cadence, Month
from game.sources import _bls, bls_ces, bls_laus

PAGES = Path(__file__).parents[1] / "fixtures" / "game" / "raw" / "bls_ces"
NOW = datetime(2026, 11, 27, 18, 0, tzinfo=UTC)
CALIFORNIA, OHIO = "SMS06000000000000001", "SMS39000000000000001"
COLUMBUS, DAVENPORT = "SMU39181400000000001", "SMU19193400000000001"
SANDUSKY, SACRAMENTO, MANHATTAN = "SMU39417800000000001", "SMU06409000000000001", "SMU20317400000000001"
FLAT = _bls.CES_FLAT
OCTOBER_STATE_RELEASE = datetime(2026, 11, 20, 15, 0, tzinfo=UTC)
OCTOBER_METRO_RELEASE = datetime(2026, 12, 2, 15, 0, tzinfo=UTC)
AFTER_OCTOBER_METRO_RELEASE = datetime(2026, 12, 2, 16, 0, tzinfo=UTC)


def fixture_page(url):
    return raw.offline(PAGES)(url)


def release(month, name, day):
    return _bls.Archived(month, _bls.ARCHIVE_URL + name, day)


def by_key(prints):
    return {(p.series_id, p.period): p for p in prints}


def latest_print(series_id):
    """The committed ledger's latest Print seen by NOW, so a test follows the ledger's tail when a refresh extends it."""
    return Ledger.load(path_for(LEDGER_DIR, series_id)).as_of(NOW)[-1]


def flat_file(rows, fetched_at):
    """The flat file with only `rows`, a list of (series id, month, value, footnote codes), laid out as
    BLS lays out its lines."""
    lines = ["series_id                     \tyear\tperiod\t       value\tfootnote_codes\r\n"]
    lines += [f"{sid:<30}\t{m.year}\tM{m.month:02d}\t{value:>12}\t{footnotes}\r\n" for sid, m, value, footnotes in rows]
    return raw.Raw(FLAT, "".join(lines).encode(), fetched_at)


def with_flat(get, page):
    def replaced(url):
        return page if url == FLAT else get(url)
    return replaced


def month_rows(month, missing=(), footnotes=None, value=lambda s: "1000.0"):
    """A flat file's rows for `month` for every declared Series but those in `missing`."""
    return [(s.id, month, value(s), (footnotes or {}).get(s.id, "P")) for s in bls_ces.SERIES if s.id not in missing]


def table_row(page, table, name, state=None):
    """The start of the row `name`, under the row `state` if given, in the table that starts at the regex
    `table`."""
    at = re.search(table, page.body).start()
    if state:
        at = page.body.index(f">{state}<".encode(), at)
    return page.body[page.body.index(f">{name}<".encode(), at):][:800]


def renamed_columbus(get):
    """`get`, with Columbus, OH named Dublin-Columbus in the newest metro release's payroll table, as BLS
    would if its first principal city changed."""
    def renamed(url):
        page = get(url)
        if not url.endswith("metro_09302026.htm"):
            return page
        table = re.search(rb"Table 3\.\s+Employees", page.body).start()
        ohio = page.body.index(b'class="sub0">Ohio', table)
        body = page.body[:ohio] + page.body[ohio:].replace(b'class="sub1">Columbus</p>',
                                                           b'class="sub1">Dublin-Columbus</p>', 1)
        assert body != page.body
        return raw.Raw(url, body, page.fetched_at)
    return renamed


def metro_page(url, months, rows):
    """A metro release page shaped like BLS's table 3: one level column per entry of `months`, then a
    change column. Each row is (class, name, levels)."""
    labels = "".join(f"<th>{m}</th>" for m in months)
    head = f"<thead><tr><th>State and area</th>{labels}<th>Change from Jan 2007 to Jan 2008 Number</th></tr></thead>"
    body = "".join(f'<tr><th><p class="{cls}">{name}</p></th>' + "".join(f"<td>{v}</td>" for v in levels) + "<td>1.0</td></tr>"
                   for cls, name, levels in rows)
    caption = "<caption>Table 3. Employees on nonfarm payrolls by state and metropolitan area, not seasonally adjusted</caption>"
    return raw.Raw(url, f"<html><table>{caption}{head}<tbody>{body}</tbody></table></html>".encode(),
                   datetime(2026, 5, 1, tzinfo=UTC))


class SeriesTest(unittest.TestCase):
    def test_states_are_seasonally_adjusted_and_metros_are_not(self):
        kinds = {}
        for s in bls_ces.SERIES:
            kinds.setdefault((s.place.kind, s.id[:3], s.adjustment), []).append(s)
            self.assertEqual((s.source, s.unit, s.decimals, s.cadence),
                             ("bls_ces", "thousands of jobs", 1, Cadence.MONTHLY))
            self.assertEqual(len(s.id), 20)
        self.assertEqual({k: len(v) for k, v in kinds.items()}, {
            ("state", "SMS", Adjustment.SA): 51,
            ("metro", "SMU", Adjustment.NSA): 387,
        })

    def test_a_series_id_is_bls_own_for_total_nonfarm_all_employees(self):
        by_id = {s.id: s for s in bls_ces.SERIES}
        self.assertEqual(by_id[OHIO].place.name, "Ohio")
        self.assertEqual(by_id[COLUMBUS].place.name, "Columbus")
        self.assertTrue(all(s.id[5:] == "0" * 13 + "01" for s in bls_ces.STATES))
        self.assertTrue(all(s.id[10:] == "0" * 8 + "01" for s in bls_ces.METROS))

    def test_the_places_and_populations_are_the_laus_ones(self):
        laus = {s.place: s.population for s in bls_laus.SERIES}
        for s in bls_ces.SERIES:
            self.assertEqual(laus[s.place], s.population, s.id)

    def test_bls_files_davenport_under_iowa_here_and_under_illinois_for_laus(self):
        davenport = next(s for s in bls_ces.METROS if s.place.id == "19340")
        self.assertEqual(davenport.id, DAVENPORT)
        self.assertEqual(next(m for m in bls_laus.METROS if m.series.place.id == "19340").series.id[5:7], "17")

    def test_places_off_usaciv_map_carry_population_0(self):
        by_id = {s.id: s for s in bls_ces.SERIES}
        self.assertGreater(by_id[OHIO].population, 0)
        for off_map in ("SMS02000000000000001", "SMU15465200000000001"):
            self.assertEqual(by_id[off_map].population, 0, off_map)


class TextTableTest(unittest.TestCase):
    def read(self, lines, title=_bls.CES_METRO_TABLE):
        return bls_ces._text_table(("<PRE>\n" + "\n".join(lines) + "\n</PRE>").encode(), title)

    def test_a_metro_table_reads_four_months_and_ignores_its_change_columns(self):
        table = self.read([
            "Table 3.  Employees on nonfarm payrolls by state and metropolitan area",
            "(Numbers in thousands)",
            "                       December        January      January 2007 to",
            "  State and area                                     January 2008 p",
            "                       2006   2007    2007  2008p    Number  Percent",
            "Alabama.............  2,000.1  2,025.1  1,974.9  1,998.6   23.7   1.2",
            "  Anniston-Oxford...     52.8     53.7     52.7     53.2     .5    .9",
        ])
        self.assertEqual(table.columns, (Month(2006, 12), Month(2007, 12), Month(2007, 1), Month(2008, 1)))
        self.assertEqual([(r.name, r.values) for r in table.rows], [
            ("Alabama", ("2,000.1", "2,025.1", "1,974.9", "1,998.6")),
            ("Anniston-Oxford", ("52.8", "53.7", "52.7", "53.2")),
        ])

    def test_a_state_table_reads_the_total_group_a_name_wrapped_at_the_margin_and_a_revised_cell(self):
        years = "".join(f"{y:>9}" for y in ["2007", "2007", "2007", "2008p"] * 3)
        months = "".join(f"{m:>9}" for m in ["Jan.", "Nov.", "Dec.", "Jan."] * 3)
        table = self.read([
            "Table 5. Employees on nonfarm payrolls by state and selected industry sector, seasonally adjusted",
            "(In thousands)",
            " " * 20 + months,
            " " * 20 + years,
            "Idaho ............." + "".join(f"{v:>9}" for v in "650.8 657.5 r659.8 r659.7 54.0 52.4 51.9 51.9 67.1 63.4 63.7 63.6".split()),
            "District of",
            "  Columbia (3)....." + "".join(f"{v:>9}" for v in "711.1 712.6 706.3 711.7 12.9 (2) (2) (2) (2) (2) (2) (2)".split()),
        ], _bls.CES_STATE_TABLE)
        self.assertEqual(table.columns, (Month(2007, 1), Month(2007, 11), Month(2007, 12), Month(2008, 1)))
        self.assertEqual([(r.name, r.values) for r in table.rows], [
            ("Idaho", ("650.8", "657.5", "659.8", "659.7")),
            ("District of Columbia", ("711.1", "712.6", "706.3", "711.7")),
        ])

    def test_a_table_ends_where_the_next_title_starts(self):
        table = self.read([
            "Table 3.  Employees on nonfarm payrolls by state and metropolitan area",
            "                       Dec.    Jan.     Dec.    Jan.",
            "                       2006    2007    2007    2008p    Number  Percent",
            "Ohio.............  5.0   6.0   7.0   8.0   1.0   2.0",
            "Table 4.  Employees on nonfarm payrolls by state, selected metropolitan area",
            "Ohio.............  1.0   2.0   3.0   4.0   1.0   2.0",
        ])
        self.assertEqual([(r.name, r.values) for r in table.rows], [("Ohio", ("5.0", "6.0", "7.0", "8.0"))])

    def test_a_table_without_a_line_of_years_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "no line of column years"):
            self.read(["Table 3.  Employees on nonfarm payrolls by state and metropolitan area", "Ohio  1.0"])


class ArchiveTest(unittest.TestCase):
    def test_a_state_release_table_gives_every_state_its_first_print(self):
        prints = bls_ces.first_prints("state", [release(Month(2025, 11), "laus_01072026.htm", date(2026, 1, 7))],
                                      fixture_page)
        self.assertEqual(len(prints), 51)
        ohio = by_key(prints)[(OHIO, Month(2025, 11))]
        self.assertEqual((ohio.value, ohio.release_id, ohio.first_seen_at),
                         (5705.3, "bls-state-2025-11", datetime(2026, 1, 7, 15, 0, tzinfo=UTC)))

    def test_a_preformatted_state_release_from_2008_gives_each_state_its_december_2007_first_print(self):
        prints = by_key(bls_ces.first_prints(
            "state", [release(Month(2007, 12), "laus_01182008.htm", date(2008, 1, 18))], fixture_page))
        self.assertEqual(len(prints), 51)
        ohio = prints[(OHIO, Month(2007, 12))]
        self.assertEqual((ohio.value, ohio.first_seen_at), (5427.5, datetime(2008, 1, 18, 15, 0, tzinfo=UTC)))
        self.assertNotIn((OHIO, Month(2007, 11)), prints)
        idaho = next(s.id for s in bls_ces.STATES if s.place.state == "ID")
        self.assertEqual(prints[(idaho, Month(2007, 12))].value, 659.7)

    def test_california_april_2020_first_print_is_the_state_release_of_22_may(self):
        page = fixture_page(_bls.ARCHIVE_URL + "laus_05222020.htm")
        prints = by_key(bls_ces.first_prints(
            "state", [release(Month(2020, 4), "laus_05222020.htm", date(2020, 5, 22))], fixture_page))
        california = prints[(CALIFORNIA, Month(2020, 4))]
        self.assertEqual((california.value, california.release_id, california.first_seen_at, california.evidence),
                         (15049.3, "bls-state-2020-04", datetime(2020, 5, 22, 14, 0, tzinfo=UTC), page.evidence))
        self.assertIn(b"15,049.3", table_row(page, rb"Table 3\.\s+Employees", "California"))
        self.assertNotIn((CALIFORNIA, Month(2020, 3)), prints)

    def test_october_2025_is_a_print_not_a_void_first_shown_by_the_november_release(self):
        prints = by_key(bls_ces.first_prints("state", [
            release(Month(2025, 9), "laus_12112025.htm", date(2025, 12, 11)),
            release(Month(2025, 11), "laus_01072026.htm", date(2026, 1, 7)),
        ], fixture_page))
        october = prints[(OHIO, Month(2025, 10))]
        self.assertEqual((october.value, october.void, october.release_id), (5702.2, None, "bls-state-2025-11"))
        self.assertEqual(prints[(OHIO, Month(2025, 9))].release_id, "bls-state-2025-09")

    def test_a_metro_release_table_gives_every_metro_its_first_print(self):
        prints = by_key(bls_ces.first_prints(
            "metro", [release(Month(2025, 11), "metro_01162026.htm", date(2026, 1, 16))], fixture_page))
        self.assertEqual(len(prints), len(bls_ces.METROS))
        self.assertEqual(prints[(COLUMBUS, Month(2025, 11))].value, 1196.4)

    def test_a_metro_first_print_for_march_2023_matches_the_archived_metro_release(self):
        page = fixture_page(_bls.ARCHIVE_URL + "metro_05032023.htm")
        days = {}
        bls_ces.first_prints("state", [release(Month(2023, 3), "laus_04212023.htm", date(2023, 4, 21))],
                             fixture_page, days=days)
        prints = by_key(bls_ces.first_prints(
            "metro", [release(Month(2023, 3), "metro_05032023.htm", date(2023, 5, 3))], fixture_page, days=days))
        columbus = prints[(COLUMBUS, Month(2023, 3))]
        self.assertEqual((columbus.value, columbus.evidence), (1136.5, page.evidence))
        self.assertIn(b"1,136.5", table_row(page, rb"Table 3\.\s+Employees", "Columbus", "Ohio"))

    def test_a_preformatted_metro_release_from_2008_gives_each_of_its_metros_a_december_2007_first_print(self):
        prints = by_key(bls_ces.first_prints(
            "metro", [release(Month(2007, 12), "metro_01292008.htm", date(2008, 1, 29))], fixture_page))
        self.assertEqual(len(prints), 352)
        self.assertEqual(prints[(COLUMBUS, Month(2007, 12))].value, 951.7)
        self.assertNotIn((SANDUSKY, Month(2007, 11)), prints)

    def test_a_metro_that_bls_published_as_not_available_is_a_void_with_the_footnote_as_its_reason(self):
        prints = by_key(bls_ces.first_prints(
            "metro", [release(Month(2010, 1), "metro_03192010.htm", date(2010, 3, 19))], fixture_page))
        void = prints[(MANHATTAN, Month(2010, 1))]
        self.assertEqual((void.value, void.void), (None, "(1) (Data not available.)"))

    def test_a_dash_in_the_metro_table_is_a_void(self):
        prints = by_key(bls_ces.first_prints(
            "metro", [release(Month(2017, 5), "metro_06282017.htm", date(2017, 6, 28))], fixture_page))
        void = prints[(SACRAMENTO, Month(2017, 5))]
        self.assertEqual((void.value, void.void), (None, "- (Data unavailable.)"))

    def test_a_footnote_number_without_a_note_saying_so_is_not_a_void(self):
        page = raw.Raw("https://example.test/p.htm", b"<html>1 Something else</html>", NOW)
        with self.assertRaisesRegex(ValueError, "not a level with 1 decimal"):
            bls_ces._print(OHIO, Month(2026, 1), "(1)", "", "bls-state-2026-01", NOW, page)

    def test_a_windows_1252_dash_in_a_name_still_matches_its_metro(self):
        self.assertEqual(bls_laus.match_metro("California", "Sacramento\u2013Arden-Arcade\u2013Roseville").series.place.id,
                         "40900")


class MetroDayTest(unittest.TestCase):
    def test_a_state_release_page_says_whether_the_metros_are_online_that_day(self):
        online = {"laus_01182008.htm": False, "laus_07182013.htm": True, "laus_05222020.htm": True,
                  "laus_01072026.htm": True}
        for name, expected in online.items():
            self.assertEqual(bls_ces._metros_online(fixture_page(_bls.ARCHIVE_URL + name).body), expected, name)

    def test_a_metro_is_first_seen_at_the_state_release_when_that_put_the_metros_online(self):
        days = {}
        bls_ces.first_prints("state", [release(Month(2025, 11), "laus_01072026.htm", date(2026, 1, 7))],
                             fixture_page, days=days)
        prints = by_key(bls_ces.first_prints(
            "metro", [release(Month(2025, 11), "metro_01162026.htm", date(2026, 1, 16))], fixture_page, days=days))
        columbus = prints[(COLUMBUS, Month(2025, 11))]
        self.assertEqual((columbus.release_id, columbus.first_seen_at),
                         ("bls-state-2025-11", datetime(2026, 1, 7, 15, 0, tzinfo=UTC)))

    def test_a_metro_is_first_seen_at_the_metro_release_when_the_state_release_does_not_say_so(self):
        days = {}
        bls_ces.first_prints("state", [release(Month(2007, 12), "laus_01182008.htm", date(2008, 1, 18))],
                             fixture_page, days=days)
        self.assertFalse(days[Month(2007, 12)].metros_online)
        prints = by_key(bls_ces.first_prints(
            "metro", [release(Month(2007, 12), "metro_01292008.htm", date(2008, 1, 29))], fixture_page, days=days))
        self.assertEqual(prints[(COLUMBUS, Month(2007, 12))].first_seen_at, datetime(2008, 1, 29, 15, 0, tzinfo=UTC))

    def test_a_metro_release_with_no_state_release_of_its_month_is_first_seen_at_the_metro_release(self):
        prints = by_key(bls_ces.first_prints(
            "metro", [release(Month(2025, 11), "metro_01162026.htm", date(2026, 1, 16))], fixture_page, days={}))
        self.assertEqual(prints[(COLUMBUS, Month(2025, 11))].first_seen_at, datetime(2026, 1, 16, 15, 0, tzinfo=UTC))

    def test_the_state_release_moved_to_the_afternoon_carries_its_page_hour_to_the_metros(self):
        days = {}
        bls_ces.first_prints("state", [release(Month(2013, 6), "laus_07182013.htm", date(2013, 7, 18))],
                             fixture_page, days=days)
        self.assertEqual(days[Month(2013, 6)].at, datetime(2013, 7, 18, 19, 0, tzinfo=UTC))
        self.assertTrue(days[Month(2013, 6)].metros_online)


class AbsentMetroTest(unittest.TestCase):
    def pages(self, january):
        december = release(Month(2007, 12), "metro_01292008.htm", date(2008, 1, 29))
        january_release = release(Month(2008, 1), "metro_03192008.htm", date(2008, 3, 19))
        ohio = ("sub0", "Ohio", ("5,000.0", "5,100.0", "5,001.0", "5,101.0"))
        pages = {
            december.url: metro_page(december.url, ("Nov 2006", "Nov 2007", "Dec 2006", "Dec 2007"), [
                ohio, ("sub1", "Columbus", ("951.0", "952.0", "950.0", "951.7")),
                ("sub1", "Sandusky", ("30.0", "30.5", "30.1", "30.4"))]),
            january_release.url: metro_page(january_release.url, ("Dec 2006", "Dec 2007", "Jan 2007", "Jan 2008"),
                                            [ohio, *january]),
        }
        return [december, january_release], pages

    def test_a_metro_that_bls_discontinued_is_void_for_the_months_of_absent(self):
        releases, pages = self.pages([("sub1", "Columbus", ("951.0", "951.7", "950.0", "951.0"))])
        prints = by_key(bls_ces.first_prints("metro", releases, pages.__getitem__))
        void = prints[(SANDUSKY, Month(2008, 1))]
        self.assertEqual((void.value, void.void, void.release_id), (None, _bls.MISSING, "bls-state-2008-01"))
        self.assertEqual(prints[(SANDUSKY, Month(2007, 12))].value, 30.4)
        self.assertEqual(prints[(COLUMBUS, Month(2008, 1))].value, 951.0)

    def test_a_metro_missing_from_a_release_in_any_other_month_stops_the_run(self):
        releases, pages = self.pages([("sub1", "Sandusky", ("30.0", "30.4", "30.1", "30.2"))])
        with self.assertRaises(ValueError) as stopped:
            bls_ces.first_prints("metro", releases, pages.__getitem__)
        for part in ("metro_03192008.htm", "Columbus, OH (SMU39181400000000001)", "RENAMED"):
            self.assertIn(part, str(stopped.exception))

    def test_absent_names_the_declared_metros_that_bls_left_out(self):
        declared = {s.id for s in bls_ces.METROS}
        self.assertEqual(len(bls_ces.SMALL_METROS), 49)
        self.assertEqual(len(bls_ces.ABSENT), 51)
        self.assertLessEqual(set(bls_ces.ABSENT), declared)
        self.assertEqual(bls_ces.ABSENT[SANDUSKY], ((Month(2008, 1), Month(2009, 5)), (Month(2015, 1), Month(2024, 12))))
        self.assertEqual({s for s, ranges in bls_ces.ABSENT.items() if len(ranges) != 1}, {SANDUSKY})

    def test_sandusky_is_absent_for_two_ranges_and_has_values_between_them(self):
        absent = {m: bls_ces._absent(SANDUSKY, m) for m in (
            Month(2007, 12), Month(2008, 1), Month(2009, 5), Month(2009, 6), Month(2010, 1), Month(2014, 12),
            Month(2015, 1), Month(2024, 12), Month(2025, 1))}
        self.assertEqual([m for m, gone in absent.items() if gone],
                         [Month(2008, 1), Month(2009, 5), Month(2015, 1), Month(2024, 12)])

    def test_sandusky_missing_from_a_release_of_2010_stops_the_run(self):
        columns = ("Dec 2008", "Dec 2009", "Jan 2009", "Jan 2010")
        ohio = ("sub0", "Ohio", ("5,000.0", "5,100.0", "5,001.0", "5,101.0"))
        december = release(Month(2009, 12), "metro_01272010.htm", date(2010, 1, 27))
        january = release(Month(2010, 1), "metro_03192010.htm", date(2010, 3, 19))
        pages = {
            december.url: metro_page(december.url, ("Nov 2008", "Nov 2009", "Dec 2008", "Dec 2009"), [
                ohio, ("sub1", "Columbus", ("951.0", "952.0", "950.0", "951.7")),
                ("sub1", "Sandusky", ("30.0", "30.5", "30.1", "30.4"))]),
            january.url: metro_page(january.url, columns, [
                ohio, ("sub1", "Columbus", ("951.0", "951.7", "950.0", "951.0"))]),
        }
        with self.assertRaises(ValueError) as stopped:
            bls_ces.first_prints("metro", [december, january], pages.__getitem__)
        for part in ("metro_03192010.htm", "Sandusky, OH (SMU39417800000000001)"):
            self.assertIn(part, str(stopped.exception))


class FetchLatestTest(unittest.TestCase):
    def test_the_newest_archived_releases_fill_the_months_a_missed_run_left_out(self):
        prints = by_key(bls_ces.fetch_latest(NOW, fixture_page))
        self.assertEqual({s for s, _ in prints}, {s.id for s in bls_ces.SERIES})
        september = prints[(OHIO, Month(2026, 9))]
        self.assertEqual((september.release_id, september.first_seen_at),
                         ("bls-state-2026-09", datetime(2026, 10, 20, 14, 0, tzinfo=UTC)))
        self.assertEqual(prints[(OHIO, Month(2026, 7))].release_id, "bls-state-2026-07")
        columbus = prints[(COLUMBUS, Month(2026, 8))]
        self.assertEqual((columbus.value, columbus.release_id, columbus.first_seen_at),
                         (1199.7, "bls-state-2026-08", datetime(2026, 9, 18, 14, 0, tzinfo=UTC)))
        self.assertNotIn((COLUMBUS, Month(2026, 9)), prints)
        self.assertNotIn((OHIO, Month(2026, 6)), prints)

    def test_a_flat_file_month_whose_state_release_is_out_is_recorded_at_that_release_for_states_and_metros(self):
        page = flat_file(month_rows(Month(2026, 10)), NOW)
        prints = by_key(bls_ces.fetch_latest(NOW, with_flat(fixture_page, page)))
        for sid in (OHIO, CALIFORNIA, COLUMBUS):
            p = prints[(sid, Month(2026, 10))]
            self.assertEqual((p.value, p.release_id, p.first_seen_at, p.evidence),
                             (1000.0, "bls-state-2026-10", OCTOBER_STATE_RELEASE, page.evidence), sid)
        self.assertEqual(len([p for p in prints.values() if p.period == Month(2026, 10)]), len(bls_ces.SERIES))

    def test_a_flat_file_read_before_the_state_release_says_nothing_about_its_month(self):
        read_early = flat_file(month_rows(Month(2026, 10)), datetime(2026, 11, 20, 14, 59, tzinfo=UTC))
        prints = bls_ces.fetch_latest(NOW, with_flat(fixture_page, read_early))
        self.assertEqual([p for p in prints if p.period == Month(2026, 10)], [])
        early_now = datetime(2026, 11, 20, 14, 59, tzinfo=UTC)
        prints = bls_ces.fetch_latest(early_now, with_flat(fixture_page, flat_file(month_rows(Month(2026, 10)), NOW)))
        self.assertEqual([p for p in prints if p.period == Month(2026, 10)], [])

    def test_a_metro_waits_for_its_own_release_when_the_state_release_does_not_put_it_online(self):
        def elsewhere(url):
            page = fixture_page(url)
            if "laus_" in url:
                return raw.Raw(url, re.sub(rb"are\s+available\s+online", b"are available elsewhere", page.body),
                               page.fetched_at)
            return page

        prints = by_key(bls_ces.fetch_latest(NOW, with_flat(elsewhere, flat_file(month_rows(Month(2026, 10)), NOW))))
        self.assertIn((OHIO, Month(2026, 10)), prints)
        self.assertNotIn((COLUMBUS, Month(2026, 10)), prints)
        later = flat_file(month_rows(Month(2026, 10)), AFTER_OCTOBER_METRO_RELEASE)
        out = by_key(bls_ces.fetch_latest(AFTER_OCTOBER_METRO_RELEASE, with_flat(elsewhere, later)))
        self.assertEqual(out[(COLUMBUS, Month(2026, 10))].first_seen_at, OCTOBER_METRO_RELEASE)

    def test_a_metro_missing_from_the_flat_file_is_never_void_before_its_metro_release(self):
        page = flat_file(month_rows(Month(2026, 10), missing={COLUMBUS}), NOW)
        prints = by_key(bls_ces.fetch_latest(NOW, with_flat(fixture_page, page)))
        self.assertNotIn((COLUMBUS, Month(2026, 10)), prints)
        self.assertEqual([p for p in prints.values() if p.void], [])
        self.assertEqual(prints[(OHIO, Month(2026, 10))].value, 1000.0)

    def test_a_metro_missing_after_its_metro_release_stops_the_run_and_never_becomes_a_void(self):
        page = flat_file(month_rows(Month(2026, 10), missing={COLUMBUS}), AFTER_OCTOBER_METRO_RELEASE)
        with self.assertRaises(ValueError) as stopped:
            bls_ces.fetch_latest(AFTER_OCTOBER_METRO_RELEASE, with_flat(fixture_page, page))
        for part in ("Columbus, OH (SMU39181400000000001)", "2026-10", "ABSENT"):
            self.assertIn(part, str(stopped.exception))

    def test_a_state_missing_from_the_flat_file_stops_the_run(self):
        page = flat_file(month_rows(Month(2026, 10), missing={OHIO}), NOW)
        with self.assertRaisesRegex(ValueError, r"Ohio, OH \(SMS39000000000000001\)"):
            bls_ces.fetch_latest(NOW, with_flat(fixture_page, page))

    def test_a_renamed_metro_takes_its_value_from_the_flat_file_not_a_void(self):
        rows = month_rows(Month(2026, 8), value=lambda s: "1199.9" if s.id == COLUMBUS else "1000.0")
        page = flat_file(rows, NOW)
        prints = by_key(bls_ces.fetch_latest(NOW, with_flat(renamed_columbus(fixture_page), page)))
        columbus = prints[(COLUMBUS, Month(2026, 8))]
        self.assertEqual((columbus.value, columbus.void, columbus.release_id, columbus.evidence),
                         (1199.9, None, "bls-state-2026-08", page.evidence))
        self.assertEqual([p for p in prints.values() if p.void], [])

    def test_a_renamed_metro_that_the_flat_file_lacks_exits_1_naming_the_unmatched_row(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)
        pages = root / "raw" / "bls_ces"
        shutil.copytree(PAGES, pages)
        url = _bls.ARCHIVE_URL + "metro_09302026.htm"
        (pages / raw.file_name(url)).write_bytes(renamed_columbus(fixture_page)(url).body)
        with self.assertRaises(SystemExit) as stopped:
            fetch(root / "ledger", pages.parent)
        message = str(stopped.exception.code)
        self.assertIn("Dublin-Columbus, Ohio", message)
        self.assertIn("SMU39181400000000001", message)
        self.assertFalse((root / "ledger").exists())

    def test_footnote_x_and_a_dash_in_the_flat_file_record_a_void(self):
        rows = month_rows(Month(2026, 10), footnotes={OHIO: "X"}, value=lambda s: "-" if s.id == COLUMBUS else "1000.0")
        prints = by_key(bls_ces.fetch_latest(NOW, with_flat(fixture_page, flat_file(rows, NOW))))
        ohio, columbus = prints[(OHIO, Month(2026, 10))], prints[(COLUMBUS, Month(2026, 10))]
        self.assertEqual((ohio.value, ohio.void), (None, _bls.LAPSE))
        self.assertEqual((columbus.value, columbus.void), (None, _bls.VOIDS["-"]))

    def test_footnote_c_is_an_errata_candidate_in_the_log_and_never_changes_the_ledger(self):
        ledger = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, ledger)
        self.assertEqual(fetch(ledger)[0], 0)
        before = {p.name: p.read_bytes() for p in ledger.iterdir()}
        pages = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, pages)
        shutil.copytree(PAGES, pages / "bls_ces")
        flat = pages / "bls_ces" / raw.file_name(FLAT)
        lines = flat.read_text().splitlines(keepends=True)
        at = next(i for i, line in enumerate(lines) if line.startswith(OHIO))
        year, period = (f.strip() for f in lines[at].split("\t")[1:3])
        lines[at] = f"{OHIO:<30}\t{year}\t{period}\t{'5000.0':>12}\tC\r\n"
        flat.write_text("".join(lines))
        code, out, err = fetch(ledger, pages)
        self.assertEqual(code, 0)
        self.assertIn(f"errata candidate: {OHIO} {year}-{period[1:]}: BLS footnote C marks 5000.0 as corrected", err)
        self.assertIn(", 0 new Prints", out)
        self.assertEqual({p.name: p.read_bytes() for p in ledger.iterdir()}, before)


class FlatFileTest(unittest.TestCase):
    def test_the_flat_file_is_read_by_series_and_leaves_out_annual_averages_and_other_series(self):
        body = (b"series_id                     \tyear\tperiod\t       value\tfootnote_codes\r\n"
                b"SMS39000000000000001          \t2026\tM09\t      5688.3\tP\r\n"
                b"SMS39000000000000001          \t2026\tM13\t      5600.0\t\r\n"
                b"SMU39181400000000011          \t2026\tM09\t       100.0\t\r\n"
                b"SMS01000000000000001          \t2026\tM09\t      2000.0\t\r\n")
        found = bls_ces._read_flat(raw.Raw(FLAT, body, NOW), {OHIO})
        self.assertEqual(found, {OHIO: [_bls.Observation(Month(2026, 9), "5688.3", "P")]})

    def test_a_file_without_the_bls_header_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "not a BLS time.series data file"):
            bls_ces._read_flat(raw.Raw(FLAT, b"<html>Access Denied</html>\n", NOW), {OHIO})

    def test_a_cut_flat_file_fixture_names_the_months_it_holds(self):
        name = raw.file_name(FLAT)
        held = sorted({tuple(f.strip() for f in line.split("\t")[1:3])
                       for line in (PAGES / name).read_text().splitlines()[1:]})
        cut = json.loads((PAGES / f"{name}.meta.json").read_text(encoding="utf-8"))["cut"]
        self.assertEqual(cut, "only the declared Series' rows for " + ", ".join(f"{y}-{p[1:]}" for y, p in held))


class FetchCommandTest(unittest.TestCase):
    def test_a_second_fetch_records_nothing(self):
        ledger = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, ledger)
        prints = by_key(bls_ces.fetch_latest(NOW, fixture_page))
        code, out, _ = fetch(ledger)
        self.assertEqual((code, out), (0, f"bls_ces: {len(bls_ces.SERIES)} Series, {len(prints)} new Prints\n"))
        self.assertEqual(fetch(ledger)[:2], (0, f"bls_ces: {len(bls_ces.SERIES)} Series, 0 new Prints\n"))


class ScheduleTest(unittest.TestCase):
    def test_every_ces_series_is_on_the_state_release_and_none_is_on_the_metro_release(self):
        releases = {r.id: r for r in bls_ces.schedule(NOW, fixture_page)}
        self.assertTrue(all(i.startswith("bls-state-") for i in releases))
        state = releases["bls-state-2027-01"]
        self.assertEqual((state.at, state.period), (datetime(2027, 3, 15, 14, 0, tzinfo=UTC), Month(2027, 1)))
        self.assertEqual(state.series, tuple(s.id for s in bls_ces.SERIES))
        self.assertIn(COLUMBUS, state.series)
        self.assertIn(OHIO, state.series)

    def test_the_next_metro_release_is_dated_on_the_next_state_release(self):
        now = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
        upcoming = min((r for r in bls_ces.schedule(now, fixture_page) if r.at >= now), key=lambda r: r.at)
        metro_release = {r.id: r.at for r in bls_laus.schedule(now, fixture_page)}["bls-metro-2026-11"]
        self.assertEqual((upcoming.id, upcoming.at), ("bls-state-2026-11", datetime(2026, 12, 18, 15, 0, tzinfo=UTC)))
        self.assertIn(COLUMBUS, upcoming.series)
        self.assertLess(upcoming.at, metro_release)


class AgencyRulesTest(unittest.TestCase):
    def test_a_403_names_the_user_agent_rule(self):
        def forbidden(url):
            raise urllib.error.HTTPError(url, 403, "Forbidden", None, None)

        with self.assertRaisesRegex(PermissionError, r"403 Forbidden.*User-Agent.*pss\.htm.*us-game/0.*"
                                                     r"403 to a User-Agent that does give a contact means BLS blocks "
                                                     r"this host or network"):
            bls_ces.fetch_latest(NOW, forbidden)


class LedgerTest(unittest.TestCase):
    def test_every_declared_series_has_a_committed_ledger_file_and_every_file_is_declared(self):
        self.assertEqual({p.stem for p in LEDGER_DIR.glob("SM*.json")}, {s.id for s in bls_ces.SERIES})

    def test_california_april_2020_is_the_first_print_of_the_archived_state_release(self):
        first = Ledger.load(path_for(LEDGER_DIR, CALIFORNIA)).versions[Month(2020, 4)]
        self.assertEqual(len(first), 1)
        self.assertEqual((first[0].value, first[0].release_id, first[0].first_seen_at),
                         (15049.3, "bls-state-2020-04", datetime(2020, 5, 22, 14, 0, tzinfo=UTC)))
        self.assertEqual(first[0].evidence.url, _bls.ARCHIVE_URL + "laus_05222020.htm")
        page = fixture_page(first[0].evidence.url)
        self.assertEqual(first[0].evidence.sha256, page.evidence.sha256)
        self.assertIn(b"15,049.3", table_row(page, rb"Table 3\.\s+Employees", "California"))

    def test_columbus_march_2023_is_first_seen_at_the_state_release_and_cites_the_later_metro_page(self):
        first = Ledger.load(path_for(LEDGER_DIR, COLUMBUS)).versions[Month(2023, 3)]
        self.assertEqual(len(first), 1)
        self.assertEqual((first[0].value, first[0].release_id, first[0].first_seen_at),
                         (1136.5, "bls-state-2023-03", datetime(2023, 4, 21, 14, 0, tzinfo=UTC)))
        cited = fixture_page(first[0].evidence.url)
        self.assertEqual(first[0].evidence.url, _bls.ARCHIVE_URL + "metro_05032023.htm")
        self.assertEqual(first[0].evidence.sha256, cited.evidence.sha256)
        # The page that sets the time is the state release the Print's own release id names, not the cited page.
        state = fixture_page(_bls.ARCHIVE_URL + "laus_04212023.htm")
        self.assertTrue(bls_ces._metros_online(state.body))
        self.assertEqual(_bls.release_at(date(2023, 4, 21), state.body), first[0].first_seen_at)
        self.assertLess(first[0].first_seen_at, _bls.release_at(date(2023, 5, 3), cited.body))

    def test_california_january_2024_keeps_the_first_print_that_a_revision_replaced(self):
        first = Ledger.load(path_for(LEDGER_DIR, CALIFORNIA)).versions[Month(2024, 1)]
        self.assertEqual([(p.value, p.first_seen_at) for p in first],
                         [(18007.0, datetime(2024, 3, 11, 14, 0, tzinfo=UTC))])

    def test_every_state_is_eligible_and_the_10_metros_that_start_in_2025_are_not(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            main(["eligible", "--source", "bls_ces", "--ledger", str(LEDGER_DIR), "--now", "2026-11-27T18:00Z"])
        lines = dict(line.split(": ", 1) for line in out.getvalue().splitlines() if line.startswith("SM"))
        self.assertEqual(len(lines), len(bls_ces.SERIES))
        states = [lines[s.id] for s in bls_ces.STATES]
        # A state is eligible for the month after its latest Print seen by NOW. The ledger sets that month, so the
        # test holds when a refresh adds later months, and fails when the target is not the month after the tail.
        expected = [f"eligible for {latest_print(s.id).period.next()}" for s in bls_ces.STATES]
        self.assertEqual(states, expected)
        self.assertTrue(all(latest_print(s.id).period >= Month(2026, 9) for s in bls_ces.STATES))
        self.assertEqual(sum(v.startswith("ineligible: ") for v in lines.values()), 10)

    def test_a_state_naive_is_its_latest_print_and_a_metro_naive_adds_a_seasonal_year(self):
        def baselines(series_id):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                main(["baselines", series_id, "--ledger", str(LEDGER_DIR), "--now", "2026-11-27T18:00Z"])
            return out.getvalue()

        state, metro = baselines(OHIO), baselines(COLUMBUS)
        last = latest_print(OHIO)
        self.assertIn(f"naive: {last.value}\nperiod L: {last.period} ({last.value})\n"
                      "seasonal year: none (SA uses the latest value alone)", state)
        # A metro is not seasonally adjusted: its Naive adds the change over the year-ago stretch, which runs from
        # the latest printed month a year back to the target month a year back.
        tail = latest_print(COLUMBUS).period
        self.assertIn(f"seasonal year: {tail.next().back().year} ({tail.back()} to {tail.next().back()}, 12 months back)", metro)


def fetch(ledger, pages=PAGES.parent):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main(["fetch", "bls_ces", "--offline", "--raw", str(pages), "--ledger", str(ledger),
                     "--now", "2026-11-27T18:00Z"])
    return code, out.getvalue(), err.getvalue()


if __name__ == "__main__":
    unittest.main()
