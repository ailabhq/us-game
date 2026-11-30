"""players.json has one reader. Settle, the League, feeds and `players export` each used to check a different part of it."""

import json
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path

from game import feeds, league, players, settlement

ADA = {"id": "ada-1", "kind": "human", "display_name": "Ada", "owner_id": None, "operator_run": False,
       "created_at": "2026-11-01T00:00:00.000Z", "retired_at": None, "deleted_at": None}
BOT = {**ADA, "id": "bot-1", "kind": "agent", "display_name": "Bot", "owner_id": "ada-1", "operator_run": True,
       "retired_at": "2026-12-01T00:00:00.000Z"}


class ParseTest(unittest.TestCase):
    def test_a_workers_rows_become_rows_with_their_instants_parsed(self):
        rows = players.parse({"players": [ADA, BOT]}, "x")
        self.assertEqual(list(rows), ["ada-1", "bot-1"])
        self.assertEqual(rows["bot-1"], players.Row("bot-1", "Bot", "agent", "ada-1", True,
                                                    datetime(2026, 12, 1, tzinfo=UTC), None))

    def test_each_way_a_row_can_be_wrong_is_refused_and_named(self):
        bad = {
            "not an object": ({"players": [3]}, "every Player is an object"),
            "no text id": ({"players": [{**ADA, "id": 3}]}, "every Player is an object"),
            "an id that is not a plain token": ({"players": [{**ADA, "id": "../x"}]},
                                                "every Player is an object with an id of letters, digits"),
            "twice": ({"players": [ADA, ADA]}, "Player ada-1 appears twice"),
            "an unknown kind": ({"players": [{**ADA, "kind": "robot"}]}, "ada-1 needs a kind of human or agent"),
            "no display name": ({"players": [{k: v for k, v in ADA.items() if k != "display_name"}]},
                                "ada-1 needs a kind of human or agent and a text display_name"),
            "an owner that is not an id": ({"players": [{**ADA, "owner_id": ["x"]}]}, "ada-1: owner_id is the text id"),
            "a retirement with no time zone": ({"players": [{**ADA, "retired_at": "2026-12-01T00:00:00"}]},
                                               "ada-1 retired_at: '2026-12-01T00:00:00' needs a time zone"),
            "a deletion that is not text": ({"players": [{**ADA, "deleted_at": 5}]}, "ada-1 deleted_at: 5 is not an ISO instant"),
            "no list": ({"players": "x"}, r'expected \{"players": \[\.\.\.\]\}'),
            "not an object at all": ([], r'expected \{"players": \[\.\.\.\]\}'),
        }
        for name, (doc, message) in bad.items():
            with self.subTest(name), self.assertRaisesRegex(ValueError, f"^here: {message}"):
                players.parse(doc, "here")


class ReadTest(unittest.TestCase):
    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def write(self, doc):
        (self.data / "players.json").write_text(json.dumps(doc), encoding="utf-8")

    def test_a_missing_file_is_refused_naming_the_step_that_needs_it_or_reads_as_empty(self):
        with self.assertRaisesRegex(ValueError, "players.json is missing; run players export before settle"):
            players.read(self.data, before="settle")
        self.assertEqual(players.read(self.data), {})

    def test_a_file_that_is_not_json_is_refused_naming_it(self):
        (self.data / "players.json").write_text("garbage")
        with self.assertRaisesRegex(ValueError, "players.json: not JSON"):
            players.read(self.data, before="settle")

    def test_every_reader_refuses_a_file_that_any_one_of_them_refuses(self):
        """Settle took a Player id of any shape, and the League and feeds took a retirement with no time zone."""
        for name, row in {"an id that is no token": {**ADA, "id": "../x"},
                          "a retirement with no time zone": {**ADA, "retired_at": "2026-12-01T00:00:00"}}.items():
            self.write({"players": [row]})
            for reader in (settlement.read_players, league.read_players, feeds.Names.read):
                with self.subTest(name, reader=reader.__qualname__), self.assertRaises(ValueError):
                    reader(self.data)

    def test_each_reader_takes_what_it_needs_from_the_same_rows(self):
        deleted = {**ADA, "id": "gone-1", "display_name": "deleted-1",
                   "deleted_at": "2026-11-20T00:00:00.000Z", "retired_at": "2026-11-25T00:00:00Z"}
        self.write({"players": [ADA, BOT, deleted]})
        self.assertEqual(settlement.read_players(self.data),
                         {"bot-1": datetime(2026, 12, 1, tzinfo=UTC), "gone-1": datetime(2026, 11, 20, tzinfo=UTC)})
        listed = league.read_players(self.data)
        self.assertEqual((listed["bot-1"].owner, listed["bot-1"].retired, listed["ada-1"].retired), ("Ada", True, False))
        self.assertEqual(feeds.Names.read(self.data).label("bot-1"), "Bot (Agent)")


if __name__ == "__main__":
    unittest.main()
