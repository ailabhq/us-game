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

--ledger defaults to web/data/game/series. --now is an ISO instant with a time zone, such as
2026-12-07T05:00Z, and defaults to the current time.
"""

from __future__ import annotations

import argparse
import math
import sys
from datetime import UTC, datetime
from pathlib import Path

from . import ledger
from .baselines import WINDOW, Baselines, Ineligible, baselines, printed
from .ledger import Conflict, Ledger
from .model import Forecast, Period, Print, Week
from .scoring import settle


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
    prints = led.as_of(now)
    if not prints:
        raise Ineligible(f"0 of {WINDOW} printed periods with a Naive")
    return printed(prints), baselines(led.series, prints, max(p.period for p in prints).next())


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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python3 -m game", description="The prediction game's pipeline.")
    sub = parser.add_subparsers(dest="command", required=True)

    def with_clock(p: argparse.ArgumentParser) -> None:
        p.add_argument("--now", type=_instant, default=datetime.now(UTC), help="ISO instant, default now")
        p.add_argument("--ledger", type=Path, default=ledger.LEDGER_DIR, help="ledger directory")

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

    args = parser.parse_args(argv)
    return args.run(args)


if __name__ == "__main__":
    sys.exit(main())
