"""A BLS flat file is asked for its Last-Modified with a HEAD before the 335 MB GET, and not downloaded when it holds
nothing new (the P22 audit's blocker: every `prints poll` run, each 15 minutes, downloaded 0.4 GB until a Print landed).

The first class drives `FlatGate` and `raw.Live.head` against a local HTTP server that stands in for download.bls.gov.
The second drives `prints poll` with a getter that answers like `raw.Live`, and a source that reads a BLS flat file's
URL. Nothing here opens a connection to BLS."""

import contextlib
import http.server
import io
import json
import shutil
import tempfile
import threading
import unittest
import urllib.error
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest import mock

from game import __main__ as game_main
from game import raw, settlement, turns
from game.common import instant_exact
from game.ledger import Ledger, path_for
from game.model import Print, Week
from game.sources import _bls

from .test_settlement import W50_LOCK, Scenario
from .test_turns import GAS

FLAT = _bls.CES_FLAT
NAME = "sm.data.0.Current"
RELEASE = datetime(2026, 12, 4, 15, tzinfo=UTC)
NOT_BEFORE = RELEASE - timedelta(hours=24)


def http_date(t: datetime) -> str:
    return t.strftime("%a, %d %b %Y %H:%M:%S GMT")


class _Bls(http.server.BaseHTTPRequestHandler):
    seen: list[tuple[str, str, str]] = []
    modified: str | None = http_date(RELEASE)
    get_modified: str | None = "same"  # the GET's Last-Modified: "same" as the HEAD's, None, or another date
    head_status = 200

    def do_HEAD(self):
        self.seen.append(("HEAD", self.path, self.headers["User-Agent"]))
        if self.head_status != 200:
            self.send_error(self.head_status)
            return
        self.send_response(200)
        if self.modified:
            self.send_header("Last-Modified", self.modified)
        self.send_header("Content-Length", "21")
        self.end_headers()

    def do_GET(self):
        self.seen.append(("GET", self.path, self.headers["User-Agent"]))
        body = b"FAKE,2026-11,1.0,flat\n"[:21]
        self.send_response(200)
        stamp = self.modified if self.get_modified == "same" else self.get_modified
        if stamp:
            self.send_header("Last-Modified", stamp)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class FlatGateTest(unittest.TestCase):
    def setUp(self):
        self.server = http.server.HTTPServer(("127.0.0.1", 0), _Bls)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        _Bls.seen, _Bls.modified, _Bls.get_modified, _Bls.head_status = [], http_date(RELEASE), "same", 200
        self.prefix = f"http://127.0.0.1:{self.server.server_port}/pub/time.series/"
        self.url = f"{self.prefix}sm/{NAME}"
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.live = raw.Live(self.tmp, pause=0, retry_waits=(0, 0, 0))

    def gate(self, state=None, not_before=NOT_BEFORE, inner=None):
        return _bls.FlatGate(inner or self.live, state or {}, not_before, self.prefix)

    def get(self, gate):
        with contextlib.redirect_stderr(io.StringIO()) as log:
            try:
                return gate(self.url), log.getvalue()
            except _bls.NotRepublished as exc:
                return exc, log.getvalue()

    def methods(self):
        return [m for m, _, _ in _Bls.seen]

    def test_head_reads_last_modified_with_the_contact_user_agent_and_no_body(self):
        with contextlib.redirect_stderr(io.StringIO()):
            modified = self.live.head(self.url)
        self.assertEqual(modified, RELEASE)
        self.assertEqual(modified.tzinfo, UTC)
        self.assertEqual(_Bls.seen, [("HEAD", f"/pub/time.series/sm/{NAME}", raw.user_agent())])

    def test_head_without_a_last_modified_is_none_and_a_failed_head_raises(self):
        _Bls.modified = None
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertIsNone(self.live.head(self.url))
            _Bls.head_status = 404
            with self.assertRaises(urllib.error.HTTPError):
                self.live.head(self.url)

    def test_a_file_last_modified_before_the_earliest_release_less_24_hours_is_not_downloaded(self):
        _Bls.modified = http_date(NOT_BEFORE - timedelta(seconds=1))
        result, _ = self.get(self.gate())
        self.assertIsInstance(result, _bls.NotRepublished)
        self.assertEqual(str(result), f"waiting: {NAME} not republished since 2026-12-03T14:59:59Z")
        self.assertEqual(self.methods(), ["HEAD"])
        self.assertEqual(list(self.tmp.iterdir()), [])

    def test_a_file_last_modified_at_the_limit_or_after_is_downloaded_and_its_version_noted(self):
        for modified in (NOT_BEFORE, RELEASE, RELEASE + timedelta(hours=3)):
            with self.subTest(modified=modified):
                _Bls.seen.clear()
                _Bls.modified = http_date(modified)
                gate = self.gate()
                page, _ = self.get(gate)
                self.assertEqual(page.body, b"FAKE,2026-11,1.0,flat\n"[:21])
                self.assertEqual(self.methods(), ["HEAD", "GET"])
                self.assertEqual(gate.fetched, {NAME: instant_exact(modified)})
                self.assertEqual(gate.waiting, {})

    def test_the_version_an_earlier_run_downloaded_is_not_downloaded_again(self):
        state = {NAME: instant_exact(RELEASE)}
        for _ in range(3):
            result, _ = self.get(self.gate(state))
            self.assertIsInstance(result, _bls.NotRepublished)
        self.assertEqual(self.methods(), ["HEAD"] * 3)

    def test_a_new_last_modified_downloads_it_again(self):
        state = {NAME: instant_exact(RELEASE)}
        _Bls.modified = http_date(RELEASE + timedelta(hours=1))
        gate = self.gate(state)
        page, _ = self.get(gate)
        self.assertIsInstance(page, raw.Raw)
        self.assertEqual(self.methods(), ["HEAD", "GET"])
        self.assertEqual(gate.fetched, {NAME: instant_exact(RELEASE + timedelta(hours=1))})

    def test_a_head_that_fails_falls_back_to_the_get_and_notes_the_version_the_get_carried(self):
        for status in (403, 500):
            with self.subTest(status=status):
                _Bls.seen.clear()
                _Bls.head_status = status
                gate = self.gate({NAME: instant_exact(RELEASE)})
                page, log = self.get(gate)
                self.assertIsInstance(page, raw.Raw)
                self.assertEqual(self.methods(), ["HEAD", "GET"])
                self.assertEqual(gate.fetched, {NAME: instant_exact(RELEASE)})
                self.assertIn("downloading the file instead", log)

    def test_the_version_noted_is_the_one_the_get_served_not_the_one_the_head_named(self):
        newer = RELEASE + timedelta(minutes=20)
        _Bls.modified, _Bls.get_modified = http_date(newer), http_date(RELEASE)
        gate = self.gate({NAME: instant_exact(RELEASE - timedelta(days=30))})
        page, _ = self.get(gate)
        self.assertEqual(page.last_modified, RELEASE)
        self.assertEqual(gate.fetched, {NAME: instant_exact(RELEASE)})
        result, _ = self.get(self.gate({NAME: gate.fetched[NAME]}))
        self.assertIsInstance(result, raw.Raw, "the HEAD still names a newer version, so the next run downloads it")
        _Bls.get_modified = None
        gate = self.gate()
        self.get(gate)
        self.assertEqual(gate.fetched, {}, "a GET with no Last-Modified notes no version, whatever the HEAD said")

    def test_a_reply_with_no_last_modified_is_downloaded_and_notes_no_version(self):
        _Bls.modified = None
        gate = self.gate({NAME: instant_exact(RELEASE)})
        page, _ = self.get(gate)
        self.assertIsInstance(page, raw.Raw)
        self.assertEqual((self.methods(), gate.fetched), (["HEAD", "GET"], {}))

    def test_a_page_outside_the_flat_file_folder_is_downloaded_with_no_head(self):
        gate = self.gate()
        with contextlib.redirect_stderr(io.StringIO()):
            page = gate(f"http://127.0.0.1:{self.server.server_port}/news.release/laus.htm")
        self.assertIsInstance(page, raw.Raw)
        self.assertEqual(self.methods(), ["GET"])

    def test_a_getter_with_no_head_is_passed_through_as_an_offline_run_is(self):
        pages = {self.url: raw.Raw(self.url, b"saved", datetime(2026, 12, 4, 16, tzinfo=UTC))}
        gate = self.gate({NAME: instant_exact(RELEASE)}, inner=lambda url: pages[url])
        self.assertEqual(gate(self.url).body, b"saved")
        self.assertEqual((gate.fetched, gate.waiting, _Bls.seen), ({}, {}, []))


class FakeLive:
    """Answers like raw.Live: GET gives a page, `head` gives a Last-Modified. Counts both."""

    def __init__(self, modified: datetime, fetched: datetime):
        self.modified, self.fetched = modified, fetched
        self.served = None  # the Last-Modified the GET carries; None means the HEAD's
        self.heads, self.gets, self.head_error = [], [], None

    def head(self, url):
        self.heads.append(url)
        if self.head_error:
            raise self.head_error
        return self.modified

    def __call__(self, url):
        self.gets.append(url)
        return raw.Raw(url, b"<flat>3.1</flat>", self.fetched, self.served or self.modified)


class PollTest(Scenario):
    """`prints poll` for 2026-W50, whose gas Questions are due, with a source that reads a BLS flat file."""

    NOW = "2026-12-09T05:00Z"

    def setUp(self):
        super().setUp()
        self.release = min(d["release_at"] for d in settlement.pending_prints(self.data, datetime.fromisoformat(self.NOW)))
        self.live = FakeLive(self.release, W50_LOCK + timedelta(days=1, hours=11))
        self.produces = True
        gas = self.sources["gas"]

        def fetch_latest(now, get):
            page = get(FLAT)
            if not self.produces:
                return []
            return [Print(sid, Week(date(2026, 12, 7)), 3.1, None, "gas-2026-12-08", min(page.fetched_at, now), page.evidence)
                    for sid in GAS]

        gas.fetch_latest, gas.backfill = fetch_latest, lambda now, get: []

    @property
    def state_file(self) -> Path:
        return self.data / "fetch-state.json"

    def poll(self, *extra):
        argv = ["prints", "poll", "--now", self.NOW, "--data", str(self.data), "--ledger", str(self.ledger), *extra]
        out, err = io.StringIO(), io.StringIO()
        with mock.patch("game.sources.SOURCES", self.sources), \
                mock.patch.object(game_main, "_getter", lambda args, source: self.live), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = game_main.main(argv)
            except SystemExit as exc:
                code = exc.code
                if isinstance(code, str):
                    err.write(code + "\n")
                    code = 1
        return code, out.getvalue(), err.getvalue()

    def snapshots(self):
        return [q for q in self.ids if q.startswith("GAS") and settlement.print_path(self.data, "2026-W50", q).exists()]

    def test_a_file_not_republished_since_before_the_release_is_not_downloaded_and_the_source_waits(self):
        self.live.modified = self.release - timedelta(days=3)
        code, out, err = self.poll()
        self.assertEqual(code, 0, err)
        self.assertIn(f"waiting: {NAME} not republished since {instant_exact(self.live.modified)}", out)
        self.assertEqual((self.live.heads, self.live.gets), ([FLAT], []))
        self.assertEqual(self.snapshots(), [])
        self.assertFalse(self.state_file.exists())

    def test_a_file_republished_for_the_release_is_downloaded_and_its_version_is_kept(self):
        code, out, err = self.poll()
        self.assertEqual(code, 0, err)
        self.assertEqual((self.live.heads, self.live.gets), ([FLAT], [FLAT]))
        self.assertEqual(len(self.snapshots()), len([q for q in self.ids if q.startswith("GAS")]))
        self.assertEqual(json.loads(self.state_file.read_text()), {NAME: instant_exact(self.release)})
        self.assertNotIn("waiting:", out)

    def test_a_print_still_absent_is_not_downloaded_again_until_last_modified_changes(self):
        self.produces = False
        code, out, _ = self.poll()
        self.assertEqual((code, len(self.live.gets)), (0, 1))
        self.assertIn("0 new Prints, 0 snapshots written", out)
        self.assertEqual(json.loads(self.state_file.read_text()), {NAME: instant_exact(self.release)})
        for _ in range(2):
            code, out, _ = self.poll()
            self.assertEqual(code, 0)
            self.assertIn(f"waiting: {NAME} not republished since {instant_exact(self.release)}", out)
        self.assertEqual((len(self.live.heads), len(self.live.gets)), (3, 1))
        self.live.modified = self.release + timedelta(hours=2)
        self.produces = True
        code, out, _ = self.poll()
        self.assertEqual((code, len(self.live.gets)), (0, 2))
        self.assertEqual(json.loads(self.state_file.read_text()), {NAME: instant_exact(self.live.modified)})
        self.assertNotEqual(self.snapshots(), [])

    def test_a_failed_head_downloads_the_file_and_keeps_the_version_the_get_carried(self):
        self.live.head_error = ConnectionResetError("reset")
        code, out, err = self.poll()
        self.assertEqual((code, len(self.live.gets)), (0, 1))
        self.assertIn("downloading the file instead", err)
        self.assertNotEqual(self.snapshots(), [])
        self.assertEqual(json.loads(self.state_file.read_text()), {NAME: instant_exact(self.release)})

    def test_a_head_naming_a_version_the_get_did_not_serve_does_not_hide_its_print(self):
        """Two edges disagree: the HEAD names the republished file, the GET serves the old one without the Print. The
        run keeps the old version, so the next run, whose GET serves the new file, records the Print."""
        self.live.modified, self.live.served = self.release + timedelta(minutes=20), self.release
        self.produces = False
        code, _, _ = self.poll()
        self.assertEqual((code, self.snapshots()), (0, []))
        self.assertEqual(json.loads(self.state_file.read_text()), {NAME: instant_exact(self.release)})
        self.live.served, self.produces = None, True
        code, out, _ = self.poll()
        self.assertEqual(code, 0)
        self.assertNotIn("waiting:", out)
        self.assertEqual(len(self.live.gets), 2)
        self.assertNotEqual(self.snapshots(), [])

    def test_a_source_that_fails_after_the_download_keeps_no_version_so_the_next_run_downloads_it_again(self):
        def broken(now, get):
            get(FLAT)
            raise ValueError("the file has no rows")

        self.sources["gas"].fetch_latest = broken
        code, _, err = self.poll()
        self.assertEqual(code, 1)
        self.assertIn("prints poll gas: the file has no rows", err)
        self.assertFalse(self.state_file.exists())

    def test_the_version_is_kept_when_the_turn_refresh_fails_after_it(self):
        self.open("2026-W51", W50_LOCK)
        with mock.patch.object(turns, "refresh", side_effect=turns.Refused("refresh failed")):
            code, _, err = self.poll()
        self.assertEqual(code, 1)
        self.assertIn("turn refresh 2026-W51: refresh failed", err)
        self.assertEqual(json.loads(self.state_file.read_text()), {NAME: instant_exact(self.release)})

    def refresh_error(self, answer):
        """What turns.refresh raises when a schedule page answers `answer`, an HTTP status or an exception, through the
        live getter's wrapper."""
        url = "https://oui.doleta.gov/unemploy/claims_arch.asp"

        def get(url):
            raise urllib.error.HTTPError(url, answer, "Bad Gateway", {}, None) if isinstance(answer, int) else answer

        try:
            raw.with_offline_hint(get)(url)
        except OSError as exc:
            return exc

    def test_a_site_that_refuses_or_times_out_after_the_retries_counts_as_down(self):
        self.open("2026-W51", W50_LOCK)
        for answer in (urllib.error.URLError(ConnectionRefusedError(61, "Connection refused")), TimeoutError("timed out")):
            with self.subTest(answer=answer):
                (self.data / "turn-refresh.json").unlink(missing_ok=True)
                code, out, err = self.poll_at(datetime(2026, 12, 9, 5, 0, tzinfo=UTC), self.refresh_error(answer))
                self.assertEqual(code, 0, err)
                self.assertIn("turn refresh 2026-W51: skipped, a source is down", out)

    def poll_at(self, now, error):
        self.NOW = instant_exact(now)
        with mock.patch.object(turns, "refresh", side_effect=error):
            return self.poll()

    def test_a_refresh_with_a_source_down_is_skipped_for_six_hours_then_fails(self):
        """DOL's site answers 502 for about an hour every night. That must not fail the job, but a site down all
        morning must."""
        self.open("2026-W51", W50_LOCK)
        marker = self.data / "turn-refresh.json"
        start = datetime(2026, 12, 9, 5, 0, tzinfo=UTC)
        code, out, err = self.poll_at(start, self.refresh_error(502))
        self.assertEqual(code, 0, err)
        self.assertIn("turn refresh 2026-W51: skipped, a source is down (since 2026-12-09T05:00:00", out)
        self.assertEqual(json.loads(marker.read_text()), {"source_down_since": instant_exact(start)})

        code, out, err = self.poll_at(start + timedelta(hours=5, minutes=59), self.refresh_error(503))
        self.assertEqual(code, 0, err)
        self.assertEqual(json.loads(marker.read_text()), {"source_down_since": instant_exact(start)})

        code, _, err = self.poll_at(start + timedelta(hours=6), self.refresh_error(502))
        self.assertEqual(code, 1)
        self.assertIn("turn refresh 2026-W51: a source has been down since 2026-12-09T05:00:00", err)

        code, out, err = self.poll_at(start + timedelta(hours=7), [False])
        self.assertEqual(code, 0, err)
        self.assertIn("2026-W51: no new Print; packet unchanged", out)
        self.assertFalse(marker.exists())

    def test_a_refresh_that_fails_for_another_reason_still_fails_at_once(self):
        self.open("2026-W51", W50_LOCK)
        code, _, err = self.poll_at(datetime(2026, 12, 9, 5, 0, tzinfo=UTC), self.refresh_error(404))
        self.assertEqual(code, 1)
        self.assertIn("turn refresh 2026-W51: GET https://oui.doleta.gov/unemploy/claims_arch.asp: HTTP Error 404", err)
        self.assertFalse((self.data / "turn-refresh.json").exists())

    def test_an_offline_run_never_asks_for_a_version_and_writes_no_state(self):
        raw_dir = self.tmp / "raw"
        raw.save(raw_dir / "gas", raw.Raw(FLAT, b"<flat>3.1</flat>", W50_LOCK + timedelta(days=1, hours=11)))
        self.live = None
        argv = ["prints", "poll", "--now", self.NOW, "--data", str(self.data), "--ledger", str(self.ledger),
                "--offline", "--raw", str(raw_dir)]
        out = io.StringIO()
        with mock.patch("game.sources.SOURCES", self.sources), contextlib.redirect_stdout(out):
            self.assertEqual(game_main.main(argv), 0)
        self.assertNotIn("waiting:", out.getvalue())
        self.assertNotEqual(self.snapshots(), [])
        self.assertFalse(self.state_file.exists())

    def test_a_state_file_that_cannot_be_read_is_ignored_with_a_warning_and_replaced(self):
        """fetch-state.json only saves downloads. A broken one must cost one download, never stop every source."""
        for bad in (b"[]", b'{"sm.data.0.Current": 5}', b'{"sm.data.0.Current": "yesterday"}', b"{", b"", b"null",
                    b"\xff\xfe\x00binary"):
            with self.subTest(bad=bad):
                self.live.gets.clear()
                for q in self.snapshots():
                    settlement.print_path(self.data, "2026-W50", q).unlink()
                self.state_file.write_bytes(bad)
                code, _, err = self.poll()
                self.assertEqual(code, 0, err)
                self.assertIn("prints poll: ignoring", err)
                self.assertEqual(self.live.gets, [FLAT])
                self.assertEqual(json.loads(self.state_file.read_text()), {NAME: instant_exact(self.release)})

    def test_a_source_with_voids_to_discontinue_is_discontinued_by_a_poll_as_by_a_fetch(self):
        gas = self.sources["gas"]
        gas.VOIDS_TO_DISCONTINUE = 1

        def voids(now, get):
            page = get(FLAT)
            return [Print(sid, Week(date(2026, 12, 7)), None, "not in the file", "gas-2026-12-08", min(page.fetched_at, now),
                          page.evidence) for sid in GAS]

        gas.fetch_latest = voids
        code, _, err = self.poll()
        self.assertEqual(code, 0, err)
        for sid in GAS:
            self.assertEqual(Ledger.load(path_for(self.ledger, sid)).series.discontinued, "not listed after 2026-11-23")


if __name__ == "__main__":
    unittest.main()
