"""`python3 -m game settle` on the data the repo commits, the way `game-prints` runs it.

The other settlement tests build their own Turns. This one copies `web/data/game` and settles every committed
locked Turn, so a change to `game/baselines.py`, to rounding, or to a source's SERIES metadata that makes
`verify_baselines` refuse a committed `baselines.json` fails here, before the weekly `game-prints` runs do.
"""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

from game.common import parse_instant

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "web" / "data" / "game"


def locked_turns() -> dict[str, str]:
    """Turn name to its Lock, for every committed Turn that holds a dump and a baselines.json."""
    found = {}
    for packet in sorted(DATA.glob("turns/*/packet.json")):
        turn_dir = packet.parent
        if (turn_dir / "baselines.json").exists() and any(turn_dir.glob("dump-*.json")):
            found[turn_dir.name] = json.loads(packet.read_text())["lock_at"]
    return found


class SettleCommittedData(unittest.TestCase):
    def test_every_committed_locked_turn_settles(self):
        locks = locked_turns()
        self.assertTrue(locks, "no committed Turn holds a dump and baselines.json")
        now = max(parse_instant(lock) for lock in locks.values()) + timedelta(days=1)
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "game"
            shutil.copytree(DATA, data, ignore=shutil.ignore_patterns("series"))
            proc = subprocess.run(
                [sys.executable, "-m", "game", "settle", "--now", now.strftime("%Y-%m-%dT%H:%MZ"),
                 "--data", str(data), "--ledger", str(DATA / "series")],
                cwd=ROOT, capture_output=True, text=True, timeout=300,
            )
            self.assertEqual(proc.returncode, 0, f"settle refused the committed data:\n{proc.stderr}{proc.stdout}")
            self.assertNotIn("waiting for", proc.stdout)
            for turn in locks:
                self.assertTrue((data / "turns" / turn / "scores.json").exists(), f"{turn} has no scores.json")
                self.assertRegex(proc.stdout, rf"(?m)^{turn}: \d+ settled, \d+ Void, \d+ pending; .*scores\.json (written|unchanged)")


if __name__ == "__main__":
    unittest.main()
