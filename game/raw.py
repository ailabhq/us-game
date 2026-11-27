"""Raw agency pages, fetched live or read back from a folder of saved pages.

A source never opens a connection itself. The command hands it a getter, a function from URL to
Raw. The live getter sends a User-Agent with a contact email (#24 items 25 and 26), waits between
requests, and saves every page with its fetch time. The offline getter reads saved pages back, so a
run over saved pages reproduces the live run's ledger byte for byte.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import time
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from .ledger import instant_text
from .model import Evidence

REPO_URL = "https://github.com/fnefh/us-game"
DEFAULT_CONTACT = "131272511+fnefh@users.noreply.github.com"
PAUSE_SECONDS = 1.0
TIMEOUT_SECONDS = 60


@dataclass(frozen=True)
class Raw:
    url: str
    body: bytes
    fetched_at: datetime

    @property
    def evidence(self) -> Evidence:
        return Evidence(self.url, hashlib.sha256(self.body).hexdigest(), self.fetched_at)


Get = Callable[[str], Raw]


def user_agent() -> str:
    return f"us-game/0 (+{REPO_URL}; {os.environ.get('GAME_CONTACT_EMAIL') or DEFAULT_CONTACT})"


def file_name(url: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", url.split("://", 1)[-1])


class Live:
    """Fetches one page at a time and saves each into `save_to`. Logs every request to stderr."""

    def __init__(self, save_to: Path, pause: float = PAUSE_SECONDS) -> None:
        self.save_to = save_to
        self.pause = pause
        self.requests = 0
        self.bytes = 0

    def __call__(self, url: str) -> Raw:
        if self.requests:
            time.sleep(self.pause)
        started = time.monotonic()
        request = urllib.request.Request(url, headers={"User-Agent": user_agent()})
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            body = response.read()
        raw = Raw(url, body, datetime.now(UTC))
        self.requests += 1
        self.bytes += len(body)
        print(f"GET {url}: {len(body)} bytes in {time.monotonic() - started:.2f} s", file=sys.stderr)
        save(self.save_to, raw)
        return raw


def save(directory: Path, raw: Raw) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    name = file_name(raw.url)
    (directory / name).write_bytes(raw.body)
    meta = {"url": raw.url, "fetched_at": instant_text(raw.fetched_at)}
    (directory / f"{name}.meta.json").write_text(json.dumps(meta) + "\n", encoding="utf-8")


def offline(directory: Path) -> Get:
    def get(url: str) -> Raw:
        path = directory / file_name(url)
        meta_path = directory / f"{path.name}.meta.json"
        if not path.exists() or not meta_path.exists():
            raise FileNotFoundError(f"no saved page for {url} in {directory}")
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        return Raw(url, path.read_bytes(), datetime.fromisoformat(meta["fetched_at"]))

    return get
