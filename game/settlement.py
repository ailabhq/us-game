"""Settlement: score every Forecast a Lock dump holds against the Print, per #5, #6 and #7 point 9.

Files under the data folder, default web/data/game:
  turns/<turn>/dump-<lock>.json        the Lock dump, committed by `lock commit` (ADR 0001)
  turns/<turn>/dump-<lock>.json.ots    its OpenTimestamps proof, which `settle` checks the dump against
  turns/<turn>/prints/<question>.json  the Print's snapshot, written by `prints poll` (#9 point 5)
  turns/<turn>/scores.json             what `settle` writes
  players.json                         the Worker's export, from `players export`
  voids.json                           [{"question", "reason"}], the operator's Void declarations
  errata.json                          [{"question", "notice", "value" | "void"}], agency corrections

voids.json and errata.json sit directly under the data folder, never under turns/. A missing one
reads as empty. A missing players.json is refused once a Turn has locked. `settle` is a pure
function of these files, the Baselines and the ledger, so run twice it writes nothing the second
time. A dump whose sha256 differs from the digest inside its `.ots`, or that has no `.ots`, is
refused. A snapshot fetched after `--now` is not there yet, an erratum waits for its Question's
snapshot, and a Void waits for the Release time.

A Question settles in the one Turn whose packet last holds it without `moved_to`, which is the Turn
whose Lock it closed with. A packet that a later delay left listing it, or a rerun `turn baselines`
that wrote it again, never settles it a second time. A Question moved more than one Turn out has no
owner until its target Turn opens, and nothing settles it until then.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path

from . import baselines as bl
from .clock import lock_at, turn_id
from .ledger import Ledger, path_for
from .model import Forecast, Period
from .ots import parse_proof
from .scoring import settle as score
from .turns import instant


class Refused(Exception):
    pass


def lock_name(turn: str) -> str:
    return f"{lock_at(turn):%Y%m%dT%H%MZ}"


def turn_dir(data: Path, turn: str) -> Path:
    return data / "turns" / turn


def dump_path(data: Path, turn: str) -> Path:
    return turn_dir(data, turn) / f"dump-{lock_name(turn)}.json"


def ots_path(data: Path, turn: str) -> Path:
    path = dump_path(data, turn)
    return path.with_name(path.name + ".ots")


def print_path(data: Path, turn: str, question: str) -> Path:
    return turn_dir(data, turn) / "prints" / f"{question.replace('/', '-')}.json"


def scores_path(data: Path, turn: str) -> Path:
    return turn_dir(data, turn) / "scores.json"


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"{path}: not JSON: {exc}") from exc


def write_bytes(path: Path, body: bytes) -> bool:
    """Writes only when the bytes changed. Returns whether it wrote."""
    if path.exists() and path.read_bytes() == body:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(body)
    os.replace(tmp, path)
    return True


def write_json(path: Path, doc) -> bool:
    return write_bytes(path, (json.dumps(doc, separators=(",", ":"), ensure_ascii=False) + "\n").encode("utf-8"))


def instant_of(text, where: str) -> datetime:
    try:
        t = datetime.fromisoformat(text)
    except (TypeError, ValueError) as exc:
        raise Refused(f"{where}: {text!r} is not an ISO instant") from exc
    if t.tzinfo is None:
        raise Refused(f"{where}: {text!r} needs a time zone")
    return t


def packets(data: Path) -> dict[str, dict]:
    return {p.parent.name: read_json(p) for p in sorted((data / "turns").glob("*/packet.json"))}


def owners(held: Mapping[str, dict]) -> dict[str, str]:
    """Each Question's Turn: the latest packet that lists it without `moved_to`."""
    found = {}
    for turn in sorted(held):
        for q in held[turn]["questions"]:
            if "moved_to" not in q:
                found[q["id"]] = turn
    return found


def refuse_misplaced(data: Path, name: str) -> None:
    """An operator file (voids.json, errata.json, sanctions.json) is read from the data folder itself.
    One under turns/ or turns/<turn>/ is read by nothing, so it is refused rather than left to look as if it applied."""
    turns = data / "turns"
    if misplaced := [*sorted(turns.glob(name)), *sorted(turns.glob(f"*/{name}"))]:
        raise Refused(f"{misplaced[0]} is not read; {name} sits directly under the data folder, as {data / name}")


def read_voids(data: Path) -> dict[str, str]:
    path = data / "voids.json"
    refuse_misplaced(data, path.name)
    if not path.exists():
        return {}
    found: dict[str, str] = {}
    for d in _entries(path, {"question", "reason"}):
        if not isinstance(d["reason"], str) or not d["reason"].strip():
            raise Refused(f"{path}: {d['question']}: a Void needs its reason")
        _unique(path, found, d["question"])
        found[d["question"]] = d["reason"]
    return found


def read_errata(data: Path) -> dict[str, dict]:
    path = data / "errata.json"
    refuse_misplaced(data, path.name)
    if not path.exists():
        return {}
    found: dict[str, dict] = {}
    for d in _entries(path, {"question", "notice"}, {"value", "void"}):
        if not isinstance(d["notice"], str) or not d["notice"].strip():
            raise Refused(f"{path}: {d['question']}: an erratum cites the agency's notice")
        if ("value" in d) == ("void" in d):
            raise Refused(f"{path}: {d['question']}: an erratum has a value or a Void reason, not both or neither")
        value = d.get("value")
        if "value" in d and (isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value)):
            raise Refused(f"{path}: {d['question']}: value {value!r} is not a finite number")
        if "void" in d and (not isinstance(d["void"], str) or not d["void"].strip()):
            raise Refused(f"{path}: {d['question']}: a Void needs its reason")
        _unique(path, found, d["question"])
        found[d["question"]] = d
    return found


def _entries(path: Path, required: set[str], either: set[str] = frozenset()) -> list[dict]:
    doc = read_json(path)
    if not isinstance(doc, list):
        raise Refused(f"{path}: expected a list of objects")
    for d in doc:
        if not isinstance(d, dict) or not required <= set(d) <= required | either or not isinstance(d.get("question"), str):
            keys = ", ".join(sorted(required | either))
            raise Refused(f"{path}: every entry is an object with a text 'question' and the keys {keys}")
    return doc


def _unique(path: Path, found: Mapping, question: str) -> None:
    if question in found:
        raise Refused(f"{path}: Question {question} appears twice")


def read_players(data: Path) -> dict[str, datetime]:
    """When each Player stopped being active at Locks: the earlier of retirement and deletion.
    A Player who retired would collect skips for a Lock they never saw if this were read as empty,
    so a missing players.json is refused."""
    path = data / "players.json"
    if not path.exists():
        raise Refused(f"{path} is missing; run players export before settle, or retired and deleted Players "
                      "would collect skips")
    doc = read_json(path)
    if not isinstance(doc, dict) or not isinstance(doc.get("players"), list):
        raise Refused(f'{path}: expected {{"players": [...]}}')
    ended = {}
    for row in doc["players"]:
        stops = [instant_of(row[k], f"{path}: {row['id']} {k}") for k in ("retired_at", "deleted_at") if row.get(k)]
        if stops:
            ended[row["id"]] = min(stops)
    return ended


def read_dump(data: Path, turn: str) -> dict | None:
    """The committed dump of `turn`'s Lock, checked against the digest inside its `.ots`: a dump
    edited after it was committed, or committed with no `.ots`, is refused."""
    path = dump_path(data, turn)
    if not path.exists():
        return None
    body = path.read_bytes()
    stamp = ots_path(data, turn)
    if not stamp.exists():
        raise Refused(f"{path} has no {stamp.name}; run lock commit to fetch it")
    try:
        proof = parse_proof(stamp.read_bytes())
    except ValueError as exc:
        raise Refused(f"{stamp}: not a valid .ots: {exc}") from exc
    if (digest := hashlib.sha256(body).digest()) != proof.digest:
        raise Refused(f"{path}: its sha256 {digest.hex()} differs from the digest {proof.digest.hex()} inside "
                      f"{stamp.name}, so it is not the dump that was stamped")
    try:
        dump = json.loads(body)
    except json.JSONDecodeError as exc:
        raise Refused(f"{path}: not JSON: {exc}") from exc
    if not isinstance(dump, dict) or dump.get("lock_at") != instant(lock_at(turn)):
        raise Refused(f"{path}: not the dump of {turn}'s Lock {instant(lock_at(turn))}")
    return dump


def read_snapshot(data: Path, turn: str, question: str) -> dict | None:
    path = print_path(data, turn, question)
    if not path.exists():
        return None
    snap = read_json(path)
    ok = isinstance(snap, dict) and snap.get("question") == question and (("value" in snap) != ("void" in snap))
    if ok and "value" in snap:
        ok = not isinstance(snap["value"], bool) and isinstance(snap["value"], int | float) and math.isfinite(snap["value"])
    if ok and "void" in snap:
        ok = isinstance(snap["void"], str)
    if not ok:
        raise Refused(f"{path}: not the snapshot of {question}")
    instant_of(snap.get("fetched_at"), f"{path} fetched_at")
    return snap


def pending_prints(data: Path, now: datetime) -> list[dict]:
    """The Questions of Locks that passed, whose Release is due, with no snapshot yet and no Void, each with its
    Release's time as `release_at`."""
    held = packets(data)
    owner, voids = owners(held), read_voids(data)
    out = []
    for turn, packet in held.items():
        if lock_at(turn) > now:
            continue
        for q in packet["questions"]:
            if owner.get(q["id"]) != turn or q["id"] in voids or print_path(data, turn, q["id"]).exists():
                continue
            release_at = instant_of(q["release"]["at"], q["id"])
            if release_at <= now:
                out.append({"turn": turn, "question": q["id"], "series": q["series"]["id"], "period": q["period"],
                            "source": q["series"]["source"], "release_at": release_at})
    return out


@dataclass(frozen=True)
class Outcome:
    status: str
    value: float | None = None
    void: str | None = None
    notice: str | None = None


def resolve(base: dict, snap: dict | None, void: str | None, erratum: dict | None) -> Outcome:
    """A discontinued Series, a declared Void, an erratum, the agency's own Void, then the Print
    itself. No Print yet is pending, never Void: a Print the agency has not posted is not missing."""
    if "void" in base:
        return Outcome("void", void=base["void"])
    if void is not None:
        return Outcome("void", void=void)
    if erratum is not None:
        if "void" in erratum:
            return Outcome("void", void=erratum["void"], notice=erratum["notice"])
        return Outcome("settled", value=float(erratum["value"]), notice=erratum["notice"])
    if snap is None:
        return Outcome("pending")
    if "void" in snap:
        return Outcome("void", void=snap["void"])
    return Outcome("settled", value=float(snap["value"]))


class Ledgers:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.loaded: dict[str, Ledger] = {}

    def get(self, series_id: str) -> Ledger:
        if series_id not in self.loaded:
            path = path_for(self.directory, series_id)
            if not path.exists():
                raise Refused(f"no ledger for {series_id} in {self.directory}")
            self.loaded[series_id] = Ledger.load(path)
        return self.loaded[series_id]


def verify_print(question: str, snap: dict, led: Ledger, lock: datetime, period: Period) -> None:
    """The ledger's `first_seen_at` is written by whoever recorded the Print, and `ledger record
    --now` can backdate it. A Print settles only when the ledger agrees with its snapshot, both
    were fetched after the Lock, and `first_seen_at` is what `fetch` writes for that fetch."""
    first = led.versions.get(period, [None])[0]
    if first is None:
        raise Refused(f"{question}: the ledger holds no first Print for {period}")
    if (first.value, first.void) != (snap.get("value"), snap.get("void")):
        raise Refused(f"{question}: the snapshot reads {_reading(snap.get('value'), snap.get('void'))} but the ledger's "
                      f"first Print reads {_reading(first.value, first.void)}")
    if first.evidence is None:
        raise Refused(f"{question}: the ledger's first Print cites no evidence, so it cannot settle; "
                      "record the agency's correction in errata.json")
    fetched = min(first.evidence.fetched_at, instant_of(snap["fetched_at"], question))
    if fetched <= lock:
        raise Refused(f"{question}: its page was fetched at {instant(fetched)}, before the Lock {instant(lock)}, "
                      "so the Print was out when the Question was asked")
    if first.first_seen_at < lock_at(turn_id(first.evidence.fetched_at)):
        raise Refused(f"{question}: the ledger says the Print was first seen at {instant(first.first_seen_at)}, but its "
                      f"evidence was fetched at {instant(first.evidence.fetched_at)}, after a Lock that passed in between")


def _reading(value: float | None, void: str | None) -> str:
    return f"Void ({void})" if value is None else repr(value)


def verify_baselines(question: str, base: dict, q: dict, led: Ledger, lock: datetime) -> None:
    """Naive and Spread, rebuilt from the ledger as of the Lock. The packet's 36-month history
    cannot rebuild a monthly NSA Series' backtest, which reads about 48 months, so the ledger is
    the only source."""
    s = replace(led.series, discontinued=None)
    try:
        b = bl.baselines(s, led.as_of(lock), s.cadence.period(q["period"]))
    except bl.Ineligible as exc:
        raise Refused(f"{question}: no Baselines rebuild at the Lock: {exc}") from exc
    places = s.decimals + 1
    rebuilt = {"naive": b.naive.value, **{k: round(getattr(b.spread, k), places) for k in ("low", "median", "high")}}
    held = {"naive": base["naive"]["value"], **base["spread"]}
    off = [k for k in rebuilt if not math.isclose(rebuilt[k], held[k], rel_tol=0, abs_tol=10 ** -(places + 1))]
    if off:
        raise Refused(f"{question}: baselines.json differs from the ledger rebuilt at the Lock in {', '.join(off)} "
                      f"(file {[held[k] for k in off]}, ledger {[rebuilt[k] for k in off]})"
                      + _late_print(led, base["naive"].get("period"), b.naive.period))


def _late_print(led: Ledger, file_period: str | None, ledger_period: Period) -> str:
    """Names the Print behind a Baselines mismatch: the Naive of baselines.json and the Naive the
    ledger rebuilds at the Lock read different latest periods, so the ledger gained or lost one
    since `turn baselines` ran. A Print `fetch` kept the release time of, or `ledger record --now`
    backdated, is first seen before a Lock that passed before it was recorded."""
    if file_period is None or (file_p := led.series.cadence.period(file_period)) == ledger_period:
        return ""
    sid, p = led.series.id, max(file_p, ledger_period)
    seen = instant(led.versions[p][0].first_seen_at)
    if p == ledger_period:
        return (f"; {sid} {p} has first_seen_at {seen}, at or before the Lock, so the ledger rebuilds the Baselines "
                f"from it, but baselines.json was written from {file_p}")
    return f"; baselines.json was written from {sid} {p}, which the ledger first saw at {seen}, after the Lock"


@dataclass(frozen=True)
class Context:
    data: Path
    ledgers: Ledgers
    voids: Mapping[str, str]
    errata: Mapping[str, dict]
    ended: Mapping[str, datetime]
    first_turn: Mapping[str, str]
    now: datetime


@dataclass(frozen=True)
class TurnResult:
    turn: str
    doc: dict | None
    written: bool
    waiting: str | None = None


def check_named(held: Mapping[str, dict], owner: Mapping[str, str], voids: Mapping, errata: Mapping) -> None:
    """voids.json and errata.json may name only a Question a Turn owns. A Question moved more than
    one Turn out has no owner until its target Turn opens, which is not the same as no packet."""
    postponed = {q["id"]: q["moved_to"] for turn in sorted(held) for q in held[turn]["questions"] if "moved_to" in q}
    named = (set(voids) | set(errata)) - set(owner)
    waiting = sorted(named & set(postponed))
    unknown = sorted(named - set(postponed))
    problems = []
    if waiting:
        problems.append(f"{', '.join(f'{qid} (waiting for its target Turn {postponed[qid]} to open)' for qid in waiting)}"
                        "; a postponed Question has no owner until its target Turn opens, so add the entry then")
    if unknown:
        problems.append(f"{', '.join(unknown)}, which no packet holds")
    if problems:
        raise Refused("voids.json or errata.json names " + "; and ".join(problems))


def settle(data: Path, ledger_dir: Path, now: datetime) -> list[TurnResult]:
    """Writes turns/<turn>/scores.json for every Turn that locked by `now` and holds a dump and
    Baselines. A Turn missing either is reported as waiting, because another command writes it.
    Every committed dump is checked against its `.ots` first, and a Turn that locked needs
    players.json, which `players export` writes."""
    held = packets(data)
    voids, errata = read_voids(data), read_errata(data)
    owner = owners(held)
    check_named(held, owner, voids, errata)
    ended = read_players(data) if any(lock_at(t) <= now for t in set(owner.values())) else {}
    dumps = {turn: read_dump(data, turn) for turn in held if lock_at(turn) <= now}
    first_turn: dict[str, str] = {}
    for turn in sorted(dumps):
        for row in (dumps[turn] or {}).get("forecasts", ()):
            first_turn.setdefault(row["player"], turn)
    ctx = Context(data, Ledgers(ledger_dir), voids, errata, ended, first_turn, now)
    results = []
    for turn, dump in dumps.items():
        slate = [q for q in held[turn]["questions"] if owner.get(q["id"]) == turn]
        if not slate:
            continue
        base_path = turn_dir(data, turn) / "baselines.json"
        if dump is None or not base_path.exists():
            missing = "its dump (run lock commit)" if dump is None else "baselines.json (run turn baselines)"
            results.append(TurnResult(turn, None, False, f"{turn} is waiting for {missing}"))
            continue
        doc = score_turn(ctx, turn, slate, read_json(base_path), dump)
        results.append(TurnResult(turn, doc, write_json(scores_path(data, turn), doc)))
    return results


def score_turn(ctx: Context, turn: str, slate: list[dict], baselines: dict, dump: dict) -> dict:
    lock = lock_at(turn)
    base = {b["id"]: b for b in baselines["questions"]}
    slate = sorted(slate, key=lambda q: q["id"])
    outcomes = {q["id"]: _outcome(ctx, turn, q, base, lock) for q in slate}
    listed = set(dump["questions"])
    if stray := sorted(listed - set(outcomes)):
        raise Refused(f"{turn}: the dump lists {', '.join(stray)}, which {turn}'s packet does not hold as its own; "
                      "a delay reached the packet after Forecasts were locked under this Lock")
    if absent := sorted(qid for qid, o in outcomes.items() if qid not in listed and o.status != "void"):
        raise Refused(f"{turn}: the dump lacks {', '.join(absent)}, so no Player could forecast it; sync it before "
                      "the Lock, or declare it Void in voids.json")
    forecasts: dict[str, dict[str, dict]] = {qid: {} for qid in outcomes}
    for row in dump["forecasts"]:
        if row["question"] not in listed:
            raise Refused(f"{turn}: a Forecast by {row['player']} is for {row['question']}, which the dump does not list")
        forecasts[row["question"]][row["player"]] = row
    players = {
        pid: {"n": 0, "points": 0.0, "forecasts": {}, "skips": []}
        for pid, first in ctx.first_turn.items()
        if first <= turn and (_active(ctx, pid, lock) or any(pid in sent for sent in forecasts.values()))
    }
    questions = []
    for q in slate:
        qid, b, o = q["id"], base[q["id"]], outcomes[q["id"]]
        doc = _question_doc(q, b, o)
        naive = Forecast.point(b["naive"]["value"]) if o.status == "settled" else None
        if naive is not None:
            r = score(naive, naive, o.value, q["scale"])
            doc["naive"] |= {"score": r.score, "points": r.points}
            r = score(Forecast(**b["spread"]), naive, o.value, q["scale"])
            doc["spread"] |= {"score": r.score, "points": r.points}
        questions.append(doc)
        if o.status == "pending":
            continue
        for pid, row in players.items():
            if (sent := forecasts[qid].get(pid)) is None:
                if o.status == "settled" and _active(ctx, pid, lock):
                    row["skips"].append(qid)
                    row["n"] += 1
                continue
            entry = {k: sent[k] for k in ("low", "median", "high")}
            if naive is None:
                entry |= {"score": None, "points": 0.0}
            else:
                try:
                    r = score(Forecast(**entry), naive, o.value, q["scale"])
                except ValueError as exc:
                    raise Refused(f"{turn}: {pid}'s Forecast for {qid}: {exc}") from exc
                entry |= {"score": r.score, "points": r.points}
                row["n"] += 1
                row["points"] += r.points
            row["forecasts"][qid] = entry
    return {"turn": turn, "lock_at": instant(lock), "questions": questions, "players": dict(sorted(players.items()))}


def _active(ctx: Context, pid: str, lock: datetime) -> bool:
    """A Player who retired or was deleted before a Lock accrues no skips for it (#24 item 20)."""
    ended = ctx.ended.get(pid)
    return ended is None or ended >= lock


def _outcome(ctx: Context, turn: str, q: dict, base: Mapping[str, dict], lock: datetime) -> Outcome:
    """What the Question's files say at `ctx.now`. A snapshot fetched after `now` is not there yet,
    an erratum waits for the first Print's snapshot it corrects, and a Void the operator declared
    waits for the Release time, so a file written early settles nothing early."""
    qid = q["id"]
    if qid not in base:
        raise Refused(f"{turn}: baselines.json lacks {qid}; run turn baselines --now {instant(lock)}")
    entry = base[qid]
    snap = read_snapshot(ctx.data, turn, qid)
    if snap is not None and instant_of(snap["fetched_at"], f"{qid} fetched_at") > ctx.now:
        snap = None
    void = ctx.voids.get(qid)
    if void is not None and instant_of(q["release"]["at"], qid) > ctx.now:
        void = None
    erratum = ctx.errata.get(qid) if snap is not None else None
    outcome = resolve(entry, snap, void, erratum)
    if "void" not in entry:
        _verify(ctx, q, entry, snap, lock, corrected=void is not None or erratum is not None)
    return outcome


def _verify(ctx: Context, q: dict, entry: dict, snap: dict | None, lock: datetime, corrected: bool) -> None:
    qid = q["id"]
    led = ctx.ledgers.get(q["series"]["id"])
    verify_baselines(qid, entry, q, led, lock)
    if snap is not None and not corrected:
        verify_print(qid, snap, led, lock, led.series.cadence.period(q["period"]))


def _question_doc(q: dict, base: dict, o: Outcome) -> dict:
    doc = {"id": q["id"], "series": q["series"]["id"], "period": q["period"], "scale": q["scale"], "status": o.status}
    if o.status == "settled":
        doc["print"] = o.value
    if o.status == "void":
        doc["void"] = o.void
    if o.notice is not None:
        doc["errata"] = o.notice
    if "naive" in base:
        doc["naive"] = {"value": base["naive"]["value"], "score": None, "points": 0.0}
        doc["spread"] = {**base["spread"], "score": None, "points": 0.0}
    return doc
