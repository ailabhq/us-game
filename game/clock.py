"""Turn ids, Lock instants and U.S. federal holidays. A Turn is an ET ISO week and locks at its Monday 00:00 ET."""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, time, timedelta
from functools import cache
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")


def turn_id(t: datetime) -> str:
    year, week, _ = t.astimezone(ET).isocalendar()
    return f"{year}-W{week:02d}"


def lock_at(turn: str) -> datetime:
    m = re.fullmatch(r"(\d{4})-W(\d{2})", turn, re.ASCII)
    if not m:
        raise ValueError(f"turn id {turn!r} is not YYYY-Www")
    monday = date.fromisocalendar(int(m[1]), int(m[2]), 1)
    return datetime.combine(monday, time(0), tzinfo=ET).astimezone(UTC)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    first = date(year, month, 1)
    return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))


def _last_monday(year: int, month: int) -> date:
    last = date(year + month // 12, month % 12 + 1, 1) - timedelta(days=1)
    return last - timedelta(days=last.weekday())


def _observed(d: date) -> date:
    return d - timedelta(days=1) if d.weekday() == 5 else d + timedelta(days=1) if d.weekday() == 6 else d


@cache
def federal_holidays(year: int) -> frozenset[date]:
    """The days OPM observes as federal holidays for `year` in the Washington, DC area, where EIA and
    BLS work. A Saturday holiday is observed on the Friday before, so New Year's Day can fall on 31
    December of the year before. Inauguration Day, 20 January after a presidential election, is a
    holiday only in that area, moves to the 21st from a Sunday and is not observed on a Saturday."""
    fixed = [date(year, 1, 1), date(year, 7, 4), date(year, 11, 11), date(year, 12, 25)]
    if year >= 2021:
        fixed.append(date(year, 6, 19))
    by_rule = [
        _nth_weekday(year, 1, 0, 3),
        _nth_weekday(year, 2, 0, 3),
        _last_monday(year, 5),
        _nth_weekday(year, 9, 0, 1),
        _nth_weekday(year, 10, 0, 2),
        _nth_weekday(year, 11, 3, 4),
    ]
    inauguration = date(year, 1, 20)
    if year % 4 == 1 and inauguration.weekday() != 5:
        by_rule.append(inauguration + timedelta(days=1) if inauguration.weekday() == 6 else inauguration)
    return frozenset({_observed(d) for d in fixed} | set(by_rule))


def is_federal_holiday(d: date) -> bool:
    return d in federal_holidays(d.year) or d in federal_holidays(d.year + 1)
