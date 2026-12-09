"""Turns: the Release calendar, packets, refresh, Baselines at Lock and postponements, per #7,
#8 point 6 and #24 items 1 to 11."""

import contextlib
import io
import json
import math
import shutil
import tempfile
import unittest
import urllib.error
from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from game import baselines as bl
from game import raw, sources, turns
from game.__main__ import main
from game.clock import lock_at, turn_id
from game.ledger import LEDGER_DIR, Ledger, path_for
from game.model import Adjustment, Cadence, Place, Print, Release, Series, Week

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "game" / "turns"
RAW_DIR = FIXTURES.parent / "raw"
REGENERATE_SERIES = ('d=$(mktemp -d) && python3 -m game turn open --now 2026-11-30T05:00Z --offline --data "$d" '
                     '&& cat "$d/series.json" > web/data/game/series.json && rm -r "$d"')
GAS = tuple(f"GAS-{c}" for c in "ABCDEFGHIJKL")
W49_LOCK = datetime(2026, 11, 30, 5, tzinfo=UTC)
W50_LOCK = datetime(2026, 12, 7, 5, tzinfo=UTC)


def gas_series(sid, discontinued=None):
    return Series(sid, "gas", Place("state", sid, sid, "OH"), "dollars per gallon", 3, Adjustment.NSA,
                  Cadence.WEEKLY, 1_000_000 + 1000 * GAS.index(sid), discontinued, "Monday")


CLAIMS = Series("CLM-OH", "claims", Place("state", "39", "Ohio", "OH"), "claims", 0, Adjustment.NSA,
                Cadence.WEEKLY, 11_800_000, week_ends="Saturday")


def gas_release(tuesday):
    return Release(f"gas-{tuesday}", datetime.combine(tuesday, time(15), UTC), Week(tuesday - timedelta(days=1)), GAS)


def claims_release(friday):
    return Release(f"claims-{friday}", datetime.combine(friday, time(13, 30), UTC), Week(friday - timedelta(days=6)),
                   ("CLM-OH",))


def window(now, first):
    """Like eia.schedule, the release days from the week before `now` to 10 weeks after it."""
    days = [first + timedelta(weeks=i) for i in range(100)]
    return [d for d in days if now.date() - timedelta(days=9) <= d <= now.date() + timedelta(weeks=10)]


def price(sid, week):
    i = (week - date(2024, 1, 1)).days // 7
    return round(3 + 0.25 * math.sin(i / 8.3) + 0.01 * GAS.index(sid) + 0.003 * (i % 5), 3)


class TurnCase(unittest.TestCase):
    """A data folder with 12 gas Series printed to the week of 23 November 2026, each first seen
    the Tuesday after its week, and one claims Series printed to the week ending 21 November."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.data, self.ledger = self.tmp / "game", self.tmp / "game" / "series"
        self.gas = {sid: gas_series(sid) for sid in GAS}
        for s in self.gas.values():
            self.record(s, [(Week(date(2024, 1, 1) + timedelta(weeks=i)), None) for i in range(152)])
        saturdays = [date(2024, 1, 6) + timedelta(weeks=i) for i in range(151)]
        led = Ledger(CLAIMS)
        for i, d in enumerate(saturdays):
            led.record(Print(CLAIMS.id, Week(d), 9000 + round(400 * math.sin(i / 8.3)), None, f"claims-{d}",
                             datetime.combine(d + timedelta(days=6), time(15), UTC)))
        led.save(path_for(self.ledger, CLAIMS.id))
        self.sources = {
            "gas": SimpleNamespace(NAME="Gas prices", LABEL="Gas price", SERIES=tuple(self.gas.values()),
                                   schedule=lambda now, get: [gas_release(d) for d in window(now, date(2026, 1, 6))]),
            "claims": SimpleNamespace(NAME="Claims", LABEL="Claims", NON_NEGATIVE=False, SERIES=(CLAIMS,),
                                      schedule=lambda now, get: [claims_release(d) for d in window(now, date(2026, 1, 9))]),
        }
        registry = mock.patch.dict(sources.SOURCES, self.sources)
        registry.start()
        self.addCleanup(registry.stop)

    def record(self, s, prints, seen=None):
        path = path_for(self.ledger, s.id)
        led = Ledger.load(path) if path.exists() else Ledger(s)
        for week, value in prints:
            at = seen or datetime.combine(week.ending + timedelta(days=1), time(15), UTC)
            led.record(Print(s.id, week, price(s.id, week.ending) if value is None else value, None, "r", at))
        led.save(path)

    def inputs(self):
        return turns.Inputs(self.data, self.ledger, self.sources, lambda source: lambda url: None)

    def open(self, turn, now):
        return turns.open(turn, now, self.inputs())[0]

    def packet(self, turn):
        return json.loads((self.data / "turns" / turn / "packet.json").read_text())


class OpenTest(TurnCase):
    def test_the_open_turn_is_the_week_after_the_one_holding_now(self):
        self.assertEqual(turn_id(W49_LOCK), "2026-W49")
        self.assertEqual(turns.next_turn(turn_id(W49_LOCK)), "2026-W50")
        self.assertEqual(turns.next_turn(turn_id(W49_LOCK - timedelta(seconds=1))), "2026-W49")

    def test_next_and_previous_turn_step_one_iso_week_through_every_dst_change(self):
        monday = date(2025, 12, 29)
        while monday.year < 2036:
            this, after = monday.isocalendar(), (monday + timedelta(days=7)).isocalendar()
            turn, then = f"{this[0]}-W{this[1]:02d}", f"{after[0]}-W{after[1]:02d}"
            self.assertEqual((turns.next_turn(turn), turns.previous_turn(then)), (then, turn))
            self.assertEqual(turn_id(lock_at(turn)), turn)
            monday += timedelta(days=7)

    def test_a_packet_holds_10_questions_split_across_the_weeks_releases(self):
        p = self.open("2026-W50", W49_LOCK)
        self.assertEqual((p["turn"], p["lock_at"], p["as_of"]), ("2026-W50", "2026-12-07T05:00:00.000Z", "2026-11-30T05:00:00.000Z"))
        self.assertEqual(p["seed"], turns.draw.seed("2026-W50"))
        self.assertEqual([(r["id"], r["questions"]) for r in p["releases"]], [("gas-2026-12-08", 9), ("claims-2026-12-11", 1)])
        self.assertEqual(len(p["questions"]), 10)
        q = p["questions"][0]
        self.assertEqual(set(q), {"id", "series", "period", "release", "scale", "naive", "spread", "history"})
        self.assertEqual(q["release"], {"id": "gas-2026-12-08", "at": "2026-12-08T15:00:00.000Z"})
        self.assertEqual(q["id"], f"{q['series']['id']}/2026-12-07")
        self.assertGreaterEqual(len(q["history"]), 36)
        self.assertEqual(q["history"][-1]["period"], "2026-11-23")
        self.assertEqual(json.loads((self.data / "current.json").read_text()), {"open": "2026-W50", "previous": "2026-W49"})
        self.assertEqual(set(json.loads((self.data / "series.json").read_text())), set(GAS) | {"CLM-OH"})

    def test_every_question_carries_what_its_source_says_about_its_name_and_its_floor(self):
        p = self.open("2026-W50", W49_LOCK)
        facts = {(q["series"]["source"], q["series"]["source_name"], q["series"]["non_negative"]) for q in p["questions"]}
        self.assertEqual(facts, {("gas", "Gas prices", True), ("claims", "Claims", False)})

    def test_scale_is_frozen_from_the_ledger_as_of_open_and_naive_is_provisional(self):
        p = self.open("2026-W50", W49_LOCK)
        q = next(q for q in p["questions"] if q["series"]["id"] != "CLM-OH")
        led = Ledger.load(path_for(self.ledger, q["series"]["id"]))
        b = bl.baselines(self.gas[q["series"]["id"]], led.as_of(W49_LOCK), Week(date(2026, 12, 7)))
        self.assertEqual(q["scale"], b.scale)
        self.assertEqual(q["naive"], {"value": b.naive.value, "period": "2026-11-23", "seasonal_year": 2025, "years_back": 1})

    def test_claims_ask_the_week_ending_the_saturday_before_the_lock(self):
        p = self.open("2026-W50", W49_LOCK)
        claims = [q for q in p["questions"] if q["series"]["id"] == "CLM-OH"]
        self.assertEqual([q["period"] for q in claims], ["2026-12-05"])
        self.assertEqual(date(2026, 12, 5), W50_LOCK.date() - timedelta(days=2))
        self.assertEqual(claims[0]["release"]["at"], "2026-12-11T13:30:00.000Z")
        self.assertEqual(claims[0]["history"][-1], {"period": "2026-11-21", "value": 9000 + round(400 * math.sin(150 / 8.3))})

    def test_sources_that_share_a_release_merge_into_one_calendar_entry(self):
        at, period = datetime(2026, 12, 18, 15, tzinfo=UTC), Week(date(2026, 12, 14))
        laus = [Release("bls-state", at, period, ("LAUS-OH",))]
        ces = [Release("bls-state", at, period, ("CES-OH", "CES-CLE")), Release("bls-metro", at + timedelta(days=7), period, ("LAUS-CLE",))]
        moved = {"bls-metro": turns.Postponement("bls-metro", at + timedelta(days=14), at)}
        self.assertEqual(turns.calendar(lambda t: [laus, ces], at, moved, {}), [
            Release("bls-state", at, period, ("CES-CLE", "CES-OH", "LAUS-OH")),
            Release("bls-metro", at + timedelta(days=14), period, ("LAUS-CLE",)),
        ])
        with self.assertRaisesRegex(ValueError, "bls-state is listed at two times"):
            turns.calendar(lambda t: [laus, [Release("bls-state", at + timedelta(hours=1), period, ("CES-OH",))]], at, {}, {})

    def test_a_shared_release_renamed_in_one_source_stays_one_postponed_release(self):
        at, period = datetime(2026, 12, 18, 15, tzinfo=UTC), Week(date(2026, 12, 14))
        later = at + timedelta(days=7)
        laus = [Release("bls-state", at, period, ("LAUS-OH",))]
        ces = [Release("bls-state-renamed", later, period, ("CES-OH",))]
        moved = {"bls-state": turns.Postponement("bls-state", later, at - timedelta(days=1))}
        written = {"bls-state": frozenset({("LAUS-OH", str(period)), ("CES-OH", str(period))})}
        self.assertEqual(turns.calendar(lambda t: [laus, ces], at, moved, written),
                         [Release("bls-state", later, period, ("CES-OH", "LAUS-OH"))])

    def test_the_registry_decides_discontinued_even_when_the_ledger_header_lags(self):
        header = json.loads(path_for(self.ledger, "GAS-D").read_text())["series"]
        self.assertNotIn("discontinued", header)
        self.gas["GAS-D"] = gas_series("GAS-D", discontinued="replaced")
        self.sources["gas"].SERIES = tuple(self.gas.values())
        self.assertNotIn("GAS-D", self.open("2026-W50", W49_LOCK)["releases"][0]["eligible"])

    def mark_header_discontinued(self, sid, reason):
        path = path_for(self.ledger, sid)
        led = Ledger.load(path)
        led.series = replace(led.series, discontinued=reason)
        led.save(path)
        self.assertIsNone(self.gas[sid].discontinued)

    def test_a_ledger_header_marked_discontinued_keeps_the_series_out_of_the_draw(self):
        self.mark_header_discontinued("GAS-D", "not listed after 2026-11")
        ledger = {p: p.read_bytes() for p in self.ledger.iterdir()}
        p = self.open("2026-W50", W49_LOCK)
        self.assertNotIn("GAS-D", p["releases"][0]["eligible"])
        self.assertNotIn("GAS-D", {q["series"]["id"] for q in p["questions"]})
        files = {f: f.read_bytes() for f in self.data.rglob("*.json") if self.ledger not in f.parents}
        self.open("2026-W50", W49_LOCK)
        self.assertEqual({f: f.read_bytes() for f in self.data.rglob("*.json") if self.ledger not in f.parents}, files)
        self.assertEqual({p: p.read_bytes() for p in self.ledger.iterdir()}, ledger)

    def test_a_ledger_header_marked_discontinued_mid_turn_voids_the_question(self):
        drawn = sorted({q["series"]["id"] for q in self.open("2026-W50", W49_LOCK)["questions"]} & set(GAS))[0]
        self.mark_header_discontinued(drawn, "not listed after 2026-11")
        self.assertTrue(turns.refresh("2026-W50", W49_LOCK + timedelta(days=1), self.inputs()))
        voided = [q for q in self.packet("2026-W50")["questions"] if q["series"]["id"] == drawn]
        self.assertEqual({q.get("void") for q in voided}, {"discontinued (not listed after 2026-11)"})
        doc = turns.baselines("2026-W50", self.inputs())
        self.assertEqual([q for q in doc["questions"] if q["id"].startswith(f"{drawn}/")],
                         [{"id": q["id"], "void": "discontinued (not listed after 2026-11)", "scale": q["scale"]}
                          for q in voided])

    def test_history_keeps_each_periods_first_print_when_an_erratum_follows(self):
        week = Week(date(2026, 11, 16))
        for s in self.gas.values():
            led = Ledger.load(path_for(self.ledger, s.id))
            led.errata(Print(s.id, week, 9.999, None, "r", datetime(2026, 11, 25, tzinfo=UTC)), "https://example.gov/notice")
            led.save(path_for(self.ledger, s.id))
        q = next(q for q in self.open("2026-W50", W49_LOCK)["questions"] if q["series"]["id"] in self.gas)
        self.assertEqual(Ledger.load(path_for(self.ledger, q["series"]["id"])).current(week).value, 9.999)
        self.assertIn({"period": "2026-11-16", "value": price(q["series"]["id"], week.ending)}, q["history"])

    def test_opening_twice_changes_nothing(self):
        self.open("2026-W50", W49_LOCK)
        files = {p: p.read_bytes() for p in self.data.rglob("*.json")}
        self.open("2026-W50", W49_LOCK)
        self.open("2026-W50", W49_LOCK + timedelta(days=1))
        self.assertEqual({p: p.read_bytes() for p in self.data.rglob("*.json")}, files)

    def test_three_featured_series_write_nothing(self):
        (self.data / "featured").mkdir(parents=True)
        (self.data / "featured" / "2026-W50.json").write_text('{"featured": ["GAS-A", "GAS-B", "GAS-C"]}')
        with self.assertRaisesRegex(turns.Refused, "at most 2"):
            self.open("2026-W50", W49_LOCK)
        self.assertFalse((self.data / "turns").exists())
        self.assertFalse((self.data / "current.json").exists())

    def test_the_packet_records_the_featured_swaps(self):
        drawn = {q["series"]["id"] for q in self.open("2026-W50", W49_LOCK)["questions"]}
        shutil.rmtree(self.data / "turns")
        spare = sorted(set(GAS) - drawn)[:2]
        (self.data / "featured").mkdir()
        (self.data / "featured" / "2026-W50.json").write_text(json.dumps({"featured": spare}))
        p = self.open("2026-W50", W49_LOCK)
        now = {q["series"]["id"] for q in p["questions"]}
        self.assertEqual(now - drawn, set(spare))
        self.assertEqual(len(drawn - now), 2)
        self.assertEqual({f["series"] for f in p["featured"]}, set(spare))
        self.assertEqual({f["replaces"] for f in p["featured"]}, drawn - now)


class W53Test(TurnCase):
    def test_the_turn_holding_31_december_2026_is_its_iso_week_53(self):
        year, week, _ = date(2026, 12, 31).isocalendar()
        self.assertEqual(f"{year}-W{week:02d}", "2026-W53")
        thursday = Release("gas-2026-12-31", datetime(2026, 12, 31, 15, tzinfo=UTC), Week(date(2026, 12, 28)), GAS)
        self.sources["gas"].schedule = lambda now, get: [thursday]
        self.sources["claims"].schedule = lambda now, get: []
        now = lock_at("2026-W52")
        self.assertEqual(turns.next_turn(turn_id(now)), "2026-W53")
        p = self.open("2026-W53", now)
        self.assertEqual((p["lock_at"], len(p["questions"])), ("2026-12-28T05:00:00.000Z", 10))
        self.assertEqual({q["period"] for q in p["questions"]}, {"2026-12-28"})
        self.assertEqual(turns.next_turn("2026-W53"), "2027-W01")
        self.assertEqual(turns.previous_turn("2027-W01"), "2026-W53")
        self.assertEqual(json.loads((self.data / "current.json").read_text()), {"open": "2026-W53", "previous": "2026-W52"})

    def test_a_week_ending_30_december_reports_its_own_year_one_year_back(self):
        self.record(self.gas["GAS-A"], [(Week(date(2022, 1, 3) + timedelta(weeks=i)), None) for i in range(104)])
        target = Week(date(2024, 12, 30))
        self.sources["gas"].schedule = lambda now, get: [
            Release("gas-2024-12-31", datetime(2024, 12, 31, 15, tzinfo=UTC), target, ("GAS-A",))]
        self.sources["claims"].schedule = lambda now, get: []
        now = lock_at("2024-W52")
        self.assertEqual(turns.next_turn(turn_id(now)), "2025-W01")
        q = self.open("2025-W01", now)["questions"][0]
        self.assertEqual(target.back(1).ending, date(2024, 1, 1))
        self.assertEqual(q["naive"]["period"], "2024-12-16")
        self.assertEqual((q["naive"]["seasonal_year"], q["naive"]["years_back"]), (2024, 1))


class RefreshTest(TurnCase):
    def test_a_new_print_moves_as_of_and_naive_but_never_scale(self):
        before = self.open("2026-W50", W49_LOCK)
        for s in self.gas.values():
            self.record(s, [(Week(date(2026, 11, 30)), 4.5)], seen=datetime(2026, 12, 1, 15, tzinfo=UTC))
        now = datetime(2026, 12, 2, 12, tzinfo=UTC)
        self.assertTrue(turns.refresh("2026-W50", now, self.inputs()))
        after = self.packet("2026-W50")
        self.assertEqual(after["as_of"], "2026-12-02T12:00:00.000Z")
        for old, new in zip(before["questions"], after["questions"]):
            self.assertEqual(new["scale"], old["scale"])
            if new["series"]["id"] != "CLM-OH":
                self.assertNotEqual(new["naive"]["value"], old["naive"]["value"])
                self.assertEqual((new["naive"]["period"], new["history"][-1]), ("2026-11-30", {"period": "2026-11-30", "value": 4.5}))
        self.assertFalse(turns.refresh("2026-W50", now + timedelta(hours=1), self.inputs()))
        self.assertEqual(self.packet("2026-W50"), after)

    def test_a_locked_turn_is_not_refreshed(self):
        self.open("2026-W50", W49_LOCK)
        with self.assertRaisesRegex(turns.Refused, "locked at 2026-12-07T05:00:00.000Z; turn refresh no longer runs on it"):
            turns.refresh("2026-W50", W50_LOCK, self.inputs())

    def test_a_series_discontinued_mid_turn_voids_its_question_and_keeps_the_rest(self):
        p = self.open("2026-W50", W49_LOCK)
        sid = next(q["series"]["id"] for q in p["questions"] if q["series"]["id"] in self.gas)
        self.gas[sid] = gas_series(sid, discontinued="replaced by a new id")
        self.sources["gas"].SERIES = tuple(self.gas.values())
        qid = f"{sid}/2026-12-07"
        self.assertTrue(turns.refresh("2026-W50", datetime(2026, 12, 3, tzinfo=UTC), self.inputs()))
        after = {q["id"]: q for q in self.packet("2026-W50")["questions"]}
        before = {q["id"]: q for q in p["questions"]}
        self.assertEqual(after[qid], {**before[qid], "void": "discontinued (replaced by a new id)"})
        doc = {q["id"]: q for q in turns.baselines("2026-W50", self.inputs())["questions"]}
        self.assertEqual(len(doc), 10)
        self.assertEqual(doc[qid], {"id": qid, "void": "discontinued (replaced by a new id)", "scale": before[qid]["scale"]})
        self.assertTrue(all("naive" in q for k, q in doc.items() if k != qid))


class BaselinesTest(TurnCase):
    def test_baselines_are_rebuilt_from_the_ledger_as_of_lock_at(self):
        p = self.open("2026-W50", W49_LOCK)
        early, late = sorted({q["series"]["id"] for q in p["questions"]} - {"CLM-OH"})[:2]
        self.record(self.gas[early], [(Week(date(2026, 11, 30)), 4.0)], seen=datetime(2026, 12, 1, 15, tzinfo=UTC))
        self.record(self.gas[late], [(Week(date(2026, 11, 30)), 4.0)], seen=W50_LOCK + timedelta(milliseconds=1))
        doc = turns.baselines("2026-W50", self.inputs())
        self.assertEqual((doc["turn"], doc["lock_at"]), ("2026-W50", "2026-12-07T05:00:00.000Z"))
        self.assertEqual(json.loads((self.data / "turns" / "2026-W50" / "baselines.json").read_text()), doc)
        by_id = {q["id"]: q for q in doc["questions"]}
        self.assertEqual(len(by_id), 10)
        for sid, period_l in ((early, "2026-11-30"), (late, "2026-11-23")):
            q = by_id[f"{sid}/2026-12-07"]
            b = bl.baselines(self.gas[sid], Ledger.load(path_for(self.ledger, sid)).as_of(W50_LOCK), Week(date(2026, 12, 7)))
            self.assertEqual(q["naive"], {"value": b.naive.value, "period": period_l, "seasonal_year": 2025, "years_back": 1})
            self.assertEqual(q["spread"], {k: round(getattr(b.spread, k), 4) for k in ("low", "median", "high")})
            self.assertEqual(q["scale"], next(x["scale"] for x in p["questions"] if x["series"]["id"] == sid))


class PostponementTest(TurnCase):
    def postpone(self, release, at, announced):
        (self.data / "postponements.json").write_text(json.dumps([{"release": release, "at": at, "announced_at": announced}]))

    def test_a_postponed_question_moves_to_the_later_turn_with_its_scale(self):
        w50 = self.open("2026-W50", W49_LOCK)
        gas50 = [q for q in w50["questions"] if q["release"]["id"] == "gas-2026-12-08"]
        self.postpone("gas-2026-12-08", "2026-12-16T15:00:00.000Z", "2026-12-03T17:00:00.000Z")

        self.assertTrue(turns.refresh("2026-W50", datetime(2026, 12, 4, tzinfo=UTC), self.inputs()))
        self.assertEqual({q.get("moved_to") for q in self.packet("2026-W50")["questions"] if q["release"]["id"] == "gas-2026-12-08"},
                         {"2026-W51"})
        self.assertEqual([q["id"] for q in turns.baselines("2026-W50", self.inputs())["questions"]], ["CLM-OH/2026-12-05"])

        w51 = self.open("2026-W51", W50_LOCK)
        carried = [q for q in w51["questions"] if "carried_from" in q]
        self.assertEqual(len(w51["questions"]), 10 + len(gas50))
        self.assertEqual([r["id"] for r in w51["releases"]], ["gas-2026-12-15", "claims-2026-12-18"])
        self.assertEqual({q["id"]: q["scale"] for q in carried}, {q["id"]: q["scale"] for q in gas50})
        self.assertEqual({q["carried_from"] for q in carried}, {"2026-W50"})
        self.assertEqual({q["release"]["at"] for q in carried}, {"2026-12-16T15:00:00.000Z"})

        self.record(self.gas[carried[0]["series"]["id"]], [(Week(date(2026, 11, 30)), 4.0)], seen=datetime(2026, 12, 9, tzinfo=UTC))
        doc = turns.baselines("2026-W51", self.inputs())
        self.assertEqual(len(doc["questions"]), 10 + len(gas50))
        self.assertEqual(next(q for q in doc["questions"] if q["id"] == carried[0]["id"])["naive"]["period"], "2026-11-30")

    def test_a_delay_announced_after_lock_leaves_the_questions_locked(self):
        self.open("2026-W50", W49_LOCK)
        self.postpone("gas-2026-12-08", "2026-12-16T15:00:00.000Z", "2026-12-08T12:00:00.000Z")
        self.assertEqual(len(turns.baselines("2026-W50", self.inputs())["questions"]), 10)
        w51 = self.open("2026-W51", W50_LOCK)
        self.assertEqual(len(w51["questions"]), 10)
        self.assertNotIn("gas-2026-12-08", [r["id"] for r in w51["releases"]])
        self.assertFalse(any("carried_from" in q for q in w51["questions"]))

    def test_a_release_postponed_before_its_turn_opened_is_drawn_in_the_later_turn(self):
        self.postpone("gas-2026-12-08", "2026-12-16T15:00:00.000Z", "2026-11-20T17:00:00.000Z")
        w50 = self.open("2026-W50", W49_LOCK)
        self.assertEqual([r["id"] for r in w50["releases"]], ["claims-2026-12-11"])
        w51 = self.open("2026-W51", W50_LOCK)
        self.assertEqual([(r["id"], r["questions"]) for r in w51["releases"]],
                         [("gas-2026-12-15", 5), ("gas-2026-12-08", 4), ("claims-2026-12-18", 1)])

    def test_a_release_postponed_past_the_schedule_window_still_lands_at_its_new_time(self):
        self.postpone("gas-2026-12-08", "2026-12-30T15:00:00.000Z", "2026-11-20T17:00:00.000Z")
        now = lock_at("2026-W52")
        self.assertNotIn("gas-2026-12-08", [r.id for r in self.sources["gas"].schedule(now, None)])
        w53 = self.open("2026-W53", now)
        moved = [r for r in w53["releases"] if r["id"] == "gas-2026-12-08"]
        self.assertEqual([(r["at"], r["period"]) for r in moved], [("2026-12-30T15:00:00.000Z", "2026-12-07")])
        self.assertTrue(any(q["period"] == "2026-12-07" for q in w53["questions"]))

    def test_a_postponement_counts_only_from_its_announcement(self):
        self.postpone("gas-2026-12-08", "2026-12-16T15:00:00.000Z", "2026-12-03T17:00:00.000Z")
        w50 = self.open("2026-W50", W49_LOCK)
        self.assertEqual([r["id"] for r in w50["releases"]], ["gas-2026-12-08", "claims-2026-12-11"])
        self.assertEqual(w50["releases"][0]["at"], "2026-12-08T15:00:00.000Z")

    def test_an_unknown_release_id_is_refused_and_nothing_is_written(self):
        self.postpone("gas-2027-01-20", "2027-01-21T15:00:00.000Z", "2026-11-20T17:00:00.000Z")
        with self.assertRaisesRegex(turns.Refused, "no written packet lists Release gas-2027-01-20"):
            self.open("2026-W50", W49_LOCK)
        self.assertFalse((self.data / "turns").exists())
        self.assertFalse((self.data / "current.json").exists())


class CliCase(unittest.TestCase):
    def setUp(self):
        self.data = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.data)

    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = main(["turn", *args, "--data", str(self.data), "--ledger", str(LEDGER_DIR)])
            except SystemExit as exc:
                code = exc.code
        return code, out.getvalue(), err.getvalue()


class CommandTest(CliCase):
    """`turn open` on the committed EIA ledger and the saved schedule page. Only EIA is registered
    here, so a source another PR adds does not change a slate, a Release count or a raw page the test needs."""

    def setUp(self):
        super().setUp()
        only_eia = mock.patch.dict(sources.SOURCES, {"eia": sources.SOURCES["eia"]}, clear=True)
        only_eia.start()
        self.addCleanup(only_eia.stop)

    def test_open_at_the_lock_before_the_fall_back_week_opens_the_next_turn(self):
        code, out, _ = self.run_cli("open", "--now", "2026-10-26T04:00Z", "--offline")
        self.assertEqual(code, 0)
        self.assertIn("2026-W45: opened as of 2026-10-26T04:00:00.000Z, locks 2026-11-02T05:00:00.000Z", out)
        self.assertEqual(json.loads((self.data / "current.json").read_text()), {"open": "2026-W45", "previous": "2026-W44"})

    def test_open_writes_the_2026_w50_packet_from_the_committed_eia_ledger(self):
        code, out, _ = self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        self.assertEqual(code, 0)
        self.assertIn("2026-W50: opened as of 2026-11-30T05:00:00.000Z, locks 2026-12-07T05:00:00.000Z", out)
        p = json.loads((self.data / "turns" / "2026-W50" / "packet.json").read_text())
        self.assertEqual(len(p["questions"]), 10)
        self.assertTrue(all(len(q["history"]) >= 36 for q in p["questions"]))
        self.assertEqual({q["period"] for q in p["questions"]}, {"2026-12-07"})
        self.assertEqual(json.loads((self.data / "current.json").read_text()), {"open": "2026-W50", "previous": "2026-W49"})
        files = {f: f.read_bytes() for f in self.data.rglob("*.json")}
        code, out, _ = self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        self.assertEqual((code, out), (0, "2026-W50: already open as of 2026-11-30T05:00:00.000Z; the packet is kept\n"))
        self.assertEqual({f: f.read_bytes() for f in self.data.rglob("*.json")}, files)

    def test_open_applies_the_featured_fixture(self):
        (self.data / "featured").mkdir()
        shutil.copy(FIXTURES / "featured-two" / "2026-W50.json", self.data / "featured")
        code, out, _ = self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        self.assertEqual(code, 0)
        self.assertIn("featured: EIA-TX replaces ", out)
        self.assertIn("featured: EIA-WA replaces ", out)

    def test_three_featured_series_exit_1_and_write_nothing(self):
        (self.data / "featured").mkdir()
        shutil.copy(FIXTURES / "featured-three" / "2026-W50.json", self.data / "featured")
        code, _, _ = self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        self.assertEqual(code, "turn open 2026-W50: 3 featured Series; a Turn swaps at most 2")
        self.assertEqual([f.name for f in self.data.rglob("*") if f.is_file()], ["2026-W50.json"])

    def test_a_malformed_featured_file_exits_1_and_writes_nothing(self):
        (self.data / "featured").mkdir()
        for text in ('["EIA-TX"]', '{"featured": "EIA-TX"}', '{"swap": ["EIA-TX"]}', "{"):
            (self.data / "featured" / "2026-W50.json").write_text(text)
            code, _, err = self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
            self.assertIsInstance(code, str, text)
            self.assertIn(f"turn open 2026-W50: {self.data / 'featured' / '2026-W50.json'}: ", code)
            self.assertEqual(err, "")
            self.assertEqual([f.name for f in self.data.rglob("*") if f.is_file()], ["2026-W50.json"])

    def test_invalid_json_in_postponements_names_the_file(self):
        (self.data / "postponements.json").write_text("[{")
        code, _, _ = self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        self.assertTrue(code.startswith(f"turn open 2026-W50: {self.data / 'postponements.json'}: not JSON: "), code)

    def test_baselines_before_any_packet_exits_1(self):
        code, _, _ = self.run_cli("baselines", "--now", "2026-12-07T05:00Z")
        self.assertEqual(code, "turn baselines 2026-W50: 2026-W50 has no packet; run turn open first")

    def answering(self, status):
        """Every live schedule page answers `status`, through the real Live getter and its --offline hint."""
        def read(url):
            raise urllib.error.HTTPError(url, status, "", {}, None)
        return mock.patch.object(raw.Live, "_read", side_effect=read)

    def test_a_baselines_rerun_with_a_source_down_is_skipped_once_baselines_json_is_written(self):
        """The Monday Lock job reruns turn baselines every 20 minutes, and DOL's site answers 502 at about 08:00 UTC."""
        self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        written = self.data / "turns" / "2026-W50" / "baselines.json"
        with self.answering(502):
            code, _, _ = self.run_cli("baselines", "--now", "2026-12-07T05:00Z", "--raw", str(self.data / "raw"))
        self.assertRegex(code, r"^turn baselines 2026-W50: GET \S+: HTTP Error 502")
        self.assertFalse(written.exists())

        self.assertEqual(self.run_cli("baselines", "--now", "2026-12-07T05:00Z", "--offline")[0], 0)
        before = written.read_bytes()
        with self.answering(502):
            code, out, _ = self.run_cli("baselines", "--now", "2026-12-07T08:00Z", "--raw", str(self.data / "raw"))
        self.assertEqual(code, 0)
        self.assertRegex(out, r"^turn baselines 2026-W50: skipped, a source is down; .* HTTP Error 502")
        self.assertEqual(written.read_bytes(), before)

        with self.answering(404):
            code, _, _ = self.run_cli("baselines", "--now", "2026-12-07T08:00Z", "--raw", str(self.data / "raw"))
        self.assertRegex(code, r"^turn baselines 2026-W50: GET \S+: HTTP Error 404")
        self.assertEqual(written.read_bytes(), before)

    def test_eligible_and_baselines_read_discontinued_from_the_registry(self):
        gone = replace(sources.SERIES["EIA-CA"], discontinued="replaced by a new id")
        out = io.StringIO()
        with mock.patch.dict(sources.SERIES, {"EIA-CA": gone}), contextlib.redirect_stdout(out):
            main(["eligible", "--source", "eia", "--now", "2026-11-30T05:00Z"])
            code = main(["baselines", "EIA-CA", "--now", "2026-11-30T05:00Z"])
        self.assertIn("EIA-CA: ineligible: discontinued (replaced by a new id)", out.getvalue())
        self.assertIn("18 of 19 Series eligible", out.getvalue())
        self.assertEqual(code, 1)

    def test_eligible_and_baselines_read_discontinued_from_a_ledger_header(self):
        ledger = self.data / "series"
        led = Ledger.load(path_for(LEDGER_DIR, "EIA-CA"))
        led.series = replace(led.series, discontinued="not listed after 2026-11")
        led.save(path_for(ledger, "EIA-CA"))
        shutil.copy(path_for(LEDGER_DIR, "EIA-TX"), ledger)
        self.assertIsNone(sources.SERIES["EIA-CA"].discontinued)
        before = {p: p.read_bytes() for p in ledger.iterdir()}
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            main(["eligible", "--source", "eia", "--now", "2026-11-30T05:00Z", "--ledger", str(ledger)])
            code = main(["baselines", "EIA-CA", "--now", "2026-11-30T05:00Z", "--ledger", str(ledger)])
        self.assertIn("EIA-CA: ineligible: discontinued (not listed after 2026-11)\n", out.getvalue())
        self.assertIn("EIA-TX: eligible for 2026-11-30\n", out.getvalue())
        self.assertIn("1 of 2 Series eligible", out.getvalue())
        self.assertTrue(out.getvalue().endswith("ineligible: discontinued (not listed after 2026-11)\n"))
        self.assertEqual(code, 1)
        gone = replace(sources.SERIES["EIA-CA"], discontinued="replaced by a new id")
        out = io.StringIO()
        with mock.patch.dict(sources.SERIES, {"EIA-CA": gone}), contextlib.redirect_stdout(out):
            main(["baselines", "EIA-CA", "--now", "2026-11-30T05:00Z", "--ledger", str(ledger)])
        self.assertTrue(out.getvalue().endswith("ineligible: discontinued (replaced by a new id)\n"))
        self.assertEqual({p: p.read_bytes() for p in ledger.iterdir()}, before)

    def discontinue_ca(self):
        eia = sources.SOURCES["eia"]
        gone = tuple(replace(s, discontinued="replaced by a new id") if s.id == "EIA-CA" else s for s in eia.SERIES)
        return mock.patch.object(eia, "SERIES", gone)

    def test_turn_baselines_prints_a_void_line_for_a_discontinued_question(self):
        self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        with self.discontinue_ca():
            self.assertEqual(self.run_cli("refresh", "--now", "2026-12-02T12:00Z", "--offline")[0], 0)
            code, out, _ = self.run_cli("baselines", "--now", "2026-12-07T05:00Z", "--offline")
        self.assertEqual(code, 0)
        self.assertIn("  EIA-CA/2026-12-07: Void, discontinued (replaced by a new id)\n", out)
        self.assertEqual(out.count("\n"), 11)

    def test_turn_baselines_prints_a_void_line_for_a_discontinued_carried_question(self):
        shutil.copy(FIXTURES / "postponements.json", self.data)
        self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        with self.discontinue_ca():
            code, _, _ = self.run_cli("open", "--now", "2026-12-07T05:00Z", "--offline")
            self.assertEqual(code, "turn open 2026-W51: 2026-W50's packet does not mark the Questions of Release "
                                   "eia-2026-12-08 moved; run turn baselines --now 2026-12-07T05:00:00.000Z first")
            self.assertEqual(self.run_cli("baselines", "--now", "2026-12-07T05:00Z", "--offline")[0], 0)
            self.assertEqual(self.run_cli("open", "--now", "2026-12-07T05:00Z", "--offline")[0], 0)
            code, out, _ = self.run_cli("baselines", "--now", "2026-12-14T05:00Z", "--offline")
        self.assertEqual(code, 0)
        self.assertIn("  EIA-CA/2026-12-07: Void, discontinued (replaced by a new id)\n", out)
        carried = json.loads((self.data / "turns" / "2026-W51" / "packet.json").read_text())["questions"]
        self.assertEqual([q["carried_from"] for q in carried if q["id"] == "EIA-CA/2026-12-07"], ["2026-W50"])

    def test_an_unknown_postponed_release_stops_every_turn_command(self):
        self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        (self.data / "postponements.json").write_text(
            '[{"release": "eia-2026-12-8", "at": "2026-12-16T15:00:00.000Z", "announced_at": "2026-12-03T17:00:00.000Z"}]')
        files = {f: f.read_bytes() for f in self.data.rglob("*") if f.is_file()}
        unknown = ("postponements.json: no written packet lists Release eia-2026-12-8, and no source schedules it "
                   "as of now or as of its announcement at 2026-12-03T17:00:00.000Z")
        for command, now, turn in (("open", "2026-11-30T05:00Z", "2026-W50"), ("refresh", "2026-12-03T18:00Z", "2026-W50"),
                                   ("baselines", "2026-12-07T05:00Z", "2026-W50"), ("open", "2026-12-07T05:00Z", "2026-W51")):
            code, _, _ = self.run_cli(command, "--now", now, "--offline")
            self.assertEqual(code, f"turn {command} {turn}: {unknown}")
        self.assertEqual({f: f.read_bytes() for f in self.data.rglob("*") if f.is_file()}, files)

    def test_an_unknown_postponed_release_exits_1_and_writes_nothing(self):
        (self.data / "postponements.json").write_text(
            '[{"release": "eia-2027-01-19", "at": "2027-01-13T15:00:00.000Z", "announced_at": "2026-11-20T17:00:00.000Z"}]')
        code, _, _ = self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        self.assertEqual(code, "turn open 2026-W50: postponements.json: no written packet lists Release eia-2027-01-19, "
                               "and no source schedules it as of now or as of its announcement at 2026-11-20T17:00:00.000Z")
        self.assertEqual([f.name for f in self.data.rglob("*") if f.is_file()], ["postponements.json"])

    def schedule_listing(self, week, day):
        """The saved EIA schedule page with a holiday row that moves `week`'s release to `day`."""
        raw = self.data.parent / f"{self.data.name}-raw"
        self.addCleanup(shutil.rmtree, raw, True)
        (raw / "eia").mkdir(parents=True)
        page = "www.eia.gov_petroleum_gasdiesel_schedule.php"
        shutil.copy(RAW_DIR / "eia" / f"{page}.meta.json", raw / "eia")
        row = f'<tr class="holiday"><th scope="row">{week}</th><td>{day}</td><td>Wednesday</td><td>Delayed</td></tr>'
        text = (RAW_DIR / "eia" / page).read_text(encoding="utf-8")
        (raw / "eia" / page).write_text(text.replace("<tbody>", "<tbody>" + row, 1), encoding="utf-8")
        return str(raw)

    def settle_w50_with_the_schedule_moved_to(self, day):
        self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        shutil.copy(FIXTURES / "postponements.json", self.data)
        raw = self.schedule_listing("December 7, 2026", day)
        for command, now in (("refresh", "2026-12-04T12:00Z"), ("baselines", "2026-12-07T05:00Z"),
                             ("open", "2026-12-07T05:00Z"), ("baselines", "2026-12-14T05:00Z")):
            code, _, _ = self.run_cli(command, "--now", now, "--offline", "--raw", raw)
            self.assertEqual(code, 0, (command, code))
        turn = self.data / "turns"
        w50 = json.loads((turn / "2026-W50" / "baselines.json").read_text())["questions"]
        w51 = json.loads((turn / "2026-W51" / "packet.json").read_text())
        settled = json.loads((turn / "2026-W51" / "baselines.json").read_text())["questions"]
        self.assertEqual(w50, [])
        self.assertEqual([r["id"] for r in w51["releases"]], ["eia-2026-12-15"])
        carried = [q for q in w51["questions"] if "carried_from" in q]
        self.assertEqual({q["release"]["id"] for q in carried}, {"eia-2026-12-08"})
        self.assertEqual({q["period"] for q in carried}, {"2026-12-07"})
        self.assertEqual(len(settled), 20)
        return carried

    def test_a_delay_the_schedule_lists_under_its_new_id_settles_once(self):
        carried = self.settle_w50_with_the_schedule_moved_to("December 16, 2026")
        self.assertEqual({q["release"]["at"] for q in carried}, {"2026-12-16T15:00:00.000Z"})

    def test_postponements_json_wins_over_a_different_date_on_the_schedule(self):
        carried = self.settle_w50_with_the_schedule_moved_to("December 9, 2026")
        self.assertEqual({q["release"]["at"] for q in carried}, {"2026-12-16T15:00:00.000Z"})

    RENAMED = ("the schedule lists period 2026-12-07 of Release eia-2026-12-08 as Release eia-2026-12-16; add "
               "eia-2026-12-08 to postponements.json with its new time and the time the source announced the delay")

    def settled(self, turn):
        return [q["id"] for q in json.loads((self.data / "turns" / turn / "baselines.json").read_text())["questions"]]

    def test_a_rename_with_no_entry_stops_the_turn_before_it_settles(self):
        self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        raw = self.schedule_listing("December 7, 2026", "December 16, 2026")
        for command, now in (("refresh", "2026-12-03T18:00Z"), ("baselines", "2026-12-07T05:00Z"),
                             ("open", "2026-12-07T05:00Z")):
            code, _, _ = self.run_cli(command, "--now", now, "--offline", "--raw", raw)
            self.assertEqual(code, f"turn {command} {'2026-W51' if command == 'open' else '2026-W50'}: {self.RENAMED}")
        self.assertEqual(sorted(p.name for p in (self.data / "turns").rglob("*.json")), ["packet.json"])
        shutil.copy(FIXTURES / "postponements.json", self.data)
        for command, now in (("baselines", "2026-12-07T05:00Z"), ("open", "2026-12-07T05:00Z"),
                             ("baselines", "2026-12-14T05:00Z")):
            self.assertEqual(self.run_cli(command, "--now", now, "--offline", "--raw", raw)[0], 0, command)
        self.assertEqual(self.settled("2026-W50"), [])
        w50 = json.loads((self.data / "turns" / "2026-W50" / "packet.json").read_text())["questions"]
        self.assertEqual({q.get("moved_to") for q in w50}, {"2026-W51"})
        w51 = self.settled("2026-W51")
        self.assertEqual(len(w51), 20)
        self.assertEqual(len({q for q in w51 if q.endswith("/2026-12-07")}), 10)

    def test_a_delay_recorded_after_its_turn_settled_keeps_the_questions_settled_there(self):
        self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        self.assertEqual(self.run_cli("baselines", "--now", "2026-12-07T05:00Z", "--offline")[0], 0)
        w50 = self.settled("2026-W50")
        raw = self.schedule_listing("December 7, 2026", "December 16, 2026")
        code, _, _ = self.run_cli("open", "--now", "2026-12-07T05:00Z", "--offline", "--raw", raw)
        self.assertEqual(code, f"turn open 2026-W51: {self.RENAMED}")
        shutil.copy(FIXTURES / "postponements.json", self.data)
        twice = ("postponements.json: 2026-W50's Baselines settled the Questions of Release eia-2026-12-08 at its Lock "
                 "2026-12-07T05:00:00.000Z, so a delay announced before then would settle them twice; set its "
                 "announced_at to 2026-12-07T05:00:00.000Z or later")
        for command, now, turn in (("baselines", "2026-12-07T05:00Z", "2026-W50"), ("open", "2026-12-07T05:00Z", "2026-W51")):
            code, _, _ = self.run_cli(command, "--now", now, "--offline", "--raw", raw)
            self.assertEqual(code, f"turn {command} {turn}: {twice}")
        (self.data / "postponements.json").write_text(
            '[{"release": "eia-2026-12-08", "at": "2026-12-16T15:00:00.000Z", "announced_at": "2026-12-07T05:00:00.000Z"}]')
        for command, now in (("open", "2026-12-07T05:00Z"), ("baselines", "2026-12-14T05:00Z")):
            self.assertEqual(self.run_cli(command, "--now", now, "--offline", "--raw", raw)[0], 0, command)
        self.assertEqual(self.settled("2026-W50"), w50)
        w51 = self.settled("2026-W51")
        self.assertEqual(len(w51), 10)
        self.assertFalse(set(w51) & set(w50))


class SeriesJsonTest(CliCase):
    """Runs on every registered source, because series.json lists them all."""

    def test_the_committed_series_json_is_what_open_writes(self):
        self.run_cli("open", "--now", "2026-11-30T05:00Z", "--offline")
        committed = LEDGER_DIR.parent / "series.json"
        self.assertTrue((self.data / "series.json").read_bytes() == committed.read_bytes(),
                        f"{committed.relative_to(LEDGER_DIR.parents[3])} is not what `turn open` writes for the registered "
                        f"sources. A PR that adds a source regenerates it and commits the result:\n{REGENERATE_SERIES}")


if __name__ == "__main__":
    unittest.main()
