"""Scenarios: past weeks frozen as packets from the first-Print ledger at their old Lock (#17)."""

import contextlib
import io
import json
import re
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path

from game import baselines as bl
from game import scenarios
from game.__main__ import main
from game.clock import ET, lock_at, turn_id
from game.common import instant_ms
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
                    self.assertEqual(q["release"], {"id": release["id"], "at": instant_ms(release["at"])})
                    self.assertEqual(turn_id(release["at"]), doc["turn"])
                    self.assertEqual(q["print"]["first_seen_at"], instant_ms(first.first_seen_at))

    def test_every_print_is_the_ledgers_first_print(self):
        seen = 0
        for name in scenarios.BY_ID:
            for q in packet(name)["questions"]:
                with self.subTest(q["id"]):
                    led = Ledger.load(path_for(LEDGER_DIR, q["series"]["id"]))
                    first = led.versions[led.series.cadence.period(q["period"])][0]
                    self.assertEqual(q["print"]["value"], first.value)
                    self.assertEqual(q["print"]["url"], first.evidence.url)
                    seen += 1
        self.assertEqual(seen, 16)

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


def one(series_id: str, period: str, template: str = "{print}") -> scenarios.Scenario:
    return scenarios.Scenario("test", "Test", "A test.", (scenarios.Pick(series_id, period, template),))


def on_rows(period: str, change):
    """An edit of a ledger's text that rewrites each line holding a version of `period`."""

    def edit(text: str) -> str:
        return "".join(change(line) if f'"period": "{period}"' in line else line for line in text.splitlines(keepends=True))

    return edit


def swap(old: str, new: str):
    def edit(text: str) -> str:
        assert text.count(old) == 1, (old, text.count(old))
        return text.replace(old, new)

    return edit


def build_edited(series_id: str, period: str, edit) -> dict:
    """The one-Question Scenario for `period`, built from a copy of the Series' ledger that `edit` rewrote."""
    with tempfile.TemporaryDirectory() as tmp:
        text = path_for(LEDGER_DIR, series_id).read_text(encoding="utf-8")
        path_for(Path(tmp), series_id).write_text(edit(text), encoding="utf-8")
        return scenarios.build(one(series_id, period), Path(tmp))


def kansas(edit) -> dict:
    return build_edited("DOL-KS", "2020-03-21", on_rows("2020-03-21", edit))


class RefusalTest(unittest.TestCase):
    def test_a_release_time_the_archive_does_not_give_is_refused(self):
        with self.assertRaisesRegex(scenarios.Refused, "first seen 2020-03-27T12:30:00.000Z where the archive says 2020-04-02T12:30:00.000Z"):
            kansas(lambda line: line.replace("2020-04-02T12:30:00Z", "2020-03-27T12:30:00Z"))

    def test_a_first_seen_time_that_is_close_to_the_archives_is_refused(self):
        for seen in ("2020-04-02T12:30:01Z", "2020-04-02T11:30:00Z", "2020-04-02T13:30:00Z", "2020-04-03T12:30:00Z", "2020-04-01T12:30:00Z"):
            with self.subTest(seen), self.assertRaisesRegex(scenarios.Refused, "where the archive says 2020-04-02T12:30:00.000Z"):
                kansas(lambda line: line.replace("2020-04-02T12:30:00Z", seen))

    def test_a_release_id_the_archive_does_not_give_is_refused(self):
        with self.assertRaisesRegex(scenarios.Refused, "Release manual where the archive says dol_claims-2020-03-21"):
            kansas(lambda line: line.replace('"release": "dol_claims-2020-03-21"', '"release": "manual"'))

    def test_a_page_the_archive_does_not_hold_the_week_on_is_refused(self):
        old, new = "oui.doleta.gov/unemploy/page8/2020/032120.html", "oui.doleta.gov/unemploy/page8/2020/032820.html"
        with self.assertRaisesRegex(scenarios.Refused, f"page https://{new} where the archive says https://{old}"):
            build_edited("DOL-KS", "2020-03-21", swap(old, new))

    def test_a_bls_release_the_archive_does_not_give_is_refused(self):
        for what, edit, said in (
            ("id", swap('"release": "bls-state-2019-04"', '"release": "bls-state-2019-05"'),
             "Release bls-state-2019-05 where the archive says bls-state-2019-04"),
            ("time", swap("2019-05-17T14:00:00Z", "2019-05-17T15:00:00Z"),
             "first seen 2019-05-17T15:00:00.000Z where the archive says 2019-05-17T14:00:00.000Z"),
            ("archived day", swap("archives/laus_05172019.htm", "archives/laus_05182019.htm"),
             "first seen 2019-05-17T14:00:00.000Z where the archive says 2019-05-18T14:00:00.000Z"),
            ("page", swap("news.release/archives/laus_05172019.htm", "news.release/laus.htm"),
             "cites https://www.bls.gov/news.release/laus.htm, not an archived BLS news release"),
        ):
            with self.subTest(what), self.assertRaisesRegex(scenarios.Refused, said):
                build_edited("LASST390000000000003", "2019-04", edit)

    def test_an_eia_release_the_archive_does_not_give_is_refused(self):
        for what, edit, said in (
            ("id", swap('"release": "eia-2019-05-13"', '"release": "eia-2019-05-14"'),
             "Release eia-2019-05-14 where the archive says eia-2019-05-13"),
            ("an hour", swap("2019-05-13T21:00:00Z", "2019-05-13T22:00:00Z"),
             "first seen 2019-05-13T22:00:00.000Z where the archive says 2019-05-13T21:00:00.000Z"),
            ("a day", swap("2019-05-13T21:00:00Z", "2019-05-14T21:00:00Z"),
             "first seen 2019-05-14T21:00:00.000Z where the archive says 2019-05-13T21:00:00.000Z"),
        ):
            with self.subTest(what), self.assertRaisesRegex(scenarios.Refused, said):
                build_edited("EIA-CA", "2019-05-13", on_rows("2019-05-13", edit))

    def test_the_untouched_ledger_builds(self):
        doc = kansas(lambda line: line)
        self.assertEqual(doc["questions"][0]["happened"], "23,563")

    def test_a_missing_ledger_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(scenarios.Refused, "no ledger for DOL-KS"):
                scenarios.build(one("DOL-KS", "2020-03-21"), Path(tmp))

    def test_a_week_with_no_print_is_refused(self):
        with self.assertRaisesRegex(scenarios.Refused, "DOL-KS has no Print for 2019-03-30"):
            scenarios.build(one("DOL-KS", "2019-03-30"), LEDGER_DIR)

    def test_a_print_with_no_value_or_no_evidence_is_refused(self):
        said = "a Scenario settles on a first Print with a value and its evidence"
        with self.subTest("no value"), self.assertRaisesRegex(scenarios.Refused, said):
            kansas(lambda line: line.replace('"value": 23563, ', '"void": "N (Not available.)", '))

        def drop_evidence(text: str) -> str:
            sha = re.search(r'"period": "2020-03-21".*?"evidence": "(\w+)"', text)[1]
            kept = [line for line in text.splitlines(keepends=True) if not line.lstrip().startswith(f'"{sha}":')]
            return "".join(kept).replace(f', "evidence": "{sha}"', "")

        with self.subTest("no evidence"), self.assertRaisesRegex(scenarios.Refused, said):
            build_edited("DOL-KS", "2020-03-21", drop_evidence)

    def test_a_question_with_no_baselines_at_its_lock_is_refused_not_passed_on(self):
        with self.assertRaisesRegex(scenarios.Refused, r"DOL-KS 2003-01-11: no Baselines at the Lock: "):
            scenarios.build(one("DOL-KS", "2003-01-11"), LEDGER_DIR)

    def test_a_week_first_seen_after_the_lock_stays_out_of_the_history_and_the_baselines(self):
        doc = build_edited("DOL-KS", "2020-03-21", on_rows("2020-03-07", lambda line: line.replace("2020-03-19T12:30:00Z", "2020-03-24T12:30:00Z")))
        q = doc["questions"][0]
        self.assertEqual(doc["lock_at"], "2020-03-23T04:00:00.000Z")
        self.assertEqual(q["history"][-1]["period"], "2020-02-29")
        self.assertNotIn("2020-03-07", [h["period"] for h in q["history"]])
        self.assertEqual(q["naive"]["period"], "2020-02-29")

    def test_questions_that_lock_in_different_weeks_are_refused(self):
        picks = (scenarios.Pick("DOL-KS", "2020-03-21", "{print}"), scenarios.Pick("DOL-KS", "2020-03-28", "{print}"))
        with self.assertRaisesRegex(scenarios.Refused, "2 different times"):
            scenarios.build(scenarios.Scenario("test", "Test", "A test.", picks), LEDGER_DIR)


if __name__ == "__main__":
    unittest.main()
