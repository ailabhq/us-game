"""The game's core types: Series, Period, Print and Forecast."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from enum import StrEnum

WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


@dataclass(frozen=True, order=True)
class Month:
    year: int
    month: int

    def __post_init__(self) -> None:
        if not 1 <= self.month <= 12:
            raise ValueError(f"month {self.month} is not 1 to 12")

    def __str__(self) -> str:
        return f"{self.year:04d}-{self.month:02d}"

    def next(self) -> Month:
        return Month(self.year + self.month // 12, self.month % 12 + 1)

    def back(self, years: int = 1) -> Month:
        return Month(self.year - years, self.month)


@dataclass(frozen=True, order=True)
class Week:
    ending: date

    def __str__(self) -> str:
        return self.ending.isoformat()

    @property
    def year(self) -> int:
        return self.ending.year

    def next(self) -> Week:
        return Week(self.ending + timedelta(days=7))

    def back(self, years: int = 1) -> Week:
        return Week(self.ending - timedelta(days=364 * years))


Period = Month | Week


class Cadence(StrEnum):
    MONTHLY = "monthly"
    WEEKLY = "weekly"

    @property
    def period_type(self) -> type[Month] | type[Week]:
        return Month if self is Cadence.MONTHLY else Week

    def period(self, text: str) -> Period:
        if self is Cadence.MONTHLY:
            m = re.fullmatch(r"(\d{4})-(\d{2})", text)
            if not m:
                raise ValueError(f"monthly period {text!r} is not YYYY-MM")
            return Month(int(m[1]), int(m[2]))
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            raise ValueError(f"weekly period {text!r} is not a YYYY-MM-DD week-ending date")
        return Week(date.fromisoformat(text))


class Adjustment(StrEnum):
    SA = "SA"
    NSA = "NSA"


@dataclass(frozen=True)
class Place:
    kind: str
    id: str
    name: str
    state: str | None


@dataclass(frozen=True)
class Series:
    id: str
    source: str
    place: Place
    unit: str
    decimals: int
    adjustment: Adjustment
    cadence: Cadence
    population: int
    discontinued: str | None = None
    week_ends: str | None = None

    def __post_init__(self) -> None:
        if (self.cadence is Cadence.WEEKLY) != (self.week_ends is not None):
            raise ValueError(f"Series {self.id}: a weekly Series names the weekday its weeks end on, a monthly one does not")
        if self.week_ends is not None and self.week_ends not in WEEKDAYS:
            raise ValueError(f"Series {self.id}: week_ends {self.week_ends!r} is not one of {', '.join(WEEKDAYS)}")


@dataclass(frozen=True)
class Evidence:
    url: str
    sha256: str
    fetched_at: datetime


@dataclass(frozen=True)
class Release:
    id: str
    at: datetime
    period: Period
    series: tuple[str, ...]

    def __post_init__(self) -> None:
        if self.at.tzinfo is None:
            raise ValueError(f"Release {self.id}: its time needs a time zone")
        if not self.series:
            raise ValueError(f"Release {self.id}: it names no Series")


@dataclass(frozen=True)
class Print:
    series_id: str
    period: Period
    value: float | None
    void: str | None
    release_id: str
    first_seen_at: datetime
    evidence: Evidence | None = None
    notice: str | None = None

    def __post_init__(self) -> None:
        if (self.value is None) == (self.void is None):
            raise ValueError(f"{self.series_id} {self.period}: a Print has a value or a Void reason, not both or neither")
        if self.value is not None and not math.isfinite(self.value):
            raise ValueError(f"{self.series_id} {self.period}: a Print's value must be finite, got {self.value}")
        if self.first_seen_at.tzinfo is None:
            raise ValueError(f"{self.series_id} {self.period}: first_seen_at needs a time zone")


@dataclass(frozen=True)
class Forecast:
    low: float
    median: float
    high: float

    def __post_init__(self) -> None:
        if not self.low <= self.median <= self.high:
            raise ValueError(f"a Forecast needs low <= median <= high, got {self.low}, {self.median}, {self.high}")

    @classmethod
    def point(cls, value: float) -> Forecast:
        return cls(value, value, value)
