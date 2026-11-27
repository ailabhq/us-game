"""The BLS LAUS source, on the pages saved in tests/fixtures/game/raw/bls_laus."""

import contextlib
import io
import json
import shutil
import tempfile
import unittest
import urllib.error
from datetime import UTC, date, datetime
from pathlib import Path
from unittest import mock

from game import raw
from game.__main__ import main
from game.ledger import LEDGER_DIR
from game.model import Adjustment, Cadence, Month
from game.sources import _bls, bls_laus

PAGES = Path(__file__).parents[1] / "fixtures" / "game" / "raw" / "bls_laus"
WEB_DATA = Path(__file__).parents[2] / "web" / "data"
NOW = datetime(2026, 11, 27, 18, 0, tzinfo=UTC)
OHIO, COLUMBUS, FRANKLIN = "LASST390000000000003", "LAUMT391814000000003", "LAUCN390490000000003"
SANDUSKY = "LAUMT394178000000003"
UNADJUSTED = _bls.FLAT_URL.format("la", "la.data.0.CurrentU25-29")


def fixture_page(url):
    return raw.offline(PAGES)(url)


def release(month, name, day):
    return _bls.Archived(month, _bls.ARCHIVE_URL + name, day)


def edited_flat_files(edit, fetched_at=None):
    """The fixture flat files with `edit` applied to each line after the header: it returns the
    line's new text, which may hold several lines, or None to drop the line. `fetched_at` replaces
    the files' capture time."""
    def get(url):
        page = fixture_page(url)
        if "/pub/time.series/" not in url:
            return page
        header, *lines = page.body.decode().splitlines(keepends=True)
        kept = [e for e in (edit(line) for line in lines) if e is not None]
        return raw.Raw(url, (header + "".join(kept)).encode(), fetched_at or page.fetched_at)
    return get


def renamed_columbus(get):
    """`get`, with Columbus, OH named Dublin-Columbus in the newest metro release, as BLS would if its
    first principal city changed."""
    def renamed(url):
        page = get(url)
        if not url.endswith("metro_09302026.htm"):
            return page
        ohio = page.body.index(b'class="sub0">Ohio')
        body = page.body[:ohio] + page.body[ohio:].replace(b'class="sub1">Columbus</p>',
                                                           b'class="sub1">Dublin-Columbus</p>', 1)
        assert body != page.body
        return raw.Raw(url, body, page.fetched_at)
    return renamed


def by_key(prints):
    return {(p.series_id, p.period): p for p in prints}


def shown(p):
    return p.value, p.void, p.release_id, p.first_seen_at


def september_as_october(line):
    """A flat file line, followed by the same reading for October 2026 if it is September's."""
    return line + line.replace("M09", "M10") if "\t2026\tM09\t" in line else line


def metro_october_release():
    return {r.id: r.at for r in bls_laus.schedule(NOW, fixture_page)}["bls-metro-2026-10"]


def metro_page(url, months, rows):
    """A metro release page shaped like BLS's January and February tables: no `headers` ids, and one
    rate column per entry of `months`. Each row is (class, name, rates)."""
    n = len(months)
    labels = "".join(f"<th>{m}</th>" for m in months)
    head = (f'<thead><tr><th rowspan="3">State and area</th><th colspan="{n}">Civilian labor force</th>'
            f'<th colspan="{2 * n}">Unemployed</th></tr><tr>{"".join(f"<th rowspan=2>{m}</th>" for m in months)}'
            f'<th colspan="{n}">Number</th><th colspan="{n}">Percent of labor force</th></tr>'
            f"<tr>{labels}{labels}</tr></thead>")
    body = "".join(f'<tr><th><p class="{cls}">{name}</p></th>' + "<td>1,000</td>" * 2 * n
                   + "".join(f"<td>{r}</td>" for r in rates) + "</tr>" for cls, name, rates in rows)
    caption = "<caption>Table 1. Civilian labor force and unemployment by state and metropolitan area</caption>"
    return raw.Raw(url, f"<html><table>{caption}{head}<tbody>{body}</tbody></table></html>".encode(),
                   datetime(2026, 5, 1, tzinfo=UTC))


class SeriesTest(unittest.TestCase):
    def test_states_are_seasonally_adjusted_and_metros_and_counties_are_not(self):
        kinds = {}
        for s in bls_laus.SERIES:
            kinds.setdefault((s.place.kind, s.id[:5], s.adjustment), []).append(s)
            self.assertEqual((s.source, s.unit, s.decimals, s.cadence), ("bls_laus", "percent", 1, Cadence.MONTHLY))
        self.assertEqual({k: len(v) for k, v in kinds.items()}, {
            ("state", "LASST", Adjustment.SA): 51,
            ("metro", "LAUMT", Adjustment.NSA): 387,
            ("county", "LAUCN", Adjustment.NSA): 3143,
        })

    def test_places_off_usaciv_map_carry_population_0(self):
        states = {s["abbr"]: s["population"] for s in json.loads((WEB_DATA / "states.json").read_text())}
        by_id = {s.id: s for s in bls_laus.SERIES}
        self.assertEqual(by_id[OHIO].population, int(states["OH"]))
        self.assertGreater(by_id[COLUMBUS].population, 0)
        for off_map in ("LASST020000000000003", "LAUMT154652000000003", "LAUCN150030000000003"):
            self.assertEqual(by_id[off_map].population, 0, off_map)

    def test_bls_files_davenport_under_illinois(self):
        davenport = next(m for m in bls_laus.METROS if m.series.place.id == "19340")
        self.assertEqual(davenport.series.id, "LAUMT171934000000003")

    def test_every_declared_series_has_a_committed_ledger_file_and_every_file_is_declared(self):
        self.assertEqual({p.stem for p in LEDGER_DIR.glob("LA*.json")}, {s.id for s in bls_laus.SERIES})


class ArchiveTest(unittest.TestCase):
    def test_the_index_lists_each_html_release_from_january_2008_and_skips_unpublished_months(self):
        states = _bls.archive(fixture_page, "laus")
        self.assertEqual(states[0], release(Month(2007, 12), "laus_01182008.htm", date(2008, 1, 18)))
        months = [a.month for a in states]
        self.assertNotIn(Month(2013, 9), months)
        self.assertNotIn(Month(2025, 10), months)
        self.assertIn(Month(2021, 7), months)

    def test_a_release_takes_its_hour_from_the_for_release_line_of_its_page(self):
        prints = by_key(bls_laus.first_prints(
            "state", [release(Month(2013, 6), "laus_07182013.htm", date(2013, 7, 18))], fixture_page))
        ohio = prints[(OHIO, Month(2013, 6))]
        self.assertEqual((ohio.release_id, ohio.first_seen_at),
                         ("bls-state-2013-06", datetime(2013, 7, 18, 19, 0, tzinfo=UTC)))

    def test_the_hour_defaults_to_10_et_for_a_page_without_the_line(self):
        self.assertEqual(_bls.release_at(date(2008, 3, 11), b"<html>No line</html>"),
                         datetime(2008, 3, 11, 14, 0, tzinfo=UTC))
        self.assertEqual(_bls.release_at(date(2008, 3, 11)), datetime(2008, 3, 11, 14, 0, tzinfo=UTC))
        self.assertEqual(_bls.release_at(date(2008, 1, 18), b"<p>For release: 10:00 A.M. EST</p>"),
                         datetime(2008, 1, 18, 15, 0, tzinfo=UTC))

    def test_a_release_moved_to_the_afternoon_is_not_out_before_its_page_says(self):
        july = release(Month(2013, 6), "laus_07182013.htm", date(2013, 7, 18))
        self.assertEqual(bls_laus._released([july], datetime(2013, 7, 18, 15, 0, tzinfo=UTC), fixture_page), [])
        self.assertEqual(bls_laus._released([july], datetime(2013, 7, 18, 19, 0, tzinfo=UTC), fixture_page), [july])

    def test_a_state_release_table_gives_every_state_its_first_print(self):
        prints = bls_laus.first_prints("state", [release(Month(2025, 11), "laus_01072026.htm", date(2026, 1, 7))],
                                       fixture_page)
        self.assertEqual(len(prints), 51)
        ohio = by_key(prints)[(OHIO, Month(2025, 11))]
        self.assertEqual((ohio.value, ohio.release_id, ohio.first_seen_at),
                         (4.5, "bls-state-2025-11", datetime(2026, 1, 7, 15, 0, tzinfo=UTC)))

    def test_a_preformatted_state_release_from_2008(self):
        prints = by_key(bls_laus.first_prints(
            "state", [release(Month(2007, 12), "laus_01182008.htm", date(2008, 1, 18))], fixture_page))
        self.assertEqual(len(prints), 51)
        self.assertEqual(prints[(OHIO, Month(2007, 12))].value, 6.0)
        self.assertNotIn((OHIO, Month(2007, 11)), prints)

    def test_october_2025_is_a_void_from_footnote_x_first_shown_by_the_november_release(self):
        prints = by_key(bls_laus.first_prints("state", [
            release(Month(2025, 9), "laus_12112025.htm", date(2025, 12, 11)),
            release(Month(2025, 11), "laus_01072026.htm", date(2026, 1, 7)),
        ], fixture_page))
        october = prints[(OHIO, Month(2025, 10))]
        self.assertEqual((october.value, october.void, october.release_id),
                         (None, "X (Data unavailable due to the 2025 lapse in appropriations.)", "bls-state-2025-11"))
        self.assertEqual(prints[(OHIO, Month(2025, 9))].value, 4.8)

    def test_a_metro_release_table_gives_every_metro_its_first_print(self):
        prints = by_key(bls_laus.first_prints(
            "metro", [release(Month(2025, 11), "metro_01162026.htm", date(2026, 1, 16))], fixture_page))
        self.assertEqual(len(prints), len(bls_laus.METROS))
        self.assertEqual(prints[(COLUMBUS, Month(2025, 11))].value, 3.6)

    def test_a_preformatted_metro_release_follows_a_metro_through_its_rename(self):
        prints = by_key(bls_laus.first_prints(
            "metro", [release(Month(2007, 12), "metro_01292008.htm", date(2008, 1, 29))], fixture_page))
        self.assertEqual(bls_laus.match_metro("California", "Los Angeles-Long Beach-Santa Ana").series.id,
                         "LAUMT063108000000003")
        self.assertEqual(prints[("LAUMT063108000000003", Month(2007, 12))].value, 5.0)
        self.assertEqual(prints[(COLUMBUS, Month(2007, 12))].value, 4.9)

    def test_a_windows_1252_dash_in_a_utf_8_page_still_names_its_metro(self):
        text = _bls.page_text(b"Coeur d\x92Alene, Scranton\xe2\x80\x93Wilkes-Barre, Sacramento\x96Roseville")
        self.assertEqual(text, "Coeur d\u2019Alene, Scranton\u2013Wilkes-Barre, Sacramento\u2013Roseville")
        sacramento = bls_laus.match_metro("California", "Sacramento\u2013Arden-Arcade\u2013Roseville")
        self.assertEqual(sacramento.series.place.id, "40900")

    def test_a_metro_that_bls_did_not_table_from_2015_to_2024_is_void_for_those_months(self):
        december = release(Month(2014, 12), "metro_01302015.htm", date(2015, 1, 30))
        january = release(Month(2015, 1), "metro_03202015.htm", date(2015, 3, 20))
        pages = {
            december.url: metro_page(december.url, ("Dec<br />2013", "Nov<br />2014", "Dec<br />2014"), [
                ("sub0", "Ohio", ("6.0", "5.0", "5.2")), ("sub1", "Columbus", ("4.0", "3.1", "4.2")),
                ("sub1", "Sandusky", ("6.0", "5.5", "5.0"))]),
            january.url: metro_page(january.url, ("Jan<br />2014", "Dec<br />2014", "Jan<br />2015"), [
                ("sub0", "Ohio", ("6.0", "5.2", "5.5")), ("sub1", "Columbus", ("4.0", "4.2", "4.5"))]),
        }
        prints = by_key(bls_laus.first_prints("metro", [december, january], pages.__getitem__))
        self.assertEqual(prints[(SANDUSKY, Month(2014, 12))].value, 5.0)
        void = prints[(SANDUSKY, Month(2015, 1))]
        self.assertEqual((void.value, void.void, void.release_id), (None, _bls.MISSING, "bls-metro-2015-01"))
        self.assertEqual(prints[(COLUMBUS, Month(2015, 1))].value, 4.5)

    def test_a_metro_with_no_row_stops_the_run_unless_the_flat_file_has_its_value(self):
        january = release(Month(2026, 1), "metro_04162026.htm", date(2026, 4, 16))
        february = release(Month(2026, 2), "metro_04292026.htm", date(2026, 4, 29))
        cleveland = ("sub1", "Cleveland-Elyria", ("4.4", "4.0", "5.1"))
        pages = {
            january.url: metro_page(january.url, ("Jan<br />2025", "Dec<br />2025", "Jan<br />2026"), [
                ("sub0", "Ohio", ("4.0", "3.9", "4.6")), ("sub1", "Columbus", ("3.6", "3.1", "4.2")), cleveland]),
            february.url: metro_page(february.url, ("Feb<br />2025", "Jan<br />2026", "Feb<br />2026"), [
                ("sub0", "Ohio", ("4.0", "4.6", "4.5")), ("sub1", "Dublin-Columbus", ("3.7", "4.2", "4.4")),
                cleveland]),
        }
        with self.assertRaises(ValueError) as stopped:
            bls_laus.first_prints("metro", [january, february], pages.__getitem__)
        for part in ("metro_04292026.htm", "Columbus, OH (LAUMT391814000000003)", "Dublin-Columbus, Ohio", "RENAMED"):
            self.assertIn(part, str(stopped.exception))
        flat = raw.Raw(UNADJUSTED, b"", datetime(2026, 5, 1, tzinfo=UTC))
        prints = by_key(bls_laus.first_prints(
            "metro", [january, february], pages.__getitem__,
            flat=(flat, {COLUMBUS: [_bls.Observation(Month(2026, 2), "4.4", "")]})))
        found = prints[(COLUMBUS, Month(2026, 2))]
        self.assertEqual((found.value, found.void, found.release_id, found.evidence), (4.4, None, "bls-metro-2026-02",
                                                                                         flat.evidence))

    def test_a_preformatted_table_without_a_line_of_years_is_an_error(self):
        body = b"<PRE>\nTable 1.  Civilian labor force and unemployment by state and metropolitan area\nOhio  1.0\n</PRE>"
        with self.assertRaisesRegex(ValueError, "no line of column years"):
            _bls.text_table(body, "Table 1")

    def test_a_preformatted_table_reads_leader_dots_run_into_numbers_footnote_digits_and_corrected_cells(self):
        def columns(texts):
            return " " * 40 + "".join(f"{t:>9}" for t in texts)

        lines = [
            "Table 1.  Civilian labor force and unemployment by state and metropolitan area",
            columns(["Jan.", "Dec.", "Jan."] * 3),
            columns(["2009", "2009", "2010p"] * 3),
            "California..............  18,000.0 18,100.0 18,200.0 1,800.0 2,200.0 2,300.0 10.0 12.1 12.7",
            "  Sacramento--Arden-Arcade--",
            "     Roseville..............1,062.0  1,041.4  1,060.7  106.3  126.8  138.8  10.0  12.2  13.1",
            "  Salinas.................    206.8    208.8    210.9   31.6   33.6   37.5  15.3  16.1  17.8",
            "Missouri................   3,000.0  3,000.0  3,000.0  300.0  300.0  300.0  c9.1   9.5  10.2",
            "  St. Louis1............   1,400.0  1,400.0  1,400.0  140.0  140.0  140.0   9.9  10.1  11.1",
        ]
        january = release(Month(2010, 1), "metro_03192010.htm", date(2010, 3, 19))
        page = raw.Raw(january.url, ("<PRE>\n" + "\n".join(lines) + "\n</PRE>").encode(),
                       datetime(2010, 4, 1, tzinfo=UTC))
        prints = by_key(bls_laus.first_prints("metro", [january], {january.url: page}.__getitem__))
        self.assertEqual({sid: p.value for (sid, _), p in prints.items()},
                         {"LAUMT064090000000003": 13.1, "LAUMT064150000000003": 17.8, "LAUMT294118000000003": 11.1})


class FetchLatestTest(unittest.TestCase):
    def test_the_flat_files_give_each_series_its_latest_month_first_seen_at_its_scheduled_release(self):
        prints = by_key(bls_laus.fetch_latest(NOW, fixture_page))
        self.assertEqual({sid for sid, _ in prints}, {s.id for s in bls_laus.SERIES})
        franklin = prints[(FRANKLIN, Month(2026, 9))]
        self.assertEqual((franklin.value, franklin.release_id, franklin.first_seen_at),
                         (3.4, "bls-metro-2026-09", datetime(2026, 10, 28, 14, 0, tzinfo=UTC)))
        self.assertEqual(prints[(COLUMBUS, Month(2026, 9))].value, 3.3)

    def test_the_newest_archived_releases_fill_the_months_a_missed_run_left_out(self):
        prints = by_key(bls_laus.fetch_latest(NOW, fixture_page))
        august = prints[(OHIO, Month(2026, 8))]
        self.assertEqual((august.release_id, august.first_seen_at),
                         ("bls-state-2026-08", datetime(2026, 9, 18, 14, 0, tzinfo=UTC)))
        self.assertEqual(prints[(COLUMBUS, Month(2026, 6))].release_id, "bls-metro-2026-06")
        self.assertNotIn((OHIO, Month(2026, 6)), prints)
        self.assertNotIn((FRANKLIN, Month(2026, 8)), prints)

    def test_a_month_in_the_flat_file_before_its_metro_release_is_not_recorded(self):
        def columbus_a_month_early(line):
            return line + line.replace("M09", "M10") if line.startswith(COLUMBUS) and "\t2026\tM09\t" in line else line

        early = by_key(bls_laus.fetch_latest(NOW, edited_flat_files(columbus_a_month_early)))
        plain = by_key(bls_laus.fetch_latest(NOW, fixture_page))
        self.assertNotIn((COLUMBUS, Month(2026, 10)), early)
        self.assertEqual({k: shown(p) for k, p in early.items()}, {k: shown(p) for k, p in plain.items()})
        self.assertIsNotNone(plain[(FRANKLIN, Month(2026, 9))].value)

    def test_a_month_in_the_flat_file_is_recorded_once_its_metro_release_is_out(self):
        out = metro_october_release()
        prints = by_key(bls_laus.fetch_latest(out, edited_flat_files(september_as_october, fetched_at=out)))
        franklin = prints[(FRANKLIN, Month(2026, 10))]
        self.assertEqual((franklin.value, franklin.release_id, franklin.first_seen_at),
                         (3.4, "bls-metro-2026-10", out))
        self.assertEqual([p for p in prints.values() if p.period == Month(2026, 10) and p.void], [])
        self.assertNotIn((FRANKLIN, Month(2026, 9)), prints)

    def test_a_series_missing_from_the_flat_file_after_its_metro_release_is_void(self):
        def without_franklin_in_october(line):
            return None if line.startswith(FRANKLIN) and "\t2026\tM09\t" in line else september_as_october(line)

        out = metro_october_release()
        prints = by_key(bls_laus.fetch_latest(out, edited_flat_files(without_franklin_in_october, fetched_at=out)))
        void = prints[(FRANKLIN, Month(2026, 10))]
        self.assertEqual((void.value, void.void, void.release_id, void.first_seen_at),
                         (None, _bls.MISSING, "bls-metro-2026-10", out))
        self.assertEqual(prints[(COLUMBUS, Month(2026, 10))].value, 3.3)

    def test_a_flat_file_read_before_the_metro_release_says_nothing_about_it(self):
        prints = by_key(bls_laus.fetch_latest(metro_october_release(), edited_flat_files(september_as_october)))
        self.assertEqual([p for p in prints.values() if p.period == Month(2026, 10)], [])

    def test_a_renamed_metro_takes_its_value_from_the_flat_file_not_a_void(self):
        prints = by_key(bls_laus.fetch_latest(NOW, renamed_columbus(fixture_page)))
        columbus = prints[(COLUMBUS, Month(2026, 8))]
        self.assertEqual((columbus.value, columbus.void, columbus.release_id), (3.3, None, "bls-metro-2026-08"))
        self.assertEqual([p for p in prints.values() if p.void == _bls.MISSING], [])

    def test_a_renamed_metro_that_the_flat_file_lacks_exits_1_naming_the_unmatched_row(self):
        def without_columbus_in_august(line):
            return None if line.startswith(COLUMBUS) and "\t2026\tM08\t" in line else line

        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)
        ledger, pages = root / "ledger", root / "raw" / "bls_laus"
        shutil.copytree(PAGES, pages)
        page = pages / raw.file_name(_bls.ARCHIVE_URL + "metro_09302026.htm")
        body = renamed_columbus(fixture_page)(_bls.ARCHIVE_URL + "metro_09302026.htm").body
        page.write_bytes(body)
        flat = pages / raw.file_name(UNADJUSTED)
        flat.write_text("".join(e for e in map(without_columbus_in_august, flat.read_text().splitlines(keepends=True))
                                if e is not None))
        with self.assertRaises(SystemExit) as stopped:
            fetch(ledger, pages.parent)
        message = str(stopped.exception.code)
        self.assertIn("Dublin-Columbus, Ohio", message)
        self.assertIn("LAUMT391814000000003", message)
        self.assertFalse(ledger.exists())

    def test_footnote_x_in_october_2025_records_a_void(self):
        def through_october_2025(line):
            year, period = (f.strip() for f in line.split("\t")[1:3])
            return line if (int(year), int(period[1:])) <= (2025, 10) else None

        prints = by_key(bls_laus.fetch_latest(NOW, edited_flat_files(through_october_2025)))
        for series_id in (COLUMBUS, FRANKLIN):
            p = prints[(series_id, Month(2025, 10))]
            self.assertEqual((p.value, p.void), (None, _bls.LAPSE), series_id)

    def test_footnote_c_is_an_errata_candidate_in_the_log_and_never_changes_the_ledger(self):
        ledger = Path(tempfile.mkdtemp())
        self.assertEqual(fetch(ledger)[0], 0)
        before = {p.name: p.read_bytes() for p in ledger.iterdir()}
        pages = Path(tempfile.mkdtemp())
        shutil.copytree(PAGES, pages / "bls_laus")
        flat = pages / "bls_laus" / raw.file_name(UNADJUSTED)
        lines = flat.read_text().splitlines(keepends=True)
        at = next(i for i, line in enumerate(lines) if line.startswith(FRANKLIN) and "\t2026\tM08\t" in line)
        lines[at] = f"{FRANKLIN}\t2026\tM08\t3.9\tC\r\n"
        flat.write_text("".join(lines))
        code, out, err = fetch(ledger, pages)
        self.assertEqual(code, 0)
        self.assertIn(f"errata candidate: {FRANKLIN} 2026-08: BLS footnote C marks 3.9 as corrected", err)
        self.assertIn(", 0 new Prints", out)
        self.assertEqual({p.name: p.read_bytes() for p in ledger.iterdir()}, before)


class FetchCommandTest(unittest.TestCase):
    def test_a_second_fetch_records_nothing(self):
        ledger = Path(tempfile.mkdtemp())
        prints = by_key(bls_laus.fetch_latest(NOW, fixture_page))
        code, out, _ = fetch(ledger)
        self.assertEqual((code, out), (0, f"bls_laus: {len(bls_laus.SERIES)} Series, {len(prints)} new Prints\n"))
        self.assertEqual(fetch(ledger)[:2], (0, f"bls_laus: {len(bls_laus.SERIES)} Series, 0 new Prints\n"))

    def test_county_series_are_never_eligible_from_their_snapshots(self):
        ledger = Path(tempfile.mkdtemp())
        fetch(ledger)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            main(["eligible", "--source", "bls_laus", "--ledger", str(ledger), "--now", "2026-11-27T18:00Z"])
        counties = [line for line in out.getvalue().splitlines() if line.startswith("LAUCN")]
        self.assertEqual(len(counties), 3143)
        self.assertTrue(all(": ineligible: " in line for line in counties))


class ScheduleTest(unittest.TestCase):
    def test_the_january_2027_state_release_is_monday_15_march_at_10_et(self):
        releases = {r.id: r for r in bls_laus.schedule(NOW, fixture_page)}
        state = releases["bls-state-2027-01"]
        self.assertEqual((state.at, state.period), (datetime(2027, 3, 15, 14, 0, tzinfo=UTC), Month(2027, 1)))
        self.assertEqual(state.series, tuple(s.id for s in bls_laus.STATES))
        metro = releases["bls-metro-2026-10"]
        self.assertIn(COLUMBUS, metro.series)
        self.assertIn(FRANKLIN, metro.series)


class FixtureTest(unittest.TestCase):
    def test_a_cut_flat_file_fixture_names_the_months_it_holds(self):
        for flat in (bls_laus.STATES_FILE, bls_laus.unadjusted_file(2026)):
            name = raw.file_name(_bls.FLAT_URL.format("la", flat))
            held = sorted({tuple(f.strip() for f in line.split("\t")[1:3])
                           for line in (PAGES / name).read_text().splitlines()[1:]})
            cut = json.loads((PAGES / f"{name}.meta.json").read_text(encoding="utf-8"))["cut"]
            self.assertEqual(cut, "only the declared Series' rows for " + ", ".join(f"{y}-{p[1:]}" for y, p in held))


class AgencyRulesTest(unittest.TestCase):
    def test_a_403_names_the_user_agent_rule(self):
        def forbidden(url):
            raise urllib.error.HTTPError(url, 403, "Forbidden", None, None)

        with self.assertRaisesRegex(PermissionError, r"403 Forbidden.*User-Agent.*pss\.htm.*us-game/0.*"
                                                     r"403 to a User-Agent that does give a contact means BLS blocks "
                                                     r"this host or network"):
            bls_laus.fetch_latest(NOW, forbidden)

    def test_the_check_says_the_api_has_no_data_when_it_returned_no_row(self):
        real = _bls.APICounter
        counter_file = Path(tempfile.mkdtemp()) / "q.json"

        def no_rows(series_ids, now, counter):
            counter.spend(now)
            return {}

        out = io.StringIO()
        with (mock.patch.object(_bls, "APICounter", lambda: real(counter_file)),
              mock.patch.object(_bls, "api_latest", no_rows), contextlib.redirect_stdout(out)):
            code = _bls.check([OHIO, "--ledger", str(LEDGER_DIR)])
        self.assertEqual(code, 1)
        self.assertIn(f"{OHIO}: API has no data for it", out.getvalue())
        self.assertNotIn("ledger has no Print", out.getvalue())

    def test_the_api_budget_refuses_a_26th_query_in_a_day(self):
        counter = _bls.APICounter(Path(tempfile.mkdtemp()) / "queries.json")
        posted = []

        def post(url, payload):
            posted.append(payload)
            return {"status": "REQUEST_SUCCEEDED", "Results": {"series": [{"seriesID": OHIO, "data": [
                {"year": "2026", "period": "M10", "value": "3.4", "footnotes": [{"code": "P"}]},
                {"year": "2026", "period": "M09", "value": "3.4", "footnotes": [{}]},
            ]}]}}

        for _ in range(25):
            latest = _bls.api_latest([OHIO], NOW, counter, post)
        self.assertEqual(latest[OHIO], _bls.Observation(Month(2026, 10), "3.4", "P"))
        with self.assertRaisesRegex(_bls.APIBudget, "refusing query 26"):
            _bls.api_latest([OHIO], NOW, counter, post)
        self.assertEqual(len(posted), 25)
        _bls.api_latest([OHIO], datetime(2026, 11, 28, 6, 0, tzinfo=UTC), counter, post)
        self.assertEqual(len(posted), 26)

    def test_an_api_query_takes_at_most_25_series(self):
        with self.assertRaisesRegex(ValueError, "1 to 25 series"):
            _bls.api_latest([OHIO] * 26, NOW, _bls.APICounter(Path(tempfile.mkdtemp()) / "q.json"))


def fetch(ledger, pages=PAGES.parent):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main(["fetch", "bls_laus", "--offline", "--raw", str(pages), "--ledger", str(ledger),
                     "--now", "2026-11-27T18:00Z"])
    return code, out.getvalue(), err.getvalue()


if __name__ == "__main__":
    unittest.main()
