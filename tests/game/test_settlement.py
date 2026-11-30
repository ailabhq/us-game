"""Settlement: Points from the dumps, Baselines and Prints, skips, Voids and errata, per #5, #6,
#7 point 9, #9 point 5 and #24 item 20."""

import contextlib
import hashlib
import io
import json
import time
import unittest
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from game import baselines as bl
from game import ots, proofs, raw, settlement, sources, turns
from game.__main__ import main
from game.clock import lock_at
from game.common import instant_ms, parse_instant, write_json
from game.ledger import Ledger, path_for
from game.model import Forecast, Month, Print, Week
from game.scoring import settle as score

from .test_turns import CLAIMS, GAS, W49_LOCK, W50_LOCK, TurnCase

W51_LOCK = lock_at("2026-W51")
CASES = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "game" / "scoring_cases.json").read_text())["cases"]


class Scenario(TurnCase):
    """Turn 2026-W50 opened and locked, with Baselines. `land` lets a Print arrive after its Lock,
    the way `prints poll` records it, and `dump` writes the Lock dump `lock commit` would."""

    def setUp(self):
        super().setUp()
        self.w50 = self.open("2026-W50", W49_LOCK)
        turns.baselines("2026-W50", self.inputs())
        self.players_json([])
        self.ids = sorted(q["id"] for q in self.w50["questions"])

    def settle(self, now=None):
        return settlement.settle(self.data, self.ledger, now or W51_LOCK + timedelta(days=30))

    def scores(self, turn="2026-W50"):
        return json.loads(settlement.scores_path(self.data, turn).read_text())

    def baseline(self, qid, turn="2026-W50"):
        base = json.loads((self.data / "turns" / turn / "baselines.json").read_text())
        return next(q for q in base["questions"] if q["id"] == qid)

    def series(self, qid):
        sid = qid.split("/")[0]
        return CLAIMS if sid == CLAIMS.id else self.gas[sid]

    def land(self, qid, value, turn="2026-W50", void=None, fetched=None, seen=None, evidence=True):
        s = self.series(qid)
        fetched = fetched or lock_at(turn) + timedelta(days=2)
        page = raw.Raw(f"https://agency.example/{s.id}", f"<td>{qid} {value}</td>".encode(), fetched)
        p = Print(s.id, s.cadence.period(qid.split("/")[1]), None if void else value, void, "release",
                  seen or fetched - timedelta(hours=1), page.evidence if evidence else None)
        led = Ledger.load(path_for(self.ledger, s.id))
        led.record(p)
        led.save(path_for(self.ledger, s.id))
        pages = {page.evidence.sha256: page.body}
        if fetched <= lock_at(turn):
            # `prints poll` no longer writes this snapshot, so `settle` must still refuse one that exists
            with mock.patch.object(proofs, "check_snapshot", return_value=True):
                proofs.snapshot(self.data, turn, qid, p, pages)
        else:
            proofs.snapshot(self.data, turn, qid, p, pages)

    def land_all(self, turn="2026-W50", ids=None, value=lambda qid: 3.1):
        for qid in ids or self.ids:
            self.land(qid, value(qid), turn)

    def dump(self, turn, players, ids=None):
        """`players` maps a Player id to {question: (low, median, high)}. `ids` is the dump's Questions."""
        owner = settlement.owners(settlement.packets(self.data))
        ids = sorted(ids if ids is not None else (qid for qid, t in owner.items() if t == turn))
        rows = [
            {"high": h, "low": low, "median": m, "model": "test", "player": pid, "question": qid, "rationale": None,
             "receipt": "0" * 64, "server_time": "2026-12-01T12:00:00.000Z", "version": 1}
            for pid, sent in players.items() for qid, (low, m, h) in sent.items()
        ]
        rows.sort(key=lambda r: (r["question"], r["player"]))
        doc = {"forecasts": rows, "lock_at": instant_ms(lock_at(turn)), "questions": ids}
        self.write_dump(settlement.dump_path(self.data, turn), doc)

    def write_dump(self, path, doc):
        """The dump and the `.ots` that stamps it, as `lock commit` leaves them."""
        path.write_text(json.dumps(doc, separators=(",", ":")) + "\n")
        proof = ots.Proof(hashlib.sha256(path.read_bytes()).digest(), (ots.pending("https://calendar.example/a"),))
        path.with_name(path.name + ".ots").write_bytes(ots.proof_bytes(proof))

    def around(self, qid, spread=0.05, turn="2026-W50", shift=0.0):
        n = self.baseline(qid, turn)["naive"]["value"] + shift
        return (n - spread, n, n + spread)

    def all_around(self, ids=None, **kw):
        return {qid: self.around(qid, **kw) for qid in ids or self.ids}

    def players_json(self, rows):
        base = {"kind": "agent", "display_name": "x", "owner_id": None, "operator_run": False,
                "created_at": "2026-11-01T00:00:00.000Z", "retired_at": None, "deleted_at": None}
        doc = {"players": [{**base, **r} for r in rows]}
        (self.data / "players.json").write_text(json.dumps(doc))

    def second_turn(self):
        """Every Question of W50 printed, W51 opened and locked with its Baselines."""
        self.land_all()
        self.w51 = self.open("2026-W51", W50_LOCK)
        turns.baselines("2026-W51", self.inputs())
        self.ids51 = sorted(q["id"] for q in self.w51["questions"])


class PointsTest(Scenario):
    def test_an_agents_points_naive_at_zero_and_spreads_points(self):
        self.land_all(value=lambda qid: round(self.baseline(qid)["naive"]["value"] + 0.12, 3))
        self.dump("2026-W50", {"agent": {qid: (v, v, v) for qid in self.ids for v in [self.land_value(qid)]}})
        (result,) = [r for r in self.settle() if r.turn == "2026-W50"]
        doc = result.doc
        self.assertEqual((doc["turn"], doc["lock_at"]), ("2026-W50", "2026-12-07T05:00:00.000Z"))
        for q in doc["questions"]:
            self.assertEqual((q["status"], q["naive"]["points"]), ("settled", 0.0))
            y, n, scale = q["print"], q["naive"]["value"], q["scale"]
            wis_naive = abs(y - n)
            self.assertAlmostEqual(q["naive"]["score"], wis_naive, places=9)
            s = q["spread"]
            wis_spread = (2 / 3) * (0.5 * abs(y - s["median"]) + 0.1 * (s["high"] - s["low"]) + max(s["low"] - y, 0) + max(y - s["high"], 0))
            self.assertAlmostEqual(s["score"], wis_spread, places=9)
            self.assertAlmostEqual(s["points"], 100 * (wis_naive - wis_spread) / scale, places=6)
            mine = doc["players"]["agent"]["forecasts"][q["id"]]
            self.assertEqual(mine["score"], 0.0)
            self.assertAlmostEqual(mine["points"], 100 * wis_naive / scale, places=6)
        agent = doc["players"]["agent"]
        self.assertEqual(agent["n"], 10)
        self.assertAlmostEqual(agent["points"], sum(e["points"] for e in agent["forecasts"].values()), places=9)
        self.assertGreater(agent["points"], 0)

    def land_value(self, qid):
        return json.loads(settlement.print_path(self.data, "2026-W50", qid).read_text())["value"]

    def test_every_entry_is_the_score_scoring_py_gives_it(self):
        self.land_all(value=lambda qid: round(self.baseline(qid)["naive"]["value"] - 0.2, 3))
        self.dump("2026-W50", {"p": self.all_around(spread=0.1, shift=0.05)})
        doc = self.settle()[0].doc
        for q in doc["questions"]:
            b = self.baseline(q["id"])
            r = score(Forecast(*self.around(q["id"], 0.1, shift=0.05)), Forecast.point(b["naive"]["value"]), q["print"], q["scale"])
            self.assertEqual(doc["players"]["p"]["forecasts"][q["id"]], {
                "low": self.around(q["id"], 0.1, shift=0.05)[0], "median": self.around(q["id"], 0.1, shift=0.05)[1],
                "high": self.around(q["id"], 0.1, shift=0.05)[2], "score": r.score, "points": r.points})

    def test_points_match_every_case_in_scoring_cases_json(self):
        for case in CASES:
            with self.subTest(case["name"]), mock.patch.object(settlement, "_verify"):
                qid = "T/2026-12-07"
                q = {"id": qid, "series": {"id": "T", "source": "t"}, "period": "2026-12-07", "scale": case["scale"]}
                base = {"id": qid, "naive": {"value": case["naive"]}, "scale": case["scale"],
                        "spread": {"low": case["low"], "median": case["median"], "high": case["high"]}}
                if case["print"] is not None:
                    write_json(settlement.print_path(self.data, "2026-W50", qid), {
                        "question": qid, "fetched_at": "2026-12-08T16:00:00.000Z", "value": case["print"]})
                else:
                    write_json(settlement.print_path(self.data, "2026-W50", qid), {
                        "question": qid, "fetched_at": "2026-12-08T16:00:00.000Z", "void": "X"})
                ctx = settlement.Context(self.data, settlement.Ledgers(self.ledger), {}, {}, {}, {"p": "2026-W50"},
                                         W51_LOCK + timedelta(days=30))
                dump = {"questions": [qid], "forecasts": [{"player": "p", "question": qid, "low": case["low"],
                                                           "median": case["median"], "high": case["high"]}]}
                doc = settlement.score_turn(ctx, "2026-W50", [q], {"questions": [base]}, dump)
                mine = doc["players"]["p"]["forecasts"][qid]
                if case["print"] is None:
                    self.assertEqual((mine["score"], mine["points"]), (None, 0.0))
                else:
                    self.assertAlmostEqual(mine["score"], case["score"], places=9)
                    self.assertAlmostEqual(mine["points"], case["points"], places=6)
                settlement.print_path(self.data, "2026-W50", qid).unlink()

    def test_a_question_with_no_print_is_pending_never_void(self):
        self.land_all(ids=self.ids[:9])
        self.dump("2026-W50", {"p": self.all_around()})
        doc = self.settle()[0].doc
        last = next(q for q in doc["questions"] if q["id"] == self.ids[9])
        self.assertEqual(last["status"], "pending")
        self.assertNotIn("void", last)
        self.assertEqual((doc["players"]["p"]["n"], self.ids[9] in doc["players"]["p"]["forecasts"]), (9, False))
        self.land(self.ids[9], 3.1)
        doc = self.settle()[0].doc
        self.assertEqual((doc["players"]["p"]["n"], doc["questions"][9]["status"]), (10, "settled"))

    def test_settling_twice_writes_nothing_the_second_time(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        self.assertTrue(self.settle()[0].written)
        path = settlement.scores_path(self.data, "2026-W50")
        before = (path.read_bytes(), path.stat().st_mtime_ns)
        self.assertFalse(self.settle()[0].written)
        self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), before)


class SkipTest(Scenario):
    def test_a_skip_scores_as_naive_and_adds_one_to_n(self):
        self.land_all()
        self.dump("2026-W50", {"partial": self.all_around(self.ids[:3]), "full": self.all_around()})
        doc = self.settle()[0].doc
        partial = doc["players"]["partial"]
        self.assertEqual((partial["n"], sorted(partial["skips"]), sorted(partial["forecasts"])),
                         (10, self.ids[3:], self.ids[:3]))
        self.assertAlmostEqual(partial["points"], sum(e["points"] for e in partial["forecasts"].values()), places=9)
        self.assertEqual(doc["players"]["full"]["n"], 10)
        self.assertEqual(doc["players"]["full"]["skips"], [])

    def test_a_withdrawn_forecast_is_a_skip(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around(self.ids[:9]), "q": self.all_around()})
        self.assertEqual(self.settle()[0].doc["players"]["p"]["skips"], [self.ids[9]])

    def test_skips_before_a_players_first_forecast_turn_are_not_counted(self):
        self.second_turn()
        self.dump("2026-W50", {"early": self.all_around()})
        self.dump("2026-W51", {"early": self.all_around(self.ids51, turn="2026-W51"),
                               "late": self.all_around(self.ids51[:2], turn="2026-W51")})
        self.land_all("2026-W51", self.ids51)
        by_turn = {r.turn: r.doc for r in self.settle()}
        self.assertNotIn("late", by_turn["2026-W50"]["players"])
        late = by_turn["2026-W51"]["players"]["late"]
        self.assertEqual((late["n"], len(late["skips"])), (len(self.ids51), len(self.ids51) - 2))

    def test_skips_after_retirement_are_not_counted(self):
        self.second_turn()
        self.dump("2026-W50", {"agent": self.all_around(), "kept": self.all_around()})
        self.dump("2026-W51", {"kept": self.all_around(self.ids51, turn="2026-W51")})
        self.land_all("2026-W51", self.ids51)
        self.players_json([{"id": "agent", "retired_at": "2026-12-10T12:00:00.000Z"}])
        by_turn = {r.turn: r.doc for r in self.settle()}
        self.assertEqual(by_turn["2026-W50"]["players"]["agent"]["n"], 10)
        self.assertNotIn("agent", by_turn["2026-W51"]["players"])
        self.assertEqual(by_turn["2026-W51"]["players"]["kept"]["n"], len(self.ids51))

    def test_a_player_retired_after_a_lock_still_skips_it(self):
        self.second_turn()
        self.dump("2026-W50", {"agent": self.all_around()})
        self.dump("2026-W51", {"kept": self.all_around(self.ids51, turn="2026-W51")})
        self.land_all("2026-W51", self.ids51)
        self.players_json([{"id": "agent", "retired_at": "2026-12-14T05:00:00.000Z"}])
        agent = {r.turn: r.doc for r in self.settle()}["2026-W51"]["players"]["agent"]
        self.assertEqual((agent["n"], len(agent["skips"])), (len(self.ids51), len(self.ids51)))

    def test_a_deleted_account_stops_accruing_skips_like_a_retired_one(self):
        self.second_turn()
        self.dump("2026-W50", {"gone": self.all_around()})
        self.dump("2026-W51", {"kept": self.all_around(self.ids51, turn="2026-W51")})
        self.land_all("2026-W51", self.ids51)
        self.players_json([{"id": "gone", "deleted_at": "2026-12-08T00:00:00.000Z"}])
        self.assertNotIn("gone", {r.turn: r.doc for r in self.settle()}["2026-W51"]["players"])

    def test_a_retired_agents_forecasts_stay_in_the_record(self):
        self.dump("2026-W50", {"agent": self.all_around(self.ids[:2])})
        self.land_all()
        self.players_json([{"id": "agent", "retired_at": "2026-12-01T00:00:00.000Z"}])
        agent = self.settle()[0].doc["players"]["agent"]
        self.assertEqual((agent["n"], agent["skips"], sorted(agent["forecasts"])), (2, [], self.ids[:2]))


class VoidTest(Scenario):
    def test_a_declared_void_scores_nothing_and_leaves_n_alone(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around(self.ids[:4]), "q": self.all_around()})
        (self.data / "voids.json").write_text(json.dumps([{"question": self.ids[0], "reason": "no Print 180 days on"}]))
        doc = self.settle()[0].doc
        voided = next(q for q in doc["questions"] if q["id"] == self.ids[0])
        self.assertEqual((voided["status"], voided["void"]), ("void", "no Print 180 days on"))
        self.assertNotIn("print", voided)
        self.assertEqual(doc["players"]["p"]["forecasts"][self.ids[0]]["score"], None)
        self.assertEqual(doc["players"]["p"]["forecasts"][self.ids[0]]["points"], 0.0)
        self.assertEqual((doc["players"]["p"]["n"], doc["players"]["q"]["n"]), (9, 9))
        self.assertEqual(doc["players"]["p"]["skips"], self.ids[4:])

    def test_a_print_with_the_agencys_void_reason_scores_nothing_for_every_entry(self):
        self.land_all(ids=self.ids[1:])
        self.land(self.ids[0], None, void="X (not published)")
        self.dump("2026-W50", {"p": self.all_around(self.ids[:3]), "q": self.all_around()})
        doc = self.settle()[0].doc
        self.assertEqual(next(q for q in doc["questions"] if q["id"] == self.ids[0])["void"], "X (not published)")
        self.assertEqual((doc["players"]["p"]["n"], doc["players"]["q"]["n"]), (9, 9))
        self.assertEqual(sum(1 for q in doc["questions"] if q["status"] == "void"), 1)

    def test_a_void_question_missing_from_the_dump_needs_no_forecast(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around(self.ids[1:])}, ids=self.ids[1:])
        (self.data / "voids.json").write_text(json.dumps([{"question": self.ids[0], "reason": "never synced"}]))
        self.assertEqual(self.settle()[0].doc["players"]["p"]["n"], 9)

    def test_a_discontinued_series_is_void_for_every_player(self):
        self.land_all()
        discontinued = self.ids[0]
        base_path = self.data / "turns" / "2026-W50" / "baselines.json"
        base = json.loads(base_path.read_text())
        for q in base["questions"]:
            if q["id"] == discontinued:
                q.clear() or q.update({"id": discontinued, "void": "discontinued (replaced)", "scale": 0.1})
        base_path.write_text(json.dumps(base))
        self.dump("2026-W50", {"p": self.all_around(self.ids[1:])})
        doc = self.settle()[0].doc
        self.assertEqual(next(q for q in doc["questions"] if q["id"] == discontinued)["void"], "discontinued (replaced)")
        self.assertEqual(doc["players"]["p"]["n"], 9)


class ErrataTest(Scenario):
    def test_an_erratum_re_settles_one_question_and_changes_only_its_scores(self):
        self.land_all(value=lambda qid: 3.1)
        self.dump("2026-W50", {"p": self.all_around(), "q": self.all_around(self.ids[:5], spread=0.3)})
        before = self.settle()[0].doc
        target = self.ids[2]
        (self.data / "errata.json").write_text(json.dumps(
            [{"question": target, "value": 3.25, "notice": "https://agency.example/notice/1"}]))
        after = self.settle()[0].doc
        for q_before, q_after in zip(before["questions"], after["questions"], strict=True):
            self.assertEqual(q_before == q_after, q_before["id"] != target)
        changed = next(q for q in after["questions"] if q["id"] == target)
        self.assertEqual((changed["print"], changed["errata"]), (3.25, "https://agency.example/notice/1"))
        for pid in ("p", "q"):
            for qid, entry in before["players"][pid]["forecasts"].items():
                self.assertEqual(entry == after["players"][pid]["forecasts"][qid], qid != target)
        self.assertEqual(after["players"]["p"]["n"], 10)
        expected = score(Forecast(*self.around(target)), Forecast.point(self.baseline(target)["naive"]["value"]), 3.25,
                         changed["scale"])
        self.assertEqual(after["players"]["p"]["forecasts"][target]["points"], expected.points)

    def test_an_erratum_that_voids_a_print_takes_it_out_of_n(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        (self.data / "errata.json").write_text(json.dumps(
            [{"question": self.ids[0], "void": "footnote X", "notice": "https://agency.example/n"}]))
        doc = self.settle()[0].doc
        self.assertEqual((doc["players"]["p"]["n"], doc["questions"][0]["status"]), (9, "void"))

    def test_malformed_or_unknown_operator_entries_are_refused(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        bad = {
            "errata.json": [
                [{"question": self.ids[0], "value": 3.0}],
                [{"question": self.ids[0], "notice": "n", "value": "3"}],
                [{"question": self.ids[0], "notice": "n", "value": 3, "void": "x"}],
                [{"question": self.ids[0], "notice": "n", "value": 3}, {"question": self.ids[0], "notice": "n", "value": 4}],
                [{"question": "NOPE/2026-12-07", "notice": "n", "value": 3}],
                {"question": self.ids[0]},
            ],
            "voids.json": [[{"question": self.ids[0]}], [{"question": self.ids[0], "reason": " "}],
                           [{"question": "NOPE/2026-12-07", "reason": "r"}]],
        }
        for name, docs in bad.items():
            for doc in docs:
                with self.subTest(name=name, doc=doc):
                    (self.data / name).write_text(json.dumps(doc))
                    with self.assertRaises(settlement.Refused):
                        self.settle()
                    (self.data / name).unlink()
        self.assertFalse(settlement.scores_path(self.data, "2026-W50").exists())

    def test_a_missing_operator_file_reads_as_empty(self):
        self.assertEqual((settlement.read_voids(self.data), settlement.read_errata(self.data)), ({}, {}))


class NeverEarlyTest(Scenario):
    """A file the operator writes, and a clock the replay sets, never settle a Question before its Print."""

    def release_at(self, qid):
        q = next(q for q in self.w50["questions"] if q["id"] == qid)
        return parse_instant(q["release"]["at"], qid)

    def status(self, doc, qid):
        return next(q for q in doc["questions"] if q["id"] == qid)["status"]

    def test_an_erratum_waits_for_its_questions_first_print_snapshot(self):
        self.land_all(ids=self.ids[1:])
        self.dump("2026-W50", {"p": self.all_around()})
        (self.data / "errata.json").write_text(json.dumps(
            [{"question": self.ids[0], "value": 9.9, "notice": "https://agency.example/n"}]))
        doc = self.settle()[0].doc
        self.assertEqual(self.status(doc, self.ids[0]), "pending")
        self.assertNotIn("print", doc["questions"][0])
        self.assertEqual(doc["players"]["p"]["n"], 9)
        self.land(self.ids[0], 3.1)
        doc = self.settle()[0].doc
        self.assertEqual((doc["questions"][0]["print"], doc["questions"][0]["errata"]), (9.9, "https://agency.example/n"))
        self.assertEqual(doc["players"]["p"]["n"], 10)

    def test_an_erratum_that_voids_waits_for_the_snapshot_too(self):
        self.land_all(ids=self.ids[1:])
        self.dump("2026-W50", {"p": self.all_around()})
        (self.data / "errata.json").write_text(json.dumps(
            [{"question": self.ids[0], "void": "footnote X", "notice": "https://agency.example/n"}]))
        self.assertEqual(self.status(self.settle()[0].doc, self.ids[0]), "pending")

    def test_a_declared_void_waits_for_the_release_time(self):
        self.dump("2026-W50", {"p": self.all_around()})
        qid = self.ids[0]
        (self.data / "voids.json").write_text(json.dumps([{"question": qid, "reason": "no Print 180 days on"}]))
        release = self.release_at(qid)
        before = self.settle(release - timedelta(minutes=1))[0].doc
        self.assertEqual(self.status(before, qid), "pending")
        self.assertEqual(before["players"]["p"]["n"], 0)
        at = self.settle(release)[0].doc
        self.assertEqual((self.status(at, qid), at["questions"][0].get("void")), ("void", "no Print 180 days on"))

    def test_a_snapshot_fetched_after_now_is_not_there_yet(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        fetched = W50_LOCK + timedelta(days=2)
        early = self.settle(fetched - timedelta(seconds=1))[0].doc
        self.assertEqual({q["status"] for q in early["questions"]}, {"pending"})
        self.assertEqual((early["players"]["p"]["n"], early["players"]["p"]["points"]), (0, 0.0))
        on_time = self.settle(fetched)[0].doc
        self.assertEqual({q["status"] for q in on_time["questions"]}, {"settled"})

    def test_an_erratum_does_not_settle_a_question_whose_snapshot_is_after_now(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        (self.data / "errata.json").write_text(json.dumps(
            [{"question": self.ids[0], "value": 9.9, "notice": "https://agency.example/n"}]))
        early = self.settle(W50_LOCK + timedelta(days=1))[0].doc
        self.assertEqual({q["status"] for q in early["questions"]}, {"pending"})

    def test_a_replay_after_the_snapshots_settles_the_same_as_the_live_run(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        late = self.settle(W50_LOCK + timedelta(days=30))[0].doc
        replay = self.settle(W50_LOCK + timedelta(days=3))[0].doc
        self.assertEqual(late, replay)


class PostponementTest(Scenario):
    def postpone(self, at, announced):
        (self.data / "postponements.json").write_text(json.dumps(
            [{"release": "gas-2026-12-08", "at": at, "announced_at": announced}]))

    def delayed_turns(self):
        """gas-2026-12-08 delayed to 16 December before W50's Lock: W50 settles only the claims
        Question, and W51 carries the gas ones."""
        (self.data / "turns" / "2026-W50" / "baselines.json").unlink()
        self.postpone("2026-12-16T15:00:00.000Z", "2026-12-03T17:00:00.000Z")
        turns.refresh("2026-W50", datetime(2026, 12, 4, tzinfo=UTC), self.inputs())
        turns.baselines("2026-W50", self.inputs())
        self.w51 = self.open("2026-W51", W50_LOCK)
        self.land("CLM-OH/2026-12-05", 9000, "2026-W50")
        turns.baselines("2026-W51", self.inputs())
        self.carried = sorted(q["id"] for q in self.w51["questions"] if "carried_from" in q)

    def test_a_postponed_question_settles_in_the_turn_it_closed_with(self):
        self.delayed_turns()
        self.assertEqual(len(self.carried), 9)
        ids51 = sorted(q["id"] for q in self.w51["questions"])
        for qid in ids51:
            self.land(qid, 3.1 if qid.startswith("GAS") else 9000, "2026-W51", fetched=lock_at("2026-W51") + timedelta(days=3))
        self.dump("2026-W50", {"p": {"CLM-OH/2026-12-05": self.around("CLM-OH/2026-12-05")}})
        self.dump("2026-W51", {"p": self.all_around(ids51, turn="2026-W51")})
        by_turn = {r.turn: r.doc for r in self.settle()}
        self.assertEqual([q["id"] for q in by_turn["2026-W50"]["questions"]], ["CLM-OH/2026-12-05"])
        self.assertEqual(sorted(q["id"] for q in by_turn["2026-W51"]["questions"]), ids51)
        self.assertEqual((by_turn["2026-W50"]["players"]["p"]["n"], by_turn["2026-W51"]["players"]["p"]["n"]), (1, len(ids51)))
        self.assertTrue(set(self.carried) <= {q["id"] for q in by_turn["2026-W51"]["questions"]})

    def test_a_second_delay_after_the_next_lock_never_settles_a_question_twice(self):
        self.delayed_turns()
        self.postpone("2026-12-23T15:00:00.000Z", "2026-12-15T12:00:00.000Z")
        rerun = turns.baselines("2026-W50", self.inputs())
        self.assertTrue(set(self.carried) <= {q["id"] for q in rerun["questions"]}, "the rerun lists the carried Questions again")
        ids51 = sorted(q["id"] for q in self.w51["questions"])
        for qid in ids51:
            self.land(qid, 3.1 if qid.startswith("GAS") else 9000, "2026-W51", fetched=lock_at("2026-W51") + timedelta(days=9))
        self.dump("2026-W50", {"p": {"CLM-OH/2026-12-05": self.around("CLM-OH/2026-12-05")}})
        self.dump("2026-W51", {"p": self.all_around(ids51, turn="2026-W51")})
        results = self.settle()
        seen = [q["id"] for r in results for q in r.doc["questions"]]
        self.assertEqual(len(seen), len(set(seen)))
        self.assertEqual(sorted(q["id"] for r in results if r.turn == "2026-W50" for q in r.doc["questions"]), ["CLM-OH/2026-12-05"])
        self.assertEqual({r.turn: r.doc["players"]["p"]["n"] for r in results}, {"2026-W50": 1, "2026-W51": len(ids51)})

    def far_delay(self):
        """gas-2026-12-08 delayed to 16 December, then again to 23 December after W51 opened: once W51
        locks, the gas Questions are marked moved to W52, which has not opened, so no Turn owns them."""
        (self.data / "turns" / "2026-W50" / "baselines.json").unlink()
        self.postpone("2026-12-16T15:00:00.000Z", "2026-12-03T17:00:00.000Z")
        turns.refresh("2026-W50", datetime(2026, 12, 4, tzinfo=UTC), self.inputs())
        turns.baselines("2026-W50", self.inputs())
        self.w51 = self.open("2026-W51", W50_LOCK)
        self.land("CLM-OH/2026-12-05", 9000, "2026-W50")
        self.dump("2026-W50", {"p": {"CLM-OH/2026-12-05": self.around("CLM-OH/2026-12-05")}}, ids=["CLM-OH/2026-12-05"])
        self.postpone("2026-12-23T15:00:00.000Z", "2026-12-10T12:00:00.000Z")
        turns.refresh("2026-W51", datetime(2026, 12, 11, tzinfo=UTC), self.inputs())
        turns.baselines("2026-W51", self.inputs())
        packet = settlement.packets(self.data)["2026-W51"]
        return sorted(q["id"] for q in packet["questions"] if q.get("moved_to") == "2026-W52")

    def test_a_question_moved_two_turns_out_is_unowned_and_pending_not_a_crash(self):
        moved = self.far_delay()
        self.assertEqual(len(moved), 9)
        now = lock_at("2026-W51") + timedelta(hours=1)
        self.assertEqual([d["question"] for d in settlement.pending_prints(self.data, now) if d["question"] in moved], [])
        results = self.settle(now)
        self.assertEqual([r.turn for r in results if r.doc], ["2026-W50"])
        self.assertEqual([q["id"] for q in results[0].doc["questions"]], ["CLM-OH/2026-12-05"])

    def test_an_entry_naming_a_question_that_waits_for_its_target_turn_says_so(self):
        moved = self.far_delay()
        now = lock_at("2026-W51") + timedelta(hours=1)
        (self.data / "voids.json").write_text(json.dumps([{"question": moved[0], "reason": "r"}]))
        with self.assertRaisesRegex(settlement.Refused, rf"{moved[0]} \(waiting for its target Turn 2026-W52 to open\)") as caught:
            self.settle(now)
        self.assertNotIn("no packet holds", str(caught.exception))
        (self.data / "voids.json").unlink()
        (self.data / "errata.json").write_text(json.dumps([{"question": moved[0], "notice": "n", "value": 3.0}]))
        with self.assertRaisesRegex(settlement.Refused, "waiting for its target Turn 2026-W52"):
            self.settle(now)

    def test_a_dump_that_lists_a_question_the_packet_moved_away_is_refused(self):
        self.delayed_turns()
        gas = next(qid for qid in self.carried)
        self.dump("2026-W50", {"p": {"CLM-OH/2026-12-05": self.around("CLM-OH/2026-12-05")}},
                  ids=["CLM-OH/2026-12-05", gas])
        with self.assertRaisesRegex(settlement.Refused, "dump lists"):
            self.settle()

    def test_a_question_absent_from_its_dump_and_not_void_is_refused(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around(self.ids[1:])}, ids=self.ids[1:])
        with self.assertRaisesRegex(settlement.Refused, "dump lacks"):
            self.settle()

    def test_a_forecast_for_a_question_the_dump_does_not_list_is_refused(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        path = settlement.dump_path(self.data, "2026-W50")
        doc = json.loads(path.read_text())
        doc["forecasts"][0]["question"] = "GAS-A/2030-01-07"
        self.write_dump(path, doc)
        with self.assertRaisesRegex(settlement.Refused, "does not list"):
            self.settle()


class TrustTest(Scenario):
    def setUp(self):
        super().setUp()
        self.dump("2026-W50", {"p": self.all_around()})

    def settle_after_landing(self, **kw):
        self.land_all(ids=self.ids[1:])
        self.land(self.ids[0], 3.1, **kw)
        return self.settle()

    def test_a_first_seen_at_backdated_before_the_lock_is_not_trusted(self):
        with self.assertRaisesRegex(settlement.Refused, "after a Lock that passed in between"):
            self.settle_after_landing(fetched=W50_LOCK + timedelta(days=2), seen=W50_LOCK - timedelta(hours=1))

    def test_a_print_fetched_before_the_lock_cannot_settle(self):
        with self.assertRaisesRegex(settlement.Refused, "before the Lock"):
            self.settle_after_landing(fetched=W50_LOCK - timedelta(hours=1), seen=W50_LOCK - timedelta(hours=2))

    def test_a_print_with_no_evidence_cannot_settle(self):
        s = self.series(self.ids[0])
        led = Ledger.load(path_for(self.ledger, s.id))
        led.record(Print(s.id, s.cadence.period(self.ids[0].split("/")[1]), 3.1, None, "manual", W50_LOCK + timedelta(days=1)))
        led.save(path_for(self.ledger, s.id))
        self.land_all(ids=self.ids[1:])
        write_json(settlement.print_path(self.data, "2026-W50", self.ids[0]), {
            "question": self.ids[0], "fetched_at": instant_ms(W50_LOCK + timedelta(days=1)), "value": 3.1})
        with self.assertRaisesRegex(settlement.Refused, "cites no evidence"):
            self.settle()

    def test_a_snapshot_the_ledger_disagrees_with_is_refused(self):
        self.land_all(ids=self.ids[1:])
        self.land(self.ids[0], 3.1)
        path = settlement.print_path(self.data, "2026-W50", self.ids[0])
        snap = json.loads(path.read_text())
        snap["value"] = 9.9
        path.write_text(json.dumps(snap))
        with self.assertRaisesRegex(settlement.Refused, "snapshot reads 9.9"):
            self.settle()

    def test_a_late_first_seen_at_is_fine(self):
        (result,) = self.settle_after_landing(fetched=W50_LOCK + timedelta(days=2), seen=W50_LOCK + timedelta(days=1))
        late = next(q for q in result.doc["questions"] if q["id"] == self.ids[0])
        self.assertEqual((late["status"], late.get("print")), ("settled", 3.1))
        self.assertEqual(self.scores(), result.doc)

    def test_a_snapshot_of_another_question_is_refused(self):
        self.land(self.ids[0], 3.1)
        path = settlement.print_path(self.data, "2026-W50", self.ids[0])
        snap = json.loads(path.read_text())
        snap["question"] = self.ids[1]
        path.write_text(json.dumps(snap))
        with self.assertRaisesRegex(settlement.Refused, "not the snapshot"):
            self.settle()

    def test_a_dump_edited_after_it_was_committed_is_refused_naming_the_file(self):
        self.land_all()
        path = settlement.dump_path(self.data, "2026-W50")
        path.write_bytes(path.read_bytes().replace(b'"forecasts"', b'"forecasts" '))
        with self.assertRaisesRegex(settlement.Refused, r"dump-20261207T0500Z\.json: its sha256 \w+ differs from the digest"):
            self.settle()
        self.assertFalse(settlement.scores_path(self.data, "2026-W50").exists())

    def test_a_dump_with_no_ots_is_refused_naming_the_file(self):
        self.land_all()
        settlement.ots_path(self.data, "2026-W50").unlink()
        with self.assertRaisesRegex(settlement.Refused, r"dump-20261207T0500Z\.json has no dump-20261207T0500Z\.json\.ots; run lock commit"):
            self.settle()

    def test_an_ots_that_does_not_parse_is_refused(self):
        self.land_all()
        settlement.ots_path(self.data, "2026-W50").write_bytes(b"not a proof")
        with self.assertRaisesRegex(settlement.Refused, r"json\.ots: not a valid \.ots"):
            self.settle()

    def test_an_upgraded_ots_for_the_same_dump_settles_as_before(self):
        self.land_all()
        path = settlement.ots_path(self.data, "2026-W50")
        proof = ots.parse_proof(path.read_bytes())
        path.write_bytes(ots.proof_bytes(ots.Proof(proof.digest, (ots.Step(0x08, b"", (ots.bitcoin(800_000),)),))))
        self.assertEqual(len(self.settle()), 1)


class BaselinesFromTheLedgerTest(Scenario):
    def test_baselines_json_that_the_ledger_cannot_rebuild_is_refused(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        base_path = self.data / "turns" / "2026-W50" / "baselines.json"
        base = json.loads(base_path.read_text())
        base["questions"][0]["spread"]["high"] += 1
        base_path.write_text(json.dumps(base))
        with self.assertRaisesRegex(settlement.Refused, "differs from the ledger"):
            self.settle()

    def test_the_refusal_names_the_print_the_baselines_were_written_without(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        base_path = self.data / "turns" / "2026-W50" / "baselines.json"
        base = json.loads(base_path.read_text())
        entry = base["questions"][0]
        sid = entry["id"].split("/")[0]
        *_, older, newest = Ledger.load(path_for(self.ledger, sid)).as_of(W50_LOCK)
        entry["naive"] |= {"period": str(older.period), "value": entry["naive"]["value"] + 1}
        base_path.write_text(json.dumps(base))
        seen = instant_ms(newest.first_seen_at)
        with self.assertRaisesRegex(
                settlement.Refused,
                rf"{sid} {newest.period} has first_seen_at {seen}, at or before the Lock, so the ledger rebuilds the "
                rf"Baselines from it, but baselines.json was written from {older.period}"):
            self.settle()

    def test_the_refusal_names_a_print_the_ledger_first_saw_after_the_lock(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        base_path = self.data / "turns" / "2026-W50" / "baselines.json"
        base = json.loads(base_path.read_text())
        entry = base["questions"][0]
        sid = entry["id"].split("/")[0]
        led = Ledger.load(path_for(self.ledger, sid))
        *_, newest = led.as_of(W50_LOCK)
        led.versions[newest.period][0] = replace(newest, first_seen_at=W50_LOCK + timedelta(hours=1))
        led.save(path_for(self.ledger, sid))
        with self.assertRaisesRegex(
                settlement.Refused,
                rf"baselines.json was written from {sid} {newest.period}, which the ledger first saw at "
                rf"{instant_ms(W50_LOCK + timedelta(hours=1))}, after the Lock"):
            self.settle()

    def test_a_series_discontinued_after_the_lock_still_settles_on_its_print(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        sid = self.ids[0].split("/")[0]
        led = Ledger.load(path_for(self.ledger, sid))
        led.series = replace(led.series, discontinued="replaced after the Lock")
        led.save(path_for(self.ledger, sid))
        doc = self.settle()[0].doc
        self.assertEqual((doc["questions"][0]["status"], doc["players"]["p"]["n"]), ("settled", 10))

    def test_a_print_backdated_into_the_ledger_after_the_lock_changes_what_the_baselines_rebuild(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        s = self.gas[next(q.split("/")[0] for q in self.ids if q.startswith("GAS"))]
        led = Ledger.load(path_for(self.ledger, s.id))
        newest = max(led.versions)
        led.versions[newest][0] = Print(s.id, newest, led.versions[newest][0].value + 1, None, "r", W50_LOCK - timedelta(days=1))
        led.save(path_for(self.ledger, s.id))
        with self.assertRaises(settlement.Refused):
            self.settle()

    def test_a_monthly_nsa_spread_rebuilds_from_the_ledger_but_not_from_the_packets_36_months(self):
        led = Ledger.load(Path(__file__).resolve().parents[1] / "fixtures" / "game" / "ledger" / "FX-NSA-M.json")
        registry = mock.patch.dict(sources.SOURCES, {led.series.source: SimpleNamespace(NAME="Fixture", LABEL="Fixture", SERIES=())})
        registry.start()
        self.addCleanup(registry.stop)
        lock = datetime(2026, 12, 7, 5, tzinfo=UTC)
        prints = led.as_of(lock)
        target = Month(2026, 11)
        full = bl.baselines(led.series, prints, target)
        with self.assertRaisesRegex(bl.Ineligible, "22 of 36"):
            bl.baselines(led.series, prints[-36:], target)
        q = {"period": "2026-11"}
        places = led.series.decimals + 1
        held = {"naive": {"value": full.naive.value},
                "spread": {k: round(getattr(full.spread, k), places) for k in ("low", "median", "high")}}
        settlement.verify_baselines("FX-NSA-M/2026-11", held, q, led, lock)
        held["spread"]["high"] += 0.5
        with self.assertRaisesRegex(settlement.Refused, "differs from the ledger"):
            settlement.verify_baselines("FX-NSA-M/2026-11", held, q, led, lock)


class ThroughputTest(Scenario):
    def test_a_thousand_players_settle_in_well_under_ten_seconds(self):
        self.land_all()
        spread = {pid: self.all_around(spread=0.01 * (i % 7 + 1), shift=0.001 * (i % 11)) for i, pid in enumerate(f"p{i:04d}" for i in range(1000))}
        for i, pid in enumerate(spread):
            if i % 3 == 0:
                spread[pid] = dict(list(spread[pid].items())[: 3 + i % 5])
        self.dump("2026-W50", spread)
        started = time.perf_counter()
        doc = self.settle()[0].doc
        took = time.perf_counter() - started
        self.assertEqual(len(doc["players"]), 1000)
        self.assertEqual({p["n"] for p in doc["players"].values()}, {10})
        self.assertLess(took, 10)


class CommandTest(Scenario):
    def run_main(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = main([*argv])
            except SystemExit as exc:
                code = exc.code
                if isinstance(code, str):
                    err.write(code + "\n")
                    code = 1
        return code, out.getvalue(), err.getvalue()

    def settle_args(self):
        return ["settle", "--data", str(self.data), "--ledger", str(self.ledger), "--now", "2026-12-20T00:00Z"]

    def test_settle_reports_each_turn_and_a_rerun_says_unchanged(self):
        self.land_all(ids=self.ids[:7])
        self.dump("2026-W50", {"p": self.all_around()})
        code, out, _ = self.run_main(*self.settle_args())
        self.assertEqual((code, out), (0, "2026-W50: 7 settled, 0 Void, 3 pending; 1 Players; scores.json written\n"))
        self.assertEqual(self.run_main(*self.settle_args())[1], out.replace("written", "unchanged"))

    def test_settle_waits_for_a_dump_and_exits_0(self):
        code, out, _ = self.run_main(*self.settle_args())
        self.assertEqual((code, out), (0, "2026-W50 is waiting for its dump (run lock commit)\n"))
        self.assertFalse(settlement.scores_path(self.data, "2026-W50").exists())

    def test_settle_before_the_lock_passes_lists_no_turn(self):
        self.dump("2026-W50", {"p": self.all_around()})
        code, out, _ = self.run_main("settle", "--data", str(self.data), "--ledger", str(self.ledger), "--now", "2026-12-06T00:00Z")
        self.assertEqual((code, out), (0, "no Turn has locked\n"))

    def test_a_refusal_exits_1_with_the_reason(self):
        self.dump("2026-W50", {"p": self.all_around()}, ids=self.ids[1:])
        code, _, err = self.run_main(*self.settle_args())
        self.assertEqual(code, 1)
        self.assertIn("settle: 2026-W50: the dump lacks", err)

    def test_a_missing_players_json_is_refused_with_the_fix_named_and_writes_nothing(self):
        self.dump("2026-W50", {"p": self.all_around()})
        (self.data / "players.json").unlink()
        code, _, err = self.run_main(*self.settle_args())
        self.assertEqual(code, 1)
        self.assertIn("players.json is missing; run players export before settle", err)
        self.assertFalse(settlement.scores_path(self.data, "2026-W50").exists())

    def test_a_turn_that_has_not_locked_needs_no_players_json(self):
        (self.data / "players.json").unlink()
        code, out, _ = self.run_main("settle", "--data", str(self.data), "--ledger", str(self.ledger),
                                     "--now", "2026-12-06T00:00Z")
        self.assertEqual((code, out), (0, "no Turn has locked\n"))

    def test_an_operator_file_under_turns_is_refused_naming_the_path_settle_reads(self):
        self.land_all()
        self.dump("2026-W50", {"p": self.all_around()})
        for name in ("errata.json", "voids.json"):
            for folder in (self.data / "turns", self.data / "turns" / "2026-W50"):
                misplaced = folder / name
                misplaced.write_text("[]")
                code, _, err = self.run_main(*self.settle_args())
                self.assertEqual(code, 1)
                self.assertIn(f"{misplaced} is not read; {name} sits directly under the data folder, as {self.data / name}", err)
                misplaced.unlink()
        self.assertEqual(self.run_main(*self.settle_args())[0], 0)

    def fake_gas(self, week_end, fetched, body=b"<page>3.1</page>"):
        """A source whose latest page prints every gas Series' Question for the week."""
        gas = self.sources["gas"]
        raw_dir = self.tmp / "raw"
        raw.save(raw_dir / "gas", raw.Raw("https://agency.example/gas", body, fetched))

        def fetch_latest(now, get):
            page = get("https://agency.example/gas")
            return [Print(sid, Week(week_end), 3.1, None, "gas-2026-12-08", min(fetched, now), page.evidence) for sid in GAS]

        gas.fetch_latest, gas.backfill = fetch_latest, lambda now, get: []
        return raw_dir

    def test_prints_poll_records_snapshots_refreshes_and_a_rerun_writes_nothing(self):
        raw_dir = self.fake_gas(date(2026, 12, 7), W50_LOCK + timedelta(days=1, hours=11))
        now = "2026-12-09T05:00Z"
        argv = ["prints", "poll", "--now", now, "--data", str(self.data), "--ledger", str(self.ledger),
                "--offline", "--raw", str(raw_dir)]
        with mock.patch.object(sources, "SOURCES", self.sources):
            code, out, err = self.run_main(*argv)
            self.assertEqual(code, 0, err)
            gas_ids = [q for q in self.ids if q.startswith("GAS")]
            self.assertIn(f"gas: {len(GAS)} new Prints, {len(gas_ids)} snapshots written, 0 Questions still waiting", out)
            self.assertIn("2026-W51: no packet; turn refresh skipped", out)
            for qid in gas_ids:
                snap = json.loads(settlement.print_path(self.data, "2026-W50", qid).read_text())
                self.assertEqual((snap["value"], snap["release"], snap["fetched_at"]), (3.1, "gas-2026-12-08", "2026-12-08T16:00:00Z"))
                self.assertEqual(proofs.read_page(self.data, "2026-W50", snap["sha256"]), b"<page>3.1</page>")
            self.assertFalse(settlement.print_path(self.data, "2026-W50", "CLM-OH/2026-12-05").exists())
            before = sorted((str(p), p.stat().st_mtime_ns) for p in self.tmp.rglob("*") if p.is_file())
            code, out, _ = self.run_main(*argv)
            self.assertEqual(code, 0)
            self.assertIn("no Release is due", out)
            self.assertEqual(sorted((str(p), p.stat().st_mtime_ns) for p in self.tmp.rglob("*") if p.is_file()), before)

    def poll(self, raw_dir, now="2026-12-09T05:00Z"):
        argv = ["prints", "poll", "--now", now, "--data", str(self.data), "--ledger", str(self.ledger),
                "--offline", "--raw", str(raw_dir)]
        with mock.patch.object(sources, "SOURCES", self.sources):
            return self.run_main(*argv)

    def test_prints_poll_writes_no_snapshot_for_a_page_fetched_before_the_lock(self):
        gas_ids = [q for q in self.ids if q.startswith("GAS")]
        code, out, err = self.poll(self.fake_gas(date(2026, 12, 7), W50_LOCK - timedelta(hours=1)))
        self.assertEqual(code, 0, err)
        self.assertIn(f"0 snapshots written, {len(gas_ids)} Questions still waiting", out)
        self.assertFalse((self.data / "turns" / "2026-W50" / "prints").exists())
        code, out, err = self.poll(self.fake_gas(date(2026, 12, 7), W50_LOCK + timedelta(days=1, hours=11)))
        self.assertEqual(code, 0, err)
        self.assertIn(f"{len(gas_ids)} snapshots written, 0 Questions still waiting", out)
        for qid in gas_ids:
            snap = json.loads(settlement.print_path(self.data, "2026-W50", qid).read_text())
            self.assertEqual(snap["fetched_at"], "2026-12-08T16:00:00Z")

    def test_prints_poll_checks_the_page_before_it_writes_the_ledger(self):
        def tree():
            return {str(p): p.read_bytes() for root in (self.ledger, self.data) for p in root.rglob("*") if p.is_file()}

        before = tree()
        raw_dir = self.fake_gas(date(2026, 12, 7), W50_LOCK + timedelta(days=1, hours=11),
                                b"<page>3.1 clientip(203.0.113.7)</page>")
        code, _, err = self.poll(raw_dir)
        self.assertEqual(code, 1)
        self.assertIn("a page still carries a clientip after stripping it", err)
        self.assertEqual(tree(), before)

    def test_prints_poll_leaves_a_question_whose_release_is_not_due_alone(self):
        raw_dir = self.fake_gas(date(2026, 12, 7), W50_LOCK + timedelta(days=1))
        argv = ["prints", "poll", "--now", "2026-12-07T06:00Z", "--data", str(self.data), "--ledger", str(self.ledger),
                "--offline", "--raw", str(raw_dir)]
        with mock.patch.object(sources, "SOURCES", self.sources):
            code, out, _ = self.run_main(*argv)
        self.assertEqual(code, 0)
        self.assertIn("no Release is due", out)
        self.assertFalse((self.data / "turns" / "2026-W50" / "prints").exists())

    def test_a_polled_print_that_the_ledger_already_holds_differently_writes_no_snapshot(self):
        raw_dir = self.fake_gas(date(2026, 12, 7), W50_LOCK + timedelta(days=1, hours=11))
        sid = GAS[0]
        led = Ledger.load(path_for(self.ledger, sid))
        led.record(Print(sid, Week(date(2026, 12, 7)), 2.0, None, "x", W50_LOCK + timedelta(days=1, hours=10)))
        led.save(path_for(self.ledger, sid))
        argv = ["prints", "poll", "--now", "2026-12-09T05:00Z", "--data", str(self.data), "--ledger", str(self.ledger),
                "--offline", "--raw", str(raw_dir)]
        with mock.patch.object(sources, "SOURCES", self.sources):
            code, _, err = self.run_main(*argv)
        self.assertEqual(code, 0)
        self.assertIn("errata candidate", err)
        self.assertFalse(settlement.print_path(self.data, "2026-W50", f"{sid}/2026-12-07").exists())

    def test_the_commands_that_need_the_worker_say_so_when_it_is_not_configured(self):
        self.open("2026-W51", W50_LOCK)
        clock = ["--now", "2026-12-07T06:00Z"]
        with mock.patch.dict("os.environ", {}, clear=True):
            for argv in (["lock", "commit", *clock], ["questions", "sync", *clock], ["players", "export"]):
                code, _, err = self.run_main(*argv, "--data", str(self.data))
                self.assertEqual(code, 1)
                self.assertRegex(err, f"^{argv[0]}: WORKER_ORIGIN is not set")

    def test_players_export_writes_the_workers_list_and_a_rerun_says_unchanged(self):
        rows = {"players": [{"id": "a", "kind": "human", "display_name": "Ada", "owner_id": None, "operator_run": False,
                             "created_at": "2026-11-01T00:00:00.000Z", "retired_at": None, "deleted_at": None}]}
        with mock.patch("game.worker_client.Worker.players", return_value=rows), \
                mock.patch.dict("os.environ", {"WORKER_ORIGIN": "https://x", "OPS_TOKEN": "t"}):
            first = self.run_main("players", "export", "--data", str(self.data))
            second = self.run_main("players", "export", "--data", str(self.data))
        self.assertEqual(first[1], "players.json: 1 Players, written\n")
        self.assertEqual(second[1], "players.json: 1 Players, unchanged\n")
        self.assertEqual(json.loads((self.data / "players.json").read_text()), rows)

    def test_questions_sync_sends_the_open_turns_questions(self):
        sent = []
        packet = self.open("2026-W51", W50_LOCK)
        with mock.patch("game.worker_client.Worker.sync_questions", side_effect=lambda qs: sent.append(qs) or [qs[0]["id"]]), \
                mock.patch.dict("os.environ", {"WORKER_ORIGIN": "https://x", "OPS_TOKEN": "t"}):
            code, out, _ = self.run_main("questions", "sync", "--data", str(self.data), "--now", "2026-12-07T06:00Z")
        self.assertEqual(code, 0)
        self.assertEqual({q["turn"] for q in sent[0]}, {"2026-W51"})
        self.assertEqual(sorted(q["id"] for q in sent[0]), sorted(q["id"] for q in packet["questions"]))
        self.assertTrue(out.startswith(f"2026-W51: {len(packet['questions'])} Questions sent, 1 changed"))

    def test_questions_sync_before_the_turn_opens_exits_1(self):
        code, _, err = self.run_main("questions", "sync", "--data", str(self.data), "--now", "2026-12-07T06:00Z")
        self.assertEqual(code, 1)
        self.assertIn("2026-W51 has no packet; run turn open first", err)


if __name__ == "__main__":
    unittest.main()
