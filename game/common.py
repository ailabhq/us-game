"""What every game module needs and none owns: JSON files read and written whole, and ISO 8601 instants.

This module imports nothing else from `game`, so any module can import it without a cycle.
"""

from __future__ import annotations

import json
import os
from datetime import UTC, datetime
from pathlib import Path


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"{path}: not JSON: {exc}") from exc


def write_bytes(path: Path, body: bytes) -> bool:
    """Writes `body` through a sibling `.tmp` and `os.replace`, so a crash leaves the old file or the new one, never half
    of either. Writes only when the bytes changed. Returns whether it wrote."""
    if path.exists() and path.read_bytes() == body:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    try:
        tmp.write_bytes(body)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return True


def write_text(path: Path, text: str) -> bool:
    return write_bytes(path, text.encode("utf-8"))


def write_json(path: Path, doc) -> bool:
    """Compact, because the browser and every Agent download these files."""
    return write_text(path, json.dumps(doc, separators=(",", ":"), ensure_ascii=False) + "\n")


def write_new(path: Path, body: bytes) -> None:
    """Writes a file that does not exist: the bytes go to a sibling `.tmp` and are fsynced, then linked to `path`, so a
    crash or a full disk leaves no truncated file at `path` and a file already there is never replaced (ADR 0001).
    Raises FileExistsError when `path` exists."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    try:
        with tmp.open("wb") as f:
            f.write(body)
            f.flush()
            os.fsync(f.fileno())
        os.link(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def parse_instant(text, where: str | None = None) -> datetime:
    """An ISO 8601 instant, which must carry a time zone: a bare local time would mean a different instant on each
    machine. `where` names the file or field, and prefixes the error. Raises ValueError, also for text that is not text."""
    at = f"{where}: " if where else ""
    try:
        t = datetime.fromisoformat(text)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{at}{text!r} is not an ISO instant") from exc
    if t.tzinfo is None:
        raise ValueError(f"{at}{text!r} needs a time zone, such as 2026-12-07T05:00Z")
    return t


def instant_ms(t: datetime) -> str:
    """UTC with milliseconds, always `YYYY-MM-DDTHH:MM:SS.mmmZ`. For what the Worker or the browser reads: the Worker
    compares these as text, so every one has this width, and JavaScript keeps no finer time."""
    t = t.astimezone(UTC)
    return f"{t:%Y-%m-%dT%H:%M:%S}.{t.microsecond // 1000:03d}Z"


def instant_exact(t: datetime) -> str:
    """UTC with the fraction only when there is one, never rounded. For what Python reads back as the instant it
    recorded: the ledger, a saved page's meta and a Print's snapshot. The ledger holds some of its times to the microsecond."""
    return t.astimezone(UTC).isoformat().replace("+00:00", "Z")
