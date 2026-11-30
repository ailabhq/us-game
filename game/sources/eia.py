"""EIA weekly retail prices of regular gasoline, all formulations, for 9 states and 10 metros.

The Print for a week is the price EIA surveys on its Monday, so a week ends on Monday. EIA
never revises these prices (#16), so the dnav history pages are the first-Print history.

Until the week of 31 March 2025 EIA published on the Monday at about 17:00 ET (#16), or on
Tuesday when the Monday was a government holiday. From the week of 7 April 2025 it publishes on
Tuesday at about 10:00 ET, or on Wednesday when the Monday or the Tuesday is a holiday. Its
schedule page lists those holiday dates for the coming year. ARCHIVED_RELEASES holds the dates its
archived schedule pages listed from 2004 to 2028, closures by executive order and the 2013 shutdown
among them, and the federal holiday rule rebuilds the weeks neither lists.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from html.parser import HTMLParser
from pathlib import Path

from ..clock import ET, is_federal_holiday
from ..model import Adjustment, Cadence, Place, Print, Release, Series, Week
from ..raw import Get, Raw

NAME = "EIA gasoline prices"
LABEL = "Regular gasoline price"
LATEST_URL = "https://www.eia.gov/dnav/pet/pet_pri_gnd_a_epmr_pte_dpgal_w.htm"
SCHEDULE_URL = "https://www.eia.gov/petroleum/gasdiesel/schedule.php"
HISTORY_URL = "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=EMM_EPMR_PTE_{}_DPG&f=W"
TUESDAY_FROM = date(2025, 4, 7)
MONDAY_RELEASE = time(17, 0)
TUESDAY_RELEASE = time(10, 0)
VOIDS = {"-": "- (No Data Reported)", "--": "-- (Not Applicable)", "NA": "NA (Not Available)",
         "W": "W (Withheld to avoid disclosure of individual company data)"}
YEAR_OF_WEEKS = 53
ARCHIVED_RELEASES = {
    date.fromisoformat(week): date.fromisoformat(day)
    for week, day in (pair.split(":") for pair in """
2004-01-19:2004-01-20 2004-02-16:2004-02-17 2004-05-31:2004-06-01 2004-07-05:2004-07-06
2004-09-06:2004-09-07 2004-10-11:2004-10-12 2005-01-17:2005-01-18 2005-02-21:2005-02-22
2005-05-30:2005-05-31 2005-07-04:2005-07-05 2005-09-05:2005-09-06 2005-10-10:2005-10-11
2005-12-26:2005-12-27 2006-01-02:2006-01-03 2006-01-16:2006-01-17 2006-02-20:2006-02-21
2006-05-29:2006-05-30 2006-09-04:2006-09-05 2006-10-09:2006-10-10 2006-12-25:2006-12-26
2007-01-01:2007-01-02 2007-01-15:2007-01-16 2007-02-19:2007-02-20 2007-05-28:2007-05-29
2007-09-03:2007-09-04 2007-10-08:2007-10-09 2007-11-12:2007-11-13 2007-12-24:2007-12-26
2009-01-19:2009-01-21 2009-02-16:2009-02-17 2009-05-25:2009-05-26 2009-09-07:2009-09-08
2009-10-12:2009-10-13 2010-01-18:2010-01-19 2010-02-15:2010-02-16 2010-05-31:2010-06-01
2010-07-05:2010-07-06 2010-09-06:2010-09-07 2010-10-11:2010-10-12 2011-12-26:2011-12-27
2012-01-02:2012-01-03 2012-01-16:2012-01-17 2012-02-20:2012-02-21 2012-05-28:2012-05-29
2012-09-03:2012-09-04 2012-10-08:2012-10-09 2012-11-12:2012-11-13 2013-01-21:2013-01-22
2013-02-18:2013-02-19 2013-05-27:2013-05-28 2013-09-02:2013-09-03 2013-10-14:2013-10-17
2013-11-11:2013-11-12 2014-01-20:2014-01-21 2014-02-17:2014-02-18 2014-05-26:2014-05-27
2014-09-01:2014-09-02 2014-10-13:2014-10-14 2015-10-12:2015-10-13 2016-01-18:2016-01-19
2016-02-15:2016-02-16 2016-05-30:2016-05-31 2016-07-04:2016-07-05 2016-09-05:2016-09-06
2016-10-10:2016-10-11 2016-12-26:2016-12-27 2017-01-02:2017-01-03 2017-01-16:2017-01-17
2017-02-20:2017-02-21 2017-05-29:2017-05-30 2017-09-04:2017-09-05 2017-10-09:2017-10-10
2017-12-25:2017-12-26 2018-01-01:2018-01-02 2018-01-15:2018-01-16 2018-02-19:2018-02-20
2018-05-28:2018-05-29 2018-09-03:2018-09-04 2018-10-08:2018-10-09 2018-11-12:2018-11-13
2018-12-24:2018-12-26 2019-01-21:2019-01-22 2019-02-18:2019-02-19 2019-05-27:2019-05-28
2019-09-02:2019-09-03 2019-10-14:2019-10-15 2019-11-11:2019-11-12 2020-01-20:2020-01-21
2020-02-17:2020-02-18 2020-05-25:2020-05-26 2020-09-07:2020-09-08 2020-10-12:2020-10-13
2021-01-18:2021-01-19 2021-02-15:2021-02-16 2021-05-31:2021-06-01 2021-07-05:2021-07-06
2021-09-06:2021-09-07 2021-10-11:2021-10-12 2022-01-17:2022-01-18 2022-02-21:2022-02-22
2022-05-30:2022-05-31 2022-06-20:2022-06-21 2022-09-05:2022-09-06 2022-10-10:2022-10-11
2022-12-26:2022-12-27 2023-01-02:2023-01-03 2023-01-16:2023-01-17 2023-02-20:2023-02-21
2023-05-29:2023-05-30 2023-06-19:2023-06-20 2023-09-04:2023-09-05 2023-10-09:2023-10-10
2023-12-25:2023-12-26 2024-01-01:2024-01-02 2024-01-15:2024-01-16 2024-02-19:2024-02-20
2024-05-27:2024-05-28 2024-09-02:2024-09-03 2024-10-14:2024-10-15 2024-11-11:2024-11-12
2025-01-20:2025-01-21 2025-02-17:2025-02-18 2025-05-26:2025-05-28 2025-09-01:2025-09-03
2025-10-13:2025-10-15 2025-11-10:2025-11-12 2026-01-19:2026-01-21 2026-02-16:2026-02-18
2026-05-25:2026-05-27 2026-09-07:2026-09-09 2026-10-12:2026-10-14 2027-01-18:2027-01-20
2027-02-15:2027-02-17 2027-05-31:2027-06-02 2027-07-05:2027-07-07 2027-09-06:2027-09-08
2027-10-11:2027-10-13 2028-01-17:2028-01-19
""".split())
}

WEB_DATA = Path(__file__).resolve().parents[2] / "web" / "data"


@dataclass(frozen=True)
class Area:
    series_id: str
    kind: str
    place_id: str
    code: str
    label: str


AREAS = (
    Area("EIA-CA", "state", "06", "SCA", "California"),
    Area("EIA-CO", "state", "08", "SCO", "Colorado"),
    Area("EIA-FL", "state", "12", "SFL", "Florida"),
    Area("EIA-MA", "state", "25", "SMA", "Massachusetts"),
    Area("EIA-MN", "state", "27", "SMN", "Minnesota"),
    Area("EIA-NY", "state", "36", "SNY", "New York"),
    Area("EIA-OH", "state", "39", "SOH", "Ohio"),
    Area("EIA-TX", "state", "48", "STX", "Texas"),
    Area("EIA-WA", "state", "53", "SWA", "Washington"),
    Area("EIA-BOSTON", "metro", "14460", "YBOS", "Boston"),
    Area("EIA-CHICAGO", "metro", "16980", "YORD", "Chicago"),
    Area("EIA-CLEVELAND", "metro", "17410", "YCLE", "Cleveland"),
    Area("EIA-DENVER", "metro", "19740", "YDEN", "Denver"),
    Area("EIA-HOUSTON", "metro", "26420", "Y44HO", "Houston"),
    Area("EIA-LOS-ANGELES", "metro", "31080", "Y05LA", "Los Angeles"),
    Area("EIA-MIAMI", "metro", "33100", "YMIA", "Miami"),
    Area("EIA-NEW-YORK-CITY", "metro", "35620", "Y35NY", "New York City"),
    Area("EIA-SAN-FRANCISCO", "metro", "41860", "Y05SF", "San Francisco"),
    Area("EIA-SEATTLE", "metro", "42660", "Y48SE", "Seattle"),
)


def _series() -> tuple[Series, ...]:
    states = {s["fips"]: s for s in json.loads((WEB_DATA / "states.json").read_text(encoding="utf-8"))}
    metros = {c["id"]: c for c in json.loads((WEB_DATA / "cities.json").read_text(encoding="utf-8"))}
    out = []
    for a in AREAS:
        if a.kind == "state":
            s = states[a.place_id]
            place, population = Place("state", a.place_id, s["name"], s["abbr"]), s["population"]
        else:
            m = metros[a.place_id]
            place, population = Place("metro", a.place_id, m["name"], m["states"][0]), m["population"]
        out.append(Series(a.series_id, "eia", place, "dollars per gallon", 3, Adjustment.NSA, Cadence.WEEKLY,
                          int(population), week_ends="Monday"))
    return tuple(out)


SERIES = _series()


def release_for(week: date, listed: dict[date, date]) -> Release:
    """`listed` is the schedule page's holiday table. It decides every week in its span. Outside it,
    ARCHIVED_RELEASES decides the weeks it lists and the federal holiday rule decides the rest."""
    usual = week if week < TUESDAY_FROM else week + timedelta(days=1)
    if listed and min(listed) <= week <= max(listed):
        day = listed.get(week, usual)
    elif week in ARCHIVED_RELEASES:
        day = ARCHIVED_RELEASES[week]
    else:
        day = usual + timedelta(days=1) if is_federal_holiday(week) else usual
        while is_federal_holiday(day):
            day += timedelta(days=1)
    return _release(week, day)


def _release(week: date, day: date) -> Release:
    at = MONDAY_RELEASE if week < TUESDAY_FROM else TUESDAY_RELEASE
    when = datetime.combine(day, at, tzinfo=ET).astimezone(UTC)
    return Release(f"eia-{day}", when, Week(week), tuple(a.series_id for a in AREAS))


def schedule(now: datetime, get: Get) -> list[Release]:
    listed = _holidays(get(SCHEDULE_URL))
    today = now.astimezone(ET).date()
    monday = today - timedelta(days=today.weekday() + 7)
    return [release_for(monday + timedelta(weeks=n), listed) for n in range(YEAR_OF_WEEKS + 1)]


def fetch_latest(now: datetime, get: Get) -> list[Print]:
    page = get(LATEST_URL)
    table = _Table.read(page)
    dates = [c.text for c in table.cells("Series5")]
    if not dates:
        raise ValueError(f"{page.url}: no weekly price table (no week-ending dates in th.Series5)")
    weeks = [datetime.strptime(d, "%m/%d/%y").date() for d in dates]
    released = re.search(r"(?<!Next )Release Date:\s*(\d{1,2}/\d{1,2}/\d{4})", table.text)
    if not released:
        raise ValueError(f"{page.url}: no Release Date")
    releases = [release_for(w, {}) for w in weeks[:-1]]
    releases.append(_release(weeks[-1], datetime.strptime(released[1], "%m/%d/%Y").date()))
    rows = {row.label: row for row in table.data_rows()}
    prints = []
    for a in AREAS:
        row = rows.get(a.label)
        if row is None:
            raise ValueError(f"{page.url}: the weekly price table has no row for {a.label}")
        if row.history_code != a.code:
            raise ValueError(f"{page.url}: {a.label} links to history {row.history_code}, expected {a.code}")
        if len(row.values) != len(weeks):
            raise ValueError(f"{page.url}: {a.label} has {len(row.values)} prices for {len(weeks)} weeks")
        for week, r, text in zip(weeks, releases, row.values, strict=True):
            reading = _reading(text, f"{page.url}: {a.label} {week}")
            if reading is not None:
                prints.append(Print(a.series_id, Week(week), *reading, r.id, min(r.at, page.fetched_at), page.evidence))
    return prints


def backfill(now: datetime, get: Get) -> list[Print]:
    listed = _holidays(get(SCHEDULE_URL))
    prints = []
    for a in AREAS:
        page = get(HISTORY_URL.format(a.code))
        for week, reading in _history(page):
            r = release_for(week, listed)
            prints.append(Print(a.series_id, Week(week), *reading, r.id, min(r.at, page.fetched_at), page.evidence))
    return prints


def _reading(text: str, where: str) -> tuple[float | None, str | None] | None:
    """None marks a cell EIA has not filled in yet; its no-value symbols are Void Prints."""
    if not text:
        return None
    if text in VOIDS:
        return None, VOIDS[text]
    if not re.fullmatch(r"\d+\.\d{3}", text):
        raise ValueError(f"{where}: price {text!r} is not dollars with 3 decimals")
    return float(text), None


def _history(page: Raw) -> list[tuple[date, tuple[float | None, str | None]]]:
    found = []
    for row in _Table.read(page).rows:
        if not row.cells or row.cells[0].cls != "B6":
            continue
        month = datetime.strptime(row.cells[0].text, "%Y-%b").date()
        pairs = [c for c in row.cells[1:] if c.cls in ("B5", "B3")]
        for end, price in zip(pairs[::2], pairs[1::2], strict=True):
            if end.cls != "B5" or price.cls != "B3":
                raise ValueError(f"{page.url}: {row.cells[0].text} does not pair end dates with prices")
            if not end.text:
                continue
            mm, dd = (int(x) for x in end.text.split("/"))
            week = date(month.year, mm, dd)
            reading = _reading(price.text, f"{page.url}: {week}")
            if reading is not None:
                found.append((week, reading))
    if not found:
        raise ValueError(f"{page.url}: no weekly history table (no td.B6 year-month rows with prices)")
    return found


def _holidays(page: Raw) -> dict[date, date]:
    found = {}
    for row in _Table.read(page).rows:
        texts = [c.text for c in row.cells]
        if len(texts) < 2:
            continue
        try:
            week, alternate = (datetime.strptime(t, "%B %d, %Y").date() for t in texts[:2])
        except ValueError:
            continue
        found[week] = alternate
    if not found:
        raise ValueError(f"{page.url}: no holiday release table")
    return found


@dataclass
class _Cell:
    cls: str
    text: str = ""
    href: str = ""


@dataclass
class _Row:
    cls: str
    cells: list[_Cell] = field(default_factory=list)

    @property
    def label(self) -> str:
        return self.cells[0].text if self.cells else ""

    @property
    def values(self) -> list[str]:
        return [c.text for c in self.cells if c.cls in ("DataB", "Current2")]

    @property
    def history_code(self) -> str | None:
        for c in self.cells:
            if c.cls == "DataHist":
                m = re.search(r"s=EMM_EPMR_PTE_(\w+)_DPG", c.href)
                return m[1] if m else None
        return None


class _Table(HTMLParser):
    """Every table row with its cells' class, text and link. A cell's text includes the text of the
    tables nested in it, because dnav puts each row's label in a nested table."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: list[_Row] = []
        self._open_rows: list[_Row] = []
        self._open_cells: list[_Cell] = []
        self._text: list[str] = []

    @classmethod
    def read(cls, page: Raw) -> _Table:
        table = cls()
        table.feed(page.body.decode("utf-8", errors="replace"))
        table.close()
        return table

    @property
    def text(self) -> str:
        return " ".join(" ".join(self._text).split())

    def cells(self, cls: str) -> list[_Cell]:
        return [c for row in self.rows for c in row.cells if c.cls == cls]

    def data_rows(self) -> list[_Row]:
        return [row for row in self.rows if row.cls == "DataRow"]

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = dict(attrs)
        if tag == "tr":
            row = _Row(a.get("class") or "")
            self._open_rows.append(row)
            self.rows.append(row)
        elif tag in ("td", "th") and self._open_rows:
            cell = _Cell(a.get("class") or "")
            self._open_rows[-1].cells.append(cell)
            self._open_cells.append(cell)
        elif tag == "a" and self._open_cells:
            self._open_cells[-1].href = a.get("href") or ""

    def handle_endtag(self, tag: str) -> None:
        if tag == "tr" and self._open_rows:
            self._open_rows.pop()
        elif tag in ("td", "th") and self._open_cells:
            cell = self._open_cells.pop()
            cell.text = " ".join(cell.text.split())

    def handle_data(self, data: str) -> None:
        self._text.append(data)
        for cell in self._open_cells:
            cell.text += data
