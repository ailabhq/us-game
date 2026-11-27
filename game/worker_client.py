"""The Worker's ops routes and public Lock routes, over the standard library.

`WORKER_ORIGIN` is the Worker's origin, such as http://127.0.0.1:8787, and `OPS_TOKEN` the operator
token. A request carries `X-Dev-Now` with the command's `--now` when it has one, which a Worker
with `DEV_CLOCK=1` takes as its clock and any other Worker ignores.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from datetime import datetime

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
        if not origin.startswith(("http://", "https://")):
            raise ValueError(f"WORKER_ORIGIN {origin!r} is not an http(s) origin")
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
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            raise _error(exc) from exc

    def sync_questions(self, questions: list[dict]) -> list[str]:
        """PUT /api/ops/questions. Returns the ids the Worker inserted or moved."""
        answer = self._call("PUT", "/api/ops/questions", operator=True, body={"questions": questions})
        return json.loads(answer)["changed"]

    def players(self) -> dict:
        return json.loads(self._call("GET", "/api/ops/players", operator=True))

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
    try:
        body = json.loads(exc.read())
    except (json.JSONDecodeError, OSError):
        body = {}
    if not isinstance(body, dict):
        body = {}
    return WorkerError(exc.code, str(body.get("error", exc.reason)), body)


def questions_payload(packet: dict) -> list[dict]:
    """The open Turn's Questions as the Worker stores them. A Question the packet marks `moved_to`
    stays editable until the Turn it moved to locks, so it goes under that Turn's Lock."""
    out = []
    for q in packet["questions"]:
        turn = q.get("moved_to", packet["turn"])
        out.append({"id": q["id"], "turn": turn, "lock_at": instant(lock_at(turn))})
    return sorted(out, key=lambda q: q["id"])
