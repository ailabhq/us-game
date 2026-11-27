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
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time
from html.parser import HTMLParser
from pathlib import Path

from ..clock import ET
from ..model import Month, Release
from ..raw import Get, Raw, user_agent

FLAT_URL = "https://download.bls.gov/pub/time.series/{}/{}"
ARCHIVE_URL = "https://www.bls.gov/news.release/archives/"
INDEX_URL = "https://www.bls.gov/bls/news-release/{}.htm"
SCHEDULE_URL = "https://www.bls.gov/schedule/news_release/{}.htm"
API_URL = "https://api.bls.gov/publicAPI/v1/timeseries/data/"
RELEASE_TIME = time(10)
API_SERIES_PER_QUERY = 25
API_QUERIES_PER_DAY = 25
API_COUNTER = Path(__file__).resolve().parents[2] / "data" / "raw" / "game" / "bls_api_queries.json"
UA_RULE = ("BLS blocks robots whose User-Agent gives no way to contact their owner "
           "(https://www.bls.gov/bls/pss.htm, #24 item 26)")

MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
LAPSE = "X (Data unavailable due to the 2025 lapse in appropriations.)"
VOIDS = {"-": "- (Data unavailable.)", "N": "N (Not available.)",
         "(D)": "(D) (Not shown to avoid disclosure of confidential information.)"}


class APIBudget(Exception):
    pass


def release_id(kind: str, month: Month) -> str:
    return f"bls-{kind}-{month}"


def release_at(day: date) -> datetime:
    return datetime.combine(day, RELEASE_TIME, tzinfo=ET).astimezone(UTC)


def fetch(get: Get, url: str) -> Raw:
    """get(url), with BLS's 403 reported as the User-Agent rule it enforces."""
    try:
        return get(url)
    except urllib.error.HTTPError as exc:
        if exc.code == 403:
            raise PermissionError(f"BLS answered 403 Forbidden for {url}. {UA_RULE}. "
                                  f"This run sent User-Agent: {user_agent()}") from exc
        raise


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
    for item in re.findall(r"<li>(.*?)</li>", page.body.decode("utf-8", errors="replace"), re.S):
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
        texts = [c.text for c in row.cells]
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
    headers: tuple[str, ...] = ()
    cls: str = ""


@dataclass
class Row:
    cells: list[Cell] = field(default_factory=list)


class Table(HTMLParser):
    """The rows of one HTML table, picked by id or class, with each cell's text, its `headers`
    ids and the class of the paragraph inside it (BLS marks a state 'sub0' and an area 'sub1').
    A cell's text leaves out its footnote markers, BLS's `span.footnoteRefs`."""

    def __init__(self, table_id: str | None, class_name: str | None) -> None:
        super().__init__(convert_charrefs=True)
        self.table_id, self.class_name = table_id, class_name
        self.rows: list[Row] = []
        self.header_text: dict[str, str] = {}
        self.text = ""
        self._depth = 0
        self._cell: Cell | None = None
        self._cell_id = ""
        self._spans: list[bool] = []

    @classmethod
    def read(cls, body: bytes, table_id: str | None = None, *, class_name: str | None = None) -> Table | None:
        table = cls(table_id, class_name)
        table.feed(body.decode("utf-8", errors="replace"))
        table.close()
        return table if table.rows else None

    def labels(self, cell: Cell) -> str:
        """The texts of the column headers a cell names; BLS ids them '<table>.h.<row>.<column>'."""
        return " ".join(self.header_text.get(h, "") for h in cell.headers if ".h." in h)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k: v or "" for k, v in attrs}
        if tag == "table":
            picked = a.get("id") == self.table_id if self.table_id else self.class_name in a.get("class", "").split()
            if self._depth or picked:
                self._depth += 1
            return
        if not self._depth:
            return
        if tag == "tr":
            self.rows.append(Row())
        elif tag in ("td", "th") and self.rows:
            self._cell = Cell(headers=tuple(a.get("headers", "").split()))
            self._cell_id = a.get("id", "")
            self.rows[-1].cells.append(self._cell)
        elif tag == "p" and self._cell is not None:
            self._cell.cls = a.get("class", "")
        elif tag == "span":
            self._spans.append("footnoteRefs" in a.get("class", "").split())

    def handle_endtag(self, tag: str) -> None:
        if not self._depth:
            return
        if tag == "table":
            self._depth -= 1
        elif tag == "span" and self._spans:
            self._spans.pop()
        elif tag in ("td", "th") and self._cell is not None:
            self._cell.text = " ".join(self._cell.text.split())
            if self._cell_id:
                self.header_text[self._cell_id] = self._cell.text
            self._cell = None

    def handle_data(self, data: str) -> None:
        if self._depth:
            self.text += data
            if self._cell is not None and not any(self._spans):
                self._cell.text += data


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
    2013. Its column months come from the header's month and year lines; a long name wrapped onto
    two lines is joined."""
    text = body.decode("utf-8", errors="replace")
    for block in re.findall(r"<PRE>(.*?)</PRE>", text, re.S | re.I):
        if re.search(title, block):
            return _text_table(block)
    return None


NUMBER = r"-|\(D\)|N|-?[\d,]+(?:\.\d+)?"


def _text_table(block: str) -> TextTable:
    lines = block.splitlines()
    years_at = next(i for i, line in enumerate(lines) if re.fullmatch(r"(\s+\d{4}p?)+\s*", line))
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
        parts = line.rsplit(None, len(columns))
        values = parts[1:]
        if len(values) == len(columns) and all(re.fullmatch(NUMBER, v) for v in values) and re.search(r"[A-Za-z]", parts[0]):
            name = f"{wrapped[1]} {parts[0].strip()}" if wrapped else parts[0].strip()
            rows.append(TextRow(wrapped[0] if wrapped else indent, re.sub(r"[\s.]*(\(\d+\))?[\s.]*$", "", name),
                                tuple(values)))
            wrapped = None
        elif rows and line.strip() and not re.search(r"\d", line) and 0 < indent <= 8:
            wrapped = (wrapped[0], f"{wrapped[1]} {line.strip()}") if wrapped else (indent, line.strip())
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
        api_text = f"{api.month} {api.value}" + (f" ({api.footnotes})" if api and api.footnotes else "") if api else "none"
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
