"""Lock proofs and Print evidence, per ADR 0001, #9 and #22.

`lock commit` copies each passed Lock's dump and `.ots` from the Worker into
turns/<turn>/dump-<lock>.json and its `.ots`, once the dump's sha256 equals the digest inside the
`.ots`. A committed dump is never rewritten. `lock upgrade` asks each calendar a pending
timestamp names for its Bitcoin attestation and replaces only the `.ots`.

`snapshot` writes a Print's evidence: turns/<turn>/prints/<question>.json and the page it came
from, gzipped under turns/<turn>/prints/<sha256>.gz. EIA's CDN injects the requesting machine's IP
into its pages as `clientip`, so a page is stripped of it before it is committed, and the sha256
that names the file is the sha256 of the stripped bytes. The snapshot also holds `fetched_sha256`,
the one the ledger's evidence cites.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import re
import urllib.error
import urllib.request
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path

from . import raw
from .clock import lock_at
from .model import Print
from .settlement import (
    Refused,
    dump_path,
    lock_name,
    ots_path,
    owners,
    packets,
    print_path,
    turn_dir,
    write_bytes,
    write_json,
)
from .turns import instant

MAGIC = b"\x00OpenTimestamps\x00\x00Proof\x00\xbf\x89\xe2\xe8\x84\xe8\x92\x94"
FILE_VERSION = 1
SHA256_OP = 0x08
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
MAX_REPLY = 1 << 16
CALENDAR_TIMEOUT = 30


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


Fetch = Callable[[str, bytes], "Timestamp | None"]


def upgrade(ts: Timestamp, message: bytes, fetch: Fetch) -> Timestamp:
    """Replaces each pending attestation whose calendar now holds a Bitcoin attestation for its
    commitment by the calendar's timestamp. Every other attestation stays."""
    out: list[Attestation | Step] = []
    for item in ts:
        if isinstance(item, Attestation):
            uri = item.pending_uri
            found = fetch(uri, message) if uri is not None else None
            if found is not None and has_bitcoin(found):
                out.extend(found)
            else:
                out.append(item)
        else:
            out.append(replace(item, then=upgrade(item.then, apply(item.op, item.argument, message), fetch)))
    return tuple(out)


def calendar_fetch(uri: str, commitment: bytes) -> Timestamp | None:
    """GET <calendar>/timestamp/<commitment>. A calendar answers 404 until Bitcoin confirms it."""
    if not uri.startswith(("http://", "https://")):
        raise ValueError(f"calendar {uri!r} is not an http(s) URL")
    request = urllib.request.Request(
        f"{uri}/timestamp/{commitment.hex()}",
        headers={"Accept": "application/vnd.opentimestamps.v1", "User-Agent": raw.user_agent()},
    )
    try:
        with urllib.request.urlopen(request, timeout=CALENDAR_TIMEOUT) as response:
            body = response.read(MAX_REPLY + 1)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise
    if len(body) > MAX_REPLY:
        raise ValueError(f"{uri} answered more than {MAX_REPLY} bytes")
    return parse_timestamp(body)


@dataclass(frozen=True)
class LockResult:
    turn: str
    lock: str
    status: str
    detail: str = ""


def locks_to_commit(data: Path, now: datetime) -> list[str]:
    """The Turns whose Lock passed, that own a Question and hold no committed dump."""
    held = packets(data)
    owner = set(owners(held).values())
    return [t for t in sorted(owner) if lock_at(t) <= now and not dump_path(data, t).exists()]


def commit_locks(data: Path, worker, now: datetime) -> list[LockResult]:
    """Fetches and writes the dump and `.ots` of every passed Lock with no committed dump. A Lock
    the Worker has not stamped yet is waiting. A dump whose sha256 differs from the digest in its
    `.ots` is refused and nothing is written for it. The `.ots` lands first and the dump last, so
    a crash leaves a Lock with no dump, which the next run commits."""
    results = []
    for turn in locks_to_commit(data, now):
        name = lock_name(turn)
        dump = worker.lock_dump(name)
        ots = worker.lock_ots(name) if dump is not None else None
        if dump is None or ots is None:
            missing = "dump" if dump is None else ".ots"
            results.append(LockResult(turn, name, "waiting", f"the Worker serves no {missing} for it yet"))
            continue
        try:
            check_pair(turn, dump, ots)
        except (Refused, ValueError) as exc:
            results.append(LockResult(turn, name, "refused", str(exc)))
            continue
        write_bytes(ots_path(data, turn), ots)
        _create(dump_path(data, turn), dump)
        results.append(LockResult(turn, name, "committed", f"sha256 {hashlib.sha256(dump).hexdigest()}"))
    return results


def check_pair(turn: str, dump: bytes, ots: bytes) -> None:
    try:
        doc = json.loads(dump)
    except json.JSONDecodeError as exc:
        raise Refused(f"the dump of {turn} is not JSON: {exc}") from exc
    if not isinstance(doc, dict) or doc.get("lock_at") != instant(lock_at(turn)):
        raise Refused(f"the served dump is not the dump of {turn}'s Lock {instant(lock_at(turn))}")
    try:
        proof = parse_proof(ots)
    except ValueError as exc:
        raise Refused(f"the served .ots of {turn} does not parse: {exc}") from exc
    digest = hashlib.sha256(dump).digest()
    if digest != proof.digest:
        raise Refused(f"the served dump's sha256 {digest.hex()} differs from the digest {proof.digest.hex()} "
                      f"inside its .ots, so neither is written")


def _create(path: Path, body: bytes) -> None:
    """Writes a dump that does not exist. ADR 0001: a dump is never rewritten."""
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with path.open("xb") as f:
            f.write(body)
    except FileExistsError as exc:
        raise Refused(f"{path} exists; a committed dump is never rewritten") from exc


def upgrade_locks(data: Path, fetch: Fetch = calendar_fetch) -> list[LockResult]:
    """Asks the calendars of every `.ots` without a Bitcoin attestation. Writes only the `.ots`."""
    results = []
    for path in sorted((data / "turns").glob("*/dump-*.json.ots")):
        turn = path.parent.name
        name = path.name.removeprefix("dump-").removesuffix(".json.ots")
        try:
            proof = parse_proof(path.read_bytes())
            dump = path.with_name(path.name.removesuffix(".ots"))
            if dump.exists() and hashlib.sha256(dump.read_bytes()).digest() != proof.digest:
                raise Refused(f"{path.name} stamps another digest than {dump.name} holds")
            if has_bitcoin(proof.timestamp):
                results.append(LockResult(turn, name, "attested", "already holds a Bitcoin attestation"))
                continue
            upgraded = replace(proof, timestamp=upgrade(proof.timestamp, proof.digest, fetch))
        except (Refused, ValueError, OSError) as exc:
            results.append(LockResult(turn, name, "failed", f"{type(exc).__name__}: {exc}"))
            continue
        if upgraded == proof:
            results.append(LockResult(turn, name, "pending", "no calendar has a Bitcoin attestation yet"))
        else:
            write_bytes(path, proof_bytes(upgraded))
            results.append(LockResult(turn, name, "upgraded", "the .ots now holds a Bitcoin attestation"))
    return results


CLIENT_IP = re.compile(rb"""(clientip\\?["']?\s*[:=]\s*\\?["'])[^"'\\]*(\\?["'])""", re.IGNORECASE)
CLIENT_IP_LEFT = re.compile(
    rb"clientip\W{0,8}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:]*:[0-9a-f:]*)", re.IGNORECASE
)


def redact(body: bytes) -> bytes:
    """Empties every `clientip` value, EIA's CDN script that names the requester. Refuses a page
    that still carries something shaped like one."""
    out = CLIENT_IP.sub(rb"\1\2", body)
    if CLIENT_IP_LEFT.search(out):
        raise Refused("a page still carries a clientip after stripping it; it is not committed")
    return out


class Recorder:
    """A page getter that remembers every body it returns, by the sha256 the ledger cites."""

    def __init__(self, get: raw.Get) -> None:
        self.get = get
        self.bodies: dict[str, bytes] = {}

    def __call__(self, url: str) -> raw.Raw:
        page = self.get(url)
        self.bodies[page.evidence.sha256] = page.body
        return page


def snapshot(data: Path, turn: str, question: str, p: Print, bodies: dict[str, bytes]) -> bool:
    """Writes the Print's snapshot and its page. A Question that has a snapshot keeps it: the
    first Print is final, and an agency correction goes in errata.json. Returns whether it wrote."""
    path = print_path(data, turn, question)
    if path.exists():
        return False
    if p.evidence is None or p.evidence.sha256 not in bodies:
        raise Refused(f"{question}: the page behind its Print was not kept")
    stored = redact(bodies[p.evidence.sha256])
    sha = hashlib.sha256(stored).hexdigest()
    write_bytes(turn_dir(data, turn) / "prints" / f"{sha}.gz", gzip.compress(stored, 9, mtime=0))
    doc = {
        "question": question,
        "release": p.release_id,
        "url": p.evidence.url,
        "fetched_at": instant(p.evidence.fetched_at),
        "sha256": sha,
        "fetched_sha256": p.evidence.sha256,
    }
    doc |= {"value": p.value} if p.value is not None else {"void": p.void}
    write_json(path, doc)
    return True


def read_page(data: Path, turn: str, sha: str) -> bytes:
    """The committed page a snapshot's `sha256` names, checked against its name."""
    body = gzip.decompress((turn_dir(data, turn) / "prints" / f"{sha}.gz").read_bytes())
    if hashlib.sha256(body).hexdigest() != sha:
        raise Refused(f"turns/{turn}/prints/{sha}.gz does not hash to its name")
    return body

