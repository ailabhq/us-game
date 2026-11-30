"""Turns: open one, refresh its packet while it is open, and write its Baselines at Lock.

A Turn is an ET ISO week (#7 point 1). Turn N holds, per Series, the period whose first scheduled
Release falls in its week (#24 item 2). It opens at Turn N-1's Lock: `turn_id(now)` names the
Turn whose week contains `now`, which has already locked, so the open Turn is the one after it.

Files under the data folder, default web/data/game:
  turns/<turn>/packet.json     the Turn packet (#8 point 6, #24 item 3)
  turns/<turn>/baselines.json  Naive and Spread as of lock_at (#24 item 3)
  current.json                 {"open", "previous"} (#24 item 11)
  series.json                  every Series' metadata and population, which the draw reads
  featured/<turn>.json         {"featured": [<series id>, ...]}, the operator's swaps (#24 item 9)
  postponements.json           [{"release", "at", "announced_at"}, ...] (#24 item 10)
"""

from __future__ import annotations

import sys
from collections.abc import Callable, Container, Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from functools import cache
from pathlib import Path
from types import ModuleType

from . import baselines as bl
from . import draw
from .clock import ET, lock_at, turn_id
from .common import instant_ms, parse_instant, read_json, write_json
from .ledger import Ledger, path_for, series_json
from .model import Month, Period, Release, Series
from .raw import Get
from .sources import non_negative, source_label, source_name

DATA_DIR = Path(__file__).resolve().parents[1] / "web" / "data" / "game"


class Refused(Exception):
    pass


@dataclass(frozen=True)
class Postponement:
    release: str
    at: datetime
    announced_at: datetime


Question = tuple[str, str]


@dataclass(frozen=True)
class Inputs:
    """`get(source)` is the page getter for that source's schedule."""

    data: Path
    ledger: Path
    sources: Mapping[str, ModuleType]
    get: Callable[[str], Get]

    @property
    def series(self) -> dict[str, Series]:
        return {s.id: s for mod in self.sources.values() for s in mod.SERIES}

    def scheduled(self) -> Callable[[datetime], list[list[Release]]]:
        """Every source's schedule as of t. Each source's getter is made once and reads each page
        once, so a command makes one request per page."""
        gets = {name: cache(self.get(name)) for name in self.sources}
        return cache(lambda t: [mod.schedule(t, gets[name]) for name, mod in self.sources.items()])


def next_turn(turn: str) -> str:
    return _step(turn, 7)


def previous_turn(turn: str) -> str:
    return _step(turn, -7)


def _step(turn: str, days: int) -> str:
    """Steps on the ET calendar date. A UTC instant plus 7 days stays in the same ET week across
    the fall-back change, which would skip a Turn."""
    year, week, _ = (lock_at(turn).astimezone(ET).date() + timedelta(days=days)).isocalendar()
    return f"{year}-W{week:02d}"


def calendar(
    scheduled: Callable[[datetime], Iterable[Iterable[Release]]], now: datetime, postponed: Mapping[str, Postponement],
    written: Mapping[str, frozenset[Question]],
) -> list[Release]:
    """Every source's Releases as one calendar, from `scheduled(t)`, each source's schedule as of t.

    A postponed Release is the Questions it answers, its (Series, period) pairs, because a source
    renames a delayed Release after its new date. It keeps the id postponements.json gives it and
    sits at that file's `at`, over whatever date the schedule shows, and a Release the schedule
    lists for any of its pairs gives way to it. The schedule as of `now`, a written packet
    (`written`, by id) and the schedule as of the announcement each add the pairs they list."""
    merged = _merge(scheduled(now))
    for p in postponed.values():
        found = merged.get(p.release)
        mine = (_questions(found) if found else frozenset()) | written.get(p.release, frozenset())
        if found is None and (then := _merge(scheduled(p.announced_at)).get(p.release)):
            found, mine = then, mine | _questions(then)
        if not mine:
            raise Refused(f"postponements.json: no written packet lists Release {p.release}, and no source schedules "
                          f"it as of now or as of its announcement at {instant_ms(p.announced_at)}")
        series = set(found.series) if found else set()
        for rid, r in list(merged.items()):
            if rid != p.release and _questions(r) & mine:
                del merged[rid]
                found = found or r
                series |= set(r.series)
        if found is not None:
            merged[p.release] = replace(found, id=p.release, at=p.at, series=tuple(sorted(series)))
    return sorted(merged.values(), key=lambda r: (r.at, r.id))


def _questions(r: Release) -> frozenset[Question]:
    return frozenset((sid, str(r.period)) for sid in r.series)


def _check_renames(listed: Iterable[Release], held: Mapping[str, frozenset[Question]], recorded: Container[str]) -> None:
    """A Release the schedule lists for pairs that a packet holds under another id is that Release,
    delayed and renamed after its new date. Its Questions must not settle until postponements.json
    records the delay."""
    for r in listed:
        if r.id in recorded:
            continue
        for rid, pairs in held.items():
            if rid != r.id and rid not in recorded and pairs & _questions(r):
                raise Refused(f"the schedule lists period {r.period} of Release {rid} as Release {r.id}; add {rid} "
                              "to postponements.json with its new time and the time the source announced the delay")


def _merge(schedules: Iterable[Iterable[Release]]) -> dict[str, Release]:
    """Sources that share a Release (BLS's state release carries state LAUS and CES) list it under
    one id, whose Series merge."""
    merged: dict[str, Release] = {}
    for releases in schedules:
        for r in releases:
            seen = merged.get(r.id)
            if seen is None:
                merged[r.id] = r
            elif (seen.at, seen.period) != (r.at, r.period):
                raise ValueError(f"Release {r.id} is listed at two times or for two periods")
            else:
                merged[r.id] = replace(seen, series=tuple(sorted(set(seen.series) | set(r.series))))
    return merged


def open(turn: str, now: datetime, inputs: Inputs) -> tuple[dict, bool]:
    """Draws Turn `turn`'s slate and writes its packet, current.json and series.json. A Turn
    already open keeps its packet. Returns the packet and whether this call drew it."""
    path = inputs.data / "turns" / turn / "packet.json"
    scheduled = inputs.scheduled()
    postponed, recorded = _checked_postponements(inputs, scheduled, now)
    drawn = not path.exists()
    if drawn:
        written = _written(inputs.data)
        releases = calendar(scheduled, now, postponed, written)
        packet = _draw_packet(turn, now, releases, inputs, _featured(inputs.data, turn), postponed, written, recorded)
        write_json(path, packet)
    else:
        packet = read_json(path)
    write_json(inputs.data / "current.json", {"open": turn, "previous": previous_turn(turn)})
    write_json(inputs.data / "series.json", {sid: series_json(s) for sid, s in sorted(inputs.series.items())})
    return packet, drawn


def _draw_packet(
    turn: str, now: datetime, releases: list[Release], inputs: Inputs, featured: list[str],
    postponed: Mapping[str, Postponement], written: Mapping[str, frozenset[Question]], recorded: Container[str],
) -> dict:
    series = inputs.series
    ledgers = _Ledgers(inputs.ledger)
    held = _held(turn, inputs.data, postponed)
    carried = {rid: h for rid, h in held.items() if _moved_to(rid, h[0], postponed) == turn}
    due = [r for r in releases if turn_id(r.at) == turn and r.id not in held]
    _check_renames(due, written, recorded)
    pools = []
    for r in due:
        eligible = []
        for sid in r.series:
            s = ledgers.series(series[sid])
            try:
                _ask(s, ledgers.get(sid), r.period, now)
            except bl.Ineligible:
                continue
            eligible.append(s)
        pools.append(draw.Pool(r, tuple(eligible)))
    try:
        slate = draw.draw(turn, pools, featured)
    except draw.Refused as exc:
        raise Refused(str(exc)) from exc
    questions = [
        question(p.series, p.release.period, _release_json(p.release), ledgers.get(p.series.id), now)
        for p in slate.picks
    ]
    for release_id, (holder, kept) in carried.items():
        if any("moved_to" not in q for q in kept):
            raise Refused(f"{holder}'s packet does not mark the Questions of Release {release_id} moved; run turn "
                          f"baselines --now {instant_ms(lock_at(holder))} first")
        moved = {"id": release_id, "at": instant_ms(postponed[release_id].at)}
        for q in kept:
            s = ledgers.series(series[q["series"]["id"]])
            if s.discontinued is not None:
                built = _void(q, s) | {"release": moved}
            else:
                try:
                    built = question(s, s.cadence.period(q["period"]), moved, ledgers.get(s.id), now, q["scale"])
                except bl.Ineligible as exc:
                    raise Refused(f"{q['id']}, carried from {holder}: {exc}") from exc
            questions.append({**built, "carried_from": q.get("carried_from", holder)})
    return {
        "turn": turn,
        "lock_at": instant_ms(lock_at(turn)),
        "as_of": instant_ms(now),
        "seed": slate.seed,
        "featured": [{"series": s.featured, "replaces": s.replaces} for s in slate.swaps],
        "releases": [
            {**_release_json(p.release), "period": str(p.release.period),
             "series": sorted(p.release.series), "questions": n,
             "eligible": sorted(s.id for s in p.eligible)}
            for p, n in zip(slate.pools, slate.quotas)
        ],
        "questions": sorted(questions, key=lambda q: (q["release"]["at"], q["id"])),
    }


def refresh(turn: str, now: datetime, inputs: Inputs) -> bool:
    """Rebuilds the open packet's history, provisional Naive and Spread from the ledger as of
    `now`, and marks Questions whose Release moved out of the Turn. `scale` never changes. Returns
    whether the packet changed; `as_of` moves only then."""
    if now >= lock_at(turn):
        raise Refused(f"{turn} locked at {instant_ms(lock_at(turn))}; turn refresh no longer runs on it")
    path, packet = _packet(inputs.data, turn)
    scheduled = inputs.scheduled()
    postponed, recorded = _checked_postponements(inputs, scheduled, now)
    _check_renames(_merge(scheduled(now)).values(), _pairs(packet), recorded)
    series, ledgers = inputs.series, _Ledgers(inputs.ledger)
    questions = []
    for q in packet["questions"]:
        s = ledgers.series(series[q["series"]["id"]])
        if s.discontinued is not None:
            built = _void(q, s)
        else:
            try:
                built = question(s, s.cadence.period(q["period"]), q["release"], ledgers.get(s.id), now, q["scale"])
            except bl.Ineligible as exc:
                raise Refused(f"{q['id']}: {exc}") from exc
            if "carried_from" in q:
                built["carried_from"] = q["carried_from"]
        if moved := _moved_to(q["release"]["id"], turn, postponed):
            built["moved_to"] = moved
        questions.append(built)
    if questions == packet["questions"]:
        return False
    write_json(path, {**packet, "as_of": instant_ms(now), "questions": questions})
    return True


def baselines(turn: str, inputs: Inputs) -> dict:
    """Writes turns/<turn>/baselines.json: Naive and Spread for every Question that closes with
    this Turn, rebuilt from the ledger as of lock_at. A delay announced before the Lock but
    recorded after it reaches the locked packet only here, which marks its Questions `moved_to`."""
    path, packet = _packet(inputs.data, turn)
    locked = lock_at(turn)
    scheduled = inputs.scheduled()
    postponed, recorded = _checked_postponements(inputs, scheduled, locked)
    _check_renames(_merge(scheduled(locked)).values(), _pairs(packet), recorded)
    series, ledgers = inputs.series, _Ledgers(inputs.ledger)
    out, questions = [], []
    for q in packet["questions"]:
        if moved := _moved_to(q["release"]["id"], turn, postponed):
            questions.append({**q, "moved_to": moved})
            continue
        questions.append(q)
        s = ledgers.series(series[q["series"]["id"]])
        if s.discontinued is not None:
            out.append({"id": q["id"], "void": _discontinued(s), "scale": q["scale"]})
            continue
        target = s.cadence.period(q["period"])
        led = ledgers.get(s.id)
        try:
            b = bl.baselines(s, led.as_of(locked) if led else [], target)
        except bl.Ineligible as exc:
            raise Refused(f"{q['id']}: no Baselines at lock: {exc}") from exc
        out.append({"id": q["id"], **_baselines_json(b, s.decimals), "scale": q["scale"]})
    doc = {"turn": turn, "lock_at": instant_ms(locked), "questions": out}
    if questions != packet["questions"]:
        write_json(path, {**packet, "questions": questions})
    write_json(inputs.data / "turns" / turn / "baselines.json", doc)
    return doc


def _packet(data: Path, turn: str) -> tuple[Path, dict]:
    path = data / "turns" / turn / "packet.json"
    if not path.exists():
        raise Refused(f"{turn} has no packet; run turn open first")
    return path, read_json(path)


def _discontinued(s: Series) -> str:
    """A Series discontinued while its Question is open makes that Question Void (#6 points 4 and
    5), for every Player and Baseline. The packet keeps the Question's last entry."""
    return f"discontinued ({s.discontinued})"


def _void(q: dict, s: Series) -> dict:
    return {k: v for k, v in q.items() if k != "moved_to"} | {"void": _discontinued(s)}


def _checked_postponements(
    inputs: Inputs, scheduled: Callable[[datetime], list[list[Release]]], now: datetime,
) -> tuple[dict[str, Postponement], set[str]]:
    """The postponements announced at or before `now`, and every Release id the file names. Every
    entry, announced yet or not, must name a Release that a written packet lists or a source
    schedules, so a typo stops every `turn` command. No entry may move a Question that its Turn's
    Baselines already settle."""
    every = _postponements(inputs.data)
    if every:
        calendar(scheduled, now, every, _written(inputs.data))
        _check_settled(inputs.data, every)
    return {rid: p for rid, p in every.items() if p.announced_at <= now}, set(every)


def _check_settled(data: Path, every: Mapping[str, Postponement]) -> None:
    for path in sorted((data / "turns").glob("*/baselines.json")):
        turn = path.parent.name
        settled = {q["id"] for q in read_json(path)["questions"]}
        for q in read_json(path.with_name("packet.json"))["questions"]:
            rid = q["release"]["id"]
            if q["id"] in settled and _moved_to(rid, turn, every):
                lock = instant_ms(lock_at(turn))
                raise Refused(f"postponements.json: {turn}'s Baselines settled the Questions of Release {rid} at its "
                              f"Lock {lock}, so a delay announced before then would settle them twice; set its "
                              f"announced_at to {lock} or later")


def _written(data: Path) -> dict[str, frozenset[Question]]:
    """Each Release a written packet lists, by id, with its (Series, period) pairs."""
    return {rid: pairs for path in sorted((data / "turns").glob("*/packet.json")) for rid, pairs in _pairs(read_json(path)).items()}


def _pairs(packet: dict) -> dict[str, frozenset[Question]]:
    return {r["id"]: frozenset((sid, r["period"]) for sid in r["series"]) for r in packet["releases"]}


def _postponements(data: Path) -> dict[str, Postponement]:
    path = data / "postponements.json"
    if not path.exists():
        return {}
    entries = read_json(path)
    keys = {"release", "at", "announced_at"}
    if not isinstance(entries, list) or not all(
        isinstance(d, dict) and set(d) == keys and all(isinstance(v, str) for v in d.values()) for d in entries
    ):
        raise ValueError(f"{path}: expected a list of {{\"release\", \"at\", \"announced_at\"}} objects with text values")
    found = {}
    for d in entries:
        p = Postponement(d["release"], parse_instant(d["at"], str(path)), parse_instant(d["announced_at"], str(path)))
        if p.release in found:
            raise ValueError(f"{path}: Release {p.release} is postponed twice; keep its latest date only")
        found[p.release] = p
    return found


def _featured(data: Path, turn: str) -> list[str]:
    path = data / "featured" / f"{turn}.json"
    if not path.exists():
        return []
    doc = read_json(path)
    if not (isinstance(doc, dict) and set(doc) == {"featured"} and isinstance(doc["featured"], list)
            and all(isinstance(sid, str) for sid in doc["featured"])):
        raise Refused(f'{path}: expected {{"featured": [<series id>, ...]}}')
    return doc["featured"]


def _ask(s: Series, led: Ledger | None, target: Period, now: datetime) -> bl.Baselines:
    prints = led.as_of(now) if led else []
    if any(p.period >= target for p in prints):
        raise bl.Ineligible(f"{target} is already printed")
    return bl.baselines(s, prints, target)


def packet_series(s: Series) -> dict:
    """The Series as a packet and a Scenario carry it: its ledger fields, and the three facts about its
    source that the browser and the feeds read and do not decide for themselves."""
    return series_json(s) | {"source_name": source_name(s.source), "label": source_label(s.source), "non_negative": non_negative(s.source)}


def release_names(turn: str, questions: Iterable[Mapping]) -> dict[str, str]:
    """How each Release of a packet's Questions reads to a Player, by Release id: its first Question's `series.source_name`.
    A packet a pipeline run wrote before that key existed can reach main after it, so a Question without it heads its
    Release by the Release's id, as the browser does, and one line on stderr names the packet."""
    names: dict[str, str] = {}
    missing = False
    for q in questions:
        rid = q["release"]["id"]
        name = q["series"].get("source_name")
        if not isinstance(name, str) or not name:
            missing = True
            name = rid
        names.setdefault(rid, name)
    if missing:
        print(f"packet {turn} has no series.source_name on some Questions; reading its default", file=sys.stderr)
    return names


def question(s: Series, target: Period, release: dict, led: Ledger | None, now: datetime,
             scale: float | None = None) -> dict:
    b = _ask(s, led, target, now)
    return {
        "id": f"{s.id}/{target}",
        "series": packet_series(s),
        "period": str(target),
        "release": release,
        "scale": b.scale if scale is None else scale,
        **_baselines_json(b, s.decimals),
        "history": _history(led, now, target, s.decimals),
    }


def _history(led: Ledger | None, now: datetime, target: Period, decimals: int) -> list[dict]:
    """Each period's first Print seen by `now`, never an erratum, from 3 years before the target
    on, reaching back further until 36 hold a value."""
    prints = [v[0] for p, v in sorted(led.versions.items()) if p < target and v[0].first_seen_at <= now] if led else []
    start = next((i for i, p in enumerate(prints) if p.period >= target.back(bl.YEARS_BACK)), len(prints))
    valued = [i for i, p in enumerate(prints) if p.value is not None]
    if len(valued) >= bl.WINDOW:
        start = min(start, valued[-bl.WINDOW])
    return [
        {"period": str(p.period), "value": number(p.value, decimals)} if p.value is not None
        else {"period": str(p.period), "void": p.void}
        for p in prints[start:]
    ]


def number(x: float, decimals: int) -> float | int:
    return int(x) if decimals == 0 and x == int(x) else x


def _baselines_json(b: bl.Baselines, decimals: int) -> dict:
    """Naive with period L and where its seasonal change comes from (#14 point 6), and Spread.
    Compare `years_back`, not `seasonal_year`, to 1: a week ending 30 or 31 December takes its
    year-ago stretch from the same calendar year. Spread's percentiles fall halfway between two
    misses, so `decimals + 1` places hold them exactly."""
    n, target = b.naive, b.target
    years_back = None
    if n.stretch is not None:
        end = n.stretch[1]
        years_back = target.year - end.year if isinstance(target, Month) else (target.ending - end.ending).days // 364
    naive = {"value": number(n.value, decimals), "period": str(n.period), "seasonal_year": n.seasonal_year,
             "years_back": years_back}
    spread = {k: round(getattr(b.spread, k), decimals + 1) for k in ("low", "median", "high")}
    return {"naive": naive, "spread": spread}


def _release_json(r: Release) -> dict:
    return {"id": r.id, "at": instant_ms(r.at)}


def _moved_to(release_id: str, holder: str, postponed: Mapping[str, Postponement]) -> str | None:
    """The Turn a Release moved to, when its postponement was announced before `holder` locked
    and its new date falls outside `holder`'s week. A delay announced after Lock leaves it (#7)."""
    p = postponed.get(release_id)
    if p is None or p.announced_at >= lock_at(holder):
        return None
    moved = turn_id(p.at)
    return moved if moved != holder else None


def _held(turn: str, data: Path, postponed: Mapping[str, Postponement]) -> dict[str, tuple[str, list[dict]]]:
    """Questions an earlier packet already holds for a Release postponed into `turn`, by Release
    id, with the Turn whose packet held them last. Only a postponed Release can reach a later
    week. It is never drawn again: its Questions carry over, or stay locked in their Turn."""
    out = {}
    packets = sorted((p for p in (data / "turns").glob("*/packet.json") if p.parent.name < turn), reverse=True)
    for release_id, p in postponed.items():
        if turn_id(p.at) != turn:
            continue
        for path in packets:
            if questions := [q for q in read_json(path)["questions"] if q["release"]["id"] == release_id]:
                out[release_id] = (path.parent.name, questions)
                break
    return out


class _Ledgers:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.loaded: dict[str, Ledger | None] = {}

    def get(self, series_id: str) -> Ledger | None:
        if series_id not in self.loaded:
            path = path_for(self.directory, series_id)
            self.loaded[series_id] = Ledger.load(path) if path.exists() else None
        return self.loaded[series_id]

    def series(self, declared: Series) -> Series:
        led = self.get(declared.id)
        return current(declared, led.series if led else None)


def current(declared: Series, header: Series | None) -> Series:
    """The declared Series, discontinued when either it or its ledger's header says so. A pipeline
    step can mark the header, as when a Series' latest Prints are all Void, without touching the
    declared registry, which can also run ahead of the header. A declared reason wins."""
    if declared.discontinued is not None or header is None or header.discontinued is None:
        return declared
    return replace(declared, discontinued=header.discontinued)
