"""The first-Print ledger: one JSON file per Series under web/data/game/series/.

The file holds the Series, each evidence object once under its page's sha256, and every version
of every Print, one Print per line. A Print cites its evidence by sha256. A period's first
version is its first Print. Each later version is an erratum and carries its notice URL.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from datetime import datetime
from itertools import pairwise
from pathlib import Path

from .common import instant_exact, parse_instant, write_text
from .model import WEEKDAYS, Adjustment, Cadence, Evidence, Period, Place, Print, Series, Week

LEDGER_DIR = Path(__file__).resolve().parents[1] / "web" / "data" / "game" / "series"


class Conflict(Exception):
    pass


class NoLedger(Exception):
    pass


class Refused(Exception):
    """A hand-recorded Print the ledger will not take. The message is what the operator reads."""


@dataclass
class Ledger:
    series: Series
    versions: dict[Period, list[Print]] = field(default_factory=dict)
    _evidence: dict[str, Evidence] = field(default_factory=dict, repr=False, compare=False)

    def current(self, period: Period) -> Print | None:
        found = self.versions.get(period)
        return found[-1] if found else None

    def record(self, p: Print) -> bool:
        """Add a first Print. Returns False when the ledger already holds the same reading for its period."""
        self._own(p)
        p = self._known_evidence(p)
        if p.notice is not None:
            raise ValueError(f"{p.series_id} {p.period}: a first Print carries no notice; only errata() records one")
        current = self.current(p.period)
        if current is None:
            self.versions[p.period] = [p]
            self._keep_evidence(p)
            return True
        if (current.value, current.void) == (p.value, p.void):
            return False
        raise Conflict(
            f"{p.series_id} {p.period}: the ledger holds {_reading(current)}, refusing {_reading(p)}. "
            "Only an erratum changes a Print."
        )

    def errata(self, p: Print, notice_url: str) -> None:
        self._own(p)
        p = self._known_evidence(p)
        current = self.current(p.period)
        if current is None:
            raise Conflict(f"{p.series_id} {p.period}: no Print to correct")
        if p.first_seen_at <= current.first_seen_at:
            raise Conflict(f"{p.series_id} {p.period}: an erratum must be seen after the version it corrects")
        p = replace(p, notice=notice_url)
        self.versions[p.period].append(p)
        self._keep_evidence(p)

    def as_of(self, t: datetime) -> list[Print]:
        """The latest version of each period seen at or before t, in period order."""
        seen = []
        for period in sorted(self.versions):
            known = [p for p in self.versions[period] if p.first_seen_at <= t]
            if known:
                seen.append(known[-1])
        return seen

    def _own(self, p: Print) -> None:
        if p.series_id != self.series.id:
            raise ValueError(f"Print for {p.series_id} does not belong in the {self.series.id} ledger")
        if not isinstance(p.period, self.series.cadence.period_type):
            raise ValueError(f"{p.series_id} {p.period}: not a {self.series.cadence} period")
        if isinstance(p.period, Week) and WEEKDAYS[p.period.ending.weekday()] != self.series.week_ends:
            raise ValueError(
                f"{p.series_id} {p.period}: a {WEEKDAYS[p.period.ending.weekday()]} does not end a week of this Series, "
                f"whose weeks end on {self.series.week_ends}"
            )

    def _known_evidence(self, p: Print) -> Print:
        """A file stores one evidence object per page body. A Print whose page bytes the ledger
        already holds takes the stored url and fetch time."""
        known = self._evidence.get(p.evidence.sha256) if p.evidence is not None else None
        return p if known is None or known == p.evidence else replace(p, evidence=known)

    def _keep_evidence(self, p: Print) -> None:
        if p.evidence is not None:
            self._evidence.setdefault(p.evidence.sha256, p.evidence)

    @classmethod
    def load(cls, path: Path) -> Ledger:
        doc = json.loads(path.read_text(encoding="utf-8"))
        series = _parse_series(doc["series"])
        if series.id != path.stem:
            raise ValueError(f"{path}: holds Series {series.id}")
        ledger = cls(series)
        for sha, ev in doc["evidence"].items():
            ledger._evidence[sha] = Evidence(ev["url"], sha, parse_instant(ev["fetched_at"]))
        cited = set()
        for raw in doc["prints"]:
            p = _parse_print(raw, series, ledger._evidence)
            ledger._own(p)
            ledger.versions.setdefault(p.period, []).append(p)
            if p.evidence is not None:
                cited.add(p.evidence.sha256)
        if uncited := set(ledger._evidence) - cited:
            raise ValueError(f"{path}: no Print cites evidence {', '.join(sorted(uncited))}")
        for period, versions in ledger.versions.items():
            versions.sort(key=lambda p: p.first_seen_at)
            if versions[0].notice is not None or any(v.notice is None for v in versions[1:]):
                raise ValueError(f"{path}: {period} needs one first Print, then errata that each cite a notice")
            if any(a.first_seen_at == b.first_seen_at for a, b in pairwise(versions)):
                raise ValueError(f"{path}: {period} has two versions first seen at the same instant")
        return ledger

    def save(self, path: Path) -> None:
        prints = [p for period in sorted(self.versions) for p in self.versions[period]]
        evidence = {p.evidence.sha256: p.evidence for p in prints if p.evidence is not None}
        entries = [
            f"{json.dumps(e.sha256)}: {json.dumps({'url': e.url, 'fetched_at': instant_exact(e.fetched_at)}, ensure_ascii=False)}"
            for e in sorted(evidence.values(), key=lambda e: (e.fetched_at, e.url, e.sha256))
        ]
        lines = [json.dumps(_print_json(p, self.series.decimals), ensure_ascii=False) for p in prints]
        text = (
            f'{{"series": {json.dumps(series_json(self.series), ensure_ascii=False)},\n'
            f' "evidence": {_block(entries, "{", "}")},\n'
            f' "prints": {_block(lines, "[", "]")}}}\n'
        )
        write_text(path, text)


def path_for(directory: Path, series_id: str) -> Path:
    return directory / f"{series_id}.json"


def _block(lines: list[str], open_: str, close: str) -> str:
    return f"{open_}\n  " + ",\n  ".join(lines) + f"\n {close}" if lines else open_ + close


def load_all(directory: Path) -> list[Ledger]:
    return [Ledger.load(p) for p in sorted(directory.glob("*.json"))]


def load_one(directory: Path, series_id: str) -> tuple[Path, Ledger]:
    path = path_for(directory, series_id)
    if not path.exists():
        raise NoLedger(f"no ledger for {series_id} in {directory}")
    return path, Ledger.load(path)


def record_manual(path: Path, led: Ledger, period: str, value: float, release: str, now: datetime) -> tuple[Period, bool]:
    """Adds a first Print by hand, seen at `now`, and saves the file when it is new. Returns the period and whether the
    ledger took it: False when it already holds that reading. A period it cannot read, or a reading it refuses, is
    Refused."""
    try:
        parsed = led.series.cadence.period(period)
    except ValueError as exc:
        raise Refused(str(exc)) from exc
    try:
        added = led.record(Print(led.series.id, parsed, value, None, release, now))
    except (Conflict, ValueError) as exc:
        raise Refused(f"refused: {exc}") from exc
    if added:
        led.save(path)
    return parsed, added


def _reading(p: Print) -> str:
    return f"Void ({p.void})" if p.value is None else repr(p.value)


def series_json(s: Series) -> dict:
    out = {
        "id": s.id,
        "source": s.source,
        "place": {"kind": s.place.kind, "id": s.place.id, "name": s.place.name, "state": s.place.state},
        "unit": s.unit,
        "decimals": s.decimals,
        "adjustment": str(s.adjustment),
        "cadence": str(s.cadence),
        "population": s.population,
    }
    if s.discontinued is not None:
        out["discontinued"] = s.discontinued
    if s.week_ends is not None:
        out["week_ends"] = s.week_ends
    return out


def _parse_series(d: dict) -> Series:
    return Series(
        id=d["id"],
        source=d["source"],
        place=Place(**d["place"]),
        unit=d["unit"],
        decimals=int(d["decimals"]),
        adjustment=Adjustment(d["adjustment"]),
        cadence=Cadence(d["cadence"]),
        population=int(d["population"]),
        discontinued=d.get("discontinued"),
        week_ends=d.get("week_ends"),
    )


def _print_json(p: Print, decimals: int) -> dict:
    out: dict = {"period": str(p.period)}
    if p.value is None:
        out["void"] = p.void
    else:
        out["value"] = int(p.value) if decimals == 0 and p.value == int(p.value) else p.value
    out["release"] = p.release_id
    out["first_seen_at"] = instant_exact(p.first_seen_at)
    if p.evidence is not None:
        out["evidence"] = p.evidence.sha256
    if p.notice is not None:
        out["notice"] = p.notice
    return out


def _parse_print(d: dict, series: Series, evidence: dict[str, Evidence]) -> Print:
    sha = d.get("evidence")
    if sha is not None and sha not in evidence:
        raise ValueError(f"{series.id} {d['period']}: cites evidence {sha}, which the file does not hold")
    return Print(
        series_id=series.id,
        period=series.cadence.period(d["period"]),
        value=float(d["value"]) if "value" in d else None,
        void=d.get("void"),
        release_id=d["release"],
        first_seen_at=parse_instant(d["first_seen_at"]),
        evidence=evidence[sha] if sha is not None else None,
        notice=d.get("notice"),
    )
