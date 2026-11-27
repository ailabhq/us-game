"""Census Building Permits Survey: housing units permitted per month by county, state and CBSA.

The Print is the with-imputation estimate, summed over 1-unit, 2-unit, 3-4 unit and 5+ unit
buildings (ticket #6 point 2). Census never revises the monthly county, state and CBSA `c` files
after their release, so today's files are the first-Print history (ticket #16).

The Series are the places on usaciv's map, with their population from web/data (#24 item 8), plus
Alaska and Hawaii, which the map does not draw and which therefore carry population 0.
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


@dataclass(frozen=True)
class Geography:
    """One family of monthly `c` files: where they live and which columns a row uses."""

    prefix: str
    folder: str
    stem: str
    first: Month
    id_columns: tuple[int, ...]
    units_columns: tuple[int, ...]

    def url(self, month: Month) -> str:
        path = f"{self.folder}/{self.stem}{month.year % 100:02d}{month.month:02d}c.txt"
        return BASE_URL + FIREWALL_ESCAPES.get(path, path)


COUNTY = Geography("BPS-CO-", "County", "co", Month(2000, 1), (1, 2), (7, 10, 13, 16))
STATE = Geography("BPS-ST-", "State", "st", Month(2000, 1), (1,), (6, 9, 12, 15))
CBSA = Geography("BPS-CBSA-", "CBSA%20(beginning%20Jan%202024)", "cbsa", Month(2024, 1), (2,), (6, 9, 12, 15))
GEOGRAPHIES = (COUNTY, STATE, CBSA)

FIREWALL_ESCAPES = {"State/st0811c.txt": "State/st0811%63.txt"}
"""Census's firewall answers "Request Rejected" for this one path, and has since December 2024 by
Wayback's captures. It serves the same file, byte for byte the 2017 capture, when the path
percent-encodes its last letter."""

DELAYED = {
    Month(2013, 9): date(2013, 12, 4),
    Month(2013, 10): date(2013, 12, 4),
    Month(2018, 11): date(2019, 1, 31),
    Month(2018, 12): date(2019, 3, 5),
    Month(2019, 1): date(2019, 3, 14),
    Month(2019, 2): date(2019, 3, 29),
    Month(2025, 9): date(2026, 1, 13),
    Month(2025, 10): date(2026, 1, 13),
    Month(2025, 11): date(2026, 2, 20),
    Month(2025, 12): date(2026, 2, 20),
    Month(2026, 1): date(2026, 3, 19),
    Month(2026, 2): date(2026, 5, 5),
    Month(2026, 3): date(2026, 5, 5),
    Month(2026, 4): date(2026, 5, 28),
}
"""Releases that the government shutdowns of 2013, 2018-19 and 2025 pushed past the 17th workday,
from https://www.census.gov/construction/xls/historic_release_dates.xls."""

REISSUE_MONTH = Month(2018, 7)
REISSUE_DAY = date(2018, 9, 20)
"""Census replaced the July 2018 county file on this day to add counties that the 23 August file
missed (County/co1807updatednotice.txt). It never said which, so every July 2018 county Print
counts as first seen at the reissue, which can date a value late but never early."""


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
    return sorted(out, key=lambda s: s.id)


SERIES = _declare()
_DECLARED = {s.id for s in SERIES}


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
    the shutdown delay, else the 17th workday of the next month, at 08:00 ET."""
    after = month.next()
    day = scheduled.get(month) or DELAYED.get(month) or workday(after.year, after.month, 17)
    return datetime.combine(day, RELEASE_TIME, tzinfo=ET).astimezone(UTC)


def first_seen(geo: Geography, month: Month, scheduled: dict[Month, date]) -> tuple[str, datetime]:
    """Release id and instant of a month's first Print, rebuilt from Census's release dates."""
    if geo is COUNTY and month == REISSUE_MONTH:
        reissued = datetime.combine(REISSUE_DAY, RELEASE_TIME, tzinfo=ET).astimezone(UTC)
        return f"{release_id(month)}-reissue", reissued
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


def latest_released(now: datetime, scheduled: dict[Month, date]) -> Month:
    m = Month(now.year, now.month)
    while release_at(m, scheduled) > now:
        m = Month(m.year - (m.month == 1), (m.month - 2) % 12 + 1)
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
    geo: Geography, month: Month, text: str, release: str, seen: datetime, evidence: Evidence | None = None
) -> list[Print]:
    return [
        Print(geo.prefix + place, month, float(units), None, release, seen, evidence)
        for place, units in parse(geo, month, text).items()
        if geo.prefix + place in _DECLARED
    ]


def fetch_latest(now: datetime, get) -> list[Print]:
    """The Prints of the latest month Census has released by `now`. A Print is first seen at the
    Release, or when its file was fetched if that came first, as eia does."""
    scheduled = _schedule_page(get)
    month = latest_released(now, scheduled)
    out = []
    for geo in GEOGRAPHIES:
        raw = _page(get, geo, month)
        seen = min(raw.fetched_at, release_at(month, scheduled))
        out += _prints(geo, month, raw.body.decode("latin-1"), release_id(month), seen, raw.evidence)
    return out


def backfill(now: datetime, get) -> list[Print]:
    """Every month Census has released by `now`, first seen at its release instant. A Print carries
    no evidence: the release id names its file, and every month is its own page, so the ledger's
    evidence map would grow by one entry per Print."""
    scheduled = _schedule_page(get)
    last = latest_released(now, scheduled)
    out = []
    for geo in GEOGRAPHIES:
        for month in _months(geo.first, last):
            text = _page(get, geo, month).body.decode("latin-1")
            out += _prints(geo, month, text, *first_seen(geo, month, scheduled))
    return out


def schedule(now: datetime, get) -> list[Release]:
    """One Release per survey month on the schedule page. Each publishes every Series' month."""
    scheduled = _schedule_page(get)
    ids = tuple(s.id for s in SERIES)
    return [Release(release_id(m), release_at(m, scheduled), m, ids) for m in sorted(scheduled)]
