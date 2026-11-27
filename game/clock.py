"""Turn ids and Lock instants. A Turn is an ET ISO week and locks at its Monday 00:00 ET."""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")


def turn_id(t: datetime) -> str:
    year, week, _ = t.astimezone(ET).isocalendar()
    return f"{year}-W{week:02d}"


def lock_at(turn: str) -> datetime:
    m = re.fullmatch(r"(\d{4})-W(\d{2})", turn)
    if not m:
        raise ValueError(f"turn id {turn!r} is not YYYY-Www")
    monday = date.fromisocalendar(int(m[1]), int(m[2]), 1)
    return datetime.combine(monday, time(0), tzinfo=ET).astimezone(UTC)
