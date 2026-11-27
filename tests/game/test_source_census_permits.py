"""Census building permits: parsing the saved county, state and CBSA files, and release times."""

import contextlib
import io
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path

from game import raw
from game.__main__ import main
from game.ledger import Ledger, path_for
from game.model import Month
from game.sources import census_permits as cp

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "game" / "raw" / "census_permits"
OCT_2026_OUT = datetime(2026, 11, 25, 13, tzinfo=UTC)


def _values(prints):
    return {p.series_id: p.value for p in prints}


def _synthetic(url: str) -> raw.Raw:
    """Every month's file holds one county, Baldwin AL, or one state, Alabama, with 7 units."""
    name = url.rsplit("/", 1)[1].replace("%63", "c")
    yymm = name[-9:-5]
    survey = f"20{yymm}"
    if name.startswith("co"):
        row = f"{survey},01,003,3,6,Baldwin County,7,7,1,0,0,0,0,0,0,0,0,0,7,7,1,0,0,0,0,0,0,0,0,0\n"
    elif name.startswith("st"):
        row = f"{survey},01,3,6,Alabama,7,7,1,0,0,0,0,0,0,0,0,0,7,7,1,0,0,0,0,0,0,0,0,0\n"
    else:
        row = f"{survey},101,10180,2,Abilene  TX ,7,7,1,0,0,0,0,0,0,0,0,0,7,7,1,0,0,0,0,0,0,0,0,0\n"
    return raw.Raw(url, f"Survey,FIPS\nDate,State\n \n{row}".encode(), datetime(2026, 11, 27, tzinfo=UTC))


class FilesTest(unittest.TestCase):
    def setUp(self):
        self.saved = raw.offline(FIXTURES)
        self.prints = cp.fetch_latest(OCT_2026_OUT, self.saved)

    def test_county_file_gives_each_county_on_the_map_its_october_units(self):
        values = _values(self.prints)
        self.assertEqual(values["BPS-CO-01001"], 5)
        self.assertEqual(values["BPS-CO-06037"], 568 + 220 + 24 + 1898)
        self.assertEqual(values["BPS-CO-09110"], 41 + 4 + 41)
        self.assertNotIn("BPS-CO-02020", values, "Anchorage is not on usaciv's map")

    def test_the_print_is_the_with_imputation_estimate_not_the_reported_one(self):
        self.assertEqual(_values(self.prints)["BPS-CO-01003"], 201 + 5, "Baldwin reported only 144")

    def test_state_file_gives_states_and_dc_but_not_regions_or_the_nation(self):
        states = {sid: v for sid, v in _values(self.prints).items() if sid.startswith("BPS-ST-")}
        self.assertEqual(sorted(states), ["BPS-ST-01", "BPS-ST-02", "BPS-ST-04", "BPS-ST-06", "BPS-ST-11"])
        self.assertEqual(states["BPS-ST-01"], 1128 + 8 + 3 + 146)
        self.assertEqual(states["BPS-ST-06"], 8599, "ALFRED's first Print of CABPPRIV for October 2026")

    def test_cbsa_file_gives_the_metros_on_the_map(self):
        cbsa = {sid: v for sid, v in _values(self.prints).items() if sid.startswith("BPS-CBSA-")}
        self.assertEqual(cbsa, {"BPS-CBSA-10180": 81 + 4, "BPS-CBSA-35620": 677 + 126 + 90 + 2731, "BPS-CBSA-38060": 1255 + 6 + 915})

    def test_a_fetched_print_is_first_seen_at_the_release_and_carries_its_evidence(self):
        p = next(p for p in self.prints if p.series_id == "BPS-CO-01001")
        self.assertEqual((p.period, p.release_id, p.first_seen_at), (Month(2026, 10), "bps-2026-10", OCT_2026_OUT))
        self.assertEqual(p.evidence.url, "https://www2.census.gov/econ/bps/County/co2610c.txt")
        self.assertEqual(p.evidence.fetched_at, datetime(2026, 11, 27, 16, 56, 15, tzinfo=UTC))

    def test_a_file_holding_another_month_is_refused(self):
        stale = self.saved(cp.COUNTY.url(Month(2026, 10)))
        with self.assertRaisesRegex(ValueError, "holds survey month 202610, not 202611"):
            cp.parse(cp.COUNTY, Month(2026, 11), stale.body.decode("latin-1"))

    def test_a_rejected_request_page_is_refused_by_name(self):
        page = "<html><head><title>Request Rejected</title></head><body>The requested URL was rejected."
        with self.assertRaisesRegex(ValueError, "co2610c.txt is not a permits file; Census answered '<html><head><title>Request Rejected"):
            cp.parse(cp.COUNTY, Month(2026, 10), page)

    def test_the_one_path_census_firewall_rejects_is_requested_percent_encoded(self):
        self.assertEqual(cp.STATE.url(Month(2008, 11)), "https://www2.census.gov/econ/bps/State/st0811%63.txt")
        self.assertEqual(cp.STATE.url(Month(2008, 12)), "https://www2.census.gov/econ/bps/State/st0812c.txt")


class SeriesTest(unittest.TestCase):
    def test_every_series_is_nsa_monthly_whole_units(self):
        self.assertEqual({(s.adjustment, s.cadence, s.decimals) for s in cp.SERIES}, {("NSA", "monthly", 0)})

    def test_fifty_states_and_dc_with_alaska_and_hawaii_off_the_map(self):
        states = {s.place.state: s.population for s in cp.SERIES if s.place.kind == "state"}
        self.assertEqual(len(states), 51)
        self.assertEqual((states["AK"], states["HI"]), (0, 0))
        self.assertGreater(states["CA"], 30_000_000)

    def test_counties_and_cbsas_come_from_usaciv_with_population(self):
        counties = [s for s in cp.SERIES if s.place.kind == "county"]
        self.assertGreater(len(counties), 3000)
        self.assertTrue(all(s.population > 0 for s in counties))
        kinds = {s.place.kind for s in cp.SERIES if s.id.startswith("BPS-CBSA-")}
        self.assertEqual(kinds, {"metro", "micro"})


class ReleaseTimeTest(unittest.TestCase):
    def test_the_17th_workday_skips_weekends_and_federal_holidays(self):
        self.assertEqual(cp.release_at(Month(2018, 7), {}), datetime(2018, 8, 23, 12, tzinfo=UTC))
        self.assertEqual(cp.release_at(Month(2026, 10), {}), datetime(2026, 11, 25, 13, tzinfo=UTC), "Veterans Day")
        self.assertEqual(cp.release_at(Month(2027, 6), {}), datetime(2027, 7, 26, 12, tzinfo=UTC), "4 July observed Monday")

    def test_a_listed_day_or_a_shutdown_delay_beats_the_rule(self):
        self.assertEqual(cp.release_at(Month(2025, 9), {}), datetime(2026, 1, 13, 13, tzinfo=UTC))
        self.assertEqual(cp.release_at(Month(2026, 9), {}), datetime(2026, 10, 26, 12, tzinfo=UTC))
        listed = cp.parse_schedule(raw.offline(FIXTURES)(cp.SCHEDULE_URL).body.decode())
        self.assertEqual(cp.release_at(Month(2026, 9), listed), datetime(2026, 10, 27, 12, tzinfo=UTC))

    def test_before_8am_on_release_day_fetch_asks_only_for_the_month_before(self):
        asked = []

        def get(url):
            asked.append(url)
            return raw.offline(FIXTURES)(url) if url == cp.SCHEDULE_URL else _synthetic(url)

        def files():
            return {url.rsplit("/", 1)[1] for url in asked if url != cp.SCHEDULE_URL}

        cp.fetch_latest(datetime(2026, 11, 25, 12, 59, tzinfo=UTC), get)
        self.assertEqual(files(), {"co2609c.txt", "st2609c.txt", "cbsa2609c.txt"})
        asked.clear()
        cp.fetch_latest(OCT_2026_OUT, get)
        self.assertEqual(files(), {"co2610c.txt", "st2610c.txt", "cbsa2610c.txt"})


class BackfillTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        saved = raw.offline(FIXTURES)

        def get(url):
            if url in (cp.SCHEDULE_URL, cp.COUNTY.url(Month(2018, 7))):
                return saved(url)
            return _synthetic(url)

        cls.prints = cp.backfill(datetime(2026, 11, 27, tzinfo=UTC), get)

    def periods(self, sid):
        return [p.period for p in self.prints if p.series_id == sid]

    def test_county_and_state_files_start_in_january_2000_and_cbsa_files_in_january_2024(self):
        for sid, first in (("BPS-CO-01003", Month(2000, 1)), ("BPS-ST-01", Month(2000, 1)), ("BPS-CBSA-10180", Month(2024, 1))):
            periods = self.periods(sid)
            self.assertEqual((periods[0], periods[-1]), (first, Month(2026, 10)))
            self.assertEqual(len(periods), len(set(periods)))

    def test_history_is_first_seen_at_each_release_without_evidence(self):
        p = next(p for p in self.prints if p.series_id == "BPS-ST-01" and p.period == Month(2018, 7))
        self.assertEqual((p.release_id, p.first_seen_at, p.evidence), ("bps-2018-07", datetime(2018, 8, 23, 12, tzinfo=UTC), None))

    def test_july_2018_county_prints_date_from_the_reissue(self):
        july = {p.series_id: p for p in self.prints if p.period == Month(2018, 7) and p.series_id.startswith("BPS-CO-")}
        self.assertEqual(sorted(july), ["BPS-CO-04013", "BPS-CO-06037"], "the saved reissue lists Maricopa and Los Angeles")
        self.assertEqual({(p.release_id, p.first_seen_at) for p in july.values()},
                         {("bps-2018-07-reissue", datetime(2018, 9, 20, 12, tzinfo=UTC))})


class CommandTest(unittest.TestCase):
    def run_cli(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = main(list(args))
        return code, out.getvalue()

    def test_schedule_lists_the_monday_release_of_june_2027(self):
        code, out = self.run_cli("schedule", "census_permits", "--offline", "--now", "2027-07-19T12:00Z")
        self.assertEqual(code, 0)
        self.assertIn("bps-2027-06: Mon 26 Jul 2027 08:00 ET (2027-07-26T12:00:00Z)", out.splitlines()[1])

    def test_each_release_publishes_its_survey_month_for_every_series(self):
        june = next(r for r in cp.schedule(None, raw.offline(FIXTURES)) if r.id == "bps-2027-06")
        self.assertEqual((june.period, len(june.series)), (Month(2027, 6), len(cp.SERIES)))

    def test_a_second_fetch_records_nothing(self):
        ledger = Path(tempfile.mkdtemp())
        first = self.run_cli("fetch", "census_permits", "--offline", "--now", "2026-11-27T18:00Z", "--ledger", str(ledger))
        again = self.run_cli("fetch", "census_permits", "--offline", "--now", "2026-11-27T18:00Z", "--ledger", str(ledger))
        self.assertEqual(first, (0, "census_permits: 14 Series, 14 new Prints\n"))
        self.assertEqual(again, (0, "census_permits: 14 Series, 0 new Prints\n"))
        self.assertEqual(Ledger.load(path_for(ledger, "BPS-CO-01003")).current(Month(2026, 10)).value, 206)


if __name__ == "__main__":
    unittest.main()
