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
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime
from http.client import HTTPException
from pathlib import Path

from . import raw
from .clock import lock_at
from .model import Print
from .ots import (
    Attestation,
    Step,
    Timestamp,
    apply,
    check_proof,
    check_timestamp,
    has_bitcoin,
    parse_proof,
    parse_timestamp,
    proof_bytes,
)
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

MAX_REPLY = 1 << 16
CALENDAR_TIMEOUT = 30
LOOPBACK_ENV = "GAME_ALLOW_LOOPBACK_CALENDARS"

Fetch = Callable[[str, bytes], "Timestamp | None"]


def upgrade(ts: Timestamp, message: bytes, fetch: Fetch, failures: list[str]) -> Timestamp:
    """Replaces each pending attestation whose calendar now holds a Bitcoin attestation for its
    commitment by the calendar's timestamp. Every other attestation stays. Each pending
    attestation is asked on its own: an answer that cannot be read, a calendar that cannot be
    reached and an operation past the size limits add a line to `failures`, and the rest go on."""
    out: list[Attestation | Step] = []
    for item in ts:
        if isinstance(item, Attestation):
            found = _answer(item, message, fetch, failures)
            out.extend((item,) if found is None else found)
            continue
        try:
            below = apply(item.op, item.argument, message)
        except ValueError as exc:
            failures.append(f"an operation of the proof: {exc}")
            out.append(item)
            continue
        out.append(replace(item, then=upgrade(item.then, below, fetch, failures)))
    return tuple(out)


def _answer(item: Attestation, message: bytes, fetch: Fetch, failures: list[str]) -> Timestamp | None:
    """The calendar's timestamp for a pending attestation, when it holds a well-formed Bitcoin one."""
    uri = None
    try:
        uri = item.pending_uri
        if uri is None:
            return None
        found = fetch(uri, message)
        if found is None or not has_bitcoin(found):
            return None
        check_timestamp(found, message)
    except (OSError, HTTPException, ValueError) as exc:
        failures.append(f"{uri or 'a pending attestation'}: {type(exc).__name__}: {exc}")
        return None
    return found


def calendar_url(uri: str) -> str:
    """A calendar a `.ots` names is contacted over https only. Plain http is allowed to a loopback
    host when GAME_ALLOW_LOOPBACK_CALENDARS=1, which is how a lane reaches the stub calendar."""
    parts = urllib.parse.urlsplit(uri)
    loopback = parts.scheme == "http" and parts.hostname in raw.LOOPBACK_HOSTS and os.environ.get(LOOPBACK_ENV) == "1"
    if not (parts.scheme == "https" or loopback) or not parts.hostname:
        raise ValueError(f"calendar {uri!r} is not an https URL" + ("" if os.environ.get(LOOPBACK_ENV) else
                         f"; a loopback http calendar needs {LOOPBACK_ENV}=1"))
    _ = parts.port
    return uri


def calendar_fetch(uri: str, commitment: bytes) -> Timestamp | None:
    """GET <calendar>/timestamp/<commitment>. A calendar answers 404 until Bitcoin confirms it."""
    request = urllib.request.Request(
        f"{calendar_url(uri)}/timestamp/{commitment.hex()}",
        headers={"Accept": "application/vnd.opentimestamps.v1", "User-Agent": raw.user_agent()},
    )
    try:
        with raw.NO_REDIRECT.open(request, timeout=CALENDAR_TIMEOUT) as response:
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


def passed_locks(data: Path, now: datetime) -> list[str]:
    """The Turns whose Lock passed and that own a Question."""
    owner = set(owners(packets(data)).values())
    return [t for t in sorted(owner) if lock_at(t) <= now]


def commit_locks(data: Path, worker, now: datetime) -> list[LockResult]:
    """Brings every passed Lock to a committed dump and `.ots` that match. A Lock holding both is
    checked on disk and never fetched. A Lock holding one gets the other from the Worker, checked
    against the one it holds, so a crash between the two writes is repaired by the next run. A Lock
    the Worker has not stamped yet is waiting. A pair that does not match, on disk or served, is
    refused and nothing is written or replaced. Reports only what it did or refused."""
    results = []
    for turn in passed_locks(data, now):
        try:
            result = _commit(data, worker, turn)
        except OSError as exc:
            result = LockResult(turn, lock_name(turn), "failed", f"{type(exc).__name__}: {exc}")
        if result is not None:
            results.append(result)
    return results


def _commit(data: Path, worker, turn: str) -> LockResult | None:
    name = lock_name(turn)
    dump_file, ots_file = dump_path(data, turn), ots_path(data, turn)
    have_dump, have_ots = dump_file.exists(), ots_file.exists()
    try:
        if have_dump and have_ots:
            check_pair(turn, dump_file.read_bytes(), ots_file.read_bytes())
            return None
        dump = dump_file.read_bytes() if have_dump else worker.lock_dump(name)
        ots = ots_file.read_bytes() if have_ots else (worker.lock_ots(name) if dump is not None else None)
        if dump is None or ots is None:
            missing = "dump" if dump is None else ".ots"
            return LockResult(turn, name, "waiting", f"the Worker serves no {missing} for it yet")
        check_pair(turn, dump, ots)
        if not have_ots:
            _create(ots_file, ots)
        if not have_dump:
            _create(dump_file, dump)
    except Refused as exc:
        return LockResult(turn, name, "refused", str(exc))
    sha = f"sha256 {hashlib.sha256(dump).hexdigest()}"
    if have_dump or have_ots:
        return LockResult(turn, name, "repaired", f"wrote the missing {'.ots' if have_dump else 'dump'}, {sha}")
    return LockResult(turn, name, "committed", sha)


def check_pair(turn: str, dump: bytes, ots: bytes) -> None:
    """Refuses a dump that is not the dump of `turn`'s Lock, an `.ots` that does not parse or runs
    past the reference client's size limits, and a dump whose sha256 is not the `.ots` digest."""
    try:
        doc = json.loads(dump)
    except json.JSONDecodeError as exc:
        raise Refused(f"the dump of {turn} is not JSON: {exc}") from exc
    if not isinstance(doc, dict) or doc.get("lock_at") != instant(lock_at(turn)):
        raise Refused(f"the dump is not the dump of {turn}'s Lock {instant(lock_at(turn))}")
    try:
        proof = parse_proof(ots)
        check_timestamp(proof.timestamp, proof.digest)
    except ValueError as exc:
        raise Refused(f"the .ots of {turn} is not a valid proof: {exc}") from exc
    digest = hashlib.sha256(dump).digest()
    if digest != proof.digest:
        raise Refused(f"the dump's sha256 {digest.hex()} differs from the digest {proof.digest.hex()} "
                      f"inside its .ots, so neither is written or replaced")


def _create(path: Path, body: bytes) -> None:
    """Writes a file that does not exist: the bytes go to a temporary file in the same folder,
    which is linked to `path` only when they are all on disk. A crash or a full disk leaves no
    truncated file at `path`, and a file already there is never replaced (ADR 0001)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    try:
        with tmp.open("wb") as f:
            f.write(body)
            f.flush()
            os.fsync(f.fileno())
        os.link(tmp, path)
    except FileExistsError as exc:
        raise Refused(f"{path} exists; a committed file is never rewritten") from exc
    finally:
        tmp.unlink(missing_ok=True)


def upgrade_locks(data: Path, fetch: Fetch = calendar_fetch) -> list[LockResult]:
    """Asks the calendars of every `.ots` without a Bitcoin attestation. Writes only the `.ots`,
    and only a proof that reads back and whose Bitcoin attestations are well formed. A calendar that
    fails costs its own pending attestation and nothing else: every answer that succeeded is kept
    and each failure is a `failed` result."""
    results = []
    for path in sorted((data / "turns").glob("*/dump-*.json.ots")):
        turn = path.parent.name
        name = path.name.removeprefix("dump-").removesuffix(".json.ots")
        failures: list[str] = []
        try:
            proof = parse_proof(path.read_bytes())
            dump = path.with_name(path.name.removesuffix(".ots"))
            if dump.exists() and hashlib.sha256(dump.read_bytes()).digest() != proof.digest:
                raise Refused(f"{path.name} stamps another digest than {dump.name} holds")
            if has_bitcoin(proof.timestamp):
                results.append(LockResult(turn, name, "attested", "already holds a Bitcoin attestation"))
                continue
            upgraded = replace(proof, timestamp=upgrade(proof.timestamp, proof.digest, fetch, failures))
            if upgraded != proof:
                check_proof(upgraded)
                write_bytes(path, proof_bytes(upgraded))
        except (Refused, ValueError, OSError) as exc:
            results.append(LockResult(turn, name, "failed", f"{type(exc).__name__}: {exc}"))
            continue
        if upgraded != proof:
            results.append(LockResult(turn, name, "upgraded", "the .ots now holds a Bitcoin attestation"))
        elif not failures:
            results.append(LockResult(turn, name, "pending", "no calendar has a Bitcoin attestation yet"))
        results.extend(LockResult(turn, name, "failed", failure) for failure in failures)
    return results


QUOTE = rb"""(?:\\?["']|&quot;|&apos;|&#0*(?:34|39);|&#x0*(?:22|27);)"""
SEPARATOR = rb"""(?:[:=]|&#0*(?:58|61);|&#x0*(?:3a|3d);)"""
CLIENT_IP = re.compile(
    rb"(client_?ip" + QUOTE + rb"?\s*" + SEPARATOR + rb"\s*" + QUOTE + rb")[^\"'\\&]*(" + QUOTE + rb")", re.IGNORECASE
)
CLIENT_IP_LEFT = re.compile(
    rb"client_?ip(?:[^\w&]|&#?\w+;){0,8}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:]*:[0-9a-f:]*)", re.IGNORECASE
)


def redact(body: bytes) -> bytes:
    """Empties every `clientip` or `client_ip` value, EIA's CDN script that names the requester, as
    a script variable, a JSON member, escaped JSON or an HTML-entity-escaped attribute. Refuses a
    page that still carries something shaped like one."""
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


def check_snapshot(data: Path, turn: str, question: str, p: Print, bodies: dict[str, bytes]) -> bool:
    """Whether `snapshot` would write this Print, raising Refused for a page it cannot commit. A
    Question with a snapshot keeps it, and a page fetched at or before the Lock is no Print for the
    Question: `settle` would refuse it for good, so it is not written and the Question waits."""
    if print_path(data, turn, question).exists():
        return False
    if p.evidence is None or p.evidence.sha256 not in bodies:
        raise Refused(f"{question}: the page behind its Print was not kept")
    if p.evidence.fetched_at <= lock_at(turn):
        return False
    redact(bodies[p.evidence.sha256])
    return True


def snapshot(data: Path, turn: str, question: str, p: Print, bodies: dict[str, bytes]) -> bool:
    """Writes the Print's snapshot and its page. A Question that has a snapshot keeps it: the
    first Print is final, and an agency correction goes in errata.json. Returns whether it wrote."""
    if not check_snapshot(data, turn, question, p, bodies):
        return False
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
    write_json(print_path(data, turn, question), doc)
    return True


def read_page(data: Path, turn: str, sha: str) -> bytes:
    """The committed page a snapshot's `sha256` names, checked against its name."""
    body = gzip.decompress((turn_dir(data, turn) / "prints" / f"{sha}.gz").read_bytes())
    if hashlib.sha256(body).hexdigest() != sha:
        raise Refused(f"turns/{turn}/prints/{sha}.gz does not hash to its name")
    return body

