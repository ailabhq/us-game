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
  questions sync [--now ISO] [--data DIR]
      Push the open Turn's Questions to the Worker, and a postponed one under its new Lock.
  lock commit [--now ISO] [--data DIR]
      Copy each passed Lock's dump and .ots from the Worker into turns/<turn>/, once the dump's
      sha256 equals the digest in the .ots. A Lock holding one half gets the other, checked against
      it. A committed file is never rewritten, and a pair that does not match exits 1.
  lock upgrade [--data DIR]
      Replace a pending .ots with the calendars' Bitcoin attestation once one exists. Each pending
      attestation is asked on its own, over https. Exits 1 after every Lock if any calendar failed.
  prints poll [--now ISO] [--ledger DIR] [--data DIR] [--offline] [--raw DIR]
      Fetch the sources of Releases that are due, check every page it would snapshot, record their
      first Prints, snapshot each into turns/<turn>/prints/ with its gzipped page, then run turn
      refresh on the open Turn. A page fetched at or before its Question's Lock gets no snapshot.
      A live run asks a BLS flat file for its Last-Modified with a HEAD first, and downloads it only if
      that is no earlier than the earliest due Release less 24 hours and is not the version a run
      already downloaded, which --data's fetch-state.json holds. Otherwise it prints
      "waiting: <file> not republished since <Last-Modified>" and exits 0 for that source.
  settle [--now ISO] [--ledger DIR] [--data DIR]
      Score every Forecast in each committed dump, the Baselines and each skip into
      turns/<turn>/scores.json. Refuses a dump that does not match its .ots, a missing players.json
      once a Turn has locked, and voids.json or errata.json under turns/. Nothing settles after --now.
  players export [--data DIR]
      Write players.json from the Worker's GET /api/ops/players, once its shape checks out.
  scenario build <name> [--ledger DIR] [--data DIR]
      Rebuild one Scenario's packet and the index under scenarios/, from the ledger as it stood at the
      old Lock. It checks each Release against the agency's archive and exits 1 when one differs. It
      runs only by hand, and a file that already holds the same bytes is left alone.
  league build [--data DIR]
      Write league.json, records/<player>.json and turns/<turn>/changes.json from every scores.json,
      players.json and sanctions.json: Standing, rank, Titles, Governors and Golden ages. Reads
      each Question's state from its packet and never reads scenarios/. Refuses a missing players.json
      and a sanctions.json under turns/.
  feeds build --site ORIGIN [--now ISO] [--data DIR]
      Write locks.ics, turn.ics and feed.xml under --data: a Last call event per Turn for the open Turn
      and the next 4, the open Turn's Releases, and an Atom feed of Turns opened, Releases landed and
      Turns settled. Every link is ORIGIN/t/<turn>. Writes only the files whose bytes changed.
  Every turn command reads the sources' schedules to check postponements.json.
  questions, lock and players read WORKER_ORIGIN, which is https or loopback http, and questions
  sync and players export OPS_TOKEN. lock upgrade reads GAME_ALLOW_LOOPBACK_CALENDARS=1 for a stub.

--ledger defaults to web/data/game/series and --data to web/data/game. --now is an ISO instant
with a time zone, such as 2026-12-07T05:00Z, and defaults to the current time. A live run saves
every page it downloads under --raw, default data/raw/game/<source>. --offline makes no request
and reads the pages saved under --raw instead, default tests/fixtures/game/raw/<source>.
"""


from __future__ import annotations

import argparse
import math
import sys
from datetime import UTC, datetime
from http.client import HTTPException
from pathlib import Path
from types import ModuleType

from . import feeds, intake, league, ledger, players, proofs, raw, scenarios, settlement, turns, worker_client
from .baselines import Ineligible
from .clock import ET, turn_id
from .common import instant_exact, instant_ms, parse_instant
from .model import Forecast, Period, Week
from .scoring import settle

TURN_ERRORS = (turns.Refused, OSError, HTTPException, ValueError)
WORKER_ERRORS = (worker_client.WorkerError, settlement.Refused, OSError, HTTPException, ValueError)


def _instant(text: str) -> datetime:
    try:
        return parse_instant(text).astimezone(UTC)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(str(exc)) from exc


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


def _when(t: str) -> str:
    return f"{parse_instant(t).astimezone(ET):%a %d %b %Y %H:%M} ET"


def _warn(text: str) -> None:
    print(text, file=sys.stderr)


def _load(args) -> tuple[Path, ledger.Ledger]:
    try:
        return ledger.load_one(args.ledger, args.series_id)
    except ledger.NoLedger as exc:
        sys.exit(str(exc))


def _source(name: str) -> ModuleType:
    try:
        return intake.source(name)
    except intake.UnknownSource as exc:
        sys.exit(str(exc))


def _getter(args, source: str) -> raw.Get:
    return raw.getter(source, args.offline, args.raw)


def _turn_inputs(args) -> turns.Inputs:
    return intake.turn_inputs(args.data, args.ledger, lambda source: _getter(args, source), args.offline)


def _worker(args, operator: bool) -> worker_client.Worker:
    try:
        return worker_client.Worker.from_env(getattr(args, "now", None), operator)
    except ValueError as exc:
        sys.exit(f"{args.command}: {exc}")


def cmd_baselines(args) -> int:
    _, led = _load(args)
    s = led.series
    print(f"series: {s.id} ({s.adjustment}, {s.cadence}, {s.unit}, decimals {s.decimals})")
    print(f"as of: {instant_exact(args.now)}")
    try:
        values, b = intake.next_question(led, args.now)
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
    found = intake.eligibility(args.ledger, args.source, args.now)
    for led, result in found:
        if isinstance(result, Ineligible):
            print(f"{led.series.id}: ineligible: {result}")
        else:
            print(f"{led.series.id}: eligible for {result.target}")
    print(f"{sum(not isinstance(result, Ineligible) for _, result in found)} of {len(found)} Series eligible")
    return 0


def cmd_ledger_record(args) -> int:
    path, led = _load(args)
    try:
        period, added = ledger.record_manual(path, led, args.period, args.value, args.release, args.now)
    except ledger.Refused as exc:
        sys.exit(str(exc))
    if added:
        print(f"recorded {led.series.id} {period} = {_fmt(args.value)}")
    else:
        print(f"{led.series.id} {period} already holds {_fmt(args.value)}; nothing changed")
    return 0


def _collect(args, step) -> int:
    mod = _source(args.source)
    try:
        recorded, series = intake.collect(mod, step, args.ledger, args.now, _getter(args, args.source))
    except (OSError, HTTPException, ValueError) as exc:
        sys.exit(f"{args.source} {args.command}: {exc}")
    recorded.save()
    for c in recorded.candidates:
        _warn(f"errata candidate: {c}")
    summary = f"{args.source}: {series} Series, {recorded.new} new Prints"
    print(summary + (f", {len(recorded.candidates)} errata candidates" if recorded.candidates else ""))
    return 0


def cmd_fetch(args) -> int:
    return _collect(args, "fetch_latest")


def cmd_backfill(args) -> int:
    return _collect(args, "backfill")


def cmd_schedule(args) -> int:
    mod = _source(args.source)
    try:
        releases = intake.upcoming(mod, args.now, _getter(args, args.source))
    except (OSError, HTTPException, ValueError) as exc:
        sys.exit(f"{args.source} schedule: {exc}")
    now = instant_exact(args.now)
    if not releases:
        print(f"{args.source}: no Release scheduled at or after {now}")
        return 1
    print(f"{args.source}: next Releases at or after {now}")
    for r in releases:
        print(f"{r.id}: {r.at.astimezone(ET):%a %d %b %Y %H:%M} ET ({instant_exact(r.at)})")
    return 0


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
    print(f"{turn}: " + (f"packet rebuilt as of {instant_ms(args.now)}" if changed else "no new Print; packet unchanged"))
    return 0


def cmd_turn_baselines(args) -> int:
    turn = turn_id(args.now)
    try:
        doc = intake.turn_baselines(turn, _turn_inputs(args), print)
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


def cmd_questions_sync(args) -> int:
    turn = turns.next_turn(turn_id(args.now))
    try:
        payload = worker_client.packet_questions(args.data, turn)
        changed = _worker(args, True).sync_questions(payload)
    except WORKER_ERRORS as exc:
        sys.exit(f"questions sync {turn}: {exc}")
    print(f"{turn}: {len(payload)} Questions sent, {len(changed)} changed")
    for qid in changed:
        print(f"  {qid}")
    return 0


def cmd_lock_commit(args) -> int:
    try:
        results = proofs.commit_locks(args.data, _worker(args, False), args.now)
    except WORKER_ERRORS as exc:
        sys.exit(f"lock commit: {exc}")
    bad = {"refused", "failed"}
    for r in results:
        print(f"{r.turn} ({r.lock}): {r.status}, {r.detail}", file=sys.stderr if r.status in bad else sys.stdout)
    if not results:
        print("every passed Lock holds a committed dump and .ots that match")
    return 1 if any(r.status in bad for r in results) else 0


def cmd_lock_upgrade(args) -> int:
    results = proofs.upgrade_locks(args.data)
    for r in results:
        print(f"{r.turn} ({r.lock}): {r.status}, {r.detail}", file=sys.stderr if r.status == "failed" else sys.stdout)
    if not results:
        print("no committed .ots")
    return 1 if any(r.status == "failed" for r in results) else 0


def cmd_prints_poll(args) -> int:
    try:
        failed = intake.poll(_turn_inputs(args), lambda source: _getter(args, source), args.now, print, _warn)
    except intake.PollRefused as exc:
        sys.exit(f"prints poll: {exc}")
    except intake.UnknownSource as exc:
        sys.exit(str(exc))
    return 1 if failed else 0


def cmd_settle(args) -> int:
    try:
        results = settlement.settle(args.data, args.ledger, args.now)
    except (settlement.Refused, OSError, ValueError) as exc:
        sys.exit(f"settle: {exc}")
    for r in results:
        if r.waiting:
            print(r.waiting)
            continue
        counts = {s: sum(q["status"] == s for q in r.doc["questions"]) for s in ("settled", "void", "pending")}
        print(f"{r.turn}: {counts['settled']} settled, {counts['void']} Void, {counts['pending']} pending; "
              f"{len(r.doc['players'])} Players; scores.json {'written' if r.written else 'unchanged'}")
    if not results:
        print("no Turn has locked")
    return 0


def cmd_players_export(args) -> int:
    try:
        doc = _worker(args, True).players()
    except WORKER_ERRORS as exc:
        sys.exit(f"players export: {exc}")
    written = players.save(args.data, doc)
    print(f"players.json: {len(doc['players'])} Players, {'written' if written else 'unchanged'}")
    return 0


def cmd_scenario_build(args) -> int:
    try:
        path, packet = scenarios.build_to(args.name, args.ledger, args.data)
    except (scenarios.Refused, OSError, ValueError) as exc:
        sys.exit(f"scenario build: {exc}")
    print(f"{path}: {len(packet['questions'])} Questions, Turn {packet['turn']} locked {packet['lock_at']}")
    return 0


def cmd_league_build(args) -> int:
    try:
        written = league.run(args.data)
    except (settlement.Refused, OSError, ValueError) as exc:
        sys.exit(f"league build: {exc}")
    if written is None:
        print("no Turn has a scores.json")
        return 0
    print(f"{written.players} Players, {written.turns} Turns, {written.governors} Governors; league.json "
          f"{'written' if written.table else 'unchanged'}; {written.records} records and {written.changes} "
          "changes files written")
    return 0


def cmd_feeds_build(args) -> int:
    try:
        written = feeds.run(args.data, args.site, args.now)
    except (feeds.Refused, settlement.Refused, OSError, ValueError) as exc:
        sys.exit(f"feeds build: {exc}")
    print(", ".join(f"{name} {'written' if wrote else 'unchanged'}" for name, wrote in written.items()))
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

    def with_data(p: argparse.ArgumentParser) -> None:
        p.add_argument("--data", type=Path, default=turns.DATA_DIR, help="game data directory, default web/data/game")

    def with_now(p: argparse.ArgumentParser) -> None:
        p.add_argument("--now", type=_instant, default=datetime.now(UTC), help="ISO instant, default now")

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

    p = sub.add_parser("questions", help="sync Questions to the Worker")
    questions_sub = p.add_subparsers(dest="questions_command", required=True)
    p = questions_sub.add_parser("sync", help="push the open Turn's Questions, and a postponed one under its new Lock")
    with_now(p)
    with_data(p)
    p.set_defaults(run=cmd_questions_sync)

    p = sub.add_parser("lock", help="commit and upgrade Lock proofs")
    lock_sub = p.add_subparsers(dest="lock_command", required=True)
    p = lock_sub.add_parser("commit", help="copy each passed Lock's dump and .ots from the Worker")
    with_now(p)
    with_data(p)
    p.set_defaults(run=cmd_lock_commit)
    p = lock_sub.add_parser("upgrade", help="replace a pending .ots with its Bitcoin attestation")
    with_data(p)
    p.set_defaults(run=cmd_lock_upgrade)

    p = sub.add_parser("prints", help="poll Prints")
    prints_sub = p.add_subparsers(dest="prints_command", required=True)
    p = prints_sub.add_parser("poll", help="record and snapshot the first Prints that are due, then refresh the open Turn")
    with_clock(p)
    with_data(p)
    with_pages(p)
    p.set_defaults(run=cmd_prints_poll)

    p = sub.add_parser("settle", help="score every Forecast in each committed dump")
    with_clock(p)
    with_data(p)
    p.set_defaults(run=cmd_settle)

    p = sub.add_parser("players", help="the Worker's Players")
    players_sub = p.add_subparsers(dest="players_command", required=True)
    p = players_sub.add_parser("export", help="write players.json from the Worker")
    with_data(p)
    p.set_defaults(run=cmd_players_export)

    p = sub.add_parser("scenario", help="freeze a past week as a Scenario packet")
    scenario_sub = p.add_subparsers(dest="scenario_command", required=True)
    p = scenario_sub.add_parser("build", help="rebuild one Scenario's packet and the index from the ledger")
    p.add_argument("name", choices=list(scenarios.BY_ID))
    p.add_argument("--ledger", type=Path, default=ledger.LEDGER_DIR, help="ledger directory")
    with_data(p)
    p.set_defaults(run=cmd_scenario_build)

    p = sub.add_parser("league", help="Standing, Titles, Governors and Golden ages")
    league_sub = p.add_subparsers(dest="league_command", required=True)
    p = league_sub.add_parser("build", help="write league.json, records and changes from every scores.json")
    with_data(p)
    p.set_defaults(run=cmd_league_build)

    p = sub.add_parser("feeds", help="reminder calendars and the Atom feed")
    feeds_sub = p.add_subparsers(dest="feeds_command", required=True)
    p = feeds_sub.add_parser("build", help="write locks.ics, turn.ics and feed.xml")
    p.add_argument("--site", required=True, help="the site's origin, such as https://game.example.com")
    with_now(p)
    with_data(p)
    p.set_defaults(run=cmd_feeds_build)

    args = parser.parse_args(argv)
    return args.run(args)


if __name__ == "__main__":
    sys.exit(main())
