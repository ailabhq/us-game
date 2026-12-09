"""Intake: what the sources offer, taken into the ledgers, and the questions the ledgers can answer.

`fetch` and `backfill` record a source's Prints, `schedule` lists its next Releases, `prints poll` records the Prints
that Questions are waiting for and snapshots their pages, and `eligible` asks each ledger for its next Question. The
command line in `__main__` builds the arguments, calls one of these and prints what it returns.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from datetime import datetime, timedelta
from http.client import HTTPException
from pathlib import Path
from types import ModuleType
from typing import Literal, NamedTuple

from . import ledger, proofs, raw, settlement, sources, turns
from .baselines import WINDOW, Baselines, Ineligible, baselines, printed
from .clock import lock_at, turn_id
from .common import instant_exact, parse_instant, read_json, write_json
from .ledger import Conflict, Ledger
from .model import Period, Print, Release
from .sources import _bls

FETCH_STATE = "fetch-state.json"
REFRESH_STATE = "turn-refresh.json"
REFRESH_GRACE = timedelta(hours=6)
UPCOMING = 5

Say = Callable[[str], None]
Getter = Callable[[str], raw.Get]
"""A source's name to its page getter."""


class UnknownSource(Exception):
    pass


class PollRefused(Exception):
    """`prints poll` could not read what it needs to start, so it fetched nothing."""


class Recorded(NamedTuple):
    """Prints recorded in memory: the ledgers to save, the number of new Prints, and the errata candidates."""

    changed: list[tuple[Path, Ledger]]
    new: int
    candidates: list[str]

    def save(self) -> None:
        for path, led in self.changed:
            led.save(path)


def source(name: str) -> ModuleType:
    if name not in sources.SOURCES:
        raise UnknownSource(f"unknown source {name!r}; known sources: {', '.join(sorted(sources.SOURCES)) or 'none'}")
    return sources.SOURCES[name]


def next_question(led: Ledger, now: datetime) -> tuple[dict[Period, float], Baselines]:
    """The printed values and Baselines for the period after the latest Print seen at `now`, or Ineligible."""
    prints = led.as_of(now)
    if not prints:
        raise Ineligible(f"0 of {WINDOW} printed periods with a Naive")
    s = turns.current(sources.SERIES.get(led.series.id, led.series), led.series)
    return printed(prints), baselines(s, prints, max(p.period for p in prints).next())


def eligibility(directory: Path, source_name: str | None, now: datetime) -> list[tuple[Ledger, Baselines | Ineligible]]:
    """Each ledger of the source, or of every source, with its next Question's Baselines or the reason it has none."""
    found: list[tuple[Ledger, Baselines | Ineligible]] = []
    for led in ledger.load_all(directory):
        if source_name not in (None, led.series.source):
            continue
        try:
            found.append((led, next_question(led, now)[1]))
        except Ineligible as exc:
            found.append((led, exc))
    return found


def record_all(directory: Path, mod: ModuleType, prints: list[Print]) -> Recorded:
    """Records the Prints of source `mod` in memory. Returns the ledgers to save, the number of new Prints, and the
    errata candidates: Prints whose reading differs from the one the ledger holds, which stays.

    With the source's `VOIDS_TO_DISCONTINUE`, a Series whose latest that many Prints are Voids is discontinued
    and takes no further Void. Its next value lifts the flag. A reason the source declares wins."""
    by_id = {s.id: s for s in mod.SERIES}
    voids_to_discontinue = getattr(mod, "VOIDS_TO_DISCONTINUE", None)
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
    return Recorded([(ledger.path_for(directory, sid), opened[sid]) for sid in sorted(changed)], new, candidates)


def _last_value_before_voids(led: Ledger, n: int | None, before=None):
    """The last period with a value, when the ledger's latest `n` Prints, or its latest `n` before
    period `before`, are all Voids."""
    if not n:
        return None
    periods = sorted(q for q in led.versions if before is None or q < before)
    if len(periods) < n or any(led.current(q).value is not None for q in periods[-n:]):
        return None
    return next((q for q in reversed(periods) if led.current(q).value is not None), None)


def seen_since_the_last_lock(p: Print, now: datetime) -> Print:
    """A fetch keeps a Print's release time only when no Lock passed between that release and the
    fetch. Otherwise a late fetch would add a Print to the ledger as of a passed Lock, and the
    Baselines frozen at that Lock could no longer be rebuilt from the ledger (#24 item 3)."""
    fetched = p.evidence.fetched_at if p.evidence else now
    if p.first_seen_at < lock_at(turn_id(fetched)):
        return replace(p, first_seen_at=fetched)
    return p


def collect(
    mod: ModuleType, step: Literal["fetch_latest", "backfill"], directory: Path, now: datetime, get: raw.Get
) -> tuple[Recorded, int]:
    """`fetch` or `backfill` of source `mod`, recorded in memory. Returns what to save and the number of Series it printed."""
    prints = getattr(mod, step)(now, get)
    if step == "fetch_latest":
        prints = [seen_since_the_last_lock(p, now) for p in prints]
    return record_all(directory, mod, prints), len({p.series_id for p in prints})


def upcoming(mod: ModuleType, now: datetime, get: raw.Get) -> list[Release]:
    """The source's next Releases at or after `now`, earliest first."""
    return sorted((r for r in mod.schedule(now, get) if r.at >= now), key=lambda r: r.at)[:UPCOMING]


def turn_inputs(data: Path, directory: Path, getter: Getter, offline: bool) -> turns.Inputs:
    """What the `turn` commands read. A live request that fails says to run with --offline."""
    return turns.Inputs(data, directory, sources.SOURCES, lambda name: getter(name) if offline else raw.with_offline_hint(getter(name)))


def turn_baselines(turn: str, inputs: turns.Inputs, out: Say) -> dict:
    """`turn baselines`: writes the locked Turn's baselines.json and returns it. Once an earlier run wrote it, a rerun
    only picks up a postponement recorded after the Lock, so when a source's site is down (raw.source_down) it reports
    the skip to `out` and returns the written file, and the next run retries. DOL's site answers 502 for about half an
    hour every night, inside the Monday Lock job's runs. With no baselines.json yet, the error is raised."""
    written = inputs.data / "turns" / turn / "baselines.json"
    try:
        return turns.baselines(turn, inputs)
    except (turns.Refused, OSError, HTTPException, ValueError) as exc:
        if not (raw.source_down(exc) and written.exists()):
            raise
        out(f"turn baselines {turn}: skipped, a source is down; {written.name} stands and the next run retries: {exc}")
        return read_json(written)


def _fetch_state(data: Path, warn: Say) -> dict[str, str]:
    """fetch-state.json: each BLS flat file's name and the Last-Modified of the version a `prints poll` last downloaded.
    The file only saves downloads, so one that cannot be read as that is ignored with a warning rather than refused: the
    worst case is one more download of each flat file that is due, and the run writes a good file in its place."""
    path = data / FETCH_STATE
    if not path.exists():
        return {}
    try:
        doc = read_json(path)
        if not isinstance(doc, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in doc.items()):
            raise ValueError("not an object of flat file names and Last-Modified instants")
        for stamp in doc.values():
            parse_instant(stamp, "Last-Modified")
    except (settlement.Refused, OSError, ValueError) as exc:
        warn(f"prints poll: ignoring {path}: {exc}; each flat file that is due is downloaded again")
        return {}
    return doc


def _first_reading(held: dict[str, Ledger], directory: Path, p: Print) -> tuple[float | None, str | None]:
    """The first Print the ledger holds for `p`'s period: in the ledgers this run changed, else on disk."""
    led = held.get(p.series_id) or Ledger.load(ledger.path_for(directory, p.series_id))
    first = led.versions[p.period][0]
    return first.value, first.void


def poll(inputs: turns.Inputs, getter: Getter, now: datetime, out: Say, err: Say) -> bool:
    """`prints poll`: fetches the sources of the Releases that are due, records their first Prints, snapshots the pages
    that answer a Question, then refreshes the open Turn. Writes what it reports to `out` and `err` as it goes. Returns
    True when a source or the refresh failed. A failure leaves the other sources to run.

    A refresh that fails because a source's site is down (raw.source_down) is skipped and retried on the next run, and
    turn-refresh.json keeps when that began. Only after REFRESH_GRACE without a refresh does it count as failed. DOL's
    site answers 502 for about an hour every night, and the packet waits an hour for nothing that matters."""
    data = inputs.data
    try:
        due = settlement.pending_prints(data, now)
        state = _fetch_state(data, err)
    except (settlement.Refused, OSError, ValueError) as exc:
        raise PollRefused(str(exc)) from exc
    loaded = dict(state)
    by_source: dict[str, dict[tuple[str, str], dict]] = {}
    for d in due:
        by_source.setdefault(d["source"], {})[(d["series"], d["period"])] = d
    failed = False
    for name in sorted(by_source):
        wanted = by_source[name]
        mod = source(name)
        # A BLS flat file is downloaded only once its Last-Modified shows a version this Release needs and no run has
        # downloaded already. Another source's URLs pass through the gate untouched.
        gate = _bls.FlatGate(getter(name), state, min(d["release_at"] for d in wanted.values()) - _bls.REPUBLISH_SLACK)
        pages = proofs.Recorder(gate)
        try:
            prints = [seen_since_the_last_lock(p, now) for p in mod.fetch_latest(now, pages)]
            recorded = record_all(inputs.ledger, mod, prints)
            held = {led.series.id: led for _, led in recorded.changed}
            answers = [
                (p, d) for p in prints
                if (d := wanted.get((p.series_id, str(p.period)))) and _first_reading(held, inputs.ledger, p) == (p.value, p.void)
            ]
            for p, d in answers:
                proofs.check_snapshot(data, d["turn"], d["question"], p, pages.bodies)
            recorded.save()
            for c in recorded.candidates:
                err(f"errata candidate: {c}")
            wrote = [d["question"] for p, d in answers if proofs.snapshot(data, d["turn"], d["question"], p, pages.bodies)]
        except _bls.NotRepublished as exc:
            out(str(exc))
            continue
        except (settlement.Refused, OSError, HTTPException, ValueError) as exc:
            err(f"prints poll {name}: {exc}")
            failed = True
            continue
        state.update(gate.fetched)
        for waiting in gate.waiting.values():
            out(waiting)
        out(f"{name}: {recorded.new} new Prints, {len(wrote)} snapshots written, {len(wanted) - len(wrote)} Questions still waiting")
        for qid in wrote:
            out(f"  {qid}")
    if not by_source:
        out("no Release is due with a Question awaiting its Print")
    if state != loaded:
        # What this run downloaded is kept even when the turn refresh below fails, and the job commits it.
        try:
            write_json(data / FETCH_STATE, state)
        except OSError as exc:
            err(f"prints poll: {data / FETCH_STATE}: {exc}")
            failed = True
    turn = turns.next_turn(turn_id(now))
    if not (data / "turns" / turn / "packet.json").exists():
        out(f"{turn}: no packet; turn refresh skipped")
        return failed
    try:
        refreshed = turns.refresh(turn, now, inputs)
    except (turns.Refused, OSError, HTTPException, ValueError) as exc:
        if not raw.source_down(exc):
            err(f"turn refresh {turn}: {exc}")
            return True
        since = _down_since(data) or now
        if now - since >= REFRESH_GRACE:
            err(f"turn refresh {turn}: a source has been down since {instant_exact(since)}: {exc}")
            return True
        if since == now:
            try:
                write_json(data / REFRESH_STATE, {"source_down_since": instant_exact(now)})
            except OSError as write_exc:
                err(f"prints poll: {data / REFRESH_STATE}: {write_exc}")
                failed = True
        out(f"turn refresh {turn}: skipped, a source is down (since {instant_exact(since)}); the next run retries: {exc}")
        return failed
    out(f"{turn}: " + ("packet rebuilt" if refreshed else "no new Print; packet unchanged"))
    try:
        (data / REFRESH_STATE).unlink(missing_ok=True)
    except OSError as unlink_exc:
        err(f"prints poll: {data / REFRESH_STATE}: {unlink_exc}")
        failed = True
    return failed


def _down_since(data: Path) -> datetime | None:
    """When the open Turn's refresh first found a source down, from turn-refresh.json, or None when the last refresh ran.
    A file that cannot be read counts as absent, which starts the grace again."""
    try:
        return parse_instant(read_json(data / REFRESH_STATE)["source_down_since"], "source_down_since")
    except (settlement.Refused, OSError, ValueError, KeyError, TypeError):
        return None
