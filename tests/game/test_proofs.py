"""Lock proofs and Print evidence: `lock commit`, `lock upgrade`, the Worker client and snapshots,
per ADR 0001, #9 point 5 and #22."""

import contextlib
import gzip
import hashlib
import http.client
import http.server
import io
import json
import os
import shutil
import tempfile
import threading
import unittest
import unittest.mock
import urllib.error
from datetime import UTC, datetime, timedelta
from pathlib import Path

from game import ots, proofs, raw, settlement, worker_client
from game.__main__ import main
from game.clock import lock_at
from game.common import instant_ms, parse_instant
from game.model import Evidence, Print, Week

from .stub_calendar import HEIGHT, Calendar, salt

TURN = "2026-W50"
LOCK = lock_at(TURN)
NAME = "20261207T0500Z"
QUESTION = "EIA-CA/2026-12-07"


def dump_bytes(extra: str = "") -> bytes:
    doc = {"forecasts": [], "lock_at": instant_ms(LOCK), "questions": [QUESTION]}
    return (json.dumps(doc, separators=(",", ":")) + extra + "\n").encode()


def ots_bytes(dump: bytes, uri: str = "http://calendar.invalid/a") -> bytes:
    step = ots.Step(0xF0, b"\x01\x02\x03", (ots.pending(uri),))
    return ots.proof_bytes(ots.Proof(hashlib.sha256(dump).digest(), (step,)))


class FakeWorker:
    def __init__(self, dump: bytes | None, ots: bytes | None) -> None:
        self.dump, self.ots, self.asked = dump, ots, []

    def lock_dump(self, name):
        self.asked.append(("dump", name))
        return self.dump

    def lock_ots(self, name):
        self.asked.append(("ots", name))
        return self.ots


class DataCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.data = self.tmp / "game"
        packet = self.data / "turns" / TURN / "packet.json"
        packet.parent.mkdir(parents=True)
        packet.write_text(json.dumps({"turn": TURN, "questions": [{"id": QUESTION}]}))
        self.dump_file = settlement.dump_path(self.data, TURN)
        self.ots_file = settlement.ots_path(self.data, TURN)
        self.after = LOCK + timedelta(minutes=10)

    def commit(self, worker):
        return proofs.commit_locks(self.data, worker, self.after)

    def files(self):
        return sorted(p.name for p in (self.data / "turns" / TURN).iterdir())


class CommitTest(DataCase):
    def test_a_dump_whose_sha256_matches_its_ots_is_committed_with_the_ots(self):
        dump = dump_bytes()
        results = self.commit(FakeWorker(dump, ots_bytes(dump)))
        self.assertEqual([(r.turn, r.lock, r.status) for r in results], [(TURN, NAME, "committed")])
        self.assertEqual(self.files(), ["dump-20261207T0500Z.json", "dump-20261207T0500Z.json.ots", "packet.json"])
        self.assertEqual(self.dump_file.read_bytes(), dump)
        self.assertEqual(self.ots_file.read_bytes(), ots_bytes(dump))

    def test_a_digest_mismatch_is_refused_and_writes_nothing(self):
        dump = dump_bytes()
        tampered = bytearray(dump)
        tampered[-5] ^= 1
        results = self.commit(FakeWorker(bytes(tampered), ots_bytes(dump)))
        self.assertEqual([r.status for r in results], ["refused"])
        self.assertIn("differs from the digest", results[0].detail)
        self.assertEqual(self.files(), ["packet.json"])

    def test_a_dump_of_another_lock_is_refused(self):
        other = (json.dumps({"forecasts": [], "lock_at": "2026-12-14T05:00:00.000Z", "questions": []}) + "\n").encode()
        results = self.commit(FakeWorker(other, ots_bytes(other)))
        self.assertEqual([r.status for r in results], ["refused"])
        self.assertEqual(self.files(), ["packet.json"])

    def test_an_ots_that_does_not_parse_is_refused(self):
        results = self.commit(FakeWorker(dump_bytes(), b"not a timestamp"))
        self.assertEqual([r.status for r in results], ["refused"])
        self.assertEqual(self.files(), ["packet.json"])

    def test_a_committed_pair_is_never_fetched_or_overwritten(self):
        original = dump_bytes()
        self.dump_file.write_bytes(original)
        self.ots_file.write_bytes(ots_bytes(original))
        changed = dump_bytes(" ")
        worker = FakeWorker(changed, ots_bytes(changed))
        self.assertEqual(self.commit(worker), [])
        self.assertEqual(worker.asked, [])
        self.assertEqual(self.dump_file.read_bytes(), original)
        with self.assertRaisesRegex(settlement.Refused, "never rewritten"):
            proofs._create(self.dump_file, changed)
        self.assertEqual(self.dump_file.read_bytes(), original)

    def test_a_committed_pair_that_does_not_match_is_reported_and_left_alone(self):
        edited = dump_bytes(" ")
        self.dump_file.write_bytes(edited)
        self.ots_file.write_bytes(ots_bytes(dump_bytes()))
        stamp = self.ots_file.read_bytes()
        worker = FakeWorker(dump_bytes(), ots_bytes(dump_bytes()))
        results = self.commit(worker)
        self.assertEqual([r.status for r in results], ["refused"])
        self.assertIn("differs from the digest", results[0].detail)
        self.assertEqual(worker.asked, [])
        self.assertEqual((self.dump_file.read_bytes(), self.ots_file.read_bytes()), (edited, stamp))

    def test_a_dump_without_its_ots_gets_the_ots_fetched_and_checked_against_it(self):
        dump = dump_bytes()
        self.dump_file.write_bytes(dump)
        worker = FakeWorker(dump_bytes(" "), ots_bytes(dump))
        (result,) = self.commit(worker)
        self.assertEqual(result.status, "repaired")
        self.assertEqual(worker.asked, [("ots", NAME)])
        self.assertEqual(self.dump_file.read_bytes(), dump)
        self.assertEqual(self.ots_file.read_bytes(), ots_bytes(dump))

    def test_an_ots_for_another_digest_is_refused_for_an_existing_dump(self):
        dump = dump_bytes()
        self.dump_file.write_bytes(dump)
        (result,) = self.commit(FakeWorker(None, ots_bytes(dump_bytes(" "))))
        self.assertEqual(result.status, "refused")
        self.assertEqual(self.files(), ["dump-20261207T0500Z.json", "packet.json"])

    def test_an_ots_without_its_dump_gets_the_dump_fetched_and_checked_against_it(self):
        dump = dump_bytes()
        stamp = ots_bytes(dump)
        self.ots_file.write_bytes(stamp)
        worker = FakeWorker(dump, ots_bytes(dump_bytes(" ")))
        (result,) = self.commit(worker)
        self.assertEqual(result.status, "repaired")
        self.assertEqual(worker.asked, [("dump", NAME)])
        self.assertEqual((self.dump_file.read_bytes(), self.ots_file.read_bytes()), (dump, stamp))

    def test_a_dump_for_another_digest_is_refused_for_an_existing_ots(self):
        self.ots_file.write_bytes(ots_bytes(dump_bytes()))
        (result,) = self.commit(FakeWorker(dump_bytes(" "), None))
        self.assertEqual(result.status, "refused")
        self.assertEqual(self.files(), ["dump-20261207T0500Z.json.ots", "packet.json"])

    def test_an_upgraded_ots_is_never_replaced_by_the_pending_one_the_worker_serves(self):
        dump = dump_bytes()
        pending = ots_bytes(dump)
        upgraded = ots.proof_bytes(ots.Proof(hashlib.sha256(dump).digest(), answer()))
        self.ots_file.write_bytes(upgraded)
        (result,) = self.commit(FakeWorker(dump, pending))
        self.assertEqual(result.status, "repaired")
        self.assertEqual(self.ots_file.read_bytes(), upgraded)

    def test_a_full_disk_while_writing_the_dump_leaves_no_dump_and_the_next_run_finishes(self):
        dump = dump_bytes()
        worker = FakeWorker(dump, ots_bytes(dump))
        real_fsync, calls = os.fsync, []

        def flaky(fd):
            calls.append(fd)
            if len(calls) == 2:
                raise OSError(28, "No space left on device")
            real_fsync(fd)

        with unittest.mock.patch("os.fsync", flaky):
            (result,) = self.commit(worker)
        self.assertEqual(result.status, "failed")
        self.assertIn("No space left", result.detail)
        self.assertEqual(self.files(), ["dump-20261207T0500Z.json.ots", "packet.json"])
        (result,) = self.commit(worker)
        self.assertEqual(result.status, "repaired")
        self.assertEqual(self.dump_file.read_bytes(), dump)
        self.assertEqual(self.files(), ["dump-20261207T0500Z.json", "dump-20261207T0500Z.json.ots", "packet.json"])

    def test_a_lock_the_worker_has_not_stamped_waits_and_writes_nothing(self):
        for dump, stamp in ((None, None), (dump_bytes(), None)):
            self.assertEqual([r.status for r in self.commit(FakeWorker(dump, stamp))], ["waiting"])
        self.assertEqual(self.files(), ["packet.json"])

    def test_a_lock_that_has_not_passed_is_not_asked_for(self):
        worker = FakeWorker(None, None)
        self.assertEqual(proofs.commit_locks(self.data, worker, LOCK - timedelta(seconds=1)), [])
        self.assertEqual(worker.asked, [])

    def test_a_turn_whose_questions_all_moved_has_no_lock_to_commit(self):
        (self.data / "turns" / TURN / "packet.json").write_text(
            json.dumps({"turn": TURN, "questions": [{"id": QUESTION, "moved_to": "2026-W51"}]}))
        worker = FakeWorker(None, None)
        self.assertEqual(self.commit(worker), [])
        self.assertEqual(worker.asked, [])

    def test_committing_twice_writes_nothing_the_second_time(self):
        dump = dump_bytes()
        worker = FakeWorker(dump, ots_bytes(dump))
        self.commit(worker)
        before = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in (self.dump_file, self.ots_file)}
        self.assertEqual(self.commit(worker), [])
        self.assertEqual({p: (p.read_bytes(), p.stat().st_mtime_ns) for p in before}, before)


def answer(height_payload: bytes | None = None) -> tuple:
    leaf = ots.bitcoin(HEIGHT) if height_payload is None else ots.Attestation(ots.BITCOIN_TAG, height_payload)
    return (ots.Step(0xF0, b"\x99", (ots.Step(0x08, b"", (leaf,)),)),)


def two_leaf_ots(dump: bytes, a: str, b: str) -> bytes:
    steps = (ots.Step(0xF0, b"\x01", (ots.pending(a),)), ots.Step(0xF0, b"\x02", (ots.pending(b),)))
    return ots.proof_bytes(ots.Proof(hashlib.sha256(dump).digest(), steps))


class UpgradeTest(DataCase):
    def setUp(self):
        super().setUp()
        patch = unittest.mock.patch.dict(os.environ, {proofs.LOOPBACK_ENV: "1"})
        patch.start()
        self.addCleanup(patch.stop)

    def commit_with(self, calendar):
        dump = dump_bytes()
        self.commit(FakeWorker(dump, ots_bytes(dump, calendar.origin + "/a")))
        return dump

    def place(self, turn: str, body: bytes) -> Path:
        """A committed dump and the `.ots` that stamps it, written straight to disk."""
        dump = settlement.dump_path(self.data, turn)
        dump.parent.mkdir(parents=True, exist_ok=True)
        dump.write_bytes(dump_bytes(turn))
        stamp = settlement.ots_path(self.data, turn)
        stamp.write_bytes(body)
        return stamp

    def test_an_upgrade_changes_only_the_ots(self):
        with Calendar(lambda: True) as calendar:
            dump = self.commit_with(calendar)
            pending = self.ots_file.read_bytes()
            (result,) = proofs.upgrade_locks(self.data)
            self.assertEqual(result.status, "upgraded")
            commitment = hashlib.sha256(dump).digest() + b"\x01\x02\x03"
            self.assertEqual(calendar.requests, [("GET", f"/a/timestamp/{commitment.hex()}")])
        self.assertEqual(self.dump_file.read_bytes(), dump)
        upgraded = ots.parse_proof(self.ots_file.read_bytes())
        self.assertNotEqual(self.ots_file.read_bytes(), pending)
        self.assertTrue(ots.has_bitcoin(upgraded.timestamp))
        self.assertEqual(upgraded.digest, hashlib.sha256(dump).digest())
        self.assertEqual(self.files(), ["dump-20261207T0500Z.json", "dump-20261207T0500Z.json.ots", "packet.json"])

    def test_a_calendar_without_an_attestation_changes_nothing(self):
        with Calendar(lambda: False) as calendar:
            self.commit_with(calendar)
            before = self.ots_file.read_bytes()
            self.assertEqual([r.status for r in proofs.upgrade_locks(self.data)], ["pending"])
        self.assertEqual(self.ots_file.read_bytes(), before)

    def test_an_upgraded_ots_is_not_asked_again(self):
        with Calendar(lambda: True) as calendar:
            self.commit_with(calendar)
            proofs.upgrade_locks(self.data)
            asked = len(calendar.requests)
            self.assertEqual([r.status for r in proofs.upgrade_locks(self.data)], ["attested"])
            self.assertEqual(len(calendar.requests), asked)

    def test_an_ots_that_stamps_another_digest_than_its_dump_is_not_upgraded(self):
        dump = dump_bytes()
        self.dump_file.write_bytes(dump)
        self.ots_file.write_bytes(ots_bytes(dump_bytes(" ")))
        (result,) = proofs.upgrade_locks(self.data, lambda uri, commitment: self.fail("asked a calendar"))
        self.assertEqual(result.status, "failed")

    def test_a_calendar_that_fails_costs_only_its_own_pending_attestation(self):
        dump = dump_bytes()
        self.dump_file.write_bytes(dump)
        self.ots_file.write_bytes(two_leaf_ots(dump, "https://down.example", "https://up.example"))

        def fetch(uri, commitment):
            if "down" in uri:
                raise ConnectionRefusedError("connection refused")
            return answer()

        results = proofs.upgrade_locks(self.data, fetch)
        self.assertEqual([r.status for r in results], ["upgraded", "failed"])
        self.assertIn("https://down.example", results[1].detail)
        self.assertIn("ConnectionRefusedError", results[1].detail)
        written = ots.parse_proof(self.ots_file.read_bytes())
        self.assertEqual([uri for uri, _ in ots.pending_leaves(written.timestamp, written.digest)], ["https://down.example"])
        self.assertTrue(ots.has_bitcoin(written.timestamp))

    def test_a_bad_status_line_an_invalid_url_and_a_cut_body_are_failures_not_crashes(self):
        errors = [http.client.BadStatusLine("garbage"), http.client.InvalidURL("nonnumeric port: 'abc'"),
                  http.client.IncompleteRead(b"ab", 5), TimeoutError("timed out"), ValueError("truncated timestamp")]
        for error in errors:
            with self.subTest(error=type(error).__name__):
                dump = dump_bytes()
                self.dump_file.write_bytes(dump)
                self.ots_file.write_bytes(ots_bytes(dump, "https://down.example"))

                def fetch(uri, commitment, error=error):
                    raise error

                (result,) = proofs.upgrade_locks(self.data, fetch)
                self.assertEqual(result.status, "failed")
                self.assertIn(type(error).__name__, result.detail)

    def test_a_failing_lock_does_not_stop_the_next_lock_and_the_run_reports_every_failure(self):
        stamp49 = self.place("2026-W49", ots_bytes(dump_bytes("2026-W49"), "https://down.example"))
        stamp50 = self.place(TURN, ots_bytes(dump_bytes(TURN), "https://up.example"))

        def fetch(uri, commitment):
            if "down" in uri:
                raise http.client.BadStatusLine("garbage")
            return answer()

        results = proofs.upgrade_locks(self.data, fetch)
        self.assertEqual([(r.turn, r.status) for r in results], [("2026-W49", "failed"), (TURN, "upgraded")])
        self.assertTrue(ots.has_bitcoin(ots.parse_proof(stamp50.read_bytes()).timestamp))
        self.assertFalse(ots.has_bitcoin(ots.parse_proof(stamp49.read_bytes()).timestamp))

    def test_a_chain_of_hexlify_steps_is_refused_before_it_grows(self):
        dump = dump_bytes()
        self.dump_file.write_bytes(dump)
        steps: tuple = (ots.pending("https://up.example"),)
        for _ in range(40):
            steps = (ots.Step(ots.HEXLIFY_OP, b"", steps),)
        before = ots.proof_bytes(ots.Proof(hashlib.sha256(dump).digest(), steps))
        self.ots_file.write_bytes(before)
        results = proofs.upgrade_locks(self.data, lambda uri, commitment: self.fail("asked a calendar"))
        self.assertEqual([r.status for r in results], ["failed"])
        self.assertIn("Message too long; 4096 > 2048", results[0].detail)
        self.assertEqual(self.ots_file.read_bytes(), before)

    def test_an_answer_whose_bitcoin_attestation_has_no_height_is_not_written(self):
        dump = dump_bytes()
        self.dump_file.write_bytes(dump)
        before = ots_bytes(dump, "https://up.example")
        self.ots_file.write_bytes(before)
        for payload in (b"", b"\x01\x02", b"\x80"):
            with self.subTest(payload=payload):
                (result,) = proofs.upgrade_locks(self.data, lambda uri, commitment, p=payload: answer(p))
                self.assertEqual(result.status, "failed")
                self.assertEqual(self.ots_file.read_bytes(), before)

    def test_a_commit_refuses_a_proof_that_runs_past_the_size_limits(self):
        dump = dump_bytes()
        steps: tuple = (ots.pending("https://up.example"),)
        for _ in range(40):
            steps = (ots.Step(ots.HEXLIFY_OP, b"", steps),)
        bomb = ots.proof_bytes(ots.Proof(hashlib.sha256(dump).digest(), steps))
        self.assertEqual([r.status for r in self.commit(FakeWorker(dump, bomb))], ["refused"])
        self.assertEqual(self.files(), ["packet.json"])

    def test_settle_refuses_the_proof_that_runs_past_the_size_limits_as_a_commit_does(self):
        dump = dump_bytes()
        steps: tuple = (ots.pending("https://up.example"),)
        for _ in range(40):
            steps = (ots.Step(ots.HEXLIFY_OP, b"", steps),)
        self.dump_file.write_bytes(dump)
        self.ots_file.write_bytes(ots.proof_bytes(ots.Proof(hashlib.sha256(dump).digest(), steps)))
        with self.assertRaisesRegex(settlement.Refused, r"json\.ots: not a valid \.ots"):
            settlement.read_dump(self.data, TURN)


class CalendarUrlTest(unittest.TestCase):
    def test_only_https_is_contacted(self):
        with unittest.mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(proofs.calendar_url("https://alice.btc.calendar.opentimestamps.org"),
                             "https://alice.btc.calendar.opentimestamps.org")
            for bad in ("http://alice.example", "http://127.0.0.1:9511/a", "ftp://alice.example", "file:///etc/passwd",
                        "https://", "alice.example"):
                with self.subTest(uri=bad), self.assertRaises(ValueError):
                    proofs.calendar_url(bad)

    def test_http_to_loopback_needs_the_environment_variable(self):
        with unittest.mock.patch.dict(os.environ, {proofs.LOOPBACK_ENV: "1"}, clear=True):
            self.assertEqual(proofs.calendar_url("http://127.0.0.1:9511/a"), "http://127.0.0.1:9511/a")
            self.assertEqual(proofs.calendar_url("http://localhost:9511"), "http://localhost:9511")
            for bad in ("http://calendar.example/a", "http://127.0.0.1.example/a", "http://127.0.0.1:abc/a"):
                with self.subTest(uri=bad), self.assertRaises(ValueError):
                    proofs.calendar_url(bad)

    def test_a_redirect_is_not_followed(self):
        class Redirect(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                self.send_response(302)
                self.send_header("Location", "https://elsewhere.invalid/")
                self.send_header("Content-Length", "0")
                self.end_headers()

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Redirect)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        with (unittest.mock.patch.dict(os.environ, {proofs.LOOPBACK_ENV: "1"}),
              self.assertRaises(urllib.error.HTTPError) as caught):
            proofs.calendar_fetch(f"http://127.0.0.1:{server.server_port}", b"\x00")
        self.assertEqual(caught.exception.code, 302)


class StubCalendarTest(unittest.TestCase):
    def test_the_stub_calendars_salts_differ_so_the_worker_keeps_both(self):
        self.assertNotEqual(salt("/a"), salt("/b"))
        self.assertEqual(HEIGHT, 800_000)


PAGE = (b'<html><script>AKSB.prof={custid:"421524",ghostip:"2.16.131.201",ipv6:true,'
        b'clientip:"2a01:e0a:9cb:86d0:b560:b39c:2856:d62a",requestid:"21c35453"}</script><table>1</table></html>')


class SnapshotTest(DataCase):
    def print_for(self, body=PAGE, value=2.445, void=None):
        fetched = LOCK + timedelta(days=1, hours=11)
        page = raw.Raw("https://www.eia.gov/area", body, fetched)
        return Print("EIA-CA", Week(datetime(2026, 12, 7).date()), value, void, "eia-2026-12-08",
                     fetched - timedelta(hours=1), page.evidence), {page.evidence.sha256: body}

    def test_a_snapshot_holds_the_value_and_the_page_gzipped_by_its_sha256(self):
        p, bodies = self.print_for()
        self.assertTrue(proofs.snapshot(self.data, TURN, QUESTION, p, bodies))
        snap = json.loads(settlement.print_path(self.data, TURN, QUESTION).read_text())
        self.assertEqual(settlement.print_path(self.data, TURN, QUESTION).name, "EIA-CA-2026-12-07.json")
        self.assertEqual((snap["question"], snap["url"], snap["value"], snap["release"]),
                         (QUESTION, "https://www.eia.gov/area", 2.445, "eia-2026-12-08"))
        self.assertEqual(snap["fetched_at"], "2026-12-08T16:00:00Z")
        self.assertEqual(snap["fetched_sha256"], hashlib.sha256(PAGE).hexdigest())
        page = proofs.read_page(self.data, TURN, snap["sha256"])
        self.assertEqual(hashlib.sha256(page).hexdigest(), snap["sha256"])
        self.assertEqual(sorted(p.suffix for p in (self.data / "turns" / TURN / "prints").iterdir()), [".gz", ".json"])

    def test_a_snapshot_keeps_the_fetch_time_the_ledger_holds_even_finer_than_a_millisecond(self):
        """Cut to milliseconds, a page fetched 0.4 ms after the Lock would read as fetched at the Lock, and `settle` refuses
        a page fetched at or before it."""
        fetched = LOCK + timedelta(microseconds=400)
        page = raw.Raw("https://www.eia.gov/area", PAGE, fetched)
        p = Print("EIA-CA", Week(datetime(2026, 12, 7).date()), 2.445, None, "eia-2026-12-08", fetched, page.evidence)
        self.assertTrue(proofs.snapshot(self.data, TURN, QUESTION, p, {page.evidence.sha256: PAGE}))
        snap = settlement.read_snapshot(self.data, TURN, QUESTION)
        self.assertEqual(parse_instant(snap["fetched_at"]), fetched)

    def test_the_clientip_is_stripped_before_the_page_is_committed(self):
        p, bodies = self.print_for()
        proofs.snapshot(self.data, TURN, QUESTION, p, bodies)
        committed = b"".join(gzip.decompress(f.read_bytes()) for f in (self.data / "turns" / TURN / "prints").glob("*.gz"))
        self.assertNotIn(b"2a01:e0a", committed)
        self.assertIn(b'clientip:""', committed)
        self.assertIn(b"<table>1</table>", committed)
        snap = json.loads(settlement.print_path(self.data, TURN, QUESTION).read_text())
        self.assertNotEqual(snap["sha256"], snap["fetched_sha256"])
        self.assertEqual(snap["sha256"], hashlib.sha256(committed).hexdigest())
        for f in (self.data / "turns" / TURN / "prints").iterdir():
            self.assertNotIn(b"2a01:e0a", f.read_bytes())

    def test_a_page_without_a_clientip_keeps_one_sha256(self):
        p, bodies = self.print_for(b"<table>1</table>")
        proofs.snapshot(self.data, TURN, QUESTION, p, bodies)
        snap = json.loads(settlement.print_path(self.data, TURN, QUESTION).read_text())
        self.assertEqual(snap["sha256"], snap["fetched_sha256"])

    def test_a_page_whose_clientip_survives_stripping_is_refused_and_writes_nothing(self):
        p, bodies = self.print_for(b"<script>x=clientip(203.0.113.7)</script>")
        with self.assertRaisesRegex(settlement.Refused, "clientip"):
            proofs.snapshot(self.data, TURN, QUESTION, p, bodies)
        self.assertFalse((self.data / "turns" / TURN / "prints").exists())

    def test_an_escaped_clientip_in_a_json_blob_is_stripped_too(self):
        self.assertEqual(proofs.redact(b'{"s":"{\\"clientip\\":\\"203.0.113.7\\",\\"x\\":1}"}'),
                         b'{"s":"{\\"clientip\\":\\"\\",\\"x\\":1}"}')

    def test_an_html_entity_escaped_clientip_is_stripped_whatever_the_quotes_and_separator(self):
        cases = {
            b"{&quot;clientip&quot;:&quot;203.0.113.7&quot;,&quot;x&quot;:1}": b"{&quot;clientip&quot;:&quot;&quot;,&quot;x&quot;:1}",
            b"data-d=&quot;clientip&quot;:&quot;2a01:e0a:9cb:86d0:b560:b39c:2856:d62a&quot;": b"data-d=&quot;clientip&quot;:&quot;&quot;",
            b"clientip&#61;&quot;203.0.113.7&quot;": b"clientip&#61;&quot;&quot;",
            b"clientip&#x3d;&#34;203.0.113.7&#34;": b"clientip&#x3d;&#34;&#34;",
            b"clientip&quot;&#58;&quot;203.0.113.7&quot;": b"clientip&quot;&#58;&quot;&quot;",
            b"CLIENTIP&QUOT;:&quot;203.0.113.7&quot;": b"CLIENTIP&QUOT;:&quot;&quot;",
        }
        for page, expected in cases.items():
            with self.subTest(page=page):
                self.assertEqual(proofs.redact(page), expected)

    def test_a_client_ip_with_an_underscore_is_stripped_in_every_form(self):
        cases = {
            b'{"client_ip":"203.0.113.7"}': b'{"client_ip":""}',
            b"var client_ip = '203.0.113.7';": b"var client_ip = '';",
            b'{\\"client_ip\\":\\"2a01:e0a::1\\"}': b'{\\"client_ip\\":\\"\\"}',
            b"{&quot;client_ip&quot;:&quot;203.0.113.7&quot;}": b"{&quot;client_ip&quot;:&quot;&quot;}",
            b"CLIENT_IP: '203.0.113.7'": b"CLIENT_IP: ''",
        }
        for page, expected in cases.items():
            with self.subTest(page=page):
                self.assertEqual(proofs.redact(page), expected)

    def test_an_unquoted_client_ip_that_cannot_be_stripped_is_refused(self):
        for page in (b"client_ip=203.0.113.7", b"client_ip(203.0.113.7)", b"clientip&quot;:203.0.113.7"):
            with self.subTest(page=page), self.assertRaises(settlement.Refused):
                proofs.redact(page)

    def test_a_page_fetched_at_or_before_the_lock_is_not_snapshotted_and_the_question_waits(self):
        for fetched in (LOCK - timedelta(hours=1), LOCK):
            page = raw.Raw("https://www.eia.gov/area", b"<table>1</table>", fetched)
            p = Print("EIA-CA", Week(datetime(2026, 12, 7).date()), 2.445, None, "eia-2026-12-08", fetched, page.evidence)
            with self.subTest(fetched=fetched):
                self.assertFalse(proofs.check_snapshot(self.data, TURN, QUESTION, p, {page.evidence.sha256: page.body}))
                self.assertFalse(proofs.snapshot(self.data, TURN, QUESTION, p, {page.evidence.sha256: page.body}))
                self.assertFalse((self.data / "turns" / TURN / "prints").exists())

    def test_an_agencys_no_value_symbol_snapshots_as_a_void_with_its_reason(self):
        p, bodies = self.print_for(value=None, void="NA (Not Available)")
        proofs.snapshot(self.data, TURN, QUESTION, p, bodies)
        snap = json.loads(settlement.print_path(self.data, TURN, QUESTION).read_text())
        self.assertEqual((snap.get("value"), snap["void"]), (None, "NA (Not Available)"))

    def test_the_first_snapshot_is_final(self):
        p, bodies = self.print_for()
        proofs.snapshot(self.data, TURN, QUESTION, p, bodies)
        path = settlement.print_path(self.data, TURN, QUESTION)
        before = path.read_bytes()
        later, later_bodies = self.print_for(b"<table>revised</table>", value=2.5)
        self.assertFalse(proofs.snapshot(self.data, TURN, QUESTION, later, later_bodies))
        self.assertEqual(path.read_bytes(), before)

    def test_the_same_page_gzips_to_the_same_bytes(self):
        p, bodies = self.print_for()
        proofs.snapshot(self.data, TURN, QUESTION, p, bodies)
        (gz,) = (self.data / "turns" / TURN / "prints").glob("*.gz")
        first = gz.read_bytes()
        gz.unlink()
        settlement.print_path(self.data, TURN, QUESTION).unlink()
        proofs.snapshot(self.data, TURN, QUESTION, p, bodies)
        self.assertEqual(gz.read_bytes(), first)

    def test_a_print_whose_page_was_not_kept_is_refused(self):
        p, _ = self.print_for()
        with self.assertRaisesRegex(settlement.Refused, "was not kept"):
            proofs.snapshot(self.data, TURN, QUESTION, p, {})
        self.assertIsInstance(p.evidence, Evidence)


class RecorderTest(unittest.TestCase):
    def test_a_recorder_keeps_every_body_by_the_sha256_the_ledger_cites(self):
        page = raw.Raw("https://x/1", b"body", datetime(2026, 12, 8, tzinfo=UTC))
        recorder = proofs.Recorder(lambda url: page)
        self.assertIs(recorder("https://x/1"), page)
        self.assertEqual(recorder.bodies, {page.evidence.sha256: b"body"})


class StubWorker(http.server.BaseHTTPRequestHandler):
    seen: list = []

    def log_message(self, *args):
        pass

    def reply(self, status, doc):
        body = json.dumps(doc).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self):
        StubWorker.seen.append((self.command, self.path, dict(self.headers), json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
        if self.headers["Authorization"] != "Bearer secret":
            return self.reply(401, {"error": "bad_token"})
        self.reply(409, {"error": "locked", "question": QUESTION})

    def do_GET(self):
        StubWorker.seen.append((self.command, self.path, dict(self.headers), None))
        if self.path.endswith("/dump"):
            return self.reply(404, {"error": "not_found"})
        self.reply(200, {"players": []})


class ClientTest(unittest.TestCase):
    def setUp(self):
        StubWorker.seen = []
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), StubWorker)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.origin = f"http://127.0.0.1:{self.server.server_port}/"
        self.now = datetime(2026, 12, 7, 5, tzinfo=UTC)

    def test_a_sync_sends_the_operator_token_and_the_dev_clock(self):
        worker = worker_client.Worker(self.origin, "secret", self.now)
        with self.assertRaises(worker_client.WorkerError) as caught:
            worker.sync_questions([{"id": QUESTION, "turn": TURN, "lock_at": instant_ms(LOCK)}])
        self.assertEqual((caught.exception.status, caught.exception.code, caught.exception.body["question"]),
                         (409, "locked", QUESTION))
        method, path, headers, body = StubWorker.seen[0]
        self.assertEqual((method, path, headers["Authorization"], headers["X-Dev-Now"]),
                         ("PUT", "/api/ops/questions", "Bearer secret", "2026-12-07T05:00:00.000Z"))
        self.assertEqual(body, {"questions": [{"id": QUESTION, "turn": TURN, "lock_at": "2026-12-07T05:00:00.000Z"}]})

    def test_a_wrong_token_is_a_401(self):
        with self.assertRaises(worker_client.WorkerError) as caught:
            worker_client.Worker(self.origin, "wrong", self.now).sync_questions([])
        self.assertEqual((caught.exception.status, caught.exception.code), (401, "bad_token"))

    def test_a_lock_route_reads_404_as_not_there_and_sends_no_token(self):
        worker = worker_client.Worker(self.origin, "secret", None)
        self.assertIsNone(worker.lock_dump(NAME))
        self.assertNotIn("Authorization", StubWorker.seen[0][2])
        self.assertNotIn("X-Dev-Now", StubWorker.seen[0][2])

    def test_the_origin_and_token_come_from_the_environment(self):
        for env, message in (({}, "WORKER_ORIGIN is not set"), ({"WORKER_ORIGIN": self.origin}, "OPS_TOKEN is not set")):
            with unittest.mock.patch.dict("os.environ", env, clear=True), self.assertRaisesRegex(ValueError, message):
                worker_client.Worker.from_env(self.now, operator=True)
        with unittest.mock.patch.dict("os.environ", {"WORKER_ORIGIN": self.origin}, clear=True):
            worker_client.Worker.from_env(self.now, operator=False)
        with self.assertRaisesRegex(ValueError, "is not an https origin"):
            worker_client.Worker("ftp://x", "t", None)

    def test_a_moved_question_goes_under_the_lock_it_moved_to(self):
        packet = {"turn": TURN, "questions": [{"id": "B/2026-12-07", "moved_to": "2026-W51"}, {"id": "A/2026-12-07"}]}
        self.assertEqual(worker_client.questions_payload(packet), [
            {"id": "A/2026-12-07", "turn": TURN, "lock_at": "2026-12-07T05:00:00.000Z"},
            {"id": "B/2026-12-07", "turn": "2026-W51", "lock_at": "2026-12-14T05:00:00.000Z"},
        ])

    def test_http_is_accepted_only_for_a_loopback_host(self):
        for origin in ("https://worker.example", "http://127.0.0.1:8787", "http://localhost:8787/", "http://[::1]:8787"):
            with self.subTest(origin=origin):
                worker_client.Worker(origin, "t", None)
        for origin in ("http://worker.example", "http://127.0.0.1.example", "http://localhost@worker.example",
                       "ftp://127.0.0.1", "worker.example", ""):
            with self.subTest(origin=origin), self.assertRaisesRegex(ValueError, "is not an https origin"):
                worker_client.Worker(origin, "t", None)

    def test_a_redirect_is_never_followed_so_the_token_stays_with_the_worker(self):
        other = http.server.ThreadingHTTPServer(("127.0.0.1", 0), StubWorker)
        threading.Thread(target=other.serve_forever, daemon=True).start()
        self.addCleanup(other.server_close)
        self.addCleanup(other.shutdown)

        class Redirect(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{other.server_port}/steal")
                self.send_header("Content-Length", "0")
                self.end_headers()

            do_PUT = do_GET

        first = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Redirect)
        threading.Thread(target=first.serve_forever, daemon=True).start()
        self.addCleanup(first.server_close)
        self.addCleanup(first.shutdown)
        worker = worker_client.Worker(f"http://127.0.0.1:{first.server_port}", "SECRET-OPS-TOKEN", None)
        for call in (worker.players, lambda: worker.sync_questions([]), lambda: worker.lock_dump(NAME)):
            with self.assertRaisesRegex(worker_client.WorkerError, "302 redirect, not followed"):
                call()
        self.assertEqual(StubWorker.seen, [])


class ShapeServer(http.server.BaseHTTPRequestHandler):
    body = b""

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Length", str(len(self.body)))
        self.end_headers()
        self.wfile.write(self.body)

    do_PUT = do_GET


class WorkerCommandTest(DataCase):
    """`players export` and `questions sync` against a Worker that answers the wrong shape."""

    def setUp(self):
        super().setUp()
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ShapeServer)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        env = unittest.mock.patch.dict(os.environ, {"WORKER_ORIGIN": f"http://127.0.0.1:{server.server_port}", "OPS_TOKEN": "t"})
        env.start()
        self.addCleanup(env.stop)
        self.players_file = self.data / "players.json"

    def run_main(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = main(list(argv))
            except SystemExit as exc:
                code = 1 if isinstance(exc.code, str) else exc.code
                if isinstance(exc.code, str):
                    err.write(exc.code + "\n")
        return code, out.getvalue(), err.getvalue()

    def test_players_export_validates_the_shape_before_it_writes_anything(self):
        keep = b'{"players":[{"id":"kept"}]}\n'
        self.players_file.write_bytes(keep)
        for body in (b"{}", b"[]", b"null", b'{"players":"x"}', b'{"players":[3]}', b'{"players":[{"id":3}]}',
                     b'{"players":[{"id":"a","retired_at":"yesterday"}]}',
                     b'{"players":[{"id":"a","deleted_at":"2026-12-01T00:00:00"}]}', b'{"players":[{"id":"a","retired_at":5}]}',
                     b"not json"):
            with self.subTest(body=body):
                ShapeServer.body = body
                code, out, err = self.run_main("players", "export", "--data", str(self.data))
                self.assertEqual((code, out), (1, ""))
                self.assertTrue(err.startswith("players export: "), err)
                self.assertNotIn("Traceback", err)
                self.assertEqual(self.players_file.read_bytes(), keep)

    def test_players_export_with_no_players_json_yet_leaves_none_after_a_bad_answer(self):
        ShapeServer.body = b"{}"
        self.assertEqual(self.run_main("players", "export", "--data", str(self.data))[0], 1)
        self.assertFalse(self.players_file.exists())

    def test_a_well_formed_players_list_is_written(self):
        ShapeServer.body = (b'{"players":[{"id":"a","kind":"human","display_name":"Ada","owner_id":null,"operator_run":false,'
                            b'"created_at":"2026-11-01T00:00:00.000Z","retired_at":"2026-12-01T00:00:00.000Z","deleted_at":null}]}')
        code, out, _ = self.run_main("players", "export", "--data", str(self.data))
        self.assertEqual((code, out), (0, "players.json: 1 Players, written\n"))

    def test_questions_sync_validates_the_answer_shape(self):
        now = (LOCK - timedelta(days=1)).isoformat()
        for body in (b"{}", b"[]", b"null", b'{"changed":"x"}', b'{"changed":[1]}', b"not json"):
            with self.subTest(body=body):
                ShapeServer.body = body
                code, out, err = self.run_main("questions", "sync", "--data", str(self.data), "--now", now)
                self.assertEqual((code, out), (1, ""))
                self.assertTrue(err.startswith(f"questions sync {TURN}: "), err)
                self.assertNotIn("Traceback", err)
        ShapeServer.body = b'{"changed":["EIA-CA/2026-12-07"]}'
        code, out, _ = self.run_main("questions", "sync", "--data", str(self.data), "--now", now)
        self.assertEqual(code, 0)
        self.assertIn("1 Questions sent, 1 changed", out)


if __name__ == "__main__":
    unittest.main()
