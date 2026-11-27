"""Command line:  python3 -m game <command>

  baselines <series_id> --now ISO [--ledger DIR]
      Naive, Spread and scale for the period after the latest Print seen at --now.
      Exits 1 when the Series is ineligible.
  score --low L --median M --high H --print Y --naive N --scale S
      Score and Points for one Forecast. --print void scores a Void Print.
  eligible [--source NAME] [--now ISO] [--ledger DIR]
      Which Series can be asked for their next period.
  ledger record <series_id> <period> <value> [--now ISO] [--release ID] [--ledger DIR]
      Add a first Print. Exits 1 and leaves the file unchanged when the ledger holds a different value.
  fetch <source> [--now ISO] [--ledger DIR] [--offline] [--raw DIR]
      Record the Prints on the source's latest pages.
  backfill <source> [--now ISO] [--ledger DIR] [--offline] [--raw DIR]
      Record the source's first-Print history.
  schedule <source> [--now ISO] [--offline] [--raw DIR]
      The source's next 5 Releases at or after --now.
  turn open [--now ISO] [--ledger DIR] [--data DIR] [--offline] [--raw DIR]
      Open the Turn after the one whose week holds --now: draw its slate, write its packet,
      current.json and series.json. A Turn already open keeps its packet.
  turn refresh [--now ISO] [--ledger DIR] [--data DIR] [--offline] [--raw DIR]
      Rebuild the open packet's history, provisional Naive and Spread. scale never changes.
  turn baselines [--now ISO] [--ledger DIR] [--data DIR] [--offline] [--raw DIR]
      Write Naive and Spread as of lock_at for the Turn whose week holds --now, which has locked.
  Every turn command reads the sources' schedules to check postponements.json.

--ledger defaults to web/data/game/series and --data to web/data/game. --now is an ISO instant
with a time zone, such as 2026-12-07T05:00Z, and defaults to the current time. A live run saves
every page it downloads under --raw, default data/raw/game/<source>. --offline makes no request
and reads the pages saved under --raw instead, default tests/fixtures/game/raw/<source>.
"""

from __future__ import annotations

import argparse
import math
import sys
from collections.abc import Iterable
from dataclasses import replace
from datetime import UTC, datetime
from http.client import HTTPException
from pathlib import Path
from types import ModuleType

from . import ledger, raw, turns
from .baselines import WINDOW, Baselines, Ineligible, baselines, printed
from .clock import ET, lock_at, turn_id
from .ledger import Conflict, Ledger
from .model import Forecast, Period, Print, Series, Week
from .scoring import settle

ROOT = Path(__file__).resolve().parents[1]
LIVE_RAW_DIR = ROOT / "data" / "raw" / "game"
OFFLINE_RAW_DIR = ROOT / "tests" / "fixtures" / "game" / "raw"
UPCOMING = 5


def _instant(text: str) -> datetime:
    try:
        t = datetime.fromisoformat(text)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"{text!r} is not an ISO instant") from exc
    if t.tzinfo is None:
        raise argparse.ArgumentTypeError(f"{text!r} needs a time zone, such as 2026-12-07T05:00Z")
    return t.astimezone(UTC)


def _finite(text: str) -> float:
    try:
        x = float(text)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"{text!r} is not a number") from exc
    if not math.isfinite(x):
        raise argparse.ArgumentTypeError(f"{text!r} is not a finite number")
    return x


def _print_value(text: str) -> float | None:
    return None if text.lower() == "void" else _finite(text)


def _fmt(x: float) -> str:
    return f"{round(x, 9) + 0.0:.9f}".rstrip("0").rstrip(".")


def _span(later: Period, earlier: Period) -> str:
    if isinstance(later, Week):
        return f"{(later.ending - earlier.ending).days} days"
    return f"{(later.year - earlier.year) * 12 + later.month - earlier.month} months"


def _load(directory: Path, series_id: str) -> tuple[Path, Ledger]:
    path = ledger.path_for(directory, series_id)
    if not path.exists():
        sys.exit(f"no ledger for {series_id} in {directory}")
    return path, Ledger.load(path)


def _next_question(led: Ledger, now: datetime) -> tuple[dict[Period, float], Baselines]:
    from . import sources

    prints = led.as_of(now)
    if not prints:
        raise Ineligible(f"0 of {WINDOW} printed periods with a Naive")
    s = turns.current(sources.SERIES.get(led.series.id, led.series), led.series)
    return printed(prints), baselines(s, prints, max(p.period for p in prints).next())


def cmd_baselines(args) -> int:
    _, led = _load(args.ledger, args.series_id)
    s = led.series
    print(f"series: {s.id} ({s.adjustment}, {s.cadence}, {s.unit}, decimals {s.decimals})")
    print(f"as of: {args.now.isoformat().replace('+00:00', 'Z')}")
    try:
        values, b = _next_question(led, args.now)
    except Ineligible as exc:
        print(f"ineligible: {exc}")
        return 1
    n = b.naive
    print(f"target: {b.target}")
    print(f"naive: {_fmt(n.value)}")
    print(f"period L: {n.period} ({_fmt(values[n.period])})")
    if n.stretch is None:
        print("seasonal year: none (SA uses the latest value alone)")
    else:
        start, end = n.stretch
        print(f"seasonal year: {n.seasonal_year} ({start} to {end}, {_span(b.target, end)} back)")
    print(f"spread: low {_fmt(b.spread.low)}, median {_fmt(b.spread.median)}, high {_fmt(b.spread.high)}")
    print(f"scale: {_fmt(b.scale)}")
    return 0


def cmd_score(args) -> int:
    if args.scale <= 0:
        sys.exit("--scale must be above 0")
    try:
        f = Forecast(args.low, args.median, args.high)
    except ValueError as exc:
        sys.exit(f"refused: {exc}")
    r = settle(f, Forecast.point(args.naive), args.print, args.scale)
    if r.score is None:
        print("print: Void, scores nothing")
    else:
        print(f"score: {_fmt(r.score)}")
        print(f"naive score: {_fmt(r.score_naive)}")
    print(f"points: {_fmt(r.points)}")
    return 0


def cmd_eligible(args) -> int:
    ledgers = [led for led in ledger.load_all(args.ledger) if args.source in (None, led.series.source)]
    count = 0
    for led in ledgers:
        try:
            _, b = _next_question(led, args.now)
        except Ineligible as exc:
            print(f"{led.series.id}: ineligible: {exc}")
            continue
        count += 1
        print(f"{led.series.id}: eligible for {b.target}")
    print(f"{count} of {len(ledgers)} Series eligible")
    return 0


def cmd_ledger_record(args) -> int:
    path, led = _load(args.ledger, args.series_id)
    try:
        period = led.series.cadence.period(args.period)
    except ValueError as exc:
        sys.exit(str(exc))
    p = Print(led.series.id, period, args.value, None, args.release, args.now)
    try:
        added = led.record(p)
    except (Conflict, ValueError) as exc:
        sys.exit(f"refused: {exc}")
    if added:
        led.save(path)
        print(f"recorded {led.series.id} {period} = {_fmt(args.value)}")
    else:
        print(f"{led.series.id} {period} already holds {_fmt(args.value)}; nothing changed")
    return 0


def _source(name: str) -> ModuleType:
    from . import sources

    if name not in sources.SOURCES:
        sys.exit(f"unknown source {name!r}; known sources: {', '.join(sorted(sources.SOURCES)) or 'none'}")
    return sources.SOURCES[name]


def _getter(args, source: str) -> raw.Get:
    if args.offline:
        return raw.offline((args.raw or OFFLINE_RAW_DIR) / source)
    return raw.Live((args.raw or LIVE_RAW_DIR) / source)


def _record_all(
    directory: Path, declared: Iterable[Series], prints: list[Print], voids_to_discontinue: int | None = None
) -> tuple[list[tuple[Path, Ledger]], int, list[str]]:
    """Records the Prints in memory. Returns the ledgers to save, the number of new Prints, and the
    errata candidates: Prints whose reading differs from the one the ledger holds, which stays.

    With `voids_to_discontinue`, a Series whose latest that many Prints are Voids is discontinued
    and takes no further Void. Its next value lifts the flag. A reason the source declares wins."""
    by_id = {s.id: s for s in declared}
    opened: dict[str, Ledger] = {}
    changed: set[str] = set()
    new, candidates = 0, []
    for p in prints:
        s = by_id.get(p.series_id)
        if s is None:
            raise ValueError(f"a Print for {p.series_id}, which the source does not declare")
        if s.id not in opened:
            path = ledger.path_for(directory, s.id)
            opened[s.id] = Ledger.load(path) if path.exists() else Ledger(s)
        if p.value is None and _last_value_before_voids(opened[s.id], voids_to_discontinue, p.period):
            continue
        try:
            added = opened[s.id].record(p)
        except Conflict as exc:
            candidates.append(str(exc))
            continue
        if added:
            new += 1
            changed.add(s.id)
    for sid, led in opened.items():
        s = by_id[sid]
        last = None if s.discontinued else _last_value_before_voids(led, voids_to_discontinue)
        header = replace(s, discontinued=f"not listed after {last}") if last else s
        if led.series != header:
            led.series = header
            changed.add(sid)
    return [(ledger.path_for(directory, sid), opened[sid]) for sid in sorted(changed)], new, candidates


def _last_value_before_voids(led: Ledger, n: int | None, before=None):
    """The last period with a value, when the ledger's latest `n` Prints, or its latest `n` before
    period `before`, are all Voids."""
    if not n:
        return None
    periods = sorted(q for q in led.versions if before is None or q < before)
    if len(periods) < n or any(led.current(q).value is not None for q in periods[-n:]):
        return None
    return next((q for q in reversed(periods) if led.current(q).value is not None), None)


def _seen_since_the_last_lock(p: Print, now: datetime) -> Print:
    """A fetch keeps a Print's release time only when no Lock passed between that release and the
    fetch. Otherwise a late fetch would add a Print to the ledger as of a passed Lock, and the
    Baselines frozen at that Lock could no longer be rebuilt from the ledger (#24 item 3)."""
    fetched = p.evidence.fetched_at if p.evidence else now
    if p.first_seen_at < lock_at(turn_id(fetched)):
        return replace(p, first_seen_at=fetched)
    return p


def _collect(args, step: str) -> int:
    mod = _source(args.source)
    try:
        prints = getattr(mod, step)(args.now, _getter(args, args.source))
        if step == "fetch_latest":
            prints = [_seen_since_the_last_lock(p, args.now) for p in prints]
        changed, new, candidates = _record_all(
            args.ledger, mod.SERIES, prints, getattr(mod, "VOIDS_TO_DISCONTINUE", None)
        )
    except (OSError, HTTPException, ValueError) as exc:
        sys.exit(f"{args.source} {args.command}: {exc}")
    for path, led in changed:
        led.save(path)
    for c in candidates:
        print(f"errata candidate: {c}", file=sys.stderr)
    summary = f"{args.source}: {len({p.series_id for p in prints})} Series, {new} new Prints"
    print(summary + (f", {len(candidates)} errata candidates" if candidates else ""))
    return 0


def cmd_fetch(args) -> int:
    return _collect(args, "fetch_latest")


def cmd_backfill(args) -> int:
    return _collect(args, "backfill")


def cmd_schedule(args) -> int:
    mod = _source(args.source)
    try:
        releases = mod.schedule(args.now, _getter(args, args.source))
    except (OSError, HTTPException, ValueError) as exc:
        sys.exit(f"{args.source} schedule: {exc}")
    upcoming = sorted((r for r in releases if r.at >= args.now), key=lambda r: r.at)[:UPCOMING]
    now = ledger.instant_text(args.now)
    if not upcoming:
        print(f"{args.source}: no Release scheduled at or after {now}")
        return 1
    print(f"{args.source}: next Releases at or after {now}")
    for r in upcoming:
        print(f"{r.id}: {r.at.astimezone(ET):%a %d %b %Y %H:%M} ET ({ledger.instant_text(r.at)})")
    return 0


def _turn_inputs(args) -> turns.Inputs:
    from . import sources

    return turns.Inputs(args.data, args.ledger, sources.SOURCES, lambda source: _turn_getter(args, source))


def _turn_getter(args, source: str) -> raw.Get:
    get = _getter(args, source)
    if args.offline:
        return get

    def live(url: str) -> raw.Raw:
        try:
            return get(url)
        except (OSError, HTTPException) as exc:
            raise OSError(f"GET {url}: {exc}; to read saved pages instead, run with --offline") from exc

    return live


TURN_ERRORS = (turns.Refused, OSError, HTTPException, ValueError)


def _when(t: str) -> str:
    return f"{datetime.fromisoformat(t).astimezone(ET):%a %d %b %Y %H:%M} ET"


def cmd_turn_open(args) -> int:
    turn = turns.next_turn(turn_id(args.now))
    try:
        packet, drawn = turns.open(turn, args.now, _turn_inputs(args))
    except TURN_ERRORS as exc:
        sys.exit(f"turn open {turn}: {exc}")
    if not drawn:
        print(f"{turn}: already open as of {packet['as_of']}; the packet is kept")
        return 0
    print(f"{turn}: opened as of {packet['as_of']}, locks {packet['lock_at']} ({_when(packet['lock_at'])})")
    print(f"seed: {packet['seed']}")
    for r in packet["releases"]:
        print(f"{r['id']} ({_when(r['at'])}), period {r['period']}: {r['questions']} of {len(r['eligible'])} eligible Series")
    for f in packet["featured"]:
        print(f"featured: {f['series']} replaces {f['replaces']}")
    for q in packet["questions"]:
        carried = f", carried from {q['carried_from']}" if "carried_from" in q else ""
        print(f"  {q['id']}: naive {_fmt(q['naive']['value'])}, scale {_fmt(q['scale'])}{carried}")
    print(f"{len(packet['questions'])} Questions; current.json: open {turn}, previous {turns.previous_turn(turn)}")
    return 0


def cmd_turn_refresh(args) -> int:
    turn = turns.next_turn(turn_id(args.now))
    try:
        changed = turns.refresh(turn, args.now, _turn_inputs(args))
    except TURN_ERRORS as exc:
        sys.exit(f"turn refresh {turn}: {exc}")
    print(f"{turn}: " + (f"packet rebuilt as of {turns.instant(args.now)}" if changed else "no new Print; packet unchanged"))
    return 0


def cmd_turn_baselines(args) -> int:
    turn = turn_id(args.now)
    try:
        doc = turns.baselines(turn, _turn_inputs(args))
    except TURN_ERRORS as exc:
        sys.exit(f"turn baselines {turn}: {exc}")
    print(f"{turn}: Baselines as of lock_at {doc['lock_at']}")
    for q in doc["questions"]:
        if "void" in q:
            print(f"  {q['id']}: Void, {q['void']}")
            continue
        n, s = q["naive"], q["spread"]
        season = f", seasonal year {n['seasonal_year']} ({n['years_back']} back)" if n["seasonal_year"] else ""
        print(f"  {q['id']}: naive {_fmt(n['value'])} from period L {n['period']}{season}; "
              f"spread {_fmt(s['low'])} to {_fmt(s['high'])}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python3 -m game", description="The prediction game's pipeline.")
    sub = parser.add_subparsers(dest="command", required=True)

    def with_clock(p: argparse.ArgumentParser) -> None:
        p.add_argument("--now", type=_instant, default=datetime.now(UTC), help="ISO instant, default now")
        p.add_argument("--ledger", type=Path, default=ledger.LEDGER_DIR, help="ledger directory")

    def with_pages(p: argparse.ArgumentParser) -> None:
        p.add_argument("--offline", action="store_true", help="make no request; read saved pages from --raw")
        p.add_argument("--raw", type=Path, help="saved pages, one folder per source "
                       "(default data/raw/game live, tests/fixtures/game/raw offline)")

    p = sub.add_parser("baselines", help="Naive, Spread and scale for a Series' next period")
    p.add_argument("series_id")
    with_clock(p)
    p.set_defaults(run=cmd_baselines)

    p = sub.add_parser("score", help="Score and Points for one Forecast")
    for name in ("low", "median", "high", "naive", "scale"):
        p.add_argument(f"--{name}", type=_finite, required=True)
    p.add_argument("--print", type=_print_value, required=True, help="the Print, or 'void'")
    p.set_defaults(run=cmd_score)

    p = sub.add_parser("eligible", help="which Series can be asked")
    p.add_argument("--source")
    with_clock(p)
    p.set_defaults(run=cmd_eligible)

    p = sub.add_parser("ledger", help="edit the first-Print ledger")
    ledger_sub = p.add_subparsers(dest="ledger_command", required=True)
    p = ledger_sub.add_parser("record", help="add a first Print")
    p.add_argument("series_id")
    p.add_argument("period")
    p.add_argument("value", type=_finite)
    p.add_argument("--release", default="manual", help="release id, default 'manual'")
    with_clock(p)
    p.set_defaults(run=cmd_ledger_record)

    for name, run, what in (("fetch", cmd_fetch, "record the Prints on a source's latest pages"),
                            ("backfill", cmd_backfill, "record a source's first-Print history")):
        p = sub.add_parser(name, help=what)
        p.add_argument("source")
        with_clock(p)
        with_pages(p)
        p.set_defaults(run=run)

    p = sub.add_parser("schedule", help="a source's next Releases")
    p.add_argument("source")
    p.add_argument("--now", type=_instant, default=datetime.now(UTC), help="ISO instant, default now")
    with_pages(p)
    p.set_defaults(run=cmd_schedule)

    p = sub.add_parser("turn", help="open a Turn, refresh its packet, write its Baselines")
    turn_sub = p.add_subparsers(dest="turn_command", required=True)
    for name, run, what in (("open", cmd_turn_open, "draw the next Turn's slate and write its packet"),
                            ("refresh", cmd_turn_refresh, "rebuild the open packet from new Prints"),
                            ("baselines", cmd_turn_baselines, "write Naive and Spread as of the passed Lock")):
        p = turn_sub.add_parser(name, help=what)
        with_clock(p)
        p.add_argument("--data", type=Path, default=turns.DATA_DIR, help="game data directory, default web/data/game")
        with_pages(p)
        p.set_defaults(run=run)

    args = parser.parse_args(argv)
    return args.run(args)


if __name__ == "__main__":
    sys.exit(main())
