"""Score and Points, per ticket #5. A Void Print scores nothing and earns 0 Points."""

from __future__ import annotations

from dataclasses import dataclass

from .model import Forecast


@dataclass(frozen=True)
class Result:
    score: float | None
    score_naive: float | None
    points: float


def wis(f: Forecast, y: float) -> float:
    return (2 / 3) * (0.5 * abs(y - f.median) + 0.1 * (f.high - f.low) + max(f.low - y, 0.0) + max(y - f.high, 0.0))


def points(score_naive: float, score_player: float, scale: float) -> float:
    return 100 * (score_naive - score_player) / scale


def settle(f: Forecast, naive: Forecast, y: float | None, scale: float) -> Result:
    """Score `f` against the Print `y`, where None means the Print is Void."""
    if y is None:
        return Result(None, None, 0.0)
    score, score_naive = wis(f, y), wis(naive, y)
    return Result(score, score_naive, points(score_naive, score, scale))
