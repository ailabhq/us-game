"""Lock proofs and Print evidence: `lock commit`, `lock upgrade`, the Worker client and snapshots,
per ADR 0001, #9 point 5 and #22."""

import gzip
import hashlib
import http.server
import json
import shutil
import tempfile
import threading
import unittest
import unittest.mock
from datetime import UTC, datetime, timedelta
from pathlib import Path

from game import proofs, raw, settlement, worker_client
from game.clock import lock_at
from game.model import Evidence, Print, Week
from game.turns import instant

from .stub_calendar import HEIGHT, Calendar, salt

TURN = "2026-W50"
LOCK = lock_at(TURN)
NAME = "20261207T0500Z"
QUESTION = "EIA-CA/2026-12-07"


def dump_bytes(extra: str = "") -> bytes:
    doc = {"forecasts": [], "lock_at": instant(LOCK), "questions": [QUESTION]}
    return (json.dumps(doc, separators=(",", ":")) + extra + "\n").encode()


def ots_bytes(dump: bytes, uri: str = "http://calendar.invalid/a") -> bytes:
    step = proofs.Step(0xF0, b"\x01\x02\x03", (proofs.pending(uri),))
    return proofs.proof_bytes(proofs.Proof(hashlib.sha256(dump).digest(), (step,)))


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

    def test_an_existing_dump_is_never_overwritten_or_even_fetched(self):
        original = dump_bytes()
        self.dump_file.write_bytes(original)
        changed = dump_bytes(" ")
        worker = FakeWorker(changed, ots_bytes(changed))
        self.assertEqual(self.commit(worker), [])
        self.assertEqual(worker.asked, [])
        self.assertEqual(self.dump_file.read_bytes(), original)
        with self.assertRaisesRegex(settlement.Refused, "never rewritten"):
            proofs._create(self.dump_file, changed)
        self.assertEqual(self.dump_file.read_bytes(), original)

    def test_a_lock_the_worker_has_not_stamped_waits_and_writes_nothing(self):
        for dump, ots in ((None, None), (dump_bytes(), None)):
            self.assertEqual([r.status for r in self.commit(FakeWorker(dump, ots))], ["waiting"])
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


class UpgradeTest(DataCase):
    def commit_with(self, calendar):
        dump = dump_bytes()
        self.commit(FakeWorker(dump, ots_bytes(dump, calendar.origin + "/a")))
        return dump

    def test_an_upgrade_changes_only_the_ots(self):
        with Calendar(lambda: True) as calendar:
            dump = self.commit_with(calendar)
            pending = self.ots_file.read_bytes()
            (result,) = proofs.upgrade_locks(self.data)
            self.assertEqual(result.status, "upgraded")
            commitment = hashlib.sha256(dump).digest() + b"\x01\x02\x03"
            self.assertEqual(calendar.requests, [("GET", f"/a/timestamp/{commitment.hex()}")])
        self.assertEqual(self.dump_file.read_bytes(), dump)
        upgraded = proofs.parse_proof(self.ots_file.read_bytes())
        self.assertNotEqual(self.ots_file.read_bytes(), pending)
        self.assertTrue(proofs.has_bitcoin(upgraded.timestamp))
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


class ProofFormatTest(unittest.TestCase):
    def test_a_worker_shaped_ots_round_trips_byte_for_byte(self):
        digest = hashlib.sha256(b"dump").digest()
        a = proofs.Step(0xF0, b"\xaa" * 16, (proofs.Step(0x08, b"", (proofs.pending("https://alice.example/x"),)),))
        b = proofs.Step(0xF1, b"\xbb", (proofs.pending("https://bob.example"),))
        body = proofs.proof_bytes(proofs.Proof(digest, (a, b)))
        self.assertTrue(body.startswith(proofs.MAGIC + b"\x01\x08" + digest))
        self.assertIn(bytes([proofs.FORK]), body)
        self.assertEqual(proofs.proof_bytes(proofs.parse_proof(body)), body)
        self.assertEqual([uri for uri, _ in proofs.pending_leaves((a, b), digest)],
                         ["https://alice.example/x", "https://bob.example"])

    def test_a_commitment_follows_each_operation_from_the_digest(self):
        digest = hashlib.sha256(b"x").digest()
        step = proofs.Step(0xF0, b"\x01", (proofs.Step(0x08, b"", (proofs.Step(0xF1, b"\x02", (proofs.pending("http://c"),)),)),))
        ((_, commitment),) = proofs.pending_leaves((step,), digest)
        self.assertEqual(commitment, b"\x02" + hashlib.sha256(digest + b"\x01").digest())

    def test_a_truncated_or_trailing_file_does_not_parse(self):
        body = ots_bytes(b"x")
        for bad in (body[:-1], body + b"\x00", b"", body[:20]):
            with self.assertRaises(ValueError):
                proofs.parse_proof(bad)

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
        self.assertEqual(snap["fetched_at"], "2026-12-08T16:00:00.000Z")
        self.assertEqual(snap["fetched_sha256"], hashlib.sha256(PAGE).hexdigest())
        page = proofs.read_page(self.data, TURN, snap["sha256"])
        self.assertEqual(hashlib.sha256(page).hexdigest(), snap["sha256"])
        self.assertEqual(sorted(p.suffix for p in (self.data / "turns" / TURN / "prints").iterdir()), [".gz", ".json"])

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
            worker.sync_questions([{"id": QUESTION, "turn": TURN, "lock_at": instant(LOCK)}])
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
        with self.assertRaisesRegex(ValueError, "not an http"):
            worker_client.Worker("ftp://x", "t", None)

    def test_a_moved_question_goes_under_the_lock_it_moved_to(self):
        packet = {"turn": TURN, "questions": [{"id": "B/2026-12-07", "moved_to": "2026-W51"}, {"id": "A/2026-12-07"}]}
        self.assertEqual(worker_client.questions_payload(packet), [
            {"id": "A/2026-12-07", "turn": TURN, "lock_at": "2026-12-07T05:00:00.000Z"},
            {"id": "B/2026-12-07", "turn": "2026-W51", "lock_at": "2026-12-14T05:00:00.000Z"},
        ])


if __name__ == "__main__":
    unittest.main()
