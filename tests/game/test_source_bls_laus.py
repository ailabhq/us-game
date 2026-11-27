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

from game import raw
from game.__main__ import main
from game.model import Adjustment, Cadence, Month
from game.sources import _bls, bls_laus

PAGES = Path(__file__).parents[1] / "fixtures" / "game" / "raw" / "bls_laus"
WEB_DATA = Path(__file__).parents[2] / "web" / "data"
NOW = datetime(2026, 11, 27, 18, 0, tzinfo=UTC)
OHIO, COLUMBUS, FRANKLIN = "LASST390000000000003", "LAUMT391814000000003", "LAUCN390490000000003"
UNADJUSTED = _bls.FLAT_URL.format("la", "la.data.0.CurrentU25-29")


def fixture_page(url):
    return raw.offline(PAGES)(url)


def release(month, name, day):
    return _bls.Archived(month, _bls.ARCHIVE_URL + name, day)


def edited_flat_files(edit):
    """The fixture flat files with `edit` applied to each line after the header."""
    def get(url):
        page = fixture_page(url)
        if "/pub/time.series/" not in url:
            return page
        header, *lines = page.body.decode().splitlines(keepends=True)
        kept = [e for e in (edit(line) for line in lines) if e is not None]
        return raw.Raw(url, (header + "".join(kept)).encode(), page.fetched_at)
    return get


def by_key(prints):
    return {(p.series_id, p.period): p for p in prints}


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


class ArchiveTest(unittest.TestCase):
    def test_the_index_lists_each_html_release_from_january_2008_and_skips_unpublished_months(self):
        states = _bls.archive(fixture_page, "laus")
        self.assertEqual(states[0], release(Month(2007, 12), "laus_01182008.htm", date(2008, 1, 18)))
        months = [a.month for a in states]
        self.assertNotIn(Month(2013, 9), months)
        self.assertNotIn(Month(2025, 10), months)
        self.assertIn(Month(2021, 7), months)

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


class FetchLatestTest(unittest.TestCase):
    def test_the_flat_files_give_each_series_its_latest_month(self):
        prints = by_key(bls_laus.fetch_latest(NOW, fixture_page))
        self.assertEqual(len(prints), len(bls_laus.SERIES))
        franklin = prints[(FRANKLIN, Month(2026, 9))]
        page = fixture_page(UNADJUSTED)
        self.assertEqual((franklin.value, franklin.release_id, franklin.first_seen_at),
                         (3.4, "bls-metro-2026-09", page.fetched_at))
        self.assertEqual(prints[(COLUMBUS, Month(2026, 9))].value, 3.3)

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
        code, out, _ = fetch(ledger)
        self.assertEqual((code, out), (0, f"bls_laus: {len(bls_laus.SERIES)} Series, {len(bls_laus.SERIES)} new Prints\n"))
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


class AgencyRulesTest(unittest.TestCase):
    def test_a_403_names_the_user_agent_rule(self):
        def forbidden(url):
            raise urllib.error.HTTPError(url, 403, "Forbidden", None, None)

        with self.assertRaisesRegex(PermissionError, r"403 Forbidden.*User-Agent.*pss\.htm.*us-game/0"):
            bls_laus.fetch_latest(NOW, forbidden)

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
