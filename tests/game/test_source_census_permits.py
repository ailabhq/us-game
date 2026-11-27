"""Census building permits: parsing the saved county, state and CBSA files, Voids and release times."""

import contextlib
import io
import json
import re
import shutil
import tempfile
import unittest
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from game import raw
from game.__main__ import main
from game.ledger import Ledger, path_for
from game.model import Month
from game.sources import census_permits as cp

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "game" / "raw" / "census_permits"
OCT_2026_OUT = datetime(2026, 11, 25, 13, tzinfo=UTC)
OCT = Month(2026, 10)


def _values(prints, month=OCT):
    return {p.series_id: p.value for p in prints if p.period == month}


def _synthetic(url: str) -> raw.Raw:
    """Every month's file lists Baldwin AL, Alabama and Abilene TX with 7 units, Autauga AL with 3
    units until December 2009, and Luce MI, which Census folded into a Balance of State row, until
    March 2026."""
    name = url.rsplit("/", 1)[1].replace("%63", "c")
    survey = f"20{name[-9:-5]}"
    tail = ",7,7,1,0,0,0,0,0,0,0,0,0,7,7,1,0,0,0,0,0,0,0,0,0\n"
    if name.startswith("co"):
        rows = f"{survey},01,003,3,6,Baldwin County{tail}"
        if survey < "201001":
            rows += f"{survey},01,001,3,6,Autauga County{tail.replace('7', '3')}"
        if survey <= "202603":
            rows += f"{survey},26,095,2,3,Luce County{tail}"
    elif name.startswith("st"):
        rows = f"{survey},01,3,6,Alabama{tail}"
    else:
        rows = f"{survey},101,10180,2,Abilene  TX {tail}"
    return raw.Raw(url, f"Survey,FIPS\nDate,State\n \n{rows}".encode(), datetime(2026, 11, 27, tzinfo=UTC))


class FilesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.saved = raw.offline(FIXTURES)
        cls.prints = cp.fetch_latest(OCT_2026_OUT, cls.saved)

    def test_county_file_gives_each_listed_county_on_the_map_its_units(self):
        values = _values(self.prints)
        self.assertEqual(values["BPS-CO-01001"], 5)
        self.assertEqual(values["BPS-CO-06037"], 568 + 220 + 24 + 1898)
        self.assertEqual(values["BPS-CO-09110"], 41 + 4 + 41)
        self.assertNotIn("BPS-CO-02020", values, "Anchorage is not on usaciv's map")

    def test_the_print_is_the_with_imputation_estimate_not_the_reported_one(self):
        self.assertEqual(_values(self.prints)["BPS-CO-01003"], 201 + 5, "Baldwin reported only 144")

    def test_state_file_gives_states_and_dc_but_not_regions_or_the_nation(self):
        states = {sid: v for sid, v in _values(self.prints).items() if sid.startswith("BPS-ST-")}
        self.assertEqual(len(states), 51)
        self.assertEqual(states["BPS-ST-01"], 1128 + 8 + 3 + 146)
        self.assertEqual(states["BPS-ST-06"], 8599, "ALFRED's first Print of CABPPRIV for October 2026")

    def test_cbsa_file_gives_the_metros_on_the_map(self):
        values = _values(self.prints)
        self.assertEqual(values["BPS-CBSA-10180"], 81 + 4)
        self.assertEqual(values["BPS-CBSA-35620"], 677 + 126 + 90 + 2731)
        self.assertEqual(values["BPS-CBSA-38060"], 1255 + 6 + 915)

    def test_fetch_records_the_last_three_released_months(self):
        self.assertEqual(sorted({p.period for p in self.prints}), [Month(2026, 8), Month(2026, 9), OCT])

    def test_a_fetched_print_is_first_seen_at_the_release_and_carries_its_evidence(self):
        p = next(p for p in self.prints if p.series_id == "BPS-CO-01001" and p.period == OCT)
        self.assertEqual((p.release_id, p.first_seen_at), ("bps-2026-10", OCT_2026_OUT))
        self.assertEqual(p.evidence.url, "https://www2.census.gov/econ/bps/County/co2610c.txt")

    def test_a_live_series_missing_from_a_released_file_is_void(self):
        voids = {p.series_id: p.void for p in self.prints if p.period == OCT and p.value is None}
        self.assertEqual(voids["BPS-CO-05049"], "not in co2610c.txt", "Fulton County, AR")
        self.assertFalse(any(sid in cp.FOLDED for sid in voids))

    def test_a_file_holding_another_month_is_refused(self):
        stale = raw.offline(FIXTURES)(cp.COUNTY.url(OCT))
        with self.assertRaisesRegex(ValueError, "holds survey month 202610, not 202611"):
            cp.parse(cp.COUNTY, Month(2026, 11), stale.body.decode("latin-1"))

    def test_a_rejected_request_page_is_refused_by_name(self):
        page = "<html><head><title>Request Rejected</title></head><body>The requested URL was rejected."
        with self.assertRaisesRegex(ValueError, "co2610c.txt is not a permits file; Census answered '<html>"):
            cp.parse(cp.COUNTY, OCT, page)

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

    def test_only_places_census_lists_are_declared(self):
        ids = {s.id for s in cp.SERIES}
        self.assertFalse(ids & cp.NEVER_LISTED)
        self.assertGreater(sum(s.place.kind == "county" for s in cp.SERIES), 3000)

    def test_counties_folded_into_balance_of_state_are_discontinued(self):
        luce = next(s for s in cp.SERIES if s.id == "BPS-CO-26095")
        self.assertRegex(luce.discontinued, r"^folded into Michigan Balance of State after \d{4}-\d{2}$")


class ReleaseTimeTest(unittest.TestCase):
    def test_the_17th_workday_skips_weekends_and_federal_holidays(self):
        self.assertEqual(cp.workday(2018, 8, 17), date(2018, 8, 23))
        self.assertEqual(cp.workday(2026, 11, 17), date(2026, 11, 25), "Veterans Day")
        self.assertEqual(cp.workday(2027, 7, 17), date(2027, 7, 26), "4 July observed Monday")

    def test_history_takes_census_published_day_and_the_rule_only_past_the_table(self):
        self.assertEqual(cp.release_at(Month(2011, 10), {}), datetime(2011, 11, 28, 13, tzinfo=UTC), "rule says 25 Nov")
        self.assertEqual(cp.release_at(Month(2025, 9), {}), datetime(2026, 1, 13, 13, tzinfo=UTC), "shutdown")
        self.assertEqual(cp.release_at(Month(2027, 12), {}), datetime(2028, 1, 26, 13, tzinfo=UTC), "MLK Day 17 Jan")

    def test_until_november_2017_history_takes_the_revised_permits_day_not_the_sales_day(self):
        self.assertEqual(cp.release_at(Month(2017, 1), {}), datetime(2017, 2, 27, 13, tzinfo=UTC), "sales on Fri 24 Feb")
        self.assertEqual(cp.release_at(Month(2008, 9), {}), datetime(2008, 10, 27, 12, tzinfo=UTC), "xls says Sun 26 Oct")
        self.assertEqual(cp.release_at(Month(2010, 1), {}), datetime(2010, 2, 25, 13, tzinfo=UTC), "18th workday, no capture")
        self.assertEqual(cp.release_at(Month(2017, 12), {}), datetime(2018, 1, 25, 13, tzinfo=UTC), "shared with sales")
        listed = cp.parse_schedule(raw.offline(FIXTURES)(cp.SCHEDULE_URL).body.decode())
        self.assertEqual(cp.release_at(Month(2026, 9), listed), datetime(2026, 10, 27, 12, tzinfo=UTC))

    def test_before_8am_on_release_day_fetch_does_not_ask_for_the_new_month(self):
        asked = []

        def get(url):
            asked.append(url)
            return raw.offline(FIXTURES)(url) if url == cp.SCHEDULE_URL else _synthetic(url)

        cp.fetch_latest(datetime(2026, 11, 25, 12, 59, tzinfo=UTC), get)
        self.assertEqual(max(re.findall(r"(\d{4})c\.txt", " ".join(asked))), "2609")
        asked.clear()
        cp.fetch_latest(OCT_2026_OUT, get)
        self.assertEqual(max(re.findall(r"(\d{4})c\.txt", " ".join(asked))), "2610")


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
        return [p.period for p in self.prints if p.series_id == sid and p.value is not None]

    def test_county_and_state_files_start_in_2000_and_metros_carry_over_into_cbsa_files(self):
        for sid, first in (("BPS-CO-01003", Month(2000, 1)), ("BPS-ST-01", Month(2000, 1)), ("BPS-CBSA-10180", cp.METRO.first)):
            periods = self.periods(sid)
            self.assertEqual((periods[0], periods[-1]), (first, OCT))
            self.assertEqual(len(periods), len(set(periods)))

    def test_history_is_first_seen_at_census_published_release_without_evidence(self):
        p = next(p for p in self.prints if p.series_id == "BPS-ST-01" and p.period == Month(2011, 10))
        self.assertEqual((p.release_id, p.first_seen_at, p.evidence), ("bps-2011-10", datetime(2011, 11, 28, 13, tzinfo=UTC), None))

    def test_a_county_that_stops_printing_gets_a_void_for_each_file_after(self):
        autauga = {p.period: p for p in self.prints if p.series_id == "BPS-CO-01001"}
        self.assertEqual(autauga[Month(2009, 12)].value, 3)
        self.assertEqual(autauga[Month(2010, 1)].void, "not in co1001c.txt")
        self.assertEqual(autauga[Month(2011, 1)].void, "not in co1101c.txt")

    def test_a_folded_county_gets_no_void_after_its_last_file(self):
        luce = {p.period: p.value for p in self.prints if p.series_id == "BPS-CO-26095"}
        self.assertEqual((max(luce), luce[Month(2026, 3)]), (Month(2026, 3), 7))

    def test_july_2018_county_prints_date_from_the_reissue_listing(self):
        july = {p.series_id: p for p in self.prints if p.period == Month(2018, 7) and p.value is not None
                and p.series_id.startswith("BPS-CO-")}
        self.assertEqual(sorted(july), ["BPS-CO-04013", "BPS-CO-06037"], "the saved reissue lists Maricopa and Los Angeles")
        self.assertEqual({(p.release_id, p.first_seen_at) for p in july.values()},
                         {("bps-2018-07-reissue", datetime(2018, 9, 20, 20, 13, tzinfo=UTC))})

    def test_dc_september_2006_dates_from_the_state_file_reupload(self):
        release, at = cp.first_seen(cp.STATE, Month(2006, 9), "11", {})
        self.assertEqual((release, at), ("bps-2006-09-dc", datetime(2018, 5, 23, 19, 24, tzinfo=UTC)))
        self.assertEqual(cp.first_seen(cp.STATE, Month(2006, 9), "06", {})[0], "bps-2006-09")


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

    def test_each_release_publishes_its_survey_month_for_every_live_series(self):
        june = next(r for r in cp.schedule(None, raw.offline(FIXTURES)) if r.id == "bps-2027-06")
        live = [s for s in cp.SERIES if s.discontinued is None]
        self.assertEqual((june.period, len(june.series)), (Month(2027, 6), len(live)))

    def test_a_second_fetch_records_nothing(self):
        ledger = Path(tempfile.mkdtemp())
        args = ("fetch", "census_permits", "--offline", "--now", "2026-11-27T18:00Z", "--ledger", str(ledger))
        first, again = self.run_cli(*args), self.run_cli(*args)
        self.assertRegex(first[1], r"^census_permits: \d+ Series, [1-9]\d* new Prints\n$")
        self.assertRegex(again[1], r"^census_permits: \d+ Series, 0 new Prints\n$")
        self.assertEqual(Ledger.load(path_for(ledger, "BPS-CO-01003")).current(OCT).value, 206)


class LiveDiscontinueTest(unittest.TestCase):
    def test_a_county_left_out_of_12_fetched_files_is_discontinued_until_it_prints_again(self):
        saved = raw.offline(FIXTURES)
        listed = cp.parse_schedule(saved(cp.SCHEDULE_URL).body.decode())
        geos = [g for g in cp.GEOGRAPHIES if g.covers(OCT)]
        october = {g: saved(g.url(OCT)).body.decode("latin-1") for g in geos}
        with tempfile.TemporaryDirectory() as tmp:
            pages, ledger = Path(tmp) / "raw" / "census_permits", Path(tmp) / "ledger"
            shutil.copytree(FIXTURES, pages)
            baldwin = path_for(ledger, "BPS-CO-01003")

            def release(month, listed_again):
                now = cp.release_at(month, listed) + timedelta(hours=1)
                for g in geos:
                    rows = [line.replace("202610,", f"{month.year}{month.month:02d},", 1)
                            for line in october[g].splitlines(keepends=True)
                            if listed_again or g is not cp.COUNTY or not line.startswith("202610,01,003,")]
                    name = raw.file_name(g.url(month))
                    (pages / name).write_bytes("".join(rows).encode("latin-1"))
                    (pages / f"{name}.meta.json").write_text(json.dumps({"url": g.url(month), "fetched_at": now.isoformat()}))
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    main(["fetch", "census_permits", "--offline", "--raw", str(pages.parent), "--ledger", str(ledger),
                          "--now", now.isoformat()])
                return out.getvalue()

            month = Month(2026, 11)
            for _ in range(12):
                release(month, listed_again=False)
                month = month.next()
            led = Ledger.load(baldwin)
            self.assertEqual(led.series.discontinued, "not listed after 2026-10")
            self.assertEqual(led.current(Month(2027, 10)).void, "not in co2710c.txt")

            release(month, listed_again=False)
            self.assertIsNone(Ledger.load(baldwin).current(Month(2027, 11)))

            month = month.next()
            release(month, listed_again=True)
            led = Ledger.load(baldwin)
            self.assertEqual((led.current(month).value, led.series.discontinued), (206, None))
            before = baldwin.read_bytes()
            self.assertIn(", 0 new Prints", release(month, listed_again=True))
            self.assertEqual(baldwin.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
