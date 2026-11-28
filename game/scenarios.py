"""Scenarios (#17): a past week rebuilt as it stood at its Lock and frozen as a packet.

A packet lives at web/data/game/scenarios/<id>.json, and index.json lists them all. It has the
shape of a Turn packet, so the browser reads each Question as it reads a real one: Series, period,
Release, `scale`, Naive, Spread and the first-Print history seen at the Lock. A Question also
carries its `print`, the first Print that settles it, and a one-line `happened`.

The Release of a Question is the instant the ledger first saw its Print, the Turn is the ET week
holding that instant, and the Lock is that Turn's Monday 00:00 ET. Naive, Spread and `scale` come
from `baselines.baselines` on the ledger as of the Lock, exactly as `turn baselines` reads it.
Every Release is checked against the agency's archive when the packet is built. Packets are built
by hand with `python3 -m game scenario build <id>` and never rebuilt automatically.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path

from . import baselines as bl
from . import settlement, turns
from .clock import ET, lock_at, turn_id
from .ledger import Ledger, path_for
from .model import Period, Print, Series
from .sources import _bls, dol_claims, eia


class Refused(Exception):
    pass


@dataclass(frozen=True)
class Pick:
    """One Question. `happened` is a template over the figures `_figures` names."""

    series_id: str
    period: str
    happened: str


@dataclass(frozen=True)
class Scenario:
    id: str
    title: str
    brief: str
    picks: tuple[Pick, ...]


SCENARIOS = (
    Scenario(
        "warmup-2019",
        "Warm-up 2019",
        "A quiet week in May 2019: two state unemployment rates and two gasoline prices.",
        (
            Pick("LASST390000000000003", "2019-04",
                 "Ohio's rate came in at {print}% against Naive's {naive}%, inside Spread's range of {low}% to {high}%."),
            Pick("LASST480000000000003", "2019-04",
                 "Texas printed {print}% against Naive's {naive}%. Spread's range ran from {low}% to {high}%."),
            Pick("EIA-CA", "2019-05-13",
                 "California regular gasoline cost ${print} a gallon, within a cent of Naive's ${naive}."),
            Pick("EIA-DENVER", "2019-05-13",
                 "Denver regular gasoline cost ${print} a gallon against Naive's ${naive}."),
        ),
    ),
    Scenario(
        "lockdown-claims-2020",
        "Lockdown claims 2020",
        "Initial jobless claims in four states for the week ending 21 Mar 2020, as COVID-19 closures spread.",
        (
            Pick("DOL-KS", "2020-03-21",
                 "Kansas filed {print} initial claims, up from {last} the week before. Naive expected {naive}."),
            Pick("DOL-OH", "2020-03-21",
                 "Ohio filed {print} initial claims, up from {last}, the second most of any state that week."),
            Pick("DOL-PA", "2020-03-21",
                 "Pennsylvania filed {print} initial claims, up from {last}, the most of any state that week."),
            Pick("DOL-WA", "2020-03-21",
                 "Washington filed {print} initial claims, up from {last}. Naive expected {naive}."),
        ),
    ),
    Scenario(
        "payroll-crash-2020",
        "Payroll crash 2020",
        "Total nonfarm payrolls in four states for April 2020, the first count taken after COVID-19 shutdowns took hold.",
        (
            Pick("SMS26000000000000001", "2020-04",
                 "Michigan payrolls fell to {print} thousand jobs from {last} thousand, a drop of nearly a quarter."),
            Pick("SMS32000000000000001", "2020-04",
                 "Nevada payrolls fell to {print} thousand jobs from {last} thousand."),
            Pick("SMS48000000000000001", "2020-04",
                 "Texas payrolls fell to {print} thousand jobs from {last} thousand."),
            Pick("SMS36000000000000001", "2020-04",
                 "New York payrolls fell to {print} thousand jobs from {last} thousand."),
        ),
    ),
    Scenario(
        "gas-spike-2022",
        "Gas spike 2022",
        "Regular gasoline prices for the week of 7 Mar 2022, as crude oil jumped after Russia's invasion of Ukraine.",
        (
            Pick("EIA-CA", "2022-03-07",
                 "California regular gasoline rose to ${print} a gallon from ${last}. Naive expected ${naive}."),
            Pick("EIA-TX", "2022-03-07",
                 "Texas regular gasoline rose to ${print} a gallon from ${last}. Naive expected ${naive}."),
            Pick("EIA-CHICAGO", "2022-03-07",
                 "Chicago regular gasoline rose to ${print} a gallon from ${last}. Naive expected ${naive}."),
            Pick("EIA-BOSTON", "2022-03-07",
                 "Boston regular gasoline rose to ${print} a gallon from ${last}. Naive expected ${naive}."),
        ),
    ),
)
BY_ID = {s.id: s for s in SCENARIOS}


@dataclass(frozen=True)
class Archive:
    """What the agency's own archive says about a first Print: its Release and the page that holds it."""

    release_id: str
    at: datetime
    page: str | None


def _bls_state(s: Series, target: Period, first: Print) -> Archive:
    cited = first.evidence.url if first.evidence else ""
    m = re.search(r"/news\.release/archives/\w+_(\d\d)(\d\d)(\d{4})\.htm$", cited)
    if not m:
        raise Refused(f"{s.id} {target}: the first Print cites {cited or 'no page'}, not an archived BLS news release")
    released = datetime.combine(date(int(m[3]), int(m[1]), int(m[2])), _bls.RELEASE_TIME, ET)
    return Archive(_bls.release_id("state", target), released.astimezone(UTC), cited)


def _eia(s: Series, target: Period, first: Print) -> Archive:
    release = eia.release_for(target.ending, {})
    return Archive(release.id, release.at, None)


def _dol(s: Series, target: Period, first: Print) -> Archive:
    week = target.ending
    return Archive(dol_claims.release_id(week), dol_claims.first_seen(week), dol_claims.page8_url(week))


ARCHIVES = {"bls_laus": _bls_state, "bls_ces": _bls_state, "eia": _eia, "dol_claims": _dol}


def _release(s: Series, target: Period, first: Print) -> dict:
    """The Release the ledger saw `first` at, once the agency's archive agrees on its id, its time and its page."""
    archive = ARCHIVES[s.source](s, target, first)
    wrong = []
    if first.release_id != archive.release_id:
        wrong.append(f"Release {first.release_id} where the archive says {archive.release_id}")
    if first.first_seen_at != archive.at:
        wrong.append(f"first seen {turns.instant(first.first_seen_at)} where the archive says {turns.instant(archive.at)}")
    if archive.page is not None and (first.evidence is None or first.evidence.url != archive.page):
        wrong.append(f"page {first.evidence.url if first.evidence else None} where the archive says {archive.page}")
    if wrong:
        raise Refused(f"{s.id} {target}: the ledger has " + ", ".join(wrong))
    return {"id": first.release_id, "at": turns.instant(first.first_seen_at)}


def _figures(q: dict, decimals: int) -> dict[str, str]:
    """The numbers a `happened` template may name. `last` is the newest first Print in the history. Spread's
    bounds sit halfway between two misses, so they carry one more place than the Series, which a zero drops."""
    last = next(h["value"] for h in reversed(q["history"]) if "value" in h)

    def at(x: float) -> str:
        return f"{x:,.{decimals}f}"

    def bound(x: float) -> str:
        return f"{x:,.{decimals + 1}f}".removesuffix("0").removesuffix(".")

    return {
        "print": at(q["print"]["value"]),
        "naive": at(q["naive"]["value"]),
        "last": at(last),
        "low": bound(q["spread"]["low"]),
        "high": bound(q["spread"]["high"]),
    }


def _question(pick: Pick, directory: Path) -> tuple[dict, datetime]:
    path = path_for(directory, pick.series_id)
    if not path.exists():
        raise Refused(f"no ledger for {pick.series_id} in {directory}")
    led = Ledger.load(path)
    s = led.series
    target = s.cadence.period(pick.period)
    if target not in led.versions:
        raise Refused(f"{s.id} has no Print for {target}")
    first = led.versions[target][0]
    if first.value is None or first.evidence is None:
        raise Refused(f"{s.id} {target}: a Scenario settles on a first Print with a value and its evidence")
    release = _release(s, target, first)
    lock = lock_at(turn_id(first.first_seen_at))
    try:
        q = turns.question(s, target, release, led, lock)
    except bl.Ineligible as exc:
        raise Refused(f"{s.id} {target}: no Baselines at the Lock: {exc}") from exc
    q["print"] = {"value": turns.number(first.value, s.decimals), "first_seen_at": release["at"], "url": first.evidence.url}
    q["happened"] = pick.happened.format(**_figures(q, s.decimals))
    return q, lock


def build(scenario: Scenario, directory: Path) -> dict:
    """The packet, from the ledgers in `directory`."""
    built = [_question(p, directory) for p in scenario.picks]
    locks = {lock for _, lock in built}
    if len(locks) != 1:
        raise Refused(f"{scenario.id}: its Questions lock at {len(locks)} different times, not one past week")
    (lock,) = locks
    return {
        "id": scenario.id,
        "title": scenario.title,
        "brief": scenario.brief,
        "turn": turn_id(lock),
        "lock_at": turns.instant(lock),
        "as_of": turns.instant(lock),
        "questions": [q for q, _ in built],
    }


def packet_text(packet: dict) -> str:
    """Compact JSON with one Question per line, so a reviewer reads a diff Question by Question."""

    def dump(doc) -> str:
        return json.dumps(doc, separators=(",", ":"), ensure_ascii=False)

    head = dump({k: v for k, v in packet.items() if k != "questions"})[:-1]
    rows = ",\n".join(dump(q) for q in packet["questions"])
    return f'{head},"questions":[\n{rows}\n]}}\n'


def index_text() -> str:
    listed = [{"id": s.id, "title": s.title, "brief": s.brief, "questions": len(s.picks)} for s in SCENARIOS]
    return json.dumps({"scenarios": listed}, indent=1, ensure_ascii=False) + "\n"


def build_to(name: str, ledger_dir: Path, data_dir: Path) -> tuple[Path, dict]:
    """Writes `scenarios/<name>.json` and `scenarios/index.json` under `data_dir`. A file that
    already holds the same bytes is not touched."""
    packet = build(BY_ID[name], ledger_dir)
    folder = data_dir / "scenarios"
    settlement.write_bytes(folder / f"{name}.json", packet_text(packet).encode("utf-8"))
    settlement.write_bytes(folder / "index.json", index_text().encode("utf-8"))
    return folder / f"{name}.json", packet
