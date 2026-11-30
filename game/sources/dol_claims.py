"""DOL weekly initial claims by state: the ETA 539 figure, c3 + c7, NSA, weeks ending Saturday (#18).

History comes only from the page-8 archive, which keeps each week as posted. Today's ar539.csv
holds revised values, so it supplies only its newest week (#18 point 6).
"""

from __future__ import annotations

import csv
import io
import json
import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError

from ..clock import ET, is_federal_holiday
from ..model import Adjustment, Cadence, Place, Print, Release, Series, Week
from ..raw import Get, Raw

NAME = "DOL weekly claims"
LABEL = "Initial jobless claims"
CSV_URL = "https://oui.doleta.gov/unemploy/csv/ar539.csv"
SCHEDULE_URL = "https://oui.doleta.gov/unemploy/claims_arch.asp"
PAGE8_YEAR_URL = "https://oui.doleta.gov/unemploy/page8/{year}/"
FIRST_YEAR = 2003
RELEASE_TIME = time(8, 30)
HORIZON_WEEKS = 8
FILL_WEEKS = 8
MISFILED = {date(2012, 7, 7): "a byte-for-byte copy of the page for the week ending 14 July 2012"}
KNOWN_MOVES = {
    date(2020, 12, 24): datetime(2020, 12, 23, 8, 30, tzinfo=ET),
    date(2025, 1, 9): datetime(2025, 1, 8, 8, 30, tzinfo=ET),
}
CANCELLED = frozenset(date(2025, 10, 2) + timedelta(weeks=k) for k in range(7))
"""Thursdays with no release: the lapse in appropriations cancelled 2 October to 13 November 2025.

claims_arch.asp lists moved releases but never cancelled ones, so this table and KNOWN_MOVES hold
what the page leaves out.
"""


@dataclass(frozen=True)
class State:
    code: str
    fips: str
    name: str


STATES = (
    State("AL", "01", "Alabama"), State("AK", "02", "Alaska"), State("AZ", "04", "Arizona"),
    State("AR", "05", "Arkansas"), State("CA", "06", "California"), State("CO", "08", "Colorado"),
    State("CT", "09", "Connecticut"), State("DE", "10", "Delaware"), State("DC", "11", "District of Columbia"),
    State("FL", "12", "Florida"), State("GA", "13", "Georgia"), State("HI", "15", "Hawaii"),
    State("ID", "16", "Idaho"), State("IL", "17", "Illinois"), State("IN", "18", "Indiana"),
    State("IA", "19", "Iowa"), State("KS", "20", "Kansas"), State("KY", "21", "Kentucky"),
    State("LA", "22", "Louisiana"), State("ME", "23", "Maine"), State("MD", "24", "Maryland"),
    State("MA", "25", "Massachusetts"), State("MI", "26", "Michigan"), State("MN", "27", "Minnesota"),
    State("MS", "28", "Mississippi"), State("MO", "29", "Missouri"), State("MT", "30", "Montana"),
    State("NE", "31", "Nebraska"), State("NV", "32", "Nevada"), State("NH", "33", "New Hampshire"),
    State("NJ", "34", "New Jersey"), State("NM", "35", "New Mexico"), State("NY", "36", "New York"),
    State("NC", "37", "North Carolina"), State("ND", "38", "North Dakota"), State("OH", "39", "Ohio"),
    State("OK", "40", "Oklahoma"), State("OR", "41", "Oregon"), State("PA", "42", "Pennsylvania"),
    State("RI", "44", "Rhode Island"), State("SC", "45", "South Carolina"), State("SD", "46", "South Dakota"),
    State("TN", "47", "Tennessee"), State("TX", "48", "Texas"), State("UT", "49", "Utah"),
    State("VT", "50", "Vermont"), State("VA", "51", "Virginia"), State("WA", "53", "Washington"),
    State("WV", "54", "West Virginia"), State("WI", "55", "Wisconsin"), State("WY", "56", "Wyoming"),
    State("PR", "72", "Puerto Rico"),
)
BY_CODE = {s.code: s for s in STATES}
BY_NAME = {s.name.lower(): s for s in STATES}


def _population() -> dict[str, int]:
    path = Path(__file__).resolve().parents[2] / "web" / "data" / "states.json"
    return {s["abbr"]: int(s["population"]) for s in json.loads(path.read_text(encoding="utf-8"))}


_POPULATION = _population()

SERIES = tuple(
    Series(
        id=f"DOL-{s.code}",
        source="dol_claims",
        place=Place("state", s.fips, s.name, s.code),
        unit="initial claims",
        decimals=0,
        adjustment=Adjustment.NSA,
        cadence=Cadence.WEEKLY,
        population=_POPULATION.get(s.code, 0),
        week_ends="Saturday",
    )
    for s in STATES
)


def page8_url(week: date) -> str:
    return f"{PAGE8_YEAR_URL.format(year=week.year)}{week:%m%d%y}.html"


def release_id(week: date) -> str:
    return f"dol_claims-{week}"


def dol_release(week: date, moved: dict[date, datetime] | None = None) -> datetime:
    thursday = week + timedelta(days=5)
    listed = KNOWN_MOVES | (moved or {})
    if thursday in listed:
        return listed[thursday]
    day = thursday - timedelta(days=1) if is_federal_holiday(thursday) else thursday
    return datetime.combine(day, RELEASE_TIME, tzinfo=ET)


def due(week: date, moved: dict[date, datetime] | None = None) -> datetime:
    """The game's Release is due the day after DOL's release, in the same ET week (#18 point 4)."""
    return dol_release(week, moved) + timedelta(days=1)


def first_seen(week: date) -> datetime:
    """The first release that posts the week's page 8, the next release after its own.

    ar539.csv sometimes carried a week before then, even on the evening of its own release, but
    Wayback copies from 2016-17 and July 2026 lack up to 3 weeks whose due time had passed, and
    DOL's due-day release shows the advance figure, which differs from the 539 figure. The release
    that posts page 8 is the first document that reliably shows the 539 figure.
    """
    posting = week + timedelta(weeks=1)
    while posting + timedelta(days=5) in CANCELLED:
        posting += timedelta(weeks=1)
    return dol_release(posting)


class _Table(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: list[list[str]] = []
        self.text: list[str] = []
        self._in_cell = False

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.rows.append([])
            self._in_cell = False
        elif tag in ("td", "th") and self.rows:
            self.rows[-1].append("")
            self._in_cell = True

    def handle_endtag(self, tag):
        if tag in ("td", "th", "tr"):
            self._in_cell = False

    def handle_data(self, data):
        self.text.append(data)
        if self._in_cell:
            self.rows[-1][-1] += data


def _table(html: str) -> _Table:
    t = _Table()
    t.feed(html)
    t.close()
    return t


def _squash(text: str) -> str:
    return " ".join(text.replace("\xa0", " ").split())


WEEK_ENDED = re.compile(r"initial claims filed during week ended ([a-z]+ \d{1,2}(?:, \d{4})?)", re.I)


def parse_page8(html: str, week: date) -> dict[str, int]:
    """State initial claims by state code from the page-8 file for the week ending `week`. A blank cell has no Print."""
    t = _table(html)
    heading = WEEK_ENDED.search(_squash(" ".join(t.text)))
    if not heading:
        raise ValueError(f"page 8 for {week}: no 'initial claims filed during week ended' heading")
    stated = heading[1] if "," in heading[1] else f"{heading[1]}, {week.year}"
    if datetime.strptime(stated, "%B %d, %Y").date() != week:
        raise ValueError(f"page 8 for {week}: the heading reads week ended {heading[1]}")
    cells: dict[str, str] = {}
    for row in t.rows:
        row = [_squash(c) for c in row]
        if len(row) < 2 or (state := BY_NAME.get(_squash(re.sub(r"[^a-z]", " ", row[0].lower())))) is None:
            continue
        if state.code in cells:
            raise ValueError(f"page 8 for {week}: {state.name} appears twice")
        cells[state.code] = row[1].replace(",", "")
    missing = sorted(set(BY_CODE) - set(cells))
    if missing:
        raise ValueError(f"page 8 for {week}: no row for {', '.join(missing)}")
    return {code: int(text) for code, text in cells.items() if text}


def parse_page8_listing(html: str, year: int) -> list[date]:
    """The weeks a year's page-8 folder holds, from its directory listing. Misnamed files are skipped."""
    weeks = set()
    for m in re.finditer(r'href="(\d{6})\.html"', html):
        week = datetime.strptime(m[1], "%m%d%y").date()
        if week.year == year and week.weekday() == 5:
            weeks.add(week)
    return sorted(weeks)


def parse_csv(text: str) -> dict[date, dict[str, int]]:
    reader = csv.DictReader(io.StringIO(text))
    if not {"st", "rptdate", "c3", "c7"} <= set(reader.fieldnames or ()):
        raise ValueError(f"ar539.csv: columns st, rptdate, c3 and c7 expected, got {reader.fieldnames}")
    out: dict[date, dict[str, int]] = {}
    for row in reader:
        if row["st"] in BY_CODE:
            out.setdefault(_rptdate(row["rptdate"]), {})[row["st"]] = int(row["c3"]) + int(row["c7"])
    if not out:
        raise ValueError("ar539.csv: no state rows")
    return out


def _rptdate(text: str) -> date:
    return datetime.strptime(text, "%m/%d/%Y").date() if "/" in text else date.fromisoformat(text)


def parse_schedule(html: str) -> dict[date, datetime]:
    """The releases claims_arch.asp lists on a day other than Thursday, keyed by the Thursday each replaces."""
    moved: dict[date, datetime] = {}
    for row in _table(html).rows:
        cells = [_squash(c) for c in row]
        if len(cells) < 2:
            continue
        try:
            day = datetime.strptime(cells[0], "%A, %B %d, %Y").date()
            at = datetime.strptime(re.sub(r"\s*E[SD]?T$", "", cells[1]), "%I:%M %p").time()
        except ValueError:
            continue
        moved[day + timedelta(days=3 - day.weekday())] = datetime.combine(day, at, tzinfo=ET)
    return moved


def _prints(week: date, values: dict[str, int], raw: Raw, seen: datetime) -> list[Print]:
    return [
        Print(f"DOL-{code}", Week(week), float(value), None, release_id(week), seen, raw.evidence)
        for code, value in sorted(values.items())
    ]


def _page8(get: Get, week: date) -> tuple[Raw, dict[str, int]]:
    raw = get(page8_url(week))
    return raw, parse_page8(raw.body.decode("latin-1"), week)


def _posted(get: Get, year: int) -> list[date]:
    try:
        listing = get(PAGE8_YEAR_URL.format(year=year))
    except HTTPError as exc:
        if exc.code == 404:
            return []
        raise
    return parse_page8_listing(listing.body.decode("latin-1"), year)


def fetch_latest(now: datetime, get: Get) -> list[Print]:
    """The newest week in ar539.csv, plus every page 8 posted in the FILL_WEEKS before it, for the states and weeks the CSV snapshot lacks."""
    csv_raw = get(CSV_URL)
    weeks = parse_csv(csv_raw.body.decode("utf-8"))
    newest = max(weeks)
    out = _prints(newest, weeks[newest], csv_raw, csv_raw.fetched_at)
    oldest = newest - timedelta(weeks=FILL_WEEKS)
    for week in (w for year in (newest.year - 1, newest.year) for w in _posted(get, year) if oldest < w <= newest):
        page, values = _page8(get, week)
        if week == newest:
            values = {code: v for code, v in values.items() if code not in weeks[newest]}
        out += _prints(week, values, page, page.fetched_at)
    return out


def backfill(now: datetime, get: Get) -> list[Print]:
    """Every page-8 week from 2003 to now as posted, first seen at the release that posted its page 8."""
    out: list[Print] = []
    for year in range(FIRST_YEAR, now.astimezone(ET).year + 1):
        for week in _posted(get, year):
            if first_seen(week) <= now and week not in MISFILED:
                page, values = _page8(get, week)
                out += _prints(week, values, page, first_seen(week))
    return out


def schedule(now: datetime, get: Get) -> list[Release]:
    moved = parse_schedule(get(SCHEDULE_URL).body.decode("latin-1"))
    today = now.astimezone(ET).date()
    start = today - timedelta(days=(today.weekday() - 5) % 7 + 7)
    series = tuple(s.id for s in SERIES)
    weeks = (start + timedelta(weeks=k) for k in range(HORIZON_WEEKS))
    return [Release(release_id(w), due(w, moved), Week(w), series) for w in weeks]
