"""The weekly jobs commit what `prints poll` and `lock commit` recorded even when a later step fails, so a failing
`settle`, `league build`, `feeds build`, `players export` or `turn baselines` must leave every file either as it was or
whole. These tests make the Nth write of each step fail, in turn, in two ways: `os.replace` raises, and a write stops
half way. After each failure every file is compared, byte for byte, with the folder before the run and the folder after
a full run. A `.tmp` left behind is allowed, because commit.sh never stages one."""

import contextlib
import json
import os
import shutil
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest import mock

from game import feeds, league, settlement, turns
from game.common import write_json

from . import test_league
from .test_feeds import AFTER_EIA, SITE, Site
from .test_settlement import W51_LOCK, Scenario

SETTLE_AT = W51_LOCK + timedelta(days=30)
HOWS = ("replace", "write")


def tree(root: Path) -> dict[str, bytes]:
    return {str(p.relative_to(root)): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


class Writes:
    """Counts the writes inside it: each `os.replace` and each `Path.write_bytes` or `write_text`. With `fail_on`, the
    1-based Nth of the kind `how` fails: `replace` makes `os.replace` raise, and `write` writes half the bytes and raises."""

    def __init__(self, fail_on: int | None = None, how: str = "replace") -> None:
        self.fail_on, self.how, self.counts = fail_on, how, {"replace": 0, "write": 0}
        self.replace, self.write_bytes, self.write_text = os.replace, Path.write_bytes, Path.write_text

    def hit(self, how: str) -> bool:
        self.counts[how] += 1
        return self.how == how and self.counts[how] == self.fail_on

    def os_replace(self, src, dst, *args, **kwargs):
        if self.hit("replace"):
            raise OSError("injected: rename failed")
        return self.replace(src, dst, *args, **kwargs)

    def bytes_(self, path, data):
        if self.hit("write"):
            self.write_bytes(path, data[: len(data) // 2])
            raise OSError("injected: disk full")
        return self.write_bytes(path, data)

    def text(self, path, data, *args, **kwargs):
        if self.hit("write"):
            self.write_text(path, data[: len(data) // 2], *args, **kwargs)
            raise OSError("injected: disk full")
        return self.write_text(path, data, *args, **kwargs)

    def __enter__(self):
        self.stack = contextlib.ExitStack()
        self.stack.enter_context(mock.patch.object(os, "replace", self.os_replace))
        self.stack.enter_context(mock.patch.object(Path, "write_bytes", lambda path, data: self.bytes_(path, data)))
        self.stack.enter_context(mock.patch.object(Path, "write_text", lambda path, data, *a, **k: self.text(path, data, *a, **k)))
        return self

    def __exit__(self, *exc):
        self.stack.close()


class AtomicCase(unittest.TestCase):
    def folder(self) -> Path:
        path = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, path)
        return path

    def check(self, make, step):
        """`make(root)` builds the folder the step works in, and `step(root)` runs it. Returns the folder's files before
        and after a full run."""
        pristine = self.folder()
        make(pristine)
        before = tree(pristine)
        full = self.folder()
        shutil.copytree(pristine, full, dirs_exist_ok=True)
        with Writes() as counted:
            step(full)
        after = tree(full)
        self.assertGreater(min(counted.counts.values()), 0, "the step did not write, so there is nothing to fail")
        self.assertNotEqual(before, after)
        for how in HOWS:
            for nth in range(1, counted.counts[how] + 1):
                work = self.folder()
                shutil.copytree(pristine, work, dirs_exist_ok=True)
                with Writes(nth, how), self.assertRaises(OSError):
                    step(work)
                for name, body in tree(work).items():
                    if not name.endswith(".tmp"):
                        self.assertIn(body, (before.get(name), after.get(name)), f"{name} is not as it was or whole ({how} #{nth})")
        return before, after


class LeagueBuildTest(AtomicCase):
    def test_league_build_leaves_each_file_as_it_was_or_whole_wherever_a_write_fails(self):
        def make(root):
            fixture = test_league.RunTest("run_cli")
            fixture.setUp()
            shutil.copytree(fixture.data, root, dirs_exist_ok=True)
            fixture.doCleanups()

        before, after = self.check(make, league.run)
        self.assertIn("league.json", set(after) - set(before))


class FeedsBuildTest(AtomicCase):
    def test_feeds_build_leaves_each_file_as_it_was_or_whole_wherever_a_write_fails(self):
        before, after = self.check(lambda root: Site(root).settled_week(), lambda root: feeds.run(root, SITE, AFTER_EIA))
        self.assertEqual({"locks.ics", "turn.ics", "feed.xml"} - set(before), {"locks.ics", "turn.ics", "feed.xml"})
        self.assertTrue({"locks.ics", "turn.ics", "feed.xml"} <= set(after))


class PlayersExportTest(AtomicCase):
    def test_players_json_is_written_whole_or_not_at_all(self):
        doc = {"players": [{"id": "ada-1111", "display_name": "Ada"}]}
        _, after = self.check(lambda root: None, lambda root: write_json(root / "players.json", doc))
        self.assertEqual(json.loads(after["players.json"]), doc)


class SettleTest(Scenario):
    """Two Turns that locked, each with a dump and Baselines: `settle` writes two scores.json."""

    def setUp(self):
        super().setUp()
        self.second_turn()
        self.dump("2026-W50", {"p": self.all_around()})
        self.dump("2026-W51", {"p": self.all_around(self.ids51, turn="2026-W51")})

    def copy(self) -> Path:
        work = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, work)
        shutil.copytree(self.tmp, work, dirs_exist_ok=True)
        return work

    def settle(self, root: Path):
        return settlement.settle(root / "game", root / "game" / "series", SETTLE_AT)

    def test_settle_leaves_each_scores_json_as_it_was_or_whole_wherever_a_write_fails(self):
        before = tree(self.tmp)
        full = self.copy()
        with Writes() as counted:
            self.settle(full)
        after = tree(full)
        self.assertEqual(counted.counts, {"replace": 2, "write": 2})
        self.assertEqual(sorted(set(after) - set(before)), ["game/turns/2026-W50/scores.json", "game/turns/2026-W51/scores.json"])
        for how in HOWS:
            for nth in (1, 2):
                work = self.copy()
                with Writes(nth, how), self.assertRaises(OSError):
                    self.settle(work)
                for name, body in tree(work).items():
                    if not name.endswith(".tmp"):
                        self.assertIn(body, (before.get(name), after.get(name)), f"{name} ({how} #{nth})")

    def test_a_turn_refused_after_an_earlier_one_was_written_leaves_that_one_whole(self):
        full = self.copy()
        self.settle(full)
        whole = (full / "game" / "turns" / "2026-W50" / "scores.json").read_bytes()
        # W51's dump now lacks a Question, so `settle` refuses it once W50's scores.json is down.
        self.dump("2026-W51", {"p": self.all_around(self.ids51[1:], turn="2026-W51")}, ids=self.ids51[1:])
        with self.assertRaises(settlement.Refused):
            settlement.settle(self.data, self.ledger, SETTLE_AT)
        self.assertEqual((self.data / "turns" / "2026-W50" / "scores.json").read_bytes(), whole)
        self.assertFalse((self.data / "turns" / "2026-W51" / "scores.json").exists())
        self.assertEqual(list(self.tmp.rglob("*.tmp")), [])


class TurnBaselinesTest(Scenario):
    def test_turn_baselines_writes_baselines_json_whole_or_not_at_all(self):
        path = self.data / "turns" / "2026-W50" / "baselines.json"
        whole = path.read_bytes()
        path.unlink()
        with Writes() as counted:
            turns.baselines("2026-W50", self.inputs())
        self.assertEqual(path.read_bytes(), whole)
        for how in HOWS:
            for nth in range(1, counted.counts[how] + 1):
                path.unlink(missing_ok=True)
                with Writes(nth, how), self.assertRaises(OSError):
                    turns.baselines("2026-W50", self.inputs())
                self.assertTrue(not path.exists() or path.read_bytes() == whole, f"{how} #{nth}")


if __name__ == "__main__":
    unittest.main()
