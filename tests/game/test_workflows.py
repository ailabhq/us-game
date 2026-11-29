"""The weekly schedule's crons, read from the workflow files, against Monday 00:00 ET in winter and in summer."""

import re
import unittest
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
WORKFLOWS = Path(__file__).resolve().parents[2] / ".github" / "workflows"
JANUARY_MONDAY, JULY_MONDAY = date(2027, 1, 11), date(2026, 7, 13)


def monday_ticks(workflow: str, day: date) -> list[datetime]:
    """The UTC times on `day` that a `m h * * 1` cron of the workflow fires. Supports `a-b`, `a,b` and `*/n`."""
    text = (WORKFLOWS / workflow).read_text(encoding="utf-8")
    ticks = []
    for minute_field, hour_field in re.findall(r'cron: "([^ ]+) ([^ ]+) \* \* 1"', text):
        minutes, hours = field(minute_field, 60), field(hour_field, 24)
        ticks += [datetime(day.year, day.month, day.day, h, m, tzinfo=UTC) for h in hours for m in minutes]
    return sorted(ticks)


def field(spec: str, size: int) -> list[int]:
    out = []
    for part in spec.split(","):
        if part.startswith("*/"):
            out += range(0, size, int(part[2:]))
        elif "-" in part:
            low, high = part.split("-")
            out += range(int(low), int(high) + 1)
        else:
            out.append(int(part))
    return out


class GameTurnScheduleTest(unittest.TestCase):
    def after_the_lock(self, day: date) -> list[datetime]:
        lock = datetime.combine(day, time(0), tzinfo=ET).astimezone(UTC)
        return [t for t in monday_ticks("game-turn.yml", day) if t >= lock]

    def test_the_turn_opens_hourly_to_12_05_utc(self):
        self.assertEqual([t.hour for t in monday_ticks("game-turn.yml", JANUARY_MONDAY)], list(range(4, 13)))

    def test_a_dropped_pair_in_winter_still_leaves_hours_of_retries_after_the_lock(self):
        ticks = self.after_the_lock(JANUARY_MONDAY)
        self.assertEqual(ticks[0].astimezone(ET).strftime("%H:%M"), "00:05")
        self.assertGreaterEqual(len(ticks), 8)
        self.assertGreaterEqual(ticks[-1] - ticks[0], timedelta(hours=7))

    def test_summer_has_as_many(self):
        ticks = self.after_the_lock(JULY_MONDAY)
        self.assertEqual(ticks[0].astimezone(ET).strftime("%H:%M"), "00:05")
        self.assertGreaterEqual(len(ticks), 9)


if __name__ == "__main__":
    unittest.main()
