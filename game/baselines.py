"""Naive, Spread and `scale`, per tickets #5 and #14 and #24 item 6."""

from __future__ import annotations

import statistics
from collections.abc import Iterable
from dataclasses import dataclass

from .model import Adjustment, Forecast, Period, Print, Series

WINDOW = 36
YEARS_BACK = 3


class Ineligible(Exception):
    pass


@dataclass(frozen=True)
class Naive:
    value: float
    period: Period
    stretch: tuple[Period, Period] | None

    @property
    def seasonal_year(self) -> int | None:
        return self.stretch[1].year if self.stretch else None


@dataclass(frozen=True)
class Baselines:
    target: Period
    naive: Naive
    spread: Forecast
    scale: float


def printed(prints: Iterable[Print]) -> dict[Period, float]:
    return {p.period: p.value for p in sorted(prints, key=lambda p: p.period) if p.value is not None}


def naive(series: Series, values: dict[Period, float], target: Period) -> Naive | None:
    before = [p for p in values if p < target]
    return _naive(series, values, before[-1], target) if before else None


def _naive(series: Series, values: dict[Period, float], last: Period, target: Period) -> Naive | None:
    if series.adjustment is Adjustment.SA:
        return Naive(values[last], last, None)
    for years in range(1, YEARS_BACK + 1):
        start, end = last.back(years), target.back(years)
        if start in values and end in values:
            value = round(values[last] + values[end] - values[start], series.decimals)
            return Naive(value, last, (start, end))
    return None


def misses(series: Series, values: dict[Period, float]) -> list[float]:
    """Signed misses (Print minus Naive) of the latest 36 printed periods that have a Naive, oldest first."""
    periods = list(values)
    found = []
    for last, period in zip(reversed(periods[:-1]), reversed(periods[1:])):
        if len(found) == WINDOW:
            break
        n = _naive(series, values, last, period)
        if n is not None:
            found.append(round(values[period] - n.value, series.decimals))
    return found[::-1]


def spread(median: float, window: list[float]) -> Forecast:
    deciles = statistics.quantiles(window, n=10, method="inclusive")
    return Forecast(median + min(deciles[0], 0.0), median, median + max(deciles[-1], 0.0))


def scale(window: list[float], decimals: int) -> float:
    return max(statistics.fmean(abs(m) for m in window), 10.0**-decimals)


def eligible(series: Series, prints: Iterable[Print], target: Period) -> bool:
    try:
        baselines(series, prints, target)
    except Ineligible:
        return False
    return True


def baselines(series: Series, prints: Iterable[Print], target: Period) -> Baselines:
    if series.discontinued is not None:
        raise Ineligible(f"discontinued ({series.discontinued})")
    values = {p: v for p, v in printed(prints).items() if p < target}
    window = misses(series, values)
    if len(window) < WINDOW:
        raise Ineligible(f"{len(window)} of {WINDOW} printed periods with a Naive")
    n = naive(series, values, target)
    if n is None:
        raise Ineligible(f"no Naive for {target}: no year-ago stretch printed within {YEARS_BACK} years")
    return Baselines(target, n, spread(n.value, window), scale(window, series.decimals))
