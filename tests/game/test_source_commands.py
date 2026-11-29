"""The fetch, backfill and schedule commands, driven through a made-up source."""

import contextlib
import hashlib
import http.client
import http.server
import io
import os
import tempfile
import threading
import unittest
import urllib.error
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from game import raw, sources
from game.__main__ import main
from game.ledger import Ledger, path_for
from game.model import Adjustment, Cadence, Place, Print, Release, Series, Week

PAGE = "https://example.invalid/prices.csv"
FETCHED = datetime(2026, 11, 24, 15, 5, tzinfo=UTC)


def _series(sid):
    return Series(sid, "fake", Place("state", sid, sid, sid), "dollars per gallon", 3, Adjustment.NSA,
                  Cadence.WEEKLY, 1_000_000, week_ends="Monday")


def _prints(now, get):
    page = get(PAGE)
    out = []
    for line in page.body.decode().splitlines():
        sid, ending, value = line.split(",")
        out.append(Print(sid, Week(date.fromisoformat(ending)), float(value), None, "fake-release", page.fetched_at,
                         page.evidence))
    return out


def _schedule(now, get):
    return [Release(f"fake-{day}", datetime.combine(day, time(15), tzinfo=UTC), Week(day - timedelta(days=1)),
                    ("FAKE-A", "FAKE-B"))
            for day in (date(2026, 11, 17), date(2026, 12, 1), date(2026, 11, 24))]


FAKE = SimpleNamespace(SERIES=(_series("FAKE-A"), _series("FAKE-B")), fetch_latest=_prints, backfill=_prints,
                       schedule=_schedule)


class SourceCommandTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.ledger = self.tmp / "series"
        self.pages = self.tmp / "raw"
        patcher = mock.patch.dict(sources.SOURCES, {"fake": FAKE})
        patcher.start()
        self.addCleanup(patcher.stop)

    def save_page(self, text):
        raw.save(self.pages / "fake", raw.Raw(PAGE, text.encode(), FETCHED))

    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = main([*args, "--now", "2026-11-24T16:00Z"])
            except SystemExit as exc:
                code = exc.code
        return code, out.getvalue(), str(code) if isinstance(code, str) else err.getvalue()

    def collect(self, command="fetch"):
        return self.run_cli(command, "fake", "--offline", "--raw", str(self.pages), "--ledger", str(self.ledger))

    def files(self):
        return {p.name: p.read_bytes() for p in sorted(self.ledger.glob("*.json"))}

    def test_fetch_records_new_prints_with_their_evidence(self):
        self.save_page("FAKE-A,2026-11-16,2.401\nFAKE-A,2026-11-23,2.445\nFAKE-B,2026-11-23,3.100\n")
        code, out, _ = self.collect()
        self.assertEqual((code, out), (0, "fake: 2 Series, 3 new Prints\n"))
        led = Ledger.load(path_for(self.ledger, "FAKE-A"))
        p = led.current(Week(date(2026, 11, 23)))
        self.assertEqual((p.value, p.first_seen_at), (2.445, FETCHED))
        self.assertEqual(p.evidence.url, PAGE)
        self.assertEqual(p.evidence.sha256, hashlib.sha256((self.pages / "fake" / raw.file_name(PAGE)).read_bytes()).hexdigest())

    def test_a_second_run_records_nothing_and_leaves_the_files(self):
        self.save_page("FAKE-A,2026-11-23,2.445\nFAKE-B,2026-11-23,3.100\n")
        self.collect("backfill")
        before = self.files()
        code, out, _ = self.collect("backfill")
        self.assertEqual((code, out), (0, "fake: 2 Series, 0 new Prints\n"))
        self.assertEqual(self.files(), before)

    def test_a_different_reading_is_an_errata_candidate_and_the_rest_is_recorded(self):
        self.save_page("FAKE-A,2026-11-23,2.445\n")
        self.collect()
        before = self.files()
        self.save_page("FAKE-B,2026-11-23,3.100\nFAKE-A,2026-11-23,2.499\n")
        code, out, err = self.collect()
        self.assertEqual((code, out), (0, "fake: 2 Series, 1 new Prints, 1 errata candidates\n"))
        self.assertIn("errata candidate: FAKE-A 2026-11-23: the ledger holds 2.445, refusing 2.499", err)
        self.assertEqual(self.files()["FAKE-A.json"], before["FAKE-A.json"])
        self.assertIn("FAKE-B.json", self.files())

    def test_a_week_on_the_wrong_weekday_writes_no_file(self):
        self.save_page("FAKE-A,2026-11-23,2.445\nFAKE-B,2026-11-25,3.100\n")
        code, _, err = self.collect()
        self.assertNotEqual(code, 0)
        self.assertIn("Monday", err)
        self.assertEqual(self.files(), {})

    def test_a_print_for_an_undeclared_series_is_refused(self):
        self.save_page("FAKE-C,2026-11-23,2.445\n")
        code, _, err = self.collect()
        self.assertNotEqual(code, 0)
        self.assertIn("FAKE-C", err)
        self.assertEqual(self.files(), {})

    def test_a_truncated_response_fails_and_writes_nothing(self):
        def truncated(now, get):
            raise http.client.IncompleteRead(b"FAKE-A,2026", 40)

        with mock.patch.dict(sources.SOURCES, {"fake": SimpleNamespace(**vars(FAKE) | {"fetch_latest": truncated})}):
            code, _, err = self.collect()
        self.assertNotEqual(code, 0)
        self.assertIn("IncompleteRead", err)
        self.assertFalse(self.ledger.exists())

    def test_offline_without_a_saved_page_fails_and_names_the_page(self):
        code, _, err = self.collect()
        self.assertNotEqual(code, 0)
        self.assertIn(PAGE, err)
        self.assertFalse(self.ledger.exists())

    def test_an_unknown_source_fails_and_lists_the_known_ones(self):
        code, _, err = self.run_cli("fetch", "nope", "--offline", "--ledger", str(self.ledger))
        self.assertNotEqual(code, 0)
        self.assertIn("unknown source 'nope'", err)
        self.assertIn("fake", err)

    def test_schedule_lists_the_releases_after_now_in_eastern_time(self):
        code, out, _ = self.run_cli("schedule", "fake", "--offline")
        self.assertEqual(code, 0)
        self.assertEqual(out.splitlines(), [
            "fake: next Releases at or after 2026-11-24T16:00:00Z",
            "fake-2026-12-01: Tue 01 Dec 2026 10:00 ET (2026-12-01T15:00:00Z)",
        ])

    def test_schedule_with_nothing_ahead_exits_non_zero(self):
        with mock.patch.dict(sources.SOURCES, {"fake": SimpleNamespace(**vars(FAKE) | {"schedule": lambda now, get: []})}):
            code, out, _ = self.run_cli("schedule", "fake", "--offline")
        self.assertEqual(code, 1)
        self.assertIn("no Release scheduled", out)

    def test_a_release_names_at_least_one_series(self):
        with self.assertRaisesRegex(ValueError, "names no Series"):
            Release("fake-2026-12-01", datetime(2026, 12, 1, 15, tzinfo=UTC), Week(date(2026, 11, 30)), ())


class _Recorder(http.server.BaseHTTPRequestHandler):
    seen = []
    drops = 0
    status = 200

    def do_GET(self):
        self.seen.append(self.headers["User-Agent"])
        if _Recorder.drops:
            _Recorder.drops -= 1
            self.close_connection = True
            return
        if self.status != 200:
            self.send_error(self.status)
            return
        body = b"FAKE-A,2026-11-23,2.445\n"
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class LiveGetterTest(unittest.TestCase):
    def setUp(self):
        self.server = http.server.HTTPServer(("127.0.0.1", 0), _Recorder)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}/prices.csv"
        self.dir = Path(tempfile.mkdtemp())
        _Recorder.seen.clear()
        _Recorder.drops, _Recorder.status = 0, 200

    def test_it_sends_a_contact_email_and_saves_the_page_for_offline_runs(self):
        with mock.patch.dict(os.environ, {"GAME_CONTACT_EMAIL": "ops@example.org"}), \
                contextlib.redirect_stderr(io.StringIO()) as log:
            live = raw.Live(self.dir, pause=0)
            fetched = live(self.url)
        self.assertEqual(_Recorder.seen, ["us-game/0 (ops@example.org)"])
        self.assertIn("24 bytes", log.getvalue())
        self.assertEqual(raw.offline(self.dir)(self.url), fetched)

    def test_without_the_variable_it_uses_the_development_address(self):
        with mock.patch.dict(os.environ, {}, clear=True), contextlib.redirect_stderr(io.StringIO()):
            raw.Live(self.dir, pause=0)(self.url)
        self.assertIn(raw.DEFAULT_CONTACT, _Recorder.seen[0])

    def test_the_user_agent_is_a_contact_and_never_a_url_token(self):
        # BLS's Akamai answers 403 to any User-Agent holding "(+https://" and 200 to a contact-only one (P22 probe).
        with mock.patch.dict(os.environ, {"GAME_CONTACT_EMAIL": "ops@example.org"}):
            self.assertEqual(raw.user_agent(), "us-game/0 (ops@example.org)")
        for env in ({}, {"GAME_CONTACT_EMAIL": ""}):
            with mock.patch.dict(os.environ, env, clear=True):
                ua = raw.user_agent()
            self.assertEqual(ua, f"us-game/0 ({raw.DEFAULT_CONTACT})")
            self.assertIn("@", ua)
            self.assertNotIn("(+", ua)
            self.assertNotIn("http", ua)

    def test_a_dropped_connection_is_retried(self):
        _Recorder.drops = 2
        with contextlib.redirect_stderr(io.StringIO()) as log:
            fetched = raw.Live(self.dir, pause=0, retry_waits=(0, 0, 0))(self.url)
        self.assertEqual(fetched.body, b"FAKE-A,2026-11-23,2.445\n")
        self.assertEqual(len(_Recorder.seen), 3)
        self.assertEqual(log.getvalue().count("retrying in 0 s"), 2)

    def test_it_gives_up_after_its_retries(self):
        _Recorder.drops = 4
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(ConnectionError):
            raw.Live(self.dir, pause=0, retry_waits=(0, 0, 0))(self.url)
        self.assertEqual(len(_Recorder.seen), 4)
        self.assertEqual(list(self.dir.iterdir()), [])

    def test_an_http_error_is_not_retried(self):
        _Recorder.status = 404
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(urllib.error.HTTPError):
            raw.Live(self.dir, pause=0, retry_waits=(0, 0, 0))(self.url)
        self.assertEqual(len(_Recorder.seen), 1)


if __name__ == "__main__":
    unittest.main()
