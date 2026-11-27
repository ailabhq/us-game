"""Regenerate the game fixtures: tests/fixtures/game/scoring_cases.json and the ledgers in tests/fixtures/game/ledger/.

    python3 tests/make_game_fixtures.py

The scoring cases are computed here in exact fractions from the formulas in ticket #5, not by
game.scoring, so tests/game/test_scoring.py and P16's scoring.test.js check the code against an
independent answer. Only rerun this on purpose.
"""

from __future__ import annotations

import hashlib
import json
import random
import sys
from datetime import UTC, date, datetime, time, timedelta
from fractions import Fraction
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from game.ledger import Ledger, path_for  # noqa: E402
from game.model import Adjustment, Cadence, Evidence, Month, Place, Print, Series, Week  # noqa: E402

FIXTURES = Path(__file__).parent / "fixtures" / "game"

CASES = [
    ("point forecast hits the Print", "4.3", "4.3", "4.3", "4.3", "4.5", "0.15"),
    ("point forecast, Print above", "4.1", "4.1", "4.1", "4.3", "4.4", "0.15"),
    ("point forecast, Print below", "4.5", "4.5", "4.5", "4.3", "4.2", "0.15"),
    ("point forecast equal to Naive", "4.4", "4.4", "4.4", "4.3", "4.4", "0.15"),
    ("point forecast on claims", "23000", "23000", "23000", "23563", "22000", "1800"),
    ("caught range, ticket #5 result card", "4.1", "4.2", "4.4", "4.3", "4.5", "0.15"),
    ("caught range, centred", "4.0", "4.3", "4.6", "4.3", "4.5", "0.15"),
    ("caught range, Print on the low", "4.3", "4.5", "4.7", "4.3", "4.5", "0.15"),
    ("caught range, Print on the high", "3.9", "4.1", "4.3", "4.3", "4.5", "0.15"),
    ("caught range, very wide", "2.0", "4.3", "6.0", "4.3", "4.5", "0.15"),
    ("caught range, narrow", "4.25", "4.3", "4.35", "4.3", "4.5", "0.15"),
    ("miss below, ticket #24 result card", "2.470", "2.501", "2.540", "2.445", "2.511", "0.034"),
    ("miss below", "4.5", "4.6", "4.8", "4.3", "4.4", "0.15"),
    ("miss below, far", "100", "110", "120", "80", "95", "10"),
    ("miss above", "3.9", "4.0", "4.1", "4.3", "4.2", "0.15"),
    ("miss above, gasoline", "2.300", "2.350", "2.400", "2.445", "2.400", "0.030"),
    ("miss above, far", "10000", "11000", "12000", "23563", "22000", "1500"),
    ("lopsided range, median near the high", "4.0", "4.3", "4.4", "4.35", "4.5", "0.15"),
    ("lopsided range, median near the low", "4.2", "4.21", "4.9", "4.6", "4.5", "0.15"),
    ("lopsided range missed above", "4.0", "4.39", "4.4", "4.5", "4.3", "0.15"),
    ("lopsided range missed below", "4.2", "4.21", "4.9", "4.1", "4.3", "0.15"),
    ("negative values caught", "-1.5", "-1.0", "-0.5", "-1.2", "-0.8", "0.4"),
    ("scale at the 1-decimal floor", "3.5", "3.5", "3.6", "3.5", "3.5", "0.1"),
    ("Print equal to Naive, point forecast on it", "3.7", "3.7", "3.7", "3.7", "3.7", "0.2"),
    ("Spread-shaped range, low on Naive", "4.4", "4.4", "4.7", "4.6", "4.4", "0.15"),
    ("permits, whole units", "40", "52", "70", "61", "48", "9.5"),
    ("gasoline, 3 decimals", "2.950", "3.010", "3.080", "3.042", "2.998", "0.041"),
    ("payrolls in thousands", "18200.5", "18250.0", "18300.2", "18321.4", "18240.1", "25.3"),
    ("scale at the 3-decimal floor", "3.000", "3.001", "3.002", "3.001", "3.003", "0.001"),
    ("range far wider than Naive's miss", "0", "5", "10", "4.3", "4.3", "0.15"),
    ("Void, footnote X", "4.1", "4.2", "4.4", None, "4.5", "0.15"),
    ("Void, point forecast", "4.3", "4.3", "4.3", None, "4.5", "0.15"),
    ("Void, suppressed (D)", "40", "52", "70", None, "48", "9.5"),
]

VOID_REASONS = {"Void, footnote X": "footnote X", "Void, point forecast": "footnote X", "Void, suppressed (D)": "(D)"}


def _wis(low: Fraction, median: Fraction, high: Fraction, y: Fraction) -> Fraction:
    alpha = Fraction(1, 5)
    interval = (high - low) + 2 / alpha * max(low - y, 0) + 2 / alpha * max(y - high, 0)
    return (Fraction(1, 2) * abs(y - median) + alpha / 2 * interval) / Fraction(3, 2)


def _number(text: str) -> float | int:
    f = Fraction(text)
    return int(f) if f.denominator == 1 and "." not in text else float(f)


def scoring_cases() -> dict:
    cases = []
    for name, low, median, high, y, naive, scale in CASES:
        case = {"name": name, "low": _number(low), "median": _number(median), "high": _number(high)}
        case |= {"print": None if y is None else _number(y), "naive": _number(naive), "scale": _number(scale)}
        if y is None:
            case |= {"void": VOID_REASONS[name], "score": None, "score_naive": None, "points": 0}
        else:
            yf, nf = Fraction(y), Fraction(naive)
            score = _wis(Fraction(low), Fraction(median), Fraction(high), yf)
            score_naive = _wis(nf, nf, nf, yf)
            pts = 100 * (score_naive - score) / Fraction(scale)
            case |= {"score": float(score), "score_naive": float(score_naive), "points": float(pts)}
        cases.append(case)
    return {
        "about": "WIS Score and Points per ticket #5, computed in exact fractions by tests/make_game_fixtures.py. "
        "naive is Naive's point value. A null print is a Void Print: no Score and 0 Points.",
        "cases": cases,
    }


def _series(sid: str, kind: str, place: str, state: str, unit: str, decimals: int, adj: Adjustment, cadence: Cadence) -> Series:
    week_ends = "Saturday" if cadence is Cadence.WEEKLY else None
    return Series(sid, "fixture", Place(kind, sid.lower(), place, state), unit, decimals, adj, cadence, 1_000_000, week_ends=week_ends)


def _months(first: Month, last: Month) -> list[Month]:
    out = [first]
    while out[-1] < last:
        out.append(out[-1].next())
    return out


def _seen_monthly(m: Month) -> datetime:
    nxt = m.next()
    return datetime(nxt.year, nxt.month, 20, 15, 0, tzinfo=UTC)


def _seen_weekly(w: Week) -> datetime:
    return datetime.combine(w.ending + timedelta(days=6), time(14, 0), tzinfo=UTC)


def _print(s: Series, period, value: float | None, seen: datetime, void: str | None = None) -> Print:
    digest = hashlib.sha256(f"{s.id}|{period}|{value}|{void}".encode()).hexdigest()
    evidence = Evidence(f"https://example.invalid/fixture/{s.id}/{period}", digest, seen)
    return Print(s.id, period, value, void, f"fixture-{period}", seen, evidence)


def _write(s: Series, prints: list[Print]) -> None:
    led = Ledger(s)
    for p in prints:
        led.record(p)
    led.save(path_for(FIXTURES / "ledger", s.id))


SEASON = [0.6, 0.5, 0.3, 0.0, -0.2, 0.3, 0.4, 0.2, -0.1, -0.3, -0.2, 0.1]


def ledgers() -> None:
    rng = random.Random(2026)
    months = _months(Month(2019, 1), Month(2026, 11))

    s = _series("FX-NSA-M", "metro", "Fixture City, OH", "OH", "percent", 1, Adjustment.NSA, Cadence.MONTHLY)
    level, prints = 4.2, []
    for m in months:
        level += rng.uniform(-0.15, 0.15)
        if m == Month(2025, 10):
            prints.append(_print(s, m, None, _seen_monthly(m), void="footnote X"))
        else:
            prints.append(_print(s, m, round(level + SEASON[m.month - 1], 1), _seen_monthly(m)))
    _write(s, prints)

    s = _series("FX-SA-M", "state", "Fixture State", "OH", "percent", 1, Adjustment.SA, Cadence.MONTHLY)
    level, prints = 4.0, []
    for m in months:
        level += rng.uniform(-0.3, 0.3)
        prints.append(_print(s, m, round(level, 1), _seen_monthly(m)))
    _write(s, prints)

    s = _series("FX-NSA-W", "state", "Fixture State", "OH", "claims", 0, Adjustment.NSA, Cadence.WEEKLY)
    prints, ending = [], date(2023, 1, 7)
    while ending <= date(2026, 11, 28):
        w = Week(ending)
        week_of_year = ending.timetuple().tm_yday / 7
        seasonal = 1500 if week_of_year < 3 or week_of_year > 51 else 400 if 26 <= week_of_year < 29 else 0
        prints.append(_print(s, w, float(5000 + seasonal + rng.randint(-300, 300)), _seen_weekly(w)))
        ending += timedelta(days=7)
    _write(s, prints)

    s = _series("FX-SA-SHORT", "state", "Fixture State", "OH", "percent", 1, Adjustment.SA, Cadence.MONTHLY)
    level, prints = 4.0, []
    for m in _months(Month(2023, 11), Month(2026, 10)):
        level += rng.uniform(-0.2, 0.2)
        prints.append(_print(s, m, round(level, 1), _seen_monthly(m)))
    _write(s, prints)

    s = _series("FX-SA-UP", "state", "Fixture State", "OH", "thousands of jobs", 1, Adjustment.SA, Cadence.MONTHLY)
    level, prints = 5000.0, []
    for m in months:
        level = round(level + rng.choice([0.1, 0.2, 0.3, 0.4, 0.5]) * 10, 1)
        prints.append(_print(s, m, level, _seen_monthly(m)))
    _write(s, prints)

    s = _series("FX-SA-FLAT", "state", "Fixture State", "OH", "percent", 1, Adjustment.SA, Cadence.MONTHLY)
    _write(s, [_print(s, m, 3.5, _seen_monthly(m)) for m in months])


def main() -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    (FIXTURES / "scoring_cases.json").write_text(json.dumps(scoring_cases(), indent=1) + "\n", encoding="utf-8")
    ledgers()


if __name__ == "__main__":
    main()
