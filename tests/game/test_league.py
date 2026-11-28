"""League: Standing, Titles, Governors, Golden ages and sanctions, per #13, #19 point 7 and #24 items 21 and 22."""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from game import league, settlement, sources
from game.__main__ import main
from game.ledger import series_json
from game.league import Player, Sanctions, build

STATE = "OH"


def question(qid, status="settled", spread=0.0, printed=1.0):
    doc = {"id": qid, "status": status}
    if status == "settled":
        doc |= {"print": printed, "naive": {"points": 0.0}, "spread": {"points": spread}}
    return doc


def settled_turn(turn, qids, rows, **kw):
    return turn, {"turn": turn, "questions": [question(q, **kw) for q in qids], "players": rows}


def fc(points, low=0.0, high=2.0):
    return {"low": low, "median": 1.0, "high": high, "score": 0.5, "points": points}


def skipped(points, qids):
    """A row that carries `points` and skipped every one of `qids`, so n is len(qids)."""
    return {"n": len(qids), "points": points, "forecasts": {}, "skips": list(qids)}


def played(forecasts, skips=()):
    return {"n": len(forecasts) + len(skips), "points": sum(f["points"] for f in forecasts.values()),
            "forecasts": forecasts, "skips": list(skips)}


def people(*pids, kind="human"):
    return {pid: Player(pid, pid.upper(), kind, None, False, False) for pid in pids}


def states_of(*turn_docs, state=STATE):
    return {q["id"]: state for _, doc in turn_docs for q in doc["questions"]}


def standings(table):
    return {r["id"]: (r["rank"], r["title"]) for r in table["players"]}


QIDS30 = [f"Q{i:02d}" for i in range(30)]


def ladder(points, spread=0.0, sanctions=Sanctions(), extra=()):
    """One Turn of 30 settled Questions, where each Player skipped all of them with total `points`.
    Spread's Points on each Question are `spread`, so Spread's Standing is `spread`."""
    turn = settled_turn("2026-W50", QIDS30, {pid: skipped(p, QIDS30) for pid, p in points.items()} | dict(extra),
                        spread=spread)
    return build([turn], people(*points, *dict(extra)), sanctions, states_of(turn))


class StandingTest(unittest.TestCase):
    def test_standing_is_points_over_the_larger_of_n_and_30_and_rank_follows_it(self):
        qids = QIDS30[:12]
        turn = settled_turn("2026-W50", qids, {"ada": skipped(6.0, qids), "bob": skipped(1.2, qids)})
        table = build([turn], people("ada", "bob"), Sanctions(), states_of(turn)).table
        ada, bob = table["players"]
        self.assertEqual((ada["id"], ada["n"], ada["standing"], ada["rank"]), ("ada", 12, 0.2, 1))
        self.assertEqual((bob["standing"], bob["rank"]), (0.04, 2))

    def test_a_player_with_n_of_12_is_provisional_and_settler_even_when_leading(self):
        qids = QIDS30[:12]
        turn = settled_turn("2026-W50", qids, {"ada": skipped(9.0, qids)})
        row = build([turn], people("ada"), Sanctions(), states_of(turn)).table["players"][0]
        self.assertEqual((row["provisional"], row["title"], row["rank"], row["standing"]), (True, "Settler", 1, 0.3))

    def test_baselines_are_listed_apart_from_ranks_and_naive_stands_at_zero(self):
        table = ladder({"ada": 3.0}, spread=0.1).table
        naive, spread = table["baselines"]
        self.assertEqual((naive["standing"], naive["n"], naive["kind"]), (0.0, 30, "baseline"))
        self.assertEqual((spread["standing"], spread["points"]), (0.1, 3.0))
        self.assertNotIn("naive", {r["id"] for r in table["players"]})

    def test_points_count_only_from_settled_questions(self):
        turn = ("2026-W50", {"turn": "2026-W50", "questions": [question("Q1"), question("Q2", "pending")],
                             "players": {"ada": played({"Q1": fc(0.4)})}})
        row = build([turn], people("ada"), Sanctions(), states_of(turn)).table["players"][0]
        self.assertEqual((row["points"], row["n"]), (0.4, 1))

    def test_a_players_n_that_disagrees_with_their_forecasts_is_refused(self):
        row = played({"Q1": fc(0.4)}) | {"n": 2}
        turn = settled_turn("2026-W50", ["Q1"], {"ada": row})
        with self.assertRaisesRegex(settlement.Refused, "n is 2"):
            build([turn], people("ada"), Sanctions(), states_of(turn))

    def test_a_player_missing_from_players_json_is_refused(self):
        turn = settled_turn("2026-W50", ["Q1"], {"ghost": played({"Q1": fc(0.1)})})
        with self.assertRaisesRegex(settlement.Refused, "ghost, whom players.json does not list"):
            build([turn], people("ada"), Sanctions(), states_of(turn))

    def test_a_question_settled_in_two_turns_is_refused_naming_both(self):
        first = settled_turn("2026-W49", ["Q1"], {"ada": played({"Q1": fc(0.2)})})
        second = settled_turn("2026-W50", ["Q1"], {"ada": played({"Q1": fc(0.2)})})
        with self.assertRaisesRegex(settlement.Refused, "Q1 is settled in both 2026-W49 and 2026-W50"):
            build([first, second], people("ada"), Sanctions(), states_of(first, second))


class TitleTest(unittest.TestCase):
    def titles(self, table):
        return {r["id"]: r["title"] for r in table["players"]}

    def test_each_boundary_of_the_ladder(self):
        points = {"neg": -3.0, "zero": 0.0, "at_spread": 6.0, "just_above": 6.3}
        points |= {f"p{i:03d}": 9.0 + i * 0.3 for i in range(1, 101)}
        table = ladder(points, spread=0.2, extra={"prov": skipped(50.0, QIDS30[:29])}).table
        t = self.titles(table)
        self.assertEqual(t["prov"], "Settler")
        self.assertEqual((t["neg"], t["zero"], t["at_spread"]), ("Chieftain", "Warlord", "Warlord"))
        self.assertEqual(t["just_above"], "Prince")
        top = [t[f"p{i:03d}"] for i in range(100, 0, -1)]
        self.assertEqual(top[:1], ["Deity"])
        self.assertEqual(top[1:3], ["Immortal"] * 2)
        self.assertEqual(top[3:10], ["Emperor"] * 7)
        self.assertEqual(top[10:25], ["King"] * 15)
        self.assertEqual(top[25:], ["Prince"] * 75)
        self.assertEqual(standings(table)["prov"], (1, "Settler"))

    def test_the_30th_settled_or_skipped_question_ends_provisional(self):
        table = ladder({"ada": 3.0}, extra={"bob": skipped(3.0, QIDS30[:29])}).table
        self.assertEqual(self.titles(table), {"ada": "Deity", "bob": "Settler"})

    def test_spread_below_zero_leaves_warlord_and_prince_counting_from_zero(self):
        table = ladder({"neg": -3.0, "zero": 0.0, "pos": 3.0, "pos2": 1.5}, spread=-0.5).table
        t = self.titles(table)
        self.assertEqual((t["neg"], t["zero"], t["pos2"]), ("Chieftain", "Warlord", "Prince"))
        self.assertEqual(t["pos"], "Deity")

    def test_with_spread_below_zero_the_top_pool_counts_from_zero_so_a_negative_standing_is_never_a_king(self):
        points = {f"pos{i:02d}": 3.0 - 0.3 * i for i in range(10)} | {"zero": 0.0}
        points |= {f"mid{j:02d}": -0.3 * (j + 1) for j in range(30)} | {"low0": -30.0, "low1": -40.0, "low2": -50.0}
        t = self.titles(ladder(points, spread=-1.0).table)
        self.assertEqual((t["pos00"], t["pos01"], t["pos02"], t["pos09"]), ("Deity", "King", "Prince", "Prince"))
        self.assertEqual({t[f"mid{j:02d}"] for j in range(30)} | {t["low0"], t["low1"], t["low2"]}, {"Chieftain"})
        self.assertEqual(t["zero"], "Warlord")
        nobody_above_zero = self.titles(ladder({f"neg{i:02d}": -0.3 * (i + 1) for i in range(12)}, spread=-1.0).table)
        self.assertEqual(nobody_above_zero["neg00"], "Deity")
        self.assertEqual({t for pid, t in nobody_above_zero.items() if pid != "neg00"}, {"Chieftain"})

    def test_deity_is_the_top_non_provisional_non_excluded_player(self):
        provisional = {"prov": skipped(99.0, QIDS30[:5])}
        table = ladder({"ada": 9.0, "bob": 6.0}, spread=0.0, extra=provisional).table
        self.assertEqual(self.titles(table), {"prov": "Settler", "ada": "Deity", "bob": "Prince"})
        self.assertEqual(standings(table)["prov"], (1, "Settler"))
        excluded = ladder({"ada": 9.0, "bob": 6.0}, sanctions=Sanctions(excluded={"ada": "x"})).table
        self.assertEqual(self.titles(excluded), {"ada": None, "bob": "Deity"})

    def test_deity_is_the_top_player_whatever_their_standing_against_spread(self):
        at = self.titles(ladder({"ada": 15.0, "bob": 3.0}, spread=0.5).table)
        below = self.titles(ladder({"ada": 6.0, "bob": 3.0}, spread=0.5).table)
        negative = self.titles(ladder({"ada": -3.0, "bob": -6.0}, spread=0.5).table)
        self.assertEqual(at, {"ada": "Deity", "bob": "Warlord"})
        self.assertEqual(below, {"ada": "Deity", "bob": "Warlord"})
        self.assertEqual(negative, {"ada": "Deity", "bob": "Chieftain"})

    def test_a_provisional_leader_stays_settler_and_is_no_part_of_the_percentiles(self):
        points = {f"p{i}": 3.0 + i for i in range(8)}
        table = ladder(points, spread=0.0, extra={"prov": skipped(500.0, QIDS30[:29])}).table
        self.assertEqual(self.titles(table)["prov"], "Settler")
        self.assertEqual(self.titles(table)["p7"], "Deity")
        self.assertEqual(self.titles(table)["p6"], "King")
        self.assertEqual(self.titles(table)["p5"], "Prince")

    def test_percentiles_count_only_players_above_spread(self):
        points = {"low1": -1.0, "low2": 0.0, "low3": 0.5, "low4": 1.0, "high1": 7.0, "high2": 9.0, "high3": 12.0, "high4": 15.0}
        t = self.titles(ladder(points, spread=0.2).table)
        self.assertEqual(t["high4"], "Deity")
        self.assertEqual((t["high3"], t["high2"], t["high1"]), ("Prince", "Prince", "Prince"))

    def test_changes_name_the_turn_that_made_a_player_king(self):
        qids = QIDS30
        later = [f"R{i:02d}" for i in range(30)]
        first = settled_turn("2026-W49", qids, {f"p{i:02d}": skipped(1.0 + i * 0.1, qids) for i in range(16)})
        second = settled_turn("2026-W50", later, {f"p{i:02d}": skipped(0.0, later) for i in range(16)} | {"p00": skipped(1.35, later)})
        out = build([first, second], people(*(f"p{i:02d}" for i in range(16))), Sanctions(), states_of(first, second))
        self.assertEqual(out.changes["2026-W49"]["titles"][0], {"player": "p15", "from": "Settler", "to": "Deity"})
        moved = [c for c in out.changes["2026-W50"]["titles"] if c["player"] == "p00"]
        self.assertEqual(moved, [{"player": "p00", "from": "Prince", "to": "King"}])


class SanctionTest(unittest.TestCase):
    def test_an_excluded_player_has_no_rank_title_or_governor_and_nobody_elses_points_move(self):
        qids = QIDS30
        forecasts = {f"Q{i:02d}": fc(0.1) for i in range(30)}
        rows = {"ada": played(forecasts), "bob": played({k: fc(0.05) for k in forecasts}), "cy": skipped(0.3, qids)}
        turn = settled_turn("2026-W50", qids, rows)
        args = (people("ada", "bob", "cy"),)
        before = build([turn], *args, Sanctions(), states_of(turn))
        after = build([turn], *args, Sanctions(excluded={"ada": "second account"}), states_of(turn))

        def key(out):
            return {r["id"]: (r["points"], r["n"], r["standing"]) for r in out.table["players"]}

        self.assertEqual(key(before), key(after))
        rows = {r["id"]: r for r in after.table["players"]}
        self.assertEqual((rows["ada"]["rank"], rows["ada"]["title"], rows["ada"]["excluded"], rows["ada"]["governs"]),
                         (None, None, True, []))
        self.assertEqual(rows["ada"]["sanctions"], [{"action": "exclude", "reason": "second account"}])
        self.assertEqual((rows["bob"]["title"], rows["bob"]["rank"]), ("Deity", 1))
        self.assertEqual(before.table["governors"][STATE]["player"], "ada")
        self.assertEqual(after.table["governors"][STATE]["player"], "bob")
        self.assertEqual(after.table["players"][-1]["id"], "ada")

    def test_an_excluded_player_is_left_out_of_the_percentiles(self):
        points = {f"p{i}": 3.0 + i for i in range(4)}
        plain = ladder(points).table
        with_top = ladder(points | {"cheat": 99.0}, sanctions=Sanctions(excluded={"cheat": "x"})).table
        self.assertEqual({r["id"]: r["title"] for r in plain["players"]},
                         {r["id"]: r["title"] for r in with_top["players"] if r["id"] != "cheat"})

    def test_relabel_changes_kind_and_keeps_the_record(self):
        qids = ["Q1"]
        turn = settled_turn("2026-W50", qids, {"bot": played({"Q1": fc(0.3)})})
        agents = people("bot", kind="agent")
        plain = build([turn], agents, Sanctions(), states_of(turn))
        relabelled = build([turn], agents, Sanctions(relabelled={"bot": "edited by hand"}), states_of(turn))
        self.assertEqual(plain.table["players"][0]["kind"], "agent")
        row = relabelled.table["players"][0]
        self.assertEqual((row["kind"], row["points"], row["n"]), ("human", 0.3, 1))
        self.assertEqual(dict(relabelled.records())["bot"], dict(plain.records())["bot"])


class GovernorTest(unittest.TestCase):
    def governors(self, *turns, **kw):
        return build(list(turns), people(*{pid for _, d in turns for pid in d["players"]}), Sanctions(), states_of(*turns, **kw)).table["governors"]

    def five(self, points):
        return played({f"Q{i}": fc(p) for i, p in enumerate(points, 1)})

    def test_the_best_standing_in_the_state_governs_and_is_divided_by_n(self):
        turn = settled_turn("2026-W50", [f"Q{i}" for i in range(1, 6)],
                            {"ada": self.five([0.1] * 5), "bob": self.five([0.3, 0.3, 0.3, 0, 0])})
        gov = self.governors(turn)
        self.assertEqual(gov[STATE], {"player": "bob", "n": 5, "standing": 0.18})

    def test_a_tie_goes_to_the_larger_n(self):
        qids = [f"Q{i}" for i in range(1, 7)]
        turn = settled_turn("2026-W50", qids, {"ada": played({q: fc(0.2) for q in qids[:5]}),
                                               "bob": played({q: fc(0.2) for q in qids})})
        self.assertEqual(self.governors(turn)[STATE], {"player": "bob", "n": 6, "standing": 0.2})

    def test_a_tie_in_standing_and_n_goes_to_the_earlier_first_forecast(self):
        first = settled_turn("2026-W49", ["Q1", "Q2", "Q3"],
                             {"dee": played({"Q1": fc(0.1), "Q2": fc(0.1), "Q3": fc(0.1)}), "cy": skipped(0.0, ["Q1", "Q2", "Q3"])})
        second = settled_turn("2026-W50", ["Q4", "Q5"],
                              {"dee": played({"Q4": fc(0.1), "Q5": fc(0.1)}), "cy": played({"Q4": fc(0.3), "Q5": fc(0.2)})})
        self.assertEqual(self.governors(first, second)[STATE]["player"], "dee")

    def test_a_forecast_on_a_void_question_is_not_a_players_first_forecast_in_the_state(self):
        void = ("2026-W49", {"turn": "2026-W49", "questions": [question("Q0", "void")],
                             "players": {"dee": {"n": 0, "points": 0.0, "forecasts": {"Q0": fc(0.0)}, "skips": []}}})
        second = settled_turn("2026-W50", [f"Q{i}" for i in range(1, 6)], {"dee": self.five([0.1] * 5), "cy": self.five([0.1] * 5)})
        self.assertEqual(self.governors(void, second)[STATE], {"player": "cy", "n": 5, "standing": 0.1})

    def test_a_governor_needs_a_standing_above_zero_and_five_questions(self):
        zero = settled_turn("2026-W50", [f"Q{i}" for i in range(1, 6)], {"ada": self.five([0.1, -0.1, 0.2, -0.2, 0.0])})
        self.assertEqual(self.governors(zero), {})
        negative = settled_turn("2026-W50", [f"Q{i}" for i in range(1, 6)], {"ada": self.five([-0.1] * 5)})
        self.assertEqual(self.governors(negative), {})
        four = settled_turn("2026-W50", ["Q1", "Q2", "Q3", "Q4"], {"ada": played({f"Q{i}": fc(0.5) for i in range(1, 5)})})
        self.assertEqual(self.governors(four), {})

    def test_skips_count_in_the_states_n(self):
        qids = [f"Q{i}" for i in range(1, 7)]
        turn = settled_turn("2026-W50", qids, {"ada": played({q: fc(0.5) for q in qids[:5]}, skips=["Q6"])})
        self.assertEqual(self.governors(turn)[STATE], {"player": "ada", "n": 6, "standing": round(2.5 / 6, 9)})

    def test_states_are_counted_apart_and_a_questions_state_is_its_places(self):
        qids = [f"Q{i}" for i in range(1, 11)]
        turn = settled_turn("2026-W50", qids, {"ada": played({q: fc(0.2) for q in qids[:5]}),
                                               "bob": played({q: fc(0.1) for q in qids[5:]})})
        states = {q: "OH" if i < 5 else "TX" for i, q in enumerate(qids)}
        out = build([turn], people("ada", "bob"), Sanctions(), states)
        self.assertEqual({s: g["player"] for s, g in out.table["governors"].items()}, {"OH": "ada", "TX": "bob"})
        ada = {r["id"]: r for r in out.table["players"]}["ada"]
        self.assertEqual(ada["governs"], ["OH"])

    def test_a_pending_question_counts_for_no_state(self):
        turn = ("2026-W50", {"turn": "2026-W50", "questions": [question(f"Q{i}") for i in range(1, 5)] + [question("Q5", "pending")],
                             "players": {"ada": played({f"Q{i}": fc(0.5) for i in range(1, 5)})}})
        self.assertEqual(self.governors(turn), {})

    def test_a_seat_changes_hands_and_changes_json_names_the_new_governor(self):
        qids = [f"Q{i}" for i in range(1, 6)]
        first = settled_turn("2026-W49", qids, {"ada": self.five([0.1] * 5)})
        qids2 = [f"R{i}" for i in range(1, 6)]
        second = settled_turn("2026-W50", qids2, {"ada": played({f"R{i}": fc(-0.5) for i in range(1, 6)}),
                                                  "bob": played({f"R{i}": fc(0.5) for i in range(1, 6)})})
        out = build([first, second], people("ada", "bob"), Sanctions(), states_of(first, second))
        self.assertEqual(out.changes["2026-W49"]["governors"], [{"state": STATE, "player": "ada", "from": None}])
        self.assertEqual(out.changes["2026-W50"]["governors"], [{"state": STATE, "player": "bob", "from": "ada"}])

    def test_a_metro_that_spans_states_rolls_up_to_its_principal_citys_state(self):
        series = sources.SERIES["EIA-NEW-YORK-CITY"]
        cities = json.loads((Path(__file__).resolve().parents[2] / "web" / "data" / "cities.json").read_text())
        metro = next(c for c in cities if c["id"] == series.place.id)
        self.assertGreater(len(metro["states"]), 1)
        qids = [f"{series.id}/2026-12-0{i}" for i in range(1, 6)]
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            write(data / "turns" / "2026-W50" / "packet.json",
                  {"questions": [{"id": q, "series": series_json(series)} for q in qids]})
            states = league.question_states(data)
        turn = settled_turn("2026-W50", qids, {"ada": played({q: fc(0.2) for q in qids})})
        governors = build([turn], people("ada"), Sanctions(), states).table["governors"]
        self.assertEqual(list(governors), [metro["states"][0]])

    def test_every_source_places_a_metro_in_its_principal_citys_state(self):
        cities = {c["id"]: c for c in json.loads(
            (Path(__file__).resolve().parents[2] / "web" / "data" / "cities.json").read_text())}
        spanning = set()
        for s in sources.SERIES.values():
            self.assertRegex(s.place.state or "", "^[A-Z]{2}$", s.id)
            if s.place.kind in ("metro", "micro") and s.place.id in cities and len(cities[s.place.id]["states"]) > 1:
                self.assertEqual(s.place.state, cities[s.place.id]["states"][0], s.id)
                spanning.add(s.source)
        self.assertGreaterEqual(spanning, {"eia", "bls_laus", "census_permits", "bls_ces"})


class GoldenAgeTest(unittest.TestCase):
    def turns(self, spec, qids=("Q1",), pending=()):
        out = []
        for i, points in enumerate(spec):
            turn = f"2026-W{50 + i}"
            ids = [f"{q}.{i}" for q in qids]
            row = skipped(points, ids) if points == 0.0 else played({ids[0]: fc(points)})
            doc = {"turn": turn, "questions": [question(q) for q in ids] + [question("P" + str(i), "pending")] * (i in pending),
                   "players": {"ada": row}}
            out.append((turn, doc))
        return out

    def run_ada(self, spec, **kw):
        turns = self.turns(spec, **kw)
        return build(turns, people("ada"), Sanctions(), {q["id"]: STATE for _, d in turns for q in d["questions"]})

    def test_three_turns_in_a_row_start_one_and_a_fully_skipped_turn_ends_it(self):
        out = self.run_ada([0.2, 0.1, 0.3, 0.0])
        self.assertEqual(out.changes["2026-W50"]["golden_ages"], {"started": [], "ended": []})
        self.assertEqual(out.changes["2026-W52"]["golden_ages"]["started"], [{"player": "ada", "since": "2026-W50"}])
        self.assertEqual(out.changes["2026-W53"]["golden_ages"]["ended"], [{"player": "ada", "turns": 3}])
        self.assertIsNone(out.table["players"][0]["golden_age"])

    def test_a_running_golden_age_shows_on_the_row_and_grows(self):
        out = self.run_ada([0.2, 0.1, 0.3, 0.4])
        self.assertEqual(out.table["players"][0]["golden_age"], {"since": "2026-W50", "turns": 4})

    def test_two_turns_and_a_zero_never_start_one(self):
        out = self.run_ada([0.2, 0.1, 0.0, 0.2, 0.1])
        self.assertIsNone(out.table["players"][0]["golden_age"])
        self.assertTrue(all(not c["golden_ages"]["started"] for c in out.changes.values()))

    def test_a_turn_with_a_pending_question_pauses_the_streak_without_breaking_it(self):
        out = self.run_ada([0.2, 0.1, 0.3, -5.0], pending={2})
        self.assertIsNone(out.table["players"][0]["golden_age"])
        self.assertEqual(out.changes["2026-W52"]["golden_ages"], {"started": [], "ended": []})
        self.assertEqual(out.changes["2026-W53"]["golden_ages"], {"started": [], "ended": []})

    def test_turns_must_be_added_in_order(self):
        first, second = self.turns([0.1, 0.1])
        with self.assertRaisesRegex(ValueError, "ascending"):
            build([second, first], people("ada"), Sanctions(), {q["id"]: STATE for _, d in (first, second) for q in d["questions"]})


class RecordTest(unittest.TestCase):
    def test_calibration_counts_forecasts_whose_range_held_the_print(self):
        qids = ["Q1", "Q2", "Q3", "Q4"]
        row = played({"Q1": fc(0.1), "Q2": fc(0.1, low=2.0, high=3.0), "Q3": fc(0.1, low=0.0, high=1.0)}, skips=["Q4"])
        turn = settled_turn("2026-W50", qids, {"ada": row})
        record = dict(build([turn], people("ada"), Sanctions(), states_of(turn)).records())["ada"]
        self.assertEqual(record["calibration"], {"k": 2, "n": 3})
        self.assertEqual([(q["question"], q["result"], q["points"]) for q in record["questions"]],
                         [("Q1", "settled", 0.1), ("Q2", "settled", 0.1), ("Q3", "settled", 0.1), ("Q4", "skip", 0.0)])
        self.assertEqual(record["questions"][0], {"turn": "2026-W50", "question": "Q1", "state": STATE, "result": "settled",
                                                  "low": 0.0, "median": 1.0, "high": 2.0, "print": 1.0, "score": 0.5, "points": 0.1})

    def test_a_void_question_is_listed_and_scores_nothing(self):
        turn = ("2026-W50", {"turn": "2026-W50", "questions": [question("Q1"), {"id": "Q2", "status": "void", "void": "cancelled"}],
                             "players": {"ada": {"n": 1, "points": 0.1, "forecasts": {"Q1": fc(0.1), "Q2": {"low": 0.0, "median": 1.0, "high": 2.0, "score": None, "points": 0.0}}, "skips": []}}})
        record = dict(build([turn], people("ada"), Sanctions(), states_of(turn)).records())["ada"]
        self.assertEqual(record["calibration"], {"k": 1, "n": 1})
        self.assertEqual([(q["question"], q["result"], q["points"]) for q in record["questions"]],
                         [("Q1", "settled", 0.1), ("Q2", "void", 0.0)])
        self.assertEqual(record["questions"][1], {"turn": "2026-W50", "question": "Q2", "state": STATE, "result": "void",
                                                  "low": 0.0, "median": 1.0, "high": 2.0, "points": 0.0})

    def test_changes_say_nothing_for_a_new_player_who_starts_as_settler(self):
        turn = settled_turn("2026-W50", ["Q1"], {"ada": played({"Q1": fc(0.1)})})
        self.assertEqual(build([turn], people("ada"), Sanctions(), states_of(turn)).changes["2026-W50"]["titles"], [])


def write(path: Path, doc) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc), encoding="utf-8")


class RunTest(unittest.TestCase):
    """`league build` over a data folder, as the pipeline runs it."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name)
        self.qids = [f"S/2026-12-0{i}" for i in range(1, 6)]
        series = {"place": {"kind": "state", "id": "39", "name": "Ohio", "state": "OH"}}
        write(self.data / "turns" / "2026-W50" / "packet.json",
              {"questions": [{"id": q, "series": series} for q in self.qids]})
        rows = {"ada": played({q: fc(0.2) for q in self.qids}), "bot": played({q: fc(0.1) for q in self.qids})}
        _, doc = settled_turn("2026-W50", self.qids, rows)
        write(self.data / "turns" / "2026-W50" / "scores.json", doc)
        write(self.data / "players.json", {"players": [
            {"id": "ada", "kind": "human", "display_name": "Ada", "owner_id": None, "operator_run": False, "retired_at": None},
            {"id": "bot", "kind": "agent", "display_name": "Bot", "owner_id": "ada", "operator_run": False,
             "retired_at": "2026-12-20T00:00:00.000Z"}]})

    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = main(["league", "build", "--data", str(self.data), *args])
            except SystemExit as exc:
                code = exc.code
        return code, out.getvalue(), err.getvalue()

    def snapshot(self):
        return {p.relative_to(self.data): p.read_bytes() for p in sorted(self.data.rglob("*")) if p.is_file()}

    def test_it_writes_the_league_records_and_changes_and_a_second_run_changes_nothing(self):
        code, out, _ = self.run_cli()
        self.assertEqual(code, 0)
        self.assertIn("2 Players, 1 Turns, 1 Governors", out)
        table = json.loads((self.data / "league.json").read_text())
        rows = {r["id"]: r for r in table["players"]}
        self.assertEqual((rows["bot"]["owner"], rows["bot"]["retired"], rows["bot"]["kind"]), ("Ada", True, "agent"))
        self.assertEqual(table["governors"]["OH"]["player"], "ada")
        self.assertEqual(json.loads((self.data / "records" / "ada.json").read_text())["calibration"], {"k": 5, "n": 5})
        self.assertEqual(json.loads((self.data / "turns" / "2026-W50" / "changes.json").read_text())["governors"],
                         [{"state": "OH", "player": "ada", "from": None}])
        before = self.snapshot()
        code, out, _ = self.run_cli()
        self.assertEqual((code, self.snapshot()), (0, before))
        self.assertIn("league.json unchanged; 0 records and 0 changes files written", out)

    def test_sanctions_json_is_applied_and_read_from_the_data_folder(self):
        write(self.data / "sanctions.json", [{"player": "bot", "action": "relabel", "reason": "edited by hand"},
                                             {"player": "ada", "action": "exclude", "reason": "second account"}])
        self.assertEqual(self.run_cli()[0], 0)
        rows = {r["id"]: r for r in json.loads((self.data / "league.json").read_text())["players"]}
        self.assertEqual((rows["bot"]["kind"], rows["ada"]["rank"], rows["bot"]["rank"]), ("human", None, 1))

    def test_a_sanctions_file_directly_under_turns_is_refused_and_nothing_is_written(self):
        before = self.snapshot()
        write(self.data / "turns" / "sanctions.json", [])
        code, _, _ = self.run_cli()
        self.assertEqual(code, f"league build: {self.data / 'turns' / 'sanctions.json'} is not read; "
                               f"sanctions.json sits directly under the data folder, as {self.data / 'sanctions.json'}")
        self.assertEqual(self.snapshot().keys() - before.keys(), {Path("turns/sanctions.json")})

    def test_a_sanctions_file_under_turns_is_refused_and_nothing_is_written(self):
        write(self.data / "turns" / "2026-W50" / "sanctions.json", [])
        code, _, err = self.run_cli()
        self.assertEqual(code, f"league build: {self.data / 'turns' / '2026-W50' / 'sanctions.json'} is not read; "
                               f"sanctions.json sits directly under the data folder, as {self.data / 'sanctions.json'}")
        self.assertFalse((self.data / "league.json").exists())

    def test_a_player_that_is_not_text_in_sanctions_json_or_an_owner_that_is_not_text_in_players_json_is_refused(self):
        before = self.snapshot()
        for bad in (["ada"], {"id": "ada"}, 7):
            with self.subTest(sanctions_player=bad):
                write(self.data / "sanctions.json", [{"player": bad, "action": "exclude", "reason": "x"}])
                code, _, err = self.run_cli()
                self.assertIn(f"{self.data / 'sanctions.json'}: player {bad!r} is not an id", str(code))
                self.assertNotIn("Traceback", err)
                self.assertEqual(self.snapshot().keys() - before.keys(), {Path("sanctions.json")})
        (self.data / "sanctions.json").unlink()
        players = json.loads((self.data / "players.json").read_text())
        for bad in (["ada"], {"id": "ada"}, 7):
            with self.subTest(owner_id=bad):
                players["players"][1]["owner_id"] = bad
                write(self.data / "players.json", players)
                code, _, err = self.run_cli()
                self.assertIn(f"{self.data / 'players.json'}: bot: owner_id is the text id", str(code))
                self.assertNotIn("Traceback", err)
                self.assertEqual(self.snapshot().keys(), before.keys())

    def test_a_packet_question_without_a_place_state_is_refused_naming_the_packet(self):
        packet = self.data / "turns" / "2026-W50" / "packet.json"
        before = self.snapshot()
        for name, series in {"no series": None, "no place": {}, "place without state": {"place": {"kind": "state"}},
                             "state a list": {"place": {"state": ["OH"]}}}.items():
            with self.subTest(name):
                question = {"id": self.qids[0]} if series is None else {"id": self.qids[0], "series": series}
                write(packet, {"questions": [question]})
                code, _, err = self.run_cli()
                self.assertIn(f"{packet}: {self.qids[0]} has no series.place.state", str(code))
                self.assertNotIn("Traceback", err)
                self.assertEqual(self.snapshot().keys() - before.keys(), set())

    def test_a_question_settled_in_two_turns_is_refused_and_nothing_is_written(self):
        before = self.snapshot()
        _, doc = settled_turn("2026-W51", self.qids[:1], {"ada": played({self.qids[0]: fc(0.2)})})
        write(self.data / "turns" / "2026-W51" / "scores.json", doc)
        code, _, _ = self.run_cli()
        self.assertIn(f"{self.qids[0]} is settled in both 2026-W50 and 2026-W51", str(code))
        self.assertEqual(self.snapshot().keys() - before.keys(), {Path("turns/2026-W51/scores.json")})

    def test_bad_sanctions_are_refused(self):
        cases = {
            "unknown": ([{"player": "zed", "action": "exclude", "reason": "x"}], "zed is not a Player"),
            "action": ([{"player": "ada", "action": "ban", "reason": "x"}], "not relabel or exclude"),
            "reason": ([{"player": "ada", "action": "exclude", "reason": " "}], "gives its reason"),
            "human": ([{"player": "ada", "action": "relabel", "reason": "x"}], "only an agent is relabelled"),
            "twice": ([{"player": "ada", "action": "exclude", "reason": "x"}] * 2, "two exclude entries"),
            "keys": ([{"player": "ada", "action": "exclude"}], "keys player, action and reason"),
        }
        for name, (doc, message) in cases.items():
            with self.subTest(name):
                write(self.data / "sanctions.json", doc)
                code, _, _ = self.run_cli()
                self.assertIn(message, str(code))
                self.assertFalse((self.data / "league.json").exists())

    def test_a_missing_players_json_is_refused(self):
        (self.data / "players.json").unlink()
        code, _, _ = self.run_cli()
        self.assertIn("run players export before league build", str(code))

    def test_a_question_no_packet_holds_is_refused(self):
        (self.data / "turns" / "2026-W50" / "packet.json").write_text('{"questions": []}')
        code, _, _ = self.run_cli()
        self.assertIn("no packet holds S/2026-12-01", str(code))

    def test_no_scores_means_nothing_to_build(self):
        (self.data / "turns" / "2026-W50" / "scores.json").unlink()
        code, out, _ = self.run_cli()
        self.assertEqual((code, out.strip()), (0, "no Turn has a scores.json"))

    def test_players_and_sanctions_are_checked_even_when_no_turn_has_scores(self):
        (self.data / "turns" / "2026-W50" / "scores.json").unlink()
        (self.data / "players.json").write_text("garbage")
        code, _, _ = self.run_cli()
        self.assertIn("players.json: not JSON", str(code))
        (self.data / "players.json").unlink()
        code, _, _ = self.run_cli()
        self.assertIn("players.json is missing; run players export before league build", str(code))
        write(self.data / "players.json", {"players": [{"id": "ada", "kind": "human", "display_name": "Ada"}]})
        write(self.data / "sanctions.json", [{"player": "zed", "action": "exclude", "reason": "x"}])
        code, _, _ = self.run_cli()
        self.assertIn("sanctions.json: zed is not a Player in players.json", str(code))
        (self.data / "sanctions.json").unlink()
        write(self.data / "turns" / "sanctions.json", [])
        code, _, _ = self.run_cli()
        self.assertIn("turns/sanctions.json is not read", str(code))
        self.assertFalse((self.data / "league.json").exists())

    def test_scenario_files_are_never_read(self):
        before = self.run_cli()[0], (self.data / "league.json").read_bytes()
        _, doc = settled_turn("2026-W50", self.qids, {"ada": played({q: fc(9.0) for q in self.qids})})
        scenario = self.data / "scenarios" / "lockdown"
        write(scenario / "turns" / "2026-W50" / "scores.json", doc)
        write(scenario / "scores.json", doc)
        write(self.data / "scenarios" / "players.json", {"players": []})
        (scenario / "broken.json").write_text("{not json")
        opened = []
        real = Path.read_text

        def spy(path, *args, **kwargs):
            opened.append(str(path))
            return real(path, *args, **kwargs)

        with mock.patch.object(Path, "read_text", spy):
            code, _, _ = self.run_cli()
        self.assertEqual((code, (self.data / "league.json").read_bytes()), before)
        self.assertTrue(opened)
        self.assertEqual([p for p in opened if "scenarios" in p], [])

    def test_a_scores_file_for_another_turn_is_refused(self):
        path = self.data / "turns" / "2026-W50" / "scores.json"
        doc = json.loads(path.read_text())
        write(path, doc | {"turn": "2026-W49"})
        code, _, _ = self.run_cli()
        self.assertIn("expected the scores.json of 2026-W50", str(code))

    def test_a_player_id_that_is_not_a_plain_token_is_refused(self):
        write(self.data / "players.json", {"players": [{"id": "../x", "kind": "human", "display_name": "X"}]})
        code, _, _ = self.run_cli()
        self.assertIn("an id of letters, digits", str(code))


if __name__ == "__main__":
    unittest.main()
