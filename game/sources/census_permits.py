"""Census Building Permits Survey: housing units permitted per month by county, state and metro.

The Print is the with-imputation estimate, summed over 1-unit, 2-unit, 3-4 unit and 5+ unit
buildings (ticket #6 point 2). Census says it does not revise the monthly county, state and metro
`c` files (ticket #16), but it has re-posted two of them, which REPOSTED dates. A place that a
released file leaves out after it has printed gets a Void Print (#6 point 4), for up to GAP_MONTHS
files in a row. A place still missing after that is discontinued in UNLISTED.

The Series are the places on usaciv's map that Census lists, with their population from web/data
(#24 item 8), plus Alaska and Hawaii, which the map does not draw and which carry population 0.
"""

from __future__ import annotations

import csv
import io
import json
import urllib.error
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from html.parser import HTMLParser
from pathlib import Path

from ..clock import ET, is_federal_holiday
from ..model import Adjustment, Cadence, Evidence, Month, Place, Print, Release, Series

BASE_URL = "https://www2.census.gov/econ/bps/"
SCHEDULE_URL = "https://www.census.gov/construction/bps/schedule.html"
RELEASE_TIME = time(8)
USACIV_DATA = Path(__file__).resolve().parents[2] / "web" / "data"
OFF_MAP_STATES = {"02": ("Alaska", "AK"), "15": ("Hawaii", "HI")}
FETCH_MONTHS = 3
GAP_MONTHS = 12


@dataclass(frozen=True)
class Geography:
    """One family of monthly `c` files: where they live, which months, which columns a row uses."""

    prefix: str
    folder: str
    stem: str
    first: Month
    last: Month | None
    id_columns: tuple[int, ...]
    units_columns: tuple[int, ...]

    def covers(self, month: Month) -> bool:
        return self.first <= month and (self.last is None or month <= self.last)

    def file(self, month: Month) -> str:
        return f"{self.stem}{month.year % 100:02d}{month.month:02d}c.txt"

    def url(self, month: Month) -> str:
        path = f"{self.folder}/{self.file(month)}"
        return BASE_URL + FIREWALL_ESCAPES.get(path, path)


COUNTY = Geography("BPS-CO-", "County", "co", Month(2000, 1), None, (1, 2), (7, 10, 13, 16))
STATE = Geography("BPS-ST-", "State", "st", Month(2000, 1), None, (1,), (6, 9, 12, 15))
METRO = Geography("BPS-CBSA-", "Metro%20(ending%202023)", "ma", Month(2004, 1), Month(2023, 12), (2,), (6, 9, 12, 15))
CBSA = Geography("BPS-CBSA-", "CBSA%20(beginning%20Jan%202024)", "cbsa", Month(2024, 1), None, (2,), (6, 9, 12, 15))
GEOGRAPHIES = (COUNTY, STATE, METRO, CBSA)

FIREWALL_ESCAPES = {"State/st0811c.txt": "State/st0811%63.txt"}
"""Census's firewall answers "Request Rejected" for this one path, and has since December 2024 by
Wayback's captures. It serves the same file, byte for byte the 2017 capture, when the path
percent-encodes its last letter."""

RELEASE_DAYS = {
    Month(2000 + i // 12, i % 12 + 1): date.fromisoformat(day)
    for i, day in enumerate(
        """
2000-03-02 2000-03-29 2000-05-02 2000-05-24 2000-06-26 2000-07-27 2000-08-24 2000-09-27
2000-10-26 2000-11-28 2000-12-27 2001-01-26 2001-02-27 2001-03-26 2001-04-25 2001-05-24
2001-06-26 2001-07-27 2001-08-24 2001-09-27 2001-10-26 2001-11-28 2001-12-27 2002-01-28
2002-02-27 2002-03-26 2002-04-24 2002-05-24 2002-06-26 2002-07-25 2002-08-26 2002-09-26
2002-10-25 2002-11-27 2002-12-26 2003-01-28 2003-02-27 2003-03-26 2003-04-24 2003-05-27
2003-06-25 2003-07-25 2003-08-26 2003-09-25 2003-10-27 2003-11-26 2003-12-24 2004-01-28
2004-02-26 2004-03-24 2004-04-26 2004-05-26 2004-06-24 2004-07-27 2004-08-25 2004-09-27
2004-10-27 2004-11-24 2004-12-23 2005-01-28 2005-02-25 2005-03-24 2005-04-26 2005-05-25
2005-06-24 2005-07-27 2005-08-24 2005-09-27 2005-10-27 2005-11-28 2005-12-23 2006-01-27
2006-02-27 2006-03-24 2006-04-26 2006-05-24 2006-06-26 2006-07-27 2006-08-24 2006-09-27
2006-10-26 2006-11-28 2006-12-27 2007-01-26 2007-02-27 2007-03-26 2007-04-25 2007-05-24
2007-06-26 2007-07-26 2007-08-24 2007-09-27 2007-10-25 2007-11-28 2007-12-27 2008-01-28
2008-02-27 2008-03-26 2008-04-24 2008-05-27 2008-06-25 2008-07-25 2008-08-26 2008-09-25
2008-10-27 2008-11-26 2008-12-23 2009-01-29 2009-02-26 2009-03-25 2009-04-24 2009-05-27
2009-06-24 2009-07-27 2009-08-26 2009-09-25 2009-10-27 2009-11-25 2009-12-23 2010-01-27
2010-02-24 2010-03-24 2010-04-26 2010-05-26 2010-06-24 2010-07-27 2010-08-25 2010-09-27
2010-10-27 2010-11-24 2010-12-23 2011-01-27 2011-02-25 2011-03-24 2011-04-26 2011-05-25
2011-06-24 2011-07-27 2011-08-24 2011-09-27 2011-10-27 2011-11-28 2011-12-23 2012-01-27
2012-02-27 2012-03-26 2012-04-25 2012-05-24 2012-06-26 2012-07-26 2012-08-24 2012-09-27
2012-10-25 2012-11-29 2012-12-28 2013-01-28 2013-02-27 2013-03-26 2013-04-24 2013-05-24
2013-06-26 2013-07-25 2013-08-26 2013-09-26 2013-11-26 2013-11-27 2013-12-24 2014-01-28
2014-02-27 2014-03-26 2014-04-24 2014-05-27 2014-06-25 2014-07-25 2014-08-26 2014-09-25
2014-10-27 2014-11-26 2014-12-23 2015-01-28 2015-02-26 2015-03-25 2015-04-24 2015-05-27
2015-06-24 2015-07-27 2015-08-26 2015-09-25 2015-10-27 2015-11-25 2015-12-23 2016-01-28
2016-02-25 2016-03-24 2016-04-26 2016-05-25 2016-06-24 2016-07-27 2016-08-24 2016-09-27
2016-10-27 2016-11-23 2016-12-23 2017-01-27 2017-02-27 2017-03-24 2017-04-26 2017-05-24
2017-06-26 2017-07-27 2017-08-24 2017-09-27 2017-10-26 2017-11-28 2017-12-22 2018-01-25
2018-02-26 2018-03-23 2018-04-24 2018-05-23 2018-06-25 2018-07-25 2018-08-23 2018-09-26
2018-10-24 2018-11-28 2019-01-31 2019-03-05 2019-03-14 2019-03-29 2019-04-23 2019-05-23
2019-06-25 2019-07-24 2019-08-23 2019-09-25 2019-10-24 2019-11-26 2019-12-23 2020-01-27
2020-02-26 2020-03-24 2020-04-23 2020-05-26 2020-06-23 2020-07-24 2020-08-25 2020-09-24
2020-10-26 2020-11-25 2020-12-23 2021-01-28 2021-02-24 2021-03-23 2021-04-23 2021-05-25
2021-06-23 2021-07-26 2021-08-24 2021-09-24 2021-10-26 2021-11-24 2021-12-23 2022-01-26
2022-02-24 2022-03-23 2022-04-26 2022-05-24 2022-06-24 2022-07-26 2022-08-23 2022-09-27
2022-10-26 2022-11-23 2022-12-23 2023-01-26 2023-02-24 2023-03-23 2023-04-25 2023-05-23
2023-06-27 2023-07-26 2023-08-23 2023-09-26 2023-10-25 2023-11-27 2023-12-22 2024-01-25
2024-02-26 2024-03-25 2024-04-23 2024-05-23 2024-06-26 2024-07-24 2024-08-23 2024-09-25
2024-10-24 2024-11-26 2024-12-23 2025-01-27 2025-02-26 2025-03-25 2025-04-23 2025-05-23
2025-06-25 2025-07-24 2025-08-25 2025-09-24 2026-01-13 2026-01-13 2026-02-20 2026-02-20
2026-03-19 2026-05-05 2026-05-05 2026-05-28 2026-06-24 2026-07-24 2026-08-25 2026-09-24
2026-10-27 2026-11-25 2026-12-23 2027-01-27 2027-02-24 2027-03-23 2027-04-23 2027-05-25
2027-06-24 2027-07-26 2027-08-24 2027-09-24 2027-10-26 2027-11-24 2027-12-22
""".split()
    )
}
"""Release day of each survey month from January 2000 to November 2027. Until November 2017 Census
posted revised permits apart from New Residential Sales, on days its own pages list, as the Wayback
Machine captured them: https://www.census.gov/const/C40/release.html for April 2000 to November
2011, and the "Revised Building Permits (18th workday)" column of
https://www.census.gov/construction/bps/schedule.html for December 2011 to November 2017. Every
other month takes the New Residential Sales day from
https://www.census.gov/construction/xls/historic_release_dates.xls, the day revised permits share
from December 2017. No capture lists December 2009 to February 2010, so those three months take the
xls day too. The xls dates September 2008 on Sunday 26 October, and the C40 page gives Monday 27
October."""


@dataclass(frozen=True)
class Reposted:
    geo: Geography
    month: Month
    places: frozenset[str] | None
    release: str
    at: datetime


REPOSTED = (
    Reposted(COUNTY, Month(2018, 7), None, "bps-2018-07-reissue", datetime(2018, 9, 20, 16, 13, tzinfo=ET)),
    Reposted(STATE, Month(2006, 9), frozenset({"11"}), "bps-2006-09-dc", datetime(2018, 5, 23, 15, 24, tzinfo=ET)),
)
"""Files Census replaced after their release, dated by its directory listing. The July 2018 county
file was replaced to add counties the first file missed (County/co1807updatednotice.txt), without
saying which, so all its Prints date from the replacement. The September 2006 state file gained the
District of Columbia's row."""

NEVER_LISTED = frozenset(
    """
BPS-CO-05097 BPS-CO-05109 BPS-CO-13125 BPS-CO-13265 BPS-CO-13315 BPS-CO-17047 BPS-CO-17059 BPS-CO-17065
BPS-CO-17171 BPS-CO-18055 BPS-CO-20049 BPS-CO-20179 BPS-CO-21007 BPS-CO-21023 BPS-CO-21039 BPS-CO-21061
BPS-CO-21063 BPS-CO-21105 BPS-CO-21119 BPS-CO-21127 BPS-CO-21129 BPS-CO-21131 BPS-CO-21139 BPS-CO-21153
BPS-CO-21159 BPS-CO-21165 BPS-CO-21169 BPS-CO-21171 BPS-CO-21189 BPS-CO-21201 BPS-CO-21203 BPS-CO-21223
BPS-CO-21237 BPS-CO-28015 BPS-CO-28055 BPS-CO-28069 BPS-CO-29085 BPS-CO-30037 BPS-CO-30039 BPS-CO-30045
BPS-CO-30051 BPS-CO-30059 BPS-CO-30069 BPS-CO-30075 BPS-CO-30079 BPS-CO-30089 BPS-CO-30103 BPS-CO-30107
BPS-CO-31005 BPS-CO-31007 BPS-CO-31009 BPS-CO-31113 BPS-CO-32009 BPS-CO-32011 BPS-CO-35003 BPS-CO-35006
BPS-CO-35011 BPS-CO-35019 BPS-CO-35021 BPS-CO-35023 BPS-CO-35033 BPS-CO-35037 BPS-CO-35057 BPS-CO-35059
BPS-CO-40043 BPS-CO-40057 BPS-CO-40067 BPS-CO-46102 BPS-CO-46137 BPS-CO-47137 BPS-CO-48033 BPS-CO-48045
BPS-CO-48105 BPS-CO-48125 BPS-CO-48131 BPS-CO-48137 BPS-CO-48155 BPS-CO-48173 BPS-CO-48205 BPS-CO-48229
BPS-CO-48243 BPS-CO-48247 BPS-CO-48261 BPS-CO-48263 BPS-CO-48269 BPS-CO-48301 BPS-CO-48311 BPS-CO-48327
BPS-CO-48333 BPS-CO-48345 BPS-CO-48351 BPS-CO-48393 BPS-CO-48417 BPS-CO-48431 BPS-CO-48433 BPS-CO-48443
BPS-CO-48447 BPS-CO-48505 BPS-CO-54013
""".split()
)
"""Places on usaciv's map that no Census permits file has listed."""

FOLDED = {
    "BPS-CO-26095": "folded into Michigan Balance of State after 2026-03",
    "BPS-CO-35007": "folded into New Mexico Balance of State after 2018-08",
    "BPS-CO-35017": "folded into New Mexico Balance of State after 2022-02",
    "BPS-CO-35029": "folded into New Mexico Balance of State after 2026-05",
    "BPS-CO-35039": "folded into New Mexico Balance of State after 2016-02",
    "BPS-CO-35041": "folded into New Mexico Balance of State after 2024-11",
    "BPS-CO-35051": "folded into New Mexico Balance of State after 2020-09",
    "BPS-CO-35053": "folded into New Mexico Balance of State after 2018-08",
    "BPS-CO-41021": "folded into Oregon Balance of State after 2003-05",
    "BPS-CO-41055": "folded into Oregon Balance of State after 2003-05",
    "BPS-CO-41069": "folded into Oregon Balance of State after 2003-04",
}
"""Counties Census stopped listing and now counts in its state's "Balance of State" row."""

UNLISTED = {
    "BPS-CO-21115": "not listed since 2023-01",
    "BPS-CO-21225": "not listed since 2018-03",
    "BPS-CO-21231": "not listed since 2023-01",
    "BPS-CO-28037": "not listed since 2023-01",
    "BPS-CO-29223": "not listed since 2023-01",
    "BPS-CO-31075": "not listed since 2023-01",
    "BPS-CO-32023": "not listed since 2003-04",
    "BPS-CO-46017": "not listed since 2023-01",
    "BPS-CO-48023": "not listed since 2023-03",
    "BPS-CO-48151": "not listed since 2005-03",
    "BPS-CO-48235": "not listed since 2023-01",
    "BPS-CO-48275": "not listed since 2023-01",
    "BPS-CO-48395": "not listed since 2024-11",
    "BPS-CO-51620": "not listed since 2005-01",
    "BPS-CO-54017": "not listed since 2023-01",
}
"""Places missing from GAP_MONTHS or more released files in a row, up to the latest one."""


def _declare() -> list[Series]:
    def series(geo: Geography, kind: str, place_id: str, name: str, state: str, population: float) -> Series:
        return Series(
            id=geo.prefix + place_id,
            source="census_permits",
            place=Place(kind, place_id, name, state),
            unit="housing units permitted",
            decimals=0,
            adjustment=Adjustment.NSA,
            cadence=Cadence.MONTHLY,
            population=int(population),
            discontinued=FOLDED.get(geo.prefix + place_id) or UNLISTED.get(geo.prefix + place_id),
        )

    def load(name: str):
        return json.loads((USACIV_DATA / name).read_text(encoding="utf-8"))

    counties = load("counties.json")
    at = {c: i for i, c in enumerate(counties["columns"])}
    out = [
        series(COUNTY, "county", r[at["geoid"]], r[at["name"]], r[at["state"]], r[at["population"]])
        for r in counties["rows"]
    ]
    out += [series(STATE, "state", s["fips"], s["name"], s["abbr"], s["population"]) for s in load("states.json")]
    out += [series(STATE, "state", fips, name, abbr, 0) for fips, (name, abbr) in OFF_MAP_STATES.items()]
    out += [
        series(CBSA, "metro" if c["metro"] else "micro", c["id"], c["name"], c["states"][0], c["population"])
        for c in load("cities.json")
    ]
    return sorted((s for s in out if s.id not in NEVER_LISTED), key=lambda s: s.id)


SERIES = _declare()
_DECLARED = {s.id for s in SERIES}
_LIVE = {s.id for s in SERIES if s.discontinued is None}


def release_id(month: Month) -> str:
    return f"bps-{month}"


def workday(year: int, month: int, n: int) -> date:
    """The nth day of a month that is a weekday and not a federal holiday."""
    first = date(year, month, 1)
    days = (first + timedelta(days=i) for i in range(31))
    workdays = [d for d in days if d.month == month and d.weekday() < 5 and not is_federal_holiday(d)]
    return workdays[n - 1]


def release_at(month: Month, scheduled: dict[Month, date]) -> datetime:
    """When a survey month's files were or will be released: the day the schedule page lists, else
    the day Census's historic table gives, else the 17th workday of the next month, at 08:00 ET."""
    after = month.next()
    day = scheduled.get(month) or RELEASE_DAYS.get(month) or workday(after.year, after.month, 17)
    return datetime.combine(day, RELEASE_TIME, tzinfo=ET).astimezone(UTC)


def first_seen(geo: Geography, month: Month, place: str, scheduled: dict[Month, date]) -> tuple[str, datetime]:
    """Release id and instant of one place's first Print for a month."""
    for r in REPOSTED:
        if r.geo is geo and r.month == month and (r.places is None or place in r.places):
            return r.release, r.at.astimezone(UTC)
    return release_id(month), release_at(month, scheduled)


class _Cells(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.rows: list[list[str]] = []
        self._cell: list[str] | None = None

    def handle_starttag(self, tag: str, attrs) -> None:
        if tag == "tr":
            self.rows.append([])
        elif tag in ("td", "th"):
            self._cell = []

    def handle_endtag(self, tag: str) -> None:
        if tag in ("td", "th") and self._cell is not None and self.rows:
            self.rows[-1].append(" ".join("".join(self._cell).split()))
            self._cell = None

    def handle_data(self, data: str) -> None:
        if self._cell is not None:
            self._cell.append(data)


def parse_schedule(html: str) -> dict[Month, date]:
    """Survey month to Revised Building Permits release day, from the schedule page's table."""
    cells = _Cells()
    cells.feed(html)
    out = {}
    for row in cells.rows:
        if len(row) != 3:
            continue
        try:
            survey = datetime.strptime(row[0], "%B %Y")
            day = datetime.strptime(row[2], "%B %d, %Y").date()
        except ValueError:
            continue
        out[Month(survey.year, survey.month)] = day
    if not out:
        raise ValueError(f"{SCHEDULE_URL}: no Revised Building Permits dates in its table")
    return out


def parse(geo: Geography, month: Month, text: str) -> dict[str, int]:
    """Place id to with-imputation units, for every row of one monthly `c` file."""
    if not text.startswith("Survey,"):
        raise ValueError(f"{geo.url(month)} is not a permits file; Census answered {text[:80]!r}")
    want = f"{month.year:04d}{month.month:02d}"
    out = {}
    for cols in csv.reader(io.StringIO(text)):
        survey = cols[0].strip() if cols else ""
        if not survey.isdigit():
            continue
        if survey != want:
            raise ValueError(f"{geo.url(month)} holds survey month {survey}, not {want}")
        out["".join(cols[i].strip() for i in geo.id_columns)] = sum(int(cols[i]) for i in geo.units_columns)
    if not out:
        raise ValueError(f"{geo.url(month)} has no data rows")
    return out


def _schedule_page(get) -> dict[Month, date]:
    return parse_schedule(get(SCHEDULE_URL).body.decode("utf-8", "replace"))


def _before(m: Month) -> Month:
    return Month(m.year - (m.month == 1), (m.month - 2) % 12 + 1)


def latest_released(now: datetime, scheduled: dict[Month, date]) -> Month:
    m = Month(now.year, now.month)
    while release_at(m, scheduled) > now:
        m = _before(m)
    return m


def _months(first: Month, last: Month) -> Iterator[Month]:
    m = first
    while m <= last:
        yield m
        m = m.next()


def _page(get, geo: Geography, month: Month):
    try:
        return get(geo.url(month))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise FileNotFoundError(f"{geo.url(month)} is not posted") from exc
        raise


def _prints(
    geo: Geography,
    month: Month,
    text: str,
    printed: set[str],
    scheduled: dict[Month, date],
    fetched: datetime | None = None,
    evidence: Evidence | None = None,
) -> list[Print]:
    """One file's Prints for the declared places, plus a Void for each place in `printed` that the
    file leaves out. Adds the file's places to `printed`."""
    units = {geo.prefix + p: v for p, v in parse(geo, month, text).items() if geo.prefix + p in _DECLARED}
    out = []
    for sid, value in units.items():
        release, at = first_seen(geo, month, sid.removeprefix(geo.prefix), scheduled)
        out.append(Print(sid, month, float(value), None, release, min(at, fetched or at), evidence))
    at = release_at(month, scheduled)
    gone = f"not in {geo.file(month)}"
    out += [
        Print(sid, month, None, gone, release_id(month), min(at, fetched or at), evidence)
        for sid in sorted(printed - units.keys())
    ]
    printed.update(units)
    return out


def fetch_latest(now: datetime, get) -> list[Print]:
    """The Prints of the last FETCH_MONTHS months Census has released by `now`, so a missed run, or
    two months released on one day, still lands. A Print is first seen at the Release, or when its
    file was fetched if that came first."""
    scheduled = _schedule_page(get)
    months = [latest_released(now, scheduled)]
    while len(months) < FETCH_MONTHS:
        months.insert(0, _before(months[0]))
    out = []
    for month in months:
        for geo in (g for g in GEOGRAPHIES if g.covers(month)):
            raw = _page(get, geo, month)
            live = {sid for sid in _LIVE if sid.startswith(geo.prefix)}
            out += _prints(geo, month, raw.body.decode("latin-1"), live, scheduled, raw.fetched_at, raw.evidence)
    return out


def backfill(now: datetime, get) -> list[Print]:
    """Every month Census has released by `now`, first seen at its release instant. A Print carries
    no evidence: the release id names its file, and every month is its own page, so the ledger's
    evidence map would grow by one entry per Print."""
    scheduled = _schedule_page(get)
    last = latest_released(now, scheduled)
    printed: dict[str, set[str]] = {}
    misses: dict[str, int] = {}
    out = []
    for geo in GEOGRAPHIES:
        for month in _months(geo.first, min(last, geo.last or last)):
            seen = printed.setdefault(geo.prefix, set())
            found = _prints(geo, month, _page(get, geo, month).body.decode("latin-1"), seen, scheduled)
            for p in found:
                misses[p.series_id] = misses.get(p.series_id, 0) + 1 if p.value is None else 0
            seen -= {sid for sid in seen if misses.get(sid, 0) >= GAP_MONTHS or sid in FOLDED}
            out += found
    return out


def schedule(now: datetime, get) -> list[Release]:
    """One Release per survey month on the schedule page. Each publishes every live Series' month."""
    scheduled = _schedule_page(get)
    ids = tuple(sorted(_LIVE))
    return [Release(release_id(m), release_at(m, scheduled), m, ids) for m in sorted(scheduled)]
