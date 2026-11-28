"""Scenarios: past weeks frozen as packets from the first-Print ledger at their old Lock (#17)."""

import contextlib
import io
import json
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path

from game import baselines as bl
from game import scenarios, turns
from game.__main__ import main
from game.clock import ET, lock_at, turn_id
from game.ledger import LEDGER_DIR, Ledger, path_for
from game.sources import dol_claims, eia

COMMITTED = LEDGER_DIR.parent / "scenarios"
PAGE8 = Path(__file__).resolve().parents[1] / "fixtures" / "game" / "raw" / "dol_claims" / "oui.doleta.gov_unemploy_page8_2020_032120.html"


def packet(name: str) -> dict:
    return json.loads((COMMITTED / f"{name}.json").read_text(encoding="utf-8"))


def rebuild(name: str, data: Path) -> str:
    with contextlib.redirect_stdout(io.StringIO()) as out:
        main(["scenario", "build", name, "--data", str(data)])
    return out.getvalue()


def instant(text: str) -> datetime:
    return datetime.fromisoformat(text)


class PacketTest(unittest.TestCase):
    def test_rebuilding_a_packet_from_the_ledger_gives_the_committed_bytes(self):
        for name in scenarios.BY_ID:
            with self.subTest(name), tempfile.TemporaryDirectory() as tmp:
                rebuild(name, Path(tmp))
                for file in (f"{name}.json", "index.json"):
                    self.assertEqual((Path(tmp) / "scenarios" / file).read_bytes(), (COMMITTED / file).read_bytes(), file)

    def test_the_chart_history_ends_before_the_old_lock(self):
        for name in scenarios.BY_ID:
            doc = packet(name)
            lock = instant(doc["lock_at"])
            self.assertEqual(lock, lock_at(doc["turn"]))
            for q in doc["questions"]:
                with self.subTest(q["id"]):
                    led = Ledger.load(path_for(LEDGER_DIR, q["series"]["id"]))
                    self.assertTrue(q["history"])
                    for h in q["history"]:
                        period = led.series.cadence.period(h["period"])
                        self.assertLess(period, led.series.cadence.period(q["period"]))
                        self.assertLessEqual(led.versions[period][0].first_seen_at, lock)
                    self.assertGreater(instant(q["release"]["at"]), lock, "the Release comes after the Lock")
                    self.assertGreater(instant(q["print"]["first_seen_at"]), lock)

    def test_kansas_for_the_week_ending_21_march_2020_is_23563(self):
        doc = packet("lockdown-claims-2020")
        kansas = next(q for q in doc["questions"] if q["id"] == "DOL-KS/2020-03-21")
        self.assertEqual(kansas["print"]["value"], 23563)
        self.assertEqual(kansas["print"]["url"], "https://oui.doleta.gov/unemploy/page8/2020/032120.html")
        saved = dol_claims.parse_page8(PAGE8.read_text(encoding="latin-1"), date(2020, 3, 21))
        self.assertEqual(saved["KS"], 23563, "the saved page 8 agrees")

    def test_the_lockdown_week_locks_before_dol_published_its_advance_figures(self):
        doc = packet("lockdown-claims-2020")
        kansas = next(q for q in doc["questions"] if q["series"]["id"] == "DOL-KS")
        self.assertEqual(kansas["release"], {"id": "dol_claims-2020-03-21", "at": "2020-03-27T12:30:00.000Z"})
        self.assertEqual((doc["turn"], doc["lock_at"]), ("2020-W13", "2020-03-23T04:00:00.000Z"))
        self.assertEqual(instant(doc["lock_at"]), datetime(2020, 3, 23, tzinfo=ET))
        self.assertEqual(kansas["history"][-1], {"period": "2020-03-07", "value": 1365})
        self.assertEqual(kansas["print"]["first_seen_at"], "2020-04-02T12:30:00.000Z", "a late Print, as the live game would settle it")
        self.assertLess(instant(doc["lock_at"]), datetime(2020, 3, 26, 8, 30, tzinfo=ET), "DOL's advance figures were public from Thursday 26 March")

    def test_every_release_is_the_one_the_live_schedule_gives_its_period(self):
        for name in scenarios.BY_ID:
            doc = packet(name)
            for q in doc["questions"]:
                with self.subTest(q["id"]):
                    led = Ledger.load(path_for(LEDGER_DIR, q["series"]["id"]))
                    target = led.series.cadence.period(q["period"])
                    first = led.versions[target][0]
                    if led.series.source == "dol_claims":
                        release = {"id": dol_claims.release_id(target.ending), "at": dol_claims.due(target.ending)}
                        self.assertGreater(first.first_seen_at, release["at"], "a claims Print is first seen after its Release")
                    elif led.series.source == "eia":
                        due = eia.release_for(target.ending, {})
                        release = {"id": due.id, "at": due.at}
                    else:
                        release = {"id": first.release_id, "at": first.first_seen_at}
                    self.assertEqual(q["release"], {"id": release["id"], "at": turns.instant(release["at"])})
                    self.assertEqual(turn_id(release["at"]), doc["turn"])
                    self.assertEqual(q["print"]["first_seen_at"], turns.instant(first.first_seen_at))

    def test_naive_spread_and_scale_are_those_of_the_ledger_at_the_lock(self):
        for name in scenarios.BY_ID:
            doc = packet(name)
            for q in doc["questions"]:
                with self.subTest(q["id"]):
                    led = Ledger.load(path_for(LEDGER_DIR, q["series"]["id"]))
                    b = bl.baselines(led.series, led.as_of(instant(doc["lock_at"])), led.series.cadence.period(q["period"]))
                    self.assertEqual(q["scale"], b.scale)
                    self.assertEqual(q["naive"]["value"], b.naive.value)
                    self.assertEqual(q["spread"]["low"], round(b.spread.low, led.series.decimals + 1))
                    self.assertEqual(q["spread"]["high"], round(b.spread.high, led.series.decimals + 1))

    def test_kansas_naive_adds_last_years_change_to_the_latest_week(self):
        kansas = next(q for q in packet("lockdown-claims-2020")["questions"] if q["series"]["id"] == "DOL-KS")
        by_week = {h["period"]: h["value"] for h in kansas["history"]}
        self.assertEqual(kansas["naive"]["value"], by_week["2020-03-07"] + by_week["2019-03-23"] - by_week["2019-03-09"])
        self.assertEqual(kansas["naive"]["value"], 1053)

    def test_every_question_carries_its_print_and_a_finished_note(self):
        for name in scenarios.BY_ID:
            for q in packet(name)["questions"]:
                with self.subTest(q["id"]):
                    self.assertIsInstance(q["print"]["value"], int | float)
                    self.assertTrue(q["happened"].endswith("."))
                    self.assertNotRegex(q["happened"], r"[{}]")


class IndexTest(unittest.TestCase):
    def test_the_index_lists_each_packet_with_its_title_and_question_count(self):
        listed = json.loads((COMMITTED / "index.json").read_text(encoding="utf-8"))["scenarios"]
        self.assertEqual([s["id"] for s in listed], ["warmup-2019", "lockdown-claims-2020", "payroll-crash-2020", "gas-spike-2022"])
        for s in listed:
            with self.subTest(s["id"]):
                doc = packet(s["id"])
                self.assertEqual((s["title"], s["brief"], s["questions"]), (doc["title"], doc["brief"], len(doc["questions"])))
                self.assertIn(s["questions"], (3, 4, 5))

    def test_the_committed_folder_holds_the_index_and_four_packets_and_nothing_else(self):
        self.assertEqual(sorted(p.name for p in COMMITTED.iterdir()),
                         ["gas-spike-2022.json", "index.json", "lockdown-claims-2020.json", "payroll-crash-2020.json", "warmup-2019.json"])


class NotesTest(unittest.TestCase):
    def test_the_claims_ranks_the_notes_state_hold_on_the_saved_page(self):
        saved = dol_claims.parse_page8(PAGE8.read_text(encoding="latin-1"), date(2020, 3, 21))
        ranked = sorted(saved, key=saved.get, reverse=True)
        self.assertEqual(ranked[:2], ["PA", "OH"])

    def test_michigans_drop_is_nearly_a_quarter(self):
        michigan = next(q for q in packet("payroll-crash-2020")["questions"] if q["series"]["place"]["name"] == "Michigan")
        drop = 1 - michigan["print"]["value"] / michigan["history"][-1]["value"]
        self.assertTrue(0.22 < drop < 0.25, drop)


class RefusalTest(unittest.TestCase):
    def build_kansas(self, edit):
        with tempfile.TemporaryDirectory() as tmp:
            text = path_for(LEDGER_DIR, "DOL-KS").read_text(encoding="utf-8")
            lines = [edit(line) if '"period": "2020-03-21"' in line else line for line in text.splitlines(keepends=True)]
            path_for(Path(tmp), "DOL-KS").write_text("".join(lines), encoding="utf-8")
            pick = scenarios.Pick("DOL-KS", "2020-03-21", "{print}")
            return scenarios.build(scenarios.Scenario("test", "Test", "A test.", (pick,)), Path(tmp))

    def test_a_release_time_the_archive_does_not_give_is_refused(self):
        with self.assertRaisesRegex(scenarios.Refused, "first seen 2020-03-27T12:30:00.000Z where the archive says 2020-04-02T12:30:00.000Z"):
            self.build_kansas(lambda line: line.replace("2020-04-02T12:30:00Z", "2020-03-27T12:30:00Z"))

    def test_a_release_id_the_archive_does_not_give_is_refused(self):
        with self.assertRaisesRegex(scenarios.Refused, "Release manual where the archive says dol_claims-2020-03-21"):
            self.build_kansas(lambda line: line.replace('"release": "dol_claims-2020-03-21"', '"release": "manual"'))

    def test_the_untouched_ledger_builds(self):
        doc = self.build_kansas(lambda line: line)
        self.assertEqual(doc["questions"][0]["happened"], "23,563")

    def test_a_missing_ledger_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            pick = scenarios.Pick("DOL-KS", "2020-03-21", "{print}")
            with self.assertRaisesRegex(scenarios.Refused, "no ledger for DOL-KS"):
                scenarios.build(scenarios.Scenario("test", "Test", "A test.", (pick,)), Path(tmp))

    def test_questions_that_lock_in_different_weeks_are_refused(self):
        picks = (scenarios.Pick("DOL-KS", "2020-03-21", "{print}"), scenarios.Pick("DOL-KS", "2020-03-28", "{print}"))
        with self.assertRaisesRegex(scenarios.Refused, "2 different times"):
            scenarios.build(scenarios.Scenario("test", "Test", "A test.", picks), LEDGER_DIR)


if __name__ == "__main__":
    unittest.main()
