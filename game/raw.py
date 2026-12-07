"""Raw agency pages, fetched live or read back from a folder of saved pages.

A source never opens a connection itself. The command hands it a getter, a function from URL to
Raw. The live getter sends a User-Agent with a contact email (#24 items 25 and 26), waits between
requests, retries a reset, timed-out or cut-off request after 5, 15 and 45 seconds, and saves every
page with its fetch time. The offline getter reads saved pages back, so a run over saved pages
reproduces the live run's ledger byte for byte.
"""

from __future__ import annotations

import hashlib
import http.client
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from functools import cached_property
from pathlib import Path

from .common import instant_exact, parse_instant
from .model import Evidence

DEFAULT_CONTACT = "contact@ailab.to"
PAUSE_SECONDS = 1.0
TIMEOUT_SECONDS = 60
RETRY_WAITS = (5.0, 15.0, 45.0)
LIVE_DIR = Path(__file__).resolve().parents[1] / "data" / "raw" / "game"
OFFLINE_DIR = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "game" / "raw"


@dataclass(frozen=True)
class Raw:
    url: str
    body: bytes
    fetched_at: datetime
    # The Last-Modified of the reply that carried `body`, when the server sent one. A saved page has none.
    last_modified: datetime | None = field(default=None, compare=False)

    @cached_property
    def evidence(self) -> Evidence:
        return Evidence(self.url, hashlib.sha256(self.body).hexdigest(), self.fetched_at)


Get = Callable[[str], Raw]


def user_agent() -> str:
    """`us-game/0 (<contact>)`. No `+URL` token: BLS's Akamai answers 403 to any User-Agent that carries `(+https://...`
    and 200 to one that carries only a contact, from the same address (P22 egress probe)."""
    return f"us-game/0 ({os.environ.get('GAME_CONTACT_EMAIL') or DEFAULT_CONTACT})"


def file_name(url: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", url.split("://", 1)[-1])


def _transient(exc: Exception) -> bool:
    if isinstance(exc, urllib.error.HTTPError):
        return False
    if isinstance(exc, urllib.error.URLError) and isinstance(exc.reason, Exception):
        exc = exc.reason
    return isinstance(exc, (ConnectionError, TimeoutError, http.client.IncompleteRead))


def source_down(exc: BaseException) -> bool:
    """Whether `exc`, or an exception it was raised from, says the site itself is down: a 5xx reply, or a connection
    that failed or timed out after Live's retries. A 4xx, a page that does not parse and a refusal are not."""
    while exc is not None:
        if isinstance(exc, urllib.error.HTTPError):
            return exc.code >= 500
        if _transient(exc):
            return True
        exc = exc.__cause__
    return False


class Live:
    def __init__(self, save_to: Path, pause: float = PAUSE_SECONDS, retry_waits: tuple[float, ...] = RETRY_WAITS) -> None:
        self.save_to = save_to
        self.pause = pause
        self.retry_waits = retry_waits
        self.requests = 0

    def __call__(self, url: str) -> Raw:
        if self.requests:
            time.sleep(self.pause)
        started = time.monotonic()
        for wait in (*self.retry_waits, None):
            try:
                body, modified = self._read(url)
                break
            except Exception as exc:
                if wait is None or not _transient(exc):
                    raise
                print(f"GET {url}: {exc}; retrying in {wait:g} s", file=sys.stderr)
                time.sleep(wait)
        raw = Raw(url, body, datetime.now(UTC), modified)
        self.requests += 1
        print(f"GET {url}: {len(body)} bytes in {time.monotonic() - started:.2f} s", file=sys.stderr)
        save(self.save_to, raw)
        return raw

    def head(self, url: str) -> datetime | None:
        """`url`'s Last-Modified from a HEAD request, which carries no body, or None when the reply has no such header or
        one that cannot be read.
        A request that fails raises, and is not retried: the caller falls back to the GET, which is."""
        if self.requests:
            time.sleep(self.pause)
        started = time.monotonic()
        request = urllib.request.Request(url, method="HEAD", headers={"User-Agent": user_agent()})
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            stamp = response.headers.get("Last-Modified")
        self.requests += 1
        print(f"HEAD {url}: Last-Modified {stamp} in {time.monotonic() - started:.2f} s", file=sys.stderr)
        return _http_instant(stamp)

    @staticmethod
    def _read(url: str) -> tuple[bytes, datetime | None]:
        request = urllib.request.Request(url, headers={"User-Agent": user_agent()})
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            return response.read(), _http_instant(response.headers.get("Last-Modified"))


def _http_instant(stamp: str | None) -> datetime | None:
    """An HTTP date header as a UTC instant, or None when it is missing or cannot be read."""
    if not stamp:
        return None
    try:
        modified = parsedate_to_datetime(stamp)
    except (TypeError, ValueError):
        return None
    return modified.astimezone(UTC) if modified.tzinfo else modified.replace(tzinfo=UTC)


def save(directory: Path, raw: Raw) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    name = file_name(raw.url)
    (directory / name).write_bytes(raw.body)
    meta = {"url": raw.url, "fetched_at": instant_exact(raw.fetched_at)}
    (directory / f"{name}.meta.json").write_text(json.dumps(meta) + "\n", encoding="utf-8")


def offline(directory: Path) -> Get:
    def get(url: str) -> Raw:
        path = directory / file_name(url)
        meta_path = directory / f"{path.name}.meta.json"
        if not path.exists() or not meta_path.exists():
            raise FileNotFoundError(f"no saved page for {url} in {directory}")
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        return Raw(url, path.read_bytes(), parse_instant(meta["fetched_at"], str(meta_path)))

    return get


def getter(source: str, offline_run: bool, directory: Path | None = None) -> Get:
    """`source`'s page getter: the saved pages under `directory`/<source> when offline (default tests/fixtures/game/raw),
    else a live one that saves every page there (default data/raw/game)."""
    if offline_run:
        return offline((directory or OFFLINE_DIR) / source)
    return Live((directory or LIVE_DIR) / source)


def with_offline_hint(get: Get) -> Get:
    """`get`, with a failed live request naming the way to read saved pages instead."""

    def hinted(url: str) -> Raw:
        try:
            return get(url)
        except (OSError, http.client.HTTPException) as exc:
            raise OSError(f"GET {url}: {exc}; to read saved pages instead, run with --offline") from exc

    return hinted


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


NO_REDIRECT = urllib.request.build_opener(_NoRedirect)
"""An opener that raises the 3xx as an HTTPError, for a request that carries a credential or
whose host must not change."""

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
"""The hosts a credential or an http request may go to without TLS."""
