"""The `.ots` format: parse, write back byte for byte, follow operations within the reference
client's size limits."""

import hashlib
import unittest

from game import ots


def stamp(dump: bytes, uri: str = "https://calendar.example/a") -> bytes:
    step = ots.Step(0xF0, b"\x01\x02\x03", (ots.pending(uri),))
    return ots.proof_bytes(ots.Proof(hashlib.sha256(dump).digest(), (step,)))


class ProofFormatTest(unittest.TestCase):
    def test_a_worker_shaped_ots_round_trips_byte_for_byte(self):
        digest = hashlib.sha256(b"dump").digest()
        a = ots.Step(0xF0, b"\xaa" * 16, (ots.Step(0x08, b"", (ots.pending("https://alice.example/x"),)),))
        b = ots.Step(0xF1, b"\xbb", (ots.pending("https://bob.example"),))
        body = ots.proof_bytes(ots.Proof(digest, (a, b)))
        self.assertTrue(body.startswith(ots.MAGIC + b"\x01\x08" + digest))
        self.assertIn(bytes([ots.FORK]), body)
        self.assertEqual(ots.proof_bytes(ots.parse_proof(body)), body)
        self.assertEqual([uri for uri, _ in ots.pending_leaves((a, b), digest)],
                         ["https://alice.example/x", "https://bob.example"])

    def test_a_commitment_follows_each_operation_from_the_digest(self):
        digest = hashlib.sha256(b"x").digest()
        step = ots.Step(0xF0, b"\x01", (ots.Step(0x08, b"", (ots.Step(0xF1, b"\x02", (ots.pending("http://c"),)),)),))
        ((_, commitment),) = ots.pending_leaves((step,), digest)
        self.assertEqual(commitment, b"\x02" + hashlib.sha256(digest + b"\x01").digest())

    def test_a_truncated_or_trailing_file_does_not_parse(self):
        body = stamp(b"x")
        for bad in (body[:-1], body + b"\x00", b"", body[:20]):
            with self.assertRaises(ValueError):
                ots.parse_proof(bad)


class SizeLimitTest(unittest.TestCase):
    def test_hexlify_refuses_a_message_past_2048_bytes_as_the_reference_client_does(self):
        self.assertEqual(len(ots.apply(ots.HEXLIFY_OP, b"", b"x" * 2048)), 4096)
        with self.assertRaisesRegex(ValueError, "Message too long; 4096 > 2048"):
            ots.apply(ots.HEXLIFY_OP, b"", b"x" * 4096)

    def test_an_operation_refuses_a_result_past_4096_bytes(self):
        with self.assertRaisesRegex(ValueError, "Result too long; 4097 > 4096"):
            ots.apply(0xF0, b"y" * 2, b"x" * 4095)
        with self.assertRaisesRegex(ValueError, "Message too long; 4097 > 4096"):
            ots.apply(0xF2, b"", b"x" * 4097)

    def test_an_operation_that_is_not_computable_is_refused_not_read_as_hexlify(self):
        with self.assertRaisesRegex(ValueError, "cannot compute operation 0x67"):
            ots.apply(0x67, b"", b"x")


class CheckProofTest(unittest.TestCase):
    digest = hashlib.sha256(b"dump").digest()

    def proof(self, *leaves: ots.Attestation) -> ots.Proof:
        return ots.Proof(self.digest, (ots.Step(0xF0, b"\x01", leaves),))

    def test_a_bitcoin_attestation_holds_exactly_a_block_height(self):
        ots.check_proof(self.proof(ots.bitcoin(800_000)))
        for payload in (b"", b"\x01\x02", b"\x80"):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                ots.check_proof(self.proof(ots.Attestation(ots.BITCOIN_TAG, payload)))

    def test_a_proof_that_does_not_read_back_as_written_is_refused(self):
        deep: tuple = (ots.bitcoin(1),)
        for _ in range(ots.MAX_DEPTH):
            deep = (ots.Step(0x08, b"", deep),)
        with self.assertRaises(ValueError):
            ots.check_proof(ots.Proof(self.digest, deep))


if __name__ == "__main__":
    unittest.main()
