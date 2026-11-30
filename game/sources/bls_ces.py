"""BLS Current Employment Statistics, State and Area: total nonfarm payrolls of states and metros.

States are seasonally adjusted (`SMS…`) and metros are not (`SMU…`), per #24 item 5, in thousands of
jobs with 1 decimal. The Series are the 50 states and DC and the metropolitan statistical areas that
`bls_laus` declares, with the same places and populations (#24 item 8). A Series id is BLS's own,
such as Ohio's `SMS39000000000000001`: `SM`, the adjustment, the state, the area, the industry
(`00000000`, total nonfarm) and the data type (`01`, all employees). BLS files Davenport under
Iowa here, where LAUS files it under Illinois.

A Release is one BLS publication for one reference month (#24 item 7). All of a month's CES Prints
belong to `bls-state-<month>`, the State Employment and Unemployment release. A metro's CES appears
in BLS's database that day, a week or two before the Metropolitan Area release tables it (#6 point
2, #7 point 1), and a Print is first seen when it first appeared. The state release page's own text
says so from its release for January 2013, published 18 March 2013, "Employment data from the CES
program for states and metropolitan areas are available online" (in 2012 it read "available on the
Internet at www.bls.gov/sae/"), so from then on a metro's Print is first seen at the state release.
Earlier metro Prints are first seen at the metro release, because no page says they were out before
it. The state release page sets that time, while the Print's evidence cites the later metro page that
carries the value.

First Prints come from BLS's archived news releases from January 2008 (#16): the state release's
seasonally adjusted state table and the metro release's table 3. A month's first Print is its value
in the first release that shows it, normally its own release. `fetch` reads the flat file
`sm.data.0.Current`, which holds every CES series and runs to a few hundred MB, so it is read line by line.
"""

from __future__ import annotations

import functools
import io
import re
import sys
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

from . import _bls, bls_laus
from ..model import Adjustment, Cadence, Month, Print, Release, Series
from ..raw import Get, Raw

NAME = "BLS payrolls"
LABEL = "Total nonfarm payrolls"
UNIT = "thousands of jobs"
LEVEL = re.compile(r"\d{1,3}(?:,\d{3})*\.\d|\d+\.\d")
FETCH_RELEASES = 3
"""How many of each program's newest archived releases `fetch` reads, so a run fills the months of
up to two releases that earlier runs missed."""

FILED_UNDER = {"19340": "19"}
"""BLS files a metro under the first state in its title, except Davenport, which CES files under
Iowa and LAUS files under Illinois (`bls_laus.FILED_UNDER`)."""

METRO_ONLINE = re.compile(r"CES\s+program\s+for\s+states\s+and\s+metropolitan\s+areas\s+are\s+available\s+online", re.I)
"""The sentence of a state release that puts a metro's CES in the database on the state release's day."""

SMALL_METROS = (
    "SMU01234600000000001", "SMU02218200000000001", "SMU05263000000000001", "SMU05278600000000001",
    "SMU06209400000000001", "SMU06252600000000001", "SMU06497000000000001", "SMU12394600000000001",
    "SMU12426800000000001", "SMU13152600000000001", "SMU13259800000000001", "SMU13406600000000001",
    "SMU16268200000000001", "SMU16303000000000001", "SMU16385400000000001", "SMU17281000000000001",
    "SMU18180200000000001", "SMU18290200000000001", "SMU18331400000000001", "SMU19111800000000001",
    "SMU20299400000000001", "SMU21210600000000001", "SMU21369800000000001", "SMU23303400000000001",
    "SMU25383400000000001", "SMU26130200000000001", "SMU26337800000000001", "SMU30245000000000001",
    "SMU32161800000000001", "SMU35221400000000001", "SMU36213000000000001", "SMU37241400000000001",
    "SMU37273400000000001", "SMU39482600000000001", "SMU40300200000000001", "SMU41187000000000001",
    "SMU42301400000000001", "SMU45449400000000001", "SMU47174200000000001", "SMU47341000000000001",
    "SMU48416600000000001", "SMU48433000000000001", "SMU48470200000000001", "SMU49308600000000001",
    "SMU53310200000000001", "SMU53345800000000001", "SMU53483000000000001", "SMU55225400000000001",
    "SMU56162200000000001",
)
"""The declared metros among the 65 small metros whose CES BLS discontinued with the January 2008 data
(the metro release of 29 January 2008 says so). The metro releases table them again from the June 2009
release."""

_SMALL_GAP = (Month(2008, 1), Month(2009, 5))
ABSENT: dict[str, tuple[tuple[Month, Month], ...]] = {
    **dict.fromkeys(SMALL_METROS, (_SMALL_GAP,)),
    "SMU39417800000000001": (_SMALL_GAP, (Month(2015, 1), Month(2024, 12))),
    "SMU36288800000000001": ((Month(2015, 1), Month(2024, 12)),),
}
"""The inclusive month ranges in which BLS's releases did not table a metro that printed before and
printed again after: the small metros above, from January 2008 to May 2009; Sandusky, absent for the
same 17 months, with values from June 2009 to December 2014, and absent again from January 2015 to
December 2024, before values from January 2025; and Kiryas Joel-Poughkeepsie-Newburgh, which was not a
metro from 2015 to 2024. A metro that a release lacks in any other month, such as Sandusky in 2010,
stops the run, because BLS may have renamed it."""


def _absent(series_id: str, month: Month) -> bool:
    return any(first <= month <= last for first, last in ABSENT.get(series_id, ()))


def _declare() -> tuple[tuple[Series, ...], tuple[Series, ...]]:
    def series(prefix: str, state: str, area: str, adjustment: Adjustment, laus: Series) -> Series:
        return Series(f"{prefix}{state}{area}{'0' * 8}01", "bls_ces", laus.place, UNIT, 1, adjustment,
                      Cadence.MONTHLY, laus.population)

    states = tuple(series("SMS", s.place.id, "00000", Adjustment.SA, s) for s in bls_laus.STATES)
    metros = tuple(series("SMU", FILED_UNDER.get(m.series.place.id, m.series.id[5:7]), m.series.place.id,
                          Adjustment.NSA, m.series) for m in bls_laus.METROS)
    return states, metros


STATES, METROS = _declare()
SERIES = (*STATES, *METROS)
_STATE_BY_NAME = {s.place.name: s for s in STATES}
_METRO_BY_CBSA = {s.place.id: s for s in METROS}
_SERIES_BY_ID = {s.id: s for s in SERIES}


def schedule(now: datetime, get: Get) -> list[Release]:
    """The state releases on BLS's schedule page, each covering every state and metro. A metro's CES for
    month M belongs to the state release of M, because it first appears that day (#6 point 2)."""
    return _bls.schedule(get, "laus", "state", tuple(s.id for s in SERIES))


@dataclass(frozen=True)
class StateDay:
    """When a month's state release was out, and whether that release put the metros' CES online too."""

    at: datetime
    metros_online: bool


def _metros_online(body: bytes) -> bool:
    return bool(METRO_ONLINE.search(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", _bls.page_text(body)))))


def backfill(now: datetime, get: Get) -> list[Print]:
    days: dict[Month, StateDay] = {}
    states = bls_laus._released(_bls.archive(get, "laus"), now, get)
    prints = first_prints("state", states, get, days=days)
    metros = bls_laus._released(_bls.archive(get, "metro"), now, get)
    return prints + first_prints("metro", metros, get, days=days)


def fetch_latest(now: datetime, get: Get) -> list[Print]:
    """The first Prints in each release's newest archived pages and in the flat file.

    The archive pages give states and metros the months of the last `FETCH_RELEASES` releases, so a
    missed run fills itself from the agency's own release documents (#6 point 2). The flat file gives
    every Series its value for the latest month whose state release was out when the file was read: a
    state when that release is out, and a metro when that release put the metros' CES online, or else
    when the metro release is out. A month's release is out by the archive index, or else by the
    schedule page. A Series with no row for that month is never Void without a reason, because BLS
    may have moved it: the run stops and names it, unless `ABSENT` lists the month. Earlier months in
    the file are revisions. A row footnoted C is an agency correction: it goes to the run log as an
    errata candidate and never into the ledger, because errata are recorded by hand (#9). A flat file the run's gate
    reports as not republished (`_bls.FlatGate`) raises `_bls.NotRepublished`, and the run's Prints wait for it."""
    get = functools.cache(get)
    archived = {p: bls_laus._released(_bls.archive(get, p), now, get) for p in ("laus", "metro")}
    newest = {p: a[-FETCH_RELEASES:] for p, a in archived.items()}
    out = {p: _release_times(p, kind, series, archived[p], newest[p], now, get)
           for p, kind, series in (("laus", "state", STATES), ("metro", "metro", METROS))}
    page = _bls.fetch(get, _bls.CES_FLAT)
    rows = _read_flat(page, {s.id for s in SERIES})
    if not rows:
        raise ValueError(f"{page.url}: no rows for any declared Series")
    days: dict[Month, StateDay] = {}
    prints = first_prints("state", newest["laus"], get, printed={s.id for s in STATES}, flat=(page, rows), days=days)
    online = days[max(days)].metros_online
    days |= {m: StateDay(at, online) for m, at in out["laus"].items() if m not in days}
    prints += first_prints("metro", newest["metro"], get, printed={s.id for s in METROS}, flat=(page, rows), days=days)
    for series_id, observations in sorted(rows.items()):
        for o in observations:
            if "C" in o.footnotes.split(","):
                print(f"errata candidate: {series_id} {o.month}: BLS footnote C marks {o.value} as corrected "
                      f"in {page.url}", file=sys.stderr)
    return prints + _latest(page, rows, days, out["metro"])


def _release_times(program: str, kind: str, series: tuple[Series, ...], archived: list[_bls.Archived],
                   newest: list[_bls.Archived], now: datetime, get: Get) -> dict[Month, datetime]:
    """When each month's release of `program` was out at `now`: the schedule page for a month the index
    does not list yet, and the hour on each archived page for the rest."""
    released = {r.period: r.at for r in _bls.schedule(get, program, kind, tuple(s.id for s in series)) if r.at <= now}
    released |= {a.month: _bls.release_at(a.day) for a in archived[:-FETCH_RELEASES]}
    released |= {a.month: _bls.release_at(a.day, _bls.fetch(get, a.url).body) for a in newest}
    return released


Flat = tuple[Raw, dict[str, list[_bls.Observation]]]
"""A flat file's page and its rows by Series id."""


def _read_flat(page: Raw, wanted: set[str]) -> dict[str, list[_bls.Observation]]:
    """The monthly rows of the flat file for the wanted Series, read line by line because the file is
    too big to split whole. Annual averages (M13) are left out."""
    lines = io.BytesIO(page.body)
    if lines.readline().decode("ascii").split()[:3] != ["series_id", "year", "period"]:
        raise ValueError(f"{page.url}: not a BLS time.series data file")
    keys = {s.encode("ascii") for s in wanted}
    found: dict[str, list[_bls.Observation]] = {}
    for line in lines:
        if line[:20] not in keys:
            continue
        series_id, year, period, value, footnotes = (f.strip().decode("ascii") for f in line.rstrip(b"\r\n").split(b"\t"))
        if period != "M13":
            found.setdefault(series_id, []).append(_bls.Observation(Month(int(year), int(period[1:])), value, footnotes))
    return found


def _latest(page: Raw, rows: dict[str, list[_bls.Observation]], days: dict[Month, StateDay],
            metro_out: dict[Month, datetime]) -> list[Print]:
    """Each declared Series' Print for the flat file's latest month whose state release was out when the
    file was read. A later month in the file is ignored until its release is out. A metro is recorded
    once its CES is out: at the state release if that put the metros online, else at the metro release.
    A Series that has no row after that is never Void without a reason, so the run stops and names it."""
    ready = {m: d for m, d in days.items() if d.at <= page.fetched_at}
    months = {o.month for observations in rows.values() for o in observations if ready and o.month <= max(ready)}
    if not months:
        return []
    month = max(months)
    release = min(m for m in ready if m >= month)
    state = ready[release]
    metro_at = metro_out.get(release)
    metro_released = metro_at is not None and metro_at <= page.fetched_at
    release_id = _bls.release_id("state", release)
    prints, lost = [], []
    for s in SERIES:
        metro = s.adjustment is Adjustment.NSA
        at = (state.at if state.metros_online else metro_at) if metro else state.at
        if at is None or at > page.fetched_at:
            continue
        o = next((o for o in rows.get(s.id, ()) if o.month == month), None)
        if o is not None:
            prints.append(_print(s.id, month, o.value, o.footnotes, release_id, at, page))
        elif _absent(s.id, month):
            prints.append(Print(s.id, month, None, _bls.MISSING, release_id, at, page.evidence))
        elif metro_released or not metro:
            lost.append(s)
    if lost:
        names = ", ".join(f"{s.place.name}, {s.place.state} ({s.id})" for s in lost)
        raise ValueError(f"{page.url}: no row for {names} for {month}, whose release is out. BLS may have moved "
                         f"them. Extend bls_ces.ABSENT if BLS stopped publishing one")
    return prints


def first_prints(kind: str, releases: list[_bls.Archived], get: Get, printed: Iterable[str] = (),
                 flat: Flat | None = None, days: dict[Month, StateDay] | None = None) -> list[Print]:
    """The first Prints in a run of archived releases, oldest first. A release prints its own month
    and any month after the previous release's, such as September 2013, which BLS first printed in
    the October 2013 release, or October 2025, which the November 2025 release first printed. Earlier
    columns are revisions. A state pass fills `days` with each state release's day, and a metro pass reads
    it: a metro Print is first seen at the state release of its month if that release put the metros'
    CES online, else at the metro release.

    A Series that printed before, in an earlier release or in `printed`, and has no row in a release
    is never Void without a reason. BLS may have renamed its first principal city, so its value comes
    from `flat`, the flat file's rows, when they have it. It is Void `Missing` only for the months of
    `ABSENT`. Otherwise the run stops and names the rows that matched no declared Series, so that the
    operator can extend `bls_laus.RENAMED`."""
    rows_of = _state_rows if kind == "state" else _metro_rows
    prints, last, printed = [], None, set(printed)
    for release in releases:
        page = _bls.fetch(get, release.url)
        at = min(_bls.release_at(release.day, page.body), page.fetched_at)
        if kind == "state" and days is not None:
            days[release.month] = StateDay(at, _metros_online(page.body))
        elif days is not None and release.month in days and days[release.month].metros_online:
            at = min(at, days[release.month].at)
        release_id = _bls.release_id("state", release.month)
        (rows, unmatched), new = rows_of(page), set()
        for series_id, cells in rows:
            if cells[-1][0] != release.month:
                raise ValueError(f"{page.url}: its latest column is {cells[-1][0]}, not {release.month}")
            for month, text in cells:
                if month == release.month or (last is not None and month > last):
                    new.add(month)
                    prints.append(_print(series_id, month, text, "", release_id, at, page))
        shown = {series_id for series_id, _ in rows}
        lost = set()
        for series_id in sorted(printed - shown):
            for month in sorted(new):
                found = _unlisted(series_id, month, release_id, at, page, flat)
                if found is None:
                    lost.add(series_id)
                else:
                    prints.append(found)
        if lost:
            names = ", ".join(f"{_SERIES_BY_ID[s].place.name}, {_SERIES_BY_ID[s].place.state} ({s})" for s in sorted(lost))
            raise ValueError(f"{page.url}: no row for {names}, which printed before, and no flat file value takes its "
                             f"place. Rows that match no declared Series: {'; '.join(unmatched) or 'none'}. "
                             f"Extend bls_laus.RENAMED if BLS renamed one, or ABSENT if BLS stopped publishing it")
        printed |= shown
        last = release.month
    return prints


def _unlisted(series_id: str, month: Month, release_id: str, at: datetime, page: Raw, flat: Flat | None) -> Print | None:
    """The Print of a Series that a release has no row for, or None when nothing explains the gap."""
    if _absent(series_id, month):
        return Print(series_id, month, None, _bls.MISSING, release_id, at, page.evidence)
    if flat is not None:
        flat_page, rows = flat
        o = next((o for o in rows.get(series_id, ()) if o.month == month), None)
        if o is not None:
            return _print(series_id, month, o.value, o.footnotes, release_id, at, flat_page)
    return None


def _unavailable(text: str, page: Raw) -> str | None:
    """The Void reason for a footnote number such as `(1)` that the page's own notes explain as "Data
    not available", as the metro release of March 2010 does for Manhattan, KS."""
    n = re.fullmatch(r"\((\d)\)", text)
    if n and re.search(rf"^\s*{n[1]}\s+Data\s+not\s+available", _bls.page_text(page.body), re.I | re.M):
        return f"{text} (Data not available.)"
    return None


def _print(series_id: str, month: Month, text: str, footnotes: str, release: str, at: datetime, page: Raw) -> Print:
    void = _bls.void_reason(text, footnotes) or _unavailable(text, page)
    if void is None and not LEVEL.fullmatch(text):
        raise ValueError(f"{page.url}: {series_id} {month} reads {text!r}, not a level with 1 decimal")
    return Print(series_id, month, None if void else float(text.replace(",", "")), void, release, at, page.evidence)


Cells = list[tuple[Month, str]]


Rows = tuple[list[tuple[str, Cells]], list[str]]
"""A release's rows: (series id, the level columns), and the "name, state" of each row that matches no
declared Series."""


def _state_rows(page: Raw) -> Rows:
    """(series id, the four columns of total nonfarm) for each state."""
    found: dict[str, Cells] = {}
    table = _bls.Table.read(page.body, caption=_bls.CES_STATE_TABLE)
    if table is not None:
        for row in table.rows:
            if row and "sub0" in row[0].cls and row[0].text in _STATE_BY_NAME:
                found.setdefault(_STATE_BY_NAME[row[0].text].id, _levels(table.labelled(row), "Total", page))
    else:
        text = _text_table(page.body, _bls.CES_STATE_TABLE)
        if text is None:
            raise ValueError(f"{page.url}: no seasonally adjusted state payroll table, neither HTML nor preformatted")
        for row in text.rows:
            if row.name in _STATE_BY_NAME:
                if _STATE_BY_NAME[row.name].id in found:
                    break
                found[_STATE_BY_NAME[row.name].id] = list(zip(text.columns, row.values))
    if len(found) != len(STATES):
        raise ValueError(f"{page.url}: the state table has {len(found)} of the {len(STATES)} states")
    return list(found.items()), []


def _metro_rows(page: Raw) -> Rows:
    rows: list[tuple[str, str, Cells]] = []
    table = _bls.Table.read(page.body, caption=_bls.CES_METRO_TABLE)
    if table is not None:
        state = None
        for row in table.rows:
            if row and "sub0" in row[0].cls:
                state = row[0].text
            elif row and "sub1" in row[0].cls and state:
                rows.append((state, row[0].text, _levels(table.labelled(row), "", page)))
    else:
        text = _text_table(page.body, _bls.CES_METRO_TABLE)
        if text is None:
            raise ValueError(f"{page.url}: no metro payroll table, neither HTML nor preformatted")
        top = min(row.indent for row in text.rows)
        state = None
        for row in text.rows:
            if row.indent == top:
                state = row.name
            elif state:
                rows.append((state, row.name, list(zip(text.columns, row.values))))
    found, seen, unmatched = [], {}, []
    for state, name, cells in rows:
        metro = bls_laus.match_metro(state, name)
        if metro is None:
            unmatched.append(f"{name}, {state}")
            continue
        series = _METRO_BY_CBSA.get(metro.series.place.id)
        if series is None:
            unmatched.append(f"{name}, {state}")
            continue
        if series.id in seen:
            raise ValueError(f"{page.url}: {seen[series.id]!r} and {name!r} both match {series.id}")
        seen[series.id] = name
        found.append((series.id, cells))
    if not found:
        raise ValueError(f"{page.url}: the metro table matches no declared metro")
    return found, unmatched


def _levels(cells: list[tuple[str, _bls.Cell]], group: str, page: Raw) -> Cells:
    """The columns whose header is a month, such as 'Total Sept.2025' for the group 'Total' or
    'November 2025' for none, and not a change between two of them."""
    pattern = re.compile(rf"{group}\s*[A-Za-z]+\.?\s*\d{{4}}")
    levels = [(_bls.month_of(label), c.text) for label, c in cells if pattern.fullmatch(label.strip())]
    if not levels or any(m is None for m, _ in levels):
        raise ValueError(f"{page.url}: expected dated payroll columns, found {levels}")
    return levels


MONTH_NAME = re.compile(r"\b(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)[a-z]*\.?")
TABLE_TITLE = re.compile(r"\s*Table\s+\d+\.")
CELL = re.compile(r"[cr]?(?:-|\(D\)|N|\(\d\)|-?[\d,]*\.?\d+)")
"""A cell of a preformatted table: a number, a dash, `(D)`, `N`, or a footnote number in parentheses. A
leading `c` marks a value BLS corrected after its release, and a leading `r` one it revised."""


@dataclass(frozen=True)
class TextTable:
    columns: tuple[Month, ...]
    rows: tuple[_bls.TextRow, ...]


def _text_table(body: bytes, title: str, take: int = 4) -> TextTable | None:
    """The first `take` value columns of the table in the <PRE> block whose title matches `title`, as
    BLS printed its releases until 2011. A table's value columns are the four months, then in the
    release's metro table the change in number and percent, and in its state table other industries. The
    table ends at the next title, where its continuation or the next table starts."""
    for block in re.findall(r"<PRE>(.*?)</PRE>", _bls.page_text(body), re.S | re.I):
        if re.search(title, block):
            break
    else:
        return None
    lines = block.splitlines()
    years_at = next((i for i, line in enumerate(lines) if re.fullmatch(r"(\s+\d{4}p?)+(\s+Number\s+Percent)?\s*", line)), None)
    if years_at is None:
        raise ValueError("the preformatted table has no line of column years")
    years = list(re.finditer(r"(\d{4})p?", lines[years_at]))[:take]
    first = next((i for i, line in enumerate(lines) if "thousands" in line), 0)
    months = [(m.start(), m.end(), m[0]) for line in lines[first:years_at] for m in MONTH_NAME.finditer(line)
              if m.end() <= years[-1].end() + 8]
    columns = tuple(_bls.month_of(f"{min(months, key=lambda m: abs((m[0] + m[1]) / 2 - (y.start() + y.end()) / 2))[2]} {y[1]}")
                    for y in years)
    width = len(re.findall(r"\d{4}p?|Number|Percent", lines[years_at]))
    rows: list[_bls.TextRow] = []
    wrapped: tuple[int, str] | None = None
    for line in lines[years_at + 1:]:
        if rows and TABLE_TITLE.match(line):
            break
        indent = len(line) - len(line.lstrip())
        parts = re.sub(r"(\.{2,})(?=\S)", r"\1 ", line).rsplit(None, width)
        values = parts[1:]
        if len(values) == width and all(CELL.fullmatch(v) for v in values) and re.search(r"[A-Za-z]", parts[0]):
            name = f"{wrapped[1]} {parts[0].strip()}" if wrapped else parts[0].strip()
            rows.append(_bls.TextRow(wrapped[0] if wrapped else indent, re.sub(r"[\s.]*(\(\d+\)|\d+)?[\s.]*$", "", name),
                                     tuple(re.sub(r"^[cr]", "", v) for v in values[:take])))
            wrapped = None
        elif rows and line.strip() and not line.strip().isupper() and not re.search(r"\d", line) and indent <= 8:
            wrapped = (wrapped[0], f"{wrapped[1]} {line.strip()}") if wrapped else (indent, line.strip())
        elif line.strip():
            wrapped = None
    return TextTable(columns, tuple(rows))
