"""League: Standing, rank, Titles, Governors and Golden ages, per #13, #19 point 7 and #24 items 21 and 22.

Files under the data folder, default web/data/game:
  turns/<turn>/scores.json   read for every Turn, in Turn order
  turns/<turn>/packet.json   read for the state of each Question's place, which a metro takes from its
                             principal city (the packet's `series.place.state`)
  players.json               read, the Worker's export
  sanctions.json             [{"player", "action": "relabel" | "exclude", "reason"}], read; a missing one
                             reads as empty. Sits directly under the data folder; one under turns/ is refused
  league.json                written: the League table, the Baselines and each state's Governor
  records/<player>.json      written: every Question a Player settled, skipped or saw voided, and calibration
  turns/<turn>/changes.json  written: what that Turn's Prints changed in Titles, Governors and Golden ages

`build` is a pure function of those inputs, so `run` twice writes nothing the second time. The
scenarios folder is never read. A Turn counts in Standing through its settled Questions only, so a
Print that has not landed changes nothing, and a Question counts once, in the Turn that owns it.
Only a Turn whose Questions are all settled or Void can start or end a Golden age, and the first
Turn that is not complete holds every later Turn back.

A Player is listed once a dump holds a Forecast of theirs, which is when their scores.json row begins.
Rank orders Players by Standing, then more Questions, then the earlier first Turn, then id, so it is
a total order. The same order picks the Title percentiles and the Governor's ties.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from itertools import chain
from pathlib import Path

from .settlement import Refused, packets, read_json, refuse_misplaced, write_json

PROVISIONAL_BELOW = 30
GOVERNOR_MIN_N = 5
GOLDEN_AGE_TURNS = 3
DECIMALS = 9

SETTLER, CHIEFTAIN, WARLORD, PRINCE, KING, EMPEROR, IMMORTAL, DEITY = (
    "Settler", "Chieftain", "Warlord", "Prince", "King", "Emperor", "Immortal", "Deity")
TOP_SHARES = ((3, IMMORTAL), (10, EMPEROR), (25, KING))

KINDS = ("human", "agent")
ACTIONS = ("relabel", "exclude")
PLAYER_ID = re.compile(r"[0-9A-Za-z_-]{1,64}")


@dataclass(frozen=True)
class Player:
    id: str
    name: str
    kind: str
    owner: str | None
    operator_run: bool
    retired: bool


@dataclass(frozen=True)
class Sanctions:
    relabelled: Mapping[str, str] = field(default_factory=dict)
    excluded: Mapping[str, str] = field(default_factory=dict)


class Tally:
    __slots__ = ("points", "n", "first")

    def __init__(self) -> None:
        self.points = 0.0
        self.n = 0
        self.first: str | None = None


@dataclass
class Account:
    first_turn: str
    points: float = 0.0
    n: int = 0
    run: int = 0
    since: str | None = None
    hits: int = 0
    tries: int = 0
    entries: list[tuple] = field(default_factory=list)


@dataclass
class League:
    table: dict
    changes: dict[str, dict]
    accounts: dict[str, Account]

    def records(self) -> Iterator[tuple[str, dict]]:
        for pid, a in self.accounts.items():
            yield pid, {"player": pid, "calibration": {"k": a.hits, "n": a.tries},
                        "questions": [_entry(e) for e in a.entries]}


def standing(points: float, n: int, at_least: int) -> float:
    return round(points / max(n, at_least), DECIMALS) + 0.0


def _entry(e: tuple) -> dict:
    result, turn, qid, state = e[:4]
    doc = {"turn": turn, "question": qid, "state": state, "result": result}
    if result == "settled":
        doc |= dict(zip(("low", "median", "high", "print", "score", "points"), e[4:], strict=True))
    elif result == "void":
        doc |= dict(zip(("low", "median", "high"), e[4:], strict=True)) | {"points": 0.0}
    else:
        doc["points"] = 0.0
    return doc


def build(scores: Iterable[tuple[str, dict]], players: Mapping[str, Player], sanctions: Sanctions,
          states: Mapping[str, str | None]) -> League:
    """`scores` is each Turn's scores.json in ascending Turn order, read one at a time. `states` maps
    every Question id to the state its place counts toward, or None."""
    builder = _Builder(players, sanctions, states)
    for turn, doc in scores:
        builder.add(turn, doc)
    return builder.finish()


class _Builder:
    def __init__(self, players: Mapping[str, Player], sanctions: Sanctions, states: Mapping[str, str | None]) -> None:
        self.players, self.sanctions, self.states = players, sanctions, states
        self.excluded = frozenset(sanctions.excluded)
        self.accounts: dict[str, Account] = {}
        self.by_state: dict[str, dict[str, Tally]] = {}
        self.governors: dict[str, str] = {}
        self.titles: dict[str, str] = {}
        self.ranks: dict[str, int] = {}
        self.naive = self.spread = 0.0
        self.settled = 0
        self.halted = False
        self.last: str | None = None
        self.changes: dict[str, dict] = {}
        self.settled_in: dict[str, str] = {}

    def add(self, turn: str, doc: dict) -> None:
        if self.last is not None and turn <= self.last:
            raise ValueError(f"Turn {turn} came after {self.last}; Turns must be added in ascending order")
        self.last = turn
        status, state, printed = {}, {}, {}
        for q in doc["questions"]:
            qid = q["id"]
            if qid not in self.states:
                raise Refused(f"{turn}: no packet holds {qid}, so its state is unknown")
            status[qid], state[qid] = q["status"], self.states[qid]
            if q["status"] == "settled":
                if (first := self.settled_in.setdefault(qid, turn)) != turn:
                    raise Refused(f"{qid} is settled in both {first} and {turn}; a Question counts once, in the Turn that owns it")
                printed[qid] = q["print"]
                self.settled += 1
                self.naive += q["naive"]["points"]
                self.spread += q["spread"]["points"]
        turn_points = {}
        for pid, row in doc["players"].items():
            if pid not in self.players:
                raise Refused(f"{turn}: scores.json scores {pid}, whom players.json does not list")
            acct = self.accounts.setdefault(pid, Account(turn))
            counted = self._record(turn, pid, acct, row, status, state, printed)
            if counted != row["n"]:
                raise Refused(f"{turn}: {pid}'s n is {row['n']}, but its settled Forecasts and skips are {counted}")
            acct.points += row["points"]
            acct.n += counted
            turn_points[pid] = row["points"]
        started, ended = self._golden_ages(turn, status, turn_points)
        titles = self._ladder(standing(self.spread, self.settled, PROVISIONAL_BELOW))
        touched = sorted({s for qid in printed if (s := state[qid]) is not None})
        self.changes[turn] = {
            "turn": turn,
            "titles": [{"player": pid, "from": self.titles.get(pid, SETTLER), "to": t}
                       for pid, t in titles.items() if self.titles.get(pid, SETTLER) != t],
            "governors": self._governors(touched),
            "golden_ages": {"started": started, "ended": ended},
        }
        self.titles = titles

    def _record(self, turn: str, pid: str, acct: Account, row: dict, status: dict, state: dict, printed: dict) -> int:
        entries, n = [], 0
        for qid, e in row["forecasts"].items():
            if qid not in status:
                raise Refused(f"{turn}: {pid} has a Forecast on {qid}, which the Turn does not list")
            if status[qid] == "settled":
                n += 1
                acct.tries += 1
                acct.hits += e["low"] <= printed[qid] <= e["high"]
                self._tally(state[qid], pid, turn, e["points"], forecast=True)
                entries.append(("settled", turn, qid, state[qid], e["low"], e["median"], e["high"], printed[qid],
                                e["score"], e["points"]))
            elif status[qid] == "void":
                entries.append(("void", turn, qid, state[qid], e["low"], e["median"], e["high"]))
        for qid in row["skips"]:
            if status.get(qid) != "settled":
                raise Refused(f"{turn}: {pid} skipped {qid}, which the Turn does not hold as settled")
            n += 1
            self._tally(state[qid], pid, turn, 0.0, forecast=False)
            entries.append(("skip", turn, qid, state[qid]))
        acct.entries.extend(sorted(entries, key=lambda e: e[2]))
        return n

    def _tally(self, state: str | None, pid: str, turn: str, points: float, forecast: bool) -> None:
        if state is None:
            return
        place = self.by_state.setdefault(state, {})
        t = place.get(pid)
        if t is None:
            t = place[pid] = Tally()
        t.points += points
        t.n += 1
        if forecast and t.first is None:
            t.first = turn

    def _golden_ages(self, turn: str, status: Mapping[str, str], turn_points: Mapping[str, float]) -> tuple[list, list]:
        started, ended = [], []
        if self.halted or any(s == "pending" for s in status.values()):
            self.halted = True
            return started, ended
        for pid, a in self.accounts.items():
            if round(turn_points.get(pid, 0.0), DECIMALS) > 0:
                a.run += 1
                if a.run == 1:
                    a.since = turn
                if a.run == GOLDEN_AGE_TURNS:
                    started.append({"player": pid, "since": a.since})
            else:
                if a.run >= GOLDEN_AGE_TURNS:
                    ended.append({"player": pid, "turns": a.run})
                a.run, a.since = 0, None
        return started, ended

    def _ladder(self, spread: float) -> dict[str, str]:
        """Ranks every Player who is not Excluded and returns each one's Title. `floor` is Spread's Standing,
        or 0 when that is below 0. It splits Warlord from Prince and bounds the pool for King, Emperor and
        Immortal, which holds the Players with a Standing above it. So with Spread below 0, a Player with
        a Standing under 0 is never King, Emperor or Immortal (#13 point 2, amended). Deity is the top
        Player whatever their Standing."""
        floor = max(spread, 0.0)
        accounts = self.accounts
        stand = {pid: standing(a.points, a.n, PROVISIONAL_BELOW) for pid, a in accounts.items() if pid not in self.excluded}
        ranked = sorted(stand, key=lambda p: (-stand[p], -accounts[p].n, accounts[p].first_turn, p))
        self.ranks = {pid: i for i, pid in enumerate(ranked, 1)}
        settled = [p for p in ranked if accounts[p].n >= PROVISIONAL_BELOW]
        above = [p for p in settled if stand[p] > floor]
        titles = {}
        for pid in ranked:
            if accounts[pid].n < PROVISIONAL_BELOW:
                titles[pid] = SETTLER
            elif stand[pid] < 0:
                titles[pid] = CHIEFTAIN
            elif stand[pid] <= floor:
                titles[pid] = WARLORD
            else:
                titles[pid] = PRINCE
        for i, pid in enumerate(above, 1):
            for share, title in TOP_SHARES:
                if i * 100 <= share * len(above):
                    titles[pid] = title
                    break
        if settled:
            titles[settled[0]] = DEITY
        return titles

    def _governors(self, states: list[str]) -> list[dict]:
        changed = []
        for state in states:
            best, holder = None, None
            for pid, t in self.by_state.get(state, {}).items():
                if pid in self.excluded or t.n < GOVERNOR_MIN_N:
                    continue
                s = standing(t.points, t.n, GOVERNOR_MIN_N)
                key = (-s, -t.n, t.first or "", pid)
                if s > 0 and (best is None or key < best):
                    best, holder = key, pid
            before = self.governors.get(state)
            if holder != before:
                changed.append({"state": state, "player": holder, "from": before})
                if holder is None:
                    del self.governors[state]
                else:
                    self.governors[state] = holder
        return changed

    def finish(self) -> League:
        governs: dict[str, list[str]] = {}
        for state, pid in sorted(self.governors.items()):
            governs.setdefault(pid, []).append(state)
        rows = [self._row(pid, a, governs.get(pid, [])) for pid, a in self.accounts.items()]
        rows.sort(key=lambda r: (r["rank"] is None, r["rank"] or 0, -r["standing"], r["id"]))
        table = {
            "through": self.last,
            "baselines": [
                {"id": "naive", "name": "Naive", "kind": "baseline", "points": round(self.naive, DECIMALS) + 0.0,
                 "n": self.settled, "standing": standing(self.naive, self.settled, PROVISIONAL_BELOW)},
                {"id": "spread", "name": "Spread", "kind": "baseline", "points": round(self.spread, DECIMALS) + 0.0,
                 "n": self.settled, "standing": standing(self.spread, self.settled, PROVISIONAL_BELOW)},
            ],
            "players": rows,
            "governors": {s: {"player": pid, "n": (t := self.by_state[s][pid]).n,
                              "standing": standing(t.points, t.n, GOVERNOR_MIN_N)}
                          for s, pid in sorted(self.governors.items())},
        }
        return League(table, self.changes, self.accounts)

    def _row(self, pid: str, a: Account, governs: list[str]) -> dict:
        p, excluded = self.players[pid], pid in self.excluded
        row = {
            "id": pid,
            "name": p.name,
            "kind": "human" if pid in self.sanctions.relabelled else p.kind,
            "owner": p.owner,
            "operator_run": p.operator_run,
            "retired": p.retired,
            "points": round(a.points, DECIMALS) + 0.0,
            "n": a.n,
            "standing": standing(a.points, a.n, PROVISIONAL_BELOW),
            "provisional": a.n < PROVISIONAL_BELOW,
            "rank": None if excluded else self.ranks[pid],
            "title": None if excluded else self.titles[pid],
            "excluded": excluded,
            "governs": governs,
            "golden_age": {"since": a.since, "turns": a.run} if a.run >= GOLDEN_AGE_TURNS else None,
        }
        notes = [{"action": a, "reason": found[pid]}
                 for a, found in (("relabel", self.sanctions.relabelled), ("exclude", self.sanctions.excluded)) if pid in found]
        if notes:
            row["sanctions"] = notes
        return row


def read_players(data: Path) -> dict[str, Player]:
    path = data / "players.json"
    if not path.exists():
        raise Refused(f"{path} is missing; run players export before league build")
    doc = read_json(path)
    if not isinstance(doc, dict) or not isinstance(doc.get("players"), list):
        raise Refused(f'{path}: expected {{"players": [...]}}')
    rows: dict[str, dict] = {}
    for row in doc["players"]:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not PLAYER_ID.fullmatch(row["id"]):
            raise Refused(f"{path}: every Player is an object with an id of letters, digits, '-' and '_'")
        if row["id"] in rows:
            raise Refused(f"{path}: Player {row['id']} appears twice")
        if row.get("kind") not in KINDS or not isinstance(row.get("display_name"), str):
            raise Refused(f"{path}: {row['id']} needs a kind of human or agent and a text display_name")
        if row.get("owner_id") is not None and not isinstance(row["owner_id"], str):
            raise Refused(f"{path}: {row['id']}: owner_id is the text id of the owner, or null")
        rows[row["id"]] = row
    return {
        pid: Player(pid, r["display_name"], r["kind"], rows[r["owner_id"]]["display_name"] if r.get("owner_id") in rows else None,
                    bool(r.get("operator_run")), bool(r.get("retired_at")))
        for pid, r in rows.items()
    }


def read_sanctions(data: Path, players: Mapping[str, Player]) -> Sanctions:
    refuse_misplaced(data, "sanctions.json")
    path = data / "sanctions.json"
    if not path.exists():
        return Sanctions()
    doc = read_json(path)
    if not isinstance(doc, list):
        raise Refused(f"{path}: expected a list of objects")
    found: dict[str, dict[str, str]] = {a: {} for a in ACTIONS}
    for d in doc:
        if not isinstance(d, dict) or set(d) != {"player", "action", "reason"}:
            raise Refused(f"{path}: every entry is an object with the keys player, action and reason")
        pid, action, reason = d["player"], d["action"], d["reason"]
        if not isinstance(pid, str):
            raise Refused(f"{path}: player {pid!r} is not an id; player is the text id of a Player in players.json")
        if action not in ACTIONS:
            raise Refused(f"{path}: {pid}: action {action!r} is not relabel or exclude")
        if not isinstance(reason, str) or not reason.strip():
            raise Refused(f"{path}: {pid}: a sanction gives its reason")
        if pid not in players:
            raise Refused(f"{path}: {pid} is not a Player in players.json")
        if action == "relabel" and players[pid].kind != "agent":
            raise Refused(f"{path}: {pid}: only an agent is relabelled, and it becomes human")
        if pid in found[action]:
            raise Refused(f"{path}: {pid} has two {action} entries")
        found[action][pid] = reason
    return Sanctions(found["relabel"], found["exclude"])


def question_states(data: Path) -> dict[str, str | None]:
    states: dict[str, str | None] = {}
    for turn, held in packets(data).items():
        for q in held["questions"]:
            series = q.get("series")
            place = series.get("place") if isinstance(series, dict) else None
            if not isinstance(place, dict) or "state" not in place or not isinstance(place["state"], str | None):
                raise Refused(f"{data / 'turns' / turn / 'packet.json'}: {q.get('id')} has no series.place.state, "
                              "which is a state code or null")
            states[q["id"]] = place["state"]
    return states


def _scores(data: Path) -> Iterator[tuple[str, dict]]:
    for path in sorted((data / "turns").glob("*/scores.json")):
        doc = read_json(path)
        if not isinstance(doc, dict) or doc.get("turn") != path.parent.name:
            raise Refused(f"{path}: expected the scores.json of {path.parent.name}")
        yield path.parent.name, doc


@dataclass(frozen=True)
class Written:
    players: int
    turns: int
    governors: int
    table: bool
    records: int
    changes: int


def run(data: Path) -> Written | None:
    """Reads players.json and sanctions.json, then every scores.json, and writes the League files. A bad
    players.json or sanctions.json is refused even before a Turn has scores. None when no Turn has scores yet."""
    players = read_players(data)
    sanctions = read_sanctions(data, players)
    turns = _scores(data)
    first = next(turns, None)
    if first is None:
        return None
    league = build(chain([first], turns), players, sanctions, question_states(data))
    wrote_table = write_json(data / "league.json", league.table)
    records = sum(write_json(data / "records" / f"{pid}.json", doc) for pid, doc in league.records())
    changes = sum(write_json(data / "turns" / turn / "changes.json", doc) for turn, doc in league.changes.items())
    return Written(len(league.table["players"]), len(league.changes), len(league.table["governors"]), wrote_table,
                   records, changes)
