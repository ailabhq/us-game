"""The Worker's ops routes and public Lock routes, over the standard library.

`WORKER_ORIGIN` is the Worker's origin, such as http://127.0.0.1:8787, and `OPS_TOKEN` the operator
token. A request carries `X-Dev-Now` with the command's `--now` when it has one, which a Worker
with `DEV_CLOCK=1` takes as its clock and any other Worker ignores.

WORKER_ORIGIN must be https. Plain http is accepted only for a loopback host, because every
operator request carries OPS_TOKEN, and a redirect is never followed for the same reason.
Every answer is checked for the shape the caller reads before it is returned, so a Worker that
answers something else fails the command with a message and writes nothing.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

from . import raw
from .clock import lock_at
from .raw import user_agent
from .turns import instant

TIMEOUT_SECONDS = 60


class WorkerError(Exception):
    def __init__(self, status: int, code: str, body: dict) -> None:
        super().__init__(f"the Worker answered {status} {code}" + (f" for {body['question']}" if "question" in body else ""))
        self.status, self.code, self.body = status, code, body


class Worker:
    def __init__(self, origin: str, token: str | None, now: datetime | None) -> None:
        parts = urllib.parse.urlsplit(origin)
        if parts.scheme != "https" and not (parts.scheme == "http" and parts.hostname in raw.LOOPBACK_HOSTS):
            raise ValueError(f"WORKER_ORIGIN {origin!r} is not an https origin; plain http is allowed only for "
                             "127.0.0.1, localhost and ::1, because the request carries the operator token")
        self.origin = origin.rstrip("/")
        self.token = token
        self.now = now

    @classmethod
    def from_env(cls, now: datetime | None, operator: bool) -> Worker:
        origin, token = os.environ.get("WORKER_ORIGIN"), os.environ.get("OPS_TOKEN")
        if not origin:
            raise ValueError("WORKER_ORIGIN is not set; it is the Worker's origin, such as http://127.0.0.1:8787")
        if operator and not token:
            raise ValueError("OPS_TOKEN is not set; it is the operator token the Worker holds as the secret OPS_TOKEN")
        return cls(origin, token, now)

    def _call(self, method: str, path: str, *, operator: bool, body: dict | None = None) -> bytes:
        headers = {"User-Agent": user_agent()}
        if self.now is not None:
            headers["X-Dev-Now"] = instant(self.now)
        if operator:
            headers["Authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            data = json.dumps(body, separators=(",", ":")).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self.origin + path, data=data, headers=headers, method=method)
        try:
            with raw.NO_REDIRECT.open(request, timeout=TIMEOUT_SECONDS) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            raise _error(exc) from exc

    def sync_questions(self, questions: list[dict]) -> list[str]:
        """PUT /api/ops/questions. Returns the ids the Worker inserted or moved."""
        answer = self._call("PUT", "/api/ops/questions", operator=True, body={"questions": questions})
        return _changed(json.loads(answer))

    def players(self) -> dict:
        """GET /api/ops/players, checked for the shape `settle` reads before anything is written."""
        return _players(json.loads(self._call("GET", "/api/ops/players", operator=True)))

    def lock_dump(self, name: str) -> bytes | None:
        return self._public(f"/api/locks/{name}/dump")

    def lock_ots(self, name: str) -> bytes | None:
        return self._public(f"/api/locks/{name}/ots")

    def _public(self, path: str) -> bytes | None:
        try:
            return self._call("GET", path, operator=False)
        except WorkerError as exc:
            if exc.status == 404:
                return None
            raise


def _error(exc: urllib.error.HTTPError) -> WorkerError:
    if 300 <= exc.code < 400:
        return WorkerError(exc.code, "redirect, not followed because the request carries the operator token; "
                           "set WORKER_ORIGIN to the origin that serves the routes", {})
    try:
        body = json.loads(exc.read())
    except (json.JSONDecodeError, OSError):
        body = {}
    if not isinstance(body, dict):
        body = {}
    return WorkerError(exc.code, str(body.get("error", exc.reason)), body)


def _changed(doc) -> list[str]:
    if not isinstance(doc, dict) or not isinstance(doc.get("changed"), list) or not all(isinstance(i, str) for i in doc["changed"]):
        raise ValueError(f'the Worker answered {_shown(doc)}, not {{"changed": [question ids]}}')
    return doc["changed"]


def _players(doc) -> dict:
    """The shape `settle` reads: a `players` list whose rows have a text `id` and, when set, a
    `retired_at` and `deleted_at` that are instants with a time zone."""
    if not isinstance(doc, dict) or not isinstance(doc.get("players"), list):
        raise ValueError(f'the Worker answered {_shown(doc)}, not {{"players": [...]}}')
    for row in doc["players"]:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str):
            raise ValueError(f"the Worker listed a Player that is not an object with a text id: {_shown(row)}")
        for key in ("retired_at", "deleted_at"):
            if row.get(key) is not None:
                try:
                    ok = datetime.fromisoformat(row[key]).tzinfo is not None
                except (TypeError, ValueError):
                    ok = False
                if not ok:
                    raise ValueError(f"the Worker gave Player {row['id']} a {key} of {row[key]!r}, not an instant with a time zone")
    return doc


def _shown(doc) -> str:
    text = json.dumps(doc)
    return text if len(text) <= 80 else text[:77] + "..."


def questions_payload(packet: dict) -> list[dict]:
    """The open Turn's Questions as the Worker stores them. A Question the packet marks `moved_to`
    stays editable until the Turn it moved to locks, so it goes under that Turn's Lock."""
    out = []
    for q in packet["questions"]:
        turn = q.get("moved_to", packet["turn"])
        out.append({"id": q["id"], "turn": turn, "lock_at": instant(lock_at(turn))})
    return sorted(out, key=lambda q: q["id"])
