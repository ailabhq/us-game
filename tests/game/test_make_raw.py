"""The generated EIA pages that the weekly cycle polls for 2026-W50."""

import shutil
import tempfile
import unittest
from datetime import UTC, date, datetime
from pathlib import Path

from game import raw
from game.model import Week
from game.sources import eia

from . import make_raw


class MakeRawTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        make_raw.build(self.tmp)
        self.now = datetime(2026, 12, 9, 5, tzinfo=UTC)

    def test_the_latest_week_is_7_december_and_its_page_was_fetched_after_the_lock(self):
        prints = eia.fetch_latest(self.now, raw.offline(self.tmp / "eia"))
        latest = [p for p in prints if p.period == Week(date(2026, 12, 7))]
        self.assertEqual(len(latest), len(eia.SERIES))
        self.assertEqual({p.release_id for p in latest}, {"eia-2026-12-08"})
        self.assertEqual({p.evidence.fetched_at for p in latest}, {datetime(2026, 12, 8, 16, tzinfo=UTC)})

    def test_the_kept_weeks_hold_the_values_the_committed_ledger_holds(self):
        committed = {(p.series_id, p.period): p.value
                     for p in eia.fetch_latest(self.now, raw.offline(make_raw.SOURCE)) if p.value is not None}
        generated = {(p.series_id, p.period): p.value for p in eia.fetch_latest(self.now, raw.offline(self.tmp / "eia"))}
        kept = {key: v for key, v in committed.items() if key in generated}
        self.assertGreater(len(kept), 0)
        self.assertEqual({key: generated[key] for key in kept}, kept)

    def test_the_schedule_page_is_copied_unchanged(self):
        for name in (make_raw.SCHEDULE, f"{make_raw.SCHEDULE}.meta.json"):
            self.assertEqual((self.tmp / "eia" / name).read_bytes(), (make_raw.SOURCE / name).read_bytes())


if __name__ == "__main__":
    unittest.main()
