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

import json
import re
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from . import _bls
from ..model import Adjustment, Cadence, Month, Place, Print, Release, Series
from ..raw import Get, Raw

STATES_FILE = "la.data.3.AllStatesS"
STATE_TABLE = r"Table \d\.\s+Civilian labor force and unemployment by state and\s+selected area, seasonally adjusted"
METRO_TABLE = r"Table 1\.\s+Civilian labor force and unemployment by state and metropolitan area"
RATE = re.compile(r"\d{1,2}\.\d")
WEB_DATA = Path(__file__).resolve().parents[2] / "web" / "data"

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

RENAMED = {}
"""An archived release's name for a metro whose first principal city has since changed, keyed by
(state, first city as printed), to the metro's CBSA code."""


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
    return re.split(r"[-/]+", name.replace("\u2019", "'"), maxsplit=1)[0].strip().lower()


STATES, METROS, COUNTIES = _declare()
SERIES = (*STATES, *(m.series for m in METROS), *COUNTIES)
_STATE_BY_NAME = {s.place.name: s for s in STATES}


def unadjusted_file(year: int) -> str:
    """The flat file of every not seasonally adjusted LAUS series for the five years around `year`."""
    first = year - year % 5
    return f"la.data.0.CurrentU{first % 100:02d}-{(first + 4) % 100:02d}"


def fetch_latest(now: datetime, get: Get) -> list[Print]:
    """Each Series' latest month in the flat files, first seen at its release's time from the archive
    index, or at the fetch time when the index does not list that release yet. The state file carries
    the state release's months; the unadjusted file carries the metro and county months, which the
    metro release publishes. A row footnoted C is an agency correction: it goes to the run log as an
    errata candidate and never into the ledger, because errata are recorded by hand (#9)."""
    prints = []
    for program, kind, flat, declared in _releases(now):
        released = {a.month: _bls.release_at(a.day) for a in _bls.archive(get, program)}
        page = _bls.fetch(get, _bls.FLAT_URL.format("la", flat))
        rows = _bls.read_flat(page, set(declared))
        missing = sorted(set(declared) - set(rows))
        if missing:
            raise ValueError(f"{page.url}: no rows for {len(missing)} Series, such as {', '.join(missing[:3])}")
        for series_id, observations in sorted(rows.items()):
            for o in observations:
                if "C" in o.footnotes.split(","):
                    print(f"errata candidate: {series_id} {o.month}: BLS footnote C marks {o.value} as corrected "
                          f"in {page.url}", file=sys.stderr)
            o = max(observations, key=lambda o: o.month)
            at = min(released.get(o.month, page.fetched_at), page.fetched_at)
            prints.append(_print(series_id, o.month, o.value, _bls.void_reason(o.value, o.footnotes),
                                 _bls.release_id(kind, o.month), at, page))
    return prints


def backfill(now: datetime, get: Get) -> list[Print]:
    return [p for program, kind, _, _ in _releases(now) for p in first_prints(kind, _bls.archive(get, program), get)]


def first_prints(kind: str, releases: list[_bls.Archived], get: Get) -> list[Print]:
    """The first Prints in a run of archived releases, oldest first. A release prints its own month
    and any month after the previous release's, such as September 2013, which BLS first printed in
    the October 2013 release, or October 2025, which the November 2025 release first showed as a
    dash. Earlier columns are revisions."""
    rows = _state_rows if kind == "state" else _metro_rows
    prints, last = [], None
    for release in releases:
        page = _bls.fetch(get, release.url)
        at = min(_bls.release_at(release.day), page.fetched_at)
        for series_id, cells, lapse in rows(page):
            if cells[-1][0] != release.month:
                raise ValueError(f"{page.url}: its latest column is {cells[-1][0]}, not {release.month}")
            for month, text in cells:
                if month == release.month or (last is not None and month > last):
                    prints.append(_print(series_id, month, text, _bls.void_reason(text, lapse=lapse),
                                         _bls.release_id(kind, release.month), at, page))
        last = release.month
    return prints


def schedule(now: datetime, get: Get) -> list[Release]:
    return [r for program, kind, _, declared in _releases(now) for r in _bls.schedule(get, program, kind, declared)]


def _releases(now: datetime) -> tuple[tuple[str, str, str, tuple[str, ...]], ...]:
    """BLS's two LAUS releases: the program name of its pages, the Release kind, the flat file that
    carries its months, and the Series it publishes."""
    return (
        ("laus", "state", STATES_FILE, tuple(s.id for s in STATES)),
        ("metro", "metro", unadjusted_file(now.year), (*(m.series.id for m in METROS), *(s.id for s in COUNTIES))),
    )


def _print(series_id: str, month: Month, text: str, void: str | None, release: str, at: datetime,
           page: Raw) -> Print:
    if void is None and not RATE.fullmatch(text):
        raise ValueError(f"{page.url}: {series_id} {month} reads {text!r}, not a rate with 1 decimal")
    return Print(series_id, month, None if void else float(text), void, release, at, page.evidence)


Cells = list[tuple[Month, str]]


def _state_rows(page: Raw) -> list[tuple[str, Cells, bool]]:
    """(series id, the rate columns, whether a dash means the 2025 lapse) for each state."""
    found = []
    table = _bls.Table.read(page.body, "lau_srd_tb1")
    if table is not None:
        lapse = "lapse in appropriations" in table.text
        for row in table.rows:
            stub, cells = row.cells[0], row.cells[1:]
            if "sub0" in stub.cls and stub.text in _STATE_BY_NAME:
                found.append((_STATE_BY_NAME[stub.text].id, _rates(table, cells, page), lapse))
    else:
        text = _bls.text_table(page.body, STATE_TABLE)
        if text is None:
            raise ValueError(f"{page.url}: no state table (neither lau_srd_tb1 nor a seasonally adjusted text table 3)")
        for row in text.rows:
            if row.indent == 0 and row.name in _STATE_BY_NAME:
                found.append((_STATE_BY_NAME[row.name].id, list(zip(text.columns, row.values))[-4:], False))
    if len(found) != len(STATES):
        raise ValueError(f"{page.url}: the state table has {len(found)} of the {len(STATES)} states")
    return found


def _metro_rows(page: Raw) -> list[tuple[str, Cells, bool]]:
    rows: list[tuple[str, str, Cells]] = []
    table = _bls.Table.read(page.body, "lau_metro_m1")
    if table is not None:
        lapse = "lapse in appropriations" in table.text
        state = None
        for row in table.rows:
            stub, cells = row.cells[0], row.cells[1:]
            if "sub0" in stub.cls:
                state = stub.text
            elif "sub1" in stub.cls and state:
                rows.append((state, stub.text, _rates(table, cells, page)))
    else:
        text = _bls.text_table(page.body, METRO_TABLE)
        if text is None:
            raise ValueError(f"{page.url}: no metro table (neither lau_metro_m1 nor a text table 1)")
        lapse = False
        state = None
        for row in text.rows:
            if row.indent == 0:
                state = row.name
            elif state:
                rows.append((state, row.name, list(zip(text.columns, row.values))[-4:]))
    found, seen = [], {}
    for state, name, cells in rows:
        metro = match_metro(state, name)
        if metro is None:
            continue
        if metro.series.id in seen:
            raise ValueError(f"{page.url}: {seen[metro.series.id]!r} and {name!r} both match {metro.series.id}")
        seen[metro.series.id] = name
        found.append((metro.series.id, cells, lapse))
    if not found:
        raise ValueError(f"{page.url}: the metro table matches no declared metro")
    return found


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


def _rates(table: _bls.Table, cells: list[_bls.Cell], page: Raw) -> Cells:
    rates = [(_bls.month_of(table.labels(c)), c.text) for c in cells if "Percent of labor force" in table.labels(c)]
    if len(rates) != 4 or any(m is None for m, _ in rates):
        raise ValueError(f"{page.url}: expected 4 dated unemployment-rate columns, found {rates}")
    return rates
