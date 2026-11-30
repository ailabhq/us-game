"""players.json, the Worker's export from `players export`: the one reader, which checks the whole shape.

Settle reads when a Player stopped being active, the League reads who they are, feeds read their names, and
`players export` checks the Worker's answer before it writes the file. Each takes what it needs from a Row.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from .common import parse_instant, read_json, write_json

FILE = "players.json"
KINDS = ("human", "agent")
ID = re.compile(r"[0-9A-Za-z_-]{1,64}")


@dataclass(frozen=True)
class Row:
    id: str
    name: str
    kind: str
    owner_id: str | None
    operator_run: bool
    retired_at: datetime | None
    deleted_at: datetime | None


def parse(doc, where: str) -> dict[str, Row]:
    """The Players of an export, by id. `where` names the file or the Worker's answer, and prefixes every error."""
    if not isinstance(doc, dict) or not isinstance(doc.get("players"), list):
        raise ValueError(f'{where}: expected {{"players": [...]}}')
    rows: dict[str, Row] = {}
    for d in doc["players"]:
        if not isinstance(d, dict) or not isinstance(d.get("id"), str) or not ID.fullmatch(d["id"]):
            raise ValueError(f"{where}: every Player is an object with an id of letters, digits, '-' and '_'")
        pid = d["id"]
        if pid in rows:
            raise ValueError(f"{where}: Player {pid} appears twice")
        if d.get("kind") not in KINDS or not isinstance(d.get("display_name"), str):
            raise ValueError(f"{where}: {pid} needs a kind of human or agent and a text display_name")
        if d.get("owner_id") is not None and not isinstance(d["owner_id"], str):
            raise ValueError(f"{where}: {pid}: owner_id is the text id of the owner, or null")
        stops = {k: None if d.get(k) is None else parse_instant(d[k], f"{where}: {pid} {k}") for k in ("retired_at", "deleted_at")}
        rows[pid] = Row(pid, d["display_name"], d["kind"], d.get("owner_id"), bool(d.get("operator_run")), **stops)
    return rows


def read(data: Path, before: str | None = None) -> dict[str, Row]:
    """The Players of `data`/players.json. A missing file is refused, naming the step `before` which it is needed, because
    reading it as empty would let a retired Player collect skips for a Lock they never saw. With `before=None` it reads as
    empty."""
    path = data / FILE
    if not path.exists():
        if before is None:
            return {}
        raise ValueError(f"{path} is missing; run players export before {before}")
    return parse(read_json(path), str(path))


def save(data: Path, doc: dict) -> bool:
    """Writes `doc`, the Worker's export, as `data`/players.json. Returns False when the file already holds those bytes."""
    return write_json(data / FILE, doc)
