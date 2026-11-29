"""The BLS client every BLS source shares: flat files, API v1, schedules and archived news releases.

Every request carries the contact-email User-Agent from game.raw (#24 item 26), because BLS blocks
robots that leave no way to contact their owner (https://www.bls.gov/bls/pss.htm). A Release is one
BLS publication for one reference month (#24 item 7): `bls-state-2026-10` is the State Employment
and Unemployment release for October 2026, which carries state LAUS, state CES and metro CES, and
`bls-metro-2026-10` is the Metropolitan Area release, which carries metro and county LAUS.

Run `python3 -m game.sources._bls check <series_id>...` to compare up to 25 Series' latest API v1
values with the ledger, in one API query.
"""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
import urllib.error
import urllib.request
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from html.parser import HTMLParser
from http.client import HTTPException
from pathlib import Path

from ..clock import ET
from ..common import instant_exact
from ..model import Month, Release
from ..raw import Get, Raw, user_agent

FLAT_URL = "https://download.bls.gov/pub/time.series/{}/{}"
ARCHIVE_URL = "https://www.bls.gov/news.release/archives/"
INDEX_URL = "https://www.bls.gov/bls/news-release/{}.htm"
SCHEDULE_URL = "https://www.bls.gov/schedule/news_release/{}.htm"
API_URL = "https://api.bls.gov/publicAPI/v1/timeseries/data/"
CES_FLAT = FLAT_URL.format("sm", "sm.data.0.Current")
CES_STATE_TABLE = r"(?i)Employees\s+on\s+nonfarm\s+payrolls\s+by\s+state\s+and\s+selected\s+industry\s+sector,\s+seasonally\s+adjusted"
CES_METRO_TABLE = r"(?i)Employees\s+on\s+nonfarm\s+payrolls\s+by\s+state\s+and\s+metropolitan\s+area"
RELEASE_TIME = time(10)
API_SERIES_PER_QUERY = 25
API_QUERIES_PER_DAY = 25
API_COUNTER = Path(__file__).resolve().parents[2] / "data" / "raw" / "game" / "bls_api_queries.json"
UA_RULE = ("BLS blocks robots whose User-Agent gives no way to contact their owner "
           "(https://www.bls.gov/bls/pss.htm, #24 item 26)")
BLOCKED = "A 403 to a User-Agent that does give a contact means BLS blocks this host or network"

MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
LAPSE = "X (Data unavailable due to the 2025 lapse in appropriations.)"
VOIDS = {"-": "- (Data unavailable.)", "N": "N (Not available.)",
         "(D)": "(D) (Not shown to avoid disclosure of confidential information.)"}
MISSING = "Missing (the release has no value for this Series.)"


class APIBudget(Exception):
    pass


def release_id(kind: str, month: Month) -> str:
    return f"bls-{kind}-{month}"


RELEASE_LINE = re.compile(r"For\s+release:?\s+(\d{1,2}):(\d\d)\s*([ap])\.?m\.?", re.I)


def release_at(day: date, body: bytes = b"") -> datetime:
    """When BLS released the archived page `body` on `day`: the clock of its "For release 3:00 p.m.
    (EDT) Thursday, July 18, 2013" line, which a page of 18 July 2013 gives because BLS moved that
    release up by a day after posting state tables early. A page without the line, or no page,
    gives 10:00 ET, the hour of every other release."""
    line = RELEASE_LINE.search(re.sub(r"<[^>]+>", " ", page_text(body)))
    clock = time(int(line[1]) % 12 + (12 if line[3].lower() == "p" else 0), int(line[2])) if line else RELEASE_TIME
    return datetime.combine(day, clock, tzinfo=ET).astimezone(UTC)


def fetch(get: Get, url: str) -> Raw:
    """get(url), with BLS's 403 reported as the User-Agent rule it enforces."""
    try:
        return get(url)
    except urllib.error.HTTPError as exc:
        if exc.code == 403:
            raise PermissionError(f"BLS answered 403 Forbidden for {url}. {UA_RULE}. "
                                  f"This run sent User-Agent: {user_agent()}. {BLOCKED}.") from exc
        raise


FLAT_PREFIX = FLAT_URL.split("{}", 1)[0]
REPUBLISH_SLACK = timedelta(hours=24)


class NotRepublished(Exception):
    """A flat file with nothing new to download: BLS has not republished it for the Release that is due, or an earlier
    run already downloaded this very version."""

    def __init__(self, url: str, last_modified: datetime) -> None:
        self.name, self.last_modified = url.rsplit("/", 1)[-1], last_modified
        super().__init__(f"waiting: {self.name} not republished since {instant_exact(last_modified)}")


class FlatGate:
    """A getter that asks for a BLS flat file's Last-Modified with a HEAD before it downloads the file with a GET.

    sm.data.0.Current is 335 MB and the LAUS files add 51 MB, and download.bls.gov ignores If-Modified-Since and
    If-None-Match, so a conditional GET would send the whole file again. A flat file raises NotRepublished, and is not
    downloaded, when its Last-Modified
      - is before `not_before`, the earliest due Release less 24 hours, because BLS has not published it since that
        Release (the 24 hours cover a file stamped a little before its Release); or
      - is the one `state` holds for it, because an earlier run downloaded that very version and its Print was still
        absent, and a Print absent from a file does not appear in it later.
    A HEAD that fails, or answers with no Last-Modified, falls back to the GET, which is safe. Every other URL goes to
    `inner` untouched, and so does every URL when `inner` has no `head`, as an offline getter has none.

    `state` maps a flat file's name to the Last-Modified text of the version that was downloaded. `fetched` collects
    the versions this run downloaded, for the caller to keep once the source finished, and `waiting` the files it
    skipped, for the caller to report. The version kept is the GET reply's own Last-Modified, not the HEAD's: two
    replies can come from edges that hold different versions, and keeping the HEAD's would mark a version as read that
    this run never downloaded, so a Print it holds would wait for the next republication."""

    def __init__(self, inner: Get, state: Mapping[str, str], not_before: datetime, prefix: str = FLAT_PREFIX) -> None:
        self.inner, self.state, self.not_before, self.prefix = inner, state, not_before, prefix
        self.fetched: dict[str, str] = {}
        self.waiting: dict[str, NotRepublished] = {}

    def __call__(self, url: str) -> Raw:
        head = getattr(self.inner, "head", None)
        if head is None or not url.startswith(self.prefix):
            return self.inner(url)
        name = url.rsplit("/", 1)[-1]
        try:
            modified = head(url)
        except (OSError, HTTPException, ValueError) as exc:
            print(f"HEAD {url}: {exc}; downloading the file instead", file=sys.stderr)
            modified = None
        if modified is not None:
            stamp = instant_exact(modified)
            if modified < self.not_before or self.state.get(name) == stamp:
                self.waiting[name] = NotRepublished(url, modified)
                raise self.waiting[name]
        page = self.inner(url)
        if page.last_modified is not None:
            self.fetched[name] = instant_exact(page.last_modified)
        return page


def page_text(body: bytes) -> str:
    """A page's text. BLS's pages are UTF-8, but some also hold Windows-1252 bytes, such as 0x96 for
    the en dash in "Sacramento–Arden-Arcade–Roseville" in 2012."""
    text = body.decode("utf-8", errors="surrogateescape")
    return re.sub("[\udc80-\udcff]", lambda m: bytes([ord(m[0]) - 0xDC00]).decode("cp1252", errors="replace"), text)


def month_of(text: str) -> Month | None:
    """The month in a label such as 'Sept.2025(p)', 'August 2026(p)' or 'May 2012p'."""
    m = re.search(r"\b([A-Za-z]{3})[a-z]*\.?\s*(\d{4})", text)
    if not m or m[1].lower() not in MONTHS:
        return None
    return Month(int(m[2]), MONTHS.index(m[1].lower()) + 1)


def void_reason(text: str, footnotes: str = "", lapse: bool = False) -> str | None:
    """The Void reason for a cell (#6 point 4), or None when it holds a value. Footnote X, and a dash
    in a table whose notes put it down to the 2025 lapse in appropriations, are the same Void."""
    if "X" in footnotes.split(",") or (text == "-" and lapse):
        return LAPSE
    return VOIDS.get(text)


@dataclass(frozen=True)
class Archived:
    month: Month
    url: str
    day: date


def archive(get: Get, program: str) -> list[Archived]:
    """Every HTML release in BLS's archive index for `program` ('laus' or 'metro'), oldest first.
    A month BLS never published ('Not published because of …') has no link and is not listed."""
    page = fetch(get, INDEX_URL.format(program))
    found: dict[str, Archived] = {}
    for item in re.findall(r"<li>(.*?)</li>", page_text(page.body), re.S):
        link = re.search(rf'href="[^"]*/news\.release/archives/({program}_(\d\d)(\d\d)(\d{{4}})\.htm)"', item)
        label = month_of(html.unescape(re.sub(r"<[^>]+>", " ", item)))
        if link and label:
            day = date(int(link[4]), int(link[2]), int(link[3]))
            found[link[1]] = Archived(label, ARCHIVE_URL + link[1], day)
    if not found:
        raise ValueError(f"{page.url}: no archived {program} release links")
    return sorted(found.values(), key=lambda a: a.day)


def schedule(get: Get, program: str, kind: str, series: tuple[str, ...]) -> list[Release]:
    """The Releases on BLS's schedule page for `program`, one per reference month, each covering
    `series`."""
    page = fetch(get, SCHEDULE_URL.format(program))
    table = Table.read(page.body, class_name="release-list")
    releases = []
    for row in table.rows if table else []:
        texts = [c.text for c in row]
        month = month_of(texts[0]) if len(texts) == 3 else None
        if month is None:
            continue
        day = re.fullmatch(r"([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})", texts[1])
        clock = re.fullmatch(r"(\d{1,2}):(\d\d)\s*([AP])M", texts[2])
        if not day or not clock or day[1].lower() not in MONTHS:
            raise ValueError(f"{page.url}: cannot read the release row {texts}")
        hour = int(clock[1]) % 12 + (12 if clock[3] == "P" else 0)
        at = datetime(int(day[3]), MONTHS.index(day[1].lower()) + 1, int(day[2]), hour, int(clock[2]), tzinfo=ET)
        releases.append(Release(release_id(kind, month), at.astimezone(UTC), month, series))
    if not releases:
        raise ValueError(f"{page.url}: no release schedule table")
    return releases


@dataclass(frozen=True)
class Observation:
    month: Month
    value: str
    footnotes: str


def read_flat(page: Raw, wanted: set[str]) -> dict[str, list[Observation]]:
    """The monthly rows of a time.series flat file for the wanted series ids. Annual averages (M13)
    are left out."""
    lines = page.body.decode("ascii").splitlines()
    if not lines or lines[0].split()[:3] != ["series_id", "year", "period"]:
        raise ValueError(f"{page.url}: not a BLS time.series data file")
    found: dict[str, list[Observation]] = {}
    for line in lines[1:]:
        series_id, year, period, value, footnotes = (f.strip() for f in line.split("\t"))
        if series_id in wanted and period != "M13":
            found.setdefault(series_id, []).append(Observation(Month(int(year), int(period[1:])), value, footnotes))
    return found


@dataclass
class Cell:
    text: str = ""
    cls: str = ""
    span: int = 1
    down: int = 1


@dataclass
class Table:
    """One HTML table: its caption, class names, header rows (its `thead`), body rows and all its
    text. A cell's text leaves out its footnote markers, BLS's `span.footnoteRefs`, and `cls` is the
    class of the paragraph inside it (BLS marks a state 'sub0' and an area 'sub1')."""

    caption: str = ""
    classes: tuple[str, ...] = ()
    head: list[list[Cell]] = field(default_factory=list)
    rows: list[list[Cell]] = field(default_factory=list)
    text: str = ""

    @staticmethod
    def read(body: bytes, *, caption: str | None = None, class_name: str | None = None) -> Table | None:
        """The first table whose caption matches the regex `caption`, or whose class is `class_name`."""
        parser = _Tables()
        parser.feed(page_text(body))
        parser.close()
        for t in parser.tables:
            if (caption and re.search(caption, t.caption)) or (class_name and class_name in t.classes):
                return t
        return None

    def labelled(self, row: list[Cell]) -> list[tuple[str, Cell]]:
        """The cells after a body row's stub, each with the texts of the header cells above its
        column, top to bottom. Older releases name no `headers` ids, so this lays out the header
        rows' colspans and rowspans."""
        above: dict[tuple[int, int], str] = {}
        for r, head_row in enumerate(self.head):
            c = 0
            for cell in head_row:
                while (r, c) in above:
                    c += 1
                for dr in range(cell.down):
                    for dc in range(cell.span):
                        above[r + dr, c + dc] = cell.text
                c += cell.span
        out, c = [], row[0].span
        for cell in row[1:]:
            out.append((" ".join(above.get((r, c), "") for r in range(len(self.head))), cell))
            c += cell.span
        return out


@dataclass
class _Open:
    table: Table
    in_head: bool = False
    in_caption: bool = False
    cell: Cell | None = None


class _Tables(HTMLParser):
    """Every table in a page, in document order. A table nested in another, as BLS nests its
    schedule in the page layout, collects its own rows and text."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tables: list[Table] = []
        self._open: list[_Open] = []
        self._spans: list[bool] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k: v or "" for k, v in attrs}
        if tag == "table":
            self.tables.append(Table(classes=tuple(a.get("class", "").split())))
            self._open.append(_Open(self.tables[-1]))
            return
        if not self._open:
            return
        o = self._open[-1]
        rows = o.table.head if o.in_head else o.table.rows
        if tag == "thead":
            o.in_head = True
        elif tag == "caption":
            o.in_caption = True
        elif tag == "tr":
            rows.append([])
        elif tag in ("td", "th") and rows:
            o.cell = Cell(span=_count(a.get("colspan")), down=_count(a.get("rowspan")))
            rows[-1].append(o.cell)
        elif tag == "p" and o.cell is not None:
            o.cell.cls = a.get("class", "")
        elif tag == "span":
            self._spans.append("footnoteRefs" in a.get("class", "").split())

    def handle_endtag(self, tag: str) -> None:
        if not self._open:
            return
        o = self._open[-1]
        if tag == "table":
            self._open.pop()
        elif tag == "thead":
            o.in_head = False
        elif tag == "caption":
            o.in_caption = False
            o.table.caption = " ".join(o.table.caption.split())
        elif tag == "span" and self._spans:
            self._spans.pop()
        elif tag in ("td", "th") and o.cell is not None:
            o.cell.text = " ".join(o.cell.text.split())
            o.cell = None

    def handle_data(self, data: str) -> None:
        if not self._open:
            return
        o = self._open[-1]
        o.table.text += data
        if o.in_caption:
            o.table.caption += f" {data}"
        elif o.cell is not None and not any(self._spans):
            o.cell.text += data


def _count(text: str | None) -> int:
    return int(text) if text and text.isdigit() else 1


@dataclass(frozen=True)
class TextRow:
    """One line of a preformatted release table: its indent (0 for a state), name and numbers."""

    indent: int
    name: str
    values: tuple[str, ...]


@dataclass(frozen=True)
class TextTable:
    columns: tuple[Month, ...]
    rows: tuple[TextRow, ...]


def text_table(body: bytes, title: str) -> TextTable | None:
    """The table in the <PRE> block whose title matches `title`, as BLS printed its releases until
    early 2016. Its column months come from the header's month and year lines; a long name wrapped
    onto two lines is joined."""
    text = page_text(body)
    for block in re.findall(r"<PRE>(.*?)</PRE>", text, re.S | re.I):
        if re.search(title, block):
            return _text_table(block)
    return None


NUMBER = r"c?(?:-|\(D\)|N|-?[\d,]+(?:\.\d+)?)"
"""A cell of a preformatted table. A leading `c` marks a value BLS corrected after its release."""


def _text_table(block: str) -> TextTable:
    lines = block.splitlines()
    years_at = next((i for i, line in enumerate(lines) if re.fullmatch(r"(\s+\d{4}p?)+\s*", line)), None)
    if years_at is None:
        raise ValueError("the preformatted table has no line of column years")
    month_line = next(line for line in reversed(lines[:years_at]) if re.search(r"[A-Za-z]{3}", line))
    months = [(m.start(), m.end(), m[0]) for m in re.finditer(r"[A-Z][a-z]+\.?", month_line)]
    columns = []
    for y in re.finditer(r"(\d{4})p?", lines[years_at]):
        centre = (y.start() + y.end()) / 2
        name = min(months, key=lambda m: abs((m[0] + m[1]) / 2 - centre))[2]
        columns.append(month_of(f"{name} {y[1]}"))
    rows: list[TextRow] = []
    wrapped: tuple[int, str] | None = None
    for line in lines[years_at + 1:]:
        indent = len(line) - len(line.lstrip())
        parts = re.sub(r"(\.{2,})(?=\S)", r"\1 ", line).rsplit(None, len(columns))
        values = parts[1:]
        if len(values) == len(columns) and all(re.fullmatch(NUMBER, v) for v in values) and re.search(r"[A-Za-z]", parts[0]):
            name = f"{wrapped[1]} {parts[0].strip()}" if wrapped else parts[0].strip()
            rows.append(TextRow(wrapped[0] if wrapped else indent, re.sub(r"[\s.]*(\(\d+\)|\d+)?[\s.]*$", "", name),
                                tuple(v.removeprefix("c") for v in values)))
            wrapped = None
        elif rows and line.strip() and not re.search(r"\d", line) and 0 < indent <= 8:
            wrapped = (wrapped[0], f"{wrapped[1]} {line.strip()}") if wrapped else (indent, line.strip())
        elif line.strip():
            wrapped = None
    return TextTable(tuple(columns), tuple(rows))


@dataclass
class APICounter:
    """The API v1 queries spent today (ET), kept in a file so separate runs share the 25-a-day budget."""

    path: Path = API_COUNTER

    def spend(self, now: datetime) -> int:
        today = now.astimezone(ET).date().isoformat()
        spent = json.loads(self.path.read_text(encoding="utf-8")) if self.path.exists() else {}
        used = spent.get("queries", 0) if spent.get("day") == today else 0
        if used >= API_QUERIES_PER_DAY:
            raise APIBudget(f"BLS API v1 allows {API_QUERIES_PER_DAY} queries a day, and {used} were spent on "
                            f"{today} ET; refusing query {used + 1}")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps({"day": today, "queries": used + 1}) + "\n", encoding="utf-8")
        return used + 1


def api_latest(series_ids: list[str], now: datetime, counter: APICounter, post=None) -> dict[str, Observation]:
    """The latest observation of each series in one API v1 query, which takes at most 25 series."""
    if not 1 <= len(series_ids) <= API_SERIES_PER_QUERY:
        raise ValueError(f"an API v1 query takes 1 to {API_SERIES_PER_QUERY} series, not {len(series_ids)}")
    counter.spend(now)
    reply = (post or _post)(API_URL, {"seriesid": series_ids})
    if reply.get("status") != "REQUEST_SUCCEEDED":
        raise ValueError(f"BLS API v1 answered {reply.get('status')}: {reply.get('message')}")
    found = {}
    for s in reply["Results"]["series"]:
        monthly = [d for d in s["data"] if re.fullmatch(r"M(0[1-9]|1[0-2])", d["period"])]
        if monthly:
            d = max(monthly, key=lambda d: (d["year"], d["period"]))
            codes = ",".join(f["code"] for f in d.get("footnotes", []) if f.get("code"))
            found[s["seriesID"]] = Observation(Month(int(d["year"]), int(d["period"][1:])), d["value"], codes)
    return found


def _post(url: str, payload: dict) -> dict:
    request = urllib.request.Request(url, data=json.dumps(payload).encode(), method="POST",
                                     headers={"User-Agent": user_agent(), "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read())


def check(argv: list[str] | None = None) -> int:
    from ..ledger import LEDGER_DIR, Ledger, path_for

    parser = argparse.ArgumentParser(prog="python3 -m game.sources._bls check",
                                     description="Compare Series' latest API v1 values with the ledger.")
    parser.add_argument("series_ids", nargs="+")
    parser.add_argument("--ledger", type=Path, default=LEDGER_DIR)
    args = parser.parse_args(argv)
    now = datetime.now(UTC)
    counter = APICounter()
    try:
        latest = api_latest(args.series_ids, now, counter)
    except (APIBudget, ValueError, OSError) as exc:
        sys.exit(f"api check: {exc}")
    matches = 0
    for sid in args.series_ids:
        path = path_for(args.ledger, sid)
        held = Ledger.load(path).current(latest[sid].month) if sid in latest and path.exists() else None
        api = latest.get(sid)
        if api is None:
            print(f"{sid}: API has no data for it")
            continue
        api_text = f"{api.month} {api.value}" + (f" ({api.footnotes})" if api.footnotes else "")
        if held is None:
            print(f"{sid}: API {api_text}, ledger has no Print for it")
            continue
        ledger_value = "Void" if held.value is None else f"{held.value:.1f}"
        same = api.value == ledger_value or (held.value is None and void_reason(api.value, api.footnotes))
        matches += bool(same)
        print(f"{sid}: API {api_text}, ledger {held.period} {ledger_value}: {'match' if same else 'DIFFERS'}")
    used = json.loads(counter.path.read_text(encoding="utf-8"))["queries"]
    print(f"{matches} of {len(args.series_ids)} match; 1 API query, {used} of {API_QUERIES_PER_DAY} used today (ET)")
    return 0 if matches == len(args.series_ids) else 1


if __name__ == "__main__":
    if sys.argv[1:2] != ["check"]:
        sys.exit("usage: python3 -m game.sources._bls check <series_id>... [--ledger DIR]")
    sys.exit(check(sys.argv[2:]))
