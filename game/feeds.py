"""Reminder feeds (#21 points 1 to 6): two calendars and an Atom feed, written under the data folder.

  locks.ics   one "Last call" event per Turn, Sunday 18:00 to 24:00 ET, for the open Turn and the next 4
  turn.ics    the same events, plus one per Release in the open Turn's packet
  feed.xml    Atom: Turn opened, Release landed, Turn settled

Every file is a pure function of the committed files, `--now` and the site origin, so a run that
changes nothing writes nothing. A Print, and anything that reads it, appears only once its Release
time and its snapshot's fetch time are both at or before `--now`. Every link is `<site>/t/<turn>`,
and the origin comes from `--site`, never from a constant.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from statistics import median
from urllib.parse import urlsplit
from xml.sax.saxutils import escape

from . import settlement
from .clock import ET, lock_at, turn_id
from .settlement import read_json, scores_path, write_bytes
from .turns import next_turn, previous_turn

LOCKS_AHEAD = 4
ENTRY_TURNS = 8
LAST_CALL_FROM = time(18)
RELEASE_EVENT = timedelta(minutes=30)
MINUS = "\u2212"
ANONYMOUS = "anonymous Player"
DELETED_PREFIX = "deleted player"
LOOPBACK = {"127.0.0.1", "localhost"}
_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_ORIGIN = re.compile(rf"(?P<scheme>https?)://(?P<host>{_LABEL}(?:\.{_LABEL})*)(?::(?P<port>[1-9][0-9]{{0,4}}))?/?", re.ASCII | re.IGNORECASE)
MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")

SOURCE_NAMES = {
    "eia": "EIA gasoline prices",
    "dol_claims": "DOL weekly claims",
    "bls_laus": "BLS local unemployment",
    "bls_ces": "BLS payrolls",
    "census_permits": "Census building permits",
}
SERIES_LABELS = {
    "dollars per gallon": "Regular gasoline price",
    "percent": "Unemployment rate",
    "initial claims": "Initial jobless claims",
    "housing units permitted": "Housing units permitted",
    "thousands of jobs": "Total nonfarm payrolls",
}


class Refused(Exception):
    pass


def site_origin(text: str) -> str:
    """`https://host[:port]` with a DNS host name, or `http://127.0.0.1:port` or `http://localhost:port` for a lane,
    with at most a closing `/`. The whole text is matched, so a quote, `<`, a space or a control character anywhere
    in it is refused, and none can reach a calendar's `URL:` or `UID:` line."""
    m = _ORIGIN.fullmatch(text) if isinstance(text, str) else None
    if m is None:
        raise Refused(f"--site {text!r} must be https://<host name>[:<port>], such as https://game.example.com, "
                      "or http://127.0.0.1:<port> or http://localhost:<port> for a local lane")
    scheme, host, port = m["scheme"].lower(), m["host"].lower(), m["port"]
    if port is not None and int(port) > 65535:
        raise Refused(f"--site {text!r} has a port above 65535")
    if scheme == "http":
        if host not in LOOPBACK or port is None:
            raise Refused(f"--site {text!r}: http is for http://127.0.0.1:<port> and http://localhost:<port> only")
    elif len(host) > 253 or "." not in host or host.rsplit(".", 1)[1].isdigit():
        raise Refused(f"--site {text!r} is not a DNS host name")
    return f"{scheme}://{host}{f':{port}' if port else ''}"


def _utc(t: datetime) -> datetime:
    return t.astimezone(UTC)


def _instant(text: str) -> datetime:
    return _utc(datetime.fromisoformat(text))


def _when(t: datetime) -> str:
    local = t.astimezone(ET)
    return f"{WEEKDAYS[local.weekday()]} {local.day} {MONTHS[local.month - 1][:3]} {local:%H:%M} ET"


def period_label(period: str) -> str:
    """"November 2026" or "the week ending Mon 7 Dec 2026", as the Turn sheet words a period."""
    if re.fullmatch(r"\d{4}-\d{2}", period):
        return f"{MONTHS[int(period[5:]) - 1]} {period[:4]}"
    d = date.fromisoformat(period)
    return f"the week ending {WEEKDAYS[d.weekday()]} {d.day} {MONTHS[d.month - 1][:3]} {d.year}"


def last_call(turn: str) -> tuple[datetime, datetime]:
    """Sunday 18:00 ET to the Lock, Monday 00:00 ET, in UTC. The hour is read on the ET wall clock, so a
    week that changes the clock still starts at 18:00 on Sunday."""
    lock = lock_at(turn)
    sunday = lock.astimezone(ET).date() - timedelta(days=1)
    return _utc(datetime.combine(sunday, LAST_CALL_FROM, tzinfo=ET)), lock


# --- iCalendar --------------------------------------------------------------------------------------------------


def _stamp(t: datetime) -> str:
    return f"{_utc(t):%Y%m%dT%H%M%SZ}"


_ICS_CONTROL = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _text(s: str) -> str:
    s = _ICS_CONTROL.sub("", s)
    return s.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\r\n", "\\n").replace("\r", "\\n").replace("\n", "\\n")


def _fold(line: str) -> list[str]:
    """Content lines are at most 75 octets, continued by CRLF and a space, never inside a UTF-8 sequence."""
    out, cur, size = [], "", 0
    for ch in line:
        n = len(ch.encode())
        if size + n > (75 if not out else 74):
            out.append(cur)
            cur, size = "", 0
        cur += ch
        size += n
    out.append(cur)
    return [out[0], *(" " + p for p in out[1:])]


@dataclass(frozen=True)
class Event:
    uid: str
    stamp: datetime
    start: datetime
    end: datetime
    summary: str
    description: str
    url: str


def _event(e: Event) -> list[str]:
    return [
        "BEGIN:VEVENT",
        f"UID:{e.uid}",
        f"DTSTAMP:{_stamp(e.stamp)}",
        f"DTSTART:{_stamp(e.start)}",
        f"DTEND:{_stamp(e.end)}",
        f"SUMMARY:{_text(e.summary)}",
        f"DESCRIPTION:{_text(e.description)}",
        f"URL:{e.url}",
        "TRANSP:TRANSPARENT",
        "X-MICROSOFT-CDO-BUSYSTATUS:FREE",
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        f"DESCRIPTION:{_text(e.summary)}",
        "TRIGGER:PT0S",
        "END:VALARM",
        "END:VEVENT",
    ]


def calendar(name: str, events: list[Event]) -> bytes:
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//forecast game//feeds//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{_text(name)}",
        "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
        "X-PUBLISHED-TTL:PT1H",
    ]
    for e in events:
        lines += _event(e)
    lines.append("END:VCALENDAR")
    return "".join(f"{part}\r\n" for line in lines for part in _fold(line)).encode()


def lock_events(open_turn: str, site: str, host: str) -> list[Event]:
    events, turn = [], open_turn
    for _ in range(LOCKS_AHEAD + 1):
        start, end = last_call(turn)
        events.append(Event(
            uid=f"lock-{turn}@{host}", stamp=lock_at(previous_turn(turn)), start=start, end=end,
            summary=f"Last call. Turn {turn} locks 00:00 ET",
            description=f"Turn {turn} stops taking Forecasts at Monday 00:00 ET. Save yours before then.",
            url=f"{site}/t/{turn}",
        ))
        turn = next_turn(turn)
    return events


def _slate(packet: Mapping) -> list[dict]:
    """The Questions a Turn closes with: one a postponement moved to a later Turn is that Turn's."""
    return [q for q in packet["questions"] if "moved_to" not in q]


def release_events(packet: Mapping, site: str, host: str) -> list[Event]:
    turn = packet["turn"]
    held: dict[str, dict] = {}
    for q in _slate(packet):
        r = held.setdefault(q["release"]["id"], {"at": q["release"]["at"], "source": q["series"]["source"], "n": 0})
        r["n"] += 1
    events = []
    for rid, r in sorted(held.items(), key=lambda kv: (kv[1]["at"], kv[0])):
        at = _instant(r["at"])
        name = SOURCE_NAMES.get(r["source"], rid)
        events.append(Event(
            uid=f"release-{rid}@{host}", stamp=lock_at(previous_turn(turn)), start=at, end=at + RELEASE_EVENT,
            summary=f"{name} Release: {r['n']} Question{'s' if r['n'] != 1 else ''} of Turn {turn}",
            description=f"{name} publishes the Prints for {r['n']} Question{'s' if r['n'] != 1 else ''} of Turn {turn}.",
            url=f"{site}/t/{turn}",
        ))
    return events


# --- Atom -------------------------------------------------------------------------------------------------------

_INVALID_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def _x(s) -> str:
    """Text for an element or an attribute: markup escaped, and the characters XML 1.0 cannot carry dropped."""
    return escape(_INVALID_XML.sub("", str(s)), {'"': "&quot;"})


def points_text(points: float) -> str:
    n = int(abs(points) + 0.5) * (1 if points >= 0 else -1)
    return f"+{n:,} pts" if n > 0 else f"{MINUS}{-n:,} pts" if n < 0 else "0 pts"


def value_text(series: Mapping, v: float) -> str:
    s = f"{v:,.{series['decimals']}f}"
    return f"${s}" if series["unit"] == "dollars per gallon" else f"{s}%" if series["unit"] == "percent" else s


def question_title(q: Mapping) -> str:
    place = q["series"]["place"]
    where = f"{place['name']} metro" if place["kind"] == "metro" else place["name"]
    return f"{SERIES_LABELS.get(q['series']['unit'], q['series']['unit'])} in {where}"


@dataclass(frozen=True)
class Entry:
    id: str
    title: str
    updated: datetime
    link: str
    lines: tuple[str, ...]


def shown(name: str) -> str:
    """What a Player is called in a feed: a deleted account is an anonymous Player, as on the cards and the link previews."""
    return ANONYMOUS if name.lower().startswith(DELETED_PREFIX) else name


@dataclass(frozen=True)
class Names:
    """Who a Player id is, from league.json, then players.json. A deleted account reads as anonymous."""

    rows: Mapping[str, Mapping]

    @staticmethod
    def read(data: Path) -> Names:
        rows: dict[str, dict] = {}
        players = data / "players.json"
        if players.exists():
            for p in read_json(players).get("players", []):
                rows[p["id"]] = {"name": p["display_name"], "kind": p["kind"], "owner": None, "excluded": False}
        league = data / "league.json"
        if league.exists():
            for p in read_json(league).get("players", []):
                rows[p["id"]] = {"name": p["name"], "kind": p["kind"], "owner": p.get("owner"), "excluded": bool(p.get("excluded"))}
        return Names(rows)

    def name(self, pid: str) -> str:
        row = self.rows.get(pid)
        if row is None:
            return f"Player {pid[:4]}"
        return shown(row["name"])

    def kind(self, pid: str) -> str:
        return self.rows.get(pid, {}).get("kind", "human")

    def excluded(self, pid: str) -> bool:
        return bool(self.rows.get(pid, {}).get("excluded"))

    def label(self, pid: str) -> str:
        row = self.rows.get(pid)
        owner = f" (Agent of {shown(row['owner'])})" if row and row["kind"] == "agent" and row["owner"] else " (Agent)" if row and row["kind"] == "agent" else ""
        return self.name(pid) + owner


def _landed(data: Path, turn: str, q: Mapping, row: Mapping | None, now: datetime) -> datetime | None:
    """When the Question's Print or Void reached the page, or None while it is still pending as of `now`."""
    if row is None or row["status"] == "pending":
        return None
    at = _instant(q["release"]["at"])
    snap = settlement.read_snapshot(data, turn, q["id"])
    if snap is not None:
        at = max(at, _instant(snap["fetched_at"]))
    return at if at <= now else None


def _miss_text(series: Mapping, printed: float, low: float, high: float) -> str:
    if low <= printed <= high:
        return "caught it"
    return f"missed it by {value_text(series, min(abs(printed - low), abs(printed - high)))}"


def _question_lines(q: Mapping, row: Mapping, scores: Mapping, names: Names) -> list[str]:
    series, title = q["series"], f"{question_title(q)}, {period_label(q['period'])}"
    if row["status"] == "void":
        return [f"{title}: Void, nobody scores on it. {row.get('void', '')}".strip()]
    printed = row["print"]
    naive, spread = row["naive"], row["spread"]
    line = (f"{title}: Print {value_text(series, printed)}. Naive {value_text(series, naive['value'])} missed by "
            f"{value_text(series, abs(printed - naive['value']))}. Spread {value_text(series, spread['low'])} to "
            f"{value_text(series, spread['high'])} {_miss_text(series, printed, spread['low'], spread['high'])}")
    forecasts = [(pid, p["forecasts"][q["id"]]) for pid, p in scores["players"].items()
                 if q["id"] in p["forecasts"] and not names.excluded(pid)]
    if not forecasts:
        return [line + ". No Player forecast it."]
    mid = median(f["median"] for _, f in forecasts)
    pid, best = max(forecasts, key=lambda pf: (pf[1]["points"], pf[0]))
    return [f"{line}. Median Player Forecast {value_text(series, mid)} from {len(forecasts)} Player{'s' if len(forecasts) != 1 else ''}. "
            f"Best: {names.label(pid)}, {points_text(best['points'])}"]


def _turn_entries(data: Path, turn: str, site: str, names: Names, now: datetime) -> list[Entry]:
    packet = read_json(data / "turns" / turn / "packet.json")
    slate = _slate(packet)
    opened = lock_at(previous_turn(turn))
    link = f"{site}/t/{turn}"
    if opened > now:
        return []
    lock = _instant(packet["lock_at"])
    entries = [Entry(
        id=f"{link}#opened", title=f"Turn {turn} opened: {len(slate)} Questions, locks {_when(lock)}", updated=opened, link=link,
        lines=(f"Forecast {len(slate)} Questions before {_when(lock)}.",
               *(f"{i}. {question_title(q)}, {period_label(q['period'])}" for i, q in enumerate(slate, 1))),
    )]
    path = scores_path(data, turn)
    if lock > now or not path.exists():
        return entries
    scores = read_json(path)
    rows = {q["id"]: q for q in scores["questions"]}
    landed = {q["id"]: _landed(data, turn, q, rows.get(q["id"]), now) for q in slate}
    by_release: dict[str, list[dict]] = {}
    for q in slate:
        by_release.setdefault(q["release"]["id"], []).append(q)
    updated: list[datetime] = []
    for rid, qs in sorted(by_release.items(), key=lambda kv: (kv[1][0]["release"]["at"], kv[0])):
        if any(landed[q["id"]] is None for q in qs) or not any(rows[q["id"]]["status"] == "settled" for q in qs):
            continue
        at = max(landed[q["id"]] for q in qs)
        updated.append(at)
        name = SOURCE_NAMES.get(qs[0]["series"]["source"], rid)
        entries.append(Entry(
            id=f"{link}#release-{rid}", title=f"{name} landed: Turn {turn}", updated=at, link=link,
            lines=tuple(line for q in qs for line in _question_lines(q, rows[q["id"]], scores, names)),
        ))
    if slate and all(landed[q["id"]] is not None for q in slate):
        entries.append(Entry(
            id=f"{link}#settled", title=f"Turn {turn} settled", updated=max(landed.values()), link=link,
            lines=tuple(_settled_lines(data, turn, scores, names)),
        ))
    return entries


def _settled_lines(data: Path, turn: str, scores: Mapping, names: Names) -> list[str]:
    played = [(pid, p["points"]) for pid, p in scores["players"].items() if p["forecasts"] and not names.excluded(pid)]
    played.sort(key=lambda pp: (-pp[1], pp[0]))
    lines = []
    if played:
        top = "; ".join(f"{i}. {names.label(pid)} {points_text(pts)}" for i, (pid, pts) in enumerate(played[:3], 1))
        lines.append(f"Top 3 by Turn Points: {top}.")
        for kind, word in (("agent", "Agent"), ("human", "human")):
            best = next(((pid, pts) for pid, pts in played if names.kind(pid) == kind), None)
            lines.append(f"Best {word}: {names.label(best[0])} {points_text(best[1])}." if best else f"Best {word}: none forecast this Turn.")
    else:
        lines.append("No Player forecast this Turn.")
    path = data / "turns" / turn / "changes.json"
    seats = [g for g in (read_json(path).get("governors", []) if path.exists() else []) if g.get("player")]
    if seats:
        lines.append("New Governors: " + "; ".join(f"{g['state']}: {names.name(g['player'])}" for g in seats) + ".")
    else:
        lines.append("No new Governors.")
    return lines


def atom(entries: list[Entry], site: str, updated: datetime) -> bytes:
    host = f"{site}/data/game/feed.xml"
    parts = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom">',
        "<title>Forecast game: Turns and Prints</title>",
        f'<id>{_x(host)}</id>',
        f'<link rel="self" type="application/atom+xml" href="{_x(host)}"/>',
        f'<link rel="alternate" type="text/html" href="{_x(site + "/")}"/>',
        f"<updated>{_rfc3339(updated)}</updated>",
        "<author><name>Forecast game</name></author>",
    ]
    for e in entries:
        parts += [
            "<entry>",
            f"<id>{_x(e.id)}</id>",
            f"<title>{_x(e.title)}</title>",
            f"<updated>{_rfc3339(e.updated)}</updated>",
            f'<link rel="alternate" type="text/html" href="{_x(e.link)}"/>',
            f'<content type="text">{_x(chr(10).join(e.lines))}</content>',
            "</entry>",
        ]
    parts.append("</feed>")
    return ("\n".join(parts) + "\n").encode()


def _rfc3339(t: datetime) -> str:
    return f"{_utc(t):%Y-%m-%dT%H:%M:%SZ}"


# --- the build --------------------------------------------------------------------------------------------------


def build(data: Path, site: str, now: datetime) -> dict[str, bytes]:
    """The three files' bytes, by name. `site` is an origin, `now` an aware instant."""
    site = site_origin(site)
    host = urlsplit(site).hostname
    open_turn = next_turn(turn_id(now))
    events = lock_events(open_turn, site, host)
    packet_path = data / "turns" / open_turn / "packet.json"
    releases = release_events(read_json(packet_path), site, host) if packet_path.exists() else []
    names = Names.read(data)
    held = sorted(p.parent.name for p in (data / "turns").glob("*/packet.json")) if (data / "turns").exists() else []
    entries: list[Entry] = []
    for turn in held[-ENTRY_TURNS:]:
        entries += _turn_entries(data, turn, site, names, now)
    entries.sort(key=lambda e: (e.updated, e.id), reverse=True)
    updated = entries[0].updated if entries else lock_at(previous_turn(open_turn))
    return {
        "locks.ics": calendar("Forecast game: Last call", events),
        "turn.ics": calendar("Forecast game: Turn", sorted(events + releases, key=lambda e: (e.start, e.uid))),
        "feed.xml": atom(entries, site, updated),
    }


def run(data: Path, site: str, now: datetime) -> dict[str, bool]:
    """Write the files that changed. Returns whether each was written."""
    return {name: write_bytes(data / name, body) for name, body in build(data, site, now).items()}
