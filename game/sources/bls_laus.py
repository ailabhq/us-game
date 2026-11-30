"""BLS Local Area Unemployment Statistics: the unemployment rate of states, metros and counties.

States are seasonally adjusted (`LASST…`), metros and counties are not (`LAUMT…`, `LAUCN…`), per
#24 item 5. Rates are percent with 1 decimal. The Series are the 50 states and DC, the metropolitan
statistical areas and the counties: the places on usaciv's map with their population from web/data
(#24 item 8), plus Alaska, Hawaii and their metros and counties, which the map does not draw and
which carry population 0. Puerto Rico is not in the catalog.

First Prints of states and metros come from BLS's archived news releases from January 2008 (#16):
the state release's seasonally adjusted state table and the metro release's metro table. A month's
first Print is its value in the first release that shows it, normally its own release. Counties
have no archived first Prints, and nothing reads ALFRED (#23), so a county's Prints are snapshots
that `fetch` takes from the flat files from launch on.
"""

from __future__ import annotations

import functools
import json
import re
import sys
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path

from . import _bls
from ..model import Adjustment, Cadence, Month, Place, Print, Release, Series
from ..raw import Get, Raw

NAME = "BLS local unemployment"
LABEL = "Unemployment rate"
STATES_FILE = "la.data.3.AllStatesS"
STATE_TITLE = (r"Table \d\.\s+Civilian\s+labor\s+force\s+and\s+unemployment\s+by\s+state(?:\s+and\s+selected\s+area)?,"
               r"\s+seasonally\s+adjusted")
METRO_TITLE = r"Table 1\.\s+Civilian\s+labor\s+force\s+and\s+unemployment\s+by\s+state\s+and\s+metropolitan\s+area"
RATE = re.compile(r"\d{1,2}\.\d")
WEB_DATA = Path(__file__).resolve().parents[2] / "web" / "data"
FETCH_RELEASES = 3
"""How many of each program's newest archived releases `fetch` reads, so a run fills the months of
up to two releases that earlier runs missed."""

OFF_MAP_STATES = {"02": ("Alaska", "AK"), "15": ("Hawaii", "HI")}
OFF_MAP_METROS = (
    ("11260", "Anchorage", "AK"),
    ("21820", "Fairbanks-College", "AK"),
    ("27980", "Kahului-Wailuku", "HI"),
    ("46520", "Urban Honolulu", "HI"),
)
OFF_MAP_COUNTIES = (
    ("02013", "Aleutians East Borough"), ("02016", "Aleutians West Census Area"),
    ("02020", "Anchorage Municipality"), ("02050", "Bethel Census Area"), ("02060", "Bristol Bay Borough"),
    ("02063", "Chugach Census Area"), ("02066", "Copper River Census Area"), ("02068", "Denali Borough"),
    ("02070", "Dillingham Census Area"), ("02090", "Fairbanks North Star Borough"), ("02100", "Haines Borough"),
    ("02105", "Hoonah-Angoon Census Area"), ("02110", "Juneau City and Borough"),
    ("02122", "Kenai Peninsula Borough"), ("02130", "Ketchikan Gateway Borough"),
    ("02150", "Kodiak Island Borough"), ("02158", "Kusilvak Census Area"),
    ("02164", "Lake and Peninsula Borough"), ("02170", "Matanuska-Susitna Borough"),
    ("02180", "Nome Census Area"), ("02185", "North Slope Borough"), ("02188", "Northwest Arctic Borough"),
    ("02195", "Petersburg Borough"), ("02198", "Prince of Wales-Hyder Census Area"),
    ("02220", "Sitka City and Borough"), ("02230", "Skagway Municipality"),
    ("02240", "Southeast Fairbanks Census Area"), ("02275", "Wrangell City and Borough"),
    ("02282", "Yakutat City and Borough"), ("02290", "Yukon-Koyukuk Census Area"),
    ("15001", "Hawaii County"), ("15003", "Honolulu County"), ("15007", "Kauai County"), ("15009", "Maui County"),
)
FILED_UNDER = {"19340": "17", "48260": "39"}
"""BLS files a metro under the first state in its title, except these two, which it files under
Illinois and Ohio "for operational reasons" (note to table 1 of the January 2008 metro release)."""

RENAMED = {
    ("AZ", "prescott"): "39150",
    ("CA", "santa barbara"): "42200",
    ("DE", "salisbury"): "41540",
    ("FL", "bradenton"): "35840",
    ("FL", "fort walton beach"): "18880",
    ("FL", "sarasota"): "35840",
    ("FL", "the villages"): "48680",
    ("HI", "honolulu"): "46520",
    ("MD", "california"): "30500",
    ("NY", "poughkeepsie"): "28880",
    ("OH", "steubenville"): "48260",
}
"""An archived release's name for a metro that its current title does not match, keyed by (state the
release files it under, first city as printed), to the metro's CBSA code. The first principal city
changed, as Prescott, AZ became Prescott Valley-Prescott, or BLS filed the metro under another
state, as it filed Salisbury under Delaware from 2015 to 2024. Each old name has the same core county
as the metro today. A new delineation can add counties, as it can to a metro that kept its name
(#6 point 5)."""

ABSENT = {
    "LAUMT362888000000003": (Month(2015, 1), Month(2024, 12)),
    "LAUMT394178000000003": (Month(2015, 1), Month(2024, 12)),
}
"""The months BLS's releases did not table a metro that printed before and printed again after: Kiryas
Joel-Poughkeepsie-Newburgh and Sandusky were not metros from 2015 to 2024. A metro that a release
lacks in any other month stops the run, because BLS may have renamed it."""


@dataclass(frozen=True)
class Metro:
    series: Series
    first_city: str
    states: tuple[str, ...]


def _declare() -> tuple[tuple[Series, ...], tuple[Metro, ...], tuple[Series, ...]]:
    def series(prefix: str, area: str, adjustment: Adjustment, place: Place, population: float) -> Series:
        return Series(f"{prefix}{area}03", "bls_laus", place, "percent", 1, adjustment, Cadence.MONTHLY,
                      int(population))

    def load(name: str):
        return json.loads((WEB_DATA / name).read_text(encoding="utf-8"))

    states = {s["fips"]: (s["name"], s["abbr"], s["population"]) for s in load("states.json")}
    states |= {fips: (name, abbr, 0) for fips, (name, abbr) in OFF_MAP_STATES.items()}
    fips_of = {abbr: fips for fips, (_, abbr, _) in states.items()}
    state_series = tuple(
        series("LASST", f"{fips}00000000000", Adjustment.SA, Place("state", fips, name, abbr), pop)
        for fips, (name, abbr, pop) in sorted(states.items())
    )

    places = [(c["id"], c["name"], c["full"].split(",")[0], tuple(c["states"]), c["population"])
              for c in load("cities.json") if c["metro"]]
    places += [(cbsa, name, name, (abbr,), 0) for cbsa, name, abbr in OFF_MAP_METROS]
    metros = tuple(
        Metro(series("LAUMT", f"{FILED_UNDER.get(cbsa, fips_of[st[0]])}{cbsa}000000", Adjustment.NSA,
                     Place("metro", cbsa, name, st[0]), pop), _first_city(title), st)
        for cbsa, name, title, st, pop in sorted(places)
    )

    counties = load("counties.json")
    at = {c: i for i, c in enumerate(counties["columns"])}
    rows = [(r[at["geoid"]], r[at["name"]], r[at["state"]], r[at["population"]]) for r in counties["rows"]]
    rows += [(geoid, name, states[geoid[:2]][1], 0) for geoid, name in OFF_MAP_COUNTIES]
    county_series = tuple(
        series("LAUCN", f"{geoid}00000000", Adjustment.NSA, Place("county", geoid, name, abbr), pop)
        for geoid, name, abbr, pop in sorted(rows)
    )
    return state_series, metros, county_series


def _first_city(name: str) -> str:
    return re.split(r"[-/\u2013\u2014]+", name.replace("\u2019", "'"), maxsplit=1)[0].strip().lower()


STATES, METROS, COUNTIES = _declare()
SERIES = (*STATES, *(m.series for m in METROS), *COUNTIES)
_STATE_BY_NAME = {s.place.name: s for s in STATES}
_SERIES_BY_ID = {s.id: s for s in SERIES}
RELEASES = (
    ("laus", "state", tuple(s.id for s in STATES)),
    ("metro", "metro", (*(m.series.id for m in METROS), *(s.id for s in COUNTIES))),
)
"""BLS's two LAUS releases: the program name of its pages, the Release kind, and the Series it publishes."""


def unadjusted_file(year: int) -> str:
    """The flat file of every not seasonally adjusted LAUS series for the five years around `year`."""
    first = year - year % 5
    return f"la.data.0.CurrentU{first % 100:02d}-{(first + 4) % 100:02d}"


Flat = tuple[Raw, dict[str, list[_bls.Observation]]]
"""A flat file's page and its rows by Series id."""


def _released(archived: list[_bls.Archived], now: datetime, get: Get) -> list[_bls.Archived]:
    """The archived releases out by `now`. The index gives a release's day, so one from the last 24
    hours is checked against the hour on its own page."""
    out = []
    for a in archived:
        at = _bls.release_at(a.day)
        if at <= now < at + timedelta(hours=24):
            at = _bls.release_at(a.day, _bls.fetch(get, a.url).body)
        if at <= now:
            out.append(a)
    return out


def fetch_latest(now: datetime, get: Get) -> list[Print]:
    """The first Prints in each release's newest archived pages and in the flat files.

    The archive pages give states and metros the months of the last `FETCH_RELEASES` releases, so a
    missed run fills itself from the agency's own release documents (#6 point 2). The flat files give
    every Series its value for the latest month that BLS has released: the state file for states, the
    unadjusted file for metros and counties. A Series with no row for that month gets a Void Print,
    because the release went out without it (#6 point 4). Earlier months in a flat file are
    revisions, so a county month that no run caught stays unrecorded. A Print is first seen at its
    release, dated by the archive index or else the schedule page, or at the fetch time if that came
    first. A row footnoted C is an agency correction: it goes to the run log as an errata candidate
    and never into the ledger, because errata are recorded by hand (#9). A flat file the run's gate reports as not
    republished (`_bls.FlatGate`) leaves its program's Prints for a later run and does not stop the other program."""
    get = functools.cache(get)
    prints = []
    for program, kind, declared in RELEASES:
        archived = _released(_bls.archive(get, program), now, get)
        newest = archived[-FETCH_RELEASES:]
        released = {r.period: r.at for r in _bls.schedule(get, program, kind, declared) if r.at <= now}
        released |= {a.month: _bls.release_at(a.day) for a in archived[:-FETCH_RELEASES]}
        released |= {a.month: _bls.release_at(a.day, _bls.fetch(get, a.url).body) for a in newest}
        flat = STATES_FILE if kind == "state" else unadjusted_file(max(released).year)
        try:
            page = _bls.fetch(get, _bls.FLAT_URL.format("la", flat))
        except _bls.NotRepublished:
            continue  # this program's file has nothing new, and its Questions wait; the other program still runs
        rows = _bls.read_flat(page, set(declared))
        if not rows:
            raise ValueError(f"{page.url}: no rows for any declared Series")
        tabled = {s.id for s in STATES} if kind == "state" else {m.series.id for m in METROS}
        prints += first_prints(kind, newest, get, printed=tabled, flat=(page, rows))
        for series_id, observations in sorted(rows.items()):
            for o in observations:
                if "C" in o.footnotes.split(","):
                    print(f"errata candidate: {series_id} {o.month}: BLS footnote C marks {o.value} as corrected "
                          f"in {page.url}", file=sys.stderr)
        prints += _latest(kind, declared, page, rows, released)
    return prints


def _latest(kind: str, declared: tuple[str, ...], page: Raw, rows: dict[str, list[_bls.Observation]],
            released: dict[Month, datetime]) -> list[Print]:
    """Each declared Series' Print for the flat file's latest month whose release was out when the
    file was read. BLS posts a few model areas' next month to the not seasonally adjusted file in the
    week between its state release and its metro release, so a later month in the file is ignored
    until its release is out. Once it is, a Series with no row for it is Void."""
    ready = {m: at for m, at in released.items() if at <= page.fetched_at}
    months = {o.month for observations in rows.values() for o in observations if ready and o.month <= max(ready)}
    if not months:
        return []
    month = max(months)
    at = ready[min(m for m in ready if m >= month)]
    release = _bls.release_id(kind, month)
    prints = []
    for series_id in declared:
        o = next((o for o in rows.get(series_id, ()) if o.month == month), None)
        if o is None:
            prints.append(Print(series_id, month, None, _bls.MISSING, release, at, page.evidence))
        else:
            prints.append(_print(series_id, month, o.value, _bls.void_reason(o.value, o.footnotes), release, at, page))
    return prints


def backfill(now: datetime, get: Get) -> list[Print]:
    return [p for program, kind, _ in RELEASES
            for p in first_prints(kind, _released(_bls.archive(get, program), now, get), get)]


def first_prints(kind: str, releases: list[_bls.Archived], get: Get, printed: Iterable[str] = (),
                 flat: Flat | None = None) -> list[Print]:
    """The first Prints in a run of archived releases, oldest first. A release prints its own month
    and any month after the previous release's, such as September 2013, which BLS first printed in
    the October 2013 release, or October 2025, which the November 2025 release first showed as a
    dash. Earlier columns are revisions.

    A Series that printed before, in an earlier release or in `printed`, and has no row in a release
    is never Void without a reason. BLS may have renamed its first principal city, so its value comes
    from `flat`, the flat file's rows, when they have it. It is Void `Missing` only for the months of
    `ABSENT`. Otherwise the run stops and names the rows that matched no declared Series, so that
    the operator can extend `RENAMED`."""
    rows_of = _state_rows if kind == "state" else _metro_rows
    prints, last, printed = [], None, set(printed)
    for release in releases:
        page = _bls.fetch(get, release.url)
        at = min(_bls.release_at(release.day, page.body), page.fetched_at)
        release_id = _bls.release_id(kind, release.month)
        (rows, unmatched), new = rows_of(page), set()
        for series_id, cells, lapse in rows:
            if cells[-1][0] != release.month:
                raise ValueError(f"{page.url}: its latest column is {cells[-1][0]}, not {release.month}")
            for month, text in cells:
                if month == release.month or (last is not None and month > last):
                    new.add(month)
                    prints.append(_print(series_id, month, text, _bls.void_reason(text, lapse=lapse), release_id,
                                         at, page))
        shown = {series_id for series_id, _, _ in rows}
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
    if series_id in ABSENT and ABSENT[series_id][0] <= month <= ABSENT[series_id][1]:
        return Print(series_id, month, None, _bls.MISSING, release_id, at, page.evidence)
    if flat is not None:
        flat_page, rows = flat
        o = next((o for o in rows.get(series_id, ()) if o.month == month), None)
        if o is not None:
            return _print(series_id, month, o.value, _bls.void_reason(o.value, o.footnotes), release_id, at, flat_page)
    return None


def schedule(now: datetime, get: Get) -> list[Release]:
    return [r for program, kind, declared in RELEASES for r in _bls.schedule(get, program, kind, declared)]


def _print(series_id: str, month: Month, text: str, void: str | None, release: str, at: datetime,
           page: Raw) -> Print:
    if void is None and not RATE.fullmatch(text):
        raise ValueError(f"{page.url}: {series_id} {month} reads {text!r}, not a rate with 1 decimal")
    return Print(series_id, month, None if void else float(text), void, release, at, page.evidence)


Cells = list[tuple[Month, str]]


Rows = tuple[list[tuple[str, Cells, bool]], list[str]]
"""A release's rows: (series id, the rate columns, whether a dash means the 2025 lapse), and the
"name, state" of each row that matches no declared Series."""


def _state_rows(page: Raw) -> Rows:
    """(series id, the rate columns, whether a dash means the 2025 lapse) for each state."""
    found = []
    table = _bls.Table.read(page.body, caption=STATE_TITLE)
    if table is not None:
        lapse = "lapse in appropriations" in table.text
        for row in table.rows:
            if row and "sub0" in row[0].cls and row[0].text in _STATE_BY_NAME:
                found.append((_STATE_BY_NAME[row[0].text].id, _rates(table.labelled(row), page), lapse))
    else:
        text = _bls.text_table(page.body, STATE_TITLE)
        if text is None:
            raise ValueError(f"{page.url}: no seasonally adjusted state table, neither HTML nor preformatted")
        for row in text.rows:
            if row.indent == 0 and row.name in _STATE_BY_NAME:
                found.append((_STATE_BY_NAME[row.name].id, _text_rates(text, row), False))
    if len(found) != len(STATES):
        raise ValueError(f"{page.url}: the state table has {len(found)} of the {len(STATES)} states")
    return found, []


def _metro_rows(page: Raw) -> Rows:
    rows: list[tuple[str, str, Cells]] = []
    table = _bls.Table.read(page.body, caption=METRO_TITLE)
    if table is not None:
        lapse = "lapse in appropriations" in table.text
        state = None
        for row in table.rows:
            if row and "sub0" in row[0].cls:
                state = row[0].text
            elif row and "sub1" in row[0].cls and state:
                rows.append((state, row[0].text, _rates(table.labelled(row), page)))
    else:
        text = _bls.text_table(page.body, METRO_TITLE)
        if text is None:
            raise ValueError(f"{page.url}: no metro table, neither HTML nor preformatted")
        lapse = False
        state = None
        for row in text.rows:
            if row.indent == 0:
                state = row.name
            elif state:
                rows.append((state, row.name, _text_rates(text, row)))
    found, seen, unmatched = [], {}, []
    for state, name, cells in rows:
        metro = match_metro(state, name)
        if metro is None:
            unmatched.append(f"{name}, {state}")
            continue
        if metro.series.id in seen:
            raise ValueError(f"{page.url}: {seen[metro.series.id]!r} and {name!r} both match {metro.series.id}")
        seen[metro.series.id] = name
        found.append((metro.series.id, cells, lapse))
    if not found:
        raise ValueError(f"{page.url}: the metro table matches no declared metro")
    return found, unmatched


def match_metro(state_name: str, name: str) -> Metro | None:
    """The declared metro an archived row names: the one whose title starts with the row's first
    principal city and lists the row's state, so a metro keeps its history through renames."""
    state = _STATE_BY_NAME.get(state_name)
    if state is None:
        return None
    abbr = state.place.state
    renamed = RENAMED.get((abbr, _first_city(name)))
    hits = [m for m in METROS
            if (m.series.place.id == renamed if renamed else m.first_city == _first_city(name) and abbr in m.states)]
    if len(hits) > 1:
        raise ValueError(f"{name}, {abbr} matches {len(hits)} metros: {', '.join(m.series.id for m in hits)}")
    return hits[0] if hits else None


def _rates(cells: list[tuple[str, _bls.Cell]], page: Raw) -> Cells:
    rates = [(_bls.month_of(label), c.text) for label, c in cells if "Percent of labor force" in label]
    if not rates or any(m is None for m, _ in rates):
        raise ValueError(f"{page.url}: expected dated unemployment-rate columns, found {rates}")
    return rates


def _text_rates(table: _bls.TextTable, row: _bls.TextRow) -> Cells:
    """The last of a preformatted table's three column groups: labor force, unemployed, and the rate."""
    return list(zip(table.columns, row.values))[-(len(table.columns) // 3):]
