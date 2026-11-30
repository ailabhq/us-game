"""Reminder feeds: locks.ics, turn.ics and feed.xml, per #21 points 1 to 6 and the plan's P17 unit boxes."""

import contextlib
import io
import json
import tempfile
import unittest
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from game import feeds
from game.__main__ import main
from game.clock import lock_at

SITE = "https://game.example.com"
NY = ZoneInfo("America/New_York")
ATOM = "{http://www.w3.org/2005/Atom}"
EIA_AT, DOL_AT = "2026-12-08T15:00:00.000Z", "2026-12-11T13:30:00.000Z"
AFTER_EIA = datetime(2026, 12, 9, 5, tzinfo=UTC)
AFTER_DOL = datetime(2026, 12, 12, 5, tzinfo=UTC)
BEFORE_EIA = datetime(2026, 12, 8, 12, tzinfo=UTC)
ADA, BOT, BEA, GONE, OUT = "ada-1111", "bot-2222", "bea-3333", "gone-4444", "out-5555"
HOSTILE = 'Eve <b>"x"</b> & co\x08'
SOURCE_NAMES = {"eia": "EIA gasoline prices", "dol_claims": "DOL weekly claims"}
SOURCE_LABELS = {"eia": "Regular gasoline price", "dol_claims": "Initial jobless claims"}


def instant(t):
    return f"{t.astimezone(UTC):%Y-%m-%dT%H:%M:%S}.000Z"


def question(code, release, at, source="eia", unit="dollars per gallon", decimals=3, period="2026-12-07", **extra):
    return {
        "id": f"{code}/{period}", "period": period, "scale": 0.1, "release": {"id": release, "at": at},
        "series": {"id": code, "source": source, "source_name": SOURCE_NAMES[source], "label": SOURCE_LABELS[source], "unit": unit, "decimals": decimals,
                   "place": {"kind": "state", "id": "39", "name": code.split("-")[1], "state": "OH"}},
        **extra,
    }


def packet(turn, questions):
    return {"turn": turn, "lock_at": instant(lock_at(turn)), "as_of": instant(lock_at(turn)), "seed": "x", "featured": [],
            "releases": [], "questions": questions}


def settled_row(qid, printed, naive=3.0, low=2.9, high=3.2):
    return {"id": qid, "status": "settled", "print": printed, "scale": 0.1,
            "naive": {"value": naive, "score": 0.1, "points": 0.0},
            "spread": {"low": low, "median": naive, "high": high, "score": 0.1, "points": 20.0}}


def pending_row(qid):
    return {"id": qid, "status": "pending", "scale": 0.1, "naive": {"value": 3.0, "score": None, "points": 0.0},
            "spread": {"low": 2.9, "median": 3.0, "high": 3.2, "score": None, "points": 0.0}}


def play(low, median, high, points):
    return {"low": low, "median": median, "high": high, "score": 0.1, "points": points}


def player_row(pid, name, kind="human", owner=None, excluded=False):
    return {"id": pid, "name": name, "kind": kind, "owner": owner, "excluded": excluded}


class Site:
    """A data folder for 2026-W50, which locked on 7 December, and 2026-W51, which is open."""

    def __init__(self, tmp):
        self.data = Path(tmp)

    def write(self, rel, doc):
        path = self.data / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(doc), encoding="utf-8")

    def turn(self, turn="2026-W50", dol=True):
        qs = [question("EIA-OH", "eia-2026-12-08", EIA_AT), question("EIA-TX", "eia-2026-12-08", EIA_AT)]
        if dol:
            qs.append(question("DOL-AR", "dol-2026-12-05", DOL_AT, "dol_claims", "initial claims", 0, "2026-12-05"))
        self.write(f"turns/{turn}/packet.json", packet(turn, qs))
        return qs

    def scores(self, rows, players, turn="2026-W50"):
        self.write(f"turns/{turn}/scores.json", {"turn": turn, "lock_at": instant(lock_at(turn)), "questions": rows, "players": players})

    def snapshot(self, qid, value, fetched, turn="2026-W50"):
        name = qid.replace("/", "-")
        self.write(f"turns/{turn}/prints/{name}.json", {"question": qid, "release": "r", "url": "u", "fetched_at": fetched,
                                                       "sha256": "0" * 64, "fetched_sha256": "0" * 64, "value": value})

    def league(self, *rows):
        self.write("league.json", {"through": "2026-W50", "baselines": [], "players": list(rows), "governors": {}})

    def settled_week(self):
        """W50 with the EIA Release landed: Ada beats Bot, Bea has no Forecast on Ohio, an excluded Player did best."""
        self.turn()
        self.snapshot("EIA-OH/2026-12-07", 3.1, "2026-12-08T16:00:00.000Z")
        self.snapshot("EIA-TX/2026-12-07", 3.4, "2026-12-08T16:00:00.000Z")
        self.scores(
            [settled_row("EIA-OH/2026-12-07", 3.1), settled_row("EIA-TX/2026-12-07", 3.4, low=3.0, high=3.3), pending_row("DOL-AR/2026-12-05")],
            {ADA: {"n": 2, "points": 130.0, "skips": [], "forecasts": {"EIA-OH/2026-12-07": play(3.0, 3.1, 3.2, 90.0), "EIA-TX/2026-12-07": play(3.2, 3.3, 3.5, 40.0)}},
             BOT: {"n": 1, "points": 60.0, "skips": ["EIA-TX/2026-12-07"], "forecasts": {"EIA-OH/2026-12-07": play(2.9, 3.0, 3.3, 60.0)}},
             OUT: {"n": 1, "points": 500.0, "skips": [], "forecasts": {"EIA-OH/2026-12-07": play(3.1, 3.1, 3.1, 500.0)}}},
        )
        self.league(player_row(ADA, "Ada"), player_row(BOT, "Bot", "agent", "Ada"), player_row(OUT, "Cheat", excluded=True))


def build(site, now=AFTER_EIA, origin=SITE):
    return {name: body.decode() for name, body in feeds.build(site.data, origin, now).items()}


def events(ics):
    """[{name: value}] of every VEVENT, with the folded lines joined and the VALARM kept as 'ALARM'."""
    text = ics.replace("\r\n ", "")
    out = []
    for block in text.split("BEGIN:VEVENT\r\n")[1:]:
        ev = {"ALARM": "BEGIN:VALARM" in block}
        for line in block.split("\r\n"):
            if ":" in line and not line.startswith(("BEGIN", "END")):
                k, v = line.split(":", 1)
                ev.setdefault(k, v)
        out.append(ev)
    return out


def entries(atom):
    root = ET.fromstring(atom)
    return [{"id": e.find(f"{ATOM}id").text, "title": e.find(f"{ATOM}title").text,
             "text": e.find(f"{ATOM}content").text, "updated": e.find(f"{ATOM}updated").text} for e in root.findall(f"{ATOM}entry")]


class TestLastCall(unittest.TestCase):
    def test_a_week_that_springs_forward_still_starts_at_sunday_18_00_et(self):
        start, end = feeds.last_call("2026-W11")
        self.assertEqual(lock_at("2026-W11"), datetime(2026, 3, 9, 4, tzinfo=UTC))
        self.assertEqual(start, datetime(2026, 3, 8, 22, tzinfo=UTC))
        self.assertEqual(start.astimezone(NY).strftime("%a %H:%M"), "Sun 18:00")
        self.assertEqual(end.astimezone(NY).strftime("%a %H:%M"), "Mon 00:00")

    def test_a_week_that_falls_back_and_an_ordinary_week_start_at_the_same_wall_time(self):
        for turn, utc_start in (("2026-W45", datetime(2026, 11, 1, 23, tzinfo=UTC)), ("2026-W50", datetime(2026, 12, 6, 23, tzinfo=UTC)),
                                ("2026-W28", datetime(2026, 7, 5, 22, tzinfo=UTC))):
            start, end = feeds.last_call(turn)
            self.assertEqual(start, utc_start, turn)
            self.assertEqual((start.astimezone(NY).strftime("%a %H:%M"), end.astimezone(NY).strftime("%a %H:%M")), ("Sun 18:00", "Mon 00:00"))

    def test_the_calendar_event_in_a_dst_week_carries_those_instants(self):
        with tempfile.TemporaryDirectory() as tmp:
            (ev,) = [e for e in events(build(Site(tmp), datetime(2026, 3, 2, 12, tzinfo=UTC))["locks.ics"]) if e["UID"].startswith("lock-2026-W11@")]
        self.assertEqual((ev["DTSTART"], ev["DTEND"]), ("20260308T220000Z", "20260309T040000Z"))
        self.assertEqual(ev["SUMMARY"], "Last call. Turn 2026-W11 locks 00:00 ET")


class TestCalendars(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.site = Site(self._tmp.name)

    def test_locks_ics_holds_the_open_turn_and_the_next_four_locks_and_no_release(self):
        self.site.turn("2026-W51")
        evs = events(build(self.site, AFTER_EIA)["locks.ics"])
        self.assertEqual([e["UID"].split("@")[0] for e in evs], [f"lock-{t}" for t in ("2026-W51", "2026-W52", "2026-W53", "2027-W01", "2027-W02")])
        self.assertEqual([e["URL"] for e in evs], [f"{SITE}/t/{t}" for t in ("2026-W51", "2026-W52", "2026-W53", "2027-W01", "2027-W02")])
        for e in evs:
            self.assertEqual(e["TRANSP"], "TRANSPARENT", "free time")

    def test_the_open_turn_is_the_one_after_the_week_that_holds_now(self):
        evs = events(build(self.site, datetime(2026, 12, 7, 5, 0, 1, tzinfo=UTC))["locks.ics"])
        self.assertEqual(evs[0]["UID"].split("@")[0], "lock-2026-W51")
        evs = events(build(self.site, datetime(2026, 12, 7, 4, 59, 59, tzinfo=UTC))["locks.ics"])
        self.assertEqual(evs[0]["UID"].split("@")[0], "lock-2026-W50")

    def test_every_event_has_an_alarm_at_its_start(self):
        self.site.turn("2026-W51")
        for name in ("locks.ics", "turn.ics"):
            text = build(self.site)[name]
            self.assertEqual(text.count("BEGIN:VEVENT"), text.count("BEGIN:VALARM"), name)
            self.assertEqual(text.count("TRIGGER:PT0S\r\n"), text.count("BEGIN:VEVENT"), name)
            self.assertNotIn("RELATED=END", text)

    def test_turn_ics_adds_one_event_per_release_of_the_open_turn_at_its_own_time(self):
        qs = self.site.turn("2026-W51")
        qs.append({**question("EIA-WA", "eia-2026-12-15", "2026-12-15T15:00:00.000Z"), "moved_to": "2026-W52"})
        self.site.write("turns/2026-W51/packet.json", packet("2026-W51", qs))
        out = build(self.site)
        locks = events(out["locks.ics"])
        both = events(out["turn.ics"])
        self.assertEqual(len(both), len(locks) + 2, "the EIA and the DOL Release, and not the one moved to W52")
        releases = {e["UID"].split("@")[0]: e for e in both if e["UID"].startswith("release-")}
        self.assertEqual(set(releases), {"release-eia-2026-12-08", "release-dol-2026-12-05"})
        self.assertEqual(releases["release-eia-2026-12-08"]["DTSTART"], "20261208T150000Z")
        self.assertEqual(releases["release-dol-2026-12-05"]["DTSTART"], "20261211T133000Z")
        self.assertTrue(all(e["ALARM"] for e in both))
        self.assertEqual(releases["release-eia-2026-12-08"]["SUMMARY"], "EIA gasoline prices Release: 2 Questions of Turn 2026-W51")
        self.assertEqual(releases["release-dol-2026-12-05"]["SUMMARY"], "DOL weekly claims Release: 1 Question of Turn 2026-W51")
        self.assertEqual(releases["release-eia-2026-12-08"]["URL"], f"{SITE}/t/2026-W51")

    def test_a_turn_with_no_packet_yet_has_no_release_events(self):
        out = build(self.site)
        self.assertEqual(len(events(out["turn.ics"])), len(events(out["locks.ics"])))

    def test_lines_are_crlf_folded_at_75_octets_and_text_is_escaped(self):
        self.site.turn("2026-W51")
        text = build(self.site)["turn.ics"]
        self.assertTrue(text.endswith("END:VCALENDAR\r\n"))
        self.assertNotIn("\n", text.replace("\r\n", ""))
        self.assertTrue(all(len(line.encode()) <= 75 for line in text.split("\r\n")))
        self.assertEqual(feeds._text("a,b;c\\d\ne"), "a\\,b\\;c\\\\d\\ne")
        self.assertEqual(feeds._text("a\rb\r\nc\x00d\x07e"), "a\\nb\\nc" + "de")
        self.assertEqual(feeds._text("Ada; Bea, \\ \u00e9"), "Ada\\; Bea\\, \\\\ \u00e9")
        folded = feeds._fold("X:" + "é" * 80)
        self.assertTrue(all(len(p.encode()) <= 75 for p in folded))
        self.assertEqual("".join(p if i == 0 else p[1:] for i, p in enumerate(folded)), "X:" + "é" * 80)


class TestPacketWithoutSeriesFields(unittest.TestCase):
    """A packet a pipeline run wrote before `series.source_name` and `series.non_negative` can reach main after them, and
    the game-turn workflow runs `feeds build` over it."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.site = Site(self._tmp.name)

    def strip(self, turn):
        path = self.site.data / "turns" / turn / "packet.json"
        doc = json.loads(path.read_text(encoding="utf-8"))
        for q in doc["questions"]:
            del q["series"]["source_name"]
            q["series"].pop("label", None)
            q["series"].pop("non_negative", None)
        path.write_text(json.dumps(doc), encoding="utf-8")

    def build(self, now=AFTER_EIA):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            out = build(self.site, now)
        return out, err.getvalue()

    def test_the_open_turns_calendar_heads_each_release_by_its_id_and_the_run_names_the_packet(self):
        self.site.turn("2026-W51")
        self.strip("2026-W51")
        out, err = self.build()
        summaries = {e["UID"].split("@")[0]: e["SUMMARY"] for e in events(out["turn.ics"]) if e["UID"].startswith("release-")}
        self.assertEqual(summaries, {
            "release-eia-2026-12-08": "eia-2026-12-08 Release: 2 Questions of Turn 2026-W51",
            "release-dol-2026-12-05": "dol-2026-12-05 Release: 1 Question of Turn 2026-W51",
        })
        self.assertEqual(err, "packet 2026-W51 has no series.source_name on some Questions; reading its default\n")

    def test_a_question_without_a_label_reads_by_its_unit(self):
        self.site.turn("2026-W51")
        self.strip("2026-W51")
        out, _ = self.build()
        (opened,) = [e for e in entries(out["feed.xml"]) if e["id"].endswith("#opened")]
        self.assertIn("1. dollars per gallon in OH,", opened["text"])
        self.assertIn("3. initial claims in AR,", opened["text"])

    def test_a_landed_release_reads_by_its_id_in_the_feed(self):
        self.site.settled_week()
        self.strip("2026-W50")
        out, err = self.build()
        (e,) = [e for e in entries(out["feed.xml"]) if e["id"].endswith("#release-eia-2026-12-08")]
        self.assertEqual(e["title"], "eia-2026-12-08 landed: Turn 2026-W50")
        self.assertIn("packet 2026-W50 has no series.source_name", err)


class TestAtom(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.site = Site(self._tmp.name)

    def test_turn_opened_lists_the_questions_and_the_lock(self):
        self.site.turn("2026-W51")
        (opened,) = entries(build(self.site)["feed.xml"])
        self.assertEqual(opened["id"], f"{SITE}/t/2026-W51#opened")
        self.assertEqual(opened["title"], "Turn 2026-W51 opened: 3 Questions, locks Mon 14 Dec 00:00 ET")
        self.assertIn("1. Regular gasoline price in OH, the week ending Mon 7 Dec 2026", opened["text"])
        self.assertEqual(opened["updated"], "2026-12-07T05:00:00Z", "a Turn opens at the Lock before it")

    def test_a_turn_that_opens_after_now_has_no_entry(self):
        self.site.turn("2026-W51")
        self.assertEqual(entries(build(self.site, datetime(2026, 12, 7, 4, tzinfo=UTC))["feed.xml"]), [])

    def test_the_feed_holds_the_last_eight_turns_that_have_a_packet(self):
        turns = [f"2026-W{n}" for n in range(35, 52)]
        for turn in turns:
            self.site.turn(turn)
        titles = [e["title"] for e in entries(build(self.site, datetime(2026, 12, 8, 12, tzinfo=UTC))["feed.xml"])]
        self.assertEqual(len(titles), feeds.ENTRY_TURNS)
        self.assertEqual(sorted(t.split()[1] for t in titles), turns[-feeds.ENTRY_TURNS:])

    def test_release_landed_reports_each_print_the_baselines_the_median_and_the_best_player(self):
        self.site.settled_week()
        landed = [e for e in entries(build(self.site)["feed.xml"]) if e["id"].endswith("#release-eia-2026-12-08")]
        (e,) = landed
        self.assertEqual(e["title"], "EIA gasoline prices landed: Turn 2026-W50")
        self.assertEqual(e["updated"], "2026-12-08T16:00:00Z")
        oh, tx = e["text"].split("\n")
        self.assertIn("Print $3.100", oh)
        self.assertIn("Naive $3.000 missed by $0.100", oh)
        self.assertIn("Spread $2.900 to $3.200 caught it", oh)
        self.assertIn("Median Player Forecast $3.050 from 2 Players", oh, "Ada 3.1 and Bot 3.0; the Excluded Player's 3.1 is not counted")
        self.assertIn("Best: Ada, +90 pts", oh, "Cheat is Excluded and does not count as best")
        self.assertIn("Spread $3.000 to $3.300 missed it by $0.100", tx)
        self.assertIn("Median Player Forecast $3.300 from 1 Player. Best: Ada, +40 pts", tx)

    def test_an_agent_names_its_owner_and_a_deleted_account_is_anonymous(self):
        self.site.settled_week()
        self.site.league(player_row(ADA, "Deleted player " + ADA), player_row(BOT, "Bot", "agent", "Dee"), player_row(OUT, "Cheat", excluded=True))
        (e,) = [e for e in entries(build(self.site)["feed.xml"]) if e["id"].endswith("#release-eia-2026-12-08")]
        self.assertIn("Best: anonymous Player, +90 pts", e["text"])
        self.site.scores(
            [settled_row("EIA-OH/2026-12-07", 3.1), settled_row("EIA-TX/2026-12-07", 3.4), pending_row("DOL-AR/2026-12-05")],
            {BOT: {"n": 1, "points": 60.0, "skips": [], "forecasts": {"EIA-OH/2026-12-07": play(2.9, 3.0, 3.3, 60.0)}}},
        )
        (e,) = [e for e in entries(build(self.site)["feed.xml"]) if e["id"].endswith("#release-eia-2026-12-08")]
        self.assertIn("Best: Bot (Agent of Dee), +60 pts", e["text"])
        self.site.league(player_row(ADA, "Ada"), player_row(BOT, "Bot", "agent", "Deleted player " + ADA), player_row(OUT, "Cheat", excluded=True))
        (e,) = [e for e in entries(build(self.site)["feed.xml"]) if e["id"].endswith("#release-eia-2026-12-08")]
        self.assertIn("Best: Bot (Agent of anonymous Player), +60 pts", e["text"])
        self.assertNotIn("Deleted player", e["text"])

    def test_no_release_entry_before_the_release_or_before_the_snapshot_was_fetched(self):
        self.site.settled_week()
        def kinds(now):
            return [e["id"].split("#")[1] for e in entries(build(self.site, now)["feed.xml"])]

        self.assertEqual(kinds(BEFORE_EIA), ["opened"], "scores.json holds the Print, but the Release has not come")
        self.assertEqual(kinds(datetime(2026, 12, 8, 15, 30, tzinfo=UTC)), ["opened"], "the Release has come, the page was fetched at 16:00")
        self.assertEqual(kinds(datetime(2026, 12, 8, 16, tzinfo=UTC)), ["release-eia-2026-12-08", "opened"])

    def test_no_entry_carries_a_print_before_the_turn_is_settled_in_the_files(self):
        self.site.settled_week()
        text = build(self.site, BEFORE_EIA)["feed.xml"]
        self.assertNotIn("3.100", text)
        self.assertNotIn("Print $", text)

    def test_turn_settled_lists_the_top_three_the_best_agent_and_human_and_the_new_governors(self):
        self.site.settled_week()
        self.site.snapshot("DOL-AR/2026-12-05", 2100, "2026-12-11T14:00:00.000Z")
        rows = [settled_row("EIA-OH/2026-12-07", 3.1), settled_row("EIA-TX/2026-12-07", 3.4), settled_row("DOL-AR/2026-12-05", 2100)]
        players = {
            ADA: {"n": 3, "points": 130.0, "skips": [], "forecasts": {"EIA-OH/2026-12-07": play(3.0, 3.1, 3.2, 90.0)}},
            BOT: {"n": 3, "points": 70.0, "skips": [], "forecasts": {"EIA-OH/2026-12-07": play(2.9, 3.0, 3.3, 70.0)}},
            BEA: {"n": 3, "points": 5.0, "skips": [], "forecasts": {"EIA-OH/2026-12-07": play(2.0, 3.0, 3.4, 5.0)}},
            GONE: {"n": 3, "points": -20.0, "skips": [], "forecasts": {"EIA-OH/2026-12-07": play(2.0, 3.0, 3.4, -20.0)}},
            OUT: {"n": 3, "points": 900.0, "skips": [], "forecasts": {"EIA-OH/2026-12-07": play(3.1, 3.1, 3.1, 900.0)}},
        }
        self.site.scores(rows, players)
        self.site.league(player_row(ADA, "Ada"), player_row(BOT, "Bot", "agent", "Ada"), player_row(BEA, "Bea"), player_row(GONE, "Gone"), player_row(OUT, "Cheat", excluded=True))
        self.site.write("turns/2026-W50/changes.json", {"turn": "2026-W50", "titles": [], "golden_ages": {"started": [], "ended": []},
                                                         "governors": [{"state": "OH", "player": ADA, "from": None}, {"state": "WA", "player": None, "from": BEA}]})
        out = entries(build(self.site, AFTER_DOL)["feed.xml"])
        (settled,) = [e for e in out if e["id"].endswith("#settled")]
        self.assertEqual(settled["title"], "Turn 2026-W50 settled")
        self.assertIn("Top 3 by Turn Points: 1. Ada +130 pts; 2. Bot (Agent of Ada) +70 pts; 3. Bea +5 pts.", settled["text"])
        self.assertNotIn("Cheat", settled["text"], "an Excluded Player is in no ranking")
        self.assertIn("Best Agent: Bot (Agent of Ada) +70 pts.", settled["text"])
        self.assertIn("Best human: Ada +130 pts.", settled["text"])
        self.assertIn("New Governors: OH: Ada.", settled["text"], "a seat left empty is not a new Governor")
        self.assertEqual({e["id"].split("#")[1] for e in out}, {"opened", "release-eia-2026-12-08", "release-dol-2026-12-05", "settled"})

    def test_a_turn_with_a_pending_question_is_not_settled(self):
        self.site.settled_week()
        self.assertFalse([e for e in entries(build(self.site, AFTER_DOL)["feed.xml"]) if e["id"].endswith("#settled")])

    def test_player_names_are_escaped_and_xml_forbidden_characters_are_dropped(self):
        self.site.settled_week()
        self.site.league(player_row(ADA, HOSTILE), player_row(BOT, "Bot", "agent", "Ada"), player_row(OUT, "Cheat", excluded=True))
        atom = build(self.site)["feed.xml"]
        self.assertNotIn("<b>", atom)
        self.assertIn("&lt;b&gt;", atom)
        self.assertNotIn("\x08", atom)
        (e,) = [e for e in entries(atom) if e["id"].endswith("#release-eia-2026-12-08")]
        self.assertIn('Best: Eve <b>"x"</b> & co, +90 pts', e["text"], "the parsed text is the name, with the control character gone")

    def test_the_feed_has_one_unique_id_per_entry_and_is_newest_first(self):
        self.site.settled_week()
        self.site.turn("2026-W51")
        out = entries(build(self.site)["feed.xml"])
        ids = [e["id"] for e in out]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual([e["updated"] for e in out], sorted((e["updated"] for e in out), reverse=True))


class TestRun(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.site = Site(self._tmp.name)
        self.site.settled_week()

    def test_the_second_run_writes_nothing_and_the_files_land_under_the_data_folder(self):
        self.assertEqual(feeds.run(self.site.data, SITE, AFTER_EIA), {"locks.ics": True, "turn.ics": True, "feed.xml": True})
        self.assertEqual(feeds.run(self.site.data, SITE, AFTER_EIA), {"locks.ics": False, "turn.ics": False, "feed.xml": False})
        self.assertTrue((self.site.data / "feed.xml").exists())

    def test_the_site_must_be_an_origin(self):
        for bad in ("http://game.example.com", "https://game.example.com/play", "game.example.com", "https://u:p@game.example.com", "https://game.example.com?x=1"):
            with self.assertRaises(feeds.Refused, msg=bad):
                feeds.site_origin(bad)
        self.assertEqual(feeds.site_origin("https://game.example.com/"), "https://game.example.com")
        self.assertEqual(feeds.site_origin("http://127.0.0.1:9901"), "http://127.0.0.1:9901")

    def test_the_site_refuses_every_character_that_would_land_raw_in_a_calendar_line(self):
        for bad in ('https://a"b.example.com', "https://a<b.example.com", "https://a>b.example.com", "https://a b.example.com",
                    "https://a\x01b.example.com", "https://a\nb.example.com", "https://a\tb.example.com", "https://a\rb.example.com",
                    "https://a.example.com\n", " https://a.example.com", "https://a.example.com ", "https://a'b.example.com",
                    "https://a;b.example.com", "https://a,b.example.com", "https://a\\b.example.com", "https://a\x7fb.example.com",
                    "https://exa_mple.example.com", "https://-a.example.com", "https://a-.example.com", "https://a..example.com",
                    "https://.example.com", "https://example.com.", "https://localhost", "https://example", "https://1.2.3.4",
                    "https://[::1]", "https://example.com:0", "https://example.com:65536", "https://example.com:08080",
                    "https://example.com:", "https://example.com:8a", "https://m\u00fcnchen.example.com", "https://%41.example.com",
                    "https://" + "a" * 64 + ".example.com", "https://" + ".".join(["abc"] * 70),
                    "ftp://example.com", "//example.com", "https:example.com", "https:///", "HTTPS", ""):
            with self.assertRaises(feeds.Refused, msg=repr(bad)):
                feeds.site_origin(bad)

    def test_the_site_refuses_a_host_that_only_matches_a_letter_when_case_is_folded_in_unicode(self):
        # Without re.ASCII, IGNORECASE lets U+017F (long s) match s, U+212A (Kelvin sign) match k and U+0131 (dotless i) match i.
        for bad in ("https://\u017f.example.com", "https://exam\u017fple.example.com", "https://\u212a.example.com",
                    "https://example.\u212aom", "https://\u0131.example.com", "https://example.c\u0131m", "http\u017f://example.com",
                    "http://127.0.0.1:\u0661\u0662", "https://example.com:\u0668\u0660"):
            with self.assertRaises(feeds.Refused, msg=repr(bad)):
                feeds.site_origin(bad)

    def test_the_site_accepts_a_https_host_with_an_optional_port_and_the_two_loopback_names_with_a_port(self):
        for text, want in (("https://game.ailab.to", "https://game.ailab.to"), ("https://game.ailab.to/", "https://game.ailab.to"),
                           ("HTTPS://Game.Ailab.TO:8443", "https://game.ailab.to:8443"), ("https://xn--mnchen-3ya.example.com", "https://xn--mnchen-3ya.example.com"),
                           ("https://a-1.b2.example.com:65535/", "https://a-1.b2.example.com:65535"),
                           ("http://127.0.0.1:9800", "http://127.0.0.1:9800"), ("http://localhost:8787/", "http://localhost:8787")):
            self.assertEqual(feeds.site_origin(text), want)
        label = "a" * 63
        self.assertEqual(feeds.site_origin(f"https://{label}.example.com"), f"https://{label}.example.com")
        self.assertEqual(feeds.site_origin(f"https://example.{label}"), f"https://example.{label}")
        for bad in ("http://127.0.0.1", "http://localhost", "http://[::1]:8787", "http://127.0.0.2:8787", "http://game.ailab.to",
                    "http://127.0.0.1:0", "http://localhost.example.com:8787", "http://127.0.0.1:8787/x"):
            with self.assertRaises(feeds.Refused, msg=bad):
                feeds.site_origin(bad)

    def test_a_refused_site_writes_nothing(self):
        before = sorted(p.name for p in self.site.data.iterdir())
        with self.assertRaises(feeds.Refused):
            feeds.run(self.site.data, 'https://a"b.example.com', AFTER_EIA)
        self.assertEqual(sorted(p.name for p in self.site.data.iterdir()), before)

    def test_the_command_builds_with_the_site_it_is_given_and_never_a_default(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(main(["feeds", "build", "--site", "http://127.0.0.1:9901", "--now", "2026-12-09T05:00Z", "--data", str(self.site.data)]), 0)
        self.assertEqual(out.getvalue().strip(), "locks.ics written, turn.ics written, feed.xml written")
        for name in ("locks.ics", "turn.ics", "feed.xml"):
            self.assertIn("http://127.0.0.1:9901/t/2026-W5", (self.site.data / name).read_text())
            self.assertNotIn("karpathy", (self.site.data / name).read_text())
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            main(["feeds", "build", "--now", "2026-12-09T05:00Z", "--data", str(self.site.data)])
        with self.assertRaises(SystemExit) as ctx:
            main(["feeds", "build", "--site", "https://x.example.com/path", "--data", str(self.site.data)])
        self.assertIn("feeds build:", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
