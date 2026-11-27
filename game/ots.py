"""The OpenTimestamps `.ots` format, as far as Lock proofs need it: parse a proof, write it back
byte for byte, follow its operations from the digest to each attestation, and refuse what the
reference client (python-opentimestamps) would refuse.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterator
from dataclasses import dataclass

MAGIC = b"\x00OpenTimestamps\x00\x00Proof\x00\xbf\x89\xe2\xe8\x84\xe8\x92\x94"
FILE_VERSION = 1
SHA256_OP = 0x08
HEXLIFY_OP = 0xF3
DIGEST_LENGTH = 32
FORK = 0xFF
ATTESTATION = 0x00
PENDING_TAG = bytes.fromhex("83dfe30d2ef90c8e")
BITCOIN_TAG = bytes.fromhex("0588960d73d71901")
BINARY_OPS = {0xF0, 0xF1}
UNARY_OPS = {0x02, 0x03, 0x08, 0x67, 0xF2, 0xF3}
MAX_ARGUMENT = 4096
MAX_PAYLOAD = 8192
MAX_URI = 1000
MAX_DEPTH = 256
MAX_RESULT = 4096
MAX_HEXLIFY_MESSAGE = MAX_RESULT // 2


class Reader:
    def __init__(self, body: bytes) -> None:
        self.body, self.at = body, 0

    @property
    def done(self) -> bool:
        return self.at == len(self.body)

    def take(self, n: int) -> bytes:
        if self.at + n > len(self.body):
            raise ValueError("truncated timestamp")
        self.at += n
        return self.body[self.at - n:self.at]

    def varuint(self) -> int:
        value = 0
        for i in range(9):
            byte = self.take(1)[0]
            value += (byte & 0x7F) << (7 * i)
            if byte < 0x80:
                return value
        raise ValueError("varuint too long")

    def varbytes(self, longest: int, shortest: int = 0) -> bytes:
        n = self.varuint()
        if not shortest <= n <= longest:
            raise ValueError(f"varbytes of {n} bytes")
        return self.take(n)


@dataclass(frozen=True)
class Attestation:
    tag: bytes
    payload: bytes

    @property
    def pending_uri(self) -> str | None:
        if self.tag != PENDING_TAG:
            return None
        reader = Reader(self.payload)
        uri = reader.varbytes(MAX_URI)
        if not reader.done or not re.fullmatch(rb"[A-Za-z0-9._/:-]*", uri):
            raise ValueError("bad pending attestation URI")
        return uri.decode("ascii")

    def check(self) -> None:
        """A Bitcoin attestation holds exactly a block height, and a pending one a URI."""
        if self.tag == BITCOIN_TAG:
            reader = Reader(self.payload)
            reader.varuint()
            if not reader.done:
                raise ValueError("a Bitcoin attestation holds more than a block height")
        else:
            _ = self.pending_uri


@dataclass(frozen=True)
class Step:
    op: int
    argument: bytes
    then: tuple


Timestamp = tuple[Attestation | Step, ...]


@dataclass(frozen=True)
class Proof:
    digest: bytes
    timestamp: Timestamp


def _read_timestamp(reader: Reader, depth: int) -> Timestamp:
    if depth >= MAX_DEPTH:
        raise ValueError("timestamp too deep")
    items = []
    while True:
        fork = reader.body[reader.at:reader.at + 1] == bytes([FORK])
        if fork:
            reader.take(1)
        items.append(_read_item(reader, depth))
        if not fork:
            return tuple(items)


def _read_item(reader: Reader, depth: int) -> Attestation | Step:
    tag = reader.take(1)[0]
    if tag == ATTESTATION:
        return Attestation(reader.take(8), reader.varbytes(MAX_PAYLOAD))
    if tag in BINARY_OPS:
        argument = reader.varbytes(MAX_ARGUMENT, 1)
    elif tag in UNARY_OPS:
        argument = b""
    else:
        raise ValueError(f"unknown tag {tag}")
    return Step(tag, argument, _read_timestamp(reader, depth + 1))


def parse_timestamp(body: bytes) -> Timestamp:
    reader = Reader(body)
    ts = _read_timestamp(reader, 0)
    if not reader.done:
        raise ValueError("trailing bytes after timestamp")
    return ts


def parse_proof(body: bytes) -> Proof:
    reader = Reader(body)
    if reader.take(len(MAGIC)) != MAGIC:
        raise ValueError("not an OpenTimestamps file")
    if reader.take(1)[0] != FILE_VERSION:
        raise ValueError("unknown OpenTimestamps file version")
    if reader.take(1)[0] != SHA256_OP:
        raise ValueError("the file stamps a digest that is not a sha256")
    digest = reader.take(DIGEST_LENGTH)
    ts = _read_timestamp(reader, 0)
    if not reader.done:
        raise ValueError("trailing bytes after timestamp")
    return Proof(digest, ts)


def _varuint(n: int) -> bytes:
    out = bytearray()
    while n >= 0x80:
        out.append(n & 0x7F | 0x80)
        n >>= 7
    out.append(n)
    return bytes(out)


def timestamp_bytes(ts: Timestamp) -> bytes:
    out = bytearray()
    for i, item in enumerate(ts):
        if i < len(ts) - 1:
            out.append(FORK)
        if isinstance(item, Attestation):
            out += bytes([ATTESTATION]) + item.tag + _varuint(len(item.payload)) + item.payload
        else:
            out.append(item.op)
            if item.op in BINARY_OPS:
                out += _varuint(len(item.argument)) + item.argument
            out += timestamp_bytes(item.then)
    return bytes(out)


def proof_bytes(proof: Proof) -> bytes:
    return MAGIC + bytes([FILE_VERSION, SHA256_OP]) + proof.digest + timestamp_bytes(proof.timestamp)


def pending(uri: str) -> Attestation:
    body = uri.encode("ascii")
    return Attestation(PENDING_TAG, _varuint(len(body)) + body)


def bitcoin(height: int) -> Attestation:
    return Attestation(BITCOIN_TAG, _varuint(height))


def apply(op: int, argument: bytes, message: bytes) -> bytes:
    """One operation of a proof, with the size limits python-opentimestamps enforces, so that a
    chain of hexlify steps cannot double a message past memory."""
    limit = MAX_HEXLIFY_MESSAGE if op == HEXLIFY_OP else MAX_RESULT
    if len(message) > limit:
        raise ValueError(f"Message too long; {len(message)} > {limit}")
    result = _compute(op, argument, message)
    if len(result) > MAX_RESULT:
        raise ValueError(f"Result too long; {len(result)} > {MAX_RESULT}")
    return result


def _compute(op: int, argument: bytes, message: bytes) -> bytes:
    match op:
        case 0x08:
            return hashlib.sha256(message).digest()
        case 0x02:
            return hashlib.sha1(message).digest()
        case 0x03:
            try:
                return hashlib.new("ripemd160", message).digest()
            except ValueError as exc:
                raise ValueError("this Python's OpenSSL has no ripemd160") from exc
        case 0xF0:
            return message + argument
        case 0xF1:
            return argument + message
        case 0xF2:
            return message[::-1]
        case 0xF3:
            return message.hex().encode("ascii")
    raise ValueError(f"cannot compute operation {op:#x}")


def has_bitcoin(ts: Timestamp) -> bool:
    return any(
        item.tag == BITCOIN_TAG if isinstance(item, Attestation) else has_bitcoin(item.then) for item in ts
    )


def pending_leaves(ts: Timestamp, message: bytes) -> Iterator[tuple[str, bytes]]:
    for item in ts:
        if isinstance(item, Attestation):
            if (uri := item.pending_uri) is not None:
                yield uri, message
        else:
            yield from pending_leaves(item.then, apply(item.op, item.argument, message))


def check_timestamp(ts: Timestamp, message: bytes) -> None:
    """Follows every operation from `message` within the size limits, and requires each Bitcoin
    attestation to hold exactly a block height. Raises ValueError otherwise."""
    for item in ts:
        if isinstance(item, Attestation):
            item.check()
        else:
            check_timestamp(item.then, apply(item.op, item.argument, message))


def check_proof(proof: Proof) -> None:
    """A proof is fit to write when it survives its own serialization and `check_timestamp`."""
    check_timestamp(proof.timestamp, proof.digest)
    if parse_proof(proof_bytes(proof)) != proof:
        raise ValueError("the proof does not read back as the proof that was written")
